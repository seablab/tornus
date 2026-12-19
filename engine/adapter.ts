import { exec } from "node:child_process";
import type { TornusManifest } from "./manifest";

export interface LiveRuntimeSnapshot {
  adapter: string;
  timestamp: string;
  [key: string]: unknown;
}

/**
 * Runtime-agnostic Host Adapter contract.
 * Any runtime—browser (Vite HMR), Python/CLI tool, native desktop app, or game engine (Godot/Unity)—
 * plugs into Tornus by implementing these 3 lightweight operations.
 */
export interface HostAdapter {
  readonly id: string;
  readonly kind: "vite" | "http" | "noop";
  /** Pull a compact live snapshot of what is currently running and visible to the user. */
  snapshot(): Promise<LiveRuntimeSnapshot | null>;
  /** Run an optional language/runtime-specific verification command (e.g. py_compile, cargo check). */
  verify?(rootDir: string, changedFiles: string[]): Promise<string[]>;
  /** Signal the live runtime to hot-reload changed Layer-2 files without resetting user state. */
  reload(changedFiles: string[]): Promise<{ reloaded: boolean; detail?: string }>;
}

/** Execute a manifest-declared verification command cleanly across macOS, Linux, and Windows with a hard timeout. */
export async function runShellVerifyCommand(
  command: string,
  rootDir: string,
  changedFiles: string[],
  timeoutMs = 20_000
): Promise<string[]> {
  const env = {
    ...process.env,
    TORNUS_CHANGED_FILES: changedFiles.join(" "),
  };
  const runOnce = (cmd: string) =>
    new Promise<{ ok: boolean; output: string }>((resolve) => {
      exec(cmd, { cwd: rootDir, timeout: timeoutMs, env }, (err, stdout, stderr) => {
        if (!err) {
          resolve({ ok: true, output: "" });
          return;
        }
        const combined = [stderr, stdout, err.message]
          .map((s) => String(s || "").trim())
          .filter(Boolean)
          .join("\n")
          .slice(0, 1200);
        resolve({ ok: false, output: combined });
      });
    });

  let res = await runOnce(command);
  // On native Windows, Python is often installed as `python` rather than `python3`.
  if (!res.ok && process.platform === "win32" && /^\s*python3\b/.test(command)) {
    const winRes = await runOnce(command.replace(/^\s*python3\b/, "python"));
    if (winRes.ok) return [];
    res = winRes;
  }
  return res.ok ? [] : [`Manifest verify command failed (${command}): ${res.output}`];
}

/**
 * Browser / Vite HMR adapter:
 * Browser HUD pushes rich DOM + Three.js snapshots per request, and Vite watches disk for instant HMR.
 */
export class ViteBrowserAdapter implements HostAdapter {
  readonly id = "vite-browser";
  readonly kind = "vite" as const;

  constructor(private readonly verifySpec?: TornusManifest["verify"]) {}

  async snapshot(): Promise<LiveRuntimeSnapshot | null> {
    // Browser HUD sends collectLiveSnapshot() directly with each /api/tornus/mutate POST
    return null;
  }

  async verify(rootDir: string, changedFiles: string[]): Promise<string[]> {
    if (!this.verifySpec?.command) return [];
    return runShellVerifyCommand(this.verifySpec.command, rootDir, changedFiles, this.verifySpec.timeoutMs);
  }

  async reload(changedFiles: string[]): Promise<{ reloaded: boolean; detail?: string }> {
    return {
      reloaded: true,
      detail: `Vite HMR watching ${changedFiles.length} file(s)`,
    };
  }
}

/**
 * Universal local HTTP Host Adapter for non-browser runtimes (Python, Godot, Electron, Rust/Go, TUI/CLI daemons).
 * Expects two lightweight JSON endpoints declared in `tornus.json`:
 *   GET  adapter.stateUrl  -> JSON snapshot of current runtime state, UI/scene summary, and recent errors
 *   POST adapter.reloadUrl -> { filesChanged: string[] } triggering in-process hot-reload
 */
export class HttpHostAdapter implements HostAdapter {
  readonly id = "http-host";
  readonly kind = "http" as const;

  constructor(
    private readonly stateUrl?: string,
    private readonly reloadUrl?: string,
    private readonly verifySpec?: TornusManifest["verify"]
  ) {}

  async snapshot(): Promise<LiveRuntimeSnapshot | null> {
    if (!this.stateUrl) return null;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 2500);
    try {
      const resp = await fetch(this.stateUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: ac.signal,
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as Record<string, unknown>;
      return {
        adapter: this.id,
        timestamp: new Date().toISOString(),
        ...data,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async verify(rootDir: string, changedFiles: string[]): Promise<string[]> {
    if (!this.verifySpec?.command) return [];
    return runShellVerifyCommand(this.verifySpec.command, rootDir, changedFiles, this.verifySpec.timeoutMs);
  }

  async reload(changedFiles: string[]): Promise<{ reloaded: boolean; detail?: string }> {
    if (!this.reloadUrl) {
      return { reloaded: false, detail: "No reloadUrl configured in tornus.json" };
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3000);
    try {
      const resp = await fetch(this.reloadUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filesChanged: changedFiles }),
        signal: ac.signal,
      });
      const text = await resp.text();
      return {
        reloaded: resp.ok,
        detail: text.slice(0, 200) || `HTTP ${resp.status}`,
      };
    } catch (err) {
      return {
        reloaded: false,
        detail: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Offline / test no-op host adapter. */
export class NoopHostAdapter implements HostAdapter {
  readonly id = "noop";
  readonly kind = "noop" as const;

  constructor(private readonly verifySpec?: TornusManifest["verify"]) {}

  async snapshot(): Promise<LiveRuntimeSnapshot | null> {
    return null;
  }

  async verify(rootDir: string, changedFiles: string[]): Promise<string[]> {
    if (!this.verifySpec?.command) return [];
    return runShellVerifyCommand(this.verifySpec.command, rootDir, changedFiles, this.verifySpec.timeoutMs);
  }

  async reload(): Promise<{ reloaded: boolean; detail?: string }> {
    return { reloaded: true, detail: "noop" };
  }
}

/** Instantiate the appropriate HostAdapter from a loaded manifest (defaults to Vite browser adapter). */
export function createHostAdapter(manifest: TornusManifest | null | undefined): HostAdapter {
  const kind = manifest?.adapter?.type ?? "vite";
  if (kind === "http") {
    return new HttpHostAdapter(manifest?.adapter?.stateUrl, manifest?.adapter?.reloadUrl, manifest?.verify);
  }
  if (kind === "noop") {
    return new NoopHostAdapter(manifest?.verify);
  }
  return new ViteBrowserAdapter(manifest?.verify);
}
