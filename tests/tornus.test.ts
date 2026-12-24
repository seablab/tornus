import assert from "node:assert/strict";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { PassThrough } from "node:stream";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as esbuild from "esbuild";
import { createHostAdapter, HttpHostAdapter, ViteBrowserAdapter } from "../engine/adapter";
import { createServer as createViteServer } from "vite";
import {
  AssetBridge,
  assertAllowedUpstreamUrl,
  convertNormalDxPngToGl,
  decodePng8Bit,
  encodePng8Bit,
  extractZipEntries,
  mimeTypeForPath,
  parsePaintedWorldsAssetId,
  parsePaintedWorldsCatalogCsv,
  resolveSafeCachePath,
  scoreCatalogEntry,
  scorePaintedWorldsEntry,
  splitOrmPngToGrayscaleMaps,
} from "../engine/assetBridge";
import { KvCacheFabric } from "../engine/cacheFabric";
import { estimateSavantUsd, estimateSnapUsd, isPlaceholderApiKey, loadMergedEnv, loadTornusConfig } from "../engine/config";
import { TornusMesh3dGenerator } from "../engine/meshGenerator";
import { TornusTtsEngine } from "../engine/ttsEngine";
import { buildGeocodeCandidates, latLonToMercatorTile, projectLatLonToMeters } from "../engine/geoPipeline";
import { resolveUrbanLayout } from "../engine/urbanLayout";
import { exportStandaloneWorldHtml, STANDALONE_HTML_HARD_LIMIT_BYTES } from "../engine/htmlExporter";
import { buildHudScript } from "../engine/hudInject";
import { DEFAULT_HUD_THEME, HudThemeStore, sanitizeHudTheme } from "../engine/hudTheme";
import { parseClarificationJson } from "../engine/intentClarifier";
import { parseExpandedSpecJson, shouldExpandIntent } from "../engine/intentExpander";
import { mergePaletteSamples, resolveAllowedWikiHost } from "../engine/knowledgePipeline";
import { checkEditPermission, classifyPath, loadManifest, resolveAppCapabilities } from "../engine/manifest";
import { packWorldContext, packWrappedAppContext } from "../engine/packer";
import {
  applyMutationPlan,
  detectCanvasSelfBlitErrors,
  formatLineContext,
  mergeSurgicalRepairPlan,
  parseMutationPlan,
  revertBackups,
} from "../engine/patcher";
import {
  detectExplicitSceneIntent,
  formatGroundingForExecutor,
  formatGroundingForExpander,
  isStylizedArtDirection,
  parseGroundingProbeJson,
  type PreBuildGroundingBundle,
} from "../engine/preBuildGrounding";
import { buildDevServerEnv, startProxyWrapServer } from "../engine/proxyWrap";
import { SavantApiError, SavantClient } from "../engine/savantClient";
import { parseCoCreationReply, TornusSession } from "../engine/session";
import { heuristicRoute, SNAP_CASCADE_CONFIDENCE_THRESHOLD } from "../engine/snapRouter";
import { SpecialistBrain } from "../engine/specialist";
import { createTornusHttpRuntime } from "../engine/vitePlugin";
import * as THREE from "three";
import {
  computeVisibleSolidBounds,
  inspectSpatialScene,
  projectBoxToScreen,
} from "../world/src/runtime/spatialDiagnostics";

const repoRoot = path.resolve(import.meta.dirname, "..");

test("Stratified Context Packer excludes Layer 0, packs >1M Layer 1 + Layer 2 deterministically", () => {
  const ctx1 = packWorldContext(repoRoot, 1_850_000);
  const ctx2 = packWorldContext(repoRoot, 1_850_000);

  assert.equal(ctx1.prefixHash, ctx2.prefixHash, "Prefix hash must be deterministic");
  assert.ok(ctx1.estTokens > 1_200_000, `Expected >1.2M tokens, got ${ctx1.estTokens}`);
  assert.ok(ctx1.layers.layer1_capability.files > 500, "Layer 1 must hold full Three.js/Cannon/Tone/SDK sources");
  assert.ok(ctx1.layers.layer2_malleable.files >= 5, "Layer 2 must hold starter world modules");

  // Verify Layer 0 minified bundles & binary vendor dirs never leak into context
  const paths = ctx1.files.map((f) => f.relPath);
  assert.equal(
    paths.some((p) => p.includes("three/build/") || p.includes("jsm/libs/")),
    false,
    "Layer 0 minified bundles & binary vendor libs must be excluded"
  );
  assert.ok(paths.includes("world/src/modules/environment.ts"), "Starter world modules must be packed");
  assert.ok(paths.includes("world/src/runtime/aiBridge.ts"), "Tornus Snap/Knowledge runtime SDK must be packed");

  // Prefix-cache invariant: Layer 1 header + all Layer 1 files MUST precede Layer 2 header so editing Layer 2 never busts Layer 1 cache!
  const l1Idx = ctx1.text.indexOf("## FILE INDEX (LAYER 1");
  const l2Idx = ctx1.text.indexOf("## FILE INDEX (LAYER 2");
  assert.ok(l1Idx > 0 && l2Idx > l1Idx + 4_000_000, "Layer 2 index must appear AFTER all >4MB of Layer 1 source");

  // Hard failing-control check: adding a brand-new Layer 2 file MUST keep 100% of Layer 1 bytes from byte 0 identical!
  const tempMod = path.join(repoRoot, "world/src/modules/__tmp_cache_invariance_check__.ts");
  try {
    fs.writeFileSync(tempMod, "export default { name: 'tmp', mount() {} };\n", "utf-8");
    const ctxAfter = packWorldContext(repoRoot, 1_850_000);
    const l2IdxAfter = ctxAfter.text.indexOf("## FILE INDEX (LAYER 2");
    assert.equal(
      ctxAfter.text.slice(0, l2IdxAfter),
      ctx1.text.slice(0, l2Idx),
      "Layer 1 prefix from byte 0 must remain 100% byte-identical when Layer 2 modules are added"
    );
    assert.equal(ctxAfter.layers.layer2_malleable.files, ctx1.layers.layer2_malleable.files + 1);
  } finally {
    if (fs.existsSync(tempMod)) fs.unlinkSync(tempMod);
  }
});

test("Wrap mode packs external Vite app and rejects missing directory (failing control)", () => {
  const demoDir = path.join(repoRoot, "examples/demo-app");
  const ctx = packWrappedAppContext(demoDir);
  assert.equal(ctx.mode, "wrap");
  assert.ok(ctx.files.some((f) => f.relPath === "src/main.ts"));
  assert.ok(ctx.files.some((f) => f.relPath === "src/store.ts"));

  assert.throws(
    () => packWrappedAppContext(path.join(repoRoot, "does-not-exist-xyz")),
    /not found/i,
    "Failing control: non-existent directory must throw"
  );

  // Proactive --knowledge preloading fills leftover Layer 1 budget for small apps
  const enriched = packWrappedAppContext(demoDir, 1_500_000, [
    path.join(repoRoot, "node_modules/tone/build/esm/instrument"),
  ]);
  assert.ok(
    enriched.layers.layer1_capability.files >= 25,
    "Preloaded knowledge pack must populate Layer 1"
  );
  assert.ok(
    enriched.files.some((f) => f.relPath.startsWith("@knowledge/instrument/")),
    "Knowledge pack files should be namespaced under @knowledge/"
  );

  assert.throws(
    () => packWrappedAppContext(demoDir, 1_500_000, [path.join(repoRoot, "missing-knowledge-dir")]),
    /Knowledge pack path not found/i,
    "Failing control: missing knowledge pack must throw"
  );
});

test("Patcher parser handles zero-escaping Tornus blocks, JSON fallback, and rejects truncated blocks", () => {
  const blockText = [
    "SUMMARY: Added neon sky",
    "SPOKEN: Neon sky is live.",
    "<<<CREATE world/src/modules/neonSky.ts>>>",
    'export const sky = "neon";',
    "<<<END>>>",
    "<<<REPLACE world/src/modules/lighting.ts>>>",
    "const a = 1;",
    "<<<WITH>>>",
    "const a = 2;",
    "<<<END>>>",
  ].join("\n");
  const blockPlan = parseMutationPlan(blockText);
  assert.equal(blockPlan.summary, "Added neon sky");
  assert.equal(blockPlan.spokenReply, "Neon sky is live.");
  assert.equal(blockPlan.operations.length, 2);
  assert.equal(blockPlan.operations[0].op, "create");
  assert.equal(blockPlan.operations[1].op, "replace");

  // Regression test: <<<DELETE>>> followed immediately by <<<CREATE>>> for the same file MUST preserve both ops!
  const deleteThenCreate = [
    "SUMMARY: Rebuilt solar system",
    "SPOKEN: Rebuilt.",
    "<<<DELETE world/src/modules/solarSystem.ts>>>",
    "<<<CREATE world/src/modules/solarSystem.ts>>>",
    "export const planets = 8;",
    "<<<END>>>",
  ].join("\n");
  const dcPlan = parseMutationPlan(deleteThenCreate);
  assert.equal(dcPlan.operations.length, 2, "DELETE must never swallow subsequent CREATE block");
  assert.equal(dcPlan.operations[0].op, "delete");
  assert.equal(dcPlan.operations[1].op, "create");
  assert.match((dcPlan.operations[1] as { content: string }).content, /planets = 8/);

  // Regression test: accidental 4th '>' in <<<CREATE path>>>> must never leak '>' onto line 1 of file body
  const extraAnglePlan = parseMutationPlan("SUMMARY: Extra >\nSPOKEN: Ok\n<<<CREATE src/main.ts>>>>\nexport const ok = 1;\n<<<END>>>");
  assert.equal(extraAnglePlan.operations.length, 1);
  assert.equal((extraAnglePlan.operations[0] as { content: string }).content, "export const ok = 1;\n");

  // Failing control: truncated block missing <<<END>>> MUST throw
  assert.throws(
    () => parseMutationPlan("SUMMARY: Cut off\n<<<CREATE world/src/modules/half.ts>>>\nconst h"),
    /Truncated CREATE block/i,
    "Failing control: truncated block without <<<END>>> must throw"
  );

  const fenced = 'Sure!\n```json\n{"summary":"ok","spoken_reply":"Done","operations":[{"op":"create","path":"a.ts","content":"export const x = 1;"}]}\n```\nEnjoy.';
  const plan = parseMutationPlan(fenced);
  assert.equal(plan.summary, "ok");
  assert.equal(plan.operations.length, 1);

  assert.throws(
    () => parseMutationPlan("no json here at all"),
    /Could not parse/i,
    "Failing control: unparseable output must throw"
  );
});

test("Atomic patcher validates syntax + imports via esbuild, blocks bad code, and restores cleanly on undo", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-patcher-test-"));
  try {
    fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "src/helper.ts"), "export const answer = 42;\n", "utf-8");

    // 1. Valid create + replace succeeds
    const good = await applyMutationPlan(tmpDir, "src/", {
      summary: "Add feature",
      spokenReply: "Added feature.",
      operations: [
        {
          op: "create",
          path: "src/feature.ts",
          content: 'import { answer } from "./helper";\nexport const doubled = answer * 2;\n',
        },
        {
          op: "replace",
          path: "src/helper.ts",
          search: "export const answer = 42;",
          replace: "export const answer = 43;",
        },
      ],
    });
    assert.equal(good.filesChanged.length, 2);
    assert.ok(fs.existsSync(path.join(tmpDir, "src/feature.ts")));
    assert.match(fs.readFileSync(path.join(tmpDir, "src/helper.ts"), "utf-8"), /43/);

    // 2. Failing control: broken TypeScript syntax MUST NOT touch disk
    await assert.rejects(
      () =>
        applyMutationPlan(tmpDir, "src/", {
          summary: "Broken syntax",
          spokenReply: "Oops",
          operations: [{ op: "create", path: "src/broken.ts", content: "export const x: = ;;;" }],
        }),
      /Pre-commit validation failed/i
    );
    assert.equal(fs.existsSync(path.join(tmpDir, "src/broken.ts")), false);

    // 3. Failing control: missing relative import MUST NOT touch disk
    await assert.rejects(
      () =>
        applyMutationPlan(tmpDir, "src/", {
          summary: "Bad import",
          spokenReply: "Oops",
          operations: [
            { op: "create", path: "src/badImport.ts", content: 'import { nope } from "./ghostModule";\nexport const z = nope;' },
          ],
        }),
      /Unresolved relative import/i
    );
    assert.equal(fs.existsSync(path.join(tmpDir, "src/badImport.ts")), false);

    // 4. Failing control: path escape outside editable prefix MUST throw
    await assert.rejects(
      () =>
        applyMutationPlan(tmpDir, "src/", {
          summary: "Escape",
          spokenReply: "No",
          operations: [{ op: "create", path: "../pwned.ts", content: "export const x = 1;" }],
        }),
      /Unsafe path/i
    );

    // 5. Undo restores exact prior disk state (removes created file, reverts edited file)
    revertBackups(tmpDir, good.backups);
    assert.equal(fs.existsSync(path.join(tmpDir, "src/feature.ts")), false);
    assert.match(fs.readFileSync(path.join(tmpDir, "src/helper.ts"), "utf-8"), /42/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Pre-commit TypeScript semantic verifier blocks undefined variables and bad API calls before touching disk", async () => {
  const ghostRel = "world/src/modules/__tmp_ts_semantic_fail__.ts";
  const ghostAbs = path.join(repoRoot, ghostRel);
  try {
    // Valid esbuild syntax, INVALID TypeScript (undefined `yaw` symbol + non-existent runtime method)
    await assert.rejects(
      () =>
        applyMutationPlan(repoRoot, "world/src/", {
          summary: "Broken scope test",
          spokenReply: "Oops",
          operations: [
            {
              op: "create",
              path: ghostRel,
              content: [
                'import type { ModuleScope, TornusRuntime, WorldModule } from "../runtime/types";',
                "export const brokenMod: WorldModule = {",
                '  name: "broken",',
                "  mount(runtime: TornusRuntime, scope: ModuleScope) {",
                "    scope.onUpdate(() => { yaw += 1; runtime.doesNotExist(); });",
                "  },",
                "};",
                "export default brokenMod;",
              ].join("\n"),
            },
          ],
        }),
      /TypeScript error[\s\S]*TS2304[\s\S]*Cannot find name 'yaw'/i,
      "Failing control: undefined symbol must be caught by pre-commit TS semantic check before touching disk"
    );
    assert.equal(fs.existsSync(ghostAbs), false, "Failed TS semantic check must never write to disk");
  } finally {
    if (fs.existsSync(ghostAbs)) fs.unlinkSync(ghostAbs);
  }
});

test("TornusSession initializes immutable Turn-1 prefix structure cleanly", () => {
  const cfg = loadTornusConfig(repoRoot);
  const packed = packWrappedAppContext(path.join(repoRoot, "examples/demo-app"));
  const session = new TornusSession(cfg, packed);
  const dbg = session.getPrefixDebug();
  assert.equal(dbg.baseMessageCount, 3);
  assert.equal(dbg.currentMessageCount, 3);
  assert.equal(dbg.turn1Bytes, Buffer.byteLength(packed.text, "utf-8"));
  assert.throws(() => session.undo(), /No mutations to undo/i);
  assert.throws(() => session.checkpoint(), /No unsaved live mutations/i);
});

test("GeoPipeline tangent-plane projection maps +East to +X and +North to -Z accurately", () => {
  const origin = projectLatLonToMeters(37.7955, -122.3937, 37.7955, -122.3937);
  assert.deepEqual(origin, { x: 0, z: 0 });

  const north = projectLatLonToMeters(37.7965, -122.3937, 37.7955, -122.3937);
  assert.equal(north.x, 0);
  assert.ok(north.z < -100 && north.z > -120, `0.001 deg north should be ~-110.5m Z, got ${north.z}`);

  const east = projectLatLonToMeters(37.7955, -122.3927, 37.7955, -122.3937);
  assert.equal(east.z, 0);
  assert.ok(east.x > 80 && east.x < 96, `0.001 deg east at 37.8N should be ~88.0m X, got ${east.x}`);

  const cands = buildGeocodeCandidates("Market Street and Embarcadero, San Francisco, California");
  assert.ok(cands.includes("Embarcadero, San Francisco, California"), "Must decompose cross-street intersections");
  assert.ok(cands.includes("Market Street, San Francisco, California"), "Must include primary street fallback");
  assert.ok(cands.includes("San Francisco, California"), "Must include city fallback");
});

