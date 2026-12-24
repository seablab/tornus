import { exec } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ViteDevServer } from "vite";
import type { TornusManifest } from "./manifest";
import type { ReferenceDeltaMetrics } from "./referenceMetrics";

export interface LiveRuntimeSnapshot {
  adapter: string;
  timestamp: string;
  [key: string]: unknown;
}

export type RenderProbeMode = "viewport" | "pathtrace" | "turntable";

export interface RenderProbeCamera {
  position: [number, number, number];
  lookAt: [number, number, number];
  fov?: number;
}

export interface RenderProbePixelStats {
  width: number;
  height: number;
  meanR: number;
  meanG: number;
  meanB: number;
  meanLuminance: number;
  luminanceStdDev: number;
  blueToRedRatio: number;
  nonBlackPct: number;
  clippedHighlightPct?: number;
  crushedShadowPct?: number;
  saturationMean?: number;
  /** Percentage of pixels with exact `R === 0 && G === 0 && B === 0`. */
  exactZeroPct?: number;
  /** Largest non-letterbox contiguous exact-zero `(0,0,0)` silhouette island (%) surrounded by lit pixels (`meanLum >= 32`). */
  largestBlackHoleIslandPct?: number;
}

export interface RenderProbeRequest {
  mode: RenderProbeMode;
  camera?: RenderProbeCamera;
  /** Optional Layer-2 module/recipe ID to isolate on the Asset Bench turntable. */
  targetModule?: string;
  /** Samples per pixel when capturing a path-traced reference oracle (WebGPUPathTracer, Cycles, Unreal Path Tracer). */
  samples?: number;
  maxBounces?: number;
  resolution?: [number, number];
  /** Capture a paired path-traced reference frame alongside the fast real-time viewport frame. */
  includeReference?: boolean;
  label?: string;
}

export interface RenderProbeResult {
  ok: boolean;
  mode: RenderProbeMode;
  /** Absolute path on disk to the captured primary frame PNG/JPEG (populated once persisted). */
  imagePath?: string;
  /** Inline base64 PNG/JPEG payload (used by browser HUD / HTTP bridges before disk persistence). */
  imageBase64?: string;
  mimeType?: "image/png" | "image/jpeg";
  width?: number;
  height?: number;
  /** Optional raw RGBA8 buffer (base64 or Uint8Array) for server-side perceptual delta & heatmap synthesis. */
  rgbaBase64?: string;
  renderMs: number;
  /** Optional paired unbiased path-traced reference frame (Three.js WebGPUPathTracer, Blender Cycles, Unreal Path Tracer). */
  referenceImagePath?: string;
  referenceImageBase64?: string;
  referenceRgbaBase64?: string;
  referenceSamples?: number;
  referenceRenderMs?: number;
  /** Optional 3-panel Real-Time | Reference | Perceptual Delta Heatmap PNG path. */
  comparisonStripPath?: string;
  pixelStats?: RenderProbePixelStats;
  referenceDelta?: ReferenceDeltaMetrics;
  liveState?: LiveRuntimeSnapshot | Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
  error?: string;
}

export type RenderProbeExecutor = (
  spec: RenderProbeRequest,
  signal?: AbortSignal
) => Promise<RenderProbeResult>;

