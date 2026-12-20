import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TornusConfig } from "./config";
import { SpecialistBrain, type SpecialistConsultResult, type SpecialistStatus } from "./specialist";

export interface FabricBankSpec {
  id: string;
  label: string;
  paths: string[];
  maxTokens?: number;
  maxFileBytes?: number;
}

export type FabricBankLiveState = "standby" | "queued" | "pacing" | "priming" | "warm" | "cooled" | "error";

export interface FabricPrimeEvent {
  type: "bank_state" | "pace_tick";
  bankId: string;
  label: string;
  state: FabricBankLiveState;
  estTokens: number;
  measuredTokens?: number;
  cachePct?: number;
  elapsedMs?: number;
  paceWaitSec?: number;
  paceTotalSec?: number;
  error?: string;
}

export interface FabricBankSummary {
  id: string;
  label: string;
  status: SpecialistStatus;
  idleSec: number | null;
  needsKeepWarm: boolean;
  liveState: FabricBankLiveState;
}

export interface CacheFabricStatus {
  enabled: boolean;
  /** Whether Staged Prefix Fusion (SPxF) is currently activated (false = banks packed on standby, ready to click SPxF). */
  active: boolean;
  /** Whether a multi-bank SPxF prime operation is currently running. */
  priming: boolean;
  totalBrains: number; // Brain A + Specialist Banks
  specialistBanksCount: number;
  primedBanksCount: number;
  /** Real currently hot brains (Brain A + currently warm specialist banks). */
  activeBrains: number;
  /** Full configured Context Pool capacity across Brain A + all attached specialist banks. */
  combinedContextPoolTokens: number;
  /** Real live hot tokens across Brain A + ONLY the currently primed specialist banks (climbs live as banks warm). */
  hotContextPoolTokens: number;
  rolling60sInputTokens: number;
  tpmLimitTokensPerMin: number;
  tpmUtilizationPct: number;
  keepWarmIntervalMin: number;
  banks: FabricBankSummary[];
}

interface TpmSample {
  at: number;
  tokens: number;
  inFlight?: boolean;
}

/**
 * Software-Layer Staged Prefix Fusion (SPxF) Coordinator.
 * Manages 1..N independent cached SpecialistBrain streams alongside Brain A (the live codebase),
 * enforces rolling-60s Input TPM awareness with in-flight token reservation & cross-restart persistence,
 * and exposes multi-bank Snap System-1 routing targets + deadline-driven keep-warm scheduling.
 */
export class KvCacheFabric {
  private readonly cfg: TornusConfig;
  private readonly banks = new Map<string, { id: string; brain: SpecialistBrain }>();
  private readonly tpmLedger: TpmSample[] = [];
  private readonly tpmLimitPerMin: number;
  private readonly ledgerFilePath: string | null;
  private readonly safeKeepWarmMin = 4.25;
  private active = false;
  private primingNow = false;
  private readonly liveStates = new Map<string, FabricBankLiveState>();

  constructor(
    cfg: TornusConfig,
    specsOrBrains: Array<FabricBankSpec | { id?: string; brain: SpecialistBrain }>,
    opts?: { tpmLimitPerMin?: number; active?: boolean; persistTpmLedger?: boolean }
  ) {
    this.cfg = cfg;
    // Conservative default matching SubQ's empirically measured [3.91M, 5.22M) ITPM floor so back-to-back 2M+ banks never collide.
    this.tpmLimitPerMin = opts?.tpmLimitPerMin ?? 4_000_000;
    this.active = Boolean(opts?.active);
    const shouldPersist = opts?.persistTpmLedger ?? Boolean(cfg.apiKey && !process.env.NODE_TEST_CONTEXT);
    if (shouldPersist && cfg.apiKey) {
      const keyTag = crypto.createHash("sha256").update(cfg.apiKey).digest("hex").slice(0, 12);
      this.ledgerFilePath = path.join(os.tmpdir(), `tornus-spxf-tpm-${keyTag}.json`);
      this.loadPersistedLedger();
    } else {
      this.ledgerFilePath = null;
    }
    specsOrBrains.forEach((item, idx) => {
      if ("brain" in item) {
        const id = sanitizeBankId(item.id || `bank_${idx + 1}`);
        this.banks.set(id, { id, brain: item.brain });
        this.liveStates.set(id, item.brain.getStatus().primed ? "warm" : "standby");
      } else {
        const id = sanitizeBankId(item.id || `bank_${idx + 1}`);
        const brain = new SpecialistBrain(cfg, item.paths, {
          id,
          label: item.label,
          maxTokens: item.maxTokens,
          maxFileBytes: item.maxFileBytes,
        });
        this.banks.set(id, { id, brain });
        this.liveStates.set(id, "standby");
      }
    });
  }

