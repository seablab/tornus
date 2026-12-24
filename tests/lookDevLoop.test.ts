import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createHostAdapter, HttpHostAdapter, type HostAdapter, type RenderProbeRequest, type RenderProbeResult } from "../engine/adapter";
import { isRelevantPreFetchModelHit } from "../engine/assetBridge";
import { buildHudScript } from "../engine/hudInject";
import {
  evaluateKeepBestDecision,
  LookDevRunner,
  type LookDevSessionLike,
} from "../engine/lookDevLoop";
import { loadManifest } from "../engine/manifest";
import { encodeRgbaPng } from "../engine/referenceMetrics";
import type { MutationTurnRecord, SessionStatus } from "../engine/session";
import { createTornusHttpRuntime } from "../engine/vitePlugin";
import {
  computePixelStatsFromRgba,
  enrichAndPersistProbe,
  MAX_COMPACT_PATCH_BRIEF_CHARS,
  parseVisionCriticJson,
  verifyLookDevFailingControls,
  VisionCriticClient,
} from "../engine/visionCritic";

function makeSyntheticRgba(w: number, h: number, opts: { bias?: number; contrast?: number } = {}): Uint8Array {
  const bias = opts.bias ?? 120;
  const contrast = opts.contrast ?? 50;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const checker = ((x >> 2) + (y >> 2)) % 2 === 0 ? 1 : -1;
      const r = Math.max(0, Math.min(255, Math.round(bias + checker * contrast + (x / w) * 30)));
      const g = Math.max(0, Math.min(255, Math.round(bias * 0.94 + checker * contrast * 0.8 + (y / h) * 20)));
      const b = Math.max(0, Math.min(255, Math.round(bias * 0.86 + checker * contrast * 0.6)));
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = 255;
    }
  }
  return out;
}

function makeMockStatus(): SessionStatus {
  return {
    mode: "world",
    rootDir: os.tmpdir(),
    malleablePrefix: "world/src/modules/",
    manifestName: "test-world",
    activeTier: "systems",
    guardrails: "auto",
    autoSpec: true,
    adapterKind: "vite",
    primed: true,
    busy: false,
    model: "subq-savant-1.4",
    snapModel: "subq-snap-1.3",
    prefixHash: "deadbeef",
    totalFiles: 10,
    totalBytes: 1000,
    estContextTokens: 1000,
    lastMeasuredPromptTokens: 1000,
    lastCachePct: 99.8,
    lastCacheTouchAt: Date.now(),
    cacheTtlMs: 300_000,
    autoKeepWarm: false,
    lastPrimeMs: 1000,
    combinedContextTokens: 1000,
    hotContextTokens: 1000,
    specialist: null,
    fabric: null,
    snapTotalCalls: 0,
    lastSnapRoute: null,
    hudTheme: null,
    totalMutations: 0,
    unsavedMutations: 0,
    lastCheckpointSha: null,
    totalUsd: 0,
    avgWarmMs: 5000,
    layers: {
      layer1_capability: { files: 1, bytes: 100, estTokens: 25, groups: {} },
      layer2_malleable: { files: 2, bytes: 200, estTokens: 50, groups: {} },
      layer2b_systems: { files: 1, bytes: 100, estTokens: 25, groups: {} },
      layer2a_content: { files: 1, bytes: 100, estTokens: 25, groups: {} },
    },
    excludedStats: { filesSkipped: 0, bytesSkipped: 0, reasons: [] },
    history: [],
  };
}

