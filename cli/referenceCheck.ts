#!/usr/bin/env node
/**
 * Real-GPU Reference Path-Tracer `(frame_ms, reference_delta)` Benchmark (`npm run check:reference`).
 *
 * Implements the reference-oracle workflow on Tornus Mode 1 (`world`) at $0.00 (zero LLM API calls):
 * 1. Verifies mandatory failing controls on the perceptual delta & SSIM scorer.
 * 2. Launches Tornus Mode 1 in-process and drives installed Google Chrome / Edge on the real GPU via CDP.
 * 3. For canonical camera views across Starter Courtyard and GoldenEye 007 Dam:
 *    - Measures settled real-time WebGPU render duration (`avgRenderMs`) and captures RGBA pixels
 *      for both `"high"` (full RenderPipeline: BRDF GTAO, SSR, Godrays, CSM, refractive water) and `"direct"` (no post-processing).
 *    - Accumulates an unbiased multi-bounce WebGPU path-traced reference snapshot (`WebGPUPathTracer`, default `64 spp`,
 *      configurable via `--samples 256`) from the exact same camera and scene, then cleanly restores real-time rendering.
 *    - Computes `(frame_ms, mae, rmse, p95, psnrDb, ssim)` against the path-traced reference and writes 3-panel
 *      `Real-Time | Reference Path-Traced | Perceptual Delta Heatmap` PNG strips + `reference_report.json`.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import {
  buildThreePanelComparisonRgba,
  computeReferenceDelta,
  encodeRgbaPng,
  evaluateReferenceAlignment,
  verifyReferenceFailingControls,
  type ReferenceDeltaMetrics,
} from "../engine/referenceMetrics";
import { tornusVitePlugin } from "../engine/vitePlugin";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

type Json = Record<string, unknown>;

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
    throw new Error("No installed Google Chrome or Microsoft Edge binary found for real-GPU WebGPU reference check.");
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

  send(method: string, params: Json = {}, timeoutMs = 120_000): Promise<Json> {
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
    const consoleErrors: string[] = [];
  const webgpuIssues: string[] = [];

  try {
      this.ws.close();
    } catch {
      // Ignore
    }
  }
}

interface ReferenceShotSpec {
  id: string;
  scenario: "courtyard" | "dam";
  label: string;
  position: [number, number, number];
  lookAt: [number, number, number];
  fov: number;
  sunHour?: number;
}

const REFERENCE_SHOTS: ReferenceShotSpec[] = [
  {
    id: "ref-01-courtyard-colonnade",
    scenario: "courtyard",
    label: "Mediterranean Courtyard — Fluted Columns, Travertine Paving & Zellige Reflecting Basin",
    position: [0.4, 2.35, 11.4],
    lookAt: [0.0, 2.15, -1.2],
    fov: 62,
    sunHour: 15.75,
  },
  {
    id: "ref-02-dam-concrete-crest",
    scenario: "dam",
    label: "GoldenEye 007 Dam Crest — Shuttered Concrete, Wet Puddles, Intake Towers & Alpine HDRI",
    position: [-68.0, 2.45, -1.8],
    lookAt: [42.0, 4.2, -2.5],
    fov: 62,
  },
];

function parseArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  const pref = args.find((a) => a.startsWith(`${flag}=`));
  return pref ? pref.slice(flag.length + 1) : undefined;
}

async function main(): Promise<void> {
  verifyReferenceFailingControls();
  console.log("✔ Reference delta scorer failing controls verified (5/5 identity, black, blown-white, broken-ref & degraded-contrast controls)");

  const args = process.argv.slice(2);
  const samples = Math.max(8, Math.min(1024, Number(parseArg(args, "--samples") ?? 64) || 64));
  const width = Math.max(320, Number(parseArg(args, "--width") ?? 720) || 720);
  const height = Math.max(200, Number(parseArg(args, "--height") ?? 450) || 450);
  const evalScale = 0.5;
  const evalW = Math.max(160, Math.round(width * evalScale));
  const evalH = Math.max(100, Math.round(height * evalScale));

  const outDir = path.resolve(
    process.cwd(),
    parseArg(args, "--out-dir") ?? path.join(repoRoot, ".tornus-cache", "reference-check")
  );
  fs.mkdirSync(outDir, { recursive: true });

  const server = await createServer({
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
  const baseUrl = `http://127.0.0.1:${port}/`;

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-ref-chrome-"));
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
    await server.close();
  };

  const consoleErrors: string[] = [];
  const webgpuIssues: string[] = [];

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

    const evaluate = async <T>(expression: string, timeoutMs = 120_000): Promise<T> => {
      const res = (await cdp.send(
        "Runtime.evaluate",
        {
          expression,
          awaitPromise: true,
          returnByValue: true,
        },
        timeoutMs
      )) as {
        result?: { value?: T };
        exceptionDetails?: { text: string; exception?: { description?: string } };
      };
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
      }
      return res.result?.value as T;
    };

    let ready = false;
    for (let i = 0; i < 80; i++) {
      ready = await evaluate<boolean>(
        `Boolean(window.__TORNUS_CORE__ && window.__TORNUS_CORE__.graphics.isReady() && window.__TORNUS_CORE__.getMountedModules().length >= 3)`
      ).catch(() => false);
      if (ready) break;
      await sleep(200);
    }
    if (!ready) {
      throw new Error(`Tornus WebGPURenderer did not initialize. Issues: ${[...consoleErrors, ...webgpuIssues].join(" | ")}`);
    }

    // Hide HUD chrome so 100% of captured pixels are pure 3D scene output
    await evaluate<void>(`(() => {
      for (const sel of ['#tornus-hud-host', '#world-controls-tray', '#fps-crosshair', '#controls-hint', '#world-overlay-root']) {
        const el = document.querySelector(sel);
        if (el && el instanceof HTMLElement) el.style.display = 'none';
      }
    })()`);

    const captureDownsampledRgba = async (): Promise<{ pngBase64: string; rgba: Uint8Array }> => {
      const shotPng = (await cdp.send("Page.captureScreenshot", { format: "png" })) as { data: string };
      const rgbaB64 = await evaluate<string>(`(async () => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + ${JSON.stringify(shotPng.data)};
        await img.decode();
        const c = document.createElement('canvas');
        c.width = ${evalW};
        c.height = ${evalH};
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, ${evalW}, ${evalH});
        const bytes = ctx.getImageData(0, 0, ${evalW}, ${evalH}).data;
        let bin = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
          bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
        }
        return btoa(bin);
      })()`);
      return {
        pngBase64: shotPng.data,
        rgba: new Uint8Array(Buffer.from(rgbaB64, "base64")),
      };
    };

    const results: Array<{
      id: string;
      label: string;
      referenceSamples: number;
      referenceElapsedMs: number;
      referenceSamplesPerSec: number;
      highRealtimeMs: number;
      directRealtimeMs: number;
      highVsReference: ReferenceDeltaMetrics;
      directVsReference: ReferenceDeltaMetrics;
      restoredRealtimeCleanly: boolean;
      comparisonStripFile: string;
      pass: boolean;
      reasons: string[];
    }> = [];

    let currentScenario: "courtyard" | "dam" = "courtyard";

    for (const shot of REFERENCE_SHOTS) {
      if (shot.scenario !== currentScenario) {
        await evaluate<void>(`window.__TORNUS_LOAD_SCENARIO__?.(${JSON.stringify(shot.scenario)})`);
        currentScenario = shot.scenario;
        await sleep(950);
      }

      if (typeof shot.sunHour === "number" && shot.scenario === "courtyard") {
        await evaluate<void>(`(() => {
          const slider = document.querySelector('input[type="range"]');
          if (slider && slider instanceof HTMLInputElement) {
            slider.value = String(${shot.sunHour});
            slider.dispatchEvent(new Event('input', { bubbles: true }));
          }
        })()`);
        await sleep(300);
      }

      await evaluate<void>(
        `window.__TORNUS_CORE__?.setInspectionCameraPose(${JSON.stringify({
          position: shot.position,
          lookAt: shot.lookAt,
          fov: shot.fov,
        })})`
      );

      // 1. Measure Real-Time "high" quality tier (`GTAO` + `SSR` + `Godrays` + `CSM` + refractive water)
      await evaluate<void>(`window.__TORNUS_CORE__?.graphics.setQuality("high")`);
      await sleep(750);
      const highFrameStats = await evaluate<{ avgRenderMs: number }>(`(async () => {
        const core = window.__TORNUS_CORE__;
        for (let i = 0; i < 16; i++) {
          await new Promise((r) => requestAnimationFrame(() => r(null)));
        }
        return core.graphics.getFrameStats();
      })()`);
      const highCapture = await captureDownsampledRgba();
      fs.writeFileSync(path.join(outDir, `${shot.id}-realtime-high.png`), Buffer.from(highCapture.pngBase64, "base64"));

      // 2. Measure Real-Time "direct" tier (no post-processing)
      await evaluate<void>(`window.__TORNUS_CORE__?.graphics.setQuality("direct")`);
      await sleep(350);
      const directFrameStats = await evaluate<{ avgRenderMs: number }>(`(async () => {
        const core = window.__TORNUS_CORE__;
        for (let i = 0; i < 12; i++) {
          await new Promise((r) => requestAnimationFrame(() => r(null)));
        }
        return core.graphics.getFrameStats();
      })()`);
      const directCapture = await captureDownsampledRgba();
      await evaluate<void>(`window.__TORNUS_CORE__?.graphics.setQuality("high")`);
      await sleep(250);

      // 3. Converge Unbiased WebGPU Path-Traced Reference (`WebGPUPathTracer`) on the exact same camera & scene
      const refStatus = await evaluate<{
        samples: number;
        elapsedMs: number;
        samplesPerSecond: number;
        stage: string;
      }>(
        `window.__TORNUS_CORE__.graphics.renderReferenceSnapshot({ maxSamples: ${samples}, maxBounces: 6, timeoutMs: 65000 })`,
        90_000
      );
      const refCapture = await captureDownsampledRgba();
      fs.writeFileSync(
        path.join(outDir, `${shot.id}-reference-${samples}spp.png`),
        Buffer.from(refCapture.pngBase64, "base64")
      );

      // 4. Exit Reference Mode and verify round-trip real-time restoration
      const restored = await evaluate<{ isRef: boolean; runtimeErrors: number }>(`(async () => {
        const core = window.__TORNUS_CORE__;
        await core.graphics.setReferenceMode(false);
        for (let i = 0; i < 6; i++) {
          await new Promise((r) => requestAnimationFrame(() => r(null)));
        }
        return {
          isRef: core.graphics.isReferenceMode(),
          runtimeErrors: core.getDiagnostics().errors.length,
        };
      })()`);

      const highVsRef = computeReferenceDelta(highCapture.rgba, refCapture.rgba, evalW, evalH);
      const directVsRef = computeReferenceDelta(directCapture.rgba, refCapture.rgba, evalW, evalH);

      const strip = buildThreePanelComparisonRgba(highCapture.rgba, refCapture.rgba, evalW, evalH, 2.5);
      const stripPath = path.join(outDir, `${shot.id}-comparison-strip.png`);
      fs.writeFileSync(stripPath, encodeRgbaPng(strip.rgba, strip.width, strip.height));

      const verdict = evaluateReferenceAlignment(highVsRef);
      const reasons = [...verdict.reasons];
      if (refStatus.samples < samples) {
        reasons.push(`reference path tracer stopped early (${refStatus.samples}/${samples} spp)`);
      }
      if (restored.isRef) {
        reasons.push("setReferenceMode(false) did not exit reference mode cleanly");
      }
      if (restored.runtimeErrors > 0) {
        reasons.push(`Tornus runtime reported ${restored.runtimeErrors} error(s) after reference toggle`);
      }

      const pass = reasons.length === 0;
      results.push({
        id: shot.id,
        label: shot.label,
        referenceSamples: refStatus.samples,
        referenceElapsedMs: refStatus.elapsedMs,
        referenceSamplesPerSec: refStatus.samplesPerSecond,
        highRealtimeMs: highFrameStats.avgRenderMs,
        directRealtimeMs: directFrameStats.avgRenderMs,
        highVsReference: highVsRef,
        directVsReference: directVsRef,
        restoredRealtimeCleanly: !restored.isRef && restored.runtimeErrors === 0,
        comparisonStripFile: stripPath,
        pass,
        reasons,
      });

      console.log(
        `${pass ? "✔" : "✖"} [${shot.id}] RT_high=${highFrameStats.avgRenderMs.toFixed(2)}ms | Ref=${refStatus.samples}spp (${(
          refStatus.elapsedMs / 1000
        ).toFixed(1)}s, ${refStatus.samplesPerSecond.toFixed(0)} spp/s) | RMSE=${highVsRef.rmse.toFixed(
          4
        )} (direct=${directVsRef.rmse.toFixed(4)}) | SSIM=${highVsRef.ssim.toFixed(4)} | strip -> ${stripPath}`
      );
      if (!pass) {
        console.error(`    Reasons: ${reasons.join("; ")}`);
      }
    }

    const report = {
      timestamp: new Date().toISOString(),
      viewport: { width, height, evalWidth: evalW, evalHeight: evalH },
      targetReferenceSamples: samples,
      consoleErrors,
      webgpuIssues,
      shots: results,
      allPassed: consoleErrors.length === 0 && webgpuIssues.length === 0 && results.every((r) => r.pass),
    };
    const reportPath = path.join(outDir, "reference_report.json");
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

    cdp.close();

    if (consoleErrors.length > 0 || webgpuIssues.length > 0) {
      console.error("\nBrowser / WebGPU errors detected during reference check:");
      for (const e of [...consoleErrors, ...webgpuIssues]) console.error("  -", e);
    }

    if (!report.allPassed) {
      process.exitCode = 1;
    } else {
      console.log(`\n✔ ALL ${results.length}/${results.length} WEBGPU REFERENCE PATH-TRACER (ms, delta) CHECKS PASSED -> ${reportPath}`);
    }
  } catch (err) {
    console.error("Reference check error:", err);
    if (consoleErrors.length > 0 || webgpuIssues.length > 0) {
      console.error("\nBrowser / WebGPU errors or warnings before failure:");
      for (const e of [...consoleErrors, ...webgpuIssues]) console.error("  -", e);
    }
    process.exitCode = 1;
  } finally {
    await cleanup();
  }
}

main().catch((err) => {
  console.error("Reference check fatal error:", err);
  process.exit(1);
});