  isActive(): boolean {
    return this.active && this.banks.size > 0;
  }

  isPriming(): boolean {
    return this.primingNow;
  }

  setActive(next: boolean): void {
    this.active = Boolean(next) && this.banks.size > 0;
  }

  hasPrimedBanks(): boolean {
    for (const { brain } of this.banks.values()) {
      if (brain.getStatus().primed) return true;
    }
    return false;
  }

  /** Parse CLI `--specialist` entries supporting either `label=path1,path2` or plain `path1,path2`. */
  static parseSpecs(rawSpecs: string[], cwd = process.cwd()): FabricBankSpec[] {
    const out: FabricBankSpec[] = [];
    rawSpecs.forEach((raw, idx) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      const eq = trimmed.indexOf("=");
      let label: string;
      let pathListRaw: string;
      if (eq > 0 && !trimmed.slice(0, eq).includes("/") && !trimmed.slice(0, eq).includes("\\")) {
        label = trimmed.slice(0, eq).trim();
        pathListRaw = trimmed.slice(eq + 1).trim();
      } else {
        label = `Specialist Bank ${idx + 1}`;
        pathListRaw = trimmed;
      }
      const paths = pathListRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((p) => (p.startsWith("/") ? p : `${cwd.replace(/\/+$/, "")}/${p}`));
      if (paths.length === 0) return;
      const id = sanitizeBankId(eq > 0 ? label : `bank_${idx + 1}`);
      out.push({ id, label, paths });
    });
    return out;
  }

  hasBanks(): boolean {
    return this.banks.size > 0;
  }

  getBankDescriptors(): Array<{ id: string; label: string; estTokens: number; primed: boolean }> {
    return Array.from(this.banks.values()).map(({ id, brain }) => {
      const st = brain.getStatus();
      return {
        id,
        label: st.label,
        estTokens: st.lastMeasuredPromptTokens || st.estTokens,
        primed: st.primed,
      };
    });
  }

  getPrimaryBrain(): SpecialistBrain | null {
    const first = this.banks.values().next().value;
    return first ? first.brain : null;
  }

  getBank(id: string): SpecialistBrain | null {
    return this.banks.get(id)?.brain ?? null;
  }

  /**
   * Dynamically mount a new frozen SPxF prefix bank at runtime (e.g., user-dropped GIS GeoJSON/GPX
   * or historical archive) without touching Brain A or any already-warm specialist bank's KV cache.
   */
  addBank(spec: FabricBankSpec): FabricBankSummary {
    const baseId = sanitizeBankId(spec.id || spec.label || `bank_${this.banks.size + 1}`);
    let id = baseId;
    let suffix = 2;
    while (this.banks.has(id)) {
      id = sanitizeBankId(`${baseId.slice(0, 24)}_${suffix++}`);
    }
    const brain = new SpecialistBrain(this.cfg, spec.paths, {
      id,
      label: spec.label,
      maxTokens: spec.maxTokens,
      maxFileBytes: spec.maxFileBytes,
    });
    this.banks.set(id, { id, brain });
    this.liveStates.set(id, "standby");
    const st = brain.getStatus();
    return {
      id,
      label: st.label,
      status: st,
      idleSec: null,
      needsKeepWarm: false,
      liveState: "standby",
    };
  }

  /** Unmount a runtime-mounted SPxF prefix bank by ID. */
  removeBank(id: string): boolean {
    const existed = this.banks.delete(id);
    this.liveStates.delete(id);
    if (this.banks.size === 0) this.active = false;
    return existed;
  }

  /**
   * Prime a single mounted SPxF bank while respecting the shared rolling-60s ITPM budget
   * and emitting live `bank_state` / `pace_tick` events.
   */
  async primeSingleBank(
    id: string,
    signal?: AbortSignal,
    onEvent?: (evt: FabricPrimeEvent) => void,
    forceRewarm = false
  ): Promise<SpecialistStatus> {
    const entry = this.banks.get(id);
    if (!entry) {
      throw new Error(`SPxF prefix bank "${id}" not found.`);
    }
    this.active = true;
    const st0 = entry.brain.getStatus();
    const t0 = Date.now();
    const estReal = st0.lastMeasuredPromptTokens || Math.round(st0.estTokens * 1.15);
    const safeCap = Math.round(this.tpmLimitPerMin * 0.88);

    // Wait cleanly if rolling 60s ITPM would exceed safe cap
    let initialPaceTotalSec = 0;
    while (!signal?.aborted) {
      const rolling = this.getRolling60sInputTokens();
      if (rolling === 0 || rolling + estReal <= safeCap) break;
      const oldestAt = this.tpmLedger[0]?.at ?? Date.now();
      const remainingMs = Math.max(1_000, Math.min(63_000, oldestAt + 62_500 - Date.now()));
      const paceWaitSec = Math.ceil(remainingMs / 1000);
      if (initialPaceTotalSec === 0) initialPaceTotalSec = paceWaitSec;
      this.liveStates.set(id, "pacing");
      onEvent?.({
        type: "pace_tick",
        bankId: id,
        label: st0.label,
        state: "pacing",
        estTokens: st0.lastMeasuredPromptTokens || st0.estTokens,
        paceWaitSec,
        paceTotalSec: Math.max(initialPaceTotalSec, paceWaitSec),
      });
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, Math.min(1_000, remainingMs));
        signal?.addEventListener("abort", () => {
          clearTimeout(t);
          reject(new Error("SPxF bank priming cancelled."));
        }, { once: true });
      });
    }

    const reservation = this.reserveInFlightTokens(estReal);
    this.liveStates.set(id, "priming");
    onEvent?.({
      type: "bank_state",
      bankId: id,
      label: st0.label,
      state: "priming",
      estTokens: st0.lastMeasuredPromptTokens || st0.estTokens,
    });
    try {
      const st =
        st0.primed && !forceRewarm && !st0.keepwarmHalted
          ? (await entry.brain.keepWarmPing(signal), entry.brain.getStatus())
          : await entry.brain.prime(signal, true);
      const measured = st.lastMeasuredPromptTokens || st.estTokens;
      reservation.settle(measured);
      this.liveStates.set(id, "warm");
      onEvent?.({
        type: "bank_state",
        bankId: id,
        label: st.label,
        state: "warm",
        estTokens: st.estTokens,
        measuredTokens: measured,
        cachePct: st.lastCachePct,
        elapsedMs: Date.now() - t0,
      });
      return st;
    } catch (err) {
      reservation.settle(undefined);
      const msg = err instanceof Error ? err.message : String(err);
      this.liveStates.set(id, signal?.aborted ? (st0.primed ? "warm" : "standby") : "error");
      if (!signal?.aborted) {
        onEvent?.({
          type: "bank_state",
          bankId: id,
          label: st0.label,
          state: "error",
          estTokens: st0.estTokens,
          error: msg,
        });
      }
      throw err;
    }
  }

  private loadPersistedLedger(): void {
    if (!this.ledgerFilePath) return;
    try {
      if (!fs.existsSync(this.ledgerFilePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.ledgerFilePath, "utf-8"));
      if (!Array.isArray(raw)) return;
      const cutoff = Date.now() - 62_000;
      for (const item of raw) {
        if (item && typeof item.at === "number" && typeof item.tokens === "number" && item.at >= cutoff && item.tokens > 0) {
          this.tpmLedger.push({ at: item.at, tokens: Math.round(item.tokens) });
        }
      }
      this.tpmLedger.sort((a, b) => a.at - b.at);
    } catch {
      // Non-fatal
    }
  }

  private persistLedger(): void {
    if (!this.ledgerFilePath) return;
    try {
      const recent = this.tpmLedger
        .filter((s) => !s.inFlight && s.tokens > 0)
        .map((s) => ({ at: s.at, tokens: s.tokens }));
      fs.writeFileSync(this.ledgerFilePath, JSON.stringify(recent), "utf-8");
    } catch {
      // Non-fatal
    }
  }

  /**
   * Reserve estimated tokens at request START so concurrent keep-warm timers or multi-bank primes
   * see in-flight consumption immediately instead of double-booking SubQ's 60s rolling ITPM window.
   */
  reserveInFlightTokens(estTokens: number): { settle: (actualTokens?: number) => void } {
    const sample: TpmSample = { at: Date.now(), tokens: Math.max(0, Math.round(estTokens)), inFlight: true };
    if (sample.tokens > 0) {
      this.tpmLedger.push(sample);
      this.pruneLedger();
    }
    let settled = false;
    return {
      settle: (actualTokens?: number) => {
        if (settled) return;
        settled = true;
        sample.inFlight = false;
        if (typeof actualTokens === "number" && actualTokens > 0) {
          sample.tokens = Math.round(actualTokens);
          sample.at = Date.now();
        } else {
          // Failed before completing — keep brief conservative timestamp if aborted late, or drop if 0
          const idx = this.tpmLedger.indexOf(sample);
          if (idx >= 0) this.tpmLedger.splice(idx, 1);
        }
        this.pruneLedger();
        this.persistLedger();
      },
    };
  }

  recordTokenUsage(tokens: number): void {
    const n = Math.max(0, Math.round(tokens));
    if (n <= 0) return;
    const now = Date.now();
    this.tpmLedger.push({ at: now, tokens: n });
    this.pruneLedger(now);
    this.persistLedger();
  }

  private pruneLedger(now = Date.now()): void {
    const cutoff = now - 62_000;
    while (this.tpmLedger.length > 0 && !this.tpmLedger[0].inFlight && this.tpmLedger[0].at < cutoff) {
      this.tpmLedger.shift();
    }
  }

  getRolling60sInputTokens(): number {
    this.pruneLedger();
    return this.tpmLedger.reduce((sum, s) => sum + s.tokens, 0);
  }

  canFitInTpmBudget(tokens: number, maxFraction = 0.85): boolean {
    return this.getRolling60sInputTokens() + tokens <= this.tpmLimitPerMin * maxFraction;
  }

  getStatus(brainATokens = 0): CacheFabricStatus {
    const now = Date.now();
    const banks: FabricBankSummary[] = [];
    let specialistTokens = 0;
    let hotSpecialistTokens = 0;
    let primedBanksCount = 0;

    for (const { id, brain } of this.banks.values()) {
      const st = brain.getStatus();
      const tok = st.lastMeasuredPromptTokens || st.estTokens;
      specialistTokens += tok;
      const idleSec = st.lastCacheTouchAt ? Math.max(0, Math.round((now - st.lastCacheTouchAt) / 1000)) : null;
      const cooled = Boolean(st.primed && (st.keepwarmHalted || (idleSec !== null && idleSec >= 300)));
      const needsKeepWarm = Boolean(st.primed && !st.keepwarmHalted && idleSec !== null && idleSec >= Math.round(this.safeKeepWarmMin * 60 * 0.82));
      if (st.primed && !cooled) {
        primedBanksCount += 1;
        hotSpecialistTokens += tok;
      }
      const tracked = this.liveStates.get(id);
      const liveState: FabricBankLiveState =
        tracked === "queued" || tracked === "pacing" || tracked === "priming" || tracked === "error"
          ? tracked
          : st.primed
            ? cooled
              ? "cooled"
              : "warm"
            : "standby";
      banks.push({ id, label: st.label, status: st, idleSec, needsKeepWarm, liveState });
    }

    const rolling = this.getRolling60sInputTokens();
    const tpmUtilizationPct = Number(Math.min(100, (rolling / Math.max(1, this.tpmLimitPerMin)) * 100).toFixed(1));

    return {
      enabled: this.banks.size > 0,
      active: this.active && this.banks.size > 0,
      priming: this.primingNow,
      totalBrains: 1 + this.banks.size,
      specialistBanksCount: this.banks.size,
      primedBanksCount,
      activeBrains: 1 + (this.active ? primedBanksCount : 0),
      combinedContextPoolTokens: brainATokens + specialistTokens,
      hotContextPoolTokens: brainATokens + (this.active ? hotSpecialistTokens : 0),
      rolling60sInputTokens: rolling,
      tpmLimitTokensPerMin: this.tpmLimitPerMin,
      tpmUtilizationPct,
      keepWarmIntervalMin: this.safeKeepWarmMin,
      banks,
    };
  }

  getTotalUsd(): number {
    let total = 0;
    for (const { brain } of this.banks.values()) {
      total += brain.getStatus().totalUsd;
    }
    return Number(total.toFixed(5));
  }

  /**
   * Prime all attached specialist banks while obeying SubQ's empirical rolling 60s ITPM ceiling:
   * - Emits live per-bank `queued | pacing | priming | warm | error` events so HUD loading donuts update in real time.
   * - Accounts for already-consumed rolling 60s tokens (e.g. Brain A prime) and ~1.25x code token density.
   * - Refreshes unprimed or cooled (>= 4.5m idle) banks; preserves already-warm banks unless `forceRewarm` is true.
   */
  async primeAll(
    signal?: AbortSignal,
    onEvent?: (evt: FabricPrimeEvent) => void,
    forceRewarm = false
  ): Promise<SpecialistStatus[]> {
    const list = Array.from(this.banks.values());
    if (list.length === 0) return [];
    this.active = true;
    this.primingNow = true;

    const now = Date.now();
    const needsPrime = (b: { id: string; brain: SpecialistBrain }) => {
      const st = b.brain.getStatus();
      if (forceRewarm || !st.primed || st.keepwarmHalted) return true;
      const idleMs = st.lastCacheTouchAt ? now - st.lastCacheTouchAt : Infinity;
      return idleMs >= 270_000; // Re-warm if cooled past 4.5 min
    };

    const targets = list.filter(needsPrime);
    for (const b of list) {
      const st = b.brain.getStatus();
      const willPrime = targets.includes(b);
      const state: FabricBankLiveState = willPrime ? "queued" : "warm";
      this.liveStates.set(b.id, state);
      onEvent?.({
        type: "bank_state",
        bankId: b.id,
        label: st.label,
        state,
        estTokens: st.lastMeasuredPromptTokens || st.estTokens,
        ...(st.primed && !willPrime
          ? { measuredTokens: st.lastMeasuredPromptTokens || st.estTokens, cachePct: st.lastCachePct }
          : {}),
      });
    }

    if (targets.length === 0) {
      this.primingNow = false;
      return list.map((b) => b.brain.getStatus());
    }

    const primeSingle = async (b: { id: string; brain: SpecialistBrain }) => {
      const st0 = b.brain.getStatus();
      const t0 = Date.now();
      const estReal = st0.lastMeasuredPromptTokens || Math.round(st0.estTokens * 1.15);
      const reservation = this.reserveInFlightTokens(estReal);
      this.liveStates.set(b.id, "priming");
      onEvent?.({
        type: "bank_state",
        bankId: b.id,
        label: st0.label,
        state: "priming",
        estTokens: st0.lastMeasuredPromptTokens || st0.estTokens,
      });
      let retryCountdown: ReturnType<typeof setInterval> | null = null;
      const clearRetryCountdown = () => {
        if (retryCountdown) {
          clearInterval(retryCountdown);
          retryCountdown = null;
        }
      };
      const onRetry = (_attempt: number, _reason: string, waitMs: number) => {
        clearRetryCountdown();
        const totalSec = Math.max(1, Math.ceil(waitMs / 1000));
        let remSec = totalSec;
        this.liveStates.set(b.id, "pacing");
        onEvent?.({
          type: "pace_tick",
          bankId: b.id,
          label: st0.label,
          state: "pacing",
          estTokens: st0.lastMeasuredPromptTokens || st0.estTokens,
          paceWaitSec: remSec,
          paceTotalSec: totalSec,
        });
        retryCountdown = setInterval(() => {
          remSec = Math.max(0, remSec - 1);
          if (remSec <= 0) {
            clearRetryCountdown();
            this.liveStates.set(b.id, "priming");
            onEvent?.({
              type: "bank_state",
              bankId: b.id,
              label: st0.label,
              state: "priming",
              estTokens: st0.lastMeasuredPromptTokens || st0.estTokens,
            });
            return;
          }
          onEvent?.({
            type: "pace_tick",
            bankId: b.id,
            label: st0.label,
            state: "pacing",
            estTokens: st0.lastMeasuredPromptTokens || st0.estTokens,
            paceWaitSec: remSec,
            paceTotalSec: totalSec,
          });
        }, 1_000);
      };
      try {
        const st =
          st0.primed && !forceRewarm && !st0.keepwarmHalted
            ? (await b.brain.keepWarmPing(signal), b.brain.getStatus())
            : await b.brain.prime(signal, true, onRetry);
        clearRetryCountdown();
        const measured = st.lastMeasuredPromptTokens || st.estTokens;
        reservation.settle(measured);
        this.liveStates.set(b.id, "warm");
        onEvent?.({
          type: "bank_state",
          bankId: b.id,
          label: st.label,
          state: "warm",
          estTokens: st.estTokens,
          measuredTokens: measured,
          cachePct: st.lastCachePct,
          elapsedMs: Date.now() - t0,
        });
      } catch (err) {
        clearRetryCountdown();
        reservation.settle(undefined);
        if (signal?.aborted) {
          this.liveStates.set(b.id, st0.primed ? "warm" : "standby");
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        this.liveStates.set(b.id, "error");
        onEvent?.({
          type: "bank_state",
          bankId: b.id,
          label: st0.label,
          state: "error",
          estTokens: st0.estTokens,
          error: msg,
        });
      }
    };

    try {
      const totalUnprimedRealEst = targets.reduce(
        (s, b) => s + (b.brain.getStatus().lastMeasuredPromptTokens || Math.round(b.brain.getStatus().estTokens * 1.15)),
        0
      );
      const rollingNow = this.getRolling60sInputTokens();
      const safeCap = Math.round(this.tpmLimitPerMin * 0.88);
      if (targets.length > 1 && rollingNow + totalUnprimedRealEst <= safeCap) {
        await Promise.all(targets.map((b) => primeSingle(b)));
        return list.map((b) => b.brain.getStatus());
      }

      for (const b of targets) {
        if (signal?.aborted) throw new Error("SPxF priming cancelled.");
        const st0 = b.brain.getStatus();
        const bankRealEst = st0.lastMeasuredPromptTokens || Math.round(st0.estTokens * 1.15);
        // If priming this bank would exceed the rolling 60s ITPM cap, pause cleanly with 1s live countdown ticks.
        let initialPaceTotalSec = 0;
        while (!signal?.aborted) {
          const rolling = this.getRolling60sInputTokens();
          if (rolling === 0 || rolling + bankRealEst <= safeCap) break;
          const oldestAt = this.tpmLedger[0]?.at ?? Date.now();
          const remainingMs = Math.max(1_000, Math.min(63_000, oldestAt + 62_500 - Date.now()));
          const paceWaitSec = Math.ceil(remainingMs / 1000);
          if (initialPaceTotalSec === 0) initialPaceTotalSec = paceWaitSec;
          this.liveStates.set(b.id, "pacing");
          onEvent?.({
            type: "pace_tick",
            bankId: b.id,
            label: st0.label,
            state: "pacing",
            estTokens: st0.lastMeasuredPromptTokens || st0.estTokens,
            paceWaitSec,
            paceTotalSec: Math.max(initialPaceTotalSec, paceWaitSec),
          });
          const sleepMs = Math.min(1_000, remainingMs);
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, sleepMs);
            signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(t);
                reject(new Error("SPxF priming cancelled."));
              },
              { once: true }
            );
          });
        }
        await primeSingle(b);
        // SPxF interleaved staircase keep-warm: if an earlier already-warm bank crossed 3m05s idle
        // during multi-bank cold priming, refresh it before moving on so zero banks evict mid-staircase.
        if (!signal?.aborted) {
          await this.keepWarmStalestBank(signal, true).catch(() => {});
        }
      }
      return list.map((b) => b.brain.getStatus());
    } finally {
      this.primingNow = false;
      for (const b of list) {
        const cur = this.liveStates.get(b.id);
        if (cur === "queued" || cur === "pacing" || cur === "priming") {
          this.liveStates.set(b.id, b.brain.getStatus().primed ? "warm" : "standby");
        }
      }
    }
  }

  /**
   * Stage-1 zero-cost local index pre-check (<1ms, $0) ranking attached frozen banks by IDF-weighted
   * path & declared-symbol specificity (tokens unique to 1 bank weigh 3x higher than generic words present across many banks).
   */
  rankBanksByLocalIndex(
    query: string
  ): Array<{ bankId: string; label: string; score: number; matchedTokens: string[]; primed: boolean }> {
    const entries = Array.from(this.banks.values());
    if (entries.length <= 1) {
      return entries.map(({ id, brain }) => {
        const st = brain.getStatus();
        const m = brain.scoreLocalIndexMatch(query);
        return { bankId: id, label: st.label, score: m.score, matchedTokens: m.matchedTokens, primed: st.primed };
      });
    }
    const stop = new Set([
      "the", "and", "for", "with", "that", "this", "from", "into", "onto", "your", "make", "add",
      "build", "create", "show", "using", "live", "canvas", "panel", "button", "mode", "tool",
      "real", "simple", "plus", "over", "lines", "which", "used", "tiny", "badge",
    ]);
    const qTokens = Array.from(
      new Set(
        query
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((t) => t.length >= 3 && !stop.has(t))
      )
    );
    const bankHits = entries.map(({ id, brain }) => {
      const hits: Array<{ tok: string; kind: "path" | "symbol" }> = [];
      for (const tok of qTokens) {
        const kind = brain.classifyTokenMatch(tok);
        if (kind !== "none") hits.push({ tok, kind });
      }
      return { id, brain, hits };
    });
    const docFreq = new Map<string, number>();
    for (const bh of bankHits) {
      for (const h of bh.hits) {
        docFreq.set(h.tok, (docFreq.get(h.tok) ?? 0) + 1);
      }
    }
    const totalBanks = entries.length;
    const avgVocab =
      entries.reduce((sum, e) => sum + Math.max(1, e.brain.getIndexVocabSize()), 0) / Math.max(1, totalBanks);
    const ranked = bankHits.map(({ id, brain, hits }) => {
      const st = brain.getStatus();
      const vocabNorm = 0.65 + 0.35 * (Math.max(1, brain.getIndexVocabSize()) / Math.max(1, avgVocab));
      let score = 0;
      const matchedTokens: string[] = [];
      for (const h of hits) {
        const df = docFreq.get(h.tok) ?? 1;
        // Pure cross-bank IDF specificity: unique bank token (df=1) carries full weight; ubiquity decays cleanly
        const specificity = df === 1 ? 3 : df === 2 ? 1.4 : Math.max(0.2, 1 / df);
        const base = h.kind === "path" ? 1.4 : 1.0;
        const lenBonus = h.tok.length >= 5 && df <= 2 ? 1.25 : 1.0;
        if (df < totalBanks || totalBanks <= 2) {
          score += (base * specificity * lenBonus) / vocabNorm;
          matchedTokens.push(h.tok);
        }
      }
      return {
        bankId: id,
        label: st.label,
        score: Number(score.toFixed(2)),
        matchedTokens,
        primed: st.primed,
      };
    });
    ranked.sort((a, b) => b.score - a.score || (b.primed ? 1 : 0) - (a.primed ? 1 : 0));
    return ranked;
  }

  async consult(question: string, bankId?: string, signal?: AbortSignal): Promise<SpecialistConsultResult & { bankId: string }> {
    let entry = bankId ? this.banks.get(bankId) : undefined;
    if (!entry && !bankId) {
      const top = this.rankBanksByLocalIndex(question)[0];
      entry = top ? this.banks.get(top.bankId) : this.banks.values().next().value;
    }
    if (!entry) {
      throw new Error(bankId ? `Specialist bank "${bankId}" not found in SPxF Staged Context Set.` : "No Specialist banks attached to SPxF Staged Context Set.");
    }
    this.active = true;
    const st0 = entry.brain.getStatus();
    const estTok = st0.lastMeasuredPromptTokens || st0.estTokens;
    // Reserve ITPM at dispatch start (reconciled on completion) so live consults never collide with background warmers
    const reservation = this.reserveInFlightTokens(estTok);
    try {
      const res = await entry.brain.consult(question, signal);
      reservation.settle(res.usage.promptTokens || estTok);
      this.liveStates.set(entry.id, "warm");
      return { ...res, bankId: entry.id };
    } catch (err) {
      reservation.settle(undefined);
      throw err;
    }
  }

  /**
   * Deadline-driven TPM-aware keep-warm sweep:
   * Computes each primed bank's remaining TTL margin and total sweep time under the rolling 60s ITPM budget,
   * refreshing the bank with the earliest expiry deadline strictly when needed.
   */
  async keepWarmStalestBank(
    signal?: AbortSignal,
    allowDuringPrime = false
  ): Promise<{ bankId: string; cachePct: number; halted: boolean; elapsedMs: number; usd: number } | null> {
    if (!this.active || (this.primingNow && !allowDuringPrime)) return null;
    const now = Date.now();
    const ttlBudgetMs = 285_000; // Conservative 4m45s margin inside SubQ's 5m deterministic survival zone
    const safeWindowCap = Math.max(1_500_000, Math.floor(this.tpmLimitPerMin * 0.84));
    let totalPrimedTok = 0;
    let primedCount = 0;
    for (const { brain } of this.banks.values()) {
      const st = brain.getStatus();
      if (st.primed && !st.keepwarmHalted) {
        primedCount++;
        totalPrimedTok += st.lastMeasuredPromptTokens || st.estTokens;
      }
    }
    if (primedCount === 0) return null;
    // Dynamic deadline horizon: start warming with an extra window of headroom so all 7 banks stay green during active multi-stage builds
    const sweepWindows = Math.max(1, Math.ceil(totalPrimedTok / safeWindowCap));
    const deadlineHorizonMs = Math.min(195_000, Math.max(95_000, sweepWindows * 50_000 + 40_000));

    let mostUrgent: { id: string; brain: SpecialistBrain; remainingMs: number; tok: number } | null = null;
    for (const { id, brain } of this.banks.values()) {
      const st = brain.getStatus();
      if (!st.primed || st.busy || st.keepwarmHalted || !st.lastCacheTouchAt) continue;
      const idleMs = now - st.lastCacheTouchAt;
      const remainingMs = ttlBudgetMs - idleMs;
      if (remainingMs > deadlineHorizonMs) continue;
      const tok = st.lastMeasuredPromptTokens || st.estTokens;
      if (!mostUrgent || remainingMs < mostUrgent.remainingMs) {
        mostUrgent = { id, brain, remainingMs, tok };
      }
    }
    if (!mostUrgent) return null;
    const tpmCapFrac = mostUrgent.remainingMs < 75_000 ? 0.9 : 0.86;
    if (!this.canFitInTpmBudget(mostUrgent.tok, tpmCapFrac)) {
      return null; // Wait for rolling TPM window to clear instead of tripping 429
    }
    const reservation = this.reserveInFlightTokens(mostUrgent.tok);
    try {
      const ping = await mostUrgent.brain.keepWarmPing(signal);
      reservation.settle(mostUrgent.tok);
      if (ping.halted) {
        this.liveStates.set(mostUrgent.id, "cooled");
      }
      return { bankId: mostUrgent.id, ...ping };
    } catch (err) {
      reservation.settle(undefined);
      throw err;
    }
  }
}

function sanitizeBankId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 28);
  return cleaned || "bank_1";
}