test("visionCritic: mandatory failing controls pass and enrichAndPersistProbe computes reference delta + 3-panel strip", () => {
  verifyLookDevFailingControls();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-lookdev-probe-"));
  try {
    const w = 32;
    const h = 24;
    const rt = makeSyntheticRgba(w, h, { bias: 118, contrast: 45 });
    const ref = makeSyntheticRgba(w, h, { bias: 124, contrast: 48 });
    const stats = computePixelStatsFromRgba(rt, w, h);
    assert.ok(stats.meanLuminance > 80 && stats.meanLuminance < 160);
    assert.ok(stats.luminanceStdDev > 25);
    assert.equal(stats.largestBlackHoleIslandPct, 0, "Healthy textured frame must report 0% black-hole islands");

    // Verify top/bottom letterbox bars touching viewport edges do NOT false-alarm as dead-mesh black holes
    const letterboxed = makeSyntheticRgba(w, h, { bias: 118, contrast: 40 });
    for (let y = 0; y < 3; y++) {
      for (let x = 0; x < w; x++) {
        const topIdx = (y * w + x) * 4;
        const botIdx = ((h - 1 - y) * w + x) * 4;
        letterboxed[topIdx] = letterboxed[topIdx + 1] = letterboxed[topIdx + 2] = 0;
        letterboxed[botIdx] = letterboxed[botIdx + 1] = letterboxed[botIdx + 2] = 0;
      }
    }
    const lbStats = computePixelStatsFromRgba(letterboxed, w, h);
    assert.equal(lbStats.largestBlackHoleIslandPct, 0, "Full-edge letterbox bars must not trigger black-hole detector");

    const enriched = enrichAndPersistProbe(
      {
        ok: true,
        mode: "pathtrace",
        width: w,
        height: h,
        rgbaBase64: Buffer.from(rt).toString("base64"),
        referenceRgbaBase64: Buffer.from(ref).toString("base64"),
        referenceSamples: 32,
        renderMs: 14,
      },
      tmpDir,
      "pass-00"
    );

    assert.ok(enriched.imagePath && fs.existsSync(enriched.imagePath));
    assert.ok(enriched.referenceImagePath && fs.existsSync(enriched.referenceImagePath));
    assert.ok(enriched.comparisonStripPath && fs.existsSync(enriched.comparisonStripPath));
    assert.ok(enriched.pixelStats && enriched.pixelStats.width === w);
    assert.ok(enriched.referenceDelta && enriched.referenceDelta.ssim > 0.9);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("visionCritic: pluggable VLM providers parse JSON, blend scores, and enforce deterministic hard-failure cap", async () => {
  const fenced = "```json\n{\"visualScore\": 84, \"summary\": \"Nice light bounce, moss looks flat.\", \"defects\": [{\"severity\": \"major\", \"category\": \"materials\", \"message\": \"Flat moss roughness\", \"suggestedFix\": \"Add bump and upward-normal moss mask\"}]}\n```";
  const parsed = parseVisionCriticJson(fenced);
  assert.ok(parsed);
  assert.equal(parsed!.visualScore, 84);
  assert.equal(parsed!.defects.length, 1);
  assert.equal(parseVisionCriticJson("not json"), null);

  const w = 16;
  const h = 16;
  const pngB64 = encodeRgbaPng(makeSyntheticRgba(w, h), w, h).toString("base64");

  // 1. Mock Gemini VLM provider
  let seenGeminiUrl = "";
  const geminiCritic = new VisionCriticClient(
    {
      provider: "gemini",
      resolvedProvider: "gemini",
      apiKey: "test-key",
      model: "gemini-2.5-flash",
    },
    (async (url: string | URL) => {
      seenGeminiUrl = String(url);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      visualScore: 98,
                      summary: "Looks great visually.",
                      defects: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch
  );

  // Even when VLM says 98, a pitch-black hard failure MUST be clamped <= 45!
  const clampedTicket = await geminiCritic.critique({
    pass: 0,
    maxPasses: 3,
    targetScore: 88,
    probe: {
      ok: true,
      mode: "viewport",
      imageBase64: pngB64,
      renderMs: 10,
      pixelStats: {
        width: w,
        height: h,
        meanR: 0,
        meanG: 0,
        meanB: 0,
        meanLuminance: 0,
        luminanceStdDev: 0,
        blueToRedRatio: 1,
        nonBlackPct: 0,
      },
    },
  });
  assert.ok(seenGeminiUrl.includes("gemini-2.5-flash:generateContent"));
  assert.equal(clampedTicket.hasHardFailure, true);
  assert.ok(clampedTicket.score <= 45, `Expected hard-failure clamp <= 45, got ${clampedTicket.score}`);
  assert.equal(clampedTicket.converged, false);
  assert.ok(clampedTicket.compactPatchBrief.length <= MAX_COMPACT_PATCH_BRIEF_CHARS);

  // 2. Mock OpenAI-compatible VLM provider on healthy probe
  const openaiCritic = new VisionCriticClient(
    {
      provider: "openai-compatible",
      resolvedProvider: "openai-compatible",
      apiKey: "local",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5-vl",
    },
    (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  visualScore: 92,
                  summary: "Crisp sunlight and balanced shadow density.",
                  defects: [],
                }),
              },
            },
          ],
        }),
        { status: 200 }
      )) as typeof fetch
  );

  const healthyTicket = await openaiCritic.critique({
    pass: 1,
    maxPasses: 3,
    targetScore: 88,
    probe: {
      ok: true,
      mode: "viewport",
      imageBase64: pngB64,
      renderMs: 8,
      pixelStats: computePixelStatsFromRgba(makeSyntheticRgba(w, h), w, h),
    },
  });
  assert.equal(healthyTicket.visionProvider, "openai-compatible");
  assert.equal(healthyTicket.visualScore, 92);
  assert.ok(healthyTicket.score >= 90);
  assert.equal(healthyTicket.converged, true);
});

