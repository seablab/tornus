import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { Plugin, ViteDevServer } from "vite";
import { createHostAdapter, ViteBrowserAdapter, type RenderProbeResult } from "./adapter";
import { AssetBridge, type AssetKind, type AssetPackRequestItem, type AssetProviderId, type AssetResolution } from "./assetBridge";
import { KvCacheFabric, type FabricBankSpec } from "./cacheFabric";
import { TornusCharacterCompiler, type CharacterCompileRequest } from "./characterCompiler";
import {
  runEarlyMaquetteGate,
  type MaquetteAuditRules,
  type MaquettePartInput,
  type MaquetteRenderOptions,
} from "./maquetteGate";
import { loadMergedEnv, loadTornusConfig } from "./config";
import { TornusCrowdEngine, type CrowdDecideBatchRequest } from "./crowdEngine";
import { GeoPipeline, type GeoImageryProvider } from "./geoPipeline";
import { exportStandaloneWorldHtml } from "./htmlExporter";
import { buildHudScript } from "./hudInject";
import { DEFAULT_HUD_THEME, HudThemeStore } from "./hudTheme";
import { IntentClarifier } from "./intentClarifier";
import { KnowledgePipeline } from "./knowledgePipeline";
import { LookDevRunner, type LookDevRunReport } from "./lookDevLoop";
import { resolveAppCapabilities, type MalleabilityTier } from "./manifest";
import { TornusMesh3dGenerator, type Mesh3dGenerateRequest } from "./meshGenerator";
import { FIDELITY_PROFILES, type FidelityProfile } from "./preBuildGrounding";
import { packWorldContext, packWrappedAppContext, type PackedContext } from "./packer";
import { SavantClient } from "./savantClient";
import { TornusSession, type GuardrailsMode } from "./session";
import { SnapClient } from "./snapClient";
import { SnapRouter } from "./snapRouter";
import { TornusTtsEngine } from "./ttsEngine";
import { VisionCriticClient } from "./visionCritic";
import { SharedRoomHub, type SharedRoomOperation } from "../world/src/runtime/stateStore";

export interface TornusPluginOptions {
  mode: "world" | "wrap";
  repoRoot: string;
  targetDir?: string;
  targetMaxTokens?: number;
  knowledgePaths?: string[];
  specialistPaths?: string[];
  specialistBanks?: FabricBankSpec[];
  initialTier?: MalleabilityTier;
}

async function readJsonBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
}

function beginSse(res: ServerResponse): (evt: unknown) => void {
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  return (evt: unknown) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    }
  };
}

export interface TornusHttpRuntime {
  packed: PackedContext;
  session: TornusSession;
  injectHudHtml: (html: string) => string;
  handleHttpRequest: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
  attachViteServer?: (server: ViteDevServer) => void;
}

