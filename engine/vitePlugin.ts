import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, ViteDevServer } from "vite";
import { createHostAdapter } from "./adapter";
import { AssetBridge, type AssetKind, type AssetResolution } from "./assetBridge";
import { KvCacheFabric, type FabricBankSpec } from "./cacheFabric";
import { loadTornusConfig } from "./config";
import { GeoPipeline } from "./geoPipeline";
import { buildHudScript } from "./hudInject";
import { DEFAULT_HUD_THEME, HudThemeStore } from "./hudTheme";
import { IntentClarifier } from "./intentClarifier";
import { KnowledgePipeline } from "./knowledgePipeline";
import type { MalleabilityTier } from "./manifest";
import { packWorldContext, packWrappedAppContext, type PackedContext } from "./packer";
import { SavantClient } from "./savantClient";
import { TornusSession, type GuardrailsMode } from "./session";
import { SnapClient } from "./snapClient";
import { SnapRouter } from "./snapRouter";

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
}

export function createTornusHttpRuntime(options: TornusPluginOptions): TornusHttpRuntime {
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
  const bankSpecs: FabricBankSpec[] =
    options.specialistBanks && options.specialistBanks.length > 0
      ? options.specialistBanks
      : options.specialistPaths && options.specialistPaths.length > 0
        ? [{ id: "bank_1", label: "Specialist Corpus", paths: options.specialistPaths }]
        : [];
  const cacheFabric = bankSpecs.length > 0 ? new KvCacheFabric(cfg, bankSpecs) : null;
  const assets = new AssetBridge(packed.rootDir);
  const session = new TornusSession(cfg, packed, { adapter, snapRouter, cacheFabric, hudTheme, assetBridge: assets });
  if (options.initialTier) {
    session.setTier(options.initialTier);
  }
  const dialogueClient = new SavantClient(cfg);
  const knowledge = new KnowledgePipeline(options.repoRoot);
  const geo = new GeoPipeline(options.repoRoot);

  const fabricSt = cacheFabric ? cacheFabric.getStatus(packed.estTokens) : null;
  const specTag = fabricSt
    ? ` | KV Cache Fabric=${fabricSt.totalBrains} brains (~${(fabricSt.combinedContextPoolTokens / 1_000_000).toFixed(2)}M Context Pool)`
    : "";
  console.log(
    `\n[Tornus] Mode=${packed.mode.toUpperCase()} | Manifest=${packed.manifest?.name ?? "auto"} | Tier=${session.getTier()} | Adapter=${adapter.kind} | Packed ${packed.totalFiles} files (${(
      packed.totalBytes /
      1024 /
      1024
    ).toFixed(2)} MB, ~${(packed.estTokens / 1_000_000).toFixed(2)}M tokens)${specTag} | Prefix=${packed.prefixHash}\n`
  );

  const hudSource = buildHudScript(options.mode);
  const injectHudHtml = (html: string): string => {
    const scriptTag = `<script type="module" src="/@tornus/hud.js"></script>`;
    return html.includes("</body>")
      ? html.replace("</body>", `${scriptTag}\n</body>`)
      : `${html}\n${scriptTag}`;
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
          sendJson(res, 200, session.getStatus());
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
            const fabricBanks = cacheFabric?.getBankDescriptors().map((b) => ({ id: b.id, label: b.label }));
            const snapRoute = await snapRouter.route({
              instruction,
              mode: packed.mode,
              activeTier: session.getTier(),
              hasSpecialist: Boolean(cacheFabric?.hasBanks()),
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

        // KV Cache Fabric / Multi-Brain Context Pool endpoints (backward-compatible with /api/tornus/specialist/*)
        if (pathname === "/api/tornus/fabric/status" && req.method === "GET") {
          const st = session.getStatus();
          sendJson(res, 200, { fabric: st.fabric, combinedContextTokens: st.combinedContextTokens });
          return;
        }
        if ((pathname === "/api/tornus/specialist/prime" || pathname === "/api/tornus/fabric/prime") && req.method === "POST") {
          if (!cacheFabric || !cacheFabric.hasBanks()) {
            sendJson(res, 404, { error: "No KV Cache Fabric Specialist banks attached. Launch with --specialist <label=path>." });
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
            sendJson(res, 404, { error: "No KV Cache Fabric Specialist banks attached. Launch with --specialist <label=path>." });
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
            const plan = await session.planStages(String(body.instruction ?? ""), ac.signal);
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

        // Stream live voice/text mutation over frozen Turn-1 + Append-Only Delta Tape
        if (pathname === "/api/tornus/mutate" && req.method === "POST") {
          const emit = beginSse(res);
          const ac = new AbortController();
          res.on("close", () => {
            if (!res.writableEnded) ac.abort();
          });
          try {
            const body = await readJsonBody(req);
            await session.mutate(
              String(body.instruction ?? ""),
              body.liveState,
              (evt) => emit(evt),
              ac.signal,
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
            if (!ac.signal.aborted) {
              emit({ type: "error", message: err instanceof Error ? err.message : String(err) });
            }
          } finally {
            res.end();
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

        // Live OpenStreetMap Geo Pipeline (real building footprints, heights, roads, and landmarks in meters)
        if (pathname === "/api/geo/place" && req.method === "GET") {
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

        // Generalizable Layer-1 Asset Bridge (CC0 PBR textures, HDRIs, GLTF models, & open Wikimedia images; cached locally, zero CORS)
        if (pathname === "/api/tornus/assets/providers" && req.method === "GET") {
          sendJson(res, 200, {
            providers: assets.getProviders(),
            cache: assets.getCacheStats(),
          });
          return;
        }
        if (pathname === "/api/tornus/assets/search" && req.method === "GET") {
          try {
            const q = parsedUrl.searchParams.get("q") ?? "";
            const rawKind = (parsedUrl.searchParams.get("kind") ?? "texture").toLowerCase();
            const kind: AssetKind =
              rawKind === "hdri" || rawKind === "model" || rawKind === "image" ? rawKind : "texture";
            const limit = Number(parsedUrl.searchParams.get("limit") ?? 6) || 6;
            const hits = await assets.search(q, kind, limit);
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
              rawKind === "hdri" || rawKind === "model" || rawKind === "image" ? rawKind : "texture";
            const resolution: AssetResolution = body?.resolution === "2k" ? "2k" : "1k";
            const bundle = await assets.resolve({
              query: typeof body?.query === "string" ? body.query : undefined,
              id: typeof body?.id === "string" ? body.id : undefined,
              kind,
              resolution,
            });
            sendJson(res, 200, bundle);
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

        // SubQ Snap (/v1/systemone) real-time calibrated NPC decision cortex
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

        // Short in-character NPC dialogue endpoint (stateless small prompt so it stays fast!)
        if (pathname === "/api/npc/speak" && req.method === "POST") {
          try {
            const body = await readJsonBody(req);
            const name = String(body.name ?? "Character");
            const persona = String(body.persona ?? "");
            const knowledgeText = String(body.knowledge ?? "").slice(0, 1800);
            const situation = String(body.situation ?? "");
            const recent = Array.isArray(body.recentDialogue)
              ? body.recentDialogue.slice(-6).map(String).join("\n")
              : "";

            const t0 = performance.now();
            const reply = await dialogueClient.chatStream(
              [
                {
                  role: "system",
                  content: `You are roleplaying ${name} inside a live 3D courtyard. Stay strictly in character, grounded in the provided historical/biographical context. Respond with 1–2 punchy, memorable spoken sentences (under 32 words total). Output ONLY the spoken line with no quotes or stage directions.`,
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

        next();
    })();
    return handled;
  };

  return {
    packed,
    session,
    injectHudHtml,
    handleHttpRequest,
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
      server.middlewares.use(async (req, res, next) => {
        const handled = await runtime.handleHttpRequest(req, res);
        if (!handled) next();
      });
    },
  };
}