test("Injected HUD script compiles cleanly in both world and wrap modes with universal introspection + post-HMR auto-heal", async () => {
  for (const mode of ["world", "wrap"] as const) {
    const src = buildHudScript(mode);
    const out = await esbuild.transform(src, { loader: "js", sourcefile: `tornus-hud-${mode}.js`, target: "es2022" });
    assert.ok(out.code.length > 5000, `HUD script (${mode}) should transform cleanly`);
    assert.match(src, /collectLiveSnapshot/, `HUD (${mode}) must expose universal live snapshot collector`);
    assert.match(src, /collectDomSnapshot/, `HUD (${mode}) must include universal DOM/layout introspector`);
    assert.match(src, /armPostHmrWatch/, `HUD (${mode}) must include post-HMR runtime self-heal watcher`);
    assert.match(src, /unhandledrejection/, `HUD (${mode}) must capture unhandled promise rejections`);
    assert.match(src, /isAutoHeal/, `HUD (${mode}) must tag automatic post-HMR self-heals`);
    assert.match(src, /url\.includes\("\/prime"\)/, `HUD (${mode}) error handler must inspect url, not undeclared path`);
    assert.doesNotMatch(src, /\bpath\.includes\(/, `HUD (${mode}) must never reference undeclared path variable`);
  }
});

test("System prompts rely on universal runtime introspection without domain-specific space crutches", () => {
  const cfg = loadTornusConfig(repoRoot);
  const worldSession = new TornusSession(cfg, packWorldContext(repoRoot, 1_850_000));
  const wrapSession = new TornusSession(cfg, packWrappedAppContext(path.join(repoRoot, "examples/demo-app")));

  // Access internal system prompt via JSON-safe reflection check
  const worldSys = (worldSession as unknown as { messages: Array<{ content: string }> }).messages[0].content;
  const wrapSys = (wrapSession as unknown as { messages: Array<{ content: string }> }).messages[0].content;

  assert.match(worldSys, /LIVE RUNTIME STATE/, "World prompt must instruct reading LIVE RUNTIME STATE");
  assert.match(wrapSys, /LIVE RUNTIME STATE/, "Wrap prompt must instruct reading LIVE RUNTIME STATE");
  assert.doesNotMatch(worldSys, /planetary Earth|starfield|Saturn|Neptune/i, "World prompt must not hardcode solar-system crutches");
  assert.doesNotMatch(worldSys, /2,000,000m/, "World prompt must not box Savant inside an artificial 2,000,000m camera ceiling");
  assert.match(worldSys, /surgical `<<<REPLACE/, "World prompt must guide Savant toward surgical REPLACE on large existing files (>180 lines)");

  // Verify adaptive scope-aware ETA range returns a wider, larger range for big new systems than tiny tweaks
  const tinyEst = worldSession.getEstimatedMutationRangeMs("change the sun color to orange");
  const bigEst = worldSession.getEstimatedMutationRangeMs(
    "Build a complete spaceship with cockpit and a full solar system with all 8 planets, rings, stars, and waypoint menu from scratch"
  );
  assert.ok(bigEst.midMs > tinyEst.midMs * 1.4, `Expected big build ETA (${bigEst.midMs}) > 1.4x tiny tweak (${tinyEst.midMs})`);
  assert.ok(bigEst.maxMs > bigEst.minMs, "ETA range must have maxMs > minMs");
});

test("Declarative tornus.json manifest classifies Layer 0 / 1 / 2B / 2A and enforces live tier switching without cache bust", async () => {
  const worldManifest = loadManifest(repoRoot);
  assert.ok(worldManifest, "Root tornus.json must load cleanly");
  assert.equal(classifyPath("node_modules/three/build/three.module.js", worldManifest), "layer0");
  assert.equal(classifyPath("world/src/runtime/core.ts", worldManifest), "layer1");
  assert.equal(classifyPath("world/src/modules/lighting.ts", worldManifest), "layer2b");
  assert.equal(classifyPath("world/src/modules/spaceship.ts", worldManifest), "layer2a");

  // Hard failing controls on permission checks
  assert.equal(checkEditPermission("world/src/runtime/core.ts", worldManifest, "systems").allowed, false);
  const blocked2B = checkEditPermission("world/src/modules/lighting.ts", worldManifest, "content");
  assert.equal(blocked2B.allowed, false);
  assert.match(blocked2B.reason ?? "", /Layer 2B/i);
  assert.equal(checkEditPermission("world/src/modules/lighting.ts", worldManifest, "systems").allowed, true);
  assert.equal(checkEditPermission("world/src/modules/spaceship.ts", worldManifest, "content").allowed, true);

  // Verify Mode 2 Kanban manifest + atomic patcher enforcement in an isolated temp copy
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-manifest-tier-"));
  try {
    fs.cpSync(path.join(repoRoot, "examples/demo-app"), tmpDir, { recursive: true });
    const packed = packWrappedAppContext(tmpDir);
    assert.ok(packed.manifest, "examples/demo-app/tornus.json must be detected");
    assert.ok(packed.layers.layer2b_systems.files >= 2, "src/store.ts + index.html should be Layer 2B Systems");
    assert.ok(packed.layers.layer2a_content.files >= 2, "src/main.ts + src/styles.css should be Layer 2A Content");

    // Switching tiers on TornusSession must keep Turn-1 byte count 100% invariant (zero KV cache bust!)
    const cfg = loadTornusConfig(repoRoot);
    const session = new TornusSession(cfg, packed);
    const before = session.getPrefixDebug().turn1Bytes;
    session.setTier("content");
    assert.equal(session.getTier(), "content");
    assert.equal(session.getPrefixDebug().turn1Bytes, before);

    // Failing control: editing Layer 2B (src/store.ts) while in "content" tier MUST be rejected before touching disk
    await assert.rejects(
      () =>
        applyMutationPlan(
          tmpDir,
          "",
          {
            summary: "Try to rewrite core store in 2A mode",
            spokenReply: "Blocked",
            operations: [{ op: "replace", path: "src/store.ts", search: "export", replace: "// hacked\nexport" }],
          },
          { manifest: packed.manifest, activeTier: "content" }
        ),
      /Layer 2B/i
    );
    assert.doesNotMatch(fs.readFileSync(path.join(tmpDir, "src/store.ts"), "utf-8"), /hacked/);

    // Layer 2A (src/styles.css) succeeds while in "content" tier
    const ok2A = await applyMutationPlan(
      tmpDir,
      "",
      {
        summary: "Tune UI accent",
        spokenReply: "Done",
        operations: [{ op: "create", path: "src/themeTune.css", content: "body { outline: none; }\n" }],
      },
      { manifest: packed.manifest, activeTier: "content" }
    );
    assert.equal(ok2A.filesChanged[0], "src/themeTune.css");

    // Layer 2B (src/store.ts) succeeds once user switches to "systems" tier
    session.setTier("systems");
    const ok2B = await applyMutationPlan(
      tmpDir,
      "",
      {
        summary: "Update store system",
        spokenReply: "Done",
        operations: [{ op: "replace", path: "src/store.ts", search: "export interface Task", replace: "// 2B unlocked\nexport interface Task" }],
      },
      { manifest: packed.manifest, activeTier: session.getTier() }
    );
    assert.equal(ok2B.filesChanged[0], "src/store.ts");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Runtime-agnostic HttpHostAdapter pulls live state, signals reload, and enforces verify commands", async () => {
  const reloadedBatches: string[][] = [];
  const server = http.createServer((req, res) => {
    if (req.url === "/state" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ screen: "race-track", fps: 60, cars: 8 }));
      return;
    }
    if (req.url === "/reload" && req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.from(c)));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
        reloadedBatches.push(body.filesChanged ?? []);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    const adapter = createHostAdapter({
      name: "mock-native-host",
      defaultTier: "content",
      layers: { layer0_exclude: [], layer1_frozen: [], layer2b_systems: [], layer2a_content: ["**"] },
      adapter: {
        type: "http",
        stateUrl: `http://127.0.0.1:${port}/state`,
        reloadUrl: `http://127.0.0.1:${port}/reload`,
      },
      verify: { command: "node -e \"process.exit(require('fs').existsSync('package.json') ? 0 : 1)\"" },
    });
    assert.ok(adapter instanceof HttpHostAdapter);

    const snap = await adapter.snapshot();
    assert.equal(snap?.screen, "race-track");
    assert.equal(snap?.cars, 8);

    const rel = await adapter.reload(["gameplay/cars.lua"]);
    assert.equal(rel.reloaded, true);
    assert.deepEqual(reloadedBatches, [["gameplay/cars.lua"]]);

    const passErrors = await adapter.verify!(repoRoot, ["package.json"]);
    assert.equal(passErrors.length, 0);

    // Failing control: verify command that exits non-zero must return an error
    const failAdapter = new HttpHostAdapter(undefined, undefined, { command: "node -e \"process.exit(1)\"" });
    const failErrors = await failAdapter.verify!(repoRoot, ["broken.py"]);
    assert.equal(failErrors.length, 1);
    assert.match(failErrors[0], /Manifest verify command failed/i);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Verified SubQ Savant + Snap rate math, sequential L1/L2 context IDs, and Python TUI non-browser packing", () => {
  // Verified published SubQ rates: Savant $0.10/M uncached, $0.01/M cached, $0.50/M output; Snap $0.04/M input, $0 output
  const cold1M = estimateSavantUsd({ promptTokens: 1_000_000, cachedTokens: 0, completionTokens: 0 });
  const warm1M = estimateSavantUsd({ promptTokens: 1_000_000, cachedTokens: 1_000_000, completionTokens: 2_000 });
  assert.ok(Math.abs(cold1M - 0.1) < 1e-9);
  assert.ok(Math.abs(warm1M - 0.011) < 1e-9);
  assert.ok(Math.abs(estimateSnapUsd(1_000_000) - 0.04) < 1e-9);

  // Sequential IDs ([L1-0001], [L2-001]) present in packed context
  const worldCtx = packWorldContext(repoRoot, 1_850_000);
  assert.match(worldCtx.text, /\[L1-0001\]/, "Layer 1 files must carry sequential [L1-####] tags");
  assert.match(worldCtx.text, /\[L2-001\]/, "Layer 2 files must carry sequential [L2-###] tags");

  // Non-browser Python TUI app packs all 4 files cleanly into Layer 1 / 2B / 2A
  const pyCtx = packWrappedAppContext(path.join(repoRoot, "examples/python-tui"));
  assert.equal(pyCtx.manifest?.name, "tornus-python-tui");
  assert.equal(pyCtx.manifest?.adapter?.type, "http");
  assert.equal(pyCtx.layers.layer1_capability.files, 2, "host.py + tornus.json must be frozen in Layer 1");
  assert.equal(pyCtx.layers.layer2b_systems.files, 1, "simulation.py must be in Layer 2B Systems");
  assert.equal(pyCtx.layers.layer2a_content.files, 1, "renderer.py must be in Layer 2A Content");
});

