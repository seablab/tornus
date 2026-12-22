import type { SharedStateHandle, SharedStateOptions } from "./types";

function deepClonePlain<T>(val: T): T {
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) {
    return val.map((item) => deepClonePlain(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (typeof v !== "function") {
      out[k] = deepClonePlain(v);
    }
  }
  return out as T;
}

/**
 * HMR-surviving module state registry (`scope.useState`):
 * - Preserves live runtime mutations across Vite HMR module hot-swaps (`isHotSwap = true`)
 * - Backfills newly added top-level keys from updated `initialDefaults` without overwriting live values
 * - Resets cleanly back to latest `initialDefaults` on `reset(moduleId)`
 * - Purges cleanly when a module is unmounted/undone (`clearModule(moduleId)`).
 */
export class PersistentModuleStateRegistry {
  private readonly liveStates = new Map<string, Record<string, unknown>>();
  private readonly latestDefaults = new Map<string, Record<string, unknown>>();

  useState<T extends Record<string, unknown>>(moduleId: string, stateKey: string, initialDefaults: T): T {
    const fqKey = `${moduleId}::${stateKey}`;
    const clonedDefaults = deepClonePlain(initialDefaults);
    this.latestDefaults.set(fqKey, clonedDefaults);

    const existing = this.liveStates.get(fqKey);
    if (!existing) {
      const fresh = deepClonePlain(clonedDefaults);
      this.liveStates.set(fqKey, fresh);
      return fresh as T;
    }

    // Backfill newly introduced schema fields on hot-swap while keeping live values intact
    for (const [k, v] of Object.entries(clonedDefaults)) {
      if (!(k in existing)) {
        existing[k] = deepClonePlain(v);
      }
    }
    return existing as T;
  }

  hasStates(moduleId?: string): boolean {
    if (!moduleId) return this.liveStates.size > 0;
    const prefix = `${moduleId}::`;
    for (const k of this.liveStates.keys()) {
      if (k.startsWith(prefix)) return true;
    }
    return false;
  }

  reset(moduleId?: string): string[] {
    const affectedModules = new Set<string>();
    const prefix = moduleId ? `${moduleId}::` : null;

    for (const [fqKey, liveObj] of this.liveStates.entries()) {
      if (prefix && !fqKey.startsWith(prefix)) continue;
      const defs = this.latestDefaults.get(fqKey) ?? {};
      for (const k of Object.keys(liveObj)) {
        delete liveObj[k];
      }
      for (const [k, v] of Object.entries(defs)) {
        liveObj[k] = deepClonePlain(v);
      }
      const modId = fqKey.split("::")[0];
      if (modId) affectedModules.add(modId);
    }
    return Array.from(affectedModules);
  }

  clearModule(moduleId: string): void {
    const prefix = `${moduleId}::`;
    for (const k of Array.from(this.liveStates.keys())) {
      if (k.startsWith(prefix)) {
        this.liveStates.delete(k);
        this.latestDefaults.delete(k);
      }
    }
  }

  clearAll(): void {
    this.liveStates.clear();
    this.latestDefaults.clear();
  }

  snapshot(): Record<string, Record<string, Record<string, unknown>>> {
    const out: Record<string, Record<string, Record<string, unknown>>> = {};
    for (const [fqKey, liveObj] of this.liveStates.entries()) {
      const sep = fqKey.indexOf("::");
      const modId = sep >= 0 ? fqKey.slice(0, sep) : fqKey;
      const stateKey = sep >= 0 ? fqKey.slice(sep + 2) : "default";
      if (!out[modId]) out[modId] = {};
      out[modId][stateKey] = deepClonePlain(liveObj);
    }
    return out;
  }
}

export interface SharedRoomOperation {
  opId: string;
  room: string;
  stateKey: string;
  kind: "set" | "add";
  field: string;
  value?: unknown;
  delta?: number;
  clientId: string;
  timestamp: number;
}

export interface SharedRoomSnapshot {
  room: string;
  states: Record<string, Record<string, unknown>>;
  activeClients: string[];
  seq: number;
}

/**
 * Lightweight zero-dependency server/in-memory room state coordinator:
 * applies both last-writer `set` assignments and commutative numeric `add` (`+=` / `-=`) deltas
 * across connected tabs or LAN devices.
 */
export class SharedRoomHub {
  private readonly rooms = new Map<
    string,
    {
      states: Map<string, Record<string, unknown>>;
      seenOpIds: Set<string>;
      clientHeartbeats: Map<string, number>;
      seq: number;
      listeners: Set<(op: SharedRoomOperation, peerCount: number) => void>;
    }
  >();

  private getOrCreateRoom(room: string) {
    const clean = room.trim() || "main";
    let r = this.rooms.get(clean);
    if (!r) {
      r = {
        states: new Map(),
        seenOpIds: new Set(),
        clientHeartbeats: new Map(),
        seq: 0,
        listeners: new Set(),
      };
      this.rooms.set(clean, r);
    }
    return r;
  }

  private pruneAndListClients(r: { clientHeartbeats: Map<string, number> }, now = Date.now()): string[] {
    for (const [cid, ts] of Array.from(r.clientHeartbeats.entries())) {
      if (now - ts > 60_000) r.clientHeartbeats.delete(cid);
    }
    return Array.from(r.clientHeartbeats.keys());
  }

  touchClient(room: string, clientId: string): number {
    const r = this.getOrCreateRoom(room);
    if (clientId) r.clientHeartbeats.set(clientId, Date.now());
    return Math.max(1, this.pruneAndListClients(r).length);
  }

  removeClient(room: string, clientId: string): void {
    const r = this.rooms.get(room.trim() || "main");
    if (r) r.clientHeartbeats.delete(clientId);
  }

  applyOperation(op: SharedRoomOperation): { applied: boolean; value: unknown; seq: number; peerCount: number } {
    const r = this.getOrCreateRoom(op.room);
    if (op.clientId) {
      r.clientHeartbeats.set(op.clientId, Date.now());
    }
    const peers = Math.max(1, this.pruneAndListClients(r).length);
    if (r.seenOpIds.has(op.opId)) {
      const curState = r.states.get(op.stateKey) ?? {};
      return { applied: false, value: curState[op.field], seq: r.seq, peerCount: peers };
    }
    r.seenOpIds.add(op.opId);
    if (r.seenOpIds.size > 2048) {
      const first = r.seenOpIds.values().next().value;
      if (first) r.seenOpIds.delete(first);
    }

    let target = r.states.get(op.stateKey);
    if (!target) {
      target = {};
      r.states.set(op.stateKey, target);
    }

    if (op.kind === "add") {
      const prev = typeof target[op.field] === "number" && Number.isFinite(target[op.field] as number) ? (target[op.field] as number) : 0;
      const d = typeof op.delta === "number" && Number.isFinite(op.delta) ? op.delta : 0;
      target[op.field] = prev + d;
    } else {
      target[op.field] = deepClonePlain(op.value);
    }
    r.seq++;

    for (const listener of r.listeners) {
      try {
        listener(op, peers);
      } catch {
        // Ignore listener errors
      }
    }
    return { applied: true, value: target[op.field], seq: r.seq, peerCount: peers };
  }

  getSnapshot(room: string, clientId?: string): SharedRoomSnapshot {
    const clean = room.trim() || "main";
    const r = this.getOrCreateRoom(clean);
    if (clientId) r.clientHeartbeats.set(clientId, Date.now());
    const statesObj: Record<string, Record<string, unknown>> = {};
    for (const [k, v] of r.states.entries()) {
      statesObj[k] = deepClonePlain(v);
    }
    return {
      room: clean,
      states: statesObj,
      activeClients: this.pruneAndListClients(r),
      seq: r.seq,
    };
  }

  subscribe(room: string, clientId: string, fn: (op: SharedRoomOperation, peerCount: number) => void): () => void {
    const clean = room.trim() || "main";
    const r = this.getOrCreateRoom(clean);
    if (clientId) r.clientHeartbeats.set(clientId, Date.now());
    r.listeners.add(fn);
    return () => {
      r.listeners.delete(fn);
      if (clientId) r.clientHeartbeats.delete(clientId);
    };
  }
}

export interface SharedTransportAdapter {
  send(op: SharedRoomOperation): void;
  subscribe(
    room: string,
    clientId: string,
    onRemoteOp: (op: SharedRoomOperation, peerCount?: number) => void,
    onInitialSnapshot?: (snap: SharedRoomSnapshot) => void
  ): () => void;
}

/** In-memory transport for offline deterministic multi-client unit tests. */
export function createHubSharedTransport(hub: SharedRoomHub): SharedTransportAdapter {
  return {
    send(op) {
      hub.applyOperation(op);
    },
    subscribe(room, clientId, onRemoteOp, onInitialSnapshot) {
      const snap = hub.getSnapshot(room, clientId);
      onInitialSnapshot?.(snap);
      return hub.subscribe(room, clientId, (op, peerCount) => {
        onRemoteOp(op, peerCount);
      });
    },
  };
}

/** Browser SSE + HTTP POST transport with automatic `BroadcastChannel` fallback in standalone exports. */
export function createBrowserSharedTransport(): SharedTransportAdapter {
  return {
    send(op) {
      const isStandalone = typeof window !== "undefined" && Boolean(window.__TORNUS_STANDALONE__);
      if (!isStandalone && typeof fetch === "function") {
        void fetch("/api/tornus/room/op", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(op),
        }).catch(() => {});
      }
      if (typeof BroadcastChannel === "function") {
        try {
          const bc = new BroadcastChannel(`tornus-room:${op.room}`);
          bc.postMessage(op);
          bc.close();
        } catch {
          // Ignore BroadcastChannel unavailability
        }
      }
    },
    subscribe(room, clientId, onRemoteOp, onInitialSnapshot) {
      const cleanups: Array<() => void> = [];
      const isStandalone = typeof window !== "undefined" && Boolean(window.__TORNUS_STANDALONE__);

      if (!isStandalone && typeof EventSource === "function") {
        try {
          const url = `/api/tornus/room/events?room=${encodeURIComponent(room)}&clientId=${encodeURIComponent(clientId)}`;
          const es = new EventSource(url);
          es.addEventListener("snapshot", (ev) => {
            try {
              const snap = JSON.parse((ev as MessageEvent).data) as SharedRoomSnapshot;
              onInitialSnapshot?.(snap);
            } catch {
              // Ignore malformed payload
            }
          });
          es.addEventListener("op", (ev) => {
            try {
              const payload = JSON.parse((ev as MessageEvent).data) as {
                op: SharedRoomOperation;
                peerCount?: number;
              };
              if (payload?.op) onRemoteOp(payload.op, payload.peerCount);
            } catch {
              // Ignore malformed payload
            }
          });
          cleanups.push(() => es.close());
        } catch {
          // Fall back to BroadcastChannel only
        }
      }

      if (typeof BroadcastChannel === "function") {
        try {
          const bc = new BroadcastChannel(`tornus-room:${room}`);
          bc.onmessage = (ev) => {
            const op = ev.data as SharedRoomOperation;
            if (op && op.opId && op.stateKey) {
              onRemoteOp(op);
            }
          };
          cleanups.push(() => bc.close());
        } catch {
          // Ignore
        }
      }

      return () => {
        for (const fn of cleanups) fn();
      };
    },
  };
}

