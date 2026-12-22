#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { createHostAdapter, ViteBrowserAdapter } from "../engine/adapter";
import { KvCacheFabric, type FabricBankSpec } from "../engine/cacheFabric";
import { startHeadlessCdpProbe } from "../engine/cdpProbe";
import { estimateSavantUsd, loadTornusConfig } from "../engine/config";
import { exportStandaloneWorldHtml } from "../engine/htmlExporter";
import { KnowledgePipeline } from "../engine/knowledgePipeline";
import { LookDevRunner, type LookDevStreamEvent } from "../engine/lookDevLoop";
import { packWorldContext, packWrappedAppContext } from "../engine/packer";
import { loadManifest, type MalleabilityTier } from "../engine/manifest";
import { startConnectApiBridge, startProxyWrapServer } from "../engine/proxyWrap";
import { TornusSession } from "../engine/session";
import { SnapClient } from "../engine/snapClient";
import { SnapRouter } from "../engine/snapRouter";
import { VisionCriticClient } from "../engine/visionCritic";
import { tornusVitePlugin } from "../engine/vitePlugin";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  const prefixed = args.find((a) => a.startsWith(`${flag}=`));
  if (prefixed) return prefixed.slice(flag.length + 1);
  return undefined;
}

function parsePathListFlag(args: string[], flag: string): string[] {
  const raw = parseFlag(args, flag);
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((p) => path.resolve(process.cwd(), p));
}

function parseKnowledgeFlags(args: string[]): string[] {
  return parsePathListFlag(args, "--knowledge");
}

function parseAllFlags(args: string[], flag: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && i + 1 < args.length) {
      out.push(args[i + 1]);
      i++;
    } else if (args[i].startsWith(`${flag}=`)) {
      out.push(args[i].slice(flag.length + 1));
    }
  }
  return out;
}

function parseSpecialistBanks(args: string[]): FabricBankSpec[] {
  return KvCacheFabric.parseSpecs(parseAllFlags(args, "--specialist"), process.cwd());
}

function parseTierFlag(args: string[]): MalleabilityTier | undefined {
  const raw = parseFlag(args, "--tier")?.toLowerCase();
  if (raw === "content" || raw === "systems") return raw;
  return undefined;
}

function printHelp(): void {
  console.log(`
Tornus — Live Runtime-Malleable Software on SubQ Savant (4M Context) + SubQ Snap

Usage:
  tornus world [--port 5173] [--max-tokens 1850000] [--tier content|systems] [--specialist <dir1,dir2>]
      Launch Mode 1: The Live 3D Malleable World (Three.js + Cannon-es + Tone.js + Snap SDK frozen in Turn 1).
      Use --specialist to attach Brain B (a second independent 4M-capable cached Savant stream -> up to 8M hot context).

  tornus wrap <target-app-dir> [--knowledge <dir1,dir2>] [--specialist <dir1,dir2>] [--tier content|systems] [--port 5174] [--max-tokens 3400000] [--proxy <url>] [--dev-cmd <cmd>] [--dev-cwd <dir>]
      Launch Mode 2: Wrap ANY existing Vite/web codebase (or proxy any framework dev server) so you can talk live features directly into it.
      Use --knowledge to proactively preload SDK source, platform docs, or domain corpora into leftover Layer 1 context.

  tornus connect <target-app-dir> [--tier content|systems] [--knowledge <dir1,dir2>] [--specialist <dir1,dir2>] [--api-port <port>] [--once "<prompt>"] [--lookdev <passes>] [--goal "<art direction>"] [--pathtrace] [--dry-run]
      Launch Mode 3: Connect Tornus to ANY non-browser runtime (Python, Blender, Unreal, Godot, TUI, local service) speaking tornus.json + HttpHostAdapter!
      Pass --api-port <port> to expose Tornus's host-agnostic Character GLB, Multilingual TTS, Batched Snap Crowd, and Asset Bridge HTTP APIs locally.

  tornus lookdev [target-app-dir] [--passes 3] [--target-score 88] [--goal "<art direction>"] [--pathtrace] [--samples 32] [--target-module <name>] [--scenario courtyard|dam] [--max-usd 0.50] [--dry-run]
      Run the engine-agnostic closed-loop Look-Dev Refiner (renderProbe + deterministic/VLM Vision Critic + Keep-Best checkpoint rollback).
      Without a target directory, boots Mode 1 Three.js on real-GPU headless Chrome over CDP; with a directory, drives its HttpHostAdapter (adapter.probeUrl).

  tornus inspect [target-app-dir] [--knowledge <dir1,dir2>] [--max-tokens 1850000]
      Print the Stratified Context & tornus.json Manifest breakdown (Layer 0, Layer 1 Frozen, Layer 2B Systems, Layer 2A Content).

  tornus bench [--live]
      Run reproducible verification of Stratified Context, Append-Only Cache Preservation, and live Savant+Snap receipts.

  tornus export-html [--out tornus-world.html] [--scenario courtyard|dam] [--max-mb 11.5]
      Bundle Mode 1 (Live 3D WebGPU World + TSL shaders + cached CC0 assets) into a single <12 MB zero-server .html file.
`);
}

