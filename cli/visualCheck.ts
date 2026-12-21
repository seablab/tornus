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

    const report = {
      timestamp: new Date().toISOString(),
      threeVersion: JSON.parse(fs.readFileSync(path.join(repoRoot, "node_modules/three/package.json"), "utf-8")).version,
      viewport: { width, height },
      consoleErrors,
      webgpuIssues,
      enamelKinematicsProbe: enamelProbe,
      shots: shotResults,
      allPassed:
        probeOk &&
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