export function createSharedStateHandle<T extends Record<string, unknown>>(
  stateKey: string,
  initialDefaults: T,
  opts?: SharedStateOptions,
  transport: SharedTransportAdapter = createBrowserSharedTransport(),
  explicitClientId?: string
): SharedStateHandle<T> {
  const room = (opts?.room ?? "main").trim() || "main";
  const clientId =
    explicitClientId ??
    `c_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36).slice(-4)}`;
  const state = deepClonePlain(initialDefaults);
  const appliedOps = new Set<string>();
  const knownClients = new Set<string>([clientId]);
  let serverPeerCount = 1;
  let localSeq = 0;
  let disposed = false;

  const rememberOp = (opId: string): boolean => {
    if (appliedOps.has(opId)) return false;
    appliedOps.add(opId);
    if (appliedOps.size > 1024) {
      const oldest = appliedOps.values().next().value;
      if (oldest) appliedOps.delete(oldest);
    }
    return true;
  };

  const unsubscribe = transport.subscribe(
    room,
    clientId,
    (op, peerCount) => {
      if (disposed) return;
      if (op.clientId) knownClients.add(op.clientId);
      if (typeof peerCount === "number" && peerCount >= 1) {
        serverPeerCount = peerCount;
      }
      if (op.stateKey !== stateKey) return;
      if (!rememberOp(op.opId)) return;

      const rec = state as Record<string, unknown>;
      if (op.kind === "add") {
        const cur = typeof rec[op.field] === "number" && Number.isFinite(rec[op.field] as number) ? (rec[op.field] as number) : 0;
        rec[op.field] = cur + (typeof op.delta === "number" && Number.isFinite(op.delta) ? op.delta : 0);
      } else {
        rec[op.field] = deepClonePlain(op.value);
      }
      opts?.onChange?.(rec, op.field, "remote");
    },
    (snap) => {
      if (disposed) return;
      for (const c of snap.activeClients) knownClients.add(c);
      serverPeerCount = Math.max(1, snap.activeClients.length);
      const remoteObj = snap.states[stateKey];
      if (remoteObj && typeof remoteObj === "object") {
        const rec = state as Record<string, unknown>;
        for (const [k, v] of Object.entries(remoteObj)) {
          rec[k] = deepClonePlain(v);
          opts?.onChange?.(rec, k, "remote");
        }
      }
    }
  );

  return {
    state,
    clientId,
    set<K extends keyof T>(key: K, value: T[K]): void {
      if (disposed) return;
      const field = String(key);
      const opId = `${clientId}:${++localSeq}`;
      rememberOp(opId);
      (state as Record<string, unknown>)[field] = deepClonePlain(value);
      opts?.onChange?.(state as Record<string, unknown>, field, "local");
      transport.send({
        opId,
        room,
        stateKey,
        kind: "set",
        field,
        value,
        clientId,
        timestamp: Date.now(),
      });
    },
    add<K extends keyof T>(key: K, delta: number): void {
      if (disposed) return;
      const d = Number.isFinite(delta) ? delta : 0;
      const field = String(key);
      const opId = `${clientId}:${++localSeq}`;
      rememberOp(opId);
      const rec = state as Record<string, unknown>;
      const prev = typeof rec[field] === "number" && Number.isFinite(rec[field] as number) ? (rec[field] as number) : 0;
      rec[field] = prev + d;
      opts?.onChange?.(rec, field, "local");
      transport.send({
        opId,
        room,
        stateKey,
        kind: "add",
        field,
        delta: d,
        clientId,
        timestamp: Date.now(),
      });
    },
    getPeerCount(): number {
      return Math.max(serverPeerCount, knownClients.size);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      unsubscribe();
    },
  };
}