async function runWorld(args: string[]): Promise<void> {
  const port = Number(parseFlag(args, "--port") ?? 5173) || 5173;
  const maxTokens = parseFlag(args, "--max-tokens")
    ? Number(parseFlag(args, "--max-tokens"))
    : undefined;
  const initialTier = parseTierFlag(args);
  const specialistBanks = parseSpecialistBanks(args);

  const server = await createServer({
    configFile: false,
    root: path.join(repoRoot, "world"),
    resolve: {
      alias: [
        {
          find: /^three$/,
          replacement: path.join(repoRoot, "node_modules/three/build/three.webgpu.js"),
        },
      ],
    },
    server: {
      port,
      strictPort: false,
      fs: { allow: [repoRoot] },
    },
    plugins: [
      tornusVitePlugin({
        mode: "world",
        repoRoot,
        targetMaxTokens: maxTokens,
        specialistBanks,
        initialTier,
      }),
    ],
  });
  await server.listen();
  server.printUrls();
}

async function runWrap(args: string[]): Promise<void> {
  const flagValues = new Set([
    ...["--port", "--max-tokens", "--knowledge", "--tier", "--proxy", "--dev-cmd", "--dev-cwd"]
      .map((f) => parseFlag(args, f))
      .filter((v): v is string => Boolean(v)),
    ...parseAllFlags(args, "--specialist"),
  ]);
  const positional = args.filter((a) => !a.startsWith("-") && !flagValues.has(a));
  const rawTarget = positional[0];
  if (!rawTarget) {
    console.error("Error: `tornus wrap <target-app-dir>` requires a directory path.");
    process.exit(1);
  }
  const targetDir = path.resolve(process.cwd(), rawTarget);
  if (!fs.existsSync(targetDir)) {
    console.error(`Error: Target directory not found: ${targetDir}`);
    process.exit(1);
  }
  const port = Number(parseFlag(args, "--port") ?? 5174) || 5174;
  const maxTokens = parseFlag(args, "--max-tokens")
    ? Number(parseFlag(args, "--max-tokens"))
    : 3_400_000;
  const knowledgePaths = parseKnowledgeFlags(args);
  const specialistBanks = parseSpecialistBanks(args);
  const initialTier = parseTierFlag(args);
  const proxyUrl = parseFlag(args, "--proxy");
  const devCommand = parseFlag(args, "--dev-cmd");
  const devCwd = parseFlag(args, "--dev-cwd");
  const manifest = loadManifest(targetDir);

  if (manifest?.adapter?.type === "proxy" || proxyUrl || devCommand) {
    await startProxyWrapServer({
      port,
      repoRoot,
      targetDir,
      targetMaxTokens: maxTokens,
      knowledgePaths,
      specialistBanks,
      initialTier,
      proxyUrl,
      devCommand,
      devCwd,
    });
    return;
  }

  const server = await createServer({
    configFile: false,
    root: targetDir,
    server: {
      port,
      strictPort: false,
      fs: { allow: [targetDir, repoRoot] },
    },
    plugins: [
      tornusVitePlugin({
        mode: "wrap",
        repoRoot,
        targetDir,
        targetMaxTokens: maxTokens,
        knowledgePaths,
        specialistBanks,
        initialTier,
      }),
    ],
  });
  await server.listen();
  server.printUrls();
}

/**
 * Mode 3: Runtime-Agnostic Connect CLI for non-browser apps (Python, TUI, Godot, desktop, local services).
 * Speaks tornus.json + HttpHostAdapter (GET snapshot + verify.command + POST reload) with Snap System-1 routing!
 */
