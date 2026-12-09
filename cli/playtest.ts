#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadTornusConfig } from "../engine/config";
import { KnowledgePipeline } from "../engine/knowledgePipeline";
import { packWorldContext, packWrappedAppContext } from "../engine/packer";
import { TornusSession } from "../engine/session";
import { SnapClient } from "../engine/snapClient";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

interface PlaytestTurnSummary {
  turn: number;
  instruction: string;
  ok: boolean;
  elapsedMs: number;
  ttftMs: number | null;
  promptTokens: number;
  cachedTokens: number;
  cachePct: number;
  completionTokens: number;
  reasoningTokens: number;
  estimatedUsd: number;
  filesChanged: string[];
  selfRepaired: boolean;
  error?: string;
}

function runTscCount(cwd = repoRoot): { ok: boolean; errorLines: string[] } {
  try {
    execFileSync("npx", ["tsc", "--noEmit"], { cwd, stdio: "pipe" });
    return { ok: true, errorLines: [] };
  } catch (err: any) {
    const out = String(err?.stdout ?? "") + String(err?.stderr ?? "");
    const lines = out
      .split(/\r?\n/)
      .filter((l) => l.includes("error TS"))
      .slice(0, 10);
    return { ok: false, errorLines: lines };
  }
}

function createIsolatedSandbox(sourceDir: string, symlinkNodeModules: boolean): string {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-playtest-"));
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name === ".tornus-cache" ||
      entry.name === ".tornus-sessions"
    ) {
      continue;
    }
    fs.cpSync(path.join(sourceDir, entry.name), path.join(sandbox, entry.name), { recursive: true });
  }
  if (symlinkNodeModules && fs.existsSync(path.join(sourceDir, "node_modules"))) {
    fs.symlinkSync(path.join(sourceDir, "node_modules"), path.join(sandbox, "node_modules"), "dir");
  }
  return sandbox;
}

