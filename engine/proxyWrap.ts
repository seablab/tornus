import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import type { FabricBankSpec } from "./cacheFabric";
import type { MalleabilityTier } from "./manifest";
import { createTornusHttpRuntime, type TornusHttpRuntime } from "./vitePlugin";

/**
 * Build child dev-server environment for `tornus wrap`.
 * On macOS + Node >= 22, legacy native `fsevents@2.3.x` bindings used by chokidar v3
 * (Vite 4/5, Webpack, etc.) can silently drop all filesystem events, freezing HMR and
 * serving stale in-memory transforms. Preloading `fsWatchCompat.cjs` falls back cleanly
 * to Node's native `fs.watch` without modifying a single file in the target app.
 */
export function buildDevServerEnv(
  devEnv: Record<string, string>,
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  nodeVersion: string = process.version
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...baseEnv, BROWSER: "none", ...devEnv };
  const major = Number.parseInt(nodeVersion.replace(/^v/i, "").split(".")[0] || "0", 10);
  if (platform === "darwin" && major >= 22 && merged.TORNUS_KEEP_FSEVENTS !== "1") {
    const shimPath = path.resolve(import.meta.dirname, "fsWatchCompat.cjs");
    if (fs.existsSync(shimPath)) {
      const flag = shimPath.includes(" ") ? `--require "${shimPath}"` : `--require ${shimPath}`;
      const existing = String(merged.NODE_OPTIONS ?? "").trim();
      if (!existing.includes("fsWatchCompat.cjs")) {
        merged.NODE_OPTIONS = existing ? `${existing} ${flag}` : flag;
      }
      if (merged.CHOKIDAR_USEPOLLING === undefined) {
        merged.CHOKIDAR_USEPOLLING = "false";
      }
    }
  }
  return merged;
}

export interface ProxyWrapOptions {
  port: number;
  strictPort?: boolean;
  repoRoot: string;
  targetDir: string;
  targetMaxTokens?: number;
  knowledgePaths?: string[];
  specialistBanks?: FabricBankSpec[];
  initialTier?: MalleabilityTier;
  proxyUrl?: string;
  devCommand?: string;
  devCwd?: string;
  devEnv?: Record<string, string>;
}

export interface RunningProxyWrapServer {
  port: number;
  url: string;
  targetUrl: string;
  runtime: TornusHttpRuntime;
  close: () => Promise<void>;
}

function waitForPort(
  host: string,
  port: number,
  timeoutMs: number,
  child?: ChildProcess
): Promise<string> {
  const startedAt = Date.now();
  const candidates = host === "127.0.0.1" || host === "localhost" ? ["127.0.0.1", "::1"] : [host];
  return new Promise((resolve, reject) => {
    let settled = false;
    const onChildExit = (code: number | null, signal: string | null) => {
      if (settled) return;
      settled = true;
      reject(new Error(`Target dev server exited early (code=${code}, signal=${signal}).`));
    };
    child?.once("exit", onChildExit);

    const probe = () => {
      if (settled) return;
      let idx = 0;
      const tryNext = () => {
        if (settled) return;
        if (idx >= candidates.length) {
          if (Date.now() - startedAt > timeoutMs) {
            settled = true;
            child?.removeListener("exit", onChildExit);
            reject(new Error(`Timed out waiting for target dev server at ${host}:${port} after ${timeoutMs}ms.`));
            return;
          }
          setTimeout(probe, 180);
          return;
        }
        const cand = candidates[idx++];
        const sock = net.connect({ host: cand, port });
        sock.once("connect", () => {
          sock.destroy();
          if (!settled) {
            settled = true;
            child?.removeListener("exit", onChildExit);
            resolve(cand);
          }
        });
        sock.once("error", () => {
          sock.destroy();
          tryNext();
        });
      };
      tryNext();
    };
    probe();
  });
}

function formatHttpHeaders(headers: http.IncomingHttpHeaders, upstreamHost: string, upstreamOrigin: string): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue;
    const lower = k.toLowerCase();
    let val = Array.isArray(v) ? v.join(", ") : v;
    if (lower === "host") val = upstreamHost;
    else if (lower === "origin") val = upstreamOrigin;
    lines.push(`${k}: ${val}`);
  }
  return lines.join("\r\n");
}