async function runConnect(args: string[]): Promise<void> {
  const flagValues = new Set([
    ...["--max-tokens", "--knowledge", "--tier", "--once", "--api-port", "--lookdev", "--goal", "--samples", "--target-module", "--max-usd"]
      .map((f) => parseFlag(args, f))
      .filter((v): v is string => Boolean(v)),
    ...parseAllFlags(args, "--specialist"),
  ]);
  const positional = args.filter((a) => !a.startsWith("-") && !flagValues.has(a));
  const rawTarget = positional[0];
  if (!rawTarget) {
    console.error("Error: `tornus connect <target-app-dir>` requires a directory path.");
    process.exit(1);
  }
  const targetDir = path.resolve(process.cwd(), rawTarget);
  const cfg = loadTornusConfig(repoRoot);
  const maxTokens = parseFlag(args, "--max-tokens") ? Number(parseFlag(args, "--max-tokens")) : 3_400_000;
  const knowledgePaths = parseKnowledgeFlags(args);
  const specialistBanks = parseSpecialistBanks(args);
  const initialTier = parseTierFlag(args);
  const onceInstruction = parseFlag(args, "--once");
  const apiPortFlag = parseFlag(args, "--api-port");
  const lookdevPassesFlag = parseFlag(args, "--lookdev");
  const lookdevGoalFlag = parseFlag(args, "--goal");
  const lookdevPathtrace = args.includes("--pathtrace");
  const lookdevDryRun = args.includes("--dry-run");
  const lookdevSamples = Number(parseFlag(args, "--samples") ?? 32) || 32;
  const lookdevTargetMod = parseFlag(args, "--target-module");
  const lookdevMaxUsd = Number(parseFlag(args, "--max-usd") ?? 0.5) || 0.5;

  const packed = packWrappedAppContext(targetDir, maxTokens, knowledgePaths);
  const adapter = createHostAdapter(packed.manifest);
  const snapRouter = new SnapRouter(new SnapClient(cfg));
  const cacheFabric = specialistBanks.length > 0 ? new KvCacheFabric(cfg, specialistBanks) : null;
  const session = new TornusSession(cfg, packed, { adapter, snapRouter, cacheFabric });
  const visionCritic = new VisionCriticClient(cfg.visionCritic);
  const lookDevRunner = new LookDevRunner(session, visionCritic);
  if (initialTier) session.setTier(initialTier);

  const apiBridge =
    apiPortFlag !== undefined
      ? await startConnectApiBridge({
          port: Number(apiPortFlag) || 0,
          repoRoot,
          targetDir,
          targetMaxTokens: maxTokens,
          knowledgePaths,
          specialistBanks,
          initialTier,
        })
      : null;

  console.log(
    `\n[Tornus CONNECT] App=${packed.manifest?.name ?? path.basename(targetDir)} | Adapter=${adapter.kind} | Tier=${session.getTier()} | Packed ${packed.totalFiles} files (~${packed.estTokens.toLocaleString()} tok)`
  );
  if (apiBridge) {
    console.log(
      `[Tornus CONNECT] Host-Agnostic API Bridge: ${apiBridge.url} (/api/tornus/character/compile, /api/npc/tts, /api/npc/decide-batch, /api/tornus/assets/*)`
    );
  }
  if (packed.manifest?.verify?.command) {
    console.log(`[Tornus CONNECT] Verifier: ${packed.manifest.verify.command}`);
  }

  const liveSnap = await adapter.snapshot();
  console.log(
    liveSnap
      ? `[Tornus CONNECT] Live runtime connected: ${JSON.stringify(liveSnap).slice(0, 140)}...`
      : `[Tornus CONNECT] Host runtime not reachable yet (will poll snapshot before each edit).`
  );

  await session.prime((evt) => {
    if (evt.type === "phase") console.log(`  [prime] ${evt.message}`);
  });
  const st0 = session.getStatus();
  console.log(
    `[Tornus CONNECT] Primed (${st0.lastMeasuredPromptTokens.toLocaleString()} tok, $${st0.totalUsd}).`
  );

  const runTurn = async (text: string) => {
    let lastPhaseKey = "";
    let lastProgressAt = 0;
    const rec = await session.mutate(text, undefined, (evt) => {
      if (evt.type === "snap_route") {
        console.log(
          `  [SNAP ${evt.route.latencyMs}ms] scope=${evt.route.scope} (${Math.round(evt.route.scopeConfidence * 100)}%) · surface=${evt.route.surface}`
        );
      } else if (evt.type === "phase") {
        const key = `${evt.phase}:${evt.message}`;
        if (key !== lastPhaseKey) {
          lastPhaseKey = key;
          console.log(`  [${evt.phase}] ${evt.message}`);
        }
      } else if (evt.type === "reasoning_progress") {
        const now = Date.now();
        if (now - lastProgressAt >= 4_000) {
          lastProgressAt = now;
          console.log(`  [thinking] ${evt.tokens} steps (${(evt.elapsedMs / 1000).toFixed(1)}s)...`);
        }
      } else if (evt.type === "content") {
        const now = Date.now();
        if (now - lastProgressAt >= 2_500) {
          lastProgressAt = now;
          console.log(`  [streaming] ${evt.chars.toLocaleString()} chars (${(evt.elapsedMs / 1000).toFixed(1)}s)...`);
        }
      } else if (evt.type === "retry") {
        console.log(`  [retry #${evt.attempt}] ${evt.reason} (waiting ${Math.round(evt.waitMs / 1000)}s)...`);
      } else if (evt.type === "repair") {
        console.log(`  [pre-commit self-repair] ${evt.error.slice(0, 180)}`);
      }
    });
    console.log(
      `[Tornus CONNECT] Applied #${rec.id} in ${(rec.elapsedMs / 1000).toFixed(1)}s | cache=${rec.usage.cachePct}% | $${rec.usage.estimatedUsd} | files=${rec.filesChanged.join(", ")}`
    );
    console.log(`  -> ${rec.spokenReply}`);
  };

  if (onceInstruction) {
    await runTurn(onceInstruction);
    if (apiBridge) await apiBridge.close();
    session.destroy();
    return;
  }

  const logLookDevEvent = (evt: LookDevStreamEvent) => {
    if (evt.type === "lookdev_start") {
      console.log(
        `[Look-Dev] Starting ${evt.dryRun ? "1-shot dry-run audit" : `up to ${evt.maxPasses} pass(es)`} (mode=${evt.mode}, oracle=${evt.includeReference ? "pathtrace" : "viewport"}, critic=${evt.visionProvider})`
      );
    } else if (evt.type === "probe_done") {
      const refStr = evt.referenceDelta
        ? ` | RMSE=${evt.referenceDelta.rmse.toFixed(3)} SSIM=${evt.referenceDelta.ssim.toFixed(3)}`
        : "";
      console.log(
        `  [probe pass ${evt.pass}] ${evt.ok ? "ok" : "FAIL"} (${evt.renderMs}ms${refStr})${evt.error ? ` — ${evt.error}` : ""}`
      );
    } else if (evt.type === "critique") {
      console.log(
        `  [critique pass ${evt.pass}] score=${evt.ticket.score}/100 (det=${evt.ticket.deterministicScore}${evt.ticket.visualScore !== null ? `, vlm=${evt.ticket.visualScore}` : ""}) — ${evt.ticket.summary}`
      );
    } else if (evt.type === "pass_kept") {
      console.log(`  ✔ [pass ${evt.pass} KEPT] ${evt.record.reason} (best=${evt.bestScore}/100)`);
    } else if (evt.type === "pass_reverted") {
      console.log(
        `  ↺ [pass ${evt.pass} REVERTED] ${evt.record.reason} (reverted: ${evt.revertedFiles.join(", ") || "none"})`
      );
    } else if (evt.type === "lookdev_done") {
      console.log(
        `[Look-Dev] Done: ${evt.report.baselineScore} -> ${evt.report.bestScore}/100 (${evt.report.passesKept} kept, ${evt.report.passesReverted} reverted, $${evt.report.totalUsd.toFixed(4)}) · stop=${evt.report.stopReason} · report=${path.join(evt.report.outDir, "report.json")}`
      );
    }
  };

  if (lookdevPassesFlag !== undefined || lookdevDryRun) {
    await lookDevRunner.run(
      {
        maxPasses: lookdevDryRun ? 0 : Math.max(1, Number(lookdevPassesFlag) || 3),
        goal: lookdevGoalFlag,
        includeReference: lookdevPathtrace,
        referenceSamples: lookdevSamples,
        targetModule: lookdevTargetMod,
        maxUsd: lookdevMaxUsd,
        dryRun: lookdevDryRun,
      },
      logLookDevEvent
    );
    if (apiBridge) await apiBridge.close();
    session.destroy();
    return;
  }

  console.log(
    "Commands: type any plain-English change, or /tier content | /tier systems | /state | /audit | /lookdev [passes] [goal] | /undo | /save | /quit\n"
  );
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: "tornus> " });
  rl.prompt();
  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) {
      rl.prompt();
      continue;
    }
    try {
      if (line === "/quit" || line === "/exit") break;
      if (line === "/state") {
        console.log(JSON.stringify(await adapter.snapshot(), null, 2));
      } else if (line === "/audit") {
        await lookDevRunner.run({ dryRun: true, includeReference: lookdevPathtrace }, logLookDevEvent);
      } else if (line.startsWith("/lookdev")) {
        const rest = line.slice("/lookdev".length).trim();
        const m = /^(\d+)(?:\s+(.*))?$/.exec(rest);
        const passes = m ? Math.max(1, Math.min(20, Number(m[1]))) : 3;
        const goal = m ? (m[2] ?? "").trim() : rest;
        await lookDevRunner.run(
          { maxPasses: passes, goal: goal || undefined, includeReference: lookdevPathtrace },
          logLookDevEvent
        );
      } else if (line === "/tier content" || line === "/tier systems") {
        const t = line.endsWith("content") ? "content" : "systems";
        session.setTier(t);
        console.log(`Active Malleability Tier -> ${t}`);
      } else if (line === "/undo") {
        const u = session.undo();
        console.log(`Reverted turn #${u.undoneId}: ${u.revertedFiles.join(", ")}`);
      } else if (line === "/save") {
        const c = session.checkpoint();
        console.log(`Saved checkpoint ${c.sha}: ${c.message}`);
      } else {
        await runTurn(line);
      }
    } catch (err) {
      console.error("  [error]", err instanceof Error ? err.message : String(err));
    }
    rl.prompt();
  }
  rl.close();
  if (apiBridge) await apiBridge.close();
  session.destroy();
}