test("Safe Malleable HUD Theme sanitizer blocks CSS/script injection and supports Undo + Reset", () => {
  const sanitized = sanitizeHudTheme({
    dockPosition: "top",
    barPosition: "bottom-dock",
    accentColor: "javascript:alert(1)",
    donutScale: 99,
    showCostPill: false,
    customCss: "<style>body{}</style>@import url('http://evil.com'); .pill { border-radius: 4px; }",
  });
  assert.equal(sanitized.dockPosition, "top");
  assert.equal(sanitized.barPosition, "bottom-dock");
  assert.equal(sanitized.accentColor, DEFAULT_HUD_THEME.accentColor, "Invalid color must fall back safely");
  assert.equal(sanitized.donutScale, 1.75, "Scale must be clamped to safe ceiling");
  assert.equal(sanitized.showCostPill, false);
  assert.doesNotMatch(sanitized.customCss, /@import|<style|url\(/i, "Unsafe CSS directives must be stripped");
  assert.match(sanitized.customCss, /\.pill \{ border-radius: 4px; \}/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-hud-store-"));
  try {
    const store = new HudThemeStore(tmpDir, loadTornusConfig(repoRoot));
    assert.equal(store.get().dockPosition, "bottom");
    store.applyPatch({ dockPosition: "top", showCostPill: false });
    assert.equal(store.get().dockPosition, "top");
    assert.equal(store.get().showCostPill, false);
    const undone = store.undo();
    assert.equal(undone?.dockPosition, "bottom");
    assert.equal(undone?.showCostPill, true);
    store.applyPatch({ compact: true });
    assert.equal(store.reset().compact, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Dual-Savant SpecialistBrain packs external corpus with sequential [S####] tags and Snap heuristic router classifies surfaces", () => {
  const cfg = loadTornusConfig(repoRoot);
  const spec = new SpecialistBrain(cfg, [path.join(repoRoot, "examples/python-tui")], { label: "Python TUI Corpus" });
  const st = spec.getStatus();
  assert.equal(st.enabled, true);
  assert.equal(st.label, "Python TUI Corpus");
  assert.equal(st.totalFiles, 4);
  assert.ok(st.estTokens > 1500);

  // Failing control: missing specialist path must throw
  assert.throws(
    () => new SpecialistBrain(cfg, [path.join(repoRoot, "does-not-exist-corpus")]),
    /Specialist corpus path not found/i
  );

  // Snap fallback router sanity checks
  assert.equal(heuristicRoute({ instruction: "Move the Tornus prompt bar to the top and hide the cost pill", hasSpecialist: false }).surface, "hud_ui");
  assert.equal(heuristicRoute({ instruction: "Change color to green", hasSpecialist: false }).scope, "quick_tweak");
});

test("Layer-1 audio lifecycle hooks, preemptible Keep-Warm, and large-file surgical REPLACE guidance", async () => {
  const { createTornusAudio } = await import("../world/src/runtime/audio");
  const audio = createTornusAudio();
  let started = false;
  let ended = false;
  await audio.speak("Testing speech lifecycle hooks", {
    onStart: () => {
      started = true;
    },
    onEnd: () => {
      ended = true;
    },
  });
  assert.equal(started, true, "speak() must fire onStart cleanly even in headless environments");
  assert.equal(ended, true, "speak() must resolve Promise and fire onEnd cleanly");
  assert.equal(audio.isSpeaking(), false);
  audio.cancelSpeech();

  // Confirm preemptible Keep-Warm never leaves session.busy stuck and system prompt covers generalizable rules
  const cfg = loadTornusConfig(repoRoot);
  const packed = packWorldContext(repoRoot, 1_850_000);
  const session = new TornusSession(cfg, packed);
  const ping = await session.keepWarmPing();
  assert.equal(ping.pinged, false);
  assert.equal(session.getStatus().busy, false);

  const sessionSrc = fs.readFileSync(path.join(repoRoot, "engine/session.ts"), "utf-8");
  assert.match(sessionSrc, /awaitKeepWarmGracefully/, "Session must gracefully await background keep-warm before user mutations to avoid 429 overlap");
  assert.match(sessionSrc, /mergeSurgicalRepairPlan/, "Session must support in-memory surgical self-repair on large create candidates");
  assert.match(sessionSrc, /surgical `<<<REPLACE/, "World prompt must guide surgical REPLACE on large existing files");
  assert.match(sessionSrc, /localToWorld/, "World prompt must instruct target-object world-transform alignment");
  assert.match(sessionSrc, /onStart, onEnd/, "World prompt must expose Layer-1 audio.speak lifecycle hooks");
});

test("KvCacheFabric manages multi-bank Context Pool and rolling 60s TPM budget telemetry", () => {
  const specs = KvCacheFabric.parseSpecs(
    ["python-tui=examples/python-tui", "demo-kanban=examples/demo-app"],
    repoRoot
  );
  assert.equal(specs.length, 2);
  assert.equal(specs[0].id, "python_tui");
  assert.equal(specs[1].id, "demo_kanban");

  const cfg = loadTornusConfig(repoRoot);
  const fabric = new KvCacheFabric(cfg, specs, { tpmLimitPerMin: 4_500_000 });
  const st0 = fabric.getStatus(1_694_000);
  assert.equal(st0.totalBrains, 3, "Brain A + 2 Specialist banks = 3 brains");
  assert.equal(st0.specialistBanksCount, 2);
  assert.ok(st0.combinedContextPoolTokens > 1_694_000);
  assert.equal(st0.tpmLimitTokensPerMin, 4_500_000);
  assert.ok(st0.keepWarmIntervalMin >= 4 && st0.keepWarmIntervalMin <= 5);

  // Rolling TPM guard check (failing control when exceeding 85% budget)
  fabric.recordTokenUsage(3_500_000);
  assert.equal(fabric.canFitInTpmBudget(1_000_000, 0.85), false, "Failing control: must guard TPM when >85% utilized");
  assert.equal(fabric.canFitInTpmBudget(200_000, 0.85), true);

  // Session exposes fabric status & combined pool tokens
  const packed = packWrappedAppContext(path.join(repoRoot, "examples/demo-app"));
  const session = new TornusSession(cfg, packed, { cacheFabric: fabric });
  const sst = session.getStatus();
  assert.ok(sst.fabric && sst.fabric.totalBrains === 3);
  assert.equal(sst.combinedContextTokens, sst.fabric.combinedContextPoolTokens);
});

test("IntentClarifier JSON parser and Snap ambiguity detector handle clear vs underspecified prompts", () => {
  const valid = parseClarificationJson(
    '```json\n{"question":"Which racing feel do you want?","options":[{"id":"opt_1","label":"Arcade Drift","description":"Tight drifting + nitro","refinedInstruction":"Build an arcade drift circuit with nitro boost"},{"id":"opt_2","label":"Off-Road Rally","description":"Jumps and dirt physics","refinedInstruction":"Build an off-road rally course with jumps"}]}\n```',
    "make a racing game"
  );
  assert.equal(valid.needed, true);
  assert.equal(valid.options.length, 2);
  assert.equal(valid.options[0].label, "Arcade Drift");

  // Failing control: malformed / empty JSON safely returns needed=false
  assert.equal(parseClarificationJson("not json at all", "test").needed, false);
  assert.equal(parseClarificationJson('{"question":"Only one","options":[{"label":"A"}]}', "test").needed, false);

  // Heuristic ambiguity detection
  assert.equal(heuristicRoute({ instruction: "make this an rpg", hasSpecialist: false }).clarity, "ambiguous");
  assert.equal(heuristicRoute({ instruction: "Change the orb color to emerald green", hasSpecialist: false }).clarity, "clear");
});

test("Layer-1 universal input, overlay, raycast, and bounds primitives are wired in core.ts and exposed to Savant", () => {
  const coreSrc = fs.readFileSync(path.join(repoRoot, "world/src/runtime/core.ts"), "utf-8");
  assert.match(coreSrc, /composedPath/, "core.ts must guard Shadow-DOM prompt inputs via composedPath()");
  assert.match(coreSrc, /screenToWorldRay/, "core.ts must expose runtime.screenToWorldRay()");
  assert.match(coreSrc, /raycastGround/, "core.ts must expose runtime.raycastGround()");
  assert.match(coreSrc, /getEntityBounds/, "core.ts must expose runtime.getEntityBounds()");
  assert.match(coreSrc, /addOverlay:/, "core.ts must expose scope.addOverlay()");
  assert.match(coreSrc, /moduleFirstMountEpoch/, "core.ts must track first-mount epoch so hot-reloading a Stage-1 takeover never suspends newer companion modules");
  assert.match(coreSrc, /kEpoch < ownerEpoch/, "replaceStarterScene suspendOtherModules must only suspend modules mounted prior to the takeover module");
  assert.match(coreSrc, /el\.tagName !== "CANVAS" && !el\.style\.zIndex/, "scope.addOverlay must default non-canvas UI overlays above z-index:1 canvas layers");
  assert.match(coreSrc, /onContextMenu:/, "core.ts must expose scope.onContextMenu()");

  const cfg = loadTornusConfig(repoRoot);
  const worldSession = new TornusSession(cfg, packWorldContext(repoRoot, 1_850_000));
  const worldSys = (worldSession as unknown as { messages: Array<{ content: string }> }).messages[0].content;
  assert.match(worldSys, /scope\.isKeyDown/, "World system prompt must instruct Savant to use managed scope.isKeyDown()");
  assert.match(worldSys, /scope\.addOverlay/, "World system prompt must instruct Savant to use managed scope.addOverlay()");
  assert.match(worldSys, /runtime\.raycastGround/, "World system prompt must instruct Savant to use runtime.raycastGround()");
  assert.match(worldSys, /disablePointerLockKey/, "World system prompt must expose disablePointerLockKey camera override option");
});

test("mergeSurgicalRepairPlan splices tiny REPLACE fixes into large in-memory CREATE candidates", async () => {
  const originalPlan = {
    summary: "Create large driving module",
    spokenReply: "Built the driving world.",
    operations: [
      {
        op: "create" as const,
        path: "world/src/modules/drivingGame.ts",
        content: [
          "import * as THREE from 'three';",
          "const tex = runtime.createProceduralTexture('asphalt', 256);",
          "const speed = 10;",
          "export const id = 'drivingGame';",
        ].join("\n"),
      },
      {
        op: "replace" as const,
        path: "world/src/modules/environment.ts",
        search: "const fog = false;",
        replace: "const fog = true;",
      },
    ],
  };

  // Happy path: splice 2 tiny surgical REPLACE fixes directly onto the in-memory CREATE candidate
  const merged = mergeSurgicalRepairPlan(originalPlan, {
    summary: "Fix createProceduralTexture arg order and initial speed",
    spokenReply: "Patched the texture call.",
    operations: [
      {
        op: "replace",
        path: "world/src/modules/drivingGame.ts",
        search: "const tex = runtime.createProceduralTexture('asphalt', 256);",
        replace: "const tex = runtime.createProceduralTexture(256, 256, () => {});",
      },
      {
        op: "replace",
        path: "world/src/modules/drivingGame.ts",
        search: "const speed = 10;",
        replace: "const speed = 25;",
      },
    ],
  });

  assert.equal(merged.operations.length, 2, "Should preserve other staged ops and patch CREATE in-place");
  assert.equal(merged.operations[0].op, "create");
  if (merged.operations[0].op === "create") {
    assert.match(merged.operations[0].content, /createProceduralTexture\(256, 256, \(\) => \{\}\)/);
    assert.match(merged.operations[0].content, /const speed = 25;/);
    assert.match(merged.operations[0].content, /export const id = 'drivingGame';/);
  }
  assert.equal(merged.spokenReply, "Built the driving world.", "Preserves user-facing spokenReply from Attempt 1");

  // Full CREATE fallback in repair supersedes prior staged op for the same path
  const superseded = mergeSurgicalRepairPlan(originalPlan, {
    summary: "Full fallback rewrite",
    spokenReply: "Rewrote module.",
    operations: [
      {
        op: "create",
        path: "world/src/modules/drivingGame.ts",
        content: "export const id = 'drivingGameV2';\n",
      },
    ],
  });
  const createOps = superseded.operations.filter((o) => o.path === "world/src/modules/drivingGame.ts");
  assert.equal(createOps.length, 1);
  assert.equal(createOps[0].op, "create");

  // Indentation-tolerant unique trimmed-line fallback against in-memory CREATE
  const indentMerged = mergeSurgicalRepairPlan(originalPlan, {
    summary: "Fix with shifted indent",
    spokenReply: "Fixed indent.",
    operations: [
      {
        op: "replace",
        path: "world/src/modules/drivingGame.ts",
        search: "    const speed = 10;",
        replace: "const speed = 42;",
      },
    ],
  });
  assert.equal(indentMerged.operations[0].op, "create");
  if (indentMerged.operations[0].op === "create") {
    assert.match(indentMerged.operations[0].content, /const speed = 42;/);
  }

  // Failing control: non-matching REPLACE anchor against in-memory CREATE must throw explicitly
  assert.throws(
    () =>
      mergeSurgicalRepairPlan(originalPlan, {
        summary: "Bad anchor",
        spokenReply: "",
        operations: [
          {
            op: "replace",
            path: "world/src/modules/drivingGame.ts",
            search: "const doesNotExist = 999;",
            replace: "const doesNotExist = 1000;",
          },
        ],
      }),
    /Surgical repair REPLACE anchor not found/
  );

  // Mixed CREATE + existing-file REPLACE recovery: broken Attempt-1 REPLACE on disk must be superseded,
  // while valid sibling REPLACE ops on the same file and the large in-memory CREATE stay intact.
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-surgical-disk-"));
  try {
    const modDir = path.join(tmpRoot, "world/src/modules");
    fs.mkdirSync(modDir, { recursive: true });
    fs.writeFileSync(
      path.join(modDir, "damExterior.ts"),
      [
        "const title = 'Dam';",
        "const renderHud = () => {",
        "  return `<div>${title}</div>`;",
        "};",
        "",
      ].join("\n"),
      "utf-8"
    );

    const mixedAttempt1 = {
      summary: "Create stage 2 and update HUD",
      spokenReply: "Added infiltration.",
      operations: [
        {
          op: "create" as const,
          path: "world/src/modules/damInfiltration.ts",
          content: "export const id = 'damInfiltration';\n",
        },
        {
          op: "replace" as const,
          path: "world/src/modules/damExterior.ts",
          search: "const title = 'Dam';",
          replace: "const title = 'Dam Stage 2';",
        },
        {
          op: "replace" as const,
          path: "world/src/modules/damExterior.ts",
          // Wrong single quote instead of backtick (simulates Attempt 1 anchor miss)
          search: "  return '<div>${title}</div>';",
          replace: "  return `<div>Stage 2: ${title}</div>`;",
        },
      ],
    };

    const repairedMixed = mergeSurgicalRepairPlan(
      mixedAttempt1,
      {
        summary: "Fix renderHud backtick anchor",
        spokenReply: "Fixed HUD.",
        operations: [
          {
            op: "replace",
            path: "world/src/modules/damExterior.ts",
            search: "  return `<div>${title}</div>`;",
            replace: "  return `<div>Stage 2: ${title}</div>`;",
          },
        ],
      },
      tmpRoot
    );

    assert.equal(repairedMixed.operations.length, 3, "Broken disk REPLACE dropped; valid CREATE + sibling REPLACE + fixed REPLACE kept");
    assert.equal(repairedMixed.operations[0].op, "create");
    assert.equal(
      repairedMixed.operations.filter((o) => o.path === "world/src/modules/damExterior.ts").length,
      2
    );
    assert.ok(
      repairedMixed.operations.every(
        (o) => o.op !== "replace" || !o.search.includes("'<div>")
      ),
      "Broken Attempt-1 REPLACE must not replay ahead of repaired REPLACE"
    );

    // Disallowed/typo'd Attempt-1 path (e.g. "excraw-app/..." outside allowed prefix) must be dropped on repair!
    const repairedTypoPath = mergeSurgicalRepairPlan(
      {
        summary: "Attempt 1 with typo path",
        spokenReply: "Done",
        operations: [
          { op: "create", path: "world/src/modules/good.ts", content: "export const ok = 1;\n".repeat(90) },
          { op: "replace", path: "wrld/src/modules/typo.ts", search: "a", replace: "b" },
        ],
      },
      {
        summary: "Repair with valid path",
        spokenReply: "Fixed",
        operations: [
          { op: "replace", path: "world/src/modules/damExterior.ts", search: "const title = 'Dam';", replace: "const title = 'Fixed';" },
        ],
      },
      tmpRoot,
      "world/src/modules/"
    );
    assert.ok(
      repairedTypoPath.operations.every((o) => o.path.startsWith("world/src/modules/")),
      "Disallowed/typo'd Attempt-1 path must be dropped during surgical self-repair"
    );
    assert.equal(repairedTypoPath.operations.length, 2);

    await assert.rejects(
      () =>
        applyMutationPlan(tmpRoot, "world/src/modules/", {
          summary: "Miss anchor",
          spokenReply: "",
          operations: [
            {
              op: "replace",
              path: "world/src/modules/damExterior.ts",
              search: "const renderHud = () => {\n  return '<div>${title}</div>';\n};",
              replace: "const renderHud = () => {\n  return `<div>ok</div>`;\n};",
            },
          ],
        }),
      /Actual lines on disk in world\/src\/modules\/damExterior\.ts/
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("Layer-1 AssetBridge enforces SSRF host allowlist, path-traversal guard, ranking, and both world/wrap prompts", () => {
  // 1. Upstream host allowlist (SSRF protection)
  assert.equal(assertAllowedUpstreamUrl("https://api.polyhaven.com/assets?t=textures").hostname, "api.polyhaven.com");
  assert.equal(assertAllowedUpstreamUrl("https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/test.hdr").hostname, "dl.polyhaven.org");
  assert.equal(assertAllowedUpstreamUrl("https://thumb.wikimedia.org/wikipedia/commons/thumb/a/b.jpg").hostname, "thumb.wikimedia.org");
  assert.throws(() => assertAllowedUpstreamUrl("http://api.polyhaven.com/assets"), /must use https/i);
  assert.throws(() => assertAllowedUpstreamUrl("https://169.254.169.254/latest/meta-data"), /allowlist/i);
  assert.throws(() => assertAllowedUpstreamUrl("https://evil.example.com/payload.gltf"), /allowlist/i);

  // 2. Cache path traversal guard (failing controls)
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-assets-test-"));
  try {
    const bridge = new AssetBridge(tmpRoot);
    const okPath = resolveSafeCachePath(bridge.cacheRoot, "polyhaven/texture/marble_01/1k/diffuse.jpg");
    assert.ok(okPath.startsWith(path.resolve(bridge.cacheRoot) + path.sep));
    assert.throws(() => resolveSafeCachePath(bridge.cacheRoot, "../secrets.env"), /Path traversal rejected/i);
    assert.throws(() => resolveSafeCachePath(bridge.cacheRoot, "polyhaven/%2e%2e/%2e%2e/etc/passwd"), /Path traversal rejected/i);

    // Cached file resolution + MIME types
    fs.mkdirSync(path.dirname(okPath), { recursive: true });
    fs.writeFileSync(okPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    const served = bridge.resolveCachedFile("polyhaven/texture/marble_01/1k/diffuse.jpg");
    assert.ok(served && served.contentType === "image/jpeg" && served.size === 4);
    assert.equal(bridge.resolveCachedFile("polyhaven/texture/missing/1k/diffuse.jpg"), null);
    assert.equal(mimeTypeForPath("scene.gltf"), "model/gltf+json");
    assert.equal(mimeTypeForPath("sky.hdr"), "image/vnd.radiance");

    // 3. Catalog ranking accuracy (including surface_use preference: architectural floor beats cliff unless cliff requested)
    const marbleFloorScore = scoreCatalogEntry(
      "marble_01",
      {
        name: "Marble 01",
        tags: ["marble", "white", "polished", "stone", "roman"],
        categories: ["stone", "marble"],
        category: "Stone/Slabs & Tiles/Marble",
        attributes: { surface_use: "floor" },
        description: "Polished white Roman marble with subtle veining.",
        download_count: 50000,
      },
      ["marble", "stone"],
      "marble stone"
    );
    const marbleCliffScore = scoreCatalogEntry(
      "marble_cliff_04",
      {
        name: "Marble Cliff 04",
        tags: ["marble", "stone", "cliff"],
        categories: ["stone", "rock"],
        category: "Stone/Rock & Cliffs/Marble & Metamorphic",
        description: "Weathered marble cliff face.",
        download_count: 50000,
      },
      ["marble", "stone"],
      "marble stone"
    );
    const asphaltScore = scoreCatalogEntry(
      "aerial_asphalt_01",
      {
        name: "Aerial Asphalt 01",
        tags: ["road", "asphalt"],
        categories: ["road"],
        description: "Worn road surface.",
        download_count: 150000,
      },
      ["white", "marble"],
      "white marble"
    );
    assert.ok(marbleFloorScore > marbleCliffScore, `Expected marble_01 (${marbleFloorScore}) > marble_cliff_04 (${marbleCliffScore}) for architectural marble stone`);
    assert.equal(asphaltScore, 0, "Unrelated catalog entry must score 0");

    // 4. Verify Layer-1 packing + both World and Wrap system prompts expose the Asset Bridge
    const packedWorld = packWorldContext(repoRoot, 1_850_000);
    assert.ok(
      packedWorld.files.some((f) => f.relPath === "world/src/runtime/assetClient.ts"),
      "world/src/runtime/assetClient.ts must be packed in Layer 1"
    );
    const cfg = loadTornusConfig(repoRoot);
    const worldSession = new TornusSession(cfg, packedWorld);
    const worldSys = (worldSession as unknown as { messages: Array<{ content: string }> }).messages[0].content;
    assert.match(worldSys, /runtime\.assets\.loadPBRMaterial/);
    assert.match(worldSys, /runtime\.assets\.loadHDRI/);
    assert.match(worldSys, /runtime\.assets\.loadModel/);

    const wrapSession = new TornusSession(cfg, packWrappedAppContext(path.join(repoRoot, "examples/demo-app")));
    const wrapSys = (wrapSession as unknown as { messages: Array<{ content: string }> }).messages[0].content;
    assert.match(wrapSys, /\/api\/tornus\/assets\/resolve/, "Wrap mode prompt must expose generalizable Asset Bridge endpoint");

    // 5. Verify Layer-1 monotonic Tone.js guard + bounded ETA after huge outlier
    const audioSrc = fs.readFileSync(path.join(repoRoot, "world/src/runtime/audio.ts"), "utf-8");
    assert.match(audioSrc, /lastImpactAt/, "audio.ts must enforce monotonic Tone.js impact timestamps");
    assert.match(audioSrc, /nextMonotonicTime/, "audio.ts must enforce monotonic synth scheduling");
    (worldSession as unknown as { primed: boolean; warmSamplesMs: number[] }).primed = true;
    (worldSession as unknown as { warmSamplesMs: number[] }).warmSamplesMs.push(607_000);
    const eta = worldSession.getEstimatedMutationRangeMs(
      "Build a massive multi-system hall of mirrors with custom shaders and reactive soundscape over the entire world"
    );
    assert.ok(eta.maxMs <= 480_000, `ETA maxMs must stay bounded <=8m after a 10m outlier, got ${eta.maxMs}`);

    // 6. Universal performance telemetry, zero-cache-bust Guardrails Auto/Lax toggle, and clean UI placeholder rule
    const hashBefore = worldSession.getStatus().prefixHash;
    assert.equal(worldSession.getStatus().guardrails, "auto");
    const laxStatus = worldSession.setGuardrails("relaxed");
    assert.equal(laxStatus.guardrails, "relaxed");
    assert.equal(laxStatus.prefixHash, hashBefore, "Toggling Guardrails Auto/Lax must NEVER bust Turn-1 KV cache");
    assert.equal(worldSession.setGuardrails("auto").guardrails, "auto");

    assert.match(worldSys, /PERFORMANCE GUARDRAILS/, "World prompt must describe Guardrails mode");
    assert.match(worldSys, /NEVER display raw internal LLM prompts/, "World prompt must prohibit raw internal prompts in UI placeholders");
    assert.match(wrapSys, /PERFORMANCE GUARDRAILS/, "Wrap prompt must describe Guardrails mode");
    assert.match(wrapSys, /NEVER display raw internal LLM prompts/, "Wrap prompt must prohibit raw internal prompts in UI placeholders");

    const coreSrc = fs.readFileSync(path.join(repoRoot, "world/src/runtime/core.ts"), "utf-8");
    assert.match(coreSrc, /renderBudget:/, "core.ts must report renderBudget telemetry");
    assert.match(coreSrc, /setGuardrailsMode/, "core.ts must support live Auto/Lax guardrails toggle");

    const hudWrapJs = buildHudScript("wrap");
    assert.match(hudWrapJs, /\/api\/tornus\/guardrails/, "HUD must expose /api/tornus/guardrails toggle in both world and wrap modes");
    assert.match(hudWrapJs, /budgetStatus/, "HUD must report universal performance budgetStatus in both world and wrap modes");
    assert.match(hudWrapJs, /\/api\/tornus\/autospec/, "HUD must expose /api/tornus/autospec toggle");
    assert.match(hudWrapJs, /spec_expanded/, "HUD must render spec_expanded events");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("IntentExpander gate, JSON parser, and zero-cache-bust Auto-Spec toggle behave cleanly across app modes", () => {
  const multiRoute = heuristicRoute({ instruction: "Recreate the Dam level from GoldenEye faithfully", hasSpecialist: false });
  const tweakRoute = heuristicRoute({ instruction: "Change color to green", hasSpecialist: false });
  const hudRoute = heuristicRoute({ instruction: "Move the Tornus prompt bar to the top", hasSpecialist: false });

  assert.equal(
    shouldExpandIntent({ instruction: "Recreate the Dam level from GoldenEye faithfully", enabled: true, snapRoute: multiRoute }),
    true,
    "Concise high-concept request must trigger Auto-Spec"
  );
  assert.equal(
    shouldExpandIntent({ instruction: "Turn this into a Linear-style Kanban board", enabled: true, snapRoute: multiRoute }),
    true,
    "Concise non-3D app request must trigger Auto-Spec"
  );
  // Failing/skip controls: tiny tweak, HUD UI, auto-heal, disabled toggle, or already-detailed spec >260 chars
  assert.equal(shouldExpandIntent({ instruction: "Change color to green", enabled: true, snapRoute: tweakRoute }), false);
  assert.equal(shouldExpandIntent({ instruction: "Move the Tornus prompt bar to the top", enabled: true, snapRoute: hudRoute }), false);
  assert.equal(shouldExpandIntent({ instruction: "Recreate the Dam level from GoldenEye", enabled: false, snapRoute: multiRoute }), false);
  assert.equal(shouldExpandIntent({ instruction: "Recreate the Dam level from GoldenEye", enabled: true, isAutoHeal: true, snapRoute: multiRoute }), false);
  assert.equal(shouldExpandIntent({ instruction: "x".repeat(600), enabled: true, snapRoute: multiRoute }), true, "Rich spoken multi-system prompts up to 1200 chars must still decompose into progressive stages");
  assert.equal(shouldExpandIntent({ instruction: "x".repeat(1300), enabled: true, snapRoute: multiRoute }), false);

  // Parser valid multi-stage plan + backward-compatible single brief + failing controls
  const staged = parseExpandedSpecJson(
    '```json\n{"expand":true,"title":"Linear Workspace","stages":[{"title":"Graphite Shell","goal":"Dark layout and header","brief":"Switch the board to a dark graphite canvas with crisp column headers, counts, and a compact top bar."},{"title":"Inline Editing & DnD","goal":"Fast issue authoring","brief":"Add drag-and-drop insertion indicator, quick-add per column, and slide-over issue inspector."},{"title":"Command Palette","goal":"Keyboard-first workflow","brief":"Add Cmd+K command palette, C for new issue, J/K navigation, and persisted local storage."}]}\n```',
    "Make this feel like Linear"
  );
  assert.equal(staged.expanded, true);
  assert.equal(staged.stages.length, 3);
  assert.equal(staged.stages[0].title, "Graphite Shell");
  assert.equal(staged.stages[2].title, "Command Palette");

  const parsed = parseExpandedSpecJson(
    '```json\n{"expand":true,"title":"GoldenEye 007 — Dam","brief":"Hide starter courtyard scenery and build a foggy mountain canyon with weathered concrete dam, wooden sniper watchtower, security cameras, explosive barrels, suppressed pistol with zoom, and bungee finale."}\n```',
    "Recreate the Dam level from GoldenEye"
  );
  assert.equal(parsed.expanded, true);
  assert.equal(parsed.stages.length, 1);
  assert.equal(parsed.title, "GoldenEye 007 — Dam");
  assert.match(parsed.brief, /sniper watchtower/);

  assert.equal(parseExpandedSpecJson('{"expand":false,"title":"","brief":""}', "short").expanded, false);
  assert.equal(parseExpandedSpecJson("not valid json", "fallback").expanded, false);

  // Verify 450s socket idle timeout, recalibrated reasoning breaker, & HUD stage strip wiring
  const sessionSrc = fs.readFileSync(path.join(repoRoot, "engine/session.ts"), "utf-8");
  assert.match(sessionSrc, /timeoutMs:\s*450_000/, "Live mutations must allow 450s socket idle tolerance");
  assert.match(sessionSrc, /const stageReasoningCap: number \| undefined = undefined;/, "Foundational passes must not abort mid-thought with an arbitrary client reasoning cutoff");
  assert.match(sessionSrc, /useLightReasoning \? \{ reasoningEffort: "low" as const \} : \{\}/, "Dependent Stage 2+ and >=90% quick tweaks must run fast low reasoning");
  assert.match(sessionSrc, /type:\s*"stage_done"/, "Session must emit stage_done after each progressive stage");
  const hudJs = buildHudScript("world");
  assert.match(hudJs, /stage-strip/, "HUD must render progressive stage chips");
  assert.match(hudJs, /stage_done/, "HUD must handle stage_done live updates");
  assert.match(hudJs, /reasoning_progress/, "HUD must display live redacted reasoning token progress");

  // Zero KV cache bust when toggling Auto-Spec
  const cfg = loadTornusConfig(repoRoot);
  const session = new TornusSession(cfg, packWrappedAppContext(path.join(repoRoot, "examples/demo-app")));
  const hash0 = session.getStatus().prefixHash;
  assert.equal(session.getStatus().autoSpec, true);
  assert.equal(session.setAutoSpec(false).autoSpec, false);
  assert.equal(session.getStatus().prefixHash, hash0, "Toggling Auto-Spec must NEVER bust Turn-1 KV cache");
  assert.equal(session.setAutoSpec(true).autoSpec, true);
});

test("SavantClient tracks redacted delta.reasoning=null tokens and trips runaway-reasoning circuit breaker cleanly", async () => {
  const srv = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    // Emit 12 redacted SubQ reasoning chunks (delta.reasoning: null) without any content token
    for (let i = 0; i < 12; i++) {
      res.write(`data: ${JSON.stringify({ id: "cmpl_test", choices: [{ index: 0, delta: { reasoning: null }, finish_reason: null }] })}\n\n`);
    }
    res.write(`data: [DONE]\n\n`);
    res.end();
  });

  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const port = (srv.address() as { port: number }).port;
  try {
    const client = new SavantClient({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "test-key",
      savantModel: "subq-savant-1.4",
      snapModel: "subq-snap-1.3",
      reasoningEffort: "low",
      maxTokens: 1024,
      targetMaxContextTokens: 100_000,
    });

    const phases: string[] = [];
    const counts: number[] = [];
    await assert.rejects(
      () =>
        client.chatStream([{ role: "user", content: "test" }], {
          maxReasoningTokens: 5,
          callbacks: {
            onPhase: (p) => phases.push(p),
            onReasoningProgress: (n) => counts.push(n),
          },
        }),
      (err: unknown) =>
        err instanceof SavantApiError && err.code === "reasoning_budget_exceeded"
    );
    assert.ok(phases.includes("reasoning"), "Must transition to 'reasoning' phase on redacted delta.reasoning=null chunks");
    assert.ok(counts.length >= 1 && counts[0] === 1, `Expected live reasoning counter progress, got ${counts}`);
  } finally {
    srv.close();
  }
});

test("startProxyWrapServer injects HUD HTML, serves Tornus APIs, parses proxy manifests, and handles Vite ?query imports", async () => {
  const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-proxy-wrap-"));
  const upstream = http.createServer((req, res) => {
    if (req.url === "/app.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      res.end("console.log('upstream app');");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><body><div id='root'>Upstream App</div></body></html>");
  });

  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const upPort = (upstream.address() as { port: number }).port;

  let proxySrv: Awaited<ReturnType<typeof startProxyWrapServer>> | null = null;
  try {
    fs.writeFileSync(
      path.join(tmpApp, "tornus.json"),
      JSON.stringify(
        {
          name: "proxy-test-app",
          mode: "wrap",
          defaultTier: "systems",
          layers: {
            layer0_exclude: ["node_modules/**"],
            layer1_frozen: ["tornus.json", "src/icon.svg"],
            layer2b_systems: [],
            layer2a_content: ["src/**"],
          },
          adapter: {
            type: "proxy",
            targetUrl: `http://127.0.0.1:${upPort}`,
            devEnv: { VITE_APP_ENABLE_ESLINT: "false" },
          },
        },
        null,
        2
      ),
      "utf-8"
    );
    fs.mkdirSync(path.join(tmpApp, "src"), { recursive: true });
    fs.writeFileSync(path.join(tmpApp, "src/icon.svg"), "<svg></svg>", "utf-8");
    fs.writeFileSync(path.join(tmpApp, "src/main.ts"), "export const x = 1;\n", "utf-8");

    const loaded = loadManifest(tmpApp);
    assert.equal(loaded?.adapter?.type, "proxy");
    assert.equal(loaded?.adapter?.devEnv?.VITE_APP_ENABLE_ESLINT, "false");

    // Verify Vite ?react query imports pass relative import validation cleanly
    const patchRes = await applyMutationPlan(
      tmpApp,
      "",
      {
        summary: "Import SVG with Vite ?react suffix",
        spokenReply: "Imported icon.",
        operations: [
          {
            op: "create",
            path: "src/App.tsx",
            content: "import Icon from './icon.svg?react';\nexport const App = () => Icon;\n",
          },
        ],
      },
      { manifest: loaded, activeTier: "systems" }
    );
    assert.deepEqual(patchRes.filesChanged, ["src/App.tsx"]);

    proxySrv = await startProxyWrapServer({
      port: 0,
      repoRoot,
      targetDir: tmpApp,
      proxyUrl: `http://127.0.0.1:${upPort}`,
    });

    const htmlResp = await fetch(`${proxySrv.url}`);
    const html = await htmlResp.text();
    assert.equal(htmlResp.status, 200);
    assert.match(html, /Upstream App/, "Proxy must forward upstream HTML");
    assert.match(html, /\/@tornus\/hud\.js/, "Proxy must inject Tornus Shadow-DOM HUD script");

    const hudResp = await fetch(`${proxySrv.url}@tornus/hud.js`);
    assert.equal(hudResp.status, 200);
    assert.match(await hudResp.text(), /collectLiveSnapshot/);

    const stResp = await fetch(`${proxySrv.url}api/tornus/status`);
    const stJson = (await stResp.json()) as { mode: string; manifestName: string };
    assert.equal(stResp.status, 200);
    assert.equal(stJson.mode, "wrap");
    assert.equal(stJson.manifestName, "proxy-test-app");

    const jsResp = await fetch(`${proxySrv.url}app.js`);
    assert.match(await jsResp.text(), /upstream app/);
  } finally {
    if (proxySrv) await proxySrv.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    fs.rmSync(tmpApp, { recursive: true, force: true });
  }
});

test("Pre-commit TypeScript semantic verifier resolves newly staged multi-file subdirectories in memory", async () => {
  const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-vdir-ts-"));
  try {
    fs.writeFileSync(
      path.join(tmpApp, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ESNext",
            module: "ESNext",
            moduleResolution: "bundler",
            strict: true,
            noEmit: true,
            skipLibCheck: true,
          },
          include: ["src"],
        },
        null,
        2
      ),
      "utf-8"
    );
    fs.mkdirSync(path.join(tmpApp, "src"), { recursive: true });
    fs.writeFileSync(path.join(tmpApp, "src/main.ts"), "export const boot = () => 1;\n", "utf-8");

    const applied = await applyMutationPlan(tmpApp, "src/", {
      summary: "Create multi-file nested feature folder",
      spokenReply: "Added nested module.",
      operations: [
        {
          op: "create",
          path: "src/features/FabricLab/sim.ts",
          content: "export function stepCloth(x: number): number { return x * 0.99; }\n",
        },
        {
          op: "create",
          path: "src/features/FabricLab/index.ts",
          content: "export { stepCloth } from './sim';\n",
        },
        {
          op: "replace",
          path: "src/main.ts",
          search: "export const boot = () => 1;",
          replace: "import { stepCloth } from './features/FabricLab';\nexport const boot = () => stepCloth(10);",
        },
      ],
    });
    assert.equal(applied.filesChanged.length, 3);
    assert.ok(fs.existsSync(path.join(tmpApp, "src/features/FabricLab/sim.ts")));
  } finally {
    fs.rmSync(tmpApp, { recursive: true, force: true });
  }
});