function listenWithFallbackPort(server: http.Server, preferredPort: number, strictPort = false): Promise<number> {
  return new Promise((resolve, reject) => {
    let port = preferredPort;
    const tryListen = () => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.removeListener("listening", onListening);
        if (err.code === "EADDRINUSE" && !strictPort && preferredPort !== 0) {
          port += 1;
          tryListen();
          return;
        }
        reject(err);
      };
      const onListening = () => {
        server.removeListener("error", onError);
        const addr = server.address();
        resolve(typeof addr === "object" && addr ? addr.port : port);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port);
    };
    tryListen();
  });
}

/**
 * Universal Reverse-Proxy Wrap Server:
 * Wraps ANY local web dev server (Vite 4/5/6, Next.js, Webpack, Astro, etc.) on a single localhost port,
 * serving Tornus's Shadow-DOM HUD + SSE/API/Asset endpoints while transparently proxying HTTP + WebSocket HMR.
 */
export async function startProxyWrapServer(opts: ProxyWrapOptions): Promise<RunningProxyWrapServer> {
  const runtime = createTornusHttpRuntime({
    mode: "wrap",
    repoRoot: opts.repoRoot,
    targetDir: opts.targetDir,
    targetMaxTokens: opts.targetMaxTokens,
    knowledgePaths: opts.knowledgePaths,
    specialistBanks: opts.specialistBanks,
    initialTier: opts.initialTier,
  });

  const manifestAdapter = runtime.packed.manifest?.adapter;
  const devCommand = opts.devCommand ?? manifestAdapter?.devCommand;
  const devCwdRel = opts.devCwd ?? manifestAdapter?.devCwd ?? ".";
  const devEnv = { ...(manifestAdapter?.devEnv ?? {}), ...(opts.devEnv ?? {}) };
  const rawTargetUrl = opts.proxyUrl ?? manifestAdapter?.targetUrl ?? `http://127.0.0.1:${opts.port + 100}`;
  const upstream = new URL(rawTargetUrl);
  const upstreamPort = Number(upstream.port) || (upstream.protocol === "https:" ? 443 : 80);
  let upstreamHost = upstream.hostname || "localhost";

  let child: ChildProcess | undefined;
  if (devCommand) {
    const cwd = path.resolve(opts.targetDir, devCwdRel);
    console.log(`[Tornus Proxy] Starting app dev server in ${cwd}: ${devCommand}`);
    child = spawn(devCommand, {
      cwd,
      env: buildDevServerEnv(devEnv),
      stdio: ["ignore", "pipe", "pipe"],
      shell: true,
      detached: process.platform !== "win32",
    });
    child.stdout?.on("data", (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.trim()) console.log(`[App] ${line}`);
      }
    });
    child.stderr?.on("data", (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.trim()) console.error(`[App] ${line}`);
      }
    });
    upstreamHost = await waitForPort(upstreamHost, upstreamPort, 45_000, child);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const handled = await runtime.handleHttpRequest(req, res);
      if (handled) return;
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    const reqHeaders: http.OutgoingHttpHeaders = { ...req.headers, host: upstream.host };
    // Request uncompressed fresh HTML on loopback so HUD injection never hits gzip/br or empty 304 bodies.
    delete reqHeaders["accept-encoding"];
    if (String(req.headers.accept ?? "").includes("text/html")) {
      delete reqHeaders["if-none-match"];
      delete reqHeaders["if-modified-since"];
    }

    const proxyReq = http.request(
      {
        hostname: upstreamHost,
        port: upstreamPort,
        path: req.url ?? "/",
        method: req.method,
        headers: reqHeaders,
      },
      (proxyRes) => {
        const ctype = String(proxyRes.headers["content-type"] ?? "").toLowerCase();
        const status = proxyRes.statusCode ?? 200;
        const isHtml = ctype.includes("text/html") && status !== 304 && status < 400;
        if (!isHtml) {
          res.writeHead(status, proxyRes.headers);
          proxyRes.pipe(res);
          return;
        }

        const chunks: Buffer[] = [];
        proxyRes.on("data", (c) => chunks.push(Buffer.from(c)));
        proxyRes.on("end", () => {
          const html = Buffer.concat(chunks).toString("utf-8");
          const injected = runtime.injectHudHtml(html);
          const outHeaders: http.OutgoingHttpHeaders = { ...proxyRes.headers };
          delete outHeaders["content-length"];
          delete outHeaders["content-encoding"];
          delete outHeaders["transfer-encoding"];
          outHeaders["cache-control"] = "no-store";
          outHeaders["content-length"] = String(Buffer.byteLength(injected, "utf-8"));
          res.writeHead(status, outHeaders);
          res.end(injected);
        });
      }
    );

    proxyReq.on("error", (err) => {
      if (!res.headersSent) {
        res.statusCode = 502;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end(`Tornus proxy upstream unavailable (${upstream.origin}): ${err.message}`);
      }
    });
    req.pipe(proxyReq);
  });

  server.on("upgrade", (req, clientSocket, head) => {
    const upstreamSocket = net.connect(upstreamPort, upstreamHost, () => {
      const headerBlock = formatHttpHeaders(req.headers, upstream.host, upstream.origin);
      upstreamSocket.write(`${req.method ?? "GET"} ${req.url ?? "/"} HTTP/${req.httpVersion}\r\n${headerBlock}\r\n\r\n`);
      if (head.length > 0) upstreamSocket.write(head);
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    });
    upstreamSocket.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstreamSocket.destroy());
  });

  const killChild = () => {
    if (!child || child.killed || child.pid === undefined) return;
    if (process.platform === "win32") {
      try {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        try {
          child.kill();
        } catch {}
      }
      return;
    }
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {}
    }
  };

  const boundPort = await listenWithFallbackPort(server, opts.port, opts.strictPort);
  const url = `http://localhost:${boundPort}/`;
  console.log(`\n  ➜  Local:   ${url} (proxying ${upstream.origin})\n`);

  const onSig = () => {
    killChild();
    server.close();
    process.exit(0);
  };
  process.once("SIGINT", onSig);
  process.once("SIGTERM", onSig);

  return {
    port: boundPort,
    url,
    targetUrl: upstream.origin,
    runtime,
    close: async () => {
      process.removeListener("SIGINT", onSig);
      process.removeListener("SIGTERM", onSig);
      killChild();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export interface ConnectApiBridgeOptions {
  port?: number;
  repoRoot: string;
  targetDir: string;
  targetMaxTokens?: number;
  knowledgePaths?: string[];
  specialistBanks?: FabricBankSpec[];
  initialTier?: MalleabilityTier;
}

export interface RunningConnectApiBridge {
  port: number;
  url: string;
  runtime: TornusHttpRuntime;
  close: () => Promise<void>;
}

/**
 * Lightweight localhost HTTP API sidecar for Mode 3 (`tornus connect --api-port <port>`):
 * Exposes the exact same host-agnostic endpoints (`/api/tornus/character/compile`,
 * `/api/tornus/character/glb/*`, `/api/npc/tts`, `/api/npc/decide-batch`, `/api/npc/speak`,
 * `/api/tornus/assets/*`) to native engines like Blender, Unreal, Godot, and Python tools!
 */
export async function startConnectApiBridge(
  opts: ConnectApiBridgeOptions
): Promise<RunningConnectApiBridge> {
  const runtime = createTornusHttpRuntime({
    mode: "wrap",
    repoRoot: opts.repoRoot,
    targetDir: opts.targetDir,
    targetMaxTokens: opts.targetMaxTokens,
    knowledgePaths: opts.knowledgePaths,
    specialistBanks: opts.specialistBanks,
    initialTier: opts.initialTier,
  });

  const server = http.createServer(async (req, res) => {
    try {
      const handled = await runtime.handleHttpRequest(req, res);
      if (handled) return;
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Not found on Tornus Connect API bridge." }));
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    }
  });

  const boundPort = await listenWithFallbackPort(server, opts.port ?? 0, false);
  const url = `http://127.0.0.1:${boundPort}`;
  return {
    port: boundPort,
    url,
    runtime,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