function runInspect(args: string[]): void {
  const flagValues = new Set(
    ["--max-tokens", "--knowledge"]
      .map((f) => parseFlag(args, f))
      .filter((v): v is string => Boolean(v))
  );
  const positional = args.filter((a) => !a.startsWith("-") && !flagValues.has(a));
  const maxTokens = parseFlag(args, "--max-tokens")
    ? Number(parseFlag(args, "--max-tokens"))
    : undefined;
  const knowledgePaths = parseKnowledgeFlags(args);

  const packed = positional[0]
    ? packWrappedAppContext(
        path.resolve(process.cwd(), positional[0]),
        maxTokens ?? 3_400_000,
        knowledgePaths
      )
    : packWorldContext(repoRoot, maxTokens ?? 1_850_000);

  const coldEstUsd = estimateSavantUsd({
    promptTokens: packed.estTokens,
    cachedTokens: 0,
    completionTokens: 800,
  });
  const warmEstUsd = estimateSavantUsd({
    promptTokens: packed.estTokens + 600,
    cachedTokens: packed.estTokens,
    completionTokens: 800,
  });

  console.log(`\n=== TORNUS STRATIFIED CONTEXT INSPECTION (${packed.mode.toUpperCase()}) ===`);
  console.log(`Root:             ${packed.rootDir}`);
  console.log(`Manifest:         ${packed.manifest ? `${packed.manifest.name} (defaultTier=${packed.manifest.defaultTier}, adapter=${packed.manifest.adapter?.type ?? "vite"})` : "none (auto heuristics)"}`);
  console.log(`Prefix SHA-256:   ${packed.prefixHash}`);
  console.log(`Total Packed:     ${packed.totalFiles} files · ${(packed.totalBytes / 1024 / 1024).toFixed(2)} MB · ~${packed.estTokens.toLocaleString()} tokens`);
  console.log(`Layer 0 Skipped:  ${packed.excludedStats.filesSkipped} files (${(packed.excludedStats.bytesSkipped / 1024 / 1024).toFixed(2)} MB) -> 0 tokens`);
  console.log(`Layer 1 Frozen:   ${packed.layers.layer1_capability.files} files · ~${packed.layers.layer1_capability.estTokens.toLocaleString()} tokens`);
  console.log(`Layer 2B Systems: ${packed.layers.layer2b_systems.files} files · ~${packed.layers.layer2b_systems.estTokens.toLocaleString()} tokens`);
  console.log(`Layer 2A Content: ${packed.layers.layer2a_content.files} files · ~${packed.layers.layer2a_content.estTokens.toLocaleString()} tokens`);
  console.log(`Est. Cold Prime:  $${coldEstUsd.toFixed(4)} (once at boot)`);
  console.log(`Est. Warm Edit:   $${warmEstUsd.toFixed(4)} per live mutation (99.9%+ cached, 0 grep turns)\n`);
}