test("First-class NOOP parser, Co-Creation Fork parser, Shadow-DOM keyboard isolation, editable voice, and Plan Review HUD compile cleanly", () => {
  // 1. <<<NOOP>>> and clean SUMMARY/SPOKEN zero-file replies parse cleanly
  const noopExplicit = parseMutationPlan("SUMMARY: No changes needed.\nSPOKEN: Nothing changed.\n<<<NOOP>>>");
  assert.equal(noopExplicit.operations.length, 0);
  assert.equal(noopExplicit.spokenReply, "Nothing changed.");

  const noopImplicit = parseMutationPlan("SUMMARY: Canceled by user.\nSPOKEN: Okay, left everything untouched.");
  assert.equal(noopImplicit.operations.length, 0);

  // Failing control: truncated CREATE block must still throw (never silently become a NOOP!)
  assert.throws(
    () =>
      parseMutationPlan(
        "SUMMARY: Half file\nSPOKEN: Oops\n<<<CREATE world/src/modules/broken.ts>>>\nexport const x = 1;"
      ),
    /Truncated CREATE block|Could not parse/i
  );

  // 2. Co-Creation structured JSON parser + plain-text fallback
  const cc = parseCoCreationReply(
    '```json\n{"reply":"We can pull concrete PBR textures from Poly Haven.","choices":["Dark concrete","Weathered stone"],"assetQuery":"concrete","assetKind":"texture","readyToBuildPrompt":"Build the concrete dam wall using polyhaven/texture:concrete_wall_008","memoryNote":"Prefer dark minimalist panels"}\n```'
  );
  assert.match(cc.reply, /Poly Haven/);
  assert.deepEqual(cc.choices, ["Dark concrete", "Weathered stone"]);
  assert.deepEqual(cc.assetQuery, { query: "concrete", kind: "texture" });
  assert.match(cc.readyToBuildPrompt ?? "", /concrete_wall_008/);
  assert.equal(cc.memoryNote, "Prefer dark minimalist panels");

  const ccFallback = parseCoCreationReply("Plain conversational answer with no JSON.");
  assert.equal(ccFallback.reply, "Plain conversational answer with no JSON.");
  assert.deepEqual(ccFallback.choices, []);

  // 3. HUD compiles cleanly in both modes and contains keyboard isolation, non-auto-submit mic, Co-Creation, and Plan Review
  for (const mode of ["world", "wrap"] as const) {
    const js = buildHudScript(mode);
    assert.doesNotThrow(() => new Function(js), `HUD script (${mode}) must compile cleanly`);
    assert.match(js, /ISOLATED_EVENTS/, "HUD must isolate Shadow-DOM keyboard events from host hotkeys");
    assert.match(js, /ev\.stopPropagation\(\)/, "HUD must stop keyboard event bubbling on shadow/host");
    assert.match(js, /clear-input-btn/, "HUD must expose inline input clear button");
    assert.match(js, /\/api\/tornus\/discuss/, "HUD must wire Co-Creation Fork endpoint");
    assert.match(js, /\/api\/tornus\/plan/, "HUD must wire interactive Stage-Plan Review endpoint");
    assert.match(js, /Review\/edit your prompt/, "Stopping mic must allow editing rather than auto-submitting");
  }

  // 4. Co-Creation state operations never bust Turn-1 prefix hash
  const cfg = loadTornusConfig(repoRoot);
  const packed = packWrappedAppContext(path.join(repoRoot, "examples/demo-app"));
  const sess = new TornusSession(cfg, packed);
  const hashBefore = sess.getStatus().prefixHash;
  assert.equal(sess.getCoCreationState().rebasedOnTurn, 0);
  assert.deepEqual(sess.clearCoCreation().turns, []);
  assert.equal(sess.getStatus().prefixHash, hashBefore);
});

test("Self-repair line context snippets, permanent Build-from-chat handoff, Stage Plan USER OVERRIDE, and Co-Creation carry-over", async () => {
  // 1. formatLineContext pinpoints exact line with >>> marker and surrounding lines
  const sampleSrc = [
    "export function computeImpact(mass: number, vel: number) {",
    "  const ke = 0.5 * mass * vel * vel;",
    "  const pen = Math.sqrt(ke);",
    "  return pen);",
    "}",
  ].join("\n");
  const ctxSnippet = formatLineContext(sampleSrc, 4, 2);
  assert.match(ctxSnippet, /Context around line 4:/);
  assert.match(ctxSnippet, />>>\s+4 \|   return pen\);/);
  assert.match(ctxSnippet, /\s+2 \|   const ke = 0\.5/);
  assert.equal(formatLineContext(sampleSrc, 0, 2), "", "Invalid line number returns empty string");

  // Live pre-commit validation failure on stray ')' must surface numbered line context for surgical self-repair
  const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-line-ctx-"));
  try {
    fs.mkdirSync(path.join(tmpApp, "src"), { recursive: true });
    await assert.rejects(
      () =>
        applyMutationPlan(tmpApp, "src/", {
          summary: "Broken syntax test",
          spokenReply: "Broken.",
          operations: [
            {
              op: "create",
              path: "src/projectiles.ts",
              content: sampleSrc,
            },
          ],
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.match(msg, /Syntax\/compile error in src\/projectiles\.ts/);
        assert.match(msg, /Context around line 4:/);
        assert.match(msg, />>>\s+4 \|   return pen\);/);
        return true;
      }
    );
  } finally {
    fs.rmSync(tmpApp, { recursive: true, force: true });
  }

  // 2. HUD exposes permanent Build-from-chat button + USER OVERRIDE propagation into every stage brief
  for (const mode of ["world", "wrap"] as const) {
    const js = buildHudScript(mode);
    assert.doesNotThrow(() => new Function(js), `HUD script (${mode}) must compile cleanly with escaped newline`);
    assert.match(js, /chat-build-from-chat-btn/, "HUD must expose permanent Build-from-chat header button");
    assert.match(js, /Build from chat →/, "HUD must label permanent Build-from-chat button clearly");
    assert.match(js, /USER OVERRIDE \(takes precedence over stage defaults above\):/, "Plan Review extraNote must inject USER OVERRIDE into every stage brief");
  }

  // 3. TornusSession automatically carries Co-Creation memory + recent turns into Build/Plan handoff
  const cfg = loadTornusConfig(repoRoot);
  const packed = packWrappedAppContext(path.join(repoRoot, "examples/demo-app"));
  const sess = new TornusSession(cfg, packed);
  const priv = sess as unknown as {
    coCreationMemory: string[];
    coCreationTurns: Array<{ role: "user" | "assistant"; content: string; readyToBuildPrompt?: string }>;
    buildCoCreationHandoffBlock: () => string;
    augmentInstructionWithCoCreation: (instruction: string) => string;
  };
  assert.equal(priv.buildCoCreationHandoffBlock(), "");
  assert.equal(priv.augmentInstructionWithCoCreation("Add a button"), "Add a button");

  priv.coCreationMemory.push("Use realistic ballistic profiles (9mm, 5.56mm, .308)");
  priv.coCreationTurns.push(
    { role: "user", content: "Can we make drawn shapes act as armor plates?" },
    {
      role: "assistant",
      content: "Yes, each shape gets material thickness and kinetic energy shatter rules.",
      readyToBuildPrompt: "Add BallisticsLab with realistic calibers and shattering plates",
    }
  );
  const block = priv.buildCoCreationHandoffBlock();
  assert.match(block, /CO-CREATION CONTEXT/);
  assert.match(block, /realistic ballistic profiles/);
  assert.match(block, /armor plates/);

  const augmented = priv.augmentInstructionWithCoCreation("build what we discussed");
  assert.match(augmented, /\[Co-Creation context:/);
  assert.match(augmented, /Add BallisticsLab with realistic calibers/);
});

test("Staged Prefix Fusion (SPxF) manifest schema, byte-0 bank framing, standby/active toggle, and multi-donut HUD compile cleanly", () => {
  // 1. tornus.json declares standby SPxF banks cleanly
  const worldManifest = loadManifest(repoRoot);
  assert.ok(worldManifest?.spxf && worldManifest.spxf.banks.length >= 2, "tornus.json must expose standby SPxF banks");

  // 2. Byte-0 [SPXF_BANK=... SLOT=frozen EPOCH=1] framing + Structural Capability Card in SpecialistBrain
  const cfg = loadTornusConfig(repoRoot);
  const bankA = new SpecialistBrain(cfg, [path.join(repoRoot, "examples/python-tui")], {
    id: "tui_specs",
    label: "TUI Specs",
  });
  const stA = bankA.getStatus();
  assert.equal(stA.bankId, "tui_specs");
  assert.equal(stA.slotType, "frozen");
  assert.equal(stA.epoch, 1);
  assert.equal(stA.keepwarmHalted, false);
  const sysMsg = (bankA as unknown as { messages: Array<{ content: string }> }).messages[0].content;
  assert.ok(sysMsg.startsWith("[SPXF_BANK=tui_specs SLOT=frozen EPOCH=1]"), "Frozen bank must start at byte 0 with SPxF bank frame");
  const corpusMsg = (bankA as unknown as { messages: Array<{ content: string }> }).messages[1].content;
  assert.match(corpusMsg, /=== STRUCTURAL CAPABILITY CARD ===/);

  // 3. Standby mode vs Active toggle on KvCacheFabric + TornusSession (zero prefix hash bust)
  const specs = KvCacheFabric.parseSpecs(
    ["python-tui=examples/python-tui", "demo-kanban=examples/demo-app"],
    repoRoot
  );
  const fabric = new KvCacheFabric(cfg, specs, { active: false });
  const packed = packWrappedAppContext(path.join(repoRoot, "examples/demo-app"));
  const sess = new TornusSession(cfg, packed, { cacheFabric: fabric });
  const hash0 = sess.getStatus().prefixHash;
  assert.equal(sess.getStatus().fabric?.active, false, "Standby SPxF starts inactive until clicked");
  assert.equal(sess.getStatus().hotContextTokens, packed.estTokens, "Hot context equals Brain A while SPxF is standby");

  sess.setSpxfActive(true);
  assert.equal(sess.getStatus().fabric?.active, true);
  assert.equal(sess.getStatus().prefixHash, hash0, "Toggling SPxF must never bust Brain A Turn-1 prefix hash");
  sess.setSpxfActive(false);
  assert.equal(sess.getStatus().fabric?.active, false);

  // 4. HUD exposes exact SPxF button label, multi-donut Staged Context Set panel, and SSE streaming endpoint
  for (const mode of ["world", "wrap"] as const) {
    const js = buildHudScript(mode);
    assert.doesNotThrow(() => new Function(js), `HUD script (${mode}) with SPxF must compile cleanly`);
    assert.match(js, />SPxF<\/button>/, "HUD button must use exact SPxF capitalization");
    assert.match(js, /Staged Prefix Fusion \(SPxF\)/, "HUD panel must use settled Staged Prefix Fusion (SPxF) taxonomy");
    assert.match(js, /Staged Context Set/, "HUD panel must use settled Staged Context Set capability term");
    assert.match(js, /\/api\/tornus\/spxf\/prime-stream/, "HUD must wire live SPxF SSE multi-donut prime stream");
    assert.match(js, /mutable-tail/, "HUD donuts must distinguish mutable-tail vs frozen prefix banks");
    assert.match(js, /makePanelDraggable\(spxfCard, spxfHdr\)/, "SPxF panel must be freely draggable");
    assert.match(js, /makePanelDraggable\(drawer, drawerHdr\)/, "Layers drawer must be freely draggable");
    assert.match(js, /makePanelDraggable\(chatCard, chatHdr\)/, "Co-Creation chat panel must be freely draggable");
    assert.match(js, /stacked-above-progress/, "SPxF card must stack cleanly above progress card when not dragged");
    assert.match(js, /Consulting…/, "SPxF panel must highlight whichever frozen bank Snap is actively consulting");
    assert.match(js, /fusing SpecialistBrief from/, "Reasoning status line must honestly attribute Brain A + consulted SPxF bank");
    assert.doesNotMatch(js, /KV Cache Fabric|Context Pool/, "HUD must not display retired pre-audit naming");
  }

  // 5. Independent disjoint frozen-bank keep-warm is decoupled from Brain A's busy lock & guarded during priming
  const sessionSrc = fs.readFileSync(path.join(repoRoot, "engine/session.ts"), "utf-8");
  assert.match(
    sessionSrc,
    /Disjoint frozen SPxF prefix banks are independent of Brain A's busy lock/,
    "Auto keep-warm must keep disjoint frozen SPxF banks alive even while Brain A is busy"
  );
  assert.match(
    sessionSrc,
    /this\.cacheFabric\?\.isPriming\(\)/,
    "Background keep-warm timer must yield while primeAll owns the TPM pacer"
  );

  // 6. In-flight TPM token reservation immediately counts against the rolling 60s ceiling and settles cleanly
  const tpmFabric = new KvCacheFabric(cfg, specs, { persistTpmLedger: false });
  assert.equal(tpmFabric.getStatus(0).tpmLimitTokensPerMin, 4_000_000, "Conservative default must respect SubQ's 4.0M ITPM floor");
  const rsv = tpmFabric.reserveInFlightTokens(2_100_000);
  assert.equal(tpmFabric.getRolling60sInputTokens(), 2_100_000);
  assert.equal(tpmFabric.canFitInTpmBudget(2_100_000, 0.88), false, "Two 2.1M banks must never overlap inside 60s window");
  rsv.settle(2_200_000);
  assert.equal(tpmFabric.getRolling60sInputTokens(), 2_200_000);
});

