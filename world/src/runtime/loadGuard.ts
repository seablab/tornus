/**
 * WebGPU Startup Crash & Driver-Reset (TDR) Safe-Mode Guard.
 *
 * Adapted from `Zicore/swash` (`src/app/loadGuard.ts` and `docs/notes/gpu-load.md`),
 * MIT License — Copyright (c) 2026 Zicore.
 *
 * Why this exists:
 * When an older laptop driver or heavy startup shader resets the GPU (Windows TDR / Dawn GPU-process
 * watchdog), Chrome or Edge terminates the page or entire browser abruptly without firing `pagehide`.
 * Recording an in-flight boot marker in `localStorage`, clearing it on `pagehide` (normal tab close /
 * reload) AND once the first WebGPU frame completes, lets the next visit detect a genuine mid-boot
 * GPU crash and start automatically in safe `"balanced"` quality instead of crash-looping.
 */

export const DEFAULT_LOAD_GUARD_KEY = "tornus.webgpu.loading.v1";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface UnfinishedBootRecord {
  /** Epoch timestamp (ms) when the unfinished boot began. */
  since: number;
  /** Optional scenario identifier that was booting when the crash occurred. */
  scenario?: string;
}

export interface LoadGuardOptions {
  storage?: StorageLike | null;
  key?: string;
  scenario?: string;
  eventTarget?: {
    addEventListener(type: string, listener: () => void): void;
    removeEventListener(type: string, listener: () => void): void;
  } | null;
}

function resolveDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Private browsing or sandboxed iframe without localStorage
  }
  return null;
}

function resolveDefaultEventTarget(): LoadGuardOptions["eventTarget"] {
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    return window;
  }
  return null;
}

/**
 * Check whether the previous visit disappeared mid-boot without firing `pagehide` or completing
 * its first rendered frame. Immediately clears the stored marker so safe-mode recovery runs once
 * rather than latching permanently.
 */
export function consumeUnfinishedBootLoad(opts?: LoadGuardOptions): UnfinishedBootRecord | null {
  const storage = opts?.storage !== undefined ? opts.storage : resolveDefaultStorage();
  const key = opts?.key ?? DEFAULT_LOAD_GUARD_KEY;
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    storage.removeItem(key);
    const parsed = JSON.parse(raw) as Partial<UnfinishedBootRecord> | null;
    if (parsed && typeof parsed.since === "number" && Number.isFinite(parsed.since)) {
      return {
        since: parsed.since,
        ...(typeof parsed.scenario === "string" ? { scenario: parsed.scenario } : {}),
      };
    }
  } catch {
    // Ignore storage or JSON errors
  }
  return null;
}

/**
 * Mark a WebGPU boot as in progress. Automatically clears the mark on `pagehide` (normal navigation,
 * reload, or tab close) so only an abrupt GPU-process / browser crash leaves the mark behind.
 * Returns an idempotent `complete()` callback to invoke once the first frame renders.
 */
export function beginBootLoadGuard(opts?: LoadGuardOptions): () => void {
  const storage = opts?.storage !== undefined ? opts.storage : resolveDefaultStorage();
  const key = opts?.key ?? DEFAULT_LOAD_GUARD_KEY;
  const target = opts?.eventTarget !== undefined ? opts.eventTarget : resolveDefaultEventTarget();
  let finished = false;

  const complete = (): void => {
    if (finished) return;
    finished = true;
    if (target) {
      try {
        target.removeEventListener("pagehide", complete);
      } catch {
        // Ignore
      }
    }
    if (storage) {
      try {
        storage.removeItem(key);
      } catch {
        // Ignore
      }
    }
  };

  if (storage) {
    try {
      const record: UnfinishedBootRecord = {
        since: Date.now(),
        ...(opts?.scenario ? { scenario: opts.scenario } : {}),
      };
      storage.setItem(key, JSON.stringify(record));
    } catch {
      // Private mode: guard acts as a no-op
    }
  }

  if (target) {
    try {
      target.addEventListener("pagehide", complete);
    } catch {
      // Ignore
    }
  }

  return complete;
}

/**
 * Listen to WebGPU `device.lost` for unexpected driver resets (ignoring intentional `"destroyed"`
 * teardown) so the runtime can flag device loss and avoid issuing dead GPU commands.
 */
export function attachWebGpuDeviceLostGuard(
  device: unknown,
  onUnexpectedLoss: (info: { reason: string; message: string }) => void
): void {
  if (!device || typeof device !== "object") return;
  const lostPromise = (device as { lost?: Promise<{ reason?: string; message?: string }> }).lost;
  if (!lostPromise || typeof lostPromise.then !== "function") return;
  void lostPromise
    .then((info) => {
      const reason = String(info?.reason ?? "unknown");
      if (reason === "destroyed") return;
      onUnexpectedLoss({
        reason,
        message: String(info?.message ?? "WebGPU device lost unexpectedly"),
      });
    })
    .catch(() => {
      // Ignore rejected lost promises during shutdown
    });
}
