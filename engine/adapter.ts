import { exec } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ViteDevServer } from "vite";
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
 * When attached to the running ViteDevServer, reload() also acts as a deterministic fallback if OS
 * file-watch events (FSEvents/inotify/sandboxed mounts) are delayed or suppressed, ensuring new,
 * edited, and undone Layer-2 files always invalidate import.meta.glob and push HMR updates.
 */
export class ViteBrowserAdapter implements HostAdapter {
  readonly id = "vite-browser";
  readonly kind = "vite" as const;

  private viteServer: ViteDevServer | null = null;
  private rootDir: string | null = null;
  private readonly recentWatcherEvents = new Map<string, number>();
  private emittingSynthetic = false;

  constructor(private readonly verifySpec?: TornusManifest["verify"]) {}

  /** Bind the active ViteDevServer so reload() can guarantee HMR delivery when OS watchers are silent. */
  attachViteServer(server: ViteDevServer, rootDir: string): void {
    this.viteServer = server;
    try {
      this.rootDir = fs.realpathSync(rootDir);
    } catch {
      this.rootDir = path.resolve(rootDir);
    }
    const recordOsEvent = (filePath: unknown) => {
      if (this.emittingSynthetic || typeof filePath !== "string") return;
      const norm = this.normalizeAbsPath(filePath);
      const now = Date.now();
      this.recentWatcherEvents.set(norm, now);
      if (this.recentWatcherEvents.size > 128) {
        for (const [k, ts] of this.recentWatcherEvents) {
          if (now - ts > 10_000) this.recentWatcherEvents.delete(k);
        }
      }
    };
    server.watcher.on("add", recordOsEvent);
    server.watcher.on("change", recordOsEvent);
    server.watcher.on("unlink", recordOsEvent);
  }

  private normalizeAbsPath(filePath: string): string {
    return path.resolve(filePath).split(path.sep).join("/");
  }

  async snapshot(): Promise<LiveRuntimeSnapshot | null> {
    // Browser HUD sends collectLiveSnapshot() directly with each /api/tornus/mutate POST
    return null;
  }

  async verify(rootDir: string, changedFiles: string[]): Promise<string[]> {
    if (!this.verifySpec?.command) return [];
    return runShellVerifyCommand(this.verifySpec.command, rootDir, changedFiles, this.verifySpec.timeoutMs);
  }

  async reload(changedFiles: string[]): Promise<{ reloaded: boolean; detail?: string }> {
    if (!this.viteServer || !this.rootDir || changedFiles.length === 0) {
      return {
        reloaded: true,
        detail: `Vite HMR watching ${changedFiles.length} file(s)`,
      };
    }

    // Give native OS file watchers a brief window to fire naturally so we never double-emit on normal hosts.
    await new Promise((resolve) => setTimeout(resolve, 120));

    let triggered = 0;
    const now = Date.now();
    for (const rel of changedFiles) {
      const abs = path.resolve(this.rootDir, rel);
      const norm = this.normalizeAbsPath(abs);
      const lastOsEvent = this.recentWatcherEvents.get(norm) ?? 0;
      if (now - lastOsEvent < 1500) {
        continue;
      }

      const exists = fs.existsSync(abs);
      let eventType: "add" | "change" | "unlink";
      if (!exists) {
        eventType = "unlink";
      } else {
        const clientGraph = (
          this.viteServer as ViteDevServer & {
            environments?: { client?: { moduleGraph?: { getModulesByFile?: (f: string) => Set<unknown> | undefined } } };
          }
        ).environments?.client?.moduleGraph;
        const known =
          clientGraph?.getModulesByFile?.(norm) ?? this.viteServer.moduleGraph?.getModulesByFile?.(norm);
        eventType = known && known.size > 0 ? "change" : "add";
      }

      this.emittingSynthetic = true;
      try {
        this.viteServer.watcher.emit(eventType, abs);
        triggered++;
      } finally {
        this.emittingSynthetic = false;
      }
    }

    return {
      reloaded: true,
      detail:
        triggered > 0
          ? `Vite HMR triggered directly for ${triggered}/${changedFiles.length} file(s)`
          : `Vite HMR watching ${changedFiles.length} file(s)`,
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