test("Roadmap Items 1-3: PreBuildGrounding intent/reference/asset formatting, reversible replaceStarterScene, and Plan Review grounding HUD", () => {
  // 1. Explicit scene intent detection & safeguards
  assert.equal(
    detectExplicitSceneIntent("Recreate the Dam level from GoldenEye 007 faithfully", "world")?.intent,
    "replace_world"
  );
  assert.equal(
    detectExplicitSceneIntent("Keep the courtyard and add a marble fountain next to the orb", "world")?.intent,
    "additive"
  );

  // Explicit user additive override beats LLM replace_world suggestion and drops unrequested HDRI sky overwrite
  const probeOverride = parseGroundingProbeJson(
    '{"sceneIntent":"replace_world","sceneIntentReason":"Big build","fidelityChecklist":["Tunnel approach overlooking guard post","Three spillway towers across dam crest"],"referenceQueries":[{"topic":"GoldenEye 007","focus":"Dam mission layout"},{"topic":"Contra Dam","focus":"height and spillway"},{"topic":"Third ignored","focus":"x"}],"assetQueries":[{"query":"concrete","kind":"texture","purpose":"dam wall"},{"query":"overcast mountain","kind":"hdri","purpose":"sky"},{"query":"metal barrel","kind":"model","purpose":"guard post"}]}',
    "Keep the courtyard and add a small dam diorama next to the orb",
    "world"
  );
  assert.equal(probeOverride.sceneIntent, "additive", "Explicit user additive phrase must override replace_world");
  assert.equal(probeOverride.referenceQueries.length, 3, "Reference queries must cap cleanly at 3 (allowing multi-wiki coverage)");
  assert.equal(probeOverride.assetQueries.length, 2, "Unrequested HDRI must be stripped on additive prompts without sky request");
  assert.equal(probeOverride.assetQueries.some((q) => q.kind === "hdri"), false);
  assert.equal(probeOverride.fidelityChecklist.length, 2);

  // Full-world replacement preserves HDRI sky + fidelity checklist
  const probeReplace = parseGroundingProbeJson(
    '{"sceneIntent":"replace_world","sceneIntentReason":"Full recreation","fidelityChecklist":["Start at tunnel overlook","Spillway towers and bungee platform"],"referenceQueries":[{"topic":"GoldenEye 007","focus":"Dam mission"}],"assetQueries":[{"query":"concrete","kind":"texture","purpose":"dam wall"},{"query":"overcast mountain","kind":"hdri","purpose":"moody mountain sky"}]}',
    "Recreate the Dam level from GoldenEye 007 faithfully",
    "world"
  );
  assert.equal(probeReplace.sceneIntent, "replace_world");
  assert.equal(probeReplace.assetQueries.some((q) => q.kind === "hdri"), true, "replace_world prompts must retain HDRI sky assets");

  // Wrap mode normalizes replace_world -> replace_feature and restricts non-3D wrap asset kinds
  const wrapProbe = parseGroundingProbeJson(
    '{"sceneIntent":"replace_world","sceneIntentReason":"Redesign","referenceQueries":[{"topic":"Solar System","focus":"planet diameters and orbital periods"}],"assetQueries":[{"query":"Saturn NASA","kind":"image","purpose":"planet card"},{"query":"space sky","kind":"hdri","purpose":"bg"}]}',
    "Add an authentic Solar System scale board with real planet photos",
    "wrap"
  );
  assert.equal(wrapProbe.sceneIntent, "replace_feature");
  assert.equal(wrapProbe.assetQueries.length, 1, "Non-3D wrap prompts must filter out 3D-only HDRI queries");
  assert.equal(wrapProbe.assetQueries[0].kind, "image");

  // 2. Grounding formatters for Expander & Executor (World vs Wrap)
  const worldBundle: PreBuildGroundingBundle = {
    sceneIntent: "replace_world",
    sceneIntentReason: "Full GoldenEye Dam level recreation.",
    references: [
      {
        topic: "GoldenEye 007 Dam",
        focus: "level layout and progression",
        title: "GoldenEye 007 (1997 video game)",
        sourceUrl: "https://en.wikipedia.org/wiki/GoldenEye_007_(1997_video_game)",
        summary: "Opening mission takes place at the Byelomorye Dam.",
        blueprint: "[Gameplay] Starts in the tunnel approach overlooking the guard post, road, watchtowers, three spillway towers, and bungee jump platform.",
        keyFacts: ["Starts in the mountain tunnel approach."],
        cached: false,
      },
    ],
    assets: [
      {
        id: "concrete_wall_008",
        name: "Concrete Wall 008",
        kind: "texture",
        provider: "polyhaven",
        purpose: "dam wall",
        license: "CC0 1.0",
        attribution: "Poly Haven (CC0)",
        urls: { diffuse: "/api/tornus/assets/files/polyhaven/texture/concrete_wall_008/1k/diffuse.jpg" },
        cached: true,
      },
      {
        id: "overcast_soil_puresky",
        name: "Overcast Soil PureSky",
        kind: "hdri",
        provider: "polyhaven",
        purpose: "moody mountain sky",
        license: "CC0 1.0",
        attribution: "Poly Haven (CC0)",
        urls: { hdri: "/api/tornus/assets/files/polyhaven/hdri/overcast_soil_puresky/1k/overcast.hdr" },
        cached: true,
      },
    ],
    elapsedMs: 1200,
    estimatedUsd: 0.0002,
  };
  const expText = formatGroundingForExpander(worldBundle, "world");
  assert.match(expText, /SCENE_INTENT: replace_world/);
  assert.match(expText, /concrete_wall_008/);
  assert.match(expText, /Byelomorye Dam|tunnel approach/);

  const execWorld = formatGroundingForExecutor(worldBundle, "world");
  assert.match(execWorld, /scope\.replaceStarterScene/);
  assert.match(execWorld, /runtime\.assets\.loadPBRMaterial\("concrete_wall_008"/);
  assert.match(execWorld, /runtime\.assets\.loadHDRI\("overcast_soil_puresky"/);

  const execWrap = formatGroundingForExecutor(
    {
      ...worldBundle,
      sceneIntent: "additive",
      assets: [
        {
          id: "abc123",
          name: "Saturn NASA",
          kind: "image",
          provider: "wikimedia",
          purpose: "planet card",
          license: "Public domain",
          attribution: "NASA",
          urls: { image: "/api/tornus/assets/files/wikimedia/image/abc123.jpg" },
          cached: true,
        },
      ],
    },
    "wrap"
  );
  assert.doesNotMatch(execWrap, /replaceStarterScene/);
  assert.match(execWrap, /\/api\/tornus\/assets\/files\/wikimedia\/image\/abc123\.jpg/);

  // 3. Layer-1 reversible starter-scene replacement & HDRI skyDome handoff are wired cleanly
  const coreSrc = fs.readFileSync(path.join(repoRoot, "world/src/runtime/core.ts"), "utf-8");
  assert.match(coreSrc, /replaceStarterScene:/, "Layer-1 core must implement scope.replaceStarterScene()");
  assert.match(coreSrc, /syncStarterSceneState/, "Layer-1 core must restore starter courtyard & physics on Undo");
  assert.match(coreSrc, /activeWalkRadius/, "Layer-1 core must expand walk bounds cleanly during full-scene replacement");

  const envSrc = fs.readFileSync(path.join(repoRoot, "world/src/modules/environment.ts"), "utf-8");
  assert.match(envSrc, /starterSceneReplaced/, "environment.ts must respect starterSceneReplaced on every frame");

  const assetClientSrc = fs.readFileSync(path.join(repoRoot, "world/src/runtime/assetClient.ts"), "utf-8");
  assert.match(assetClientSrc, /resolveQueryOrId/, "assetClient must resolve exact pre-fetched Poly Haven IDs cleanly");
  assert.match(assetClientSrc, /__tornusCustomHdriBg/, "loadHDRI(setBackground:true) must hide and restore starter_sky_dome");

  // 4. Plan Review HUD compiles with Scene Mode toggle + Grounding preview strip
  for (const mode of ["world", "wrap"] as const) {
    const js = buildHudScript(mode);
    assert.doesNotThrow(() => new Function(js), `HUD script (${mode}) with Grounding UI must compile cleanly`);
    assert.match(js, /plan-scene-mode-btn/, "Plan Review must expose 1-click Replace Starter vs Additive toggle");
    assert.match(js, /plan-grounding/, "Plan Review must display Pre-Build Grounding blueprints and pre-fetched assets");
    assert.match(js, /evt\.type === "grounding"/, "HUD SSE handler must surface live grounding summary");
    assert.match(js, /function startDonut\(/, "HUD must define startDonut");
    assert.match(js, /function finishDonut\(/, "HUD must define finishDonut");
    assert.doesNotMatch(js, /\b(startProgress|finishProgress)\s*\(/, "HUD must not call undefined startProgress/finishProgress helpers");
  }
});

test("Multi-Wiki Blueprints (StrategyWiki/Fandom SSRF allowlist), Pixel Visual Palette Directives, and Layer-1 Articulated Humanoid Rig", () => {
  // 1. SSRF-safe MediaWiki host resolver allows StrategyWiki/Fandom/wiki.gg and rejects arbitrary/local hosts
  assert.equal(resolveAllowedWikiHost("strategywiki.org").apiUrl, "https://strategywiki.org/w/api.php");
  assert.equal(resolveAllowedWikiHost("goldeneye.fandom.com").apiUrl, "https://goldeneye.fandom.com/api.php");
  assert.equal(resolveAllowedWikiHost("zelda.wiki.gg").apiUrl, "https://zelda.wiki.gg/api.php");
  assert.equal(resolveAllowedWikiHost("127.0.0.1:8080").host, "en.wikipedia.org");
  assert.equal(resolveAllowedWikiHost("evil.example.com").host, "en.wikipedia.org");

  // 2. Deterministic palette merger classifies dark moody scenes and injects dark lighting/tint directives
  const moody = mergePaletteSamples([
    {
      bands: { sky: [58, 82, 117], horizon: [28, 43, 67], structure: [49, 50, 52], ground: [42, 40, 39] },
      meanLuminance: 0.21,
    },
  ]);
  assert.ok(moody);
  assert.equal(moody.mood, "dark_moody");
  assert.equal(moody.skyTop, "#3a5275");
  assert.equal(moody.structureLower, "#313234");

  const execMoody = formatGroundingForExecutor(
    {
      sceneIntent: "replace_world",
      sceneIntentReason: "Full moody level recreation",
      visualPalette: moody,
      references: [],
      assets: [
        {
          id: "overcast_sky",
          name: "Overcast Sky",
          kind: "hdri",
          provider: "polyhaven",
          purpose: "sky",
          license: "CC0 1.0",
          attribution: "Poly Haven",
          urls: { hdri: "/api/tornus/assets/files/polyhaven/hdri/overcast_sky/1k/overcast.hdr" },
          cached: true,
        },
        {
          id: "concrete",
          name: "Concrete",
          kind: "texture",
          provider: "polyhaven",
          purpose: "dam wall",
          license: "CC0 1.0",
          attribution: "Poly Haven",
          urls: { diffuse: "/api/tornus/assets/files/polyhaven/texture/concrete/1k/diffuse.jpg" },
          cached: true,
        },
      ],
      elapsedMs: 500,
      estimatedUsd: 0.0002,
    },
    "world"
  );
  assert.match(execMoody, /MEASURED REFERENCE VISUAL PALETTE/);
  assert.match(execMoody, /setBackground: false/);
  assert.match(execMoody, /createCloudySkyDome/);
  assert.match(execMoody, /color: "#717378"/);
  assert.match(execMoody, /runtime\.createHumanoid/);
  assert.match(execMoody, /runtime\.createFirstPersonWeapon/);

  // 3. Layer-1 articulated humanoid & first-person weapon rig wired cleanly into runtime core + camera in scene
  const coreSrc = fs.readFileSync(path.join(repoRoot, "world/src/runtime/core.ts"), "utf-8");
  assert.match(coreSrc, /this\.scene\.add\(this\.camera\)/, "Camera must be added to scene so first-person viewmodels render");
  assert.match(coreSrc, /createHumanoid\(/, "TornusCore must expose runtime.createHumanoid");
  assert.match(coreSrc, /createFirstPersonWeapon\(/, "TornusCore must expose runtime.createFirstPersonWeapon");

  const humSrc = fs.readFileSync(path.join(repoRoot, "world/src/runtime/humanoid.ts"), "utf-8");
  assert.match(humSrc, /export function createHumanoid\(/);
  assert.match(humSrc, /export function createFirstPersonWeapon\(/);
  assert.match(humSrc, /ushanka/);
  assert.match(humSrc, /silenced_pistol/);
});

test("SPxF Prefix-Bank Hardening: Stage-1 zero-cost local index ranking, STATUS: ABSTAIN filter, start-time consult TPM reservation, and deadline keep-warm", () => {
  const cfg = loadTornusConfig(repoRoot);
  const fabric = new KvCacheFabric(
    cfg,
    [
      { id: "audio_dsp", label: "Tone Audio DSP", paths: [path.join(repoRoot, "world/src/runtime/audio.ts")] },
      { id: "humanoid_rig", label: "Humanoid Kinematics", paths: [path.join(repoRoot, "world/src/runtime/humanoid.ts")] },
    ],
    { active: true, persistTpmLedger: false }
  );

  // 1. Stage-1 zero-cost local index ranks the matching frozen bank first in <1ms
  const rankedAudio = fabric.rankBanksByLocalIndex("Use audio tone synth voice hooks");
  assert.equal(rankedAudio[0].bankId, "audio_dsp");
  assert.ok(rankedAudio[0].score > rankedAudio[1].score);

  const rankedRig = fabric.rankBanksByLocalIndex("Animate humanoid gait kinematics");
  assert.equal(rankedRig[0].bankId, "humanoid_rig");
  assert.ok(rankedRig[0].score > rankedRig[1].score);

  // Symbol-aware Stage-1 index matches declared identifiers even when the filename isn't mentioned
  const rankedSymbol = fabric.rankBanksByLocalIndex("Call createHumanoidHandle or HumanoidOptions");
  assert.equal(rankedSymbol[0].bankId, "humanoid_rig");
  assert.ok(rankedSymbol[0].score > 0);

  // 2. Specialist protocol enforces Evidence-Bearing Candidate Packets, low-reasoning fast consults, STATUS: ABSTAIN & dispatch TPM reservation
  const specSrc = fs.readFileSync(path.join(repoRoot, "engine/specialist.ts"), "utf-8");
  assert.match(specSrc, /STATUS: ABSTAIN/);
  assert.match(specSrc, /CANDIDATE_EVIDENCE/);
  assert.match(specSrc, /EXCERPT:/);
  assert.match(specSrc, /indexedSymbolTokens/);
  assert.match(specSrc, /maxTokens:\s*8192/);
  assert.match(specSrc, /reasoningEffort:\s*"low"/);

  const fabSrc = fs.readFileSync(path.join(repoRoot, "engine/cacheFabric.ts"), "utf-8");
  assert.match(fabSrc, /deadlineHorizonMs/, "Deadline-driven keep-warm must schedule by remaining TTL horizon");
  assert.match(fabSrc, /const docFreq = new Map/, "Stage-1 local ranking must apply cross-bank IDF specificity across attached banks");
  assert.match(fabSrc, /const reservation = this\.reserveInFlightTokens\(estTok\)/, "consult() must reserve ITPM at dispatch start");

  const sessSrc = fs.readFileSync(path.join(repoRoot, "engine/session.ts"), "utf-8");
  assert.match(sessSrc, /if \(!specRes\.abstained\)/, "Session must filter STATUS: ABSTAIN replies cleanly");
  assert.match(sessSrc, /phase:\s*"specialist_abstain"/, "Session must emit specialist_abstain so HUD clears abstained bank attribution");
  assert.match(sessSrc, /verification_rule:/, "Session must frame SPxF packets as unverified candidate evidence for skeptical coordinator check");
  assert.match(sessSrc, /candidate_evidence:/, "Session must pass candidate_evidence rather than blindly trusting verified_facts");
  assert.match(sessSrc, /pinnedSpecialistBriefs/, "Session must pin accepted specialist briefs across follow-up turns");
});

test("Layer-1 full-genre 2D takeover (suspendOtherModules + hideWebGLCanvas), unarmed talk mode, auto-expanding HUD, and additive palette guard", () => {
  const coreSrc = fs.readFileSync(path.join(repoRoot, "world/src/runtime/core.ts"), "utf-8");
  assert.match(coreSrc, /suspendOtherModules/, "core.ts must support suspendOtherModules on full-genre takeovers");
  assert.match(coreSrc, /hideWebGLCanvas/, "core.ts must support hideWebGLCanvas for pure 2D canvas takeovers");
  assert.match(coreSrc, /isEventInsideTornusHud/, "core.ts must forward 2D takeover pointer events while ignoring Tornus HUD");
  assert.match(coreSrc, /setActiveCamera\(/, "core.ts must expose setActiveCamera for orthographic/custom cameras");

  const humSrc = fs.readFileSync(path.join(repoRoot, "world/src/runtime/humanoid.ts"), "utf-8");
  assert.match(humSrc, /\| "talk"/, "humanoid.ts must expose unarmed conversational talk animation mode");
  assert.match(humSrc, /weaponKind !== "none" && \(mode === "aim"/, "unarmed NPCs must not raise combat aiming poses");

  const hudSrc = fs.readFileSync(path.join(repoRoot, "engine/hudInject.ts"), "utf-8");
  assert.match(hudSrc, /<textarea id="prompt-input"/, "HUD prompt dock must use an auto-expanding textarea");
  assert.match(hudSrc, /--prompt-extra-h/, "HUD must offset bottom bars dynamically when prompt expands");

  // Additive grounding must NOT emit sky/wall VISUAL PALETTE DIRECTIVE from portrait photos
  const additiveBundle = {
    sceneIntent: "additive" as const,
    sceneIntentReason: "adding character to existing courtyard",
    fidelityChecklist: ["Abraham Lincoln"],
    references: [{ topic: "Abraham Lincoln", focus: "biography", title: "Abraham Lincoln", sourceUrl: "https://en.wikipedia.org/wiki/Abraham_Lincoln", summary: "16th President", keyFacts: [], blueprint: "16th President", cached: true }],
    assets: [],
    referenceImages: [],
    visualPalette: {
      mood: "neutral" as const,
      meanLuminance: 0.39,
      skyTop: "#6d6b69",
      horizonMid: "#6a6866",
      structureLower: "#656361",
      groundBottom: "#4f4d4b",
      sampledImages: 3,
    },
    elapsedMs: 120,
    estimatedUsd: 0,
  };
  const plannerTxt = formatGroundingForExpander(additiveBundle, "world");
  const execTxt = formatGroundingForExecutor(additiveBundle, "world");
  assert.doesNotMatch(plannerTxt, /MEASURED REFERENCE VISUAL PALETTE/, "Additive planner grounding must not inject sky/wall palette override");
  assert.doesNotMatch(execTxt, /LIGHTING DIRECTIVE/, "Additive executor grounding must not inject sky/wall lighting directive");
  assert.match(execTxt, /ADDITIVE SCENE RULE/, "Additive executor grounding must preserve existing scene");
});

test("Live Scene Inventory & Single-Viewport Visual Render Contract flow into PreBuildGrounder and IntentExpander", () => {
  const hudSrc = fs.readFileSync(path.join(repoRoot, "engine/hudInject.ts"), "utf-8");
  assert.match(hudSrc, /body:\s*JSON\.stringify\(\{\s*instruction:\s*clean,\s*liveState:\s*collectLiveSnapshot\(\)\s*\}\)/, "/api/tornus/plan must send liveState snapshot");

  const viteSrc = fs.readFileSync(path.join(repoRoot, "engine/vitePlugin.ts"), "utf-8");
  assert.match(viteSrc, /session\.planStages\(String\(body\.instruction \?\? ""\), ac\.signal, body\.liveState\)/, "vitePlugin must forward liveState to planStages");

  const expSrc = fs.readFileSync(path.join(repoRoot, "engine/intentExpander.ts"), "utf-8");
  assert.match(expSrc, /EXPLICIT USER TRIGGERS & NON-DESTRUCTIVE UX/, "IntentExpander must plan explicit buttons/toggles instead of invisible gesture hijacks");
  assert.match(expSrc, /LIVE STATE & CONTINUITY/, "IntentExpander must preserve live features/entities across app/scene conversions");
  assert.match(expSrc, /SHARED VIEWPORT \/ VISUAL RENDER CONTRACT/, "IntentExpander must require multi-stage elements to render onto active surface");
  assert.match(expSrc, /LIVE_SCENE_INVENTORY/, "IntentExpander must pass LIVE_SCENE_INVENTORY");

  const sessSrc = fs.readFileSync(path.join(repoRoot, "engine/session.ts"), "utf-8");
  assert.match(sessSrc, /getLiveMalleableModules\(\)/, "Session must include live session-created modules beyond Turn-1 snapshot");
  assert.match(sessSrc, /formatLiveInventorySummary\(liveState\)/, "Session must summarize mounted modules and visible entities for planner & grounder");
  assert.match(sessSrc, /SINGLE-VIEWPORT RENDER RULE/, "Executor prompt must enforce drawing Stage 2-3 sprites onto Stage 1's 2D canvas");
});

test("Multi-stage mutations survive Vite full-page reloads via explicit /api/tornus/cancel and /api/tornus/mutate/stream re-attach", () => {
  const viteSrc = fs.readFileSync(path.join(repoRoot, "engine/vitePlugin.ts"), "utf-8");
  assert.match(viteSrc, /pathname === "\/api\/tornus\/cancel"/, "vitePlugin must expose explicit POST /api/tornus/cancel");
  assert.match(viteSrc, /pathname === "\/api\/tornus\/mutate\/stream"/, "vitePlugin must expose GET /api/tornus/mutate/stream for post-reload re-attach");
  assert.match(viteSrc, /mutationInFlight:\s*Boolean\(activeMutation\?\.running\)/, "status must advertise in-flight multi-stage builds");

  const hudSrc = fs.readFileSync(path.join(repoRoot, "engine/hudInject.ts"), "utf-8");
  assert.match(hudSrc, /snap\.mutationInFlight && !busy/, "HUD must automatically re-attach after Vite page reload");
  assert.match(hudSrc, /fetch\("\/api\/tornus\/cancel"/, "Cancel button must abort server-side multi-stage build explicitly");
});

test("Universal Post-HMR Visual Sanity Self-Heal, pre-unload toast suppression, and static Canvas self-blit guard", () => {
  const badCode = `
    const world = document.createElement("canvas");
    const wctx = world.getContext("2d")!;
    wctx.clearRect(0, 0, world.width, world.height);
    wctx.drawImage(world, 0, 0, world.width, world.height);
  `;
  const badErrs = detectCanvasSelfBlitErrors("demo/view.ts", badCode);
  assert.equal(badErrs.length, 1, "Must catch clearRect + drawImage(sameCanvas) self-blit bug");
  assert.match(badErrs[0], /Canvas self-blit bug/);

  const goodCode = `
    const world = document.createElement("canvas");
    const bgCanvas = document.createElement("canvas");
    const wctx = world.getContext("2d")!;
    wctx.clearRect(0, 0, world.width, world.height);
    wctx.drawImage(bgCanvas, 0, 0, world.width, world.height);
  `;
  assert.equal(detectCanvasSelfBlitErrors("demo/view.ts", goodCode).length, 0);

  const hudSrc = fs.readFileSync(path.join(repoRoot, "engine/hudInject.ts"), "utf-8");
  assert.match(hudSrc, /function probePostHmrVisualSanity\(\)/, "HUD must include Post-HMR Visual Sanity Probe");
  assert.match(hudSrc, /Post-HMR visual sanity self-heal:/, "Visual probe must trigger autonomous self-heal on flat monochrome viewports");
  assert.match(hudSrc, /window\.addEventListener\("beforeunload"/, "HUD must suppress transient error toasts during Vite page reloads");
  assert.match(hudSrc, /!\(body && body\.isAutoHeal\)/, "Re-attach GET stream (body=null) must not throw on body.isAutoHeal");

  const sessSrc = fs.readFileSync(path.join(repoRoot, "engine/session.ts"), "utf-8");
  assert.match(sessSrc, /NEVER fake live conversation with static hardcoded dialogue arrays/);
  assert.match(sessSrc, /END-TO-END STATE-FLOW & STUB-REMOVAL CONTRACT/, "Stage 2/3 must enforce tracing input->state->consumer and removing Stage-1 placeholder guards");
});

test("Wrap-mode missed-HMR delivery sync, HMR-safe loops rule, live-bounds invariant, and valid generated HUD JS", () => {
  const worldHud = buildHudScript("world");
  const wrapHud = buildHudScript("wrap");

  // Both generated browser HUD bundles must parse cleanly as valid JavaScript
  assert.doesNotThrow(() => new Function(worldHud), "world HUD script must parse as valid JS");
  assert.doesNotThrow(() => new Function(wrapHud), "wrap HUD script must parse as valid JS");

  // Missed-HMR check must only activate in wrap mode and inspect HMR resource fetches + undo
  assert.match(wrapHud, /function armWrapHmrDeliveryCheck\(/);
  assert.match(wrapHud, /if \("wrap" !== "wrap"\) return;/);
  assert.match(worldHud, /if \("world" !== "wrap"\) return;/);
  assert.match(wrapHud, /tornus_wrap_hmr_synced/);
  assert.match(wrapHud, /canvases:\s*canvasesInfo/, "HUD live snapshot must expose host canvas z-index stack");
  assert.match(wrapHud, /bufW:\s*el\.width/, "HUD live canvas snapshot must expose backing-buffer dimensions alongside CSS size");
  assert.match(wrapHud, /function clampHiDpiCanvasBlowout\(\)/, "HUD must include <1ms HiDPI <canvas> replaced-element CSS blowout guard");
  assert.match(worldHud, /function liftDockOccludedUi\(\)/, "HUD must include <1ms Tornus bottom-dock occlusion lift guard in world and wrap modes");
  assert.match(wrapHud, /function setProgressMicroPhase\(/, "HUD must use honest phase-driven progress trail + orbiting thinking ring on mutations");
  assert.match(worldHud, /tornusDonutOrbit/, "HUD must animate continuous orbiting sweep during open-ended thinking instead of stalling at 85%");
  assert.match(worldHud, /phase-step err/, "HUD phase trail must mark the active failed step red instead of green on error");
  assert.match(wrapHud, /function toggleVoiceDictation\(/, "HUD must provide shared voice dictation across all input fields");
  assert.match(wrapHud, /id="plan-notes-mic-btn"/, "Plan Review notes input must include a microphone dictation button");
  assert.match(worldHud, /id="chat-mic-btn"/, "Co-Creation chat panel must include its own input and microphone dictation button");
  assert.match(worldHud, /stageMicBtn/, "Each Stage Plan Review editable stage must include a microphone dictation button");
  assert.match(wrapHud, /is occluded behind the host app's opaque <canvas>/, "Visual sanity probe must detect and auto-heal occluded overlay canvases");
  assert.match(wrapHud, /inherited pointer-events: none from an overlay wrapper/, "Visual sanity probe must detect dead interactive grab targets inheriting pointer-events: none");
  assert.match(wrapHud, /MODE !== "wrap" && el\.id !== "controls-hint"/, "Wrap mode must not emit phantom top-right Tornus bar overlap warnings");

  const sessSrc = fs.readFileSync(path.join(repoRoot, "engine/session.ts"), "utf-8");
  assert.match(sessSrc, /Upcoming stages \(substrate context ONLY/, "Stage 1 must receive 1-line read-only roadmap preview to pick the right foundational substrate");
  assert.match(sessSrc, /const useLightReasoning = isDependentStage \|\| highConfQuickTweak \|\| highConfCompactSingle;/, "Asymmetric reasoning must run Stage 1 deep and Stage 2+ / >=90% quick_tweak / compact single_feature light");
  assert.match(sessSrc, /STATE-PRESERVING HOT-RELOAD CONTRACT:/, "Non-browser HttpHostAdapter runtimes must use the runtime-agnostic state-preserving hot-reload system prompt");
  assert.match(sessSrc, /const stageMaxTokens = useLightReasoning \? 32_768 : 48_000;/, "Foundational Stage 1 must retain full 48K output headroom");
  assert.match(sessSrc, /const stageReasoningCap: number \| undefined = undefined;/, "Foundational Stage 1 must not abort mid-thought with an arbitrary client reasoning cutoff");
  assert.match(sessSrc, /SNAP_CASCADE_CONFIDENCE_THRESHOLD/, "Session must enforce 90% Snap cascade confidence gate");
  assert.match(sessSrc, /dom\.canvases/, "Wrap system prompt must direct Savant to inspect dom.canvases z-index stack");

  // Calibrated >=90% Snap cascade tests (live fallback=false)
  assert.equal(SNAP_CASCADE_CONFIDENCE_THRESHOLD, 0.9);
  const lowConfTweak = { ...heuristicRoute({ instruction: "Make cloth", hasSpecialist: false }), fallback: false, scope: "quick_tweak" as const, scopeConfidence: 0.78, surface: "content_2a" as const, surfaceConfidence: 0.8 };
  const highConfTweak = { ...lowConfTweak, scopeConfidence: 0.94 };
  const lowConfHud = { ...lowConfTweak, scope: "single_feature" as const, surface: "hud_ui" as const, surfaceConfidence: 0.78 };
  const highConfHud = { ...lowConfHud, surfaceConfidence: 0.95 };
  assert.equal(shouldExpandIntent({ instruction: "Let me turn rectangles into hanging fabric", enabled: true, snapRoute: lowConfTweak }), true, "Live Snap quick_tweak <90% must escalate to Savant planner");
  assert.equal(shouldExpandIntent({ instruction: "Change the orb color to gold", enabled: true, snapRoute: highConfTweak }), false, "Live Snap quick_tweak >=90% must take fast-path");
  assert.equal(shouldExpandIntent({ instruction: "Move the fabric panel to the right", enabled: true, snapRoute: lowConfHud }), true, "Live Snap hud_ui <90% must escalate to Savant");
  assert.equal(shouldExpandIntent({ instruction: "Move Tornus HUD bar to top", enabled: true, snapRoute: highConfHud }), false, "Live Snap hud_ui >=90% must take HUD fast-path");
  assert.match(sessSrc, /Tornus docks at the bottom, NOT the top-right/, "Wrap system prompt must not warn about a phantom top-right Tornus bar");
  assert.match(sessSrc, /live simulated\/dynamic geometry/, "Wrap system prompt must require dynamic bounds for collision & hit-testing");
  assert.match(sessSrc, /CONTINUOUS SOLID-SURFACE COLLISIONS:/, "Wrap system prompt must require swept segment-crossing checks, approach-side normals, and solid closed shapes");
  assert.match(sessSrc, /HOST TOOL RESPECT & NARROW-PHASE HIT-TESTING:/, "Wrap system prompt must respect host active drawing tools and require narrow-phase grab radius checks");
  assert.match(sessSrc, /PERSISTENT KEYED LIFECYCLE:/, "Wrap system prompt must persist converted items across deselection");
  assert.match(sessSrc, /TOPOLOGY-SYNCED PHYSICS & RENDERING:/, "Wrap system prompt must sever auxiliary constraints across rips, keep detached fragments visible, and gate rendering on live connectivity");
  assert.match(sessSrc, /CSS replaced element where `position: absolute; inset: 0` alone renders at `dpr×` CSS size/, "Wrap system prompt must require explicit CSS width/height on HiDPI overlay canvases");
  assert.match(sessSrc, /HUMAN-CALIBRATED DEFAULTS & EXPERIENTIAL CRAFT:/, "Wrap system prompt must calibrate experiential realism and default interaction feel");
  assert.match(sessSrc, /CROSS-STAGE RENDER & TOPOLOGY AUDIT:/, "Stage 2/3 wrap handoff must audit earlier render passes when adding tearing/splitting/toggles");
  assert.match(sessSrc, /7\. HMR-SAFE LOOPS, EFFECTS & LIVE INSTANCES:/, "Wrap system prompt must require ref-dispatched loops and HMR-safe live instances across Fast Refresh");
  assert.match(sessSrc, /Object\.setPrototypeOf/, "Wrap HMR rule must prevent stale ES6 class prototypes on existing useRef instances across follow-up edits");
  assert.match(sessSrc, /VIEWPORT-PROPORTIONAL 2D FRAMING & PLAYER AGENCY:/, "World prompt must scale 2D views proportionally to viewport and never auto-wander the player avatar");
  assert.match(sessSrc, /real movement\/state actuators/, "World prompt must map Snap behavioral choices to real movement/state actuators");
  assert.match(sessSrc, /phase:\s*"verifying"/, "Session must emit verifying phase before atomic patch + tsc verification");
  assert.match(sessSrc, /const priorAnchorMismatch =/, "Repair pass 2 must fall back to full CREATE after an anchor mismatch");
  assert.match(sessSrc, /8\. NATIVE HOST UI & NON-OVERLAPPING PLACEMENT:/, "Wrap system prompt must match host theme and avoid private host form widgets");

  const expSrc = fs.readFileSync(path.join(repoRoot, "engine/intentExpander.ts"), "utf-8");
  assert.match(expSrc, /Default to 1 clean stage for focused single-layer mechanics/, "IntentExpander must default single-layer behavioral requests to 1 stage without inventing unrequested Stage 2 panels");
  assert.match(expSrc, /DEPENDENCY-ORDERED ENGINE-FIRST STAGING/, "IntentExpander must stage foundational live engine + core interaction in Stage 1 instead of a static facade");
  assert.match(expSrc, /DIRECT ON-OBJECT MANIPULATION:/, "IntentExpander must plan direct on-surface grabbing rather than isolated handle dots");
  assert.match(expSrc, /PERSISTENT OBJECT LIFECYCLE & EXPERIENTIAL CRAFT:/, "Wrap IntentExpander must plan persistent converted items and toggleable diagnostic overlays");
  assert.match(expSrc, /NATIVE HOST UI & HUMAN-CALIBRATED FEEL:/, "Wrap IntentExpander must plan native-themed, non-overlapping UI with intuitive default feel");
  assert.doesNotMatch(wrapHud, /use dark glass panel/, "Wrap plan placeholder must not nudge dark-glass styling onto light host apps");

  const groundSrc = fs.readFileSync(path.join(repoRoot, "engine/preBuildGrounding.ts"), "utf-8");
  assert.match(groundSrc, /EXPERIENTIAL & LIFECYCLE INTENT ANCHORS/, "Wrap PreBuildGrounder must always forward experiential/lifecycle intent anchors");

  // macOS + Node >= 22 dev server env must preload fsWatchCompat.cjs so legacy fsevents@2.3.x does not freeze HMR
  const macNode24 = buildDevServerEnv({}, {}, "darwin", "v24.20.0");
  assert.match(String(macNode24.NODE_OPTIONS || ""), /fsWatchCompat\.cjs/, "macOS Node 24 must preload fsWatchCompat.cjs");
  assert.equal(macNode24.CHOKIDAR_USEPOLLING, "false");
  const linuxNode24 = buildDevServerEnv({}, {}, "linux", "v24.20.0");
  assert.doesNotMatch(String(linuxNode24.NODE_OPTIONS || ""), /fsWatchCompat\.cjs/, "Linux must not preload macOS shim");
  const optOut = buildDevServerEnv({ TORNUS_KEEP_FSEVENTS: "1" }, {}, "darwin", "v24.20.0");
  assert.doesNotMatch(String(optOut.NODE_OPTIONS || ""), /fsWatchCompat\.cjs/, "TORNUS_KEEP_FSEVENTS=1 must opt out cleanly");
});

test("Runtime Dynamic SPxF Bank Mounting, GIS Format Ingestion (.geojson/.gpx) & Dataset Streamer", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-dyn-spxf-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "index.html"), "<html><body><div id='app'></div></body></html>", "utf-8");
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "gis-demo" }), "utf-8");
    fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "src/app.ts"), "export const site = 'Caernarfon';\n", "utf-8");

    const geoDir = path.join(tmpDir, "gis-geo");
    const gpxDir = path.join(tmpDir, "gis-gpx");
    fs.mkdirSync(geoDir, { recursive: true });
    fs.mkdirSync(gpxDir, { recursive: true });
    const sampleGeojson = JSON.stringify({
      type: "FeatureCollection",
      name: "segontium_mithraeum_survey",
      features: [
        {
          type: "Feature",
          properties: { id: "segontium_mithraeum", name: "Segontium Mithraeum Sanctuary", bngRef: "SH 4844 6260" },
          geometry: { type: "Point", coordinates: [248440, 362600] },
        },
      ],
    });
    const sampleGpx = `<?xml version="1.0"?><gpx version="1.1"><trk><name>Dinorwig Slate Corridor</name><trkseg><trkpt lat="53.138" lon="-4.277"><ele>3.5</ele></trkpt></trkseg></trk></gpx>`;
    fs.writeFileSync(path.join(geoDir, "mithraeum.geojson"), sampleGeojson, "utf-8");
    fs.writeFileSync(path.join(gpxDir, "dinorwig.gpx"), sampleGpx, "utf-8");

    // 1. KvCacheFabric dynamic addBank / removeBank + GIS Stage-1 local index routing
    const cfg = loadTornusConfig(repoRoot);
    const fabric = new KvCacheFabric(cfg, [], { active: false, persistTpmLedger: false });
    assert.equal(fabric.hasBanks(), false);

    const b1 = fabric.addBank({ id: "roman_gis", label: "Roman Mithraeum GeoJSON", paths: [geoDir] });
    const b2 = fabric.addBank({ id: "slate_gpx", label: "Dinorwig Slate GPX", paths: [gpxDir] });
    const bDup = fabric.addBank({ id: "roman_gis", label: "Duplicate ID Check", paths: [geoDir] });
    assert.equal(b1.id, "roman_gis");
    assert.equal(b1.status.totalFiles, 1, ".geojson must be ingested by SpecialistBrain");
    assert.equal(b2.status.totalFiles, 1, ".gpx must be ingested by SpecialistBrain");
    assert.notEqual(bDup.id, "roman_gis", "Duplicate bank ID must auto-suffix cleanly");
    assert.equal(fabric.removeBank(bDup.id), true);

    const rankedMithraeum = fabric.rankBanksByLocalIndex("Spawn the Segontium Mithraeum sanctuary at SH 4844 6260");
    assert.equal(rankedMithraeum[0]?.bankId, "roman_gis", "GIS feature names inside .geojson must route Stage-1 IDF to the GeoJSON bank");
    const rankedSlate = fabric.rankBanksByLocalIndex("Animate the Dinorwig Slate Corridor route");
    assert.equal(rankedSlate[0]?.bankId, "slate_gpx", "GPX <name> tags must route Stage-1 IDF to the GPX bank");

    // 2. End-to-end HTTP runtime test: POST /api/tornus/spxf/banks/add + GET /api/tornus/datasets/ + traversal guard + DELETE
    const runtime = createTornusHttpRuntime({ mode: "wrap", repoRoot, targetDir: tmpDir });
    assert.equal(runtime.session.getStatus().fabric, null, "Fabric starts null when zero banks attached");

    const invokeHttp = async (method: string, url: string, body?: unknown): Promise<{ status: number; headers: Record<string, string>; text: string }> => {
      const payload = body !== undefined ? Buffer.from(JSON.stringify(body), "utf-8") : null;
      async function* bodyIter() {
        if (payload) yield payload;
      }
      const req = Object.assign(bodyIter(), { method, url, headers: {} }) as unknown as IncomingMessage;
      const stream = new PassThrough();
      const chunks: Buffer[] = [];
      stream.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      const headers: Record<string, string> = {};
      const done = new Promise<void>((r) => stream.on("finish", r));
      const res = Object.assign(stream, {
        statusCode: 200,
        setHeader(k: string, v: string) { headers[k.toLowerCase()] = String(v); },
      }) as unknown as ServerResponse;
      const handled = await runtime.handleHttpRequest(req, res);
      assert.equal(handled, true, `Route ${method} ${url} should be handled`);
      await done;
      return { status: res.statusCode, headers, text: Buffer.concat(chunks).toString("utf-8") };
    };

    const addRes = await invokeHttp("POST", "/api/tornus/spxf/banks/add", {
      label: "Dropped Roman Survey",
      files: [{ name: "segontium-watchtowers.geojson", content: sampleGeojson }],
      autoPrime: false,
    });
    assert.equal(addRes.status, 200);
    const addJson = JSON.parse(addRes.text);
    assert.equal(addJson.ok, true);
    assert.equal(addJson.bank.id, "dropped_roman_survey");
    assert.equal(addJson.datasetUrls[0], "/api/tornus/datasets/dropped_roman_survey/segontium-watchtowers.geojson");
    assert.equal(runtime.session.getStatus().fabric?.specialistBanksCount, 1);

    const listRes = await invokeHttp("GET", "/api/tornus/datasets/");
    assert.equal(listRes.status, 200);
    const listJson = JSON.parse(listRes.text);
    assert.equal(listJson.datasets.length, 1);
    assert.equal(listJson.datasets[0].files[0].name, "segontium-watchtowers.geojson");

    const fileRes = await invokeHttp("GET", "/api/tornus/datasets/dropped_roman_survey/segontium-watchtowers.geojson");
    assert.equal(fileRes.status, 200);
    assert.match(fileRes.headers["content-type"] || "", /geo\+json/);
    assert.equal(JSON.parse(fileRes.text).name, "segontium_mithraeum_survey");

    const travRes = await invokeHttp("GET", "/api/tornus/datasets/..%2f..%2fetc/passwd");
    assert.equal(travRes.status, 400, "Dataset streamer must reject path traversal attempts");

    const delRes = await invokeHttp("DELETE", "/api/tornus/spxf/banks/dropped_roman_survey");
    assert.equal(delRes.status, 200);
    assert.equal(runtime.session.getStatus().fabric, null, "Deleting last bank returns fabric cleanly to null");

    // 3. HUD script includes dropzone & dynamic mount endpoint
    const wrapHud = buildHudScript("wrap");
    assert.match(wrapHud, /spxf-dropzone/, "Wrap HUD must render dynamic SPxF GIS dataset dropzone");
    assert.match(wrapHud, /\/api\/tornus\/spxf\/banks\/add/, "Wrap HUD must post dropped datasets to /api/tornus/spxf/banks/add");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Generalizable AAA Capabilities Contract, AmbientCG/Pack Bridge, GeoTerrain & Built-in Playbooks", async () => {
  const repoRoot = path.resolve(process.cwd());
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-aaa-caps-"));
  try {
    // 1. Auto-inference + explicit tornus.json capabilities contract + built-in tornus://playbooks/ bank mounting
    fs.mkdirSync(path.join(tmpDir, "src", "shaders"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "src", "shaders", "main.wgsl"), "@fragment fn fs() {}", "utf-8");
    fs.writeFileSync(
      path.join(tmpDir, "tornus.json"),
      JSON.stringify({
        name: "webgpu-demo",
        mode: "wrap",
        defaultTier: "systems",
        capabilities: {
          renderer: "webgpu-custom",
          pbrTextures: true,
          gltfModels: true,
          gpuInstancing: true,
          foliageScatter: true,
          realTerrainDem: true,
          assetApiHint: "Use loadPbrPack('/api/tornus/assets/pack') and registerGltfProp().",
        },
        layers: {
          layer0_exclude: [],
          layer1_frozen: ["tornus.json"],
          layer2b_systems: ["src/shaders/**"],
          layer2a_content: ["src/**"],
        },
        spxf: {
          banks: [
            {
              id: "aaa_playbook",
              label: "WebGPU AAA PBR/glTF Playbook",
              paths: ["tornus://playbooks/webgpu-aaa-pbr-gltf"],
            },
          ],
        },
      }),
      "utf-8"
    );

    const manifest = loadManifest(tmpDir);
    assert.ok(manifest?.capabilities);
    assert.equal(manifest.capabilities?.renderer, "webgpu-custom");
    assert.equal(manifest.capabilities?.pbrTextures, true);
    assert.equal(manifest.capabilities?.gltfModels, true);

    const resolvedCaps = resolveAppCapabilities(tmpDir, "wrap", manifest);
    assert.equal(resolvedCaps.gpuInstancing, true);
    assert.equal(resolvedCaps.foliageScatter, true);

    // Non-manifest WebGPU repo still auto-infers renderer="webgpu-custom" with pbrTextures=false
    const autoCaps = resolveAppCapabilities(tmpDir, "wrap", null);
    assert.equal(autoCaps.renderer, "webgpu-custom");
    assert.equal(autoCaps.pbrTextures, false);

    // 2. Capability-aware executor grounding emits multi-map PBR URLs + glTF URLs + assetApiHint in wrap mode
    const fakeBundle: PreBuildGroundingBundle = {
      sceneIntent: "additive",
      sceneIntentReason: "Add medieval ship & stone texture",
      references: [],
      assets: [
        {
          id: "castle_brick_02_white",
          name: "Castle Brick 02 White",
          kind: "texture",
          provider: "polyhaven",
          purpose: "Castle limestone masonry",
          license: "CC0 1.0",
          attribution: "Poly Haven",
          urls: {
            diffuse: "/api/tornus/assets/files/polyhaven/texture/castle_brick_02_white/1k/diffuse.jpg",
            normal: "/api/tornus/assets/files/polyhaven/texture/castle_brick_02_white/1k/normal.jpg",
            roughness: "/api/tornus/assets/files/polyhaven/texture/castle_brick_02_white/1k/roughness.jpg",
          },
          cached: true,
        },
        {
          id: "dutch_ship_medium",
          name: "Dutch Ship Medium",
          kind: "model",
          provider: "polyhaven",
          purpose: "Moored historical vessel",
          license: "CC0 1.0",
          attribution: "Poly Haven",
          urls: { gltf: "/api/tornus/assets/files/polyhaven/model/dutch_ship_medium/1k/dutch_ship_medium.gltf" },
          cached: true,
        },
      ],
      elapsedMs: 12,
      estimatedUsd: 0,
    };
    const formatted = formatGroundingForExecutor(fakeBundle, "wrap", resolvedCaps);
    assert.match(formatted, /WRAPPED 3D ENGINE CAPABILITIES/);
    assert.match(formatted, /loadPbrPack\('\/api\/tornus\/assets\/pack'\)/);
    assert.match(formatted, /normal="\/api\/tornus\/assets\/files\/polyhaven\/texture\/castle_brick_02_white\/1k\/normal\.jpg"/);
    assert.match(formatted, /3D GLTF MODEL/);

    // 3. AssetBridge AmbientCG provider + allowlist + pure-Node ZIP extractor
    const bridge = new AssetBridge(tmpDir);
    const providers = bridge.getProviders().map((p) => p.id);
    assert.ok(providers.includes("ambientcg"), "AssetBridge must expose AmbientCG CC0 provider");
    assert.doesNotThrow(() => assertAllowedUpstreamUrl("https://ambientcg.com/api/v2/full_json?q=grass"));
    assert.doesNotThrow(() => assertAllowedUpstreamUrl("https://acg-download.struffelproductions.com/file/AmbientCG/Grass005_1K-JPG.zip"));
    assert.throws(() => extractZipEntries(Buffer.from("not-a-zip")), /Invalid ZIP/);

    // 4. GeoPipeline Web Mercator tile math for global DEM
    const tile = latLonToMercatorTile(53.1393, -4.2768, 13);
    assert.equal(Math.floor(tile.x), 3998);
    assert.equal(Math.floor(tile.y), 2663);

    // 5. HTTP runtime exposes capabilities in /status, mounts built-in tornus://playbooks/ bank, and validates /assets/pack & /geo/terrain
    const runtime = createTornusHttpRuntime({ mode: "wrap", repoRoot, targetDir: tmpDir });
    const invokeHttp = async (method: string, url: string, body?: unknown): Promise<{ status: number; text: string }> => {
      const payload = body !== undefined ? Buffer.from(JSON.stringify(body), "utf-8") : null;
      async function* bodyIter() {
        if (payload) yield payload;
      }
      const req = Object.assign(bodyIter(), { method, url, headers: {} }) as unknown as IncomingMessage;
      const stream = new PassThrough();
      const chunks: Buffer[] = [];
      stream.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      const done = new Promise<void>((r) => stream.on("finish", r));
      const res = Object.assign(stream, { statusCode: 200, setHeader() {} }) as unknown as ServerResponse;
      await runtime.handleHttpRequest(req, res);
      await done;
      return { status: res.statusCode, text: Buffer.concat(chunks).toString("utf-8") };
    };

    const stRes = await invokeHttp("GET", "/api/tornus/status");
    assert.equal(stRes.status, 200);
    const stJson = JSON.parse(stRes.text);
    assert.equal(stJson.capabilities.pbrTextures, true);
    assert.equal(stJson.fabric.specialistBanksCount, 1, "tornus://playbooks/webgpu-aaa-pbr-gltf must resolve & mount as a standby SPxF bank");
    assert.equal(stJson.fabric.banks[0].id, "aaa_playbook");

    const badPack = await invokeHttp("POST", "/api/tornus/assets/pack", { items: [] });
    assert.equal(badPack.status, 400);

    const badTerrain = await invokeHttp("GET", "/api/tornus/geo/terrain?lat=abc&lon=-4.2");
    assert.equal(badTerrain.status, 400);

    // 6. Open satellite imagery manifest + tile bounds validation + true-polygon vectors validation
    const imgRes = await invokeHttp("GET", "/api/tornus/geo/imagery?lat=53.1393&lon=-4.2768&sizeM=2048&zoom=14");
    assert.equal(imgRes.status, 200);
    const imgJson = JSON.parse(imgRes.text);
    assert.equal(imgJson.provider, "sentinel2");
    assert.equal(imgJson.zoom, 14);
    assert.ok(imgJson.tiles.length > 0 && imgJson.tiles[0].url.startsWith("/api/tornus/geo/tile?provider=sentinel2"));
    assert.ok(imgJson.bounds.maxLat > imgJson.bounds.minLat && imgJson.bounds.maxLon > imgJson.bounds.minLon);

    const badTile = await invokeHttp("GET", "/api/tornus/geo/tile?provider=sentinel2&z=99&x=0&y=0");
    assert.equal(badTile.status, 400);

    const badVec = await invokeHttp("GET", "/api/tornus/geo/vectors?lat=nan&lon=-4.2");
    assert.equal(badVec.status, 400);

    const earthRes = await invokeHttp("GET", "/api/tornus/geo/earth?zoom=3");
    assert.equal(earthRes.status, 200);
    const earthJson = JSON.parse(earthRes.text);
    assert.equal(earthJson.zoom, 3);
    assert.equal(earthJson.totalTiles, 64);
    assert.match(earthJson.imageryTileTemplate, /\/api\/tornus\/geo\/tile\?provider=bluemarble/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("UrbanLayout spatial conflict resolver eliminates overlapping buildings, respects exclusions/roads, and classifies party vs street walls", () => {
  const rect = (x0: number, y0: number, x1: number, y1: number): Array<[number, number]> => [
    [x0, y0], [x1, y0], [x1, y1], [x0, y1],
  ];
  const report = resolveUrbanLayout(
    [
      // Two clean adjacent terraced houses sharing a flush party wall at x=10, facing a road at y=-6!
      { id: "osm_house_1", priority: 2, pts: rect(0, 0, 10, 8) },
      { id: "osm_house_2", priority: 2, pts: rect(10, 0, 20, 8) },
      // Overlapping MVT terrace polygon covering both houses -> MUST be dropped!
      { id: "mvt_dup_terrace", priority: 1, pts: rect(-1, -0.5, 21, 8.5) },
      // House colliding with hero Castle exclusion zone -> MUST be dropped!
      { id: "bad_in_castle", priority: 2, pts: rect(52, 52, 60, 60) },
      // Corrupt building sitting right on top of the road carriageway -> MUST be dropped!
      { id: "bad_on_road", priority: 2, pts: rect(5, -9, 13, -3) },
      // Clean detached cottage across the street (y=-18..-11) -> MUST survive!
      { id: "osm_cottage", priority: 2, pts: rect(2, -18, 10, -11) },
    ],
    [{ pts: [[-10, -6], [30, -6]], widthM: 7.0, isStreet: true }],
    [{ pts: rect(45, 45, 70, 70), marginM: 1.5 }]
  );

  const ids = report.buildings.map((b) => b.id);
  assert.deepEqual(ids.sort(), ["osm_cottage", "osm_house_1", "osm_house_2"]);
  assert.equal(report.stats.droppedOverlap, 1);
  assert.equal(report.stats.droppedExclusion, 1);
  assert.equal(report.stats.droppedOnRoad, 1);

  const h1 = report.buildings.find((b) => b.id === "osm_house_1")!;
  const h2 = report.buildings.find((b) => b.id === "osm_house_2")!;
  // CCW rect(0,0,10,8): edge 0 = bottom (y=0, faces road at y=-6 -> street), edge 1 = right (x=10 -> party wall!)
  assert.equal(h1.edgeRoles[0], "street", "South wall facing road must be tagged street");
  assert.equal(h1.edgeRoles[1], "party", "Shared wall against adjacent terraced house must be tagged party");
  // CCW rect(10,0,20,8): edge 0 = bottom (street), edge 3 = left (x=10 -> party wall!)
  assert.equal(h2.edgeRoles[0], "street");
  assert.equal(h2.edgeRoles[3], "party");
});

test("Standalone single-file WebGPU HTML exporter bundles world + gzipped assets strictly under 12 MB and wires HUD control", async () => {
  const full = await exportStandaloneWorldHtml({
    repoRoot,
    defaultScenario: "courtyard",
  });
  assert.ok(full.byteLength < STANDALONE_HTML_HARD_LIMIT_BYTES, "Exported HTML must stay strictly under 12 MB");
  assert.ok(full.jsBytes > 500_000, "Bundled ESM must include Three.js r188 WebGPU + TSL + physics + audio");
  assert.match(full.html, /<!doctype html>/i);
  assert.match(full.html, /id="tornus-standalone-assets"/);
  assert.match(full.html, /id="world-canvas"/);

  // Verify inline <script type="module"> contains zero premature </script closers
  const modMatch = full.html.match(/<script type="module">([\s\S]*?)<\/script>\s*<\/body>/i);
  assert.ok(modMatch && modMatch[1].length > 500_000, "Inline module script must be intact until closing </body>");
  assert.doesNotMatch(modMatch![1], /<\/script/i, "Inline JS must escape any literal </script sequences");

  // Tight cap control (3.0 MB): exporter must enforce custom maxBytes by trimming large asset packs
  const tightCap = 3 * 1024 * 1024;
  const compact = await exportStandaloneWorldHtml({
    repoRoot,
    defaultScenario: "dam",
    maxBytes: tightCap,
  });
  assert.equal(compact.defaultScenario, "dam");
  assert.ok(compact.byteLength <= tightCap, `Tight maxBytes (${tightCap}) must be respected (got ${compact.byteLength})`);

  // HUD exposes Export HTML button visible in world mode and hidden in wrap mode
  const worldHud = buildHudScript("world");
  const wrapHud = buildHudScript("wrap");
  assert.match(worldHud, /id="export-html-btn" class="btn-sm" style=""/);
  assert.match(wrapHud, /id="export-html-btn" class="btn-sm" style="display:none;"/);
});

test("Painted Worlds stylized PBR provider enforces SSRF controls, NormalDX->GL flip, ORM unpacking, and two-way art-direction style gating", () => {
  // 1. SSRF allowlist + failing controls for Hugging Face & static Space hosts
  assert.equal(
    assertAllowedUpstreamUrl("https://huggingface.co/datasets/KennethFal/PaintedWorlds-Materials/raw/main/catalog.csv").hostname,
    "huggingface.co"
  );
  assert.equal(
    assertAllowedUpstreamUrl("https://us.aws.cdn.hf.co/xet-bridge-us/pack/PW_032-Unreal-5.9.zip").hostname,
    "us.aws.cdn.hf.co"
  );
  assert.equal(
    assertAllowedUpstreamUrl("https://kennethfal-painted-worlds.static.hf.space/thumbs/PW_032.jpg").hostname,
    "kennethfal-painted-worlds.static.hf.space"
  );
  // Failing controls: arbitrary *.hf.space user subdomains and http:// must be rejected
  assert.throws(
    () => assertAllowedUpstreamUrl("https://untrusted-user-evil.static.hf.space/payload.zip"),
    /allowlist/i
  );
  assert.throws(
    () => assertAllowedUpstreamUrl("http://huggingface.co/datasets/KennethFal/PaintedWorlds-Materials/raw/main/catalog.csv"),
    /must use https/i
  );

  // 2. Provider registration, catalog.csv parser, ID normalization & clean vs _effect scoring
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-paintedworlds-test-"));
  try {
    const bridge = new AssetBridge(tmpDir);
    const pwProv = bridge.getProviders().find((p) => p.id === "paintedworlds");
    assert.ok(pwProv, "AssetBridge must register paintedworlds provider");
    assert.equal(pwProv!.license, "Apache-2.0");

    assert.deepEqual(parsePaintedWorldsAssetId("PW_032"), {
      baseId: "PW_032",
      useEffect: false,
      canonicalId: "PW_032",
    });
    assert.deepEqual(parsePaintedWorldsAssetId("#PW_032"), {
      baseId: "PW_032",
      useEffect: false,
      canonicalId: "PW_032",
    });
    assert.deepEqual(parsePaintedWorldsAssetId("#effects/PW_032"), {
      baseId: "PW_032",
      useEffect: true,
      canonicalId: "PW_032_effect",
    });
    assert.deepEqual(parsePaintedWorldsAssetId("pw_032_effect"), {
      baseId: "PW_032",
      useEffect: true,
      canonicalId: "PW_032_effect",
    });
    assert.equal(parsePaintedWorldsAssetId("castle_brick_02_white"), null);

    const sampleCsv = [
      "ID,Material,Collection,Category,Effect,Tile width (cm),Bytes,Download,SHA-256,Edit in Studio",
      "PW_032,Gold veined azurite,03 Living Cavern,magic,Crystal growth,180,13250591,https://huggingface.co/datasets/KennethFal/PaintedWorlds-Materials/resolve/main/materials/03-Living-Cavern/PW_032-Unreal-5.9.zip?download=true,23e358f3db54f633045908004140605e7299d3c10fa3a650ec948d3ef84ab65b,https://kennethfal-painted-worlds.static.hf.space/#effects/PW_032",
      "PW_004,Painted cedar shingles,01 Lantern Market,roof,Peeling paint,220,13775872,https://huggingface.co/datasets/KennethFal/PaintedWorlds-Materials/resolve/main/materials/01-Lantern-Market/PW_004-Unreal-5.9.zip?download=true,aa9221b49fbe1a60a04e910550374ef5fb57ee8a84940cb6d59114b20a166c1b,https://kennethfal-painted-worlds.static.hf.space/#effects/PW_004",
    ].join("\n");
    const parsedCatalog = parsePaintedWorldsCatalogCsv(sampleCsv);
    assert.equal(Object.keys(parsedCatalog).length, 2);
    assert.equal(parsedCatalog.PW_032.name, "Gold veined azurite");
    assert.equal(parsedCatalog.PW_032.collectionName, "Living Cavern");
    assert.equal(parsedCatalog.PW_032.tileWidthCm, 180);

    const cleanMatch = scorePaintedWorldsEntry(
      parsedCatalog.PW_032,
      ["gold", "veined", "azurite"],
      "gold veined azurite"
    );
    assert.ok(cleanMatch.baseScore > cleanMatch.effectScore, "Base query without effect token prefers clean variant");

    const crystalMatch = scorePaintedWorldsEntry(
      parsedCatalog.PW_032,
      ["stylized", "azurite", "crystal", "cavern"],
      "stylized azurite crystal cavern"
    );
    assert.ok(
      crystalMatch.effectScore > crystalMatch.baseScore,
      "Query naming smart-layer effect ('crystal') promotes _effect variant"
    );

    // 3. Pure-Node DirectX -> OpenGL normal Y-inversion & ORM -> grayscale channel splitter
    // 2x2 RGB pixels: [R, G, B]
    const dxPixels = new Uint8Array([
      128, 40, 255,   110, 200, 240,
      90, 128, 250,   160, 10, 220,
    ]);
    const dxPng = encodePng8Bit(2, 2, 2, dxPixels);
    const glPng = convertNormalDxPngToGl(dxPng);
    const glDecoded = decodePng8Bit(glPng);
    assert.ok(glDecoded && glDecoded.width === 2 && glDecoded.height === 2 && glDecoded.colorType === 2);
    assert.deepEqual(
      Array.from(glDecoded!.pixels),
      [
        128, 215, 255,  110, 55, 240,
        90, 127, 250,   160, 245, 220,
      ],
      "NormalDX -> NormalGL must invert only the Green channel (255 - G) and preserve R & B"
    );

    const ormPixels = new Uint8Array([
      240, 85, 0,    180, 140, 255,
      200, 60, 12,   255, 210, 0,
    ]);
    const ormPng = encodePng8Bit(2, 2, 2, ormPixels);
    const split = splitOrmPngToGrayscaleMaps(ormPng);
    assert.ok(split, "splitOrmPngToGrayscaleMaps must unpack 8-bit RGB ORM PNG");
    const aoDec = decodePng8Bit(split!.ao)!;
    const roughDec = decodePng8Bit(split!.roughness)!;
    const metalDec = decodePng8Bit(split!.metalness)!;
    assert.equal(aoDec.colorType, 0);
    assert.equal(roughDec.colorType, 0);
    assert.equal(metalDec.colorType, 0);
    assert.deepEqual(Array.from(aoDec.pixels), [240, 180, 200, 255]);
    assert.deepEqual(Array.from(roughDec.pixels), [85, 140, 60, 210]);
    assert.deepEqual(Array.from(metalDec.pixels), [0, 255, 12, 0]);

    // 4. Two-way art-direction style gating in PreBuildGrounder
    assert.equal(isStylizedArtDirection("Recreate the Dam level from GoldenEye 007 faithfully"), false);
    assert.equal(isStylizedArtDirection("Build 1315 AD Medieval Caernarfon Castle and Roman Segontium"), false);
    assert.equal(isStylizedArtDirection("Build a photorealistic fantasy castle with LiDAR terrain"), false);
    assert.equal(isStylizedArtDirection("Build a hand-painted crystal cavern with glowing runes"), true);
    assert.equal(isStylizedArtDirection("Create a stylized Warcraft-style fantasy RPG tavern"), true);
    assert.equal(isStylizedArtDirection("Tile the altar with #PW_032 stone"), true);

    // Guardrail failing control: if LLM hallucinates provider="paintedworlds" on a realistic prompt, clamp it out!
    const realisticProbe = parseGroundingProbeJson(
      JSON.stringify({
        sceneIntent: "replace_world",
        sceneIntentReason: "Recreate concrete dam",
        fidelityChecklist: ["Concrete dam crest"],
        referenceQueries: [],
        assetQueries: [
          { query: "concrete wall", kind: "texture", purpose: "Dam wall", provider: "paintedworlds" },
          { query: "overcast mountain", kind: "hdri", purpose: "Sky" },
        ],
      }),
      "Recreate the Dam level from GoldenEye 007 faithfully",
      "world"
    );
    assert.equal(
      realisticProbe.assetQueries[0].provider,
      undefined,
      "Photorealistic / standard prompts must strip hallucinated paintedworlds provider back to CC0 default"
    );

    // Positive control: stylized prompt routes texture queries to paintedworlds while keeping hdri/model on Poly Haven
    const stylizedProbe = parseGroundingProbeJson(
      JSON.stringify({
        sceneIntent: "replace_world",
        sceneIntentReason: "Stylized crystal cavern",
        fidelityChecklist: ["Glowing azurite cavern walls"],
        referenceQueries: [],
        assetQueries: [
          { query: "gold veined azurite crystal", kind: "texture", purpose: "Cavern walls" },
          { query: "overcast sky", kind: "hdri", purpose: "Ambient IBL" },
          { query: "wooden crate", kind: "model", purpose: "Miner supply crate" },
        ],
      }),
      "Build a hand-painted crystal cavern with glowing runes",
      "world"
    );
    assert.equal(stylizedProbe.assetQueries[0].provider, "paintedworlds");
    assert.equal(stylizedProbe.assetQueries[1].provider, undefined);
    assert.equal(stylizedProbe.assetQueries[2].provider, undefined);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Zero-render spatial diagnostics verifies ground contact, stacked/enclosed support, near-plane screen clipping, and failing controls", () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 500);
  camera.position.set(0, 2.0, 10.0);
  camera.lookAt(0, 1.8, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);

  const solidMat = new THREE.MeshStandardMaterial({ color: "#cccccc" });

  // 0. Giant 900m sky dome + particle cloud (failing-control trap: sky dome must NEVER falsely "support" mid-air props!)
  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(450, 16, 12), solidMat);
  skyDome.name = "starter_sky_dome";
  const dustPoints = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial());
  dustPoints.name = "ambient_motes";
  scene.add(skyDome, dustPoints);

  // 1. Grounded column (4.4m tall, plinth embedded -0.2m into terrain y=0)
  const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.5, 4.6, 12), solidMat);
  pillar.name = "courtyard_pillar_1";
  pillar.position.set(-3.0, 2.1, 0); // min.y = -0.2, max.y = 4.4
  scene.add(pillar);

  // 2. Architrave beam resting on top of the column at y = 4.4m (must resolve support="object", NOT floating!)
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.6, 0.9), solidMat);
  lintel.name = "courtyard_lintel";
  lintel.position.set(-3.0, 4.7, 0); // min.y = 4.4, max.y = 5.0
  scene.add(lintel);

  // 3. Wall-mounted camera with intangible 4.6m transparent laser scan cone inside a concrete bunker
  const bunker = new THREE.Mesh(new THREE.BoxGeometry(20, 5.0, 10), solidMat);
  bunker.name = "facility_bunker";
  bunker.position.set(40, 2.5, 0);
  const secCam = new THREE.Group();
  secCam.name = "bunker_security_cam";
  secCam.position.set(36, 4.1, 3.8);
  const camBody = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.3, 0.6), solidMat);
  const laserCone = new THREE.Mesh(
    new THREE.ConeGeometry(1.0, 4.8, 16, 1, true),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.03, depthWrite: false })
  );
  laserCone.position.z = 2.6;
  const hiddenHelper = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), solidMat);
  hiddenHelper.visible = false;
  secCam.add(camBody, laserCone, hiddenHelper);
  scene.add(bunker, secCam);

  // Verify computeVisibleSolidBounds excludes invisible helpers & intangible transparent scan cones
  const camBox = computeVisibleSolidBounds(secCam);
  const camSize = camBox.getSize(new THREE.Vector3());
  assert.ok(camSize.x < 0.5 && camSize.y < 0.4 && camSize.z < 0.7, `Expected compact housing bounds, got ${JSON.stringify(camSize)}`);

  // Clean baseline report (zero floating, zero sunken, zero overlaps)
  const cleanReport = inspectSpatialScene({
    entries: [
      { moduleId: "environment", object: skyDome, mountOrder: 1 },
      { moduleId: "environment", object: dustPoints, mountOrder: 1 },
      { moduleId: "environment", object: pillar, mountOrder: 1 },
      { moduleId: "environment", object: lintel, mountOrder: 1 },
      { moduleId: "facility", object: bunker, mountOrder: 2 },
      { moduleId: "facility", object: secCam, mountOrder: 2 },
    ],
    camera,
    getTerrainHeight: () => 0,
  });

  assert.deepEqual(cleanReport.floatingEntities, []);
  assert.deepEqual(cleanReport.sunkenEntities, []);
  assert.equal(cleanReport.overlaps.length, 0);
  assert.equal(cleanReport.warnings.length, 0);

  const byName = new Map(cleanReport.entities.map((e) => [e.name, e]));
  assert.equal(byName.has("ambient_motes"), false, "Points-only FX must not pollute solid spatial entities");
  assert.equal(byName.get("starter_sky_dome")?.support, "aerial_or_env");
  assert.equal(byName.get("courtyard_pillar_1")?.support, "ground");
  assert.equal(byName.get("courtyard_pillar_1")?.screen.inFrustum, true);
  assert.equal(byName.get("courtyard_pillar_1")?.screen.insideFraction, 1);
  assert.equal(byName.get("courtyard_lintel")?.support, "object");
  assert.equal(byName.get("courtyard_lintel")?.supportedBy, "courtyard_pillar_1");
  assert.equal(byName.get("bunker_security_cam")?.support, "object");
  assert.equal(byName.get("bunker_security_cam")?.supportedBy, "facility_bunker");

  // Failing controls:
  // A) Floating barrel at y=2.2m in mid-air (inside skyDome!) MUST fail as "floating"
  const floatingBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.9, 12), solidMat);
  floatingBarrel.name = "midair_barrel";
  floatingBarrel.position.set(1.5, 2.65, 0); // min.y = 2.2m above y=0

  // B) Sunken crate buried 75% below terrain y=0 MUST fail as "sunken"
  const sunkenCrate = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.0, 1.0), solidMat);
  sunkenCrate.name = "buried_crate";
  sunkenCrate.position.set(4.0, -0.35, 0); // min.y = -0.85, max.y = +0.15

  // C) Statue spawned directly inside courtyard_pillar_1 MUST fail as pairwise overlap
  const collidingStatue = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.8, 0.8), solidMat);
  collidingStatue.name = "overlapping_statue";
  collidingStatue.position.set(-3.0, 0.9, 0);

  // D) Grounded behind-camera object + near-plane straddling corridor beam
  const behindProp = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), solidMat);
  behindProp.name = "behind_camera_prop";
  behindProp.position.set(0, 0.5, 18.0); // grounded (min.y=0), behind camera at z=10 looking toward -Z
  scene.add(floatingBarrel, sunkenCrate, collidingStatue, behindProp);

  const anomalyReport = inspectSpatialScene({
    entries: [
      { moduleId: "environment", object: skyDome, mountOrder: 1 },
      { moduleId: "environment", object: pillar, mountOrder: 1 },
      { moduleId: "props", object: floatingBarrel, mountOrder: 3 },
      { moduleId: "props", object: sunkenCrate, mountOrder: 3 },
      { moduleId: "props", object: collidingStatue, mountOrder: 3 },
      { moduleId: "props", object: behindProp, mountOrder: 3 },
    ],
    camera,
    getTerrainHeight: () => 0,
  });

  assert.deepEqual(anomalyReport.floatingEntities, ["midair_barrel"]);
  assert.deepEqual(anomalyReport.sunkenEntities, ["buried_crate"]);
  assert.equal(anomalyReport.overlaps.length, 1);
  assert.equal(anomalyReport.overlaps[0].entityB, "overlapping_statue");
  assert.ok(anomalyReport.overlaps[0].overlapRatio > 0.7);
  assert.ok(anomalyReport.warnings.some((w) => w.includes('Floating object "midair_barrel"')));
  assert.ok(anomalyReport.warnings.some((w) => w.includes('Sunken object "buried_crate"')));
  assert.ok(anomalyReport.warnings.some((w) => w.includes('Spatial overlap:')));

  const behindDiag = anomalyReport.entities.find((e) => e.name === "behind_camera_prop");
  assert.ok(behindDiag);
  assert.equal(behindDiag.screen.inFrustum, false);
  assert.equal(behindDiag.screen.insideFraction, 0);

  // Near-plane straddling box (from z=-2 in front of camera to z=+15 behind camera) must clip cleanly without NDC inversion
  const straddleBox = new THREE.Box3(new THREE.Vector3(-0.5, 1.0, -2.0), new THREE.Vector3(0.5, 2.5, 15.0));
  const straddleProj = projectBoxToScreen(straddleBox, camera);
  assert.equal(straddleProj.inFrustum, true);
  assert.ok(straddleProj.viewportCoverage > 0.05 && straddleProj.insideFraction > 0);
});