export function createTornusHttpRuntime(options: TornusPluginOptions): TornusHttpRuntime {
  const mergedEnv = loadMergedEnv(options.repoRoot);
  const cfg = loadTornusConfig(options.repoRoot);
  const maxTokens = options.targetMaxTokens ?? cfg.targetMaxContextTokens;

  let packed: PackedContext;
  if (options.mode === "world") {
    packed = packWorldContext(options.repoRoot, maxTokens);
  } else {
    packed = packWrappedAppContext(
      options.targetDir ?? options.repoRoot,
      maxTokens,
      options.knowledgePaths ?? []
    );
  }

  const adapter = createHostAdapter(packed.manifest);
  const snapClient = new SnapClient(cfg);
  const snapRouter = new SnapRouter(snapClient);
  const intentClarifier = new IntentClarifier(cfg);
  const hudTheme = new HudThemeStore(
    packed.rootDir,
    cfg,
    options.mode === "wrap"
      ? {
          ...DEFAULT_HUD_THEME,
          barPosition: "bottom-dock",
          showQuickChips: false,
          compact: true,
        }
      : DEFAULT_HUD_THEME
  );
  const builtinPlaybooksRoot = path.resolve(options.repoRoot, "playbooks");
  const resolveBankPath = (rawPath: string): string => {
    if (rawPath.startsWith("tornus://playbooks/")) {
      const slug = rawPath.slice("tornus://playbooks/".length).replace(/^\/+/, "");
      const safe = slug.endsWith(".md") ? slug : `${slug}.md`;
      return path.resolve(builtinPlaybooksRoot, safe);
    }
    return path.isAbsolute(rawPath) ? rawPath : path.resolve(packed.rootDir, rawPath);
  };

  const manifestSpxfSpecs: FabricBankSpec[] = [];
  if (packed.manifest?.spxf?.banks?.length) {
    packed.manifest.spxf.banks.forEach((b, idx) => {
      const resolvedPaths = b.paths
        .map((p) => resolveBankPath(p))
        .filter((p) => fs.existsSync(p));
      if (resolvedPaths.length === 0) return;
      manifestSpxfSpecs.push({
        id: b.id || `bank_${idx + 1}`,
        label: b.label,
        paths: resolvedPaths,
        maxTokens: b.maxTokens,
      });
    });
  }
  const appCapabilities = resolveAppCapabilities(packed.rootDir, packed.mode, packed.manifest);
  const explicitCliSpecs: FabricBankSpec[] =
    options.specialistBanks && options.specialistBanks.length > 0
      ? options.specialistBanks
      : options.specialistPaths && options.specialistPaths.length > 0
        ? [{ id: "bank_1", label: "Specialist Corpus", paths: options.specialistPaths }]
        : [];
  const bankSpecs: FabricBankSpec[] =
    explicitCliSpecs.length > 0 ? [...manifestSpxfSpecs, ...explicitCliSpecs] : manifestSpxfSpecs;
  // Always instantiate KvCacheFabric so runtime-dropped GIS / historical datasets can hot-mount as frozen SPxF banks!
  // Manifest SPxF banks boot in standby (active=false) until the user clicks SPxF; explicit CLI --specialist activates immediately.
  const cacheFabric = new KvCacheFabric(cfg, bankSpecs, { active: explicitCliSpecs.length > 0 });
  const datasetsRoot = path.join(packed.rootDir, ".tornus-datasets");
  const datasetMimeFor = (fileName: string): string => {
    const lower = fileName.toLowerCase();
    if (lower.endsWith(".geojson")) return "application/geo+json; charset=utf-8";
    if (lower.endsWith(".json")) return "application/json; charset=utf-8";
    if (lower.endsWith(".gpx")) return "application/gpx+xml; charset=utf-8";
    if (lower.endsWith(".kml")) return "application/vnd.google-earth.kml+xml; charset=utf-8";
    if (lower.endsWith(".xml")) return "application/xml; charset=utf-8";
    if (lower.endsWith(".csv")) return "text/csv; charset=utf-8";
    if (lower.endsWith(".md")) return "text/markdown; charset=utf-8";
    if (lower.endsWith(".webp")) return "image/webp";
    if (
      lower.endsWith(".spz") ||
      lower.endsWith(".ply") ||
      lower.endsWith(".sog") ||
      lower.endsWith(".rad") ||
      lower.endsWith(".radc") ||
      lower.endsWith(".lcc2") ||
      lower.endsWith(".glb") ||
      lower.endsWith(".bin")
    ) {
      return "application/octet-stream";
    }
    return "text/plain; charset=utf-8";
  };
  const is3dgsSplatFilename = (fileName: string): boolean => {
    const lower = fileName.toLowerCase();
    return (
      lower.endsWith(".spz") ||
      lower.endsWith(".ply") ||
      lower.endsWith(".sog") ||
      lower.endsWith(".rad") ||
      lower.endsWith(".lcc2")
    );
  };
  const sanitizeRelativeDatasetPath = (raw: string): string | null => {
    const cleaned = raw.replace(/\\/g, "/").replace(/^\/+/, "").trim();
    if (!cleaned) return null;
    const parts = cleaned.split("/").filter(Boolean);
    if (parts.length === 0 || parts.length > 6) return null;
    const safeParts: string[] = [];
    for (const part of parts) {
      const seg = safeSegment(part);
      if (!seg) return null;
      safeParts.push(seg);
    }
    return safeParts.join("/");
  };
  const safeSegment = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("..") || trimmed.includes("\0")) {
      return null;
    }
    return trimmed;
  };
  const assets = new AssetBridge(packed.rootDir);
  const mesh3d = new TornusMesh3dGenerator(packed.rootDir, { assets, env: mergedEnv });
  const ttsEngine = new TornusTtsEngine(packed.rootDir, { env: mergedEnv });
  const characterCompiler = new TornusCharacterCompiler(packed.rootDir, assets, cfg.visionCritic);
  const knowledge = new KnowledgePipeline(options.repoRoot);
  const geo = new GeoPipeline(options.repoRoot);
  const sharedRooms = new SharedRoomHub();
  const session = new TornusSession(cfg, packed, {
    adapter,
    snapRouter,
    cacheFabric,
    hudTheme,
    assetBridge: assets,
    knowledge,
  });
  if (options.initialTier) {
    session.setTier(options.initialTier);
  }
  const baseVisionCfg = cfg.visionCritic ?? {
    provider: "none" as const,
    resolvedProvider: "none" as const,
    apiKey: "",
    model: "",
  };
  const visionCriticConfig = {
    ...baseVisionCfg,
    ...(packed.manifest?.lookdev?.visionProvider === "none"
      ? { provider: "none" as const, resolvedProvider: "none" as const }
      : {}),
    ...(packed.manifest?.lookdev?.visionModel ? { model: packed.manifest.lookdev.visionModel } : {}),
  };
  const visionCritic = new VisionCriticClient(visionCriticConfig);
  const lookDevRunner = new LookDevRunner(session, visionCritic);
  const lookDevArtifactsRoot = path.join(packed.rootDir, ".tornus-cache", "lookdev");

  interface ActiveLookDevStream {
    abortController: AbortController;
    running: boolean;
    emit: (payload: unknown) => void;
  }
  let activeLookDev: ActiveLookDevStream | null = null;
  let lastLookDevReport: LookDevRunReport | null = null;
  const pendingProbeReplies = new Map<
    string,
    { resolve: (res: RenderProbeResult) => void; timer: ReturnType<typeof setTimeout> }
  >();

  if (adapter instanceof ViteBrowserAdapter) {
    adapter.attachProbeExecutor((spec, signal) => {
      const current = activeLookDev;
      if (!current || !current.running) {
        return Promise.resolve({
          ok: false,
          mode: spec.mode,
          renderMs: 0,
          error: "No active browser HUD Look-Dev stream is connected to capture a render probe.",
        });
      }
      const probeId = `probe_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const timeoutMs = spec.mode === "pathtrace" || spec.includeReference ? 105_000 : 25_000;
      return new Promise<RenderProbeResult>((resolve) => {
        const timer = setTimeout(() => {
          pendingProbeReplies.delete(probeId);
          resolve({
            ok: false,
            mode: spec.mode,
            renderMs: timeoutMs,
            error: `Live browser render probe timed out after ${Math.round(timeoutMs / 1000)}s.`,
          });
        }, timeoutMs);
        const onAbort = () => {
          clearTimeout(timer);
          pendingProbeReplies.delete(probeId);
          resolve({ ok: false, mode: spec.mode, renderMs: 0, error: "Render probe cancelled." });
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        pendingProbeReplies.set(probeId, {
          timer,
          resolve: (res) => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            resolve(res);
          },
        });
        try {
          current.emit({ type: "probe_request", probeId, spec });
        } catch (err) {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          pendingProbeReplies.delete(probeId);
          resolve({
            ok: false,
            mode: spec.mode,
            renderMs: 0,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });
    });
  }

  const dialogueClient = new SavantClient(cfg);
  const crowdEngine = new TornusCrowdEngine(snapClient, dialogueClient);

  const fabricSt = cacheFabric.hasBanks() ? cacheFabric.getStatus(packed.estTokens) : null;
  const specTag = fabricSt
    ? ` | SPxF=${fabricSt.totalBrains} prefix banks (${fabricSt.active ? "active" : "standby"}, up to ~${(fabricSt.combinedContextPoolTokens / 1_000_000).toFixed(2)}M Staged Context Set)`
    : "";
  console.log(
    `\n[Tornus] Mode=${packed.mode.toUpperCase()} | Manifest=${packed.manifest?.name ?? "auto"} | Tier=${session.getTier()} | Adapter=${adapter.kind} | Packed ${packed.totalFiles} files (${(
      packed.totalBytes /
      1024 /
      1024
    ).toFixed(2)} MB, ~${(packed.estTokens / 1_000_000).toFixed(2)}M tokens)${specTag} | Prefix=${packed.prefixHash}\n`
  );
  if (!cfg.apiKey && !process.env.NODE_TEST_CONTEXT) {
    console.log(
      `[Tornus] Note: SUBQ_API_KEY is not set yet. You can explore the 3D world offline right now,\n` +
        `         or get a key at https://console.subq.ai, add SUBQ_API_KEY=... to .env.local, and restart to enable Prime & live AI edits.\n`
    );
  }

  const hudSource = buildHudScript(options.mode);
  const injectHudHtml = (html: string): string => {
    const scriptTag = `<script type="module" src="/@tornus/hud.js"></script>`;
    return html.includes("</body>")
      ? html.replace("</body>", `${scriptTag}\n</body>`)
      : `${html}\n${scriptTag}`;
  };

  interface ActiveMutationStream {
    abortController: AbortController;
    running: boolean;
    replayEvents: unknown[];
    latestPhaseEvent: unknown | null;
    listeners: Set<{ emit: (payload: unknown) => void; close: () => void }>;
  }
  let activeMutation: ActiveMutationStream | null = null;

  const broadcastMutationEvent = (stream: ActiveMutationStream, evt: unknown) => {
    const rec = evt as { type?: string };
    if (
      rec?.type === "snap_route" ||
      rec?.type === "spec_expanded" ||
      rec?.type === "plan" ||
      rec?.type === "grounding" ||
      rec?.type === "stage_start" ||
      rec?.type === "stage_done"
    ) {
      stream.replayEvents.push(evt);
    } else if (rec?.type === "phase") {
      stream.latestPhaseEvent = evt;
    }
    for (const listener of Array.from(stream.listeners)) {
      try {
        listener.emit(evt);
      } catch {
        stream.listeners.delete(listener);
      }
    }
  };

  const handleHttpRequest = async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    let handled = true;
    const next = () => {
      handled = false;
    };
    await (async () => {
      const rawUrl = req.url ?? "/";
      const parsedUrl = new URL(rawUrl, "http://localhost");
      const pathname = parsedUrl.pathname;

        // Serve injected floating Tornus HUD
        if (pathname === "/@tornus/hud.js") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/javascript; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(hudSource);
          return;
        }

        // Session status & Stratified Context breakdown
        if (pathname === "/api/tornus/status" && req.method === "GET") {
          sendJson(res, 200, {
            ...session.getStatus(),
            apiKeyConfigured: Boolean(cfg.apiKey),
            capabilities: appCapabilities,
            mutationInFlight: Boolean(activeMutation?.running),
          });
          return;
        }

        // Explicit cancel endpoint (decoupled from browser socket close so Vite full-page reloads NEVER kill Stage 2/3!)
        if (pathname === "/api/tornus/cancel" && req.method === "POST") {
          const hadActive = Boolean(activeMutation?.running);
          if (activeMutation?.running) {
            activeMutation.abortController.abort();
          }
          sendJson(res, 200, { cancelled: hadActive, status: session.getStatus() });
          return;
        }

        // Re-attach SSE listener to an already running multi-stage mutation after a Vite full-page reload
        if (pathname === "/api/tornus/mutate/stream" && req.method === "GET") {
          const emit = beginSse(res);
          const stream = activeMutation;
          if (!stream || !stream.running) {
            emit({ type: "done", status: session.getStatus() });
            res.end();
            return;
          }
          for (const prev of stream.replayEvents) emit(prev);
          if (stream.latestPhaseEvent) emit(stream.latestPhaseEvent);
          const listener = {
            emit,
            close: () => {
              if (!res.writableEnded) res.end();
            },
          };
          stream.listeners.add(listener);
          await new Promise<void>((resolve) => {
            res.on("close", () => {
              stream.listeners.delete(listener);
              resolve();
            });
            res.on("finish", () => {
              stream.listeners.delete(listener);
              resolve();
            });
          });
          return;
        }

        // Toggle live malleability tier (2A Content Only vs 2A+2B Full Systems) without busting KV cache
        if (pathname === "/api/tornus/tier" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const nextTier: MalleabilityTier = body?.tier === "content" ? "content" : "systems";
            const status = session.setTier(nextTier);
            sendJson(res, 200, { activeTier: nextTier, status });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // Toggle live performance/experience guardrails (auto vs relaxed) without busting KV cache
        if (pathname === "/api/tornus/guardrails" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const mode: GuardrailsMode = body?.mode === "relaxed" ? "relaxed" : "auto";
            const status = session.setGuardrails(mode);
            sendJson(res, 200, { guardrails: mode, status });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // User-controlled Visual Fidelity & Performance Profile (zero KV-cache bust)
        if (pathname === "/api/tornus/fidelity" && req.method === "GET") {
          const active = session.getFidelityProfile();
          sendJson(res, 200, {
            fidelityProfile: active,
            spec: FIDELITY_PROFILES[active],
            profiles: FIDELITY_PROFILES,
          });
          return;
        }
        if (pathname === "/api/tornus/fidelity" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const raw = String(body?.profile ?? "").trim().toLowerCase();
            if (raw !== "performance" && raw !== "balanced" && raw !== "cinematic") {
              sendJson(res, 400, { error: 'profile must be "performance", "balanced", or "cinematic".' });
              return;
            }
            const profile = raw as FidelityProfile;
            const status = session.setFidelityProfile(profile);
            sendJson(res, 200, {
              fidelityProfile: profile,
              spec: FIDELITY_PROFILES[profile],
              status,
            });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // Toggle automatic Intent-to-Spec expansion for concise high-concept prompts (zero KV cache bust)
        if (pathname === "/api/tornus/autospec" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const enabled = body?.enabled !== false;
            const status = session.setAutoSpec(enabled);
            sendJson(res, 200, { autoSpec: enabled, status });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // Opt-in automatic cache keepalive or manual 1-token warm ping
        if (pathname === "/api/tornus/keepwarm" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            if (typeof body?.auto === "boolean") {
              const status = session.setAutoKeepWarm(body.auto);
              sendJson(res, 200, { autoKeepWarm: body.auto, status });
              return;
            }
            const ping = await session.keepWarmPing();
            sendJson(res, 200, { ...ping, status: session.getStatus() });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // Safe Malleable HUD presentation endpoints (never touches frozen recovery plane)
        if (pathname === "/api/tornus/export-html" && req.method === "POST") {
          if (options.mode !== "world") {
            sendJson(res, 400, {
              error: "Standalone single-file HTML export is only available in Tornus Mode 1 (world).",
            });
            return;
          }
          try {
            const body = await readJsonBody(req);
            const defaultScenario: "courtyard" | "dam" =
              body?.scenario === "dam" || body?.scenario === "goldeneye" ? "dam" : "courtyard";
            const maxMb = Number(body?.maxMb);
            const maxBytes =
              Number.isFinite(maxMb) && maxMb >= 2
                ? Math.floor(maxMb * 1024 * 1024)
                : undefined;
            const title =
              typeof body?.title === "string" && body.title.trim() ? body.title.trim() : undefined;
            const exported = await exportStandaloneWorldHtml({
              repoRoot: options.repoRoot,
              defaultScenario,
              maxBytes,
              title,
            });
            const filename =
              defaultScenario === "dam" ? "tornus-goldeneye-dam.html" : "tornus-world.html";
            sendJson(res, 200, {
              ok: true,
              filename,
              byteLength: exported.byteLength,
              jsBytes: exported.jsBytes,
              assetRawBytes: exported.assetRawBytes,
              assetGzipBytes: exported.assetGzipBytes,
              embeddedAssets: exported.embeddedAssets,
              skippedAssets: exported.skippedAssets,
              defaultScenario: exported.defaultScenario,
              html: exported.html,
            });
          } catch (err) {
            sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        if (pathname === "/api/tornus/hud-theme" && req.method === "GET") {
          sendJson(res, 200, { theme: hudTheme.get() });
          return;
        }
        if (pathname === "/api/tornus/hud-theme" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const theme = hudTheme.applyPatch(body?.patch ?? body ?? {});
            sendJson(res, 200, { theme, status: session.getStatus() });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname === "/api/tornus/hud-theme/reset" && req.method === "POST") {
          const theme = hudTheme.reset();
          sendJson(res, 200, { theme, status: session.getStatus() });
          return;
        }

        // Generalizable Snap Intent Clarification Gate (detects underspecified prompts & returns 3 clickable options!)
        if (pathname === "/api/tornus/clarify" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const instruction = String(body?.instruction ?? "").trim();
            if (!instruction) {
              sendJson(res, 200, { needed: false, question: "", options: [] });
              return;
            }
            const spxfActive = Boolean(cacheFabric?.isActive());
            const fabricBanks = spxfActive
              ? cacheFabric?.getBankDescriptors().map((b) => ({ id: b.id, label: b.label }))
              : undefined;
            const snapRoute = await snapRouter.route({
              instruction,
              mode: packed.mode,
              activeTier: session.getTier(),
              hasSpecialist: spxfActive,
              specialistBanks: fabricBanks,
              existingModules: packed.files.filter((f) => f.layer === "layer2_malleable").map((f) => f.relPath),
            });
            const shouldClarify =
              Boolean(body?.force) ||
              (snapRoute.surface !== "hud_ui" &&
                snapRoute.clarity === "ambiguous" &&
                snapRoute.clarityConfidence >= 0.72);
            if (!shouldClarify) {
              sendJson(res, 200, { needed: false, question: "", options: [], snapRoute });
              return;
            }
            const plan = await intentClarifier.clarify({
              instruction,
              mode: packed.mode,
              existingModules: packed.files.filter((f) => f.layer === "layer2_malleable").map((f) => f.relPath),
            });
            sendJson(res, 200, { ...plan, snapRoute });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // Staged Prefix Fusion (SPxF) / Staged Context Set endpoints (backward-compatible with /api/tornus/fabric/* & /specialist/*)
        if ((pathname === "/api/tornus/fabric/status" || pathname === "/api/tornus/spxf/status") && req.method === "GET") {
          const st = session.getStatus();
          sendJson(res, 200, {
            fabric: st.fabric,
            combinedContextTokens: st.combinedContextTokens,
            hotContextTokens: st.hotContextTokens,
          });
          return;
        }
        if ((pathname === "/api/tornus/fabric/toggle" || pathname === "/api/tornus/spxf/toggle") && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const active = body?.active !== false;
            const status = session.setSpxfActive(active);
            sendJson(res, 200, { active, status });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if ((pathname === "/api/tornus/spxf/banks/add" || pathname === "/api/tornus/fabric/banks/add") && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const rawFiles = Array.isArray(body?.files) ? body.files : [];
            if (rawFiles.length === 0) {
              sendJson(res, 400, { error: "Provide at least one file in `files: [{ name, content }]`." });
              return;
            }
            const label = String(body?.label ?? "").trim() || path.basename(String(rawFiles[0]?.name ?? "dataset"), path.extname(String(rawFiles[0]?.name ?? ""))) || "Dropped Dataset";
            const rawId = String(body?.id ?? label)
              .toLowerCase()
              .replace(/[^a-z0-9_]+/g, "_")
              .replace(/^_+|_+$/g, "")
              .slice(0, 28) || `drop_${Date.now().toString(36)}`;

            let bankId = rawId;
            let suffix = 2;
            while (cacheFabric.getBank(bankId)) {
              bankId = `${rawId.slice(0, 24)}_${suffix++}`;
            }

            const bankDir = path.join(datasetsRoot, bankId);
            fs.mkdirSync(bankDir, { recursive: true });
            const datasetUrls: string[] = [];
            const writtenFiles: Array<{ name: string; bytes: number; url: string }> = [];
            const splatManifestEntries: Array<{ name: string; ext: string; bytes: number; url: string }> = [];

            for (const item of rawFiles) {
              const relPath = sanitizeRelativeDatasetPath(
                String(item?.relativePath ?? item?.name ?? "")
              );
              if (!relPath) {
                sendJson(res, 400, { error: `Invalid dataset filename: ${String(item?.name ?? "")}` });
                return;
              }
              const isBase64 = item?.encoding === "base64";
              let fileBuf: Buffer;
              if (isBase64) {
                if (typeof item?.content !== "string") {
                  sendJson(res, 400, { error: `Dataset file "${relPath}" marked base64 requires string content.` });
                  return;
                }
                fileBuf = Buffer.from(item.content, "base64");
                if (fileBuf.length > 64_000_000) {
                  sendJson(res, 400, {
                    error: `Binary dataset file "${relPath}" exceeds 64 MB limit (${fileBuf.length} bytes).`,
                  });
                  return;
                }
              } else {
                const content =
                  typeof item?.content === "string" ? item.content : JSON.stringify(item?.content ?? "");
                fileBuf = Buffer.from(content, "utf-8");
                if (fileBuf.length > 8_000_000) {
                  sendJson(res, 400, {
                    error: `Dataset file "${relPath}" exceeds 8 MB text limit (${fileBuf.length} bytes).`,
                  });
                  return;
                }
              }

              const destPath = path.resolve(bankDir, ...relPath.split("/"));
              const resolvedBankRoot = path.resolve(bankDir);
              if (!destPath.startsWith(resolvedBankRoot + path.sep)) {
                sendJson(res, 400, { error: `Invalid dataset destination path: ${relPath}` });
                return;
              }
              fs.mkdirSync(path.dirname(destPath), { recursive: true });
              fs.writeFileSync(destPath, fileBuf);

              const encodedSubpath = relPath
                .split("/")
                .map((seg) => encodeURIComponent(seg))
                .join("/");
              const url = `/api/tornus/datasets/${encodeURIComponent(bankId)}/${encodedSubpath}`;
              datasetUrls.push(url);
              writtenFiles.push({ name: relPath, bytes: fileBuf.length, url });

              if (is3dgsSplatFilename(relPath) || relPath.toLowerCase().endsWith("lod-meta.json")) {
                splatManifestEntries.push({
                  name: relPath,
                  ext: path.extname(relPath).toLowerCase(),
                  bytes: fileBuf.length,
                  url,
                });
              }
            }

            // When binary 3DGS assets (.spz/.ply/.sog/.rad/.lcc2) are uploaded, emit a clean Markdown asset card
            // so SpecialistBrain (SPxF) indexes exact URLs & load/stream usage without scanning raw binary bytes.
            if (splatManifestEntries.length > 0 && !fs.existsSync(path.join(bankDir, "_3dgs_manifest.md"))) {
              const lines: string[] = [
                `# Tornus Dropped 3D Gaussian Splatting (\`3DGS\`) Dataset: ${label}`,
                "",
                `Bank ID: \`${bankId}\``,
                "",
                "## Runtime Streamable 3DGS Assets",
                "",
              ];
              for (const entry of splatManifestEntries) {
                const isStream =
                  entry.ext === ".lcc2" ||
                  entry.name.toLowerCase().endsWith("lod-meta.json") ||
                  (entry.ext === ".rad" && entry.bytes > 8_000_000);
                const fmt =
                  entry.ext === ".lcc2"
                    ? "lcc2"
                    : entry.ext === ".rad"
                      ? "rad"
                      : "sog";
                lines.push(`- **\`${entry.name}\`** (${(entry.bytes / 1024).toFixed(1)} KB)`);
                lines.push(`  - Runtime URL: \`${entry.url}\``);
                if (isStream) {
                  lines.push(
                    `  - Stream LOD in module: \`await scope.streamSplats({ format: "${fmt}", url: "${entry.url}" })\``
                  );
                } else {
                  lines.push(
                    `  - Load in module: \`const model = await scope.loadSplat({ url: "${entry.url}", position: [0, 0, 0] });\``
                  );
                }
              }
              fs.writeFileSync(path.join(bankDir, "_3dgs_manifest.md"), lines.join("\n") + "\n", "utf-8");
            }

            const maxTokens = typeof body?.maxTokens === "number" && body.maxTokens > 1000 ? body.maxTokens : 1_200_000;
            const bankSummary = cacheFabric.addBank({
              id: bankId,
              label,
              paths: [bankDir],
              maxTokens,
            });
            cacheFabric.setActive(true);

            let primedStatus: unknown = null;
            if (Boolean(body?.autoPrime)) {
              primedStatus = await cacheFabric.primeSingleBank(bankSummary.id);
              session.setAutoKeepWarm(true);
            }

            sendJson(res, 200, {
              ok: true,
              bank: bankSummary,
              primedStatus,
              files: writtenFiles,
              datasetUrls,
              status: session.getStatus(),
            });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (
          (pathname.startsWith("/api/tornus/spxf/banks/") || pathname.startsWith("/api/tornus/fabric/banks/")) &&
          req.method === "DELETE"
        ) {
          const id = decodeURIComponent(pathname.split("/").pop() ?? "").trim();
          const removed = id ? cacheFabric.removeBank(id) : false;
          sendJson(res, removed ? 200 : 404, {
            ok: removed,
            removed,
            bankId: id,
            status: session.getStatus(),
          });
          return;
        }
        if ((pathname === "/api/tornus/datasets" || pathname === "/api/tornus/datasets/") && req.method === "GET") {
          const datasets: Array<{
            bankId: string;
            label: string;
            files: Array<{ name: string; bytes: number; url: string }>;
          }> = [];
          if (fs.existsSync(datasetsRoot)) {
            const dirs = fs.readdirSync(datasetsRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
            for (const dir of dirs) {
              const dirPath = path.join(datasetsRoot, dir.name);
              const collected: Array<{ name: string; bytes: number; url: string }> = [];
              const walkBankFiles = (curDir: string, relPrefix: string, depth: number) => {
                if (depth > 4) return;
                const ents = fs
                  .readdirSync(curDir, { withFileTypes: true })
                  .sort((a, b) => a.name.localeCompare(b.name));
                for (const ent of ents) {
                  if (ent.name === "_3dgs_manifest.md") continue;
                  const full = path.join(curDir, ent.name);
                  const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
                  if (ent.isDirectory()) {
                    walkBankFiles(full, rel, depth + 1);
                  } else if (ent.isFile()) {
                    const st = fs.statSync(full);
                    const encodedRel = rel
                      .split("/")
                      .map((seg) => encodeURIComponent(seg))
                      .join("/");
                    collected.push({
                      name: rel,
                      bytes: st.size,
                      url: `/api/tornus/datasets/${encodeURIComponent(dir.name)}/${encodedRel}`,
                    });
                  }
                }
              };
              walkBankFiles(dirPath, "", 0);
              if (collected.length > 0) {
                const mounted = cacheFabric.getBank(dir.name)?.getStatus();
                datasets.push({ bankId: dir.name, label: mounted?.label ?? dir.name, files: collected });
              }
            }
          }
          sendJson(res, 200, { ok: true, datasets });
          return;
        }
        if ((pathname.startsWith("/api/tornus/datasets/") || rawUrl.startsWith("/api/tornus/datasets/")) && (req.method === "GET" || req.method === "HEAD")) {
          if (/(?:^|\/|\\|%2f|%5c)(?:\.\.|%2e%2e)(?:\/|\\|%2f|%5c|$)/i.test(rawUrl)) {
            sendJson(res, 400, { error: "Path traversal rejected by Tornus dataset streamer." });
            return;
          }
          const relParts = pathname
            .slice("/api/tornus/datasets/".length)
            .split("/")
            .filter(Boolean)
            .map((p) => decodeURIComponent(p));
          if (relParts.length < 2 || relParts.length > 7) {
            sendJson(res, 400, { error: "Expected /api/tornus/datasets/<bankId>/<filename>." });
            return;
          }
          const safeParts: string[] = [];
          for (const rawSeg of relParts) {
            const clean = safeSegment(rawSeg);
            if (!clean) {
              sendJson(res, 400, { error: "Invalid dataset path segment." });
              return;
            }
            safeParts.push(clean);
          }
          const fullPath = path.resolve(datasetsRoot, ...safeParts);
          const rootResolved = path.resolve(datasetsRoot);
          if (!fullPath.startsWith(rootResolved + path.sep) || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
            sendJson(res, 404, { error: "Dataset file not found." });
            return;
          }
          const stat = fs.statSync(fullPath);
          const leafName = safeParts[safeParts.length - 1]!;
          res.setHeader("Content-Type", datasetMimeFor(leafName));
          res.setHeader("Accept-Ranges", "bytes");
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Access-Control-Allow-Origin", "*");

          const rangeHeader = typeof req.headers.range === "string" ? req.headers.range.trim() : "";
          if (rangeHeader.startsWith("bytes=")) {
            const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
            if (!m || (m[1] === "" && m[2] === "")) {
              res.statusCode = 416;
              res.setHeader("Content-Range", `bytes */${stat.size}`);
              res.end();
              return;
            }
            let start = m[1] === "" ? Math.max(0, stat.size - Number(m[2])) : Number(m[1]);
            let end = m[1] === "" ? stat.size - 1 : m[2] === "" ? stat.size - 1 : Number(m[2]);
            if (m[2] !== "" && m[1] !== "" && end >= stat.size) {
              end = stat.size - 1;
            }
            if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= stat.size || end < start) {
              res.statusCode = 416;
              res.setHeader("Content-Range", `bytes */${stat.size}`);
              res.end();
              return;
            }
            const chunkLen = end - start + 1;
            res.statusCode = 206;
            res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
            res.setHeader("Content-Length", String(chunkLen));
            if (req.method === "HEAD") {
              res.end();
              return;
            }
            fs.createReadStream(fullPath, { start, end }).pipe(res);
            return;
          }

          res.statusCode = 200;
          res.setHeader("Content-Length", String(stat.size));
          if (req.method === "HEAD") {
            res.end();
            return;
          }
          fs.createReadStream(fullPath).pipe(res);
          return;
        }

        if ((pathname === "/api/tornus/fabric/prime-stream" || pathname === "/api/tornus/spxf/prime-stream") && req.method === "POST") {
          if (!cacheFabric || !cacheFabric.hasBanks()) {
            sendJson(res, 404, { error: "No SPxF prefix banks attached. Configure spxf.banks in tornus.json or pass --specialist." });
            return;
          }
          const emit = beginSse(res);
          const ac = new AbortController();
          res.on("close", () => {
            if (!res.writableEnded) ac.abort();
          });
          try {
            const body = await readJsonBody(req);
            const forceRewarm = Boolean(body?.forceRewarm);
            cacheFabric.setActive(true);
            session.setAutoKeepWarm(true);

            // Emit initial bank states immediately so every loading donut appears right away
            const st0 = session.getStatus();
            const brainAIdleMs = st0.lastCacheTouchAt ? Date.now() - st0.lastCacheTouchAt : Infinity;
            const brainANeedsPrime = !st0.primed || forceRewarm || brainAIdleMs >= 270_000;
            emit({
              type: "bank_state",
              bankId: "brain_a",
              label: packed.manifest?.name || (packed.mode === "world" ? "Live 3D World" : "Live App"),
              state: brainANeedsPrime ? "priming" : "warm",
              estTokens: st0.lastMeasuredPromptTokens || st0.estContextTokens,
              ...(st0.primed && !brainANeedsPrime
                ? { measuredTokens: st0.lastMeasuredPromptTokens || st0.estContextTokens, cachePct: st0.lastCachePct }
                : {}),
            });
            for (const b of st0.fabric?.banks ?? []) {
              const bIdleSec = b.idleSec ?? Infinity;
              const bWarm = b.status.primed && !forceRewarm && !b.status.keepwarmHalted && bIdleSec < 270;
              emit({
                type: "bank_state",
                bankId: b.id,
                label: b.label,
                state: bWarm ? "warm" : "queued",
                estTokens: b.status.lastMeasuredPromptTokens || b.status.estTokens,
                ...(bWarm ? { measuredTokens: b.status.lastMeasuredPromptTokens || b.status.estTokens, cachePct: b.status.lastCachePct } : {}),
              });
            }
            emit({ type: "status", status: session.getStatus() });

            if (brainANeedsPrime) {
              const tA = Date.now();
              await session.prime(undefined, ac.signal, forceRewarm);
              const stAfterA = session.getStatus();
              emit({
                type: "bank_state",
                bankId: "brain_a",
                label: packed.manifest?.name || (packed.mode === "world" ? "Live 3D World" : "Live App"),
                state: "warm",
                estTokens: stAfterA.estContextTokens,
                measuredTokens: stAfterA.lastMeasuredPromptTokens || stAfterA.estContextTokens,
                cachePct: stAfterA.lastCachePct,
                elapsedMs: Date.now() - tA,
              });
              emit({ type: "status", status: stAfterA });
            }

            await cacheFabric.primeAll(
              ac.signal,
              (evt) => {
                emit(evt);
                if (evt.state === "warm" || evt.state === "error") {
                  emit({ type: "status", status: session.getStatus() });
                }
              },
              forceRewarm
            );

            // Final interleaved Brain A freshness guard after long multi-bank staircase
            const stEnd = session.getStatus();
            const brainAEndIdleMs = stEnd.lastCacheTouchAt ? Date.now() - stEnd.lastCacheTouchAt : 0;
            if (!ac.signal.aborted && stEnd.primed && brainAEndIdleMs >= 220_000) {
              await session.keepWarmPing(ac.signal).catch(() => {});
            }

            emit({ type: "done", status: session.getStatus() });
          } catch (err) {
            if (!ac.signal.aborted) {
              emit({ type: "error", message: err instanceof Error ? err.message : String(err) });
            }
          } finally {
            res.end();
          }
          return;
        }
        if ((pathname === "/api/tornus/specialist/prime" || pathname === "/api/tornus/fabric/prime") && req.method === "POST") {
          if (!cacheFabric || !cacheFabric.hasBanks()) {
            sendJson(res, 404, { error: "No SPxF prefix banks attached. Configure spxf.banks in tornus.json or pass --specialist <label=path>." });
            return;
          }
          try {
            const banks = await cacheFabric.primeAll();
            sendJson(res, 200, { specialist: banks[0] ?? null, banks, status: session.getStatus() });
          } catch (err) {
            sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if ((pathname === "/api/tornus/specialist/consult" || pathname === "/api/tornus/fabric/consult") && req.method === "POST") {
          if (!cacheFabric || !cacheFabric.hasBanks()) {
            sendJson(res, 404, { error: "No SPxF prefix banks attached. Configure spxf.banks in tornus.json or pass --specialist <label=path>." });
            return;
          }
          try {
            const body = await readJsonBody(req);
            const resConsult = await cacheFabric.consult(
              String(body?.question ?? ""),
              typeof body?.bankId === "string" && body.bankId ? body.bankId : undefined
            );
            sendJson(res, 200, { ...resConsult, status: session.getStatus() });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // Warm Turn-1 prefix in SubQ Savant KV cache
        if (pathname === "/api/tornus/prime" && req.method === "POST") {
          const emit = beginSse(res);
          const ac = new AbortController();
          res.on("close", () => {
            if (!res.writableEnded) ac.abort();
          });
          try {
            const body = await readJsonBody(req);
            const status = await session.prime((evt) => emit(evt), ac.signal, Boolean(body?.force));
            emit({ type: "done", record: null, status });
          } catch (err) {
            console.error("[Tornus prime error]", err instanceof Error ? err.message : String(err));
            if (!ac.signal.aborted) {
              emit({ type: "error", message: err instanceof Error ? err.message : String(err) });
            }
          } finally {
            res.end();
          }
          return;
        }

        // Preview Auto-Spec stages for interactive review/editing before running Brain A
        if (pathname === "/api/tornus/plan" && req.method === "POST") {
          const ac = new AbortController();
          res.on("close", () => {
            if (!res.writableEnded) ac.abort();
          });
          try {
            const body = await readJsonBody(req);
            const plan = await session.planStages(String(body.instruction ?? ""), ac.signal, body.liveState);
            sendJson(res, 200, { plan, status: session.getStatus() });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // Rebased Companion Fork — codebase-grounded Co-Creation dialogue + live Asset Bridge search (never pollutes Execution Tail!)
        if (pathname === "/api/tornus/discuss" && req.method === "GET") {
          sendJson(res, 200, { state: session.getCoCreationState(), status: session.getStatus() });
          return;
        }
        if (pathname === "/api/tornus/discuss" && req.method === "POST") {
          const ac = new AbortController();
          res.on("close", () => {
            if (!res.writableEnded) ac.abort();
          });
          try {
            const body = await readJsonBody(req);
            const out = await session.discuss(
              String(body.message ?? ""),
              body.liveState && typeof body.liveState === "object" ? body.liveState : undefined,
              ac.signal
            );
            sendJson(res, 200, out);
          } catch (err) {
            console.error("[Tornus discuss error]", err instanceof Error ? err.message : String(err));
            sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname === "/api/tornus/discuss/clear" && req.method === "POST") {
          sendJson(res, 200, { state: session.clearCoCreation(), status: session.getStatus() });
          return;
        }

        // Engine-Agnostic Closed-Loop Look-Dev API (renderProbe + Vision Critic + Keep-Best Checkpoint Rollback)
        if (pathname === "/api/tornus/lookdev/status" && req.method === "GET") {
          sendJson(res, 200, {
            running: Boolean(activeLookDev?.running),
            visionCritic: visionCritic.getStatus(),
            capabilities: appCapabilities,
            defaults: packed.manifest?.lookdev ?? {},
            lastReport: lastLookDevReport,
          });
          return;
        }
        if (pathname === "/api/tornus/lookdev/cancel" && req.method === "POST") {
          const hadActive = Boolean(activeLookDev?.running);
          if (activeLookDev?.running) {
            activeLookDev.abortController.abort();
          }
          sendJson(res, 200, { cancelled: hadActive });
          return;
        }
        if (pathname === "/api/tornus/lookdev/probe-reply" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const probeId = String(body?.probeId ?? "").trim();
            const pending = pendingProbeReplies.get(probeId);
            if (!pending) {
              sendJson(res, 404, { error: "Unknown or expired render probe request ID." });
              return;
            }
            pendingProbeReplies.delete(probeId);
            const rawRes = body?.result && typeof body.result === "object" ? body.result : {};
            pending.resolve({
              ok: rawRes.ok !== false,
              mode:
                rawRes.mode === "pathtrace" || rawRes.mode === "turntable" ? rawRes.mode : "viewport",
              imageBase64: typeof rawRes.imageBase64 === "string" ? rawRes.imageBase64 : undefined,
              rgbaBase64: typeof rawRes.rgbaBase64 === "string" ? rawRes.rgbaBase64 : undefined,
              mimeType: rawRes.mimeType === "image/jpeg" ? "image/jpeg" : "image/png",
              width: typeof rawRes.width === "number" ? rawRes.width : undefined,
              height: typeof rawRes.height === "number" ? rawRes.height : undefined,
              renderMs: typeof rawRes.renderMs === "number" ? rawRes.renderMs : 0,
              referenceImageBase64:
                typeof rawRes.referenceImageBase64 === "string" ? rawRes.referenceImageBase64 : undefined,
              referenceRgbaBase64:
                typeof rawRes.referenceRgbaBase64 === "string" ? rawRes.referenceRgbaBase64 : undefined,
              referenceSamples:
                typeof rawRes.referenceSamples === "number" ? rawRes.referenceSamples : undefined,
              referenceRenderMs:
                typeof rawRes.referenceRenderMs === "number" ? rawRes.referenceRenderMs : undefined,
              pixelStats:
                rawRes.pixelStats && typeof rawRes.pixelStats === "object" ? rawRes.pixelStats : undefined,
              liveState:
                rawRes.liveState && typeof rawRes.liveState === "object" ? rawRes.liveState : null,
              metadata:
                rawRes.metadata && typeof rawRes.metadata === "object" ? rawRes.metadata : undefined,
              error: typeof rawRes.error === "string" ? rawRes.error : undefined,
            });
            sendJson(res, 200, { ok: true, probeId });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname === "/api/tornus/lookdev/run" && req.method === "POST") {
          const emit = beginSse(res);
          if (activeLookDev?.running || activeMutation?.running) {
            emit({
              type: "lookdev_error",
              message: "Another live mutation or Look-Dev run is already in flight.",
            });
            res.end();
            return;
          }
          const body = await readJsonBody(req);
          const ac = new AbortController();
          const stream: ActiveLookDevStream = {
            abortController: ac,
            running: true,
            emit,
          };
          activeLookDev = stream;
          res.on("close", () => {
            if (!res.writableEnded) ac.abort();
          });
          try {
            const manifestLd = packed.manifest?.lookdev;
            const report = await lookDevRunner.run(
              {
                goal: typeof body?.goal === "string" ? body.goal : undefined,
                maxPasses:
                  typeof body?.maxPasses === "number" ? body.maxPasses : manifestLd?.maxPasses ?? 3,
                targetScore:
                  typeof body?.targetScore === "number"
                    ? body.targetScore
                    : manifestLd?.targetScore ?? 88,
                mode:
                  body?.mode === "pathtrace" || body?.mode === "turntable" || body?.mode === "viewport"
                    ? body.mode
                    : undefined,
                includeReference:
                  typeof body?.includeReference === "boolean"
                    ? body.includeReference
                    : Boolean(manifestLd?.usePathTraceOracle),
                referenceSamples:
                  typeof body?.referenceSamples === "number"
                    ? body.referenceSamples
                    : manifestLd?.referenceSamples ?? 32,
                targetModule:
                  typeof body?.targetModule === "string" && body.targetModule.trim()
                    ? body.targetModule.trim()
                    : undefined,
                camera:
                  body?.camera && Array.isArray(body.camera.position) && Array.isArray(body.camera.lookAt)
                    ? body.camera
                    : undefined,
                maxUsd: typeof body?.maxUsd === "number" ? body.maxUsd : manifestLd?.maxUsd ?? 0.5,
                dryRun: Boolean(body?.dryRun),
              },
              (evt) => emit(evt),
              ac.signal
            );
            lastLookDevReport = report;
          } catch (err) {
            if (!ac.signal.aborted) {
              emit({
                type: "lookdev_error",
                message: err instanceof Error ? err.message : String(err),
              });
            }
          } finally {
            stream.running = false;
            if (activeLookDev === stream) activeLookDev = null;
            for (const [pid, pending] of Array.from(pendingProbeReplies.entries())) {
              clearTimeout(pending.timer);
              pendingProbeReplies.delete(pid);
              pending.resolve({ ok: false, mode: "viewport", renderMs: 0, error: "Look-Dev stream ended." });
            }
            if (!res.writableEnded) res.end();
          }
          return;
        }
        if (
          (pathname.startsWith("/api/tornus/lookdev/artifacts/") ||
            rawUrl.startsWith("/api/tornus/lookdev/artifacts/")) &&
          (req.method === "GET" || req.method === "HEAD")
        ) {
          const isTraversal = /(?:^|\/)(?:\.\.|%2e%2e)(?:\/|$)/i.test(rawUrl);
          if (isTraversal) {
            sendJson(res, 400, { error: "Path traversal rejected by Look-Dev artifact server." });
            return;
          }
          const rest = pathname.slice("/api/tornus/lookdev/artifacts/".length);
          const parts = rest.split("/").filter(Boolean).map((p) => {
            try {
              return decodeURIComponent(p);
            } catch {
              return "";
            }
          });
          if (parts.length !== 2 || !safeSegment(parts[0]) || !safeSegment(parts[1])) {
            sendJson(res, 400, { error: "Invalid Look-Dev artifact path." });
            return;
          }
          const fullPath = path.resolve(lookDevArtifactsRoot, parts[0], parts[1]);
          const resolvedRoot = path.resolve(lookDevArtifactsRoot);
          if (!fullPath.startsWith(resolvedRoot + path.sep) || !fs.existsSync(fullPath)) {
            sendJson(res, 404, { error: "Look-Dev artifact not found." });
            return;
          }
          const lower = parts[1].toLowerCase();
          const ctype = lower.endsWith(".png")
            ? "image/png"
            : lower.endsWith(".jpg") || lower.endsWith(".jpeg")
              ? "image/jpeg"
              : lower.endsWith(".json")
                ? "application/json; charset=utf-8"
                : "application/octet-stream";
          const st = fs.statSync(fullPath);
          res.statusCode = 200;
          res.setHeader("Content-Type", ctype);
          res.setHeader("Content-Length", String(st.size));
          res.setHeader("Cache-Control", "no-store");
          if (req.method === "HEAD") {
            res.end();
            return;
          }
          fs.createReadStream(fullPath).pipe(res);
          return;
        }

        // Stream live voice/text mutation over frozen Turn-1 + Append-Only Delta Tape
        if (pathname === "/api/tornus/mutate" && req.method === "POST") {
          const emit = beginSse(res);
          if (activeMutation?.running) {
            emit({ type: "error", message: "Another live mutation is already in flight." });
            res.end();
            return;
          }
          const body = await readJsonBody(req);
          const stream: ActiveMutationStream = {
            abortController: new AbortController(),
            running: true,
            replayEvents: [],
            latestPhaseEvent: null,
            listeners: new Set(),
          };
          activeMutation = stream;
          const listener = {
            emit,
            close: () => {
              if (!res.writableEnded) res.end();
            },
          };
          stream.listeners.add(listener);
          // Detach listener on browser disconnect/reload WITHOUT aborting in-flight multi-stage builds!
          // Explicit user cancellation goes through POST /api/tornus/cancel.
          res.on("close", () => {
            stream.listeners.delete(listener);
          });

          const runPromise = (async () => {
            try {
              await session.mutate(
                String(body.instruction ?? ""),
                body.liveState,
                (evt) => broadcastMutationEvent(stream, evt),
                stream.abortController.signal,
                {
                  isAutoHeal: Boolean(body.isAutoHeal),
                  approvedPlan:
                    body.approvedPlan && Array.isArray(body.approvedPlan.stages)
                      ? body.approvedPlan
                      : null,
                }
              );
            } catch (err) {
              console.error("[Tornus mutate error]", err instanceof Error ? err.message : String(err));
              if (!stream.abortController.signal.aborted) {
                broadcastMutationEvent(stream, {
                  type: "error",
                  message: err instanceof Error ? err.message : String(err),
                });
              }
            } finally {
              stream.running = false;
              for (const l of Array.from(stream.listeners)) {
                try {
                  l.close();
                } catch {
                  // ignore
                }
              }
              stream.listeners.clear();
              if (activeMutation === stream) {
                activeMutation = null;
              }
            }
          })();

          // Keep this HTTP request open until either the run finishes or this browser tab reloads/closes
          await new Promise<void>((resolve) => {
            res.on("close", resolve);
            res.on("finish", resolve);
            void runPromise.finally(resolve);
          });
          return;
        }

        // Multi-tab / local-LAN synchronized room state (`scope.useSharedState`: SSE stream + commutative `add` / `set` ops)
        if (pathname === "/api/tornus/room/events" && req.method === "GET") {
          const room = (parsedUrl.searchParams.get("room") ?? "main").trim() || "main";
          const clientId = (parsedUrl.searchParams.get("clientId") ?? "").trim();
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "Access-Control-Allow-Origin": "*",
          });
          const initialSnap = sharedRooms.getSnapshot(room, clientId || undefined);
          res.write(`event: snapshot\ndata: ${JSON.stringify(initialSnap)}\n\n`);

          const unsubscribe = sharedRooms.subscribe(room, clientId, (op, peerCount) => {
            try {
              res.write(`event: op\ndata: ${JSON.stringify({ op, peerCount })}\n\n`);
            } catch {
              // Ignore closed socket
            }
          });
          const keepAlive = setInterval(() => {
            try {
              sharedRooms.touchClient(room, clientId);
              res.write(": keepalive\n\n");
            } catch {
              // Ignore
            }
          }, 18_000);
          keepAlive.unref?.();

          await new Promise<void>((resolve) => {
            const done = () => {
              clearInterval(keepAlive);
              unsubscribe();
              resolve();
            };
            req.on("close", done);
            res.on("close", done);
            res.on("finish", done);
          });
          return;
        }

        if (pathname === "/api/tornus/room/op" && req.method === "POST") {
          try {
            const body = (await readJsonBody(req)) as Partial<SharedRoomOperation>;
            const room = String(body?.room ?? "main").trim() || "main";
            const stateKey = String(body?.stateKey ?? "").trim();
            const field = String(body?.field ?? "").trim();
            const opId = String(body?.opId ?? `${Date.now()}_${Math.random()}`);
            if (!stateKey || !field) {
              sendJson(res, 400, { error: "Shared room op requires non-empty `stateKey` and `field`." });
              return;
            }
            const out = sharedRooms.applyOperation({
              opId,
              room,
              stateKey,
              kind: body?.kind === "add" ? "add" : "set",
              field,
              value: body?.value,
              delta: typeof body?.delta === "number" ? body.delta : 0,
              clientId: String(body?.clientId ?? ""),
              timestamp: typeof body?.timestamp === "number" ? body.timestamp : Date.now(),
            });
            sendJson(res, 200, { ok: true, ...out });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // Instant Undo (reverts files & pops tail turn, preserving Turn-1..N-1 cache)
        if (pathname === "/api/tornus/undo" && req.method === "POST") {
          try {
            const out = session.undo();
            sendJson(res, 200, out);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // 1-click Save Checkpoint (commits accepted live mutations to local git history)
        if (pathname === "/api/tornus/checkpoint" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const out = session.checkpoint(
              typeof body?.message === "string" ? body.message : undefined
            );
            sendJson(res, 200, out);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // Live Knowledge Pipeline (hydrates real historical/subject facts on demand for spoken NPCs)
        if (pathname === "/api/knowledge/fetch" && req.method === "GET") {
          try {
            const topic = parsedUrl.searchParams.get("topic") ?? "";
            const digest = await knowledge.fetchTopic(topic);
            sendJson(res, 200, digest);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // Live OpenStreetMap & Global DEM Geo Pipeline (real building footprints, roads, landmarks & AWS Terrarium Float32 elevation grids)
        if ((pathname === "/api/geo/place" || pathname === "/api/tornus/geo/place") && req.method === "GET") {
          try {
            const q = parsedUrl.searchParams.get("q") ?? "";
            const radius = Number(parsedUrl.searchParams.get("radius") ?? 180) || 180;
            const snapshot = await geo.fetchPlace(q, radius);
            sendJson(res, 200, snapshot);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname === "/api/tornus/geo/terrain" && req.method === "GET") {
          try {
            const lat = Number(parsedUrl.searchParams.get("lat"));
            const lon = Number(parsedUrl.searchParams.get("lon"));
            const sizeM = Number(parsedUrl.searchParams.get("sizeM") ?? 2000) || 2000;
            const gridSize = Number(parsedUrl.searchParams.get("gridSize") ?? 128) || 128;
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
              sendJson(res, 400, { error: "Provide numeric query parameters 'lat' and 'lon'." });
              return;
            }
            const snapshot = await geo.fetchTerrainElevation({ lat, lon, sizeMeters: sizeM, gridSize });
            sendJson(res, 200, snapshot);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname === "/api/tornus/geo/imagery" && req.method === "GET") {
          try {
            const lat = Number(parsedUrl.searchParams.get("lat"));
            const lon = Number(parsedUrl.searchParams.get("lon"));
            const sizeM = Number(parsedUrl.searchParams.get("sizeM") ?? 2048) || 2048;
            const zoomParam = parsedUrl.searchParams.get("zoom");
            const zoom = zoomParam ? Number(zoomParam) : undefined;
            const providerParam = (parsedUrl.searchParams.get("provider") ?? "sentinel2").toLowerCase() as GeoImageryProvider;
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
              sendJson(res, 400, { error: "Provide numeric query parameters 'lat' and 'lon'." });
              return;
            }
            const manifest = geo.buildImageryManifest({ lat, lon, sizeMeters: sizeM, zoom, provider: providerParam });
            sendJson(res, 200, manifest);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname === "/api/tornus/geo/tile" && req.method === "GET") {
          try {
            const provider = (parsedUrl.searchParams.get("provider") ?? "sentinel2").toLowerCase() as GeoImageryProvider;
            const z = Number(parsedUrl.searchParams.get("z"));
            const x = Number(parsedUrl.searchParams.get("x"));
            const y = Number(parsedUrl.searchParams.get("y"));
            const tile = await geo.fetchImageryTile(provider, z, x, y);
            res.statusCode = 200;
            res.setHeader("Content-Type", tile.contentType);
            res.setHeader("Cache-Control", "public, max-age=86400");
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.end(tile.buffer);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname === "/api/tornus/geo/vectors" && req.method === "GET") {
          try {
            const lat = Number(parsedUrl.searchParams.get("lat"));
            const lon = Number(parsedUrl.searchParams.get("lon"));
            const radiusM = Number(parsedUrl.searchParams.get("radiusM") ?? 650) || 650;
            const maxBuildings = Number(parsedUrl.searchParams.get("maxBuildings") ?? 1800) || 1800;
            const maxRoads = Number(parsedUrl.searchParams.get("maxRoads") ?? 400) || 400;
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
              sendJson(res, 400, { error: "Provide numeric query parameters 'lat' and 'lon'." });
              return;
            }
            const snapshot = await geo.fetchVectors({ lat, lon, radiusMeters: radiusM, maxBuildings, maxRoads });
            sendJson(res, 200, snapshot);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname === "/api/tornus/geo/earth" && req.method === "GET") {
          const zoom = Number(parsedUrl.searchParams.get("zoom") ?? 3) || 3;
          sendJson(res, 200, geo.buildEarthGlobalManifest(zoom));
          return;
        }

        // Generalizable Layer-1 Asset Bridge (CC0 PBR textures from Poly Haven + AmbientCG, HDRIs, GLTF models, & open Wikimedia images; cached locally, zero CORS)
        if (pathname === "/api/tornus/assets/providers" && req.method === "GET") {
          sendJson(res, 200, {
            providers: assets.getProviders(),
            cache: assets.getCacheStats(),
            capabilities: appCapabilities,
          });
          return;
        }
        if (pathname === "/api/tornus/assets/search" && req.method === "GET") {
          try {
            const q = parsedUrl.searchParams.get("q") ?? "";
            const rawKind = (parsedUrl.searchParams.get("kind") ?? "texture").toLowerCase();
            const kind: AssetKind =
              rawKind === "hdri" || rawKind === "model" || rawKind === "image" || rawKind === "motion"
                ? rawKind
                : "texture";
            const limit = Number(parsedUrl.searchParams.get("limit") ?? 6) || 6;
            const maxPoly = Number(parsedUrl.searchParams.get("maxPolycount") ?? 0) || undefined;
            const rawProv = (parsedUrl.searchParams.get("provider") ?? "auto").toLowerCase();
            const provider: AssetProviderId | "auto" =
              rawProv === "polyhaven" ||
              rawProv === "ambientcg" ||
              rawProv === "paintedworlds" ||
              rawProv === "wikimedia" ||
              rawProv === "smithsonian" ||
              rawProv === "objaverse" ||
              rawProv === "cmu-mocap" ||
              rawProv === "makehuman"
                ? rawProv
                : "auto";
            const hits = await assets.search(q, kind, limit, { maxPolycount: maxPoly, provider });
            sendJson(res, 200, { query: q, kind, hits });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname === "/api/tornus/assets/resolve" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const rawKind = String(body?.kind ?? "texture").toLowerCase();
            const kind: AssetKind =
              rawKind === "hdri" || rawKind === "model" || rawKind === "image" || rawKind === "motion"
                ? rawKind
                : "texture";
            const resolution: AssetResolution = body?.resolution === "2k" ? "2k" : "1k";
            const rawProv = String(body?.provider ?? "auto").toLowerCase();
            const provider: AssetProviderId | "auto" =
              rawProv === "polyhaven" ||
              rawProv === "ambientcg" ||
              rawProv === "paintedworlds" ||
              rawProv === "wikimedia" ||
              rawProv === "smithsonian" ||
              rawProv === "objaverse" ||
              rawProv === "cmu-mocap" ||
              rawProv === "makehuman"
                ? rawProv
                : "auto";
            const maxPolycount = typeof body?.maxPolycount === "number" && body.maxPolycount > 0 ? body.maxPolycount : undefined;
            const bundle = await assets.resolve({
              query: typeof body?.query === "string" ? body.query : undefined,
              id: typeof body?.id === "string" ? body.id : undefined,
              kind,
              resolution,
              provider,
              maxPolycount,
            });
            sendJson(res, 200, bundle);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname === "/api/tornus/assets/generate-3d/status" && req.method === "GET") {
          sendJson(res, 200, mesh3d.getStatus());
          return;
        }
        if (pathname === "/api/tornus/assets/generate-3d" && req.method === "POST") {
          try {
            const body = (await readJsonBody(req)) as Mesh3dGenerateRequest;
            if (!String(body?.prompt ?? "").trim()) {
              sendJson(res, 400, { error: "Missing non-empty prompt for 3D mesh generation." });
              return;
            }
            const out = await mesh3d.generate(body);
            sendJson(res, out.ok ? 200 : out.configured ? 502 : 503, out);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname.startsWith("/api/tornus/assets/generated-3d/") && (req.method === "GET" || req.method === "HEAD")) {
          try {
            const fileName = pathname.slice("/api/tornus/assets/generated-3d/".length);
            const file = mesh3d.resolveCachedGlb(fileName);
            if (!file) {
              sendJson(res, 404, { error: "Generated 3D GLB not found." });
              return;
            }
            res.statusCode = 200;
            res.setHeader("Content-Type", "model/gltf-binary");
            res.setHeader("Content-Length", String(file.size));
            res.setHeader("Cache-Control", "public, max-age=86400");
            res.setHeader("Access-Control-Allow-Origin", "*");
            if (req.method === "HEAD") {
              res.end();
              return;
            }
            fs.createReadStream(file.fullPath).pipe(res);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname === "/api/tornus/character/community/search" && req.method === "GET") {
          try {
            const q = parsedUrl.searchParams.get("q") ?? "";
            const rawType = (parsedUrl.searchParams.get("type") ?? "any").toLowerCase();
            const type =
              rawType === "clothes" || rawType === "skin" || rawType === "hair" || rawType === "shoes"
                ? rawType
                : "any";
            const limit = Number(parsedUrl.searchParams.get("limit") ?? 8) || 8;
            const hits = await assets.searchMakeHumanCommunityAssets(q, { type, limit });
            sendJson(res, 200, { query: q, type, hits });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname === "/api/tornus/character/community/resolve" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const resolved = await assets.resolveMakeHumanCommunityAsset(String(body?.id ?? ""));
            sendJson(res, 200, resolved);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname === "/api/tornus/character/bundle" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const targets = Array.isArray(body?.targets) ? body.targets.map(String) : [];
            const bundle = await assets.resolveMakeHumanBundle(targets);
            sendJson(res, 200, bundle);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        // Host-agnostic binary glTF 2.0 (.glb) rigged character compiler (works across Three.js, WebGPU, Blender, Unreal, Godot)
        if (pathname === "/api/tornus/character/compile" && req.method === "POST") {
          try {
            const body = (await readJsonBody(req)) as CharacterCompileRequest;
            const compiled = await characterCompiler.compile(body ?? {});
            sendJson(res, 200, compiled);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname.startsWith("/api/tornus/character/glb/") && (req.method === "GET" || req.method === "HEAD")) {
          try {
            const fileName = pathname.slice("/api/tornus/character/glb/".length);
            const file = characterCompiler.resolveCachedGlb(fileName);
            if (!file) {
              sendJson(res, 404, { error: "Compiled character GLB not found." });
              return;
            }
            res.statusCode = 200;
            res.setHeader("Content-Type", "model/gltf-binary");
            res.setHeader("Content-Length", String(file.size));
            res.setHeader("Cache-Control", "public, max-age=86400");
            res.setHeader("Access-Control-Allow-Origin", "*");
            if (req.method === "HEAD") {
              res.end();
              return;
            }
            fs.createReadStream(file.fullPath).pipe(res);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname.startsWith("/api/tornus/character/maquette/") && (req.method === "GET" || req.method === "HEAD")) {
          try {
            const fileName = pathname.slice("/api/tornus/character/maquette/".length);
            const file = characterCompiler.resolveCachedMaquette(fileName);
            if (!file) {
              sendJson(res, 404, { error: "Compiled character maquette turnaround not found." });
              return;
            }
            res.statusCode = 200;
            res.setHeader("Content-Type", "image/png");
            res.setHeader("Content-Length", String(file.size));
            res.setHeader("Cache-Control", "public, max-age=86400");
            res.setHeader("Access-Control-Allow-Origin", "*");
            if (req.method === "HEAD") {
              res.end();
              return;
            }
            fs.createReadStream(file.fullPath).pipe(res);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        // Host-agnostic Early 3-View CPU Maquette Spot-Check Gate (`Front | Side-3/4 | Rear-3/4`, ~10 ms pure Node, zero Chrome/GPU):
        // Lets any session or wrapped host sanity-check coarse blockout parts (layer bleed, disconnected attachments,
        // silhouette kinks, enclosed skin leaks, plus optional low-res Flash VLM vs. reference photo) BEFORE heavy builds!
        if (pathname === "/api/tornus/maquette/check" && req.method === "POST") {
          try {
            const body = (await readJsonBody(req)) as {
              parts?: MaquettePartInput[];
              rules?: MaquetteAuditRules;
              renderOptions?: MaquetteRenderOptions;
              referencePhotoPaths?: string[];
              offlineOnly?: boolean;
              includePngBase64?: boolean;
            };
            const parts = Array.isArray(body?.parts) ? body.parts : [];
            if (parts.length === 0) {
              sendJson(res, 400, { error: "Provide a non-empty `parts` array of MaquettePartInput items." });
              return;
            }
            const report = await runEarlyMaquetteGate({
              parts,
              rules: body?.rules,
              renderOptions: body?.renderOptions,
              vlmConfig: cfg.visionCritic,
              referencePhotoPaths: body?.referencePhotoPaths,
              offlineOnly: body?.offlineOnly,
            });
            const { png, ...rest } = report;
            sendJson(res, 200, {
              ...rest,
              pngByteLength: png.byteLength,
              ...(body?.includePngBase64 !== false ? { pngBase64: png.toString("base64") } : {}),
            });
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname.startsWith("/api/tornus/character/")) {
          const isTraversal = /(?:^|\/)(?:\.\.|%2e%2e)(?:\/|$)/i.test(rawUrl);
          sendJson(res, isTraversal ? 400 : 404, {
            error: isTraversal ? "Path traversal rejected by Character Compiler." : "Unknown character compiler route.",
          });
          return;
        }
        if (pathname === "/api/tornus/assets/pack" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const rawItems = Array.isArray(body?.items) ? (body.items as AssetPackRequestItem[]) : [];
            if (rawItems.length === 0) {
              sendJson(res, 400, { error: "Provide a non-empty `items` array of `{ key, kind, id|query, resolution? }`." });
              return;
            }
            const pack = await assets.resolvePack(rawItems);
            sendJson(res, 200, pack);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname.startsWith("/api/tornus/assets/files/") && (req.method === "GET" || req.method === "HEAD")) {
          try {
            const rel = pathname.slice("/api/tornus/assets/files/".length);
            const file = assets.resolveCachedFile(rel);
            if (!file) {
              sendJson(res, 404, { error: "Cached asset file not found." });
              return;
            }
            res.statusCode = 200;
            res.setHeader("Content-Type", file.contentType);
            res.setHeader("Content-Length", String(file.size));
            res.setHeader("Cache-Control", "public, max-age=86400");
            res.setHeader("Access-Control-Allow-Origin", "*");
            if (req.method === "HEAD") {
              res.end();
              return;
            }
            fs.createReadStream(file.fullPath).pipe(res);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname.startsWith("/api/tornus/assets/")) {
          const isTraversal = /(?:^|\/)(?:\.\.|%2e%2e)(?:\/|$)/i.test(rawUrl);
          sendJson(res, isTraversal ? 400 : 404, {
            error: isTraversal ? "Path traversal rejected by Layer-1 Asset Bridge." : "Unknown asset bridge route.",
          });
          return;
        }

        // SubQ Snap (/v1/systemone) real-time calibrated NPC decision cortex (single agent)
        if (pathname === "/api/npc/decide" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const result = await snapClient.decide({
              npcId: String(body.npcId ?? "npc"),
              persona: String(body.persona ?? ""),
              situation: String(body.situation ?? ""),
              choices: Array.isArray(body.choices) ? body.choices.map(String) : ["idle"],
            });
            sendJson(res, 200, result);
          } catch (err) {
            sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // Host-agnostic Batched SubQ Snap Crowd Decision & Social Coordination Cortex (up to 64 agents per call)
        if (pathname === "/api/npc/decide-batch" && req.method === "POST") {
          try {
            const body = (await readJsonBody(req)) as CrowdDecideBatchRequest;
            if (!Array.isArray(body?.agents)) {
              sendJson(res, 400, { error: "Provide an `agents` array for /api/npc/decide-batch." });
              return;
            }
            const result = await crowdEngine.decideBatch(body);
            sendJson(res, 200, result);
          } catch (err) {
            sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        // Short in-character NPC dialogue endpoint (stateless small prompt so it stays fast; supports multilingual/Latin!)
        if (pathname === "/api/npc/speak" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const name = String(body.name ?? "Character");
            const persona = String(body.persona ?? "");
            const language = typeof body.language === "string" ? body.language.trim() : "";
            const knowledgeText = String(body.knowledge ?? "").slice(0, 24_000);
            const situation = String(body.situation ?? "");
            const recent = Array.isArray(body.recentDialogue)
              ? body.recentDialogue.slice(-6).map(String).join("\n")
              : "";
            const langInstruction =
              language && !/^en(-us|-gb)?$/i.test(language)
                ? ` Speak strictly in ${language === "la" ? "Classical Latin" : language === "la-eccl" ? "Ecclesiastical Latin" : language === "cy" ? "Welsh" : language} with no English translation or parentheses.`
                : "";

            const t0 = performance.now();
            const reply = await dialogueClient.chatStream(
              [
                {
                  role: "system",
                  content: `You are roleplaying ${name} inside a live interactive world. Stay strictly in character, grounded in the provided historical/biographical context. Respond with 1–2 punchy, memorable spoken sentences (under 32 words total).${langInstruction} Output ONLY the spoken line with no quotes or stage directions.`,
                },
                {
                  role: "user",
                  content: [
                    `PERSONA: ${persona}`,
                    knowledgeText ? `REAL REFERENCE CONTEXT:\n${knowledgeText}` : "",
                    recent ? `RECENT CONVERSATION:\n${recent}` : "",
                    `CURRENT SITUATION: ${situation}`,
                  ]
                    .filter(Boolean)
                    .join("\n\n"),
                },
              ],
              {
                maxTokens: 1024,
                reasoningEffort: "low",
                runName: `tornus_npc_speak_${name.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
                timeoutMs: 30_000,
                maxRetries: 2,
              }
            );
            sendJson(res, 200, {
              text: reply.content.trim().replace(/^["']|["']$/g, "") || "...",
              language: language || "en-us",
              latencyMs: Math.round(performance.now() - t0),
              model: reply.model,
            });
          } catch (err) {
            sendJson(res, 200, {
              text: "...",
              latencyMs: 0,
              model: "fallback",
              error: err instanceof Error ? err.message : String(err),
            });
          }
          return;
        }

        // Local-first multilingual neural TTS (/api/npc/tts -> WAV audio + engine-neutral viseme timeline JSON)
        if (pathname === "/api/npc/voices" && req.method === "GET") {
          sendJson(res, 200, {
            provider: "kokoro",
            voices: ttsEngine.listVoices(),
            languages: ttsEngine.listLanguages(),
          });
          return;
        }

        if (pathname.startsWith("/api/npc/tts/cache/") && (req.method === "GET" || req.method === "HEAD")) {
          try {
            const fileName = pathname.slice("/api/npc/tts/cache/".length);
            const file = ttsEngine.resolveCachedFile(fileName);
            if (!file) {
              sendJson(res, 404, { error: "Cached TTS artifact not found." });
              return;
            }
            res.statusCode = 200;
            res.setHeader("Content-Type", file.contentType);
            res.setHeader("Content-Length", String(file.size));
            res.setHeader("Cache-Control", "public, max-age=86400");
            res.setHeader("Access-Control-Allow-Origin", "*");
            if (req.method === "HEAD") {
              res.end();
              return;
            }
            fs.createReadStream(file.fullPath).pipe(res);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        if (pathname.startsWith("/api/npc/tts/")) {
          const isTraversal = /(?:^|\/)(?:\.\.|%2e%2e)(?:\/|$)/i.test(rawUrl);
          sendJson(res, isTraversal ? 400 : 404, {
            error: isTraversal ? "Path traversal rejected by TTS Engine." : "Unknown TTS route.",
          });
          return;
        }

        if (pathname === "/api/npc/tts" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const text = String(body.text ?? "").trim();
            const phonemes = typeof body.phonemes === "string" ? body.phonemes.trim() : undefined;
            if (!text && !phonemes) {
              sendJson(res, 400, { error: "Provide non-empty `text` or `phonemes` for neural TTS synthesis." });
              return;
            }
            const synth = await ttsEngine.synthesize({
              text,
              phonemes,
              language: typeof body.language === "string" ? body.language : undefined,
              voice: typeof body.voice === "string" ? body.voice : undefined,
              voiceBlend: Array.isArray(body.voiceBlend) ? body.voiceBlend : undefined,
              voiceStyle: typeof body.voiceStyle === "string" ? body.voiceStyle : undefined,
              character: typeof body.character === "string" ? body.character : undefined,
              rate: typeof body.rate === "number" ? body.rate : undefined,
              visemeFps: typeof body.visemeFps === "number" ? body.visemeFps : undefined,
            });
            const wantsJson =
              String(body.format ?? "").toLowerCase() === "json" ||
              String(req.headers.accept ?? "").toLowerCase().includes("application/json");
            if (wantsJson) {
              sendJson(res, 200, {
                ok: true,
                hash: synth.hash,
                audioUrl: synth.audioUrl,
                diskPath: synth.diskPath,
                visemesUrl: synth.visemesUrl,
                provider: synth.provider,
                voiceLabel: synth.voiceLabel,
                language: synth.language,
                ...(synth.phonemes ? { phonemes: synth.phonemes } : {}),
                sampleRate: synth.sampleRate,
                durationSec: synth.durationSec,
                cached: synth.cached,
                latencyMs: synth.latencyMs,
                visemes: synth.visemes,
              });
              return;
            }
            res.statusCode = 200;
            res.setHeader("Content-Type", "audio/wav");
            res.setHeader("Content-Length", String(synth.wavBuffer.length));
            res.setHeader("Cache-Control", "public, max-age=86400");
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.setHeader("X-Tornus-Tts-Provider", synth.provider);
            res.setHeader("X-Tornus-Tts-Voice", synth.voiceLabel);
            res.setHeader("X-Tornus-Tts-Language", synth.language);
            res.setHeader("X-Tornus-Tts-Duration-Sec", String(synth.durationSec));
            res.setHeader("X-Tornus-Audio-Url", synth.audioUrl);
            res.setHeader("X-Tornus-Visemes-Url", synth.visemesUrl);
            res.setHeader("X-Tornus-Tts-Cached", synth.cached ? "1" : "0");
            res.setHeader("X-Tornus-Tts-Latency-Ms", String(synth.latencyMs));
            res.end(synth.wavBuffer);
          } catch (err) {
            sendJson(res, 503, { error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        next();
    })();
    return handled;
  };

  return {
    packed,
    session,
    injectHudHtml,
    handleHttpRequest,
    attachViteServer: (server: ViteDevServer) => {
      if (adapter instanceof ViteBrowserAdapter) {
        adapter.attachViteServer(server, packed.rootDir);
      }
    },
  };
}

export function tornusVitePlugin(options: TornusPluginOptions): Plugin {
  const runtime = createTornusHttpRuntime(options);

  return {
    name: "tornus-live-engine",

    transformIndexHtml(html) {
      return runtime.injectHudHtml(html);
    },

    configureServer(server: ViteDevServer) {
      runtime.attachViteServer?.(server);
      server.middlewares.use(async (req, res, next) => {
        const handled = await runtime.handleHttpRequest(req, res);
        if (!handled) next();
      });
    },
  };
}