/**
 * Runtime-agnostic Host Adapter contract.
 * Any runtime—browser (Vite HMR), Python/CLI tool, Blender, Unreal, Godot, or native app—
 * plugs into Tornus by implementing these lightweight operations.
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
  /**
   * Capture a visual render probe (real-time viewport, isolated Asset Bench turntable, and/or
   * unbiased path-traced reference oracle) from the live host runtime.
   */
  renderProbe?(spec: RenderProbeRequest, signal?: AbortSignal): Promise<RenderProbeResult>;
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
  private probeExecutor: RenderProbeExecutor | null = null;

  constructor(private readonly verifySpec?: TornusManifest["verify"]) {}

  /** Bind a live browser/CDP render-probe executor so Look-Dev loops can capture WebGPU/DOM frames directly. */
  attachProbeExecutor(executor: RenderProbeExecutor | null): void {
    this.probeExecutor = executor;
  }

  hasProbeExecutor(): boolean {
    return this.probeExecutor !== null;
  }

  async renderProbe(spec: RenderProbeRequest, signal?: AbortSignal): Promise<RenderProbeResult> {
    if (!this.probeExecutor) {
      return {
        ok: false,
        mode: spec.mode,
        renderMs: 0,
        error: "No live browser or CDP render-probe executor is attached to ViteBrowserAdapter.",
      };
    }
    return this.probeExecutor(spec, signal);
  }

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
    private readonly verifySpec?: TornusManifest["verify"],
    private readonly probeUrl?: string
  ) {}

  hasRenderProbe(): boolean {
    return Boolean(this.probeUrl);
  }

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

  async renderProbe(spec: RenderProbeRequest, signal?: AbortSignal): Promise<RenderProbeResult> {
    if (!this.probeUrl) {
      return {
        ok: false,
        mode: spec.mode,
        renderMs: 0,
        error: "No probeUrl configured in tornus.json (expected adapter.probeUrl for POST /render-probe).",
      };
    }
    const timeoutMs = spec.mode === "pathtrace" || spec.includeReference ? 120_000 : 25_000;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const onAbort = () => ac.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const t0 = performance.now();
    try {
      const resp = await fetch(this.probeUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(spec),
        signal: ac.signal,
      });
      const elapsed = Math.round(performance.now() - t0);
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        return {
          ok: false,
          mode: spec.mode,
          renderMs: elapsed,
          error: `HTTP ${resp.status} from ${this.probeUrl}: ${text.slice(0, 240)}`,
        };
      }
      const data = (await resp.json()) as Record<string, unknown>;
      return {
        ok: data.ok !== false,
        mode: spec.mode,
        imagePath: typeof data.imagePath === "string" ? data.imagePath : undefined,
        imageBase64: typeof data.imageBase64 === "string" ? data.imageBase64 : undefined,
        mimeType: data.mimeType === "image/jpeg" ? "image/jpeg" : "image/png",
        width: typeof data.width === "number" ? data.width : undefined,
        height: typeof data.height === "number" ? data.height : undefined,
        rgbaBase64: typeof data.rgbaBase64 === "string" ? data.rgbaBase64 : undefined,
        renderMs: typeof data.renderMs === "number" ? data.renderMs : elapsed,
        referenceImagePath: typeof data.referenceImagePath === "string" ? data.referenceImagePath : undefined,
        referenceImageBase64: typeof data.referenceImageBase64 === "string" ? data.referenceImageBase64 : undefined,
        referenceRgbaBase64: typeof data.referenceRgbaBase64 === "string" ? data.referenceRgbaBase64 : undefined,
        referenceSamples: typeof data.referenceSamples === "number" ? data.referenceSamples : undefined,
        referenceRenderMs: typeof data.referenceRenderMs === "number" ? data.referenceRenderMs : undefined,
        pixelStats:
          data.pixelStats && typeof data.pixelStats === "object"
            ? (data.pixelStats as RenderProbePixelStats)
            : undefined,
        referenceDelta:
          data.referenceDelta && typeof data.referenceDelta === "object"
            ? (data.referenceDelta as ReferenceDeltaMetrics)
            : undefined,
        liveState:
          data.liveState && typeof data.liveState === "object"
            ? (data.liveState as Record<string, unknown>)
            : null,
        metadata:
          data.metadata && typeof data.metadata === "object"
            ? (data.metadata as Record<string, unknown>)
            : undefined,
        error: typeof data.error === "string" ? data.error : undefined,
      };
    } catch (err) {
      return {
        ok: false,
        mode: spec.mode,
        renderMs: Math.round(performance.now() - t0),
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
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
    return new HttpHostAdapter(
      manifest?.adapter?.stateUrl,
      manifest?.adapter?.reloadUrl,
      manifest?.verify,
      manifest?.adapter?.probeUrl
    );
  }
  if (kind === "noop") {
    return new NoopHostAdapter(manifest?.verify);
  }
  return new ViteBrowserAdapter(manifest?.verify);
}