test("ViteBrowserAdapter deterministic HMR fallback invalidates import.meta.glob across create, edit, and unlink while deduplicating OS watcher events", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "tornus-vite-hmr-fallback-"));
  const worldDir = path.join(tmpRoot, "world");
  fs.mkdirSync(path.join(worldDir, "src/modules"), { recursive: true });
  fs.writeFileSync(path.join(worldDir, "src/modules/alpha.ts"), 'export default { name: "alpha" };\n', "utf-8");
  fs.writeFileSync(
    path.join(worldDir, "src/main.ts"),
    [
      'const mods = import.meta.glob<Record<string, unknown>>("./modules/*.ts", { eager: true });',
      "export const loaded = Object.keys(mods);",
      "if (import.meta.hot) { import.meta.hot.accept(); }",
      "",
    ].join("\n"),
    "utf-8"
  );

  const adapter = new ViteBrowserAdapter();
  const server = await createViteServer({
    configFile: false,
    root: worldDir,
    server: {
      port: 0,
      strictPort: false,
      fs: { allow: [tmpRoot] },
      // Suppress OS watcher callbacks deterministically across Linux/macOS/Windows CI so fallback path is always exercised
      watch: { ignored: [() => true] },
    },
    logLevel: "silent",
  });

  try {
    await server.listen();
    adapter.attachViteServer(server, tmpRoot);

    const hotPayloads: Array<{ type?: string; updates?: Array<{ path?: string }> }> = [];
    const clientHot = (
      server as unknown as {
        environments: { client: { hot: { send: (p: { type?: string; updates?: Array<{ path?: string }> }) => void } } };
      }
    ).environments.client.hot;
    const origSend = clientHot.send.bind(clientHot);
    clientHot.send = (payload) => {
      hotPayloads.push(payload);
      origSend(payload);
    };

    const r1 = await server.transformRequest("/src/main.ts");
    assert.ok(r1?.code.includes("/src/modules/alpha.ts"));
    assert.ok(!r1?.code.includes("/src/modules/beta.ts"));

    // 1. Create new module: fallback emits "add", invalidates import.meta.glob, and pushes HMR update for /src/main.ts
    const betaPath = path.join(worldDir, "src/modules/beta.ts");
    fs.writeFileSync(betaPath, 'export default { name: "beta" };\n', "utf-8");
    const addRes = await adapter.reload(["world/src/modules/beta.ts"]);
    assert.equal(addRes.reloaded, true);
    assert.match(addRes.detail ?? "", /triggered directly for 1\/1/);
    await new Promise((r) => setTimeout(r, 80));

    const r2 = await server.transformRequest("/src/main.ts");
    assert.ok(r2?.code.includes("/src/modules/beta.ts"), "Newly created module must appear in re-transformed import.meta.glob");
    assert.ok(
      hotPayloads.some((p) => p.type === "update" && p.updates?.some((u) => u.path === "/src/main.ts")),
      "Creating a new module must push a js-update HMR payload for /src/main.ts"
    );

    // Load beta.ts into moduleGraph as a browser import does, then edit it
    await server.transformRequest("/src/modules/beta.ts");
    hotPayloads.length = 0;
    fs.writeFileSync(betaPath, 'export default { name: "beta_v2" };\n', "utf-8");
    const chgRes = await adapter.reload(["world/src/modules/beta.ts"]);
    assert.match(chgRes.detail ?? "", /triggered directly for 1\/1/);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(
      hotPayloads.some((p) => p.type === "update"),
      "Editing an existing module must push an HMR update"
    );

    // 2. Undo / delete module: fallback emits "unlink", removes module from import.meta.glob, and prunes
    hotPayloads.length = 0;
    fs.unlinkSync(betaPath);
    const delRes = await adapter.reload(["world/src/modules/beta.ts"]);
    assert.match(delRes.detail ?? "", /triggered directly for 1\/1/);
    await new Promise((r) => setTimeout(r, 80));
    const r3 = await server.transformRequest("/src/main.ts");
    assert.ok(!r3?.code.includes("/src/modules/beta.ts"), "Deleted module must be removed from import.meta.glob on Undo");
    assert.ok(hotPayloads.some((p) => p.type === "prune"), "Deleted module must emit HMR prune");

    // 3. Deduplication control: when OS watcher already delivered the event, reload() must not double-emit
    const gammaPath = path.join(worldDir, "src/modules/gamma.ts");
    fs.writeFileSync(gammaPath, 'export default { name: "gamma" };\n', "utf-8");
    server.watcher.emit("add", gammaPath);
    const dedupRes = await adapter.reload(["world/src/modules/gamma.ts"]);
    assert.equal(dedupRes.detail, "Vite HMR watching 1 file(s)");
  } finally {
    await server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("loadMergedEnv merges .env and .env.local with process.env precedence for Mesh3D and TTS providers", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-env-merge-"));
  try {
    fs.writeFileSync(
      path.join(tmpRoot, ".env"),
      "TORNUS_MESH3D_URL=http://127.0.0.1:8080/from-env\nTORNUS_TTS_PROVIDER=kokoro\n",
      "utf-8"
    );
    fs.writeFileSync(
      path.join(tmpRoot, ".env.local"),
      "TORNUS_MESH3D_URL=http://127.0.0.1:9090/from-local\nTRIPO_API_KEY=tripo_local_key\nTORNUS_TTS_PROVIDER=openai\n",
      "utf-8"
    );
    const merged = loadMergedEnv(tmpRoot, { TORNUS_TTS_PROVIDER: "kokoro" });
    assert.equal(merged.TORNUS_MESH3D_URL, "http://127.0.0.1:9090/from-local");
    assert.equal(merged.TRIPO_API_KEY, "tripo_local_key");
    assert.equal(merged.TORNUS_TTS_PROVIDER, "kokoro", "Shell process.env must take precedence over .env.local");

    const mesh = new TornusMesh3dGenerator(tmpRoot, { env: merged });
    const status = mesh.getStatus();
    assert.equal(status.configured, true);
    assert.deepEqual(status.availableProviders, ["local", "tripo"]);

    const tts = new TornusTtsEngine(tmpRoot, { env: merged });
    assert.ok(tts.listVoices().length > 0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("loadTornusConfig treats placeholder SUBQ_API_KEY values as unconfigured", () => {
  assert.equal(isPlaceholderApiKey(""), true);
  assert.equal(isPlaceholderApiKey("your_subq_api_key_here"), true);
  assert.equal(isPlaceholderApiKey("paste_your_real_subq_key_here"), true);
  assert.equal(isPlaceholderApiKey("subq_live_abc123"), false);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-placeholder-key-"));
  const prevKey = process.env.SUBQ_API_KEY;
  try {
    delete process.env.SUBQ_API_KEY;
    fs.writeFileSync(path.join(tmpRoot, ".env.local"), "SUBQ_API_KEY=your_subq_api_key_here\n", "utf-8");
    const cfg = loadTornusConfig(tmpRoot);
    assert.equal(cfg.apiKey, "", "Placeholder API key in .env.local must resolve to empty string");
  } finally {
    if (prevKey !== undefined) process.env.SUBQ_API_KEY = prevKey;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("Unity Mode 3 starter manifest loads with renderer=unity, HttpHostAdapter, and Layer 0 binary exclusions", () => {
  const unityDir = path.join(repoRoot, "examples", "unity");
  const manifest = loadManifest(unityDir);
  assert.ok(manifest, "examples/unity/tornus.json must load cleanly");
  assert.equal(manifest.mode, "generic");
  assert.equal(manifest.capabilities?.renderer, "unity");
  assert.equal(manifest.adapter?.type, "http");
  assert.equal(manifest.adapter?.stateUrl, "http://127.0.0.1:8765/state");
  assert.equal(manifest.adapter?.reloadUrl, "http://127.0.0.1:8765/reload");
  assert.equal(manifest.adapter?.probeUrl, "http://127.0.0.1:8765/probe");

  assert.equal(classifyPath("Library/ScriptAssemblies/Assembly-CSharp.dll", manifest), "layer0");
  assert.equal(classifyPath("Assets/Scenes/Main.unity", manifest), "layer0");
  assert.equal(classifyPath("Assets/Editor/TornusBridge.cs", manifest), "layer1");
  assert.equal(classifyPath("Assets/Scripts/GIS/LayerLoader.cs", manifest), "layer2b");
  assert.equal(classifyPath("Assets/Scripts/CameraSwitcher.cs", manifest), "layer2a");

  const adapter = createHostAdapter(manifest);
  assert.equal(adapter.kind, "http");
  assert.ok(fs.existsSync(path.join(unityDir, "TornusBridge.cs")), "Unity Editor bridge C# script must exist");
});