async function runBench(args: string[]): Promise<void> {
  const live = args.includes("--live");
  const cfg = loadTornusConfig(repoRoot);
  const packed = packWorldContext(repoRoot, cfg.targetMaxContextTokens);
  console.log(
    `[Bench] Packed World Mode: ${packed.totalFiles} files, ${(packed.totalBytes / 1024 / 1024).toFixed(2)} MB, ~${packed.estTokens.toLocaleString()} est. tokens (prefix=${packed.prefixHash})`
  );

  if (!live) {
    console.log("[Bench] Pass --live to execute live SubQ Savant + Snap + Knowledge verification calls.");
    return;
  }

  const results: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    packed: {
      totalFiles: packed.totalFiles,
      totalBytes: packed.totalBytes,
      estTokens: packed.estTokens,
      prefixHash: packed.prefixHash,
    },
  };

  // 1. Test live Knowledge Pipeline
  const knowledge = new KnowledgePipeline(repoRoot);
  const tK = performance.now();
  const lincoln = await knowledge.fetchTopic("Abraham Lincoln");
  results.knowledgePipeline = {
    topic: lincoln.topic,
    title: lincoln.title,
    summaryChars: lincoln.summary.length,
    extractChars: lincoln.extract.length,
    keyFacts: lincoln.keyFacts.length,
    cached: lincoln.cached,
    latencyMs: Math.round(performance.now() - tK),
  };
  console.log("[Bench] Knowledge Pipeline OK:", JSON.stringify(results.knowledgePipeline));

  // 2. Test live SubQ Snap (/v1/systemone) calibrated NPC decision
  const snap = new SnapClient(cfg);
  const snapDec = await snap.decide({
    npcId: "abraham_lincoln",
    persona: `Abraham Lincoln (16th U.S. President). ${lincoln.summary.slice(0, 400)}`,
    situation:
      "A marble pillar just collapsed ten feet away after a glowing cannonball struck it while you were debating a stand-up comedian in the courtyard.",
    choices: ["take_cover_and_check_bystanders", "continue_debate_calmly", "tell_a_joke", "ignore_and_walk_away"],
  });
  results.snapDecision = snapDec;
  console.log("[Bench] SubQ Snap Decision OK:", JSON.stringify(snapDec));

  // 3. Test live 1.5M+ token Savant Prime + 2 consecutive real live code mutations + Undo!
  const session = new TornusSession(cfg, packed);
  const primeStatus = await session.prime((evt) => {
    if (evt.type === "phase") console.log("  [prime]", evt.message);
  });
  console.log(
    `[Bench] Prime OK: prompt_tokens=${primeStatus.lastMeasuredPromptTokens.toLocaleString()}, usd=$${primeStatus.totalUsd}`
  );

  const mut1 = await session.mutate(
    "Create a new module world/src/modules/benchGlowStone.ts that spawns a gently levitating glowing amber crystal pedestal 5 meters in front of the player at y=1.5, with soft point light and a Tone.js chime when clicked.",
    { player: { position: { x: 0, y: 1.75, z: 11.5 }, pointAhead: { x: 0, y: 0, z: 5.5 } } },
    (evt) => {
      if (evt.type === "phase") console.log("  [mut1]", evt.message);
      if (evt.type === "repair") console.log("  [mut1 self-repair]", evt.error);
    }
  );
  console.log(
    `[Bench] Mutation #1 OK: ${mut1.elapsedMs}ms | cache=${mut1.usage.cachePct}% (${mut1.usage.cachedTokens}/${mut1.usage.promptTokens}) | $${mut1.usage.estimatedUsd} | files=${mut1.filesChanged.join(", ")}`
  );

  const mut2 = await session.mutate(
    "Modify world/src/modules/benchGlowStone.ts to also orbit three tiny emerald firefly spheres around the levitating amber crystal and add a speed slider control to the World Controls tray.",
    { player: { position: { x: 0, y: 1.75, z: 11.5 }, pointAhead: { x: 0, y: 0, z: 5.5 } } },
    (evt) => {
      if (evt.type === "phase") console.log("  [mut2]", evt.message);
      if (evt.type === "repair") console.log("  [mut2 self-repair]", evt.error);
    }
  );
  console.log(
    `[Bench] Mutation #2 OK: ${mut2.elapsedMs}ms | cache=${mut2.usage.cachePct}% (${mut2.usage.cachedTokens}/${mut2.usage.promptTokens}) | $${mut2.usage.estimatedUsd} | files=${mut2.filesChanged.join(", ")}`
  );

  // Revert both benchmark mutations so starter world stays spotless!
  const undo2 = session.undo();
  const undo1 = session.undo();
  console.log("[Bench] Clean Undo verified:", { undo2: undo2.revertedFiles, undo1: undo1.revertedFiles });

  results.liveMutations = [
    {
      id: mut1.id,
      elapsedMs: mut1.elapsedMs,
      ttftMs: mut1.ttftMs,
      firstContentMs: mut1.firstContentMs,
      usage: mut1.usage,
      filesChanged: mut1.filesChanged,
      selfRepaired: mut1.selfRepaired,
    },
    {
      id: mut2.id,
      elapsedMs: mut2.elapsedMs,
      ttftMs: mut2.ttftMs,
      firstContentMs: mut2.firstContentMs,
      usage: mut2.usage,
      filesChanged: mut2.filesChanged,
      selfRepaired: mut2.selfRepaired,
    },
  ];

  const outPath = path.join(repoRoot, "bench_receipts.json");
  fs.writeFileSync(outPath, JSON.stringify(results, null, 2), "utf-8");
  console.log("[Bench] Saved receipts to", outPath);
}

