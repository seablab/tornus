import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RenderProbeExecutor, RenderProbeRequest, RenderProbeResult } from "./adapter";

type Json = Record<string, unknown>;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function findLocalChromeBinary(): string {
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
    throw new Error("No installed Google Chrome or Microsoft Edge binary found for headless WebGPU Look-Dev probing.");
  }
  return found;
}

class MinimalCdpClient {
  private readonly ws: WebSocket;
  private readonly pending = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void }>();
  private nextId = 1;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(String(evt.data)) as {
        id?: number;
        result?: Json;
        error?: { message: string };
      };
      if (msg.id === undefined) return;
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

  static async connect(wsUrl: string): Promise<MinimalCdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error(`Failed to connect CDP WebSocket: ${wsUrl}`)), {
        once: true,
      });
    });
    return new MinimalCdpClient(ws);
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
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

export interface HeadlessCdpProbeHandle {
  executeProbe: RenderProbeExecutor;
  close(): Promise<void>;
}

/**
 * Launch a real-GPU headless Chrome session pointed at a live Tornus Mode 1 (or Mode 2) URL
 * and expose a `RenderProbeExecutor` compatible with `ViteBrowserAdapter.attachProbeExecutor(...)`.
 * Uses installed Chrome/Edge over native CDP (zero Playwright download).
 */
export async function startHeadlessCdpProbe(opts: {
  url: string;
  width?: number;
  height?: number;
  scenario?: "courtyard" | "dam";
}): Promise<HeadlessCdpProbeHandle> {
  const width = Math.max(320, Math.round(opts.width ?? 960));
  const height = Math.max(200, Math.round(opts.height ?? 540));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-lookdev-chrome-"));

  const chrome: ChildProcess = spawn(
    findLocalChromeBinary(),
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

  let cdp: MinimalCdpClient | null = null;
  const cleanup = async () => {
    cdp?.close();
    cdp = null;
    if (chrome.exitCode === null) {
      const exited = new Promise<void>((r) => chrome.once("exit", () => r()));
      chrome.kill();
      await Promise.race([exited, sleep(3_000)]);
    }
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };

  try {
    const debugHost = await new Promise<string>((resolve, reject) => {
      let stderrBuf = "";
      const timer = setTimeout(() => reject(new Error("Chrome remote debugging did not start within 25s")), 25_000);
      chrome.stderr?.on("data", (chunk: Buffer) => {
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
    if (!pageTarget) throw new Error("Chrome opened no page target.");
    cdp = await MinimalCdpClient.connect(pageTarget.webSocketDebuggerUrl);

    await cdp.send("Runtime.enable");
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send("Page.navigate", { url: opts.url });

    const evaluate = async <T>(expression: string, timeoutMs = 110_000): Promise<T> => {
      const res = (await cdp!.send(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true },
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

    // Wait for Mode 1 WebGPU core or general DOM app ready
    let ready = false;
    for (let i = 0; i < 80; i++) {
      ready = await evaluate<boolean>(
        `Boolean((window.__TORNUS_CORE__ && window.__TORNUS_CORE__.graphics.isReady() && window.__TORNUS_CORE__.getMountedModules().length >= 1) || (document.readyState === "complete" && !window.__TORNUS_CORE__ && i_check_ok))`
          .replace("i_check_ok", i > 15 ? "true" : "false")
      ).catch(() => false);
      if (ready) break;
      await sleep(200);
    }
    if (!ready) {
      throw new Error(`Timed out waiting for Tornus runtime to initialize at ${opts.url}.`);
    }

    if (opts.scenario === "dam") {
      await evaluate<void>(`window.__TORNUS_LOAD_SCENARIO__?.("dam")`).catch(() => {});
      await sleep(900);
    }

    // Let initial WGSL pipeline compilation settle across a fresh 600ms FPS window so baseline telemetry reflects steady-state FPS
    await evaluate<void>(`(async () => {
      const start = performance.now();
      while (performance.now() - start < 700) {
        await new Promise((r) => requestAnimationFrame(() => r(null)));
      }
    })()`).catch(() => {});

    const executeProbe: RenderProbeExecutor = async (
      spec: RenderProbeRequest,
      signal?: AbortSignal
    ): Promise<RenderProbeResult> => {
      if (signal?.aborted) {
        return { ok: false, mode: spec.mode, renderMs: 0, error: "Aborted" };
      }
      const res = await evaluate<RenderProbeResult | null>(
        `(async () => {
          const core = window.__TORNUS_CORE__;
          if (core && typeof core.captureRenderProbe === "function") {
            return await core.captureRenderProbe(${JSON.stringify(spec)});
          }
          return null;
        })()`,
        spec.includeReference || spec.mode === "pathtrace" ? 115_000 : 30_000
      );
      if (res) {
        return res;
      }
      // Fallback for Mode 2 wrapped DOM apps without __TORNUS_CORE__
      const t0 = performance.now();
      const shot = (await cdp!.send("Page.captureScreenshot", { format: "png" })) as { data: string };
      const liveState = await evaluate<Record<string, unknown> | null>(
        `typeof window.__TORNUS_LIVE_SNAPSHOT__ === "function" ? window.__TORNUS_LIVE_SNAPSHOT__() : null`
      ).catch(() => null);
      return {
        ok: true,
        mode: spec.mode,
        imageBase64: shot.data,
        mimeType: "image/png",
        width,
        height,
        renderMs: Math.round(performance.now() - t0),
        liveState,
      };
    };

    return {
      executeProbe,
      close: cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