async function runSuiteMode1(cfg: ReturnType<typeof loadTornusConfig>) {
  console.log("\n=== PLAYTEST SUITE A: MODE 1 (ISOLATED SANDBOX — 1.67M-TOKEN 3D WORLD + SNAP + FPS AIM RAY) ===");
  const sandbox = createIsolatedSandbox(repoRoot, true);
  try {
    const packed = packWorldContext(sandbox, cfg.targetMaxContextTokens);
    const session = new TornusSession(cfg, packed);

  const primeSt = await session.prime((evt) => {
    if (evt.type === "phase") console.log("  [M1 prime]", evt.message);
    if (evt.type === "retry") console.log("  [M1 prime retry]", evt.reason);
  });
  console.log(
    `[M1 Prime] tokens=${primeSt.lastMeasuredPromptTokens.toLocaleString()} | cache=${primeSt.lastCachePct}% | $${primeSt.totalUsd}`
  );

  const liveState = {
    player: {
      position: { x: 0, y: 1.75, z: 11.5 },
      forward: { x: 0, y: -0.08, z: -0.997 },
      pointAhead: { x: 0, y: 0, z: 5.5 },
    },
    pointerLocked: false,
    modules: ["courtyardCenterpiece", "environment", "lighting"],
  };

  const prompts = [
    "Add three swaying pine trees in front of me with soft shadows and update lighting to golden-hour sunset using Three.js Sky from three/examples/jsm/objects/Sky.js.",
    "Spawn Abraham Lincoln and Marie Curie in the courtyard, hydrate both via runtime.ai.fetchKnowledge, wire their behavioral choices via runtime.ai.snapDecide and dialogue via runtime.ai.npcSpeak using managed scope.setInterval and floating 3D badges.",
    "Add an interactive glowing energy-orb launcher wired to scope.onCanvasClick and runtime.getAimRay() that fires Cannon-es physics spheres with procedural Tone.js sound and emits a 'orb_impact' world event on firing.",
    "Update the Lincoln & Marie Curie debate module so both characters subscribe to 'orb_impact' events via scope.onEvent and immediately ask SubQ Snap how to react when a glowing orb is fired nearby, plus add a Pause/Resume Debate button.",
  ];

  const turns: PlaytestTurnSummary[] = [];
  for (let i = 0; i < prompts.length; i++) {
    const instr = prompts[i];
    console.log(`\n[M1 Turn ${i + 1}] ${instr.slice(0, 90)}...`);
    try {
      const rec = await session.mutate(instr, liveState, (evt) => {
        if (evt.type === "repair") console.log("  [M1 self-repair]", evt.error.slice(0, 180));
        if (evt.type === "retry") console.log("  [M1 retry]", evt.reason);
      });
      const row: PlaytestTurnSummary = {
        turn: i + 1,
        instruction: instr,
        ok: true,
        elapsedMs: rec.elapsedMs,
        ttftMs: rec.ttftMs,
        promptTokens: rec.usage.promptTokens,
        cachedTokens: rec.usage.cachedTokens,
        cachePct: rec.usage.cachePct,
        completionTokens: rec.usage.completionTokens,
        reasoningTokens: rec.usage.reasoningTokens,
        estimatedUsd: rec.usage.estimatedUsd,
        filesChanged: rec.filesChanged,
        selfRepaired: rec.selfRepaired,
      };
      turns.push(row);
      console.log(
        `  -> OK in ${(rec.elapsedMs / 1000).toFixed(1)}s (TTFT ${rec.ttftMs ? (rec.ttftMs / 1000).toFixed(1) : "?"}s) | cache=${rec.usage.cachePct}% | $${rec.usage.estimatedUsd} | files=${rec.filesChanged.join(", ")} | repaired=${rec.selfRepaired}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      turns.push({
        turn: i + 1,
        instruction: instr,
        ok: false,
        elapsedMs: 0,
        ttftMs: null,
        promptTokens: 0,
        cachedTokens: 0,
        cachePct: 0,
        completionTokens: 0,
        reasoningTokens: 0,
        estimatedUsd: 0,
        filesChanged: [],
        selfRepaired: false,
        error: msg,
      });
      console.log(`  -> FAILED: ${msg}`);
    }
  }

    const tscAfter = runTscCount(sandbox);
    console.log(`[M1 tsc check inside sandbox] ok=${tscAfter.ok} (${tscAfter.errorLines.length} TS diagnostics)`);

    const reverted: string[] = [];
    const totalApplied = session.getStatus().totalMutations;
    for (let u = 0; u < totalApplied; u++) {
      const out = session.undo();
      reverted.push(...out.revertedFiles);
    }
    console.log(`[M1 Cleanup] Undid ${totalApplied} mutations cleanly (${reverted.length} file restores).`);

    return {
      mode: "world",
      packedFiles: packed.totalFiles,
      prefixHash: packed.prefixHash,
      primeTokens: primeSt.lastMeasuredPromptTokens,
      primeCachePct: primeSt.lastCachePct,
      turns,
      tscAfter,
      totalUsd: session.getStatus().totalUsd,
    };
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
}

async function runSuiteMode2(cfg: ReturnType<typeof loadTornusConfig>) {
  console.log("\n=== PLAYTEST SUITE B: MODE 2 (ISOLATED SANDBOX — WRAP SMALL APP + PROACTIVE --knowledge PRELOAD) ===");
  const sandboxApp = createIsolatedSandbox(path.join(repoRoot, "examples/demo-app"), false);
  try {
    const knowledgeDirs = [
      path.join(repoRoot, "node_modules/tone/build/esm/instrument"),
      path.join(repoRoot, "node_modules/tone/build/esm/effect"),
    ];
    const packed = packWrappedAppContext(sandboxApp, 1_500_000, knowledgeDirs);
    const session = new TornusSession(cfg, packed);

  console.log(
    `[M2 Packed] ${packed.totalFiles} files | Layer 1 preloaded expertise=${packed.layers.layer1_capability.files} files (~${packed.layers.layer1_capability.estTokens.toLocaleString()} tok) | Layer 2 app=${packed.layers.layer2_malleable.files} files (~${packed.layers.layer2_malleable.estTokens.toLocaleString()} tok)`
  );

  const primeSt = await session.prime((evt) => {
    if (evt.type === "phase") console.log("  [M2 prime]", evt.message);
  });
  console.log(
    `[M2 Prime] tokens=${primeSt.lastMeasuredPromptTokens.toLocaleString()} | cache=${primeSt.lastCachePct}% | $${primeSt.totalUsd}`
  );

  const prompts = [
    "Add a Dark/Light theme toggle button in the top header and a real-time search input that filters tasks across all three columns.",
    "Add a priority filter bar (All / High / Medium / Low) and a clean Web Audio API completion chime when a task is moved to Done, with a Sound On/Off toggle in the header.",
  ];

  const turns: PlaytestTurnSummary[] = [];
  for (let i = 0; i < prompts.length; i++) {
    const instr = prompts[i];
    console.log(`\n[M2 Turn ${i + 1}] ${instr}`);
    try {
      const rec = await session.mutate(instr, { url: "http://localhost:5174/" }, (evt) => {
        if (evt.type === "repair") console.log("  [M2 self-repair]", evt.error.slice(0, 180));
      });
      turns.push({
        turn: i + 1,
        instruction: instr,
        ok: true,
        elapsedMs: rec.elapsedMs,
        ttftMs: rec.ttftMs,
        promptTokens: rec.usage.promptTokens,
        cachedTokens: rec.usage.cachedTokens,
        cachePct: rec.usage.cachePct,
        completionTokens: rec.usage.completionTokens,
        reasoningTokens: rec.usage.reasoningTokens,
        estimatedUsd: rec.usage.estimatedUsd,
        filesChanged: rec.filesChanged,
        selfRepaired: rec.selfRepaired,
      });
      console.log(
        `  -> OK in ${(rec.elapsedMs / 1000).toFixed(1)}s (TTFT ${rec.ttftMs ? (rec.ttftMs / 1000).toFixed(1) : "?"}s) | cache=${rec.usage.cachePct}% | $${rec.usage.estimatedUsd} | files=${rec.filesChanged.join(", ")} | repaired=${rec.selfRepaired}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      turns.push({
        turn: i + 1,
        instruction: instr,
        ok: false,
        elapsedMs: 0,
        ttftMs: null,
        promptTokens: 0,
        cachedTokens: 0,
        cachePct: 0,
        completionTokens: 0,
        reasoningTokens: 0,
        estimatedUsd: 0,
        filesChanged: [],
        selfRepaired: false,
        error: msg,
      });
      console.log(`  -> FAILED: ${msg}`);
    }
  }

    // Cleanly undo Mode 2 mutations inside isolated sandbox
    const totalApplied = session.getStatus().totalMutations;
    for (let u = 0; u < totalApplied; u++) {
      session.undo();
    }
    console.log(`[M2 Cleanup] Undid ${totalApplied} mutations cleanly.`);

    return {
      mode: "wrap",
      packedFiles: packed.totalFiles,
      layer1Files: packed.layers.layer1_capability.files,
      layer2Files: packed.layers.layer2_malleable.files,
      prefixHash: packed.prefixHash,
      primeTokens: primeSt.lastMeasuredPromptTokens,
      primeCachePct: primeSt.lastCachePct,
      turns,
      totalUsd: session.getStatus().totalUsd,
    };
  } finally {
    fs.rmSync(sandboxApp, { recursive: true, force: true });
  }
}

async function main() {
  const onlyMode2 = process.argv.includes("--mode2-only");
  const onlyMode1 = process.argv.includes("--mode1-only");
  const cfg = loadTornusConfig(repoRoot);

  // Quick live check of Knowledge Pipeline + SubQ Snap
  const knowledge = new KnowledgePipeline(repoRoot);
  const curie = await knowledge.fetchTopic("Marie Curie");
  const snap = new SnapClient(cfg);
  const snapRes = await snap.decide({
    npcId: "marie_curie",
    persona: `Marie Curie. ${curie.summary.slice(0, 300)}`,
    situation: "A glowing energy orb just bounced off a nearby marble pillar during your courtyard debate with Abraham Lincoln.",
    choices: ["inspect_glowing_phenomenon_scientifically", "shield_lincoln_and_step_back", "ignore_and_continue_speaking"],
  });
  console.log("[Pre-check] Knowledge(Marie Curie) + Snap OK:", {
    curieFacts: curie.keyFacts.length,
    snapChoice: snapRes.choice,
    snapConf: snapRes.confidence,
    snapMs: snapRes.latencyMs,
  });

  const report: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    knowledgeCurie: { title: curie.title, keyFacts: curie.keyFacts.length, cached: curie.cached },
    snapCheck: snapRes,
  };

  if (!onlyMode2) {
    report.mode1World = await runSuiteMode1(cfg);
  }
  if (!onlyMode1) {
    report.mode2Wrap = await runSuiteMode2(cfg);
  }

  const outPath = path.join(repoRoot, "playtest_receipts.json");
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf-8");
  console.log("\n=== PLAYTEST COMPLETE! Saved receipts to", outPath, "===");
}

main().catch((err) => {
  console.error("[Playtest Error]", err);
  process.exit(1);
});