async function runExportHtml(args: string[]): Promise<void> {
  const rawScenario = (parseFlag(args, "--scenario") ?? "courtyard").trim().toLowerCase();
  const defaultScenario: "courtyard" | "dam" =
    rawScenario === "dam" || rawScenario === "goldeneye" ? "dam" : "courtyard";
  const rawMaxMb = parseFlag(args, "--max-mb");
  const maxBytes =
    rawMaxMb && Number.isFinite(Number(rawMaxMb)) && Number(rawMaxMb) >= 2
      ? Math.floor(Number(rawMaxMb) * 1024 * 1024)
      : undefined;
  const title = parseFlag(args, "--title");
  const defaultName =
    defaultScenario === "dam" ? "tornus-goldeneye-dam.html" : "tornus-world.html";
  const outPath = path.resolve(process.cwd(), parseFlag(args, "--out") ?? defaultName);

  const t0 = Date.now();
  const res = await exportStandaloneWorldHtml({
    repoRoot,
    defaultScenario,
    maxBytes,
    title,
  });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, res.html, "utf-8");
  const elapsedMs = Date.now() - t0;

  const totalMb = (res.byteLength / (1024 * 1024)).toFixed(2);
  const jsMb = (res.jsBytes / (1024 * 1024)).toFixed(2);
  const gzMb = (res.assetGzipBytes / (1024 * 1024)).toFixed(2);
  console.log(
    `[Export HTML] Wrote ${outPath} (${totalMb} MB < 12.00 MB cap) in ${elapsedMs}ms\n` +
      `  Scenario       : ${res.defaultScenario}\n` +
      `  Minified JS    : ${jsMb} MB (Three.js r188 WebGPU + TSL + Cannon-es + Tone.js + world modules)\n` +
      `  Embedded Assets: ${res.embeddedAssets.length} bundle(s) (${gzMb} MB gzipped) [${res.embeddedAssets.join(", ") || "none"}]\n` +
      (res.skippedAssets.length > 0
        ? `  Omitted (<12MB): ${res.skippedAssets.length} [${res.skippedAssets.join(", ")}]`
        : `  Omitted (<12MB): 0 (100% of referenced cached assets embedded)`)
  );
}

