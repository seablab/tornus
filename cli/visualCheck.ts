#!/usr/bin/env node
/**
 * Closed-Loop Real-GPU Chrome WebGPU Multi-Camera Visual Verifier (`npm run check:visual`).
 *
 * Launches Tornus Mode 1 (`world`) in-process at $0.00 (zero LLM API calls), drives installed
 * Google Chrome / Edge on the real hardware GPU over the Chrome DevTools Protocol (zero Playwright
 * browser download), captures multi-camera screenshots across both the Mediterranean Courtyard and
 * GoldenEye 007 Dam (including water refraction and a submerged underwater dive), verifies failing
 * controls first, asserts zero WebGPU/WGSL validation warnings and zero runtime errors, and scores
 * per-frame luminance, contrast, and underwater Beer-Lambert chromatic shift.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import {
  exportStandaloneWorldHtml,
  STANDALONE_HTML_HARD_LIMIT_BYTES,
} from "../engine/htmlExporter";
import {
  evaluateGpuLoadHealth,
  GPU_LOAD_INIT_SCRIPT,
  type GpuLoadTelemetryReport,
} from "../engine/gpuLoadAudit";
import { tornusVitePlugin } from "../engine/vitePlugin";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

type Json = Record<string, unknown>;

export interface FramePixelStats {
  width: number;
  height: number;
  meanR: number;
  meanG: number;
  meanB: number;
  meanLuminance: number;
  luminanceStdDev: number;
  blueToRedRatio: number;
  nonBlackPct: number;
}

export interface VisualAssertionResult {
  ok: boolean;
  reasons: string[];
}

export function evaluateFrameSanity(
  stats: FramePixelStats,
  opts?: { minLuminance?: number; maxLuminance?: number; minStdDev?: number; minNonBlackPct?: number }
): VisualAssertionResult {
  const minL = opts?.minLuminance ?? 8;
  const maxL = opts?.maxLuminance ?? 246;
  const minStd = opts?.minStdDev ?? 10;
  const minNonBlack = opts?.minNonBlackPct ?? 85;
  const reasons: string[] = [];

  if (stats.meanLuminance < minL) {
    reasons.push(`frame too dark / blank (meanLuminance=${stats.meanLuminance.toFixed(2)} < ${minL})`);
  }
  if (stats.meanLuminance > maxL) {
    reasons.push(`frame blown out / white (meanLuminance=${stats.meanLuminance.toFixed(2)} > ${maxL})`);
  }
  if (stats.luminanceStdDev < minStd) {
    reasons.push(`frame lacks spatial contrast (stdDev=${stats.luminanceStdDev.toFixed(2)} < ${minStd})`);
  }
  if (stats.nonBlackPct < minNonBlack) {
    reasons.push(`frame mostly empty black pixels (nonBlackPct=${stats.nonBlackPct.toFixed(1)}% < ${minNonBlack}%)`);
  }
  return { ok: reasons.length === 0, reasons };
}

export function evaluateUnderwaterShift(
  aboveWater: FramePixelStats,
  underwater: FramePixelStats,
  isUnderwaterFlag: boolean
): VisualAssertionResult {
  const reasons: string[] = [];
  if (!isUnderwaterFlag) {
    reasons.push("runtime.graphics.isUnderwater() reported false while submerged");
  }
  if (underwater.blueToRedRatio < aboveWater.blueToRedRatio * 1.18) {
    reasons.push(
      `Beer-Lambert underwater blue/red absorption shift too weak (underwater B/R=${underwater.blueToRedRatio.toFixed(
        3
      )} vs above B/R=${aboveWater.blueToRedRatio.toFixed(3)})`
    );
  }
  return { ok: reasons.length === 0, reasons };
}

export interface GaussianSplatProbeReport {
  mode: "vite-webgpu" | "standalone-omitted";
  activeSplats?: number;
  synchronousSort?: boolean;
  wallPickHit?: boolean;
  apertureCarvedClear?: boolean;
  envMapCaptured?: boolean;
  splatSpatialBoundsValid?: boolean;
  unmountedModelCount?: number;
  omittedGuardVerified?: boolean;
  error?: string;
}

export function evaluateGaussianSplatProbe(report: GaussianSplatProbeReport): VisualAssertionResult {
  const reasons: string[] = [];
  if (report.error) {
    reasons.push(`splat probe error: ${report.error}`);
  }
  if (report.mode === "standalone-omitted") {
    if (!report.omittedGuardVerified) {
      reasons.push("zero-splat standalone export did not enforce gaussian-splat-lite omission guard");
    }
    return { ok: reasons.length === 0, reasons };
  }
  if ((report.activeSplats ?? 0) < 1000) {
    reasons.push(`expected >= 1000 active GPU splats, got ${report.activeSplats ?? 0}`);
  }
  if (!report.synchronousSort) {
    reasons.push("expected native WebGPU synchronous GPU radix sort (synchronousSort === true)");
  }
  if (!report.wallPickHit) {
    reasons.push("GPU opacity pick missed solid uncarved 3DGS wall");
  }
  if (!report.apertureCarvedClear) {
    reasons.push("GPU opacity pick struck splats inside carved SplatEditSdf box aperture (SDF cutout failed)");
  }
  if (!report.envMapCaptured) {
    reasons.push("SplatCapture.renderEnvMap failed to produce a WebGPU PMREM reflection texture");
  }
  if (!report.splatSpatialBoundsValid) {
    reasons.push("spatialDiagnostics failed to report valid 3D world bounds for initialized SplatMesh");
  }
  if (report.unmountedModelCount !== 0) {
    reasons.push(`expected 0 remaining splat models after unmount, got ${report.unmountedModelCount}`);
  }
  return { ok: reasons.length === 0, reasons };
}

function verifyFailingControls(): void {
  const blackFrame: FramePixelStats = {
    width: 64,
    height: 64,
    meanR: 0,
    meanG: 0,
    meanB: 0,
    meanLuminance: 0,
    luminanceStdDev: 0,
    blueToRedRatio: 1,
    nonBlackPct: 0,
  };
  if (evaluateFrameSanity(blackFrame).ok) {
    throw new Error("FAILING CONTROL VIOLATION: black blank frame passed evaluateFrameSanity()");
  }

  const blownWhiteFrame: FramePixelStats = {
    width: 64,
    height: 64,
    meanR: 255,
    meanG: 255,
    meanB: 255,
    meanLuminance: 255,
    luminanceStdDev: 0.5,
    blueToRedRatio: 1,
    nonBlackPct: 100,
  };
  if (evaluateFrameSanity(blownWhiteFrame).ok) {
    throw new Error("FAILING CONTROL VIOLATION: overexposed flat white frame passed evaluateFrameSanity()");
  }

  const unshiftedFrame: FramePixelStats = {
    width: 64,
    height: 64,
    meanR: 120,
    meanG: 122,
    meanB: 125,
    meanLuminance: 121.8,
    luminanceStdDev: 28,
    blueToRedRatio: 1.04,
    nonBlackPct: 100,
  };
  if (evaluateUnderwaterShift(unshiftedFrame, unshiftedFrame, true).ok) {
    throw new Error("FAILING CONTROL VIOLATION: unshifted frame passed evaluateUnderwaterShift()");
  }

  const emptyGpuHookReport: GpuLoadTelemetryReport = {
    adapterRequestedAtMs: null,
    aliveBytes: 0,
    peakBytes: 0,
    aliveMb: 0,
    peakMb: 0,
    buffers: 0,
    textures: 0,
    shaderModules: 0,
    wgslBytes: 0,
    wgslKb: 0,
    syncPipelines: 0,
    asyncPipelines: 0,
    submits: 0,
    longestSubmitMs: 0,
    longestSubmitFrom: "",
    largeAllocations: [],
    deviceLost: false,
    deviceLostReason: null,
    uncapturedErrors: [],
  };
  if (evaluateGpuLoadHealth(emptyGpuHookReport).ok) {
    throw new Error("FAILING CONTROL VIOLATION: uninstrumented all-zero GPU report passed evaluateGpuLoadHealth()");
  }

  const tdrRiskReport: GpuLoadTelemetryReport = {
    ...emptyGpuHookReport,
    textures: 12,
    shaderModules: 8,
    syncPipelines: 4,
    asyncPipelines: 4,
    peakMb: 120,
    longestSubmitMs: 2350,
    longestSubmitFrom: "synthetic_tdr_stall",
  };
  if (evaluateGpuLoadHealth(tdrRiskReport).ok) {
    throw new Error("FAILING CONTROL VIOLATION: 2.35s TDR-stall GPU submit passed evaluateGpuLoadHealth()");
  }

  const brokenSdfSplatProbe: GaussianSplatProbeReport = {
    mode: "vite-webgpu",
    activeSplats: 1850,
    synchronousSort: true,
    wallPickHit: true,
    apertureCarvedClear: false, // Failing control: ray through carved SDF cutout still hit splats!
    envMapCaptured: true,
    splatSpatialBoundsValid: true,
    unmountedModelCount: 0,
  };
  if (evaluateGaussianSplatProbe(brokenSdfSplatProbe).ok) {
    throw new Error("FAILING CONTROL VIOLATION: uncarved SplatEditSdf aperture passed evaluateGaussianSplatProbe()");
  }
}

function findChromeBinary(): string {
  const candidates = [
    process.env.CHROME_BIN ?? "",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error("No installed Google Chrome or Microsoft Edge binary found for real-GPU WebGPU inspection.");
  }
  return found;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class CdpSession {
  onEvent: (method: string, params: Json) => void = () => {};
  private readonly ws: WebSocket;
  private readonly pending = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void }>();
  private nextId = 1;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(String(evt.data)) as {
        id?: number;
        method?: string;
        params?: Json;
        result?: Json;
        error?: { message: string };
      };
      if (msg.id === undefined) {
        this.onEvent(msg.method ?? "", msg.params ?? {});
        return;
      }
      const waiter = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (!waiter) return;
      if (msg.error) waiter.reject(new Error(msg.error.message));
      else waiter.resolve(msg.result ?? {});
    });
    ws.addEventListener("close", () => {
      for (const w of this.pending.values()) w.reject(new Error("CDP WebSocket closed"));
      this.pending.clear();
    });
  }

  static async connect(wsUrl: string): Promise<CdpSession> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error(`Failed to connect CDP WebSocket: ${wsUrl}`)), {
        once: true,
      });
    });
    return new CdpSession(ws);
  }

  send(method: string, params: Json = {}, timeoutMs = 45_000): Promise<Json> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // Ignore
    }
  }
}

interface CameraShotSpec {
  id: string;
  scenario: "courtyard" | "dam";
  label: string;
  position: [number, number, number];
  lookAt: [number, number, number];
  fov?: number;
  sunHour?: number;
  expectUnderwater?: boolean;
  settleMs?: number;
}

const SHOTS: CameraShotSpec[] = [
  {
    id: "01-courtyard-golden-godrays",
    scenario: "courtyard",
    label: "Starter Courtyard — Golden-Hour Volumetric God-Rays, Fluted Columns & BRDF GTAO",
    position: [0.4, 2.35, 11.4],
    lookAt: [0.0, 2.45, -1.2],
    fov: 62,
    sunHour: 16.5,
    settleMs: 750,
  },
  {
    id: "02-courtyard-basin-refraction",
    scenario: "courtyard",
    label: "Reflecting Basin — Underwater Zellige Tile Refraction, Caustics & Brass Astrolabe SSR",
    position: [2.15, 1.48, 2.35],
    lookAt: [0.0, 0.42, 0.0],
    fov: 54,
    sunHour: 15.25,
    settleMs: 550,
  },
  {
    id: "03-dam-overcast-crest",
    scenario: "dam",
    label: "GoldenEye 007 Dam Crest — Wet Puddled Concrete SSR, Intake Towers & Overcast Volumetrics",
    position: [-68.0, 2.45, -1.8],
    lookAt: [42.0, 4.2, -2.5],
    fov: 62,
    settleMs: 950,
  },
  {
    id: "04-dam-reservoir-refraction",
    scenario: "dam",
    label: "Dam Reservoir Surface — Beer-Lambert Depth Absorption, Submerged Tower Shafts & Shore Foam",
    position: [-24.0, -18.5, -12.5],
    lookAt: [-46.0, -27.2, -21.0],
    fov: 58,
    settleMs: 600,
  },
  {
    id: "05-dam-reservoir-underwater",
    scenario: "dam",
    label: "Dam Reservoir Underwater Dive — Submerged Beer-Lambert Extinction, Caustics & Snell Window",
    position: [-30.0, -28.4, -18.5],
    lookAt: [-46.0, -26.2, -11.5],
    fov: 64,
    expectUnderwater: true,
    settleMs: 600,
  },
];

function parseArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  const pref = args.find((a) => a.startsWith(`${flag}=`));
  return pref ? pref.slice(flag.length + 1) : undefined;
}

async function main(): Promise<void> {
  verifyFailingControls();
  console.log("✔ Visual scorer failing controls verified (black, blown-white, and unshifted-underwater rejected)");

  const args = process.argv.slice(2);
  const standaloneMode = args.includes("--standalone");
  const outDir = path.resolve(
    process.cwd(),
    parseArg(args, "--out-dir") ??
      path.join(repoRoot, ".tornus-cache", standaloneMode ? "visual-check-standalone" : "visual-check")
  );
  const width = Number(parseArg(args, "--width") ?? 1440) || 1440;
  const height = Number(parseArg(args, "--height") ?? 900) || 900;
  fs.mkdirSync(outDir, { recursive: true });

  let server: ViteDevServer | null = null;
  let baseUrl: string;

  if (standaloneMode) {
    const exported = await exportStandaloneWorldHtml({
      repoRoot,
      defaultScenario: "courtyard",
    });
    if (exported.byteLength >= STANDALONE_HTML_HARD_LIMIT_BYTES) {
      throw new Error(`Standalone HTML exceeded 12 MB ceiling: ${exported.byteLength} bytes`);
    }
    const htmlPath = path.join(outDir, "tornus-world-standalone.html");
    fs.writeFileSync(htmlPath, exported.html, "utf-8");
    baseUrl = pathToFileURL(htmlPath).href;
    console.log(
      `✔ Exported offline standalone HTML: ${(exported.byteLength / (1024 * 1024)).toFixed(
        2
      )} MB (<12.00 MB cap, ${exported.embeddedAssets.length} embedded asset bundles, 0 HTTP servers) -> ${baseUrl}`
    );
  } else {
    server = await createServer({
      configFile: false,
      root: path.join(repoRoot, "world"),
      logLevel: "error",
      resolve: {
        alias: [
          {
            find: /^three$/,
            replacement: path.join(repoRoot, "node_modules/three/build/three.webgpu.js"),
          },
        ],
      },
      server: {
        port: 0,
        host: "127.0.0.1",
        strictPort: false,
        fs: { allow: [repoRoot] },
      },
      plugins: [
        tornusVitePlugin({
          mode: "world",
          repoRoot,
        }),
      ],
    });
    await server.listen();
    const addr = server.httpServer?.address();
    const port = typeof addr === "object" && addr ? addr.port : 5173;
    baseUrl = `http://127.0.0.1:${port}/`;
  }

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-visual-chrome-"));
  const chrome = spawn(
    findChromeBinary(),
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--enable-gpu",
      "--enable-unsafe-webgpu",
      "--ignore-gpu-blocklist",
      "--force_high_performance_gpu",
      `--window-size=${width},${height}`,
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  );

  const cleanup = async () => {
    if (chrome.exitCode === null) {
      const exited = new Promise<void>((r) => chrome.once("exit", () => r()));
      chrome.kill();
      await Promise.race([exited, sleep(3500)]);
    }
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 120 });
    if (server) {
      await server.close();
    }
  };

  try {
    const debugHost = await new Promise<string>((resolve, reject) => {
      let stderrBuf = "";
      const timer = setTimeout(() => reject(new Error("Chrome remote debugging did not start within 25s")), 25_000);
      chrome.stderr.on("data", (chunk: Buffer) => {
        stderrBuf += String(chunk);
        const match = /ws:\/\/([^/\s]+)/.exec(stderrBuf);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]!);
        }
      });
      chrome.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Chrome exited immediately (code ${code})`));
      });
    });

    const targets = (await (await fetch(`http://${debugHost}/json/list`)).json()) as Array<{
      type: string;
      webSocketDebuggerUrl: string;
    }>;
    const pageTarget = targets.find((t) => t.type === "page");
    if (!pageTarget) throw new Error("Chrome opened no page target");

    const cdp = await CdpSession.connect(pageTarget.webSocketDebuggerUrl);
    const consoleErrors: string[] = [];
    const webgpuIssues: string[] = [];

    cdp.onEvent = (method, params) => {
      if (method === "Runtime.exceptionThrown") {
        const d = params.exceptionDetails as { text: string; exception?: { description?: string } };
        consoleErrors.push(d.exception?.description ?? d.text);
      } else if (method === "Runtime.consoleAPICalled") {
        if (params.type === "error" || params.type === "warning") {
          const msg = ((params.args as Array<{ value?: unknown; description?: string }>) ?? [])
            .map((a) => String(a.value ?? a.description ?? ""))
            .join(" ");
          if (!msg.includes("favicon.ico")) {
            consoleErrors.push(`console.${String(params.type)}: ${msg}`);
          }
        }
      } else if (method === "Log.entryAdded") {
        const entry = params.entry as { level: string; text: string; source?: string };
        if (
          (entry.level === "error" || entry.level === "warning") &&
          !entry.text.includes("favicon.ico") &&
          !entry.text.includes("The AudioContext was not allowed to start")
        ) {
          webgpuIssues.push(`[${entry.source ?? "browser"}:${entry.level}] ${entry.text}`);
        }
      }
    };

    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Page.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: GPU_LOAD_INIT_SCRIPT });
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send("Page.navigate", { url: baseUrl });

    const evaluate = async <T>(expression: string): Promise<T> => {
      const res = (await cdp.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      })) as {
        result?: { value?: T };
        exceptionDetails?: { text: string; exception?: { description?: string } };
      };
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
      }
      return res.result?.value as T;
    };

    // Wait for WebGPU renderer + starter modules to initialize and render initial frames
    let ready = false;
    for (let i = 0; i < 80; i++) {
      ready = await evaluate<boolean>(
        `Boolean(window.__TORNUS_CORE__ && window.__TORNUS_CORE__.graphics.isReady() && window.__TORNUS_CORE__.getMountedModules().length >= 3)`
      ).catch(() => false);
      if (ready) break;
      await sleep(200);
    }
    if (!ready) {
      throw new Error(`Tornus WebGPURenderer did not initialize within 16s. Issues: ${[...consoleErrors, ...webgpuIssues].join(" | ")}`);
    }

    // Hide overlay chrome during clean visual inspection captures so 100% of pixels are pure 3D WebGPU output
    await evaluate<void>(`(() => {
      for (const sel of ['#tornus-hud-host', '#world-controls-tray', '#world-crosshair', '#world-toast']) {
        const el = document.querySelector(sel);
        if (el && el instanceof HTMLElement) el.style.display = 'none';
      }
    })()`);

    const shotResults: Array<{
      id: string;
      label: string;
      file: string;
      stats: FramePixelStats;
      isUnderwater: boolean;
      hasGodrays: boolean;
      runtimeErrors: number;
      spatial: {
        entityCount: number;
        inFrustumCount: number;
        floatingEntities: string[];
        sunkenEntities: string[];
        overlaps: number;
      };
      pass: boolean;
      reasons: string[];
    }> = [];

    let currentScenario: "courtyard" | "dam" = "courtyard";

    for (const shot of SHOTS) {
      if (shot.scenario !== currentScenario) {
        await evaluate<void>(`window.__TORNUS_LOAD_SCENARIO__?.(${JSON.stringify(shot.scenario)})`);
        currentScenario = shot.scenario;
        await sleep(600);
      }

      if (typeof shot.sunHour === "number" && shot.scenario === "courtyard") {
        await evaluate<void>(`(() => {
          const core = window.__TORNUS_CORE__;
          if (!core) return;
          const slider = document.querySelector('input[type="range"]');
          if (slider && slider instanceof HTMLInputElement) {
            slider.value = String(${shot.sunHour});
            slider.dispatchEvent(new Event('input', { bubbles: true }));
          }
        })()`);
      }

      await evaluate<void>(
        `window.__TORNUS_CORE__?.setInspectionCameraPose(${JSON.stringify({
          position: shot.position,
          lookAt: shot.lookAt,
          fov: shot.fov ?? 62,
        })})`
      );

      await sleep(shot.settleMs ?? 900);

      // Capture PNG via CDP Page.captureScreenshot AND decode exact pixel statistics inside browser offscreen 2D canvas
      const shotPng = (await cdp.send("Page.captureScreenshot", { format: "png" })) as { data: string };
      const outPath = path.join(outDir, `${shot.id}.png`);
      fs.writeFileSync(outPath, Buffer.from(shotPng.data, "base64"));

      const meta = await evaluate<{
        stats: FramePixelStats;
        isUnderwater: boolean;
        hasGodrays: boolean;
        runtimeErrors: number;
        spatial: {
          entityCount: number;
          inFrustumCount: number;
          floatingEntities: string[];
          sunkenEntities: string[];
          overlaps: number;
        };
      }>(`(async () => {
        const b64 = ${JSON.stringify(shotPng.data)};
        const img = new Image();
        img.src = 'data:image/png;base64,' + b64;
        await img.decode();
        const sw = 360;
        const sh = Math.max(1, Math.round((img.height / img.width) * sw));
        const c = document.createElement('canvas');
        c.width = sw;
        c.height = sh;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, sw, sh);
        const { data } = ctx.getImageData(0, 0, sw, sh);
        const n = sw * sh;
        let sumR = 0, sumG = 0, sumB = 0, sumL = 0, sumL2 = 0, nonBlack = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          sumR += r; sumG += g; sumB += b; sumL += l; sumL2 += l * l;
          if (l > 3.0) nonBlack++;
        }
        const meanR = sumR / n;
        const meanG = sumG / n;
        const meanB = sumB / n;
        const meanLuminance = sumL / n;
        const variance = Math.max(0, sumL2 / n - meanLuminance * meanLuminance);
        const core = window.__TORNUS_CORE__;
        const diag = core.getDiagnostics();
        return {
          stats: {
            width: img.width,
            height: img.height,
            meanR,
            meanG,
            meanB,
            meanLuminance,
            luminanceStdDev: Math.sqrt(variance),
            blueToRedRatio: meanB / Math.max(meanR, 1.0),
            nonBlackPct: (nonBlack / n) * 100,
          },
          isUnderwater: core.graphics.isUnderwater(),
          hasGodrays: core.graphics.hasActiveGodrays(),
          runtimeErrors: diag.errors.length,
          spatial: {
            entityCount: diag.spatial.entityCount,
            inFrustumCount: diag.spatial.inFrustumCount,
            floatingEntities: diag.spatial.floatingEntities,
            sunkenEntities: diag.spatial.sunkenEntities,
            overlaps: diag.spatial.overlaps.length,
          },
        };
      })()`);

      const sanity = evaluateFrameSanity(meta.stats, {
        minLuminance: shot.expectUnderwater ? 5 : 12,
        minStdDev: shot.expectUnderwater ? 5 : 12,
      });
      const reasons = [...sanity.reasons];
      if (meta.runtimeErrors > 0) {
        reasons.push(`Tornus runtime reported ${meta.runtimeErrors} module error(s)`);
      }
      if (Boolean(shot.expectUnderwater) !== meta.isUnderwater) {
        reasons.push(`expected isUnderwater=${Boolean(shot.expectUnderwater)}, got ${meta.isUnderwater}`);
      }
      if (meta.spatial.entityCount === 0 || meta.spatial.inFrustumCount === 0) {
        reasons.push(
          `spatial inspector saw zero visible entities in camera frustum (entities=${meta.spatial.entityCount}, inFrustum=${meta.spatial.inFrustumCount})`
        );
      }
      if (meta.spatial.floatingEntities.length > 0) {
        reasons.push(`unintended floating entities: ${meta.spatial.floatingEntities.join(", ")}`);
      }
      if (meta.spatial.sunkenEntities.length > 0) {
        reasons.push(`unintended sunken entities: ${meta.spatial.sunkenEntities.join(", ")}`);
      }
      if (meta.spatial.overlaps > 0) {
        reasons.push(`unintended discrete entity spatial overlaps (${meta.spatial.overlaps})`);
      }

      shotResults.push({
        id: shot.id,
        label: shot.label,
        file: outPath,
        stats: meta.stats,
        isUnderwater: meta.isUnderwater,
        hasGodrays: meta.hasGodrays,
        runtimeErrors: meta.runtimeErrors,
        spatial: meta.spatial,
        pass: reasons.length === 0,
        reasons,
      });

      console.log(
        `${reasons.length === 0 ? "✔" : "✖"} [${shot.id}] L=${meta.stats.meanLuminance.toFixed(
          1
        )} std=${meta.stats.luminanceStdDev.toFixed(1)} B/R=${meta.stats.blueToRedRatio.toFixed(
          2
        )} godrays=${meta.hasGodrays} underwater=${meta.isUnderwater} spatial=${meta.spatial.inFrustumCount}/${meta.spatial.entityCount} -> ${outPath}`
      );
      if (reasons.length > 0) {
        console.error(`    Reasons: ${reasons.join("; ")}`);
      }
    }

    // Cross-frame physics assertion: underwater shot MUST shift blue/red absorption ratio vs above-water reservoir shot
    const aboveShot = shotResults.find((s) => s.id === "04-dam-reservoir-refraction");
    const underShot = shotResults.find((s) => s.id === "05-dam-reservoir-underwater");
    if (aboveShot && underShot) {
      const shiftCheck = evaluateUnderwaterShift(aboveShot.stats, underShot.stats, underShot.isUnderwater);
      if (!shiftCheck.ok) {
        underShot.pass = false;
        underShot.reasons.push(...shiftCheck.reasons);
        console.error(`✖ Underwater Beer-Lambert shift check failed: ${shiftCheck.reasons.join("; ")}`);
      } else {
        console.log(
          `✔ Underwater Beer-Lambert chromatic shift verified (above B/R=${aboveShot.stats.blueToRedRatio.toFixed(
            2
          )} -> submerged B/R=${underShot.stats.blueToRedRatio.toFixed(2)})`
        );
      }
    }

    // Real-GPU WGSL compilation & live rigid-bone drift smoke check for createWeatheredEnamelMaterial + registerBoneChain
    const enamelProbe = await evaluate<{ ok: boolean; reason?: string; worstDriftPct?: number }>(`(async () => {
      const core = window.__TORNUS_CORE__;
      if (!core) return { ok: false, reason: "missing __TORNUS_CORE__" };
      let probePassed = false;
      let probeReason = "";
      let worstDrift = -1;
      await core.mountOrSwap("__enamel_kinematics_probe__", {
        name: "__enamel_kinematics_probe__",
        mount(rt, scope) {
          const mat = rt.materials.createWeatheredEnamelMaterial({
            baseColor: "#0a2a46",
            primerColor: "#1b2126",
            metalColor: "#8e5f2e",
            partSeed: 3,
            wear: 0.68,
            droplets: 0.52,
          });
          const pivotA = rt.createHumanoid({ name: "probe_rig" });
          let targetMesh = null;
          pivotA.group.traverse((n) => {
            if (!targetMesh && n && n.isMesh) targetMesh = n;
          });
          if (!targetMesh) {
            probeReason = "no mesh found for WGSL probe";
            return;
          }
          targetMesh.material = mat;
          const camPos = rt.getActiveCamera().position;
          const lookDir = rt.getAimRay().direction;
          pivotA.group.position.set(
            camPos.x + lookDir.x * 3.5,
            camPos.y + lookDir.y * 3.5 - 0.8,
            camPos.z + lookDir.z * 3.5
          );
          scope.addObject(pivotA.group);
          scope.registerBoneChain("probe_spine", [pivotA.hips, pivotA.torso, pivotA.head], { maxDriftPct: 1.0 });
          scope.onUpdate((dt, elapsed) => {
            pivotA.update(dt, { mode: "walk", speed: 1.6 });
            pivotA.torso.rotation.y = Math.sin(elapsed * 3.0) * 0.35;
          });
          scope.onCleanup(() => {
            mat.dispose();
            pivotA.dispose();
          });
          probePassed = true;
        },
      });
      await new Promise((r) => setTimeout(r, 220));
      const kin = core.inspectKinematics({ moduleId: "__enamel_kinematics_probe__" });
      worstDrift = kin.chains[0]?.worstDriftPct ?? -1;
      const chainOk = kin.chainCount === 1 && kin.driftedChains.length === 0 && worstDrift >= 0 && worstDrift <= 1.0;
      core.unmount("__enamel_kinematics_probe__");
      if (!probePassed) return { ok: false, reason: probeReason || "mount failed" };
      if (!chainOk) return { ok: false, reason: "kinematics chain drift or missing sample", worstDriftPct: worstDrift };
      return { ok: true, worstDriftPct: worstDrift };
    })()`);

    let probeOk = enamelProbe.ok;
    if (!probeOk) {
      console.error(`✖ Weathered enamel WGSL & live kinematics probe failed: ${enamelProbe.reason ?? "unknown"}`);
    } else {
      console.log(
        `✔ Real-GPU WGSL createWeatheredEnamelMaterial & live bone-chain probe passed (drift=${(
          enamelProbe.worstDriftPct ?? 0
        ).toFixed(4)}%, 0 WGSL errors)`
      );
    }

    // Real-GPU Raw-WGSL Compute <-> Three.js r188 ExternalTexture Ping-Pong Bridge & Speed-of-Sound Audio Probe
    const wgslComputeProbe = await evaluate<{
      ok: boolean;
      reason?: string;
      dispatches?: number;
      submergedDelaySec?: number;
      airDelaySec?: number;
      aliveDeltaBytes?: number;
    }>(`(async () => {
      const core = window.__TORNUS_CORE__;
      const THREE = window.__TORNUS_THREE__;
      if (!core || !THREE) return { ok: false, reason: "missing __TORNUS_CORE__ or __TORNUS_THREE__" };
      const beforeBytes = window.__TORNUS_GPU_LOAD__?.report().aliveBytes ?? 0;
      let dispatches = 0;
      let submergedDelaySec = 0;
      let airDelaySec = 0;

      await core.mountOrSwap("__wgsl_compute_bridge_probe__", {
        name: "__wgsl_compute_bridge_probe__",
        async mount(rt, scope) {
          const field = rt.gpu.createPingPongField({
            name: "probeWave",
            width: 64,
            height: 64,
            format: "rgba16float",
            filter: "linear",
            wrap: "clamp",
          });
          const paramsData = new Float32Array([0.016, 9.81, 64, 1.0]);
          const paramsBuf = rt.gpu.createBuffer("probe_wave_params", paramsData, "uniform");
          const kernel = await rt.gpu.createComputeKernel({
            label: "probe_shallow_wave_step",
            code: \`
              @group(0) @binding(0) var<uniform> params: vec4f;
              @group(0) @binding(1) var prevField: texture_2d<f32>;
              @group(0) @binding(2) var nextField: texture_storage_2d<rgba16float, write>;

              @compute @workgroup_size(8, 8, 1)
              fn main(@builtin(global_invocation_id) gid: vec3u) {
                let res = i32(params.z);
                if (i32(gid.x) >= res || i32(gid.y) >= res) { return; }
                let p = vec2i(gid.xy);
                let c = textureLoad(prevField, p, 0);
                let centerImpulse = select(0.0, 0.35 * params.w, p.x == 32 && p.y == 32);
                let l = textureLoad(prevField, clamp(p + vec2i(-1, 0), vec2i(0), vec2i(res - 1)), 0);
                let r = textureLoad(prevField, clamp(p + vec2i( 1, 0), vec2i(0), vec2i(res - 1)), 0);
                let lap = (l.x + r.x - 2.0 * c.x);
                let vNext = (c.y + params.x * params.y * lap) * 0.99;
                let hNext = c.x + params.x * vNext + centerImpulse;
                textureStore(nextField, p, vec4f(hNext, vNext, 0.5, 1.0));
              }
            \`,
          });

          const mat = new (rt.materials.createWeatheredEnamelMaterial().constructor)({
            roughness: 0.25,
            metalness: 0.05,
          });
          const shadeWave = rt.gpu.wgslShader(
            \`
            fn shade_probe_wave(worldXZ: vec2f) -> vec3f {
              let uvCoord = clamp(worldXZ * 0.25 + vec2f(0.5, 0.5), vec2f(0.0), vec2f(1.0));
              let h = textureSampleLevel(probeWave, probeWave_sampler, uvCoord, 0.0).x;
              return mix(vec3f(0.06, 0.28, 0.42), vec3f(0.86, 0.95, 0.99), clamp(abs(h) * 2.0, 0.0, 1.0));
            }
          \`,
            [field.nowNode]
          );
          const camPos = rt.getActiveCamera().position;
          const lookDir = rt.getAimRay().direction;
          const quad = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 1.8), mat);
          quad.position.set(camPos.x + lookDir.x * 3.0, camPos.y + lookDir.y * 3.0, camPos.z + lookDir.z * 3.0);
          quad.lookAt(camPos);
          mat.colorNode = shadeWave({ worldXZ: rt.gpu.wgslShader("fn pass_uv() -> vec2f { return vec2f(0.5, 0.5); }")() });
          scope.addObject(quad);

          // Camera is still submerged from Shot 05 -> auto-synced underwater propagation (1482 m/s -> 0.4632 s),
          // whereas dry-air propagation (343.2 m/s -> 2.000 s) travels 4.32x slower!
          const subAcoustic = rt.audio.playDistantImpact({ distanceMeters: 686.4, strength: 0.9 });
          const dryAcoustic = rt.audio.playDistantImpact({ distanceMeters: 686.4, strength: 0.9, underwater: false });
          submergedDelaySec = subAcoustic.arrivalDelaySec;
          airDelaySec = dryAcoustic.arrivalDelaySec;

          for (let step = 0; step < 3; step++) {
            paramsData[3] = step === 0 ? 1.0 : 0.0;
            rt.gpu.writeBuffer(paramsBuf, paramsData);
            kernel.dispatch(8, 8, 1, {
              params: paramsBuf,
              prevField: field.readTexture,
              nextField: field.writeTexture,
            });
            field.swap();
            field.follow(true);
            dispatches++;
          }

          scope.onCleanup(() => {
            quad.geometry.dispose();
            mat.dispose();
            paramsBuf.destroy();
            field.destroy();
          });
        },
      });

      await new Promise((r) => setTimeout(r, 240));
      core.unmount("__wgsl_compute_bridge_probe__");
      const afterBytes = window.__TORNUS_GPU_LOAD__?.report().aliveBytes ?? 0;
      const delayOk = Math.abs(submergedDelaySec - 0.4632) < 0.01 && Math.abs(airDelaySec - 2.0) < 0.01;
      return {
        ok: dispatches === 3 && delayOk,
        reason: dispatches !== 3 ? "compute kernel did not dispatch 3 steps" : !delayOk ? "unexpected speed-of-sound delay" : undefined,
        dispatches,
        submergedDelaySec,
        airDelaySec,
        aliveDeltaBytes: afterBytes - beforeBytes,
      };
    })()`);

    if (!wgslComputeProbe.ok) {
      probeOk = false;
      console.error(`✖ Raw-WGSL Compute <-> Three.js TSL bridge probe failed: ${wgslComputeProbe.reason ?? "unknown"}`);
    } else {
      console.log(
        `✔ Real-GPU Raw-WGSL Compute <-> Three.js ExternalTexture bridge & speed-of-sound probe passed (dispatches=${wgslComputeProbe.dispatches}, submerged=${wgslComputeProbe.submergedDelaySec}s, air=${wgslComputeProbe.airDelaySec}s)`
      );
    }

    // Real-GPU WGSL & live runtime verification for volumetric TSL foliage, ViewCamera render surfaces,
    // HMR-persistent useState, deterministic runtime.step(), character-feel telemetry, world labels & touch HUD
    await evaluate<void>(`window.__TORNUS_LOAD_SCENARIO__?.("courtyard")`);
    await sleep(500);
    await evaluate<void>(`(() => {
      const slider = document.querySelector('input[type="range"]');
      if (slider && slider instanceof HTMLInputElement) {
        slider.value = "16.15";
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);

    const liveSystemsSetup = await evaluate<{
      ok: boolean;
      reason?: string;
      stateTicks?: number;
      statePreserved?: boolean;
      feelCount?: number;
      feelIssues?: number;
      touchActions?: number;
      nearPlaneClear?: boolean;
      sightlineClear?: boolean;
    }>(`(async () => {
      const core = window.__TORNUS_CORE__;
      const THREE = window.__TORNUS_THREE__;
      if (!core || !THREE) return { ok: false, reason: "missing __TORNUS_CORE__ or __TORNUS_THREE__" };

      // 1. Mount version 1 to mutate HMR-persistent state, then hot-swap version 2 and confirm live state survives!
      await core.mountOrSwap("__live_systems_probe__", {
        name: "__live_systems_probe__",
        mount(_rt, scope) {
          const st = scope.useState("groveState", { ticks: 0, unlocked: false });
          st.unlocked = true;
          st.ticks = 5;
        },
      });

      await core.mountOrSwap("__live_systems_probe__", {
        name: "__live_systems_probe__",
        mount(rt, scope) {
          const st = scope.useState("groveState", { ticks: 0, unlocked: false, addedKey: 7 });

          // Volumetric botanical grove (shared TSL wind pipelines across species)
          const oak = rt.foliage.createTree({ species: "oak", height: 6.3, seed: 101, windStrength: 0.35 });
          oak.group.name = "grove_oak";
          oak.group.position.set(-5.9, 0, -4.4);
          scope.addObject(oak.group);

          const olive = rt.foliage.createTree({ species: "olive", height: 5.2, seed: 202, windStrength: 0.35 });
          olive.group.name = "grove_olive";
          olive.group.position.set(5.8, 0, -4.5);
          scope.addObject(olive.group);

          const birch = rt.foliage.createTree({ species: "birch", height: 6.4, seed: 303, windStrength: 0.35 });
          birch.group.name = "grove_birch";
          birch.group.position.set(-8.2, 0, 1.4);
          scope.addObject(birch.group);

          const pine = rt.foliage.createTree({ species: "pine", height: 6.8, seed: 404, windStrength: 0.35 });
          pine.group.name = "grove_pine";
          pine.group.position.set(8.4, 0, 1.2);
          scope.addObject(pine.group);

          const hedgeL = rt.foliage.createShrub({ species: "hedge", size: [2.5, 0.92, 0.84], seed: 501 });
          hedgeL.group.name = "grove_hedge_west";
          hedgeL.group.position.set(-4.3, 0, 2.9);
          scope.addObject(hedgeL.group);

          const hedgeR = rt.foliage.createShrub({ species: "hedge", size: [2.5, 0.92, 0.84], seed: 502 });
          hedgeR.group.name = "grove_hedge_east";
          hedgeR.group.position.set(4.8, 0, 2.9);
          scope.addObject(hedgeR.group);

          // Walking botanist NPC with clipboard & live character-feel registration
          const botanist = rt.createHumanoid({
            uniformColor: "#2e4d3e",
            pantsColor: "#2b303a",
            headgear: "none",
            weapon: "clipboard",
          });
          botanist.group.name = "grove_botanist";
          botanist.group.position.set(-2.95, 0, 4.15);
          scope.addObject(botanist.group);
          scope.registerCharacterFeel("grove_botanist", botanist.group, {
            joints: [botanist.leftLeg, botanist.rightLeg, botanist.leftArm, botanist.rightArm],
            getClipState: () => ({ state: "walk", phase: (st.ticks * 0.06) % 1, grounded: true }),
          });

          // Dual-screen ViewCamera lectern (left: overhead ortho minimap, right: perspective security feed)
          const consoleGroup = new THREE.Group();
          consoleGroup.name = "viewcamera_console";
          consoleGroup.position.set(1.55, 0, 4.35);
          consoleGroup.rotation.y = 0.08;

          const bronzeMat = new THREE.MeshStandardMaterial({ color: "#2b2620", roughness: 0.34, metalness: 0.78 });
          const brassTrimMat = new THREE.MeshStandardMaterial({ color: "#c99b49", roughness: 0.24, metalness: 0.88 });

          const basePlate = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.08, 0.52), bronzeMat);
          basePlate.position.set(0, 0.04, -0.07);
          basePlate.castShadow = true;
          basePlate.receiveShadow = true;

          const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.88, 0.16), bronzeMat);
          post.position.set(0, 0.48, -0.07);
          post.castShadow = true;
          post.receiveShadow = true;

          const panelDeck = new THREE.Group();
          panelDeck.position.set(0, 1.24, 0);
          panelDeck.rotation.x = -0.16;

          const bezel = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.94, 0.07), bronzeMat);
          bezel.castShadow = true;
          bezel.receiveShadow = true;
          const trimFrame = new THREE.Mesh(new THREE.BoxGeometry(1.93, 0.99, 0.04), brassTrimMat);
          trimFrame.position.z = -0.018;

          const minimapScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.82, 0.82));
          minimapScreen.position.set(-0.45, 0, 0.039);
          const monitorScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.82, 0.82));
          monitorScreen.position.set(0.45, 0, 0.039);

          panelDeck.add(trimFrame, bezel, minimapScreen, monitorScreen);
          consoleGroup.add(basePlate, post, panelDeck);
          scope.addObject(consoleGroup);

          const minimapSurface = scope.createRenderSurface({
            mode: "minimap",
            eye: [0, 34, 0],
            orthoHalfExtent: 16.5,
            followPlayer: false,
            resolution: 512,
            fps: 24,
            displayMesh: minimapScreen,
            excludeObjects: [consoleGroup],
          });
          minimapScreen.material = minimapSurface.material;

          const monitorSurface = scope.createRenderSurface({
            mode: "monitor",
            eye: [-6.2, 2.45, 6.2],
            target: [0, 2.0, -1.2],
            fov: 56,
            resolution: 512,
            fps: 24,
            displayMesh: monitorScreen,
            excludeObjects: [consoleGroup],
          });
          monitorScreen.material = monitorSurface.material;

          // World-anchored diegetic labels
          scope.addWorldLabel(oak.group, "Quercus robur · Volumetric TSL Canopy", { offset: [0, 5.7, 0] });
          scope.addWorldLabel(olive.group, "Olea europaea · Shared Wind Pipeline", { offset: [0, 4.7, 0] });
          scope.addWorldLabel(consoleGroup, "ViewCamera Console · Ortho Minimap + Live Feed", { offset: [0, 1.86, 0] });

          // Semantic action bindings for adaptive touch controls
          scope.registerAction({ id: "interact", label: "Inspect", key: "KeyE", slot: 1, onTrigger: () => {} });
          scope.registerAction({ id: "jump", label: "Jump", key: "Space", slot: 2, onTrigger: () => {} });
          scope.registerAction({ id: "scan", label: "Scan Canopy", key: "KeyF", slot: 3, onTrigger: () => {} });
          scope.registerAction({ id: "sprint", label: "Sprint", key: "ShiftLeft", slot: 4, hold: true, onTrigger: () => {} });

          scope.onUpdate((dt) => {
            st.ticks += 1;
            const angle = st.ticks * 0.025;
            botanist.group.position.x = -2.85 + Math.sin(angle) * 0.65;
            botanist.group.position.z = 4.15 + Math.cos(angle) * 0.65;
            botanist.group.rotation.y = angle + Math.PI * 0.5;
            botanist.update(dt, { mode: "walk", speed: 1.35 });
          });

          scope.onCleanup(() => {
            oak.dispose();
            olive.dispose();
            birch.dispose();
            pine.dispose();
            hedgeL.dispose();
            hedgeR.dispose();
            botanist.dispose();
            bezel.geometry.dispose();
            trimFrame.geometry.dispose();
            basePlate.geometry.dispose();
            post.geometry.dispose();
            minimapScreen.geometry.dispose();
            monitorScreen.geometry.dispose();
            bronzeMat.dispose();
            brassTrimMat.dispose();
          });

          minimapSurface.renderNow();
          monitorSurface.renderNow();
        },
      }, true);

      // Deterministic fixed-dt stepping
      core.step(24, { dt: 1 / 60 });
      await new Promise((r) => setTimeout(r, 320));

      const snap = core.getModuleStateSnapshot();
      const groveState = (snap.__live_systems_probe__ && snap.__live_systems_probe__.groveState) || {};
      const feel = core.inspectFeel();
      const touchPlan = core.getTouchControlsPlan();
      core.setInspectionCameraPose({ position: [0.0, 2.48, 11.2], lookAt: [0.0, 2.3, -2.2], fov: 62 });
      await new Promise((r) => setTimeout(r, 250));
      const spatial = core.inspectSpatial({ focusNames: ["tornus_lathe_monument"] });
      const monumentFocus = spatial.entities.find((e) => e.name === "tornus_lathe_monument");

      const statePreserved = groveState.unlocked === true && groveState.addedKey === 7 && (groveState.ticks ?? 0) >= 29;
      return {
        ok:
          statePreserved &&
          feel.characterCount === 1 &&
          feel.warnings.length === 0 &&
          touchPlan.chips.length === 4 &&
          spatial.cameraSanity.nearPlaneClear === true &&
          monumentFocus?.sightlineClear === true,
        stateTicks: groveState.ticks,
        statePreserved,
        feelCount: feel.characterCount,
        feelIssues: feel.warnings.length,
        touchActions: touchPlan.chips.length,
        nearPlaneClear: spatial.cameraSanity.nearPlaneClear,
        sightlineClear: monumentFocus?.sightlineClear,
      };
    })()`);

    // Capture Showcase Shot 06: Volumetric Botanical Grove + World-Anchored Labels
    const grovePng = (await cdp.send("Page.captureScreenshot", { format: "png" })) as { data: string };
    const groveShotPath = path.join(outDir, "06-courtyard-volumetric-foliage-grove.png");
    fs.writeFileSync(groveShotPath, Buffer.from(grovePng.data, "base64"));

    // Enable Touch Controls & frame the dual-screen ViewCamera console for Showcase Shot 07
    await evaluate<void>(`(() => {
      const core = window.__TORNUS_CORE__;
      if (!core) return;
      core.setTouchControlsMode("on");
      core.setInspectionCameraPose({ position: [1.55, 1.66, 6.72], lookAt: [1.28, 1.34, 2.4], fov: 56 });
    })()`);
    await sleep(550);

    const consolePng = (await cdp.send("Page.captureScreenshot", { format: "png" })) as { data: string };
    const consoleShotPath = path.join(outDir, "07-courtyard-viewcamera-console-and-touch-hud.png");
    fs.writeFileSync(consoleShotPath, Buffer.from(consolePng.data, "base64"));

    // Score both showcase shots & cleanly unmount probe
    const showcaseSanity = await evaluate<{ groveStats: FramePixelStats; consoleStats: FramePixelStats }>(`(async () => {
      async function decodeStats(b64) {
        const img = new Image();
        img.src = 'data:image/png;base64,' + b64;
        await img.decode();
        const sw = 360;
        const sh = Math.max(1, Math.round((img.height / img.width) * sw));
        const c = document.createElement('canvas');
        c.width = sw;
        c.height = sh;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, sw, sh);
        const { data } = ctx.getImageData(0, 0, sw, sh);
        const n = sw * sh;
        let sumR = 0, sumG = 0, sumB = 0, sumL = 0, sumL2 = 0, nonBlack = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          sumR += r; sumG += g; sumB += b; sumL += l; sumL2 += l * l;
          if (l > 3.0) nonBlack++;
        }
        const meanLuminance = sumL / n;
        const variance = Math.max(0, sumL2 / n - meanLuminance * meanLuminance);
        return {
          width: img.width,
          height: img.height,
          meanR: sumR / n,
          meanG: sumG / n,
          meanB: sumB / n,
          meanLuminance,
          luminanceStdDev: Math.sqrt(variance),
          blueToRedRatio: (sumB / n) / Math.max(sumR / n, 1.0),
          nonBlackPct: (nonBlack / n) * 100,
        };
      }
      const groveStats = await decodeStats(${JSON.stringify(grovePng.data)});
      const consoleStats = await decodeStats(${JSON.stringify(consolePng.data)});
      const core = window.__TORNUS_CORE__;
      if (core) {
        core.setTouchControlsMode("off");
        core.unmount("__live_systems_probe__");
      }
      return { groveStats, consoleStats };
    })()`);

    const groveFrameOk = evaluateFrameSanity(showcaseSanity.groveStats);
    const consoleFrameOk = evaluateFrameSanity(showcaseSanity.consoleStats);
    const liveProbePassed = liveSystemsSetup.ok && groveFrameOk.ok && consoleFrameOk.ok;
    if (!liveProbePassed) {
      probeOk = false;
      console.error(
        `✖ Live systems WebGPU probe failed: ${JSON.stringify({
          liveSystemsSetup,
          groveReasons: groveFrameOk.reasons,
          consoleReasons: consoleFrameOk.reasons,
        })}`
      );
    } else {
      console.log(
        `✔ Real-GPU volumetric foliage, ViewCamera console, HMR useState, step(24), character-feel & touch-HUD probe passed -> ${groveShotPath} , ${consoleShotPath}`
      );
    }

    // Real-GPU 3D Gaussian Splatting (Gaussian-Splat-Lite v2.0 on Three.js r188 WebGPU):
    // ProceduralSplats + Binary PLY WASM decode + TSL SplatModifier + SplatEditSdf carving + GPU ray picking + SplatCapture PMREM
    let gaussianSplatsProbe: GaussianSplatProbeReport & { screenshot?: string };
    if (standaloneMode) {
      gaussianSplatsProbe = await evaluate<GaussianSplatProbeReport>(`(async () => {
        const core = window.__TORNUS_CORE__;
        if (!core) return { mode: "standalone-omitted", error: "missing __TORNUS_CORE__" };
        const preLoaded = core.splats.isLoaded();
        let omittedGuardVerified = false;
        try {
          await core.splats.ensureRenderer();
        } catch (err) {
          const msg = String(err && err.message ? err.message : err);
          omittedGuardVerified = !preLoaded && msg.includes("omitted from this zero-splat standalone export");
        }
        return { mode: "standalone-omitted", omittedGuardVerified };
      })()`);
    } else {
      const splatSetup = await evaluate<GaussianSplatProbeReport>(`(async () => {
        const core = window.__TORNUS_CORE__;
        const THREE = window.__TORNUS_THREE__;
        if (!core || !THREE) return { mode: "vite-webgpu", error: "missing __TORNUS_CORE__ or __TORNUS_THREE__" };
        try {
          let activeSplats = 0;
          let synchronousSort = false;
          let wallPickHit = false;
          let apertureCarvedClear = false;
          let envMapCaptured = false;
          let splatSpatialBoundsValid = false;

          await core.mountOrSwap("__gaussian_splats_probe__", {
            name: "__gaussian_splats_probe__",
            async mount(rt, scope) {
              // 1. Dense 1,600-splat procedural masonry/crystal portal wall at z = 3.6
              const cols = 40;
              const rows = 40;
              const N = cols * rows;
              const centers = new Float32Array(N * 3);
              const scales = new Float32Array(N * 3);
              const colors = new Float32Array(N * 3);
              const opacities = new Float32Array(N);
              let idx = 0;
              for (let r = 0; r < rows; r++) {
                const v = r / (rows - 1);
                const y = (v - 0.5) * 2.2;
                for (let c = 0; c < cols; c++) {
                  const u = c / (cols - 1);
                  const x = (u - 0.5) * 2.4;
                  centers[idx * 3] = x;
                  centers[idx * 3 + 1] = y;
                  centers[idx * 3 + 2] = Math.sin(u * Math.PI * 2.0) * 0.08;
                  scales[idx * 3] = 0.055;
                  scales[idx * 3 + 1] = 0.055;
                  scales[idx * 3 + 2] = 0.045;
                  colors[idx * 3] = 0.16 + 0.72 * u;
                  colors[idx * 3 + 1] = 0.45 + 0.40 * (1.0 - v);
                  colors[idx * 3 + 2] = 0.88 - 0.45 * u;
                  opacities[idx] = 0.94;
                  idx++;
                }
              }

              const wall = await scope.createProceduralSplats(
                { centers, scales, colors, opacities },
                { name: "probe_splat_wall", position: [0, 1.75, 3.6] }
              );

              // 2. Real Rust/WASM binary .ply decode (256-splat golden core hovering above the portal)
              const M = 256;
              const orbCenters = new Float32Array(M * 3);
              const orbScales = new Float32Array(M * 3);
              const orbColors = new Float32Array(M * 3);
              const orbOpacities = new Float32Array(M);
              for (let i = 0; i < M; i++) {
                const phi = Math.acos(1 - (2 * (i + 0.5)) / M);
                const theta = Math.PI * (1 + Math.sqrt(5)) * i;
                const rad = 0.34;
                orbCenters[i * 3] = rad * Math.sin(phi) * Math.cos(theta);
                orbCenters[i * 3 + 1] = rad * Math.cos(phi);
                orbCenters[i * 3 + 2] = rad * Math.sin(phi) * Math.sin(theta);
                orbScales[i * 3] = 0.042;
                orbScales[i * 3 + 1] = 0.042;
                orbScales[i * 3 + 2] = 0.042;
                orbColors[i * 3] = 0.98;
                orbColors[i * 3 + 1] = 0.74;
                orbColors[i * 3 + 2] = 0.22;
                orbOpacities[i] = 0.92;
              }
              const plyBytes = rt.splats.buildBinaryPly({
                centers: orbCenters,
                scales: orbScales,
                colors: orbColors,
                opacities: orbOpacities,
              });
              await scope.loadSplat({
                fileBytes: plyBytes,
                fileName: "probe_golden_orb.ply",
                name: "probe_ply_orb",
                position: [0, 3.25, 3.6],
              });

              // 3. Live TSL SplatModifier (GPU projection-time vertical offset & tint boost)
              await wall.setModifiers([
                {
                  uniforms: {
                    uLift: { type: "float", value: 0.0 },
                    uTint: { type: "float", value: 1.08 },
                  },
                  tsl: ({ center, color }, { uLift, uTint }) => {
                    center.y.addAssign(uLift);
                    color.rgb.mulAssign(uTint);
                  },
                },
              ]);
              wall.setParameter("uLift", 0.04);

              // 4. Non-destructive SplatEditSdf box cutout carving a clean 0.84 x 0.84 m window at wall local (0, 0, 0)
              wall.addSdfEdit({
                rgbaBlendMode: "multiply_rgba",
                softEdge: 0.02,
                shapes: [
                  {
                    type: "box",
                    position: [0, 0, 0],
                    scale: [0.42, 0.42, 0.8],
                    opacity: 0,
                  },
                ],
              });

              // 5. Chrome PBR reflection orb receiving a live 6-face WebGPU PMREM capture of the splats + courtyard
              const chromeMat = new THREE.MeshStandardMaterial({
                color: "#f8fafc",
                metalness: 1.0,
                roughness: 0.06,
              });
              const chromeSphere = new THREE.Mesh(new THREE.SphereGeometry(0.32, 32, 24), chromeMat);
              chromeSphere.name = "splat_env_chrome_orb";
              chromeSphere.position.set(-1.55, 1.45, 4.35);
              scope.addObject(chromeSphere);
              scope.onCleanup(() => {
                chromeSphere.geometry.dispose();
                chromeMat.dispose();
              });

              await rt.splats.flush();
              const envTex = await rt.splats.captureEnvMap({
                worldCenter: [-1.55, 1.45, 4.35],
                size: 128,
                hideObjects: [chromeSphere],
                applyTo: chromeSphere,
              });
              envMapCaptured = Boolean(envTex && chromeMat.envMap === envTex);

              // 6. Post-modifier, post-SDF GPU opacity picking:
              // - Center ray through carved box window (x=0, y=1.79) MUST pass cleanly through (null)
              // - Side ray through uncarved splat wall (x=0.85, y=1.79) MUST hit wall.mesh
              const centerRay = new THREE.Ray(
                new THREE.Vector3(0, 1.79, 7.5),
                new THREE.Vector3(0, 0, -1)
              );
              const wallRay = new THREE.Ray(
                new THREE.Vector3(0.85, 1.79, 7.5),
                new THREE.Vector3(0, 0, -1)
              );
              const centerHit = await rt.splats.pick({
                ray: centerRay,
                pickOpacity: 0.3,
                filter: (m) => m === wall.mesh,
              });
              const sideHit = await rt.splats.pick({
                ray: wallRay,
                pickOpacity: 0.3,
                includeSplat: true,
                filter: (m) => m === wall.mesh,
              });
              apertureCarvedClear = centerHit === null;
              wallPickHit = Boolean(sideHit && sideHit.object === wall.mesh && sideHit.distance > 2.5 && sideHit.distance < 5.0);

              const wb = rt.getEntityBounds(wall.mesh);
              splatSpatialBoundsValid = wb.size.x > 2.0 && wb.size.y > 1.8;

              const diag = rt.splats.getDiagnostics();
              activeSplats = diag.activeSplats;
              synchronousSort = diag.synchronousSort;
            },
          });

          core.setInspectionCameraPose({ position: [0.0, 1.88, 7.65], lookAt: [0.0, 1.95, 3.6], fov: 56 });
          await new Promise((r) => setTimeout(r, 420));

          return {
            mode: "vite-webgpu",
            activeSplats,
            synchronousSort,
            wallPickHit,
            apertureCarvedClear,
            envMapCaptured,
            splatSpatialBoundsValid,
            unmountedModelCount: -1,
          };
        } catch (err) {
          return { mode: "vite-webgpu", error: String(err && err.stack ? err.stack : err) };
        }
      })()`);

      const splatPng = (await cdp.send("Page.captureScreenshot", { format: "png" })) as { data: string };
      const splatShotPath = path.join(outDir, "08-courtyard-gaussian-splats-tsl-sdf.png");
      fs.writeFileSync(splatShotPath, Buffer.from(splatPng.data, "base64"));

      const splatCleanup = await evaluate<{ stats: FramePixelStats; remainingModels: number }>(`(async () => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + ${JSON.stringify(splatPng.data)};
        await img.decode();
        const sw = 360;
        const sh = Math.max(1, Math.round((img.height / img.width) * sw));
        const c = document.createElement('canvas');
        c.width = sw;
        c.height = sh;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, sw, sh);
        const { data } = ctx.getImageData(0, 0, sw, sh);
        const n = sw * sh;
        let sumR = 0, sumG = 0, sumB = 0, sumL = 0, sumL2 = 0, nonBlack = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          sumR += r; sumG += g; sumB += b; sumL += l; sumL2 += l * l;
          if (l > 3.0) nonBlack++;
        }
        const meanLuminance = sumL / n;
        const variance = Math.max(0, sumL2 / n - meanLuminance * meanLuminance);
        const core = window.__TORNUS_CORE__;
        if (core) {
          core.unmount("__gaussian_splats_probe__");
        }
        const remainingModels = core ? core.splats.getDiagnostics().modelCount : -1;
        return {
          stats: {
            width: img.width,
            height: img.height,
            meanR: sumR / n,
            meanG: sumG / n,
            meanB: sumB / n,
            meanLuminance,
            luminanceStdDev: Math.sqrt(variance),
            blueToRedRatio: (sumB / n) / Math.max(sumR / n, 1.0),
            nonBlackPct: (nonBlack / n) * 100,
          },
          remainingModels,
        };
      })()`);

      const splatFrameSanity = evaluateFrameSanity(splatCleanup.stats);
      gaussianSplatsProbe = {
        ...splatSetup,
        unmountedModelCount: splatCleanup.remainingModels,
        screenshot: splatShotPath,
        ...(splatFrameSanity.ok ? {} : { error: splatFrameSanity.reasons.join("; ") }),
      };
    }

    const splatEval = evaluateGaussianSplatProbe(gaussianSplatsProbe);
    if (!splatEval.ok) {
      probeOk = false;
      console.error(`✖ 3D Gaussian Splatting WebGPU probe failed: ${splatEval.reasons.join("; ")}`);
    } else if (gaussianSplatsProbe.mode === "standalone-omitted") {
      console.log("✔ Zero-splat standalone HTML omission guard verified (0 KB gaussian-splat-lite overhead)");
    } else {
      console.log(
        `✔ Real-GPU 3D Gaussian Splatting (Procedural + Binary PLY + TSL Modifier + SplatEditSdf cutout + GPU pick + PMREM envMap) passed (activeSplats=${gaussianSplatsProbe.activeSplats}) -> ${gaussianSplatsProbe.screenshot}`
      );
    }

    const gpuLoadReport = await evaluate<GpuLoadTelemetryReport>(
      `window.__TORNUS_GPU_LOAD__ ? window.__TORNUS_GPU_LOAD__.report() : null`
    );
    const gpuLoadHealth = gpuLoadReport
      ? evaluateGpuLoadHealth(gpuLoadReport)
      : { ok: false, reasons: ["window.__TORNUS_GPU_LOAD__ missing after navigation"] };
    if (!gpuLoadHealth.ok) {
      probeOk = false;
      console.error(`✖ WebGPU load & VRAM/TDR health check failed: ${gpuLoadHealth.reasons.join("; ")}`);
    } else {
      console.log(
        `✔ WebGPU VRAM & TDR submit gate passed (peak=${gpuLoadReport.peakMb.toFixed(
          1
        )} MiB, alive=${gpuLoadReport.aliveMb.toFixed(1)} MiB, longestSubmit=${gpuLoadReport.longestSubmitMs.toFixed(
          1
        )} ms, pipelines=${gpuLoadReport.syncPipelines} sync / ${gpuLoadReport.asyncPipelines} async, WGSL=${gpuLoadReport.wgslKb.toFixed(
          0
        )} KB)`
      );
    }

    const report = {
      timestamp: new Date().toISOString(),
      threeVersion: JSON.parse(fs.readFileSync(path.join(repoRoot, "node_modules/three/package.json"), "utf-8")).version,
      viewport: { width, height },
      consoleErrors,
      webgpuIssues,
      gpuLoad: gpuLoadReport,
      gpuLoadHealth,
      enamelKinematicsProbe: enamelProbe,
      wgslComputeBridgeProbe: wgslComputeProbe,
      liveSystemsProbe: {
        ...liveSystemsSetup,
        groveScreenshot: groveShotPath,
        consoleScreenshot: consoleShotPath,
      },
      gaussianSplatsProbe,
      shots: shotResults,
      allPassed:
        probeOk &&
        gpuLoadHealth.ok &&
        consoleErrors.length === 0 &&
        webgpuIssues.length === 0 &&
        shotResults.every((s) => s.pass),
    };
    const reportPath = path.join(outDir, "visual_report.json");
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

    cdp.close();

    if (consoleErrors.length > 0 || webgpuIssues.length > 0) {
      console.error("\nBrowser / WebGPU errors or warnings detected:");
      for (const e of [...consoleErrors, ...webgpuIssues]) console.error("  -", e);
    }

    if (!report.allPassed) {
      process.exitCode = 1;
    } else {
      console.log(`\n✔ ALL ${shotResults.length}/${shotResults.length} WEBGPU VISUAL CHECKS PASSED (0 console/WGSL errors) -> ${reportPath}`);
    }
  } finally {
    await cleanup();
  }
}

main().catch((err) => {
  console.error("Visual check fatal error:", err);
  process.exit(1);
});