test("LookDevRunner: Keep-Best reverts regressions via session.undo(), feeds regression warning, and converges cleanly", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-lookdev-run-"));
  try {
    const w = 16;
    const h = 16;
    const pngB64 = encodeRgbaPng(makeSyntheticRgba(w, h), w, h).toString("base64");
    // Sequence of probes:
    // Pass 0 (baseline): flat low-contrast + slight reference divergence (~60/100)
    // Pass 1 (bad edit): introduces runtime error + pitch-black frame -> MUST REVERT!
    // Pass 2 (good edit): clean lighting + tight path-tracer alignment -> KEPT & CONVERGES (>= 88)!
    const probes: RenderProbeResult[] = [
      {
        ok: true,
        mode: "pathtrace",
        width: w,
        height: h,
        imageBase64: pngB64,
        renderMs: 12,
        pixelStats: {
          width: w,
          height: h,
          meanR: 110,
          meanG: 110,
          meanB: 110,
          meanLuminance: 110,
          luminanceStdDev: 7.5, // low contrast (-28)
          blueToRedRatio: 1,
          nonBlackPct: 100,
        },
        referenceDelta: {
          width: w,
          height: h,
          mae: 0.18,
          rmse: 0.24, // -12
          p95: 0.32,
          psnrDb: 12.4,
          ssim: 0.62,
          meanCandidateLuminance: 110,
          meanReferenceLuminance: 125,
        },
      },
      {
        ok: true,
        mode: "pathtrace",
        width: w,
        height: h,
        imageBase64: pngB64,
        renderMs: 14,
        pixelStats: {
          width: w,
          height: h,
          meanR: 0,
          meanG: 0,
          meanB: 0,
          meanLuminance: 0,
          luminanceStdDev: 0,
          blueToRedRatio: 1,
          nonBlackPct: 0,
        },
        liveState: { runtimeErrors: ["WebGPU shader compile error"] },
      },
      {
        ok: true,
        mode: "pathtrace",
        width: w,
        height: h,
        imageBase64: pngB64,
        renderMs: 11,
        pixelStats: computePixelStatsFromRgba(makeSyntheticRgba(w, h), w, h),
        referenceDelta: {
          width: w,
          height: h,
          mae: 0.05,
          rmse: 0.08,
          p95: 0.12,
          psnrDb: 21.9,
          ssim: 0.91,
          meanCandidateLuminance: 120,
          meanReferenceLuminance: 123,
        },
      },
    ];

    let probeIdx = 0;
    const seenInstructions: string[] = [];
    let undoCalls = 0;
    let mutCounter = 0;

    const adapter: HostAdapter = {
      id: "mock-3d-host",
      kind: "http",
      snapshot: async () => null,
      reload: async () => ({ reloaded: true }),
      renderProbe: async (_req: RenderProbeRequest) => probes[Math.min(probeIdx++, probes.length - 1)]!,
    };

    const mockSession: LookDevSessionLike = {
      getStatus: () => makeMockStatus(),
      getHostAdapter: () => adapter,
      getRootDir: () => tmpDir,
      getCapabilities: () => ({ renderer: "threejs", pathTracing: true }),
      mutate: async (instruction, _liveState, _onEvent, _signal, opts) => {
        seenInstructions.push(instruction);
        assert.equal(opts?.isLookDevPass, true);
        assert.equal(opts?.skipAutoSpec, true);
        mutCounter++;
        return {
          id: mutCounter,
          timestamp: new Date().toISOString(),
          instruction,
          summary: mutCounter === 1 ? "Over-darkened lighting experiment" : "Balanced directional sun and shadow bounce",
          spokenReply: "Done.",
          filesChanged: ["world/src/modules/lighting.ts"],
          diffs: [],
          usage: {
            promptTokens: 1_650_000,
            cachedTokens: 1_648_000,
            cachePct: 99.88,
            completionTokens: 450,
            reasoningTokens: 80,
            estimatedUsd: 0.018,
          },
          ttftMs: 400,
          firstContentMs: 800,
          elapsedMs: 3200,
          selfRepaired: false,
          lookDevPass: true,
          attempts: 1,
          backups: [],
          messageCountAdded: 2,
        } satisfies MutationTurnRecord;
      },
      undo: () => {
        undoCalls++;
        return {
          undoneId: mutCounter,
          revertedFiles: ["world/src/modules/lighting.ts"],
          status: makeMockStatus(),
        };
      },
    };

    const critic = new VisionCriticClient({
      provider: "none",
      resolvedProvider: "none",
      apiKey: "",
      model: "",
    });
    const runner = new LookDevRunner(mockSession, critic);
    const report = await runner.run({
      goal: "Match warm sunlit bounce and crisp shadows",
      maxPasses: 4,
      targetScore: 88,
      includeReference: true,
      settleDelayMs: 0,
    });

    assert.equal(undoCalls, 1, "Pass 1 hard regression must trigger session.undo()");
    assert.equal(report.passesAttempted, 2);
    assert.equal(report.passesReverted, 1);
    assert.equal(report.passesKept, 1);
    assert.equal(report.bestPass, 2);
    assert.ok(report.bestScore >= 95);
    assert.equal(report.converged, true);
    assert.ok(
      seenInstructions[1]?.includes("REVERTED PREVIOUS ATTEMPT"),
      "Pass 2 compact brief must carry prior reverted regression note"
    );
    assert.ok(fs.existsSync(path.join(report.outDir, "report.json")));

    // Verify path-tracer reference regression guard directly
    const refGuard = evaluateKeepBestDecision({
      bestTicket: report.passes[2]!.critique,
      bestReferenceDelta: {
        width: 16,
        height: 16,
        mae: 0.05,
        rmse: 0.08,
        p95: 0.12,
        psnrDb: 22,
        ssim: 0.9,
        meanCandidateLuminance: 120,
        meanReferenceLuminance: 122,
      },
      candidateTicket: { ...report.passes[2]!.critique, score: 96 },
      candidateReferenceDelta: {
        width: 16,
        height: 16,
        mae: 0.14,
        rmse: 0.18, // +0.10 RMSE jump
        p95: 0.3,
        psnrDb: 15,
        ssim: 0.72, // -0.18 SSIM drop
        meanCandidateLuminance: 120,
        meanReferenceLuminance: 122,
      },
      filesChangedCount: 1,
    });
    assert.equal(refGuard.keep, false);
    assert.ok(refGuard.reason.includes("Path-traced reference alignment regressed"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("HttpHostAdapter.renderProbe + Blender/Unreal manifest contract work over real local HTTP", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-http-probe-"));
  const w = 16;
  const h = 16;
  const pngB64 = encodeRgbaPng(makeSyntheticRgba(w, h), w, h).toString("base64");

  const server = http.createServer((req, res) => {
    if (req.url === "/render-probe" && req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.from(c)));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf-8")) as RenderProbeRequest;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            mode: body.mode,
            width: w,
            height: h,
            imageBase64: pngB64,
            renderMs: 42,
            referenceSamples: body.samples ?? 32,
            metadata: { engine: "blender-cycles-mock", targetModule: body.targetModule },
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    fs.writeFileSync(
      path.join(tmpDir, "tornus.json"),
      JSON.stringify({
        name: "blender-squirrel-demo",
        mode: "generic",
        defaultTier: "systems",
        layers: {
          layer0_exclude: [],
          layer1_frozen: ["blender_host.py", "tornus.json"],
          layer2b_systems: ["lighting.py"],
          layer2a_content: ["recipes/**"],
        },
        capabilities: {
          renderer: "blender",
          pbrTextures: true,
          pathTracing: true,
        },
        lookdev: {
          maxPasses: 5,
          targetScore: 90,
          usePathTraceOracle: true,
          referenceSamples: 64,
          maxUsd: 0.75,
        },
        adapter: {
          type: "http",
          stateUrl: `http://127.0.0.1:${port}/state`,
          reloadUrl: `http://127.0.0.1:${port}/reload`,
          probeUrl: `http://127.0.0.1:${port}/render-probe`,
        },
      }),
      "utf-8"
    );

    const manifest = loadManifest(tmpDir);
    assert.ok(manifest);
    assert.equal(manifest!.capabilities?.renderer, "blender");
    assert.equal(manifest!.capabilities?.pathTracing, true);
    assert.equal(manifest!.lookdev?.maxPasses, 5);
    assert.equal(manifest!.lookdev?.referenceSamples, 64);

    const adapter = createHostAdapter(manifest);
    assert.ok(adapter instanceof HttpHostAdapter);
    const probe = await adapter.renderProbe!({
      mode: "turntable",
      targetModule: "leaf_veins",
      samples: 64,
      includeReference: true,
    });
    assert.equal(probe.ok, true);
    assert.equal(probe.mode, "turntable");
    assert.equal(probe.imageBase64, pngB64);
    assert.equal(probe.metadata?.engine, "blender-cycles-mock");
    assert.equal(probe.metadata?.targetModule, "leaf_veins");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Look-Dev HTTP routes, path-traversal guard, and generated HUD JS compile cleanly", async () => {
  // 1. Validate generated HUD script parses cleanly in both world and wrap modes
  for (const mode of ["world", "wrap"] as const) {
    const js = buildHudScript(mode);
    assert.ok(js.includes("lookdev-card"));
    assert.ok(js.includes("/api/tornus/lookdev/run"));
    assert.doesNotThrow(() => new Function(js), `Generated ${mode} HUD JS must compile cleanly`);
  }

  // 2. Validate Vite plugin Look-Dev status & artifact path-traversal guard
  const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-lookdev-http-"));
  try {
    fs.writeFileSync(path.join(tmpApp, "index.html"), "<html><body><canvas></canvas></body></html>");
    const runtime = createTornusHttpRuntime({
      mode: "wrap",
      repoRoot: path.resolve("."),
      targetDir: tmpApp,
    });

    const invoke = async (method: string, url: string, body?: unknown) => {
      let statusCode = 0;
      let rawBody = "";
      const chunks = body !== undefined ? [Buffer.from(JSON.stringify(body))] : [];
      const req = {
        method,
        url,
        [Symbol.asyncIterator]: async function* () {
          for (const c of chunks) yield c;
        },
      } as unknown as http.IncomingMessage;
      const res = {
        setHeader: () => {},
        end: (data?: string | Buffer) => {
          if (data) rawBody += String(data);
        },
        set statusCode(v: number) {
          statusCode = v;
        },
        get statusCode() {
          return statusCode;
        },
      } as unknown as http.ServerResponse;
      const handled = await runtime.handleHttpRequest(req, res);
      return { handled, statusCode, body: rawBody };
    };

    const stRes = await invoke("GET", "/api/tornus/lookdev/status");
    assert.equal(stRes.handled, true);
    assert.equal(stRes.statusCode, 200);
    const stJson = JSON.parse(stRes.body);
    assert.equal(stJson.running, false);
    assert.ok(stJson.visionCritic && typeof stJson.visionCritic.provider === "string");

    const travRes = await invoke("GET", "/api/tornus/lookdev/artifacts/../../package.json");
    assert.equal(travRes.handled, true);
    assert.equal(travRes.statusCode, 400);

    const unknownReply = await invoke("POST", "/api/tornus/lookdev/probe-reply", {
      probeId: "nonexistent",
      result: { ok: true },
    });
    assert.equal(unknownReply.handled, true);
    assert.equal(unknownReply.statusCode, 404);
  } finally {
    fs.rmSync(tmpApp, { recursive: true, force: true });
  }
});

test("AssetBridge isRelevantPreFetchModelHit rejects mismatched fuzzy props while keeping true environment props", () => {
  const mkHit = (id: string, name: string, tags: string[], score: number) => ({
    id,
    provider: "polyhaven" as const,
    kind: "model" as const,
    name,
    description: "",
    tags,
    categories: ["props"],
    license: "CC0 1.0",
    attribution: "Poly Haven",
    score,
  });

  // Failing controls: must reject adjective-only or wrong-qualifier matches
  assert.equal(
    isRelevantPreFetchModelHit(
      "stovepipe hat",
      mkHit("fishermans_hat", "Fishermans Hat", ["hat", "bucket", "fishing"], 69)
    ),
    false
  );
  assert.equal(
    isRelevantPreFetchModelHit(
      "top hat",
      mkHit("fishermans_hat", "Fishermans Hat", ["hat", "bucket"], 69)
    ),
    false
  );
  assert.equal(
    isRelevantPreFetchModelHit(
      "vintage microphone",
      mkHit("vintage_radio_transceiver", "Vintage Radio Transceiver", ["vintage", "radio", "military"], 64)
    ),
    false
  );

  // Passing controls: genuine static props still pass cleanly
  assert.equal(
    isRelevantPreFetchModelHit(
      "wooden crate",
      mkHit("wooden_crate_01", "Wooden Crate 01", ["wood", "crate", "box"], 88)
    ),
    true
  );
  assert.equal(
    isRelevantPreFetchModelHit(
      "rusty barrel",
      mkHit("barrel_01", "Barrel 01", ["metal", "barrel", "drum"], 64)
    ),
    true
  );
  assert.equal(
    isRelevantPreFetchModelHit(
      "street lamp",
      mkHit("street_lamp_01", "Street Lamp 01", ["street", "lamp", "light"], 102)
    ),
    true
  );
});