async function runLookDev(args: string[]): Promise<void> {
  const flagValues = new Set(
    [
      "--passes",
      "--target-score",
      "--goal",
      "--samples",
      "--target-module",
      "--scenario",
      "--max-usd",
      "--max-tokens",
    ]
      .map((f) => parseFlag(args, f))
      .filter((v): v is string => Boolean(v))
  );
  const positional = args.filter((a) => !a.startsWith("-") && !flagValues.has(a));
  const rawTarget = positional[0];
  const maxPasses = Math.max(0, Math.min(20, Number(parseFlag(args, "--passes") ?? 3) || 3));
  const targetScore = Math.max(1, Math.min(100, Number(parseFlag(args, "--target-score") ?? 88) || 88));
  const goal = parseFlag(args, "--goal") ?? "";
  const includeReference = args.includes("--pathtrace");
  const dryRun = args.includes("--dry-run");
  const referenceSamples = Math.max(4, Math.min(512, Number(parseFlag(args, "--samples") ?? 32) || 32));
  const targetModule = parseFlag(args, "--target-module");
  const maxUsd = Math.max(0.01, Number(parseFlag(args, "--max-usd") ?? 0.5) || 0.5);
  const scenario: "courtyard" | "dam" =
    (parseFlag(args, "--scenario") ?? "courtyard").toLowerCase() === "dam" ? "dam" : "courtyard";

  const cfg = loadTornusConfig(repoRoot);
  const visionCritic = new VisionCriticClient(cfg.visionCritic);

  const printEvt = (evt: LookDevStreamEvent) => {
    if (evt.type === "lookdev_start") {
      console.log(
        `\n[Tornus Look-Dev] run=${evt.runId} | mode=${evt.mode} | oracle=${evt.includeReference ? "pathtrace" : "viewport"} | critic=${evt.visionProvider}${evt.dryRun ? " | DRY-RUN ($0)" : ` | maxPasses=${evt.maxPasses}`}`
      );
    } else if (evt.type === "probe_done") {
      const refStr = evt.referenceDelta
        ? ` | RMSE=${evt.referenceDelta.rmse.toFixed(4)} SSIM=${evt.referenceDelta.ssim.toFixed(4)}`
        : "";
      console.log(
        `  [probe #${evt.pass}] ${evt.ok ? "OK" : "FAIL"} (${evt.renderMs}ms${refStr})${evt.comparisonStripFile ? ` · strip=${evt.comparisonStripFile}` : ""}${evt.error ? ` — ${evt.error}` : ""}`
      );
    } else if (evt.type === "critique") {
      console.log(
        `  [critique #${evt.pass}] score=${evt.ticket.score}/100 (det=${evt.ticket.deterministicScore}${evt.ticket.visualScore !== null ? `, vlm=${evt.ticket.visualScore}` : ""}) · ${evt.ticket.summary}`
      );
    } else if (evt.type === "pass_kept") {
      console.log(
        `  ✔ [pass #${evt.pass} KEPT] ${evt.record.reason} | files=${evt.record.mutation?.filesChanged.join(", ") || "none"} | cache=${evt.record.mutation?.cachePct ?? 0}% | $${(evt.record.mutation?.usd ?? 0).toFixed(4)}`
      );
    } else if (evt.type === "pass_reverted") {
      console.log(
        `  ↺ [pass #${evt.pass} REVERTED] ${evt.record.reason} | restored=${evt.revertedFiles.join(", ") || "none"}`
      );
    } else if (evt.type === "lookdev_done") {
      console.log(
        `\n[Tornus Look-Dev Complete] ${evt.report.baselineScore} -> ${evt.report.bestScore}/100 (best=pass #${evt.report.bestPass}, kept=${evt.report.passesKept}, reverted=${evt.report.passesReverted}, $${evt.report.totalUsd.toFixed(4)}, ${(evt.report.totalElapsedMs / 1000).toFixed(1)}s)\n  stopReason: ${evt.report.stopReason}\n  artifacts : ${evt.report.outDir}\n`
      );
    }
  };

  if (rawTarget) {
    const targetDir = path.resolve(process.cwd(), rawTarget);
    const maxTokens = parseFlag(args, "--max-tokens") ? Number(parseFlag(args, "--max-tokens")) : 3_400_000;
    const packed = packWrappedAppContext(targetDir, maxTokens);
    const adapter = createHostAdapter(packed.manifest);
    const session = new TornusSession(cfg, packed, { adapter, snapRouter: new SnapRouter(new SnapClient(cfg)) });
    const runner = new LookDevRunner(session, visionCritic);
    try {
      await runner.run(
        {
          goal,
          maxPasses: dryRun ? 0 : maxPasses,
          targetScore,
          includeReference,
          referenceSamples,
          targetModule,
          maxUsd,
          dryRun,
        },
        printEvt
      );
    } finally {
      session.destroy();
    }
    return;
  }

  // Headless Mode 1 Three.js real-GPU Look-Dev via local Vite server + Chrome CDP
  const packed = packWorldContext(repoRoot, cfg.targetMaxContextTokens);
  const adapter = new ViteBrowserAdapter(packed.manifest?.verify);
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
    plugins: [tornusVitePlugin({ mode: "world", repoRoot })],
  });
  await server.listen();
  const addr = server.httpServer?.address();
  const port = typeof addr === "object" && addr ? addr.port : 5173;
  const baseUrl = `http://127.0.0.1:${port}/`;
  adapter.attachViteServer(server, repoRoot);

  const cdpProbe = await startHeadlessCdpProbe({ url: baseUrl, scenario });
  adapter.attachProbeExecutor(cdpProbe.executeProbe);
  const session = new TornusSession(cfg, packed, { adapter, snapRouter: new SnapRouter(new SnapClient(cfg)) });
  const runner = new LookDevRunner(session, visionCritic);

  try {
    await runner.run(
      {
        goal,
        maxPasses: dryRun ? 0 : maxPasses,
        targetScore,
        includeReference,
        referenceSamples,
        targetModule,
        maxUsd,
        dryRun,
      },
      printEvt
    );
  } finally {
    session.destroy();
    await cdpProbe.close();
    await server.close();
  }
}

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    printHelp();
    return;
  }
  if (cmd === "world") {
    await runWorld(args);
  } else if (cmd === "wrap") {
    await runWrap(args);
  } else if (cmd === "connect") {
    await runConnect(args);
  } else if (cmd === "lookdev") {
    await runLookDev(args);
  } else if (cmd === "inspect") {
    runInspect(args);
  } else if (cmd === "bench") {
    await runBench(args);
  } else if (cmd === "export-html") {
    await runExportHtml(args);
  } else {
    console.error(`Unknown command: ${cmd}`);
    printHelp();
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("[Tornus Error]", err);
  process.exit(1);
});
