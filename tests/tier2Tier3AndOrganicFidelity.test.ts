import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  assertAllowedUpstreamUrl,
  AssetBridge,
  decodePng8Bit,
  isMakeHumanCommunityAssetSfw,
  isRelevantPreFetchModelHit,
} from "../engine/assetBridge";
import {
  auditCompiledCharacterFidelity,
  encodeGlb20,
  encodeRgbaToPng,
  erodeCoveredBodyVertices,
  fitMhcloCommunityAssetToBody,
  resolveCharacterStyleDefaults,
  TornusCharacterCompiler,
  validateGlb20,
} from "../engine/characterCompiler";
import {
  extractHistoricalEquipmentHints,
  fetchDynamicCharacterReferences,
  inferCharacterEra,
  isCommunityAssetCompatible,
  verifyEquipmentAssemblyCoherence,
} from "../engine/characterReference";
import {
  runEarlyMaquetteGate,
  verifyMaquetteGateFailingControls,
} from "../engine/maquetteGate";
import {
  bakeXpbdClothOntoMesh,
  buildBodyCapsuleColliders,
  createXpbdClothState,
  stepXpbdCloth,
} from "../engine/clothSolver";
import {
  mountGlbHelmetToHead,
  mountGlbSidearmToHip,
  mountGlbToHandSocket,
  mountGlbTorsoCuirass,
  parseGlb20Meshes,
} from "../engine/glbRigMount";
import { LookDevRunner } from "../engine/lookDevLoop";
import { TornusMesh3dGenerator } from "../engine/meshGenerator";
import { decimatePrimitiveForLod } from "../engine/meshLod";
import {
  classifySceneObjectRealism,
  getClothAndLodBudgetForProfile,
} from "../engine/objectRealism";
import {
  classifyGeometryIntent,
  FIDELITY_PROFILES,
  formatGroundingForExecutor,
  formatGroundingForExpander,
  parseGroundingProbeJson,
  resolveFidelityIntent,
  type PreBuildGroundingBundle,
} from "../engine/preBuildGrounding";
import { buildHudScript } from "../engine/hudInject";
import { startConnectApiBridge } from "../engine/proxyWrap";
import { heuristicRoute } from "../engine/snapRouter";
import {
  downscalePngIfOversized,
  getTextureBudgetForProfile,
  inspectPngDimensions,
} from "../engine/textureBudget";
import {
  auditOrganicProxyNodes,
  evaluateDeterministicProbe,
  parseVisionCriticJson,
  verifyLookDevFailingControls,
  VisionCriticClient,
} from "../engine/visionCritic";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function ensureNodeGltfImageGlobals(): void {
  const g = globalThis as any;
  if (typeof g.self === "undefined") g.self = globalThis;
  if (typeof g.createImageBitmap !== "function") {
    g.createImageBitmap = async () => ({ width: 2, height: 2, close() {} });
  }
}

/** Build a minimal valid static GLB 2.0 triangle mesh for offline Tier-3 provider tests. */
function buildMinimalValidGlb(): Buffer {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint16Array([0, 1, 2, 0]); // pad to 4-byte alignment
  const binRaw = Buffer.concat([
    Buffer.from(positions.buffer),
    Buffer.from(indices.buffer),
  ]);
  const binPad = (4 - (binRaw.length % 4)) % 4;
  const binChunk = binPad ? Buffer.concat([binRaw, Buffer.alloc(binPad)]) : binRaw;

  const gltf = {
    asset: { version: "2.0", generator: "tornus-test" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "HeroMesh", mesh: 0 }],
    meshes: [{ name: "HeroMesh", primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: binChunk.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 36, byteLength: 6, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
    ],
  };
  let jsonBuf = Buffer.from(JSON.stringify(gltf), "utf-8");
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);

  const totalLen = 12 + 8 + jsonBuf.length + 8 + binChunk.length;
  const out = Buffer.alloc(totalLen);
  let off = 0;
  out.writeUInt32LE(0x46546c67, off); off += 4;
  out.writeUInt32LE(2, off); off += 4;
  out.writeUInt32LE(totalLen, off); off += 4;
  out.writeUInt32LE(jsonBuf.length, off); off += 4;
  out.writeUInt32LE(0x4e4f534a, off); off += 4;
  jsonBuf.copy(out, off); off += jsonBuf.length;
  out.writeUInt32LE(binChunk.length, off); off += 4;
  out.writeUInt32LE(0x004e4942, off); off += 4;
  binChunk.copy(out, off);
  return out;
}

test("Tier-2 open CC0 SSRF allowlist & MakeHuman Community SFW/CC0 filter", () => {
  // 1. Allowlist permits Smithsonian 3D & MakeHuman Community HTTPS, blocks HTTP and unknown hosts
  assert.equal(
    assertAllowedUpstreamUrl("https://3d-api.si.edu/api/v1.0/content/file/search?q=roman").hostname,
    "3d-api.si.edu"
  );
  assert.equal(
    assertAllowedUpstreamUrl("https://files.makehumancommunity.org/sites/default/files/assets.json").hostname,
    "files.makehumancommunity.org"
  );
  assert.throws(() => assertAllowedUpstreamUrl("http://3d-api.si.edu/api/v1.0/content/file/search"));
  assert.throws(() => assertAllowedUpstreamUrl("https://127.0.0.1/evil.glb"));
  assert.throws(() => assertAllowedUpstreamUrl("https://example.com/untrusted.glb"));

  // 2. MakeHuman Community SFW & CC0 filter
  assert.equal(
    isMakeHumanCommunityAssetSfw({
      title: "Blunt Bob Hair",
      category: "hair",
      license: "CC0",
      description: "Clean sculpted CC0 bob haircut",
    }),
    true
  );
  // Reject non-CC0 licenses and NSFW/adult assets
  assert.equal(
    isMakeHumanCommunityAssetSfw({
      title: "Roman Leather Sandals",
      category: "shoes",
      license: "CC-BY",
    }),
    false
  );
  assert.equal(
    isMakeHumanCommunityAssetSfw({
      title: "Proprietary Jacket",
      category: "clothes",
      license: "All Rights Reserved",
    }),
    false
  );
  assert.equal(
    isMakeHumanCommunityAssetSfw({
      title: "NSFW Bikini Pack",
      category: "lingerie",
      license: "CC0",
      description: "nsfw lingerie",
    }),
    false
  );
  assert.equal(
    isMakeHumanCommunityAssetSfw({
      title: "Anatomical Genitals",
      category: "genitals",
      license: "CC0",
    }),
    false
  );

  // 3. AssetBridge lists Smithsonian 3D among zero-auth providers
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-tier2-"));
  try {
    const bridge = new AssetBridge(tmpDir);
    const providers = bridge.getProviders();
    assert.ok(
      providers.some((p) => p.id === "smithsonian" && p.requiresKey === false),
      "Expected zero-auth Smithsonian Open Access 3D provider in AssetBridge.getProviders()"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Tier-3 Reference-to-3D Mesh Generator: honest unconfigured telemetry, local provider round-trip, reference image, cache, & failing controls", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-mesh3d-"));
  try {
    // 1. Unconfigured generator reports honest status and NEVER fabricates a crude primitive GLB
    const unconfigured = new TornusMesh3dGenerator(tmpDir, { env: {} });
    const status0 = unconfigured.getStatus();
    assert.equal(status0.configured, false);
    assert.equal(status0.defaultProvider, "none");
    assert.deepEqual(status0.availableProviders, []);

    const denied = await unconfigured.generate({ prompt: "Roman bronze eagle standard" });
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.configured, false);
      assert.match(denied.setupHint, /TORNUS_MESH3D_URL|TRIPO_API_KEY/i);
    }

    // 2. Local provider round-trip with data-URI reference image, GLB 2.0 validation & disk cache hit
    const validGlb = buildMinimalValidGlb();
    const tinyPng = encodeRgbaToPng(2, 2, new Uint8Array(16).fill(200));
    const refDataUri = `data:image/png;base64,${tinyPng.toString("base64")}`;

    let fetchCalls = 0;
    let receivedImageBase64 = false;
    const mockFetch: typeof fetch = (async (_url, init) => {
      fetchCalls++;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      receivedImageBase64 = typeof body.imageBase64 === "string" && body.imageBase64.length > 10;
      return new Response(new Uint8Array(validGlb), {
        status: 200,
        headers: { "Content-Type": "model/gltf-binary" },
      });
    }) as typeof fetch;

    const gen = new TornusMesh3dGenerator(tmpDir, {
      env: { TORNUS_MESH3D_URL: "http://127.0.0.1:8088/generate" },
      fetchImpl: mockFetch,
    });
    assert.equal(gen.getStatus().configured, true);
    assert.equal(gen.getStatus().defaultProvider, "local");

    const res1 = await gen.generate({
      prompt: "Roman imperial galea helmet with crimson crest",
      referenceImageUrl: refDataUri,
      category: "armor",
    });
    assert.equal(res1.ok, true);
    if (res1.ok) {
      assert.equal(res1.provider, "local");
      assert.equal(res1.cached, false);
      assert.equal(res1.hasReferenceImage, true);
      assert.equal(receivedImageBase64, true);
      assert.ok(fs.existsSync(res1.diskPath));
      assert.match(res1.glbUrl, /^\/api\/tornus\/assets\/generated-3d\/[a-f0-9]+\.glb$/);
    }

    // Second call with identical inputs hits local disk cache without re-invoking provider
    const res2 = await gen.generate({
      prompt: "Roman imperial galea helmet with crimson crest",
      referenceImageUrl: refDataUri,
      category: "armor",
    });
    assert.equal(res2.ok, true);
    if (res2.ok) {
      assert.equal(res2.cached, true);
    }
    assert.equal(fetchCalls, 1, "Expected second identical Tier-3 request to hit disk cache");

    // 3. Failing control: corrupted HTML/non-GLB response from generator MUST be rejected
    const badGen = new TornusMesh3dGenerator(tmpDir, {
      env: { TORNUS_MESH3D_URL: "http://127.0.0.1:8088/generate" },
      fetchImpl: (async () =>
        new Response("<html>502 Bad Gateway</html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        })) as typeof fetch,
    });
    const badRes = await badGen.generate({ prompt: "corrupted mesh test" });
    assert.equal(badRes.ok, false);
    if (!badRes.ok) {
      assert.match(badRes.error, /invalid GLB 2\.0/i);
    }

    // 4. Failing control: path traversal rejected on resolveCachedGlb
    assert.throws(() => gen.resolveCachedGlb("../secret.glb"));
    assert.throws(() => gen.resolveCachedGlb("not-a-hash.glb"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("MakeHuman body-conformal Character Compiler embeds PNG PBR textures and fits .mhclo garments with delete_verts culling", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-mhclo-"));
  try {
    // 1. Offline MakeHuman body-conformal compilation emits embedded PNG PBR textures & real sculpted anatomy
    const compiler = new TornusCharacterCompiler(REPO_ROOT);
    const compiled = await compiler.compile({
      name: "Mara Quip Offline Test",
      role: "stand-up comedian",
      gender: "female",
      garment: "blazer",
      offlineOnly: true,
      animations: ["idle", "walk"],
    });
    assert.equal(compiled.ok, true);
    const glbBytes = fs.readFileSync(compiled.diskPath);
    const check = validateGlb20(glbBytes);
    assert.equal(check.valid, true, `GLB invalid: ${check.errors.join("; ")}`);

    // Inspect GLB JSON chunk to verify embedded PNG textures + MakeHuman vertex count (>4000 verts!)
    const jsonLen = glbBytes.readUInt32LE(12);
    const gltfJson = JSON.parse(glbBytes.subarray(20, 20 + jsonLen).toString("utf-8")) as {
      images?: Array<{ mimeType: string }>;
      textures?: unknown[];
      accessors?: Array<{ count: number; type: string }>;
    };
    assert.ok(
      (gltfJson.images?.length ?? 0) >= 2 && gltfJson.images!.every((img) => img.mimeType === "image/png"),
      `Expected embedded PNG PBR textures, got ${gltfJson.images?.length ?? 0}`
    );
    const totalPositions = (gltfJson.accessors ?? [])
      .filter((a) => a.type === "VEC3")
      .reduce((sum, a) => sum + a.count, 0);
    assert.ok(totalPositions > 5000, `Expected real sculpted MakeHuman mesh density (>5k verts), got ${totalPositions}`);

    // Verify GLTFLoader parses cleanly
    ensureNodeGltfImageGlobals();
    const loader = new GLTFLoader();
    const ab = glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength);
    const parsed = await new Promise<any>((resolve, reject) => loader.parse(ab, "", resolve, reject));
    assert.ok(parsed.scene);
    assert.equal(parsed.animations.length, 2);

    // 2. Unit test fitMhcloCommunityAssetToBody barycentric equation + delete_verts + UV v-flip
    const objPath = path.join(tmpDir, "tunic.obj");
    const mhcloPath = path.join(tmpDir, "tunic.mhclo");
    const pngPath = path.join(tmpDir, "tunic_diff.png");
    fs.writeFileSync(
      objPath,
      [
        "v 0 0 0",
        "v 1 0 0",
        "v 0 1 0",
        "vt 0.1 0.2",
        "vt 0.9 0.2",
        "vt 0.5 0.8",
        "f 1/1 2/2 3/3",
      ].join("\n")
    );
    fs.writeFileSync(
      mhcloPath,
      [
        "x_scale 0 1 2.0",
        "y_scale 0 2 2.0",
        "z_scale 0 2 2.0",
        "verts 0",
        "0 1 2 1.0 0.0 0.0 0.0 0.0 0.2",
        "0 1 2 0.0 1.0 0.0 0.0 0.0 0.2",
        "0 1 2 0.0 0.0 1.0 0.0 0.0 0.2",
        "delete_verts",
        "10 12 - 14",
      ].join("\n")
    );
    fs.writeFileSync(pngPath, encodeRgbaToPng(2, 2, new Uint8Array(16).fill(180)));

    // Synthetic 3-vertex body in meters: (0,0,0), (0.4,0,0), (0,0.4,0.4) -> live axis dist 0.4 / origDist 2.0 => scale 0.2
    const fakeBody: any = {
      vertsMeters: new Float32Array([0, 0, 0, 0.4, 0, 0, 0, 0.4, 0.4]),
      origJoints: new Uint8Array([1, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0]),
      origWeights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
      sH: 1.0,
      heightMeters: 1.75,
    };

    const fitted = fitMhcloCommunityAssetToBody(
      {
        id: "9999",
        title: "Test Tunic",
        type: "clothes",
        category: "clothes",
        license: "CC0",
        attribution: "MakeHuman Community CC0",
        diskPaths: { mhclo: mhcloPath, obj: objPath, diffuse: pngPath },
        urls: {},
        errors: {},
        cached: true,
      },
      fakeBody
    );
    assert.ok(fitted, "Expected .mhclo garment to fit cleanly");
    // dz=0.2 * scaleZ(0.4/2.0=0.2) = 0.04m offset along +Z
    assert.ok(
      Math.abs(fitted.primitive.pos[2]! - 0.04) < 1e-4,
      `Expected barycentric + scaled offset z=0.04, got ${fitted.primitive.pos[2]}`
    );
    // OBJ vt=(0.1, 0.2) -> glTF flips V to 1 - 0.2 = 0.8
    assert.ok(Math.abs(fitted.primitive.uv[1]! - 0.8) < 1e-4, `Expected flipped glTF UV v=0.8, got ${fitted.primitive.uv[1]}`);
    // delete_verts parsed single index 10 AND inclusive range 12..14
    assert.deepEqual(Array.from(fitted.deletedBodyVertices).sort((a, b) => a - b), [10, 12, 13, 14]);
    assert.ok(fitted.primitive.baseColorPng && fitted.primitive.baseColorPng.length > 20);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Geometry-Class Intent Router separates architectural polygons from organic trees, humans, and bespoke heroes", () => {
  const fortPrompt =
    "Build the Roman fort walls and gatehouse, line the courtyard with olive trees and Roman statues, populate the garrison with centurions and legionaries, and place a warhorse by the stables.";
  const plan = classifyGeometryIntent(fortPrompt);

  assert.ok(plan.classes.includes("structural"));
  assert.ok(plan.classes.includes("organic_scanned"));
  assert.ok(plan.classes.includes("human_character"));
  assert.ok(plan.classes.includes("bespoke_hero"));
  assert.equal(plan.recommendTier2Catalogs, true);
  assert.equal(plan.recommendTier3Generation, true);
  assert.match(plan.routingGuidance, /runtime\.foliage\.createTree/);
  assert.match(plan.routingGuidance, /smithsonian/i);
  assert.match(plan.routingGuidance, /generate-3d/);

  // Pure building prompt routes ONLY to structural polygons + PBR (no unnecessary Tier-3 recommendation)
  const archOnly = classifyGeometryIntent("Build a two-story stone granary building with arched doorway and paved courtyard");
  assert.deepEqual(archOnly.classes, ["structural"]);
  assert.equal(archOnly.recommendTier3Generation, false);

  // parseGroundingProbeJson preserves provider:"smithsonian" for model queries
  const probe = parseGroundingProbeJson(
    JSON.stringify({
      sceneIntent: "additive",
      sceneIntentReason: "Add historical bust",
      fidelityChecklist: [],
      referenceQueries: [],
      assetQueries: [{ query: "roman bust", kind: "model", purpose: "courtyard plinth", provider: "smithsonian" }],
    }),
    "Add a Roman marble bust to the courtyard",
    "world"
  );
  assert.equal(probe.assetQueries.length, 1);
  assert.equal(probe.assetQueries[0]!.provider, "smithsonian");

  // Grounding formatters inject GEOMETRY-CLASS ASSET ROUTING
  const bundle: PreBuildGroundingBundle = {
    sceneIntent: "additive",
    sceneIntentReason: "Populate fort",
    geometryIntent: plan,
    references: [],
    assets: [],
    elapsedMs: 12,
    estimatedUsd: 0,
  };
  const expText = formatGroundingForExpander(bundle, "world");
  const execText = formatGroundingForExecutor(bundle, "world");
  assert.match(expText, /GEOMETRY-CLASS ASSET ROUTING/);
  assert.match(execText, /GEOMETRY-CLASS ASSET ROUTING DIRECTIVE/);
});

test("Organic-Proxy Fidelity Gate catches primitive humans & stick trees deterministically and via VLM critique", async () => {
  // 1. All 7 mandatory VisionCritic failing controls (including new Control 7 organic proxy check)
  verifyLookDevFailingControls();

  // 2. Direct auditOrganicProxyNodes: flags primitive proxies, passes sculpted MakeHuman / runtime.foliage / glTF
  const flags = auditOrganicProxyNodes([
    {
      name: "legionary_guard_1",
      primitiveTypes: ["CapsuleGeometry", "CylinderGeometry", "SphereGeometry"],
      meshCount: 5,
      hasSkinnedMesh: false,
      hasSculptedMesh: false,
      maxVertexCount: 120,
    },
    {
      name: "courtyard_olive_tree",
      primitiveTypes: ["CylinderGeometry", "ConeGeometry"],
      meshCount: 4,
      hasSkinnedMesh: false,
      hasSculptedMesh: false,
      maxVertexCount: 80,
    },
    // Legitimate sculpted / skinned / foliage / architectural nodes MUST NOT be flagged
    {
      name: "centurion_marcus_humanoid",
      primitiveTypes: ["CylinderGeometry"], // e.g., helmet plume accent
      meshCount: 8,
      hasSkinnedMesh: true,
      maxVertexCount: 13380,
    },
    {
      name: "tree_olive",
      primitiveTypes: [],
      meshCount: 2,
      hasSculptedMesh: true,
      source: "foliage",
      maxVertexCount: 2400,
    },
    {
      name: "fort_stone_wall",
      primitiveTypes: ["BoxGeometry"],
      meshCount: 1,
      hasSkinnedMesh: false,
      maxVertexCount: 24,
    },
  ]);

  assert.equal(flags.length, 2, `Expected exactly 2 primitive organic flags, got ${flags.length}`);
  assert.equal(flags[0]!.subjectKind, "human");
  assert.equal(flags[1]!.subjectKind, "tree_foliage");

  // 3. VLM JSON parser accepts organic_fidelity and critical organic defect caps composite score <= 62 & prevents convergence
  const parsed = parseVisionCriticJson(
    JSON.stringify({
      visualScore: 88,
      summary: "Lighting is pleasant, but the legionary torso uses a pinched math tube.",
      defects: [
        {
          severity: "critical",
          category: "organic_fidelity",
          message: "Pinched barrel-chested tube torso on Roman legionary.",
          suggestedFix: "Use MakeHuman CC0 body-conformal mesh via /api/tornus/character/compile.",
        },
      ],
    })
  );
  assert.ok(parsed);
  assert.equal(parsed.defects[0]!.category, "organic_fidelity");

  const critic = new VisionCriticClient(
    {
      provider: "gemini",
      resolvedProvider: "gemini",
      apiKey: "test-key",
      model: "gemini-test",
    },
    (async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      visualScore: 92,
                      summary: "Nice lighting, but courtyard tree uses rigid cylinder stick trunk.",
                      defects: [
                        {
                          severity: "critical",
                          category: "organic_fidelity",
                          message: "Courtyard tree trunk is 4 straight cylinder sticks.",
                          suggestedFix: "Use runtime.foliage.createTree({ species: 'olive', lod: 2 }).",
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as typeof fetch
  );

  const tinyPngB64 = encodeRgbaToPng(2, 2, new Uint8Array(16).fill(140)).toString("base64");
  const ticket = await critic.critique({
    pass: 1,
    maxPasses: 3,
    targetScore: 85,
    probe: {
      ok: true,
      mode: "viewport",
      renderMs: 10,
      imageBase64: tinyPngB64,
      mimeType: "image/png",
      pixelStats: {
        width: 64,
        height: 64,
        meanR: 120,
        meanG: 118,
        meanB: 110,
        meanLuminance: 118,
        luminanceStdDev: 36,
        blueToRedRatio: 0.91,
        nonBlackPct: 99,
      },
    },
  });
  assert.equal(ticket.converged, false, "Critical organic_fidelity defect must block convergence");
  assert.ok(ticket.score <= 62, `Expected critical organic_fidelity score cap <= 62, got ${ticket.score}`);
  assert.ok(ticket.defects.some((d) => d.category === "organic_fidelity"));

  // Deterministic probe without VLM also catches organic proxies cleanly
  const det = evaluateDeterministicProbe({
    ok: true,
    mode: "viewport",
    renderMs: 12,
    liveState: {
      world: {
        organicAudit: {
          flags: flags.slice(0, 1),
        },
      },
    },
  });
  assert.ok(det.defects.some((d) => d.category === "organic_fidelity" && d.severity === "critical"));
});

test("HTTP Sidecar Bridge exposes Tier-3 generate-3d status & traversal guards cleanly", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-http-t3-"));
  const bridge = await startConnectApiBridge({
    port: 0,
    repoRoot: REPO_ROOT,
    targetDir: tmpDir,
  });
  try {
    const statusRes = await fetch(`${bridge.url}/api/tornus/assets/generate-3d/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { configured: boolean; availableProviders: string[] };
    assert.equal(typeof statusJson.configured, "boolean");
    assert.ok(Array.isArray(statusJson.availableProviders));

    // Path traversal against generated-3d endpoint returns 400
    const badFileRes = await fetch(`${bridge.url}/api/tornus/assets/generated-3d/invalid-name.glb`);
    assert.equal(badFileRes.status, 400);

    // Missing prompt on generate-3d returns 400
    const badGenRes = await fetch(`${bridge.url}/api/tornus/assets/generate-3d`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "" }),
    });
    assert.equal(badGenRes.status, 400);

    // Fidelity profile API (GET + live POST switch + invalid profile 400)
    const fidGet = await fetch(`${bridge.url}/api/tornus/fidelity`);
    assert.equal(fidGet.status, 200);
    const fidGetJson = (await fidGet.json()) as { fidelityProfile: string; profiles: Record<string, unknown> };
    assert.equal(fidGetJson.fidelityProfile, "balanced");
    assert.ok(fidGetJson.profiles.performance && fidGetJson.profiles.cinematic);

    const fidPost = await fetch(`${bridge.url}/api/tornus/fidelity`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile: "cinematic" }),
    });
    assert.equal(fidPost.status, 200);
    const fidPostJson = (await fidPost.json()) as { fidelityProfile: string; spec: { textureResolution: string } };
    assert.equal(fidPostJson.fidelityProfile, "cinematic");
    assert.equal(fidPostJson.spec.textureResolution, "2k");

    const fidBad = await fetch(`${bridge.url}/api/tornus/fidelity`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile: "hyper-invalid" }),
    });
    assert.equal(fidBad.status, 400);
  } finally {
    await bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("User-Controlled Fidelity Profiles infer intent, produce honest experience forecasts, and compile cleanly in HUD", () => {
  assert.equal(FIDELITY_PROFILES.performance.foliageLod, 3);
  assert.equal(FIDELITY_PROFILES.balanced.maxPolycount, 150_000);
  assert.equal(FIDELITY_PROFILES.cinematic.foliageLod, 1);
  assert.equal(FIDELITY_PROFILES.cinematic.textureResolution, "2k");

  const ultraAsk = resolveFidelityIntent(
    "Create museum-quality Roman marble statues and photorealistic olive trees in the fort",
    "balanced"
  );
  assert.equal(ultraAsk.activeProfile, "balanced");
  assert.equal(ultraAsk.suggestedProfile, "cinematic");
  assert.equal(ultraAsk.userExplicitlySignaled, true);
  assert.match(ultraAsk.experienceForecast, /MacBook Air/i);
  assert.match(ultraAsk.representationSummary, /Foliage\/Scans/);

  const fastAsk = resolveFidelityIntent(
    "Spawn a huge crowd of 100 legionaries at smooth 60fps",
    "balanced"
  );
  assert.equal(fastAsk.suggestedProfile, "performance");
  assert.equal(fastAsk.userExplicitlySignaled, true);

  // Generated HUD script includes the Detail selector and Plan Review fidelity controls cleanly
  const hudCode = buildHudScript("world");
  assert.match(hudCode, /fidelity-btn/);
  assert.match(hudCode, /\/api\/tornus\/fidelity/);
  assert.match(hudCode, /Detail Plan:/);
});

test("Generalizable Character Anatomy & Costume Fidelity Gate: real male/female morphs, rigid armor, draped skirts, era-safe assets & reference-paired VLM critique", async () => {
  // 1. Universal era inference & community anachronism/tiptoe-heel guard
  assert.equal(inferCharacterEra("1st century Roman legionary"), "ancient");
  assert.equal(inferCharacterEra("Edo period samurai"), "medieval");
  assert.equal(inferCharacterEra("stand-up comedian"), "modern");

  // Blocks modern tactical combat boots on ancient soldiers and tiptoe high-heeled female boots on flat rigs
  assert.equal(isCommunityAssetCompatible({ id: "11", title: "Combat boots", category: "shoes" }, "ancient").ok, false);
  assert.equal(isCommunityAssetCompatible({ id: "1738", title: "Ankle Boots Female", category: "shoes" }, "modern").ok, false);
  assert.equal(isCommunityAssetCompatible({ id: "1669", title: "Blunt Bob", category: "hair" }, "modern").ok, true);

  // 2. Dynamic zero-hardcoding Wikimedia reference fetcher (with mock fetch — works for ANY subject!)
  const tmpRef = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-charref-"));
  try {
    const tinyJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const mockFetch: typeof fetch = (async (url) => {
      const s = String(url);
      if (s.includes("en.wikipedia.org/w/api.php")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "1": {
                  index: 1,
                  title: "Samurai armour",
                  extract: "Layered iron and lacquered leather lamellar plates worn over a draped hakama.",
                  thumbnail: { source: "https://upload.wikimedia.org/wikipedia/commons/samurai_ref.jpg" },
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(tinyJpg, { status: 200, headers: { "Content-Type": "image/jpeg" } });
    }) as typeof fetch;

    const dossier = await fetchDynamicCharacterReferences("Edo period samurai", tmpRef, { fetchImpl: mockFetch });
    assert.equal(dossier.era, "medieval");
    assert.equal(dossier.photos.length, 1);
    assert.ok(dossier.photos[0]!.localPath && fs.existsSync(dossier.photos[0]!.localPath));

    // 3. Compiled male armored soldier vs female blazer comedian pass all deterministic anatomy & costume fidelity audits!
    const compiler = new TornusCharacterCompiler(REPO_ROOT);
    const maleSoldier = await compiler.compile({
      name: "Test Centurion",
      role: "Roman Centurion",
      gender: "male",
      offlineOnly: true,
      animations: ["idle", "walk", "salute"],
    });
    assert.equal(maleSoldier.fidelityAudit?.passed, true, `Male fidelity failed: ${maleSoldier.fidelityAudit?.issues.join("; ")}`);
    assert.equal(maleSoldier.fidelityAudit?.genderMorphApplied, true, "Male MakeHuman morph MUST apply!");
    assert.ok(
      maleSoldier.fidelityAudit?.appliedMorphTargets.some((t) => /caucasian-male-young/i.test(t)),
      `Expected real male morph target, got ${JSON.stringify(maleSoldier.fidelityAudit?.appliedMorphTargets)}`
    );
    assert.equal(maleSoldier.fidelityAudit?.hasRigidArmorGeometry, true);
    assert.equal(maleSoldier.fidelityAudit?.hasDrapedSkirt, true);
    assert.equal(maleSoldier.fidelityAudit?.footwearArchitecture, "calcei_boots");
    assert.ok(maleSoldier.materialNames.includes("lorica_hamata_mail"));
    assert.ok(maleSoldier.materialNames.includes("officer_pteruges"));
    assert.ok(maleSoldier.materialNames.includes("phalerae_medals"));
    assert.ok(maleSoldier.materialNames.includes("officer_baldric"));
    assert.ok(maleSoldier.materialNames.includes("pugio_dagger_scabbard"));
    assert.ok((maleSoldier.fidelityAudit?.maxFootGroundGapMeters ?? 1) <= 0.012);

    const femaleComedian = await compiler.compile({
      name: "Test Comedian",
      role: "stand-up comedian",
      gender: "female",
      offlineOnly: true,
      animations: ["idle", "talk"],
    });
    assert.equal(femaleComedian.fidelityAudit?.passed, true);
    assert.equal(femaleComedian.fidelityAudit?.genderMorphApplied, true);
    assert.equal(femaleComedian.fidelityAudit?.footwearArchitecture, "flat_shoes");
    assert.ok(
      (maleSoldier.fidelityAudit?.shoulderToHipRatio ?? 0) > (femaleComedian.fidelityAudit?.shoulderToHipRatio ?? 9),
      `Expected male shoulder-to-hip (${maleSoldier.fidelityAudit?.shoulderToHipRatio}) > female (${femaleComedian.fidelityAudit?.shoulderToHipRatio})`
    );

    // 4. Reference-Paired VisionCritic attaches real reference photo and caps critical costume_fidelity <= 58
    let attachedImageCount = 0;
    const critic = new VisionCriticClient(
      { provider: "gemini", resolvedProvider: "gemini", apiKey: "test-key", model: "gemini-test" },
      (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as any;
        attachedImageCount = (body.contents?.[0]?.parts ?? []).filter((p: any) => Boolean(p.inline_data)).length;
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        visualScore: 86,
                        summary: "Armor reads as painted-on skin and male silhouette looks female.",
                        defects: [
                          {
                            severity: "critical",
                            category: "costume_fidelity",
                            message: "Painted-on body armor and anachronistic modern combat boots.",
                            suggestedFix: "Use rigid layered armor plates and era-accurate strapped sandals.",
                          },
                        ],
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
    const tinyPngB64 = encodeRgbaToPng(2, 2, new Uint8Array(16).fill(140)).toString("base64");
    const ticket = await critic.critique({
      pass: 1,
      maxPasses: 3,
      targetScore: 85,
      referencePhotoPaths: [dossier.photos[0]!.localPath!],
      probe: {
        ok: true,
        mode: "viewport",
        renderMs: 10,
        imageBase64: tinyPngB64,
        mimeType: "image/png",
      },
    });
    assert.equal(attachedImageCount, 2, "Expected both live render AND real reference photo attached to VLM");
    assert.equal(ticket.converged, false);
    assert.ok(ticket.score <= 58, `Expected critical costume_fidelity score cap <= 58, got ${ticket.score}`);
  } finally {
    fs.rmSync(tmpRef, { recursive: true, force: true });
  }
});

test("Universal Object Realism, XPBD Cloth Drape, Silhouette LOD Decimation & Tier-3 Gradio 5 Multipart Upload", async () => {
  // 1. Universal Object Realism classification across non-polygonal vs architectural classes
  assert.equal(classifySceneObjectRealism("tailored navy blazer jacket").materialClass, "cloth_draped");
  assert.equal(classifySceneObjectRealism("red Roman fort banner").requiresClothSimulation, true);
  assert.equal(classifySceneObjectRealism("forged imperial helmet and breastplate").materialClass, "rigid_crafted_gear");
  assert.equal(classifySceneObjectRealism("forged imperial helmet and breastplate").requiresRigidBoneMount, true);
  assert.equal(classifySceneObjectRealism("olive tree and standing horse").materialClass, "organic_sculpted");
  assert.equal(classifySceneObjectRealism("stone fort rampart wall").allowPolygonalPrimitives, true);

  // Decoupled build-time vs runtime budget across Fast / Balanced / Ultra
  const fastBudget = getClothAndLodBudgetForProfile("performance");
  const balBudget = getClothAndLodBudgetForProfile("balanced");
  const ultraBudget = getClothAndLodBudgetForProfile("cinematic");
  assert.equal(fastBudget.bakeCompileTimeClothDrape, true);
  assert.equal(fastBudget.liveClothMaxInstances, 0);
  assert.equal(fastBudget.characterLod, "mid");
  assert.equal(balBudget.liveClothMaxInstances, 3);
  assert.equal(ultraBudget.liveClothMaxInstances, 8);
  assert.equal(FIDELITY_PROFILES.performance.liveClothMaxInstances, 0);
  assert.equal(FIDELITY_PROFILES.balanced.liveClothMaxInstances, 3);
  assert.equal(FIDELITY_PROFILES.cinematic.liveClothMaxInstances, 8);

  // 2. Real XPBD cloth gravity drape + anatomical capsule collision projection
  const pos: number[] = [];
  const norm: number[] = [];
  const indices: number[] = [];
  const cols = 4;
  const rows = 5;
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      pos.push((c / cols - 0.5) * 0.4, 1.2 - (r / rows) * 0.5, 0.05);
      norm.push(0, 0, 1);
    }
  }
  const stride = cols + 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * stride + c;
      indices.push(a, a + stride, a + stride + 1, a, a + stride + 1, a + 1);
    }
  }
  const pinned = new Set<number>([0, 1, 2, 3, 4]);
  const cap = { name: "torso", a: [0, 0.85, 0] as [number, number, number], b: [0, 1.15, 0] as [number, number, number], radius: 0.14 };
  const mesh = { pos: [...pos], norm: [...norm], indices };
  const bakeRes = bakeXpbdClothOntoMesh(mesh, { pinnedVertices: pinned, colliders: [cap], frames: 16, collisionMargin: 0.01 });
  assert.ok(bakeRes.simulatedVertices > 15);
  assert.ok(bakeRes.maxDisplacementMeters > 0.05, `Expected cloth to drape & project outside capsule, got ${bakeRes.maxDisplacementMeters}`);
  // Pinned top vertices MUST stay strictly locked; unpinned vertices near capsule MUST clear radius + margin
  assert.ok(Math.abs(mesh.pos[1] - 1.2) < 1e-5);
  const midVertIdx = 3 * stride + 2;
  const distFromAxis = Math.hypot(mesh.pos[midVertIdx * 3], mesh.pos[midVertIdx * 3 + 2]);
  assert.ok(distFromAxis >= 0.145, `Expected XPBD collision push-out >= 0.145m, got ${distFromAxis}`);

  // Direct stepXpbdCloth smoke test with buildBodyCapsuleColliders
  const bodyCaps = buildBodyCapsuleColliders({
    boneWorldPos: { pelvis: [0, 0.94, 0], spine_01: [0, 1.07, 0], spine_02: [0, 1.24, 0], spine_03: [0, 1.40, 0] },
    torsoProfile: { hipRx: 0.17, hipRz: 0.12, waistRx: 0.15, waistRz: 0.11, chestRx: 0.19, chestRz: 0.13, shldRx: 0.21 },
    sH: 1.0,
  });
  assert.ok(bodyCaps.length >= 9);
  const state = createXpbdClothState({ positions: pos, indices, pinnedVertices: pinned });
  stepXpbdCloth(state, { dt: 1 / 60, substeps: 2, colliders: bodyCaps });
  assert.ok(Math.abs(state.positions[1] - 1.2) < 1e-5);

  // 3. Real silhouette-preserving LOD decimation + honest assetProvenance + XPBD cloth bake stats
  const compiler = new TornusCharacterCompiler(REPO_ROOT);
  const hero = await compiler.compile({ name: "LOD Centurion", role: "Roman Centurion", lod: "hero", offlineOnly: true });
  const mid = await compiler.compile({ name: "LOD Centurion", role: "Roman Centurion", lod: "mid", offlineOnly: true });
  const crowd = await compiler.compile({ name: "LOD Centurion", role: "Roman Centurion", lod: "crowd", offlineOnly: true });
  assert.ok(mid.triangleCount < hero.triangleCount, `Expected mid (${mid.triangleCount}) < hero (${hero.triangleCount})`);
  assert.ok(crowd.triangleCount < mid.triangleCount, `Expected crowd (${crowd.triangleCount}) < mid (${mid.triangleCount})`);
  assert.equal(hero.fidelityAudit?.lod, "hero");
  assert.equal(mid.fidelityAudit?.lod, "mid");
  assert.ok((hero.fidelityAudit?.clothBakedVertices ?? 0) > 50, "Expected compile-time XPBD cloth drape vertices");
  assert.equal(hero.fidelityAudit?.assetProvenance?.body, "tier2_cc0_artist_mesh");
  assert.equal(hero.fidelityAudit?.assetProvenance?.lower, "xpbd_simulated_cloth");
  assert.equal(hero.fidelityAudit?.assetProvenance?.torso, "rigid_anatomical_shell");
  assert.equal(validateGlb20(fs.readFileSync(crowd.diskPath)).valid, true);
  assert.equal(decimatePrimitiveForLod({ name: "tiny", pos: [0, 0, 0], norm: [0, 1, 0], uv: [0, 0], joints: [0, 0, 0, 0], weights: [1, 0, 0, 0], indices: [0, 0, 0] }, "crowd").name, "tiny");

  // 4. Upgraded Tier-3 hf-space Gradio 5 multipart upload + /info parameter binding
  const validGlb = fs.readFileSync(crowd.diskPath);
  const tmpHf = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-hf5-"));
  try {
    let sawMultipartUpload = false;
    let sawFileData = false;
    const mockFetch: typeof fetch = (async (url, init) => {
      const s = String(url);
      if (s.endsWith("/gradio_api/upload")) {
        sawMultipartUpload = init?.method === "POST";
        return new Response(JSON.stringify(["/tmp/gradio/ref.png"]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (s.endsWith("/gradio_api/info")) {
        return new Response(
          JSON.stringify({
            named_endpoints: {
              "/shape_generation": {
                parameters: [
                  { parameter_name: "image", component: "Image", parameter_default: null },
                  { parameter_name: "steps", component: "Slider", parameter_default: 30 },
                ],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (s.endsWith("/gradio_api/call/shape_generation")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { data?: Array<Record<string, unknown>> };
        sawFileData = body.data?.[0]?.path === "/tmp/gradio/ref.png";
        return new Response(JSON.stringify({ event_id: "evt_123" }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (s.includes("/gradio_api/call/shape_generation/evt_123")) {
        return new Response('event: complete\ndata: [{"url": "https://mock.hf.space/out/helmet.glb"}]\n', { status: 200 });
      }
      return new Response(validGlb, { status: 200, headers: { "Content-Type": "model/gltf-binary" } });
    }) as typeof fetch;

    const gen = new TornusMesh3dGenerator(tmpHf, {
      env: { TORNUS_MESH3D_HF_SPACE: "https://mock.hf.space", HF_TOKEN: "hf_test" },
      fetchImpl: mockFetch,
    });
    const pngUri = `data:image/png;base64,${encodeRgbaToPng(2, 2, new Uint8Array(16).fill(180)).toString("base64")}`;
    const res = await gen.generate({ prompt: "Imperial Roman galea helmet", referenceImageUrl: pngUri });
    assert.equal(res.ok, true);
    assert.equal(sawMultipartUpload, true);
    assert.equal(sawFileData, true);
  } finally {
    fs.rmSync(tmpHf, { recursive: true, force: true });
  }
});

test("Zero-key Objaverse 798k GLB provider + universal GLB parser/bone-mounter + ankle/belt/sandal invariants", async () => {
  // 1. SSRF allowlist & zero-key provider registration for Objaverse + Sketchfab public search index
  assert.equal(
    assertAllowedUpstreamUrl("https://api.sketchfab.com/v3/search?type=models&q=roman+helmet").hostname,
    "api.sketchfab.com"
  );
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-obv-"));
  try {
    const bridge = new AssetBridge(tmpDir);
    const providers = bridge.getProviders();
    assert.ok(
      providers.some((p) => p.id === "objaverse" && p.requiresKey === false && p.kinds.includes("model")),
      "Expected zero-key 'objaverse' 3D model provider in AssetBridge.getProviders()"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2. Universal pure-Node GLB parser + helmet/sidearm bone-mounter on synthetic multi-cluster GLB with embedded JPEG
  const makeBoxGlb = (boxes: Array<{ min: [number, number, number]; max: [number, number, number] }>, includeJpeg = true): Buffer => {
    const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0xff, 0xd9]);
    const binParts: Buffer[] = [];
    let binOff = 0;
    const bufferViews: any[] = [];
    const accessors: any[] = [];
    const addBv = (buf: Buffer, target?: number) => {
      const pad = (4 - (binOff % 4)) % 4;
      if (pad) { binParts.push(Buffer.alloc(pad)); binOff += pad; }
      const idx = bufferViews.length;
      bufferViews.push({ buffer: 0, byteOffset: binOff, byteLength: buf.length, ...(target ? { target } : {}) });
      binParts.push(buf);
      binOff += buf.length;
      return idx;
    };
    const imgBv = includeJpeg ? addBv(tinyJpeg) : -1;
    const meshes: any[] = [];
    const nodes: any[] = [];
    for (let bi = 0; bi < boxes.length; bi++) {
      const [x0, y0, z0] = boxes[bi].min;
      const [x1, y1, z1] = boxes[bi].max;
      const pos = new Float32Array([
        x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
        x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
      ]);
      const uv = new Float32Array(16);
      const idx = new Uint16Array([
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
        0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
        0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
      ]);
      const pAcc = accessors.length;
      accessors.push({ bufferView: addBv(Buffer.from(pos.buffer), 34962), componentType: 5126, count: 8, type: "VEC3", min: [x0, y0, z0], max: [x1, y1, z1] });
      const uAcc = accessors.length;
      accessors.push({ bufferView: addBv(Buffer.from(uv.buffer), 34962), componentType: 5126, count: 8, type: "VEC2" });
      const iAcc = accessors.length;
      accessors.push({ bufferView: addBv(Buffer.from(idx.buffer), 34963), componentType: 5123, count: idx.length, type: "SCALAR" });
      meshes.push({ name: `part_${bi}`, primitives: [{ attributes: { POSITION: pAcc, TEXCOORD_0: uAcc }, indices: iAcc, material: 0 }] });
      nodes.push({ name: `node_${bi}`, mesh: bi });
    }
    const binPad = (4 - (binOff % 4)) % 4;
    if (binPad) { binParts.push(Buffer.alloc(binPad)); binOff += binPad; }
    const bin = Buffer.concat(binParts, binOff);
    const gltf: any = {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: nodes.map((_, i) => i) }],
      nodes,
      meshes,
      materials: [{
        name: "mat0",
        pbrMetallicRoughness: {
          baseColorFactor: [1, 1, 1, 1],
          ...(includeJpeg ? { baseColorTexture: { index: 0 } } : {}),
        },
      }],
      ...(includeJpeg ? { images: [{ bufferView: imgBv, mimeType: "image/jpeg" }], textures: [{ source: 0 }] } : {}),
      accessors,
      bufferViews,
      buffers: [{ byteLength: bin.length }],
    };
    let json = Buffer.from(JSON.stringify(gltf), "utf-8");
    const jPad = (4 - (json.length % 4)) % 4;
    if (jPad) json = Buffer.concat([json, Buffer.alloc(jPad, 0x20)]);
    const total = 12 + 8 + json.length + 8 + bin.length;
    const out = Buffer.alloc(total);
    out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total, 8);
    out.writeUInt32LE(json.length, 12); out.writeUInt32LE(0x4e4f534a, 16); json.copy(out, 20);
    out.writeUInt32LE(bin.length, 20 + json.length); out.writeUInt32LE(0x004e4942, 24 + json.length); bin.copy(out, 28 + json.length);
    return out;
  };

  // Synthetic 2-cluster side-by-side sword + scabbard turntable GLB -> auto-resheathes and mounts outboard of hip!
  const sidearmGlb = makeBoxGlb([
    { min: [-0.30, -0.90, -0.02], max: [-0.14, 0.48, 0.02] }, // scabbard at X=-0.22
    { min: [0.22, -0.82, -0.04], max: [0.36, 0.96, 0.04] },   // sword + hilt at X=+0.29
  ]);
  const parsedSidearm = parseGlb20Meshes(sidearmGlb);
  assert.equal(parsedSidearm.ok, true);
  assert.equal(parsedSidearm.texturedPrimitives, 2);
  assert.equal(parsedSidearm.primitives[0].baseColorMime, "image/jpeg");

  const mountedSword = mountGlbSidearmToHip(sidearmGlb, {
    pelvisBoneIndex: 1,
    side: "left",
    hipOuterX: 0.19,
    pelvisY: 0.96,
    pelvisZ: 0.0,
    targetLengthMeters: 0.66,
    heightScale: 1.0,
  });
  assert.equal(mountedSword.ok, true);
  assert.equal(mountedSword.resheathed, true, "Expected side-by-side sword+scabbard to auto-resheathe");
  let minSwordX = Infinity;
  for (const p of mountedSword.primitives) {
    assert.equal(p.baseColorMime, "image/jpeg");
    for (let i = 0; i < p.pos.length; i += 3) minSwordX = Math.min(minSwordX, p.pos[i]);
  }
  assert.ok(minSwordX >= 0.194, `Expected sidearm strictly outboard of hipOuterX=0.19, got minX=${minSwordX}`);

  // Synthetic open-face helmet GLB -> mounts cleanly above eye level on head bone!
  const helmetGlb = makeBoxGlb([
    { min: [-0.12, 0.02, -0.14], max: [0.12, 0.16, 0.12] },   // upper dome
    { min: [-0.12, -0.10, -0.16], max: [0.12, 0.02, -0.06] }, // solid rear neck-guard (-Z)
  ]);
  const mountedHelm = mountGlbHelmetToHead(helmetGlb, {
    headBoneIndex: 6,
    skullMinX: -0.08,
    skullMaxX: 0.08,
    skullMinZ: -0.095,
    skullForeheadZ: 0.105,
    skullEyeY: 1.655,
    skullCrownY: 1.775,
    skullChinY: 1.545,
    heightScale: 1.0,
  });
  assert.equal(mountedHelm.ok, true);
  assert.ok(
    mountedHelm.browRimY >= 1.665 && mountedHelm.browRimY <= 1.680,
    `Expected helmet brow rim seated on anatomical brow ridge above eyes (1.655), got ${mountedHelm.browRimY}`
  );
  assert.ok(
    mountedHelm.browOffsetAboveEyeMeters >= 0.010 && mountedHelm.browOffsetAboveEyeMeters <= 0.022,
    `Expected browOffsetAboveEyeMeters in [0.010, 0.022], got ${mountedHelm.browOffsetAboveEyeMeters}`
  );
  assert.equal(mountedHelm.primitives[0].joints[0], 6, "Expected helmet rigid-bound to head bone (6)");

  // 3. Offline Roman Legionary compiled GLB verifies body-conformal sandals + snug waist belt + valid GLB
  const compiler = new TornusCharacterCompiler(REPO_ROOT);
  const leg = await compiler.compile({
    name: "Gaius Conformal Test",
    role: "Roman Legionary",
    gender: "male",
    offlineOnly: true,
    animations: ["idle"],
  });
  assert.equal(leg.ok, true);
  assert.equal(leg.fidelityAudit?.passed, true, `Expected clean audit, got: ${leg.fidelityAudit?.issues.join("; ")}`);
  assert.ok(leg.materialNames.includes("footwear_caligae_sandals"));
  assert.ok(leg.materialNames.includes("footwear_leather_laces"));
  assert.ok(leg.materialNames.includes("military_leather_belt"));
  assert.equal(validateGlb20(fs.readFileSync(leg.diskPath)).valid, true);
});

test("Snug helmet sizing, full-set torso cuirass extraction, hand-socket mount, and failing geometric audit controls", () => {
  const makeSyntheticGlb = (boxes: Array<{ min: [number, number, number]; max: [number, number, number] }>): Buffer => {
    const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0xff, 0xd9]);
    const binParts: Buffer[] = [];
    let binOff = 0;
    const bufferViews: any[] = [];
    const accessors: any[] = [];
    const addBv = (buf: Buffer, target?: number) => {
      const pad = (4 - (binOff % 4)) % 4;
      if (pad) { binParts.push(Buffer.alloc(pad)); binOff += pad; }
      const idx = bufferViews.length;
      bufferViews.push({ buffer: 0, byteOffset: binOff, byteLength: buf.length, ...(target ? { target } : {}) });
      binParts.push(buf);
      binOff += buf.length;
      return idx;
    };
    const imgBv = addBv(tinyJpeg);
    const meshes: any[] = [];
    const nodes: any[] = [];
    for (let bi = 0; bi < boxes.length; bi++) {
      const [x0, y0, z0] = boxes[bi].min;
      const [x1, y1, z1] = boxes[bi].max;
      const pos = new Float32Array([
        x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
        x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
      ]);
      const uv = new Float32Array(16);
      const idx = new Uint16Array([
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
        0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
        0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
      ]);
      const pAcc = accessors.length;
      accessors.push({ bufferView: addBv(Buffer.from(pos.buffer), 34962), componentType: 5126, count: 8, type: "VEC3", min: [x0, y0, z0], max: [x1, y1, z1] });
      const uAcc = accessors.length;
      accessors.push({ bufferView: addBv(Buffer.from(uv.buffer), 34962), componentType: 5126, count: 8, type: "VEC2" });
      const iAcc = accessors.length;
      accessors.push({ bufferView: addBv(Buffer.from(idx.buffer), 34963), componentType: 5123, count: idx.length, type: "SCALAR" });
      meshes.push({ name: `part_${bi}`, primitives: [{ attributes: { POSITION: pAcc, TEXCOORD_0: uAcc }, indices: iAcc, material: 0 }] });
      nodes.push({ name: `node_${bi}`, mesh: bi });
    }
    const binPad = (4 - (binOff % 4)) % 4;
    if (binPad) { binParts.push(Buffer.alloc(binPad)); binOff += binPad; }
    const bin = Buffer.concat(binParts, binOff);
    const gltf: any = {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: nodes.map((_, i) => i) }],
      nodes,
      meshes,
      materials: [{ name: "mat0", pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: 0 } } }],
      images: [{ bufferView: imgBv, mimeType: "image/jpeg" }],
      textures: [{ source: 0 }],
      accessors,
      bufferViews,
      buffers: [{ byteLength: bin.length }],
    };
    let json = Buffer.from(JSON.stringify(gltf), "utf-8");
    const jPad = (4 - (json.length % 4)) % 4;
    if (jPad) json = Buffer.concat([json, Buffer.alloc(jPad, 0x20)]);
    const total = 12 + 8 + json.length + 8 + bin.length;
    const out = Buffer.alloc(total);
    out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total, 8);
    out.writeUInt32LE(json.length, 12); out.writeUInt32LE(0x4e4f534a, 16); json.copy(out, 20);
    out.writeUInt32LE(bin.length, 20 + json.length); out.writeUInt32LE(0x004e4942, 24 + json.length); bin.copy(out, 28 + json.length);
    return out;
  };

  // 1. Snug helmet sizing invariant (<= 1.24x skull width, no bobblehead bloat!)
  const helmetGlb = makeSyntheticGlb([
    { min: [-0.11, 0.01, -0.13], max: [0.11, 0.15, 0.11] },
    { min: [-0.11, -0.09, -0.15], max: [0.11, 0.01, -0.05] },
  ]);
  const mountedHelm = mountGlbHelmetToHead(helmetGlb, {
    headBoneIndex: 6,
    skullMinX: -0.08,
    skullMaxX: 0.08,
    skullMinZ: -0.095,
    skullForeheadZ: 0.105,
    skullEyeY: 1.655,
    skullCrownY: 1.775,
    skullChinY: 1.545,
    heightScale: 1.0,
  });
  assert.equal(mountedHelm.ok, true);
  assert.ok(
    mountedHelm.helmetToSkullWidthRatio > 1.05 && mountedHelm.helmetToSkullWidthRatio <= 1.24,
    `Expected snug helmetToSkullWidthRatio in (1.05, 1.24], got ${mountedHelm.helmetToSkullWidthRatio}`
  );

  // 2. Full-body armor showcase extraction isolates ONLY torso cuirass (drops helmet, vambraces, greaves, cape!)
  const fullArmorGlb = makeSyntheticGlb([
    { min: [-0.12, 1.52, -0.12], max: [0.12, 1.80, 0.12] }, // Helmet (top, excluded)
    { min: [-0.19, 0.96, -0.14], max: [0.19, 1.42, 0.15] }, // Central Muscle Cuirass (KEPT!)
    { min: [-0.45, 0.95, -0.08], max: [0.45, 1.18, 0.08] }, // Wide floating vambraces (excluded)
    { min: [-0.16, 0.05, -0.09], max: [0.16, 0.50, 0.09] }, // Leg greaves (bottom, excluded)
    { min: [-0.28, 0.25, -0.25], max: [0.28, 1.45, -0.16] }, // Full-length cape (tall, excluded)
  ]);
  const mountedCuirass = mountGlbTorsoCuirass(fullArmorGlb, {
    spine1BoneIndex: 2,
    spine2BoneIndex: 3,
    spine3BoneIndex: 4,
    pelvisY: 0.94,
    spine2Y: 1.24,
    spine3Y: 1.40,
    neckY: 1.48,
    torsoCenterZ: 0.01,
    chestHalfWidthX: 0.165,
    chestHalfDepthZ: 0.115,
    armholeHalfX: 0.16,
    heightScale: 1.0,
  });
  assert.equal(mountedCuirass.ok, true);
  assert.equal(mountedCuirass.extractedFromFullSet, true);
  assert.equal(mountedCuirass.keptPrimitives, 1, "Expected exactly 1 central cuirass primitive extracted from full set");
  assert.ok(
    [2, 3, 4].includes(mountedCuirass.primitives[0].joints[0]),
    `Expected cuirass bound to spine bone (2/3/4), got ${mountedCuirass.primitives[0].joints[0]}`
  );

  // 3. Hand-socket prop mounter aligns horizontal rifle along +Z and rigid-binds to hand_r (14)
  const rifleGlb = makeSyntheticGlb([{ min: [-0.45, -0.06, -0.03], max: [0.45, 0.06, 0.03] }]);
  const mountedRifle = mountGlbToHandSocket(rifleGlb, {
    handBoneIndex: 14,
    handWorldPos: [-0.24, 0.88, 0.05],
    axis: "forward",
    targetLengthMeters: 0.90,
  });
  assert.equal(mountedRifle.ok, true);
  assert.equal(mountedRifle.primitives[0].joints[0], 14);
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = 2; i < mountedRifle.primitives[0].pos.length; i += 3) {
    minZ = Math.min(minZ, mountedRifle.primitives[0].pos[i]);
    maxZ = Math.max(maxZ, mountedRifle.primitives[0].pos[i]);
  }
  assert.ok(Math.abs(maxZ - minZ - 0.90) < 0.05, `Expected rifle aligned along Z with length ~0.90m, got ${(maxZ - minZ).toFixed(3)}m`);

  // 4. Mandatory FAILING controls in auditCompiledCharacterFidelity!
  const style = resolveCharacterStyleDefaults({ name: "Test Legionary", role: "Roman Legionary", gender: "male" });
  const failingAudit = auditCompiledCharacterFidelity({
    style,
    mhBody: null,
    primitives: [{ name: "test", baseColor: [1, 1, 1, 1], metallic: 0, roughness: 0.5, pos: [0, 0, 0], norm: [0, 1, 0], uv: [0, 0], joints: [0, 0, 0, 0], weights: [1, 0, 0, 0], indices: [0] }],
    hasRigidArmorGeometry: true,
    hasDrapedSkirt: true,
    helmetToSkullWidthRatio: 1.48,
    sidearmAttachmentGapMeters: 0.09,
    glbByteLength: 42 * 1024 * 1024,
    targetGlbMaxBytes: 16 * 1024 * 1024,
    anachronismBlocked: [],
  });
  assert.equal(failingAudit.passed, false, "Failing control MUST fail when helmet is oversized, sidearm floats, and GLB exceeds budget");
  assert.equal(failingAudit.glbByteBudgetOk, false);
  assert.ok(failingAudit.issues.some((i) => /helmet/i.test(i)), "Expected helmet ratio failure");
  assert.ok(failingAudit.issues.some((i) => /sidearm/i.test(i)), "Expected floating sidearm failure");
  assert.ok(failingAudit.issues.some((i) => /byte budget/i.test(i)), "Expected GLB byte budget failure");
});

test("Pure-Node hardware-adaptive PNG texture budgeting preserves alpha & renormalizes tangent-space normals", () => {
  assert.equal(getTextureBudgetForProfile("performance", "hero").maxDiffuseDim, 512);
  assert.equal(getTextureBudgetForProfile("balanced", "hero").maxDiffuseDim, 1024);
  assert.equal(getTextureBudgetForProfile("cinematic", "hero").maxDiffuseDim, 2048);

  // Build a synthetic 256x256 RGBA tangent-space normal map with semi-transparent border
  const w = 256;
  const h = 256;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      rgba[o] = 180; // tilted +X normal
      rgba[o + 1] = 128;
      rgba[o + 2] = 220; // +Z normal
      rgba[o + 3] = x < 128 ? 255 : 0; // crisp alpha half-plane
    }
  }
  const bigPng = encodeRgbaToPng(w, h, rgba);
  assert.deepEqual(inspectPngDimensions(bigPng), { width: 256, height: 256 });

  const down = downscalePngIfOversized(bigPng, 64, { renormalizeNormals: true });
  assert.equal(down.resized, true);
  assert.deepEqual(down.newDims, [64, 64]);
  assert.ok(down.buffer.byteLength < bigPng.byteLength, "Expected downscaled PNG to be smaller");

  const dec = decodePng8Bit(down.buffer);
  assert.ok(dec, "Expected downscaled PNG to decode cleanly");
  assert.equal(dec.width, 64);
  assert.equal(dec.height, 64);
  // Check interior opaque pixel normal is unit-length (nx^2 + ny^2 + nz^2 ~= 1)
  const oOpaque = (32 * 64 + 16) * dec.bpp;
  const nx = (dec.pixels[oOpaque] / 255) * 2 - 1;
  const ny = (dec.pixels[oOpaque + 1] / 255) * 2 - 1;
  const nz = (dec.pixels[oOpaque + 2] / 255) * 2 - 1;
  const len = Math.hypot(nx, ny, nz);
  assert.ok(Math.abs(len - 1) < 0.04, `Expected renormalized unit normal length ~1.0, got ${len.toFixed(3)}`);
  assert.equal(dec.pixels[oOpaque + 3], 255, "Expected opaque alpha preserved");
  const oTrans = (32 * 64 + 48) * dec.bpp;
  assert.equal(dec.pixels[oTrans + 3], 0, "Expected transparent alpha preserved");
});

test("Compiled GLB embeds 5 glTF 2.0 facial morph targets cleanly on hero and mid LODs", async () => {
  const compiler = new TornusCharacterCompiler(REPO_ROOT);
  for (const lod of ["hero", "mid"] as const) {
    const res = await compiler.compile({
      name: `MorphCheck_${lod}`,
      role: "Stand-up comedian",
      gender: "female",
      lod,
      fidelityProfile: lod === "mid" ? "performance" : "balanced",
      offlineOnly: true,
      animations: ["idle", "talk"],
    });
    assert.equal(res.ok, true);
    assert.equal(res.fidelityAudit?.glbByteBudgetOk, true);
    const glb = fs.readFileSync(res.diskPath);
    const val = validateGlb20(glb);
    assert.equal(val.valid, true, `GLB validation failed for lod=${lod}: ${val.errors.join("; ")}`);

    // If MakeHuman expression targets are present on disk, verify meshes[0] carries all 5 morph targets & meshes[1] carries gear!
    const hasExprTargets = fs.existsSync(
      path.join(REPO_ROOT, ".tornus-cache/assets/makehuman/targets/expression/units/caucasian/mouth-open.target")
    );
    if (res.source === "makehuman-cc0" && hasExprTargets) {
      const skinMesh = val.json?.meshes?.[0];
      const targetNames: string[] = skinMesh?.extras?.targetNames ?? [];
      assert.deepEqual(targetNames, [
        "mouth_open",
        "mouth_purse",
        "mouth_smile",
        "blink_l",
        "blink_r",
        "hand_grip_r",
        "hand_grip_l",
      ]);
      assert.equal(skinMesh.primitives[0].targets?.length, 7);
      // Gear primitives live on meshes[1] with zero morph target overhead
      const gearMesh = val.json?.meshes?.[1];
      assert.ok(gearMesh && !gearMesh.weights, "Expected non-skin gear mesh to have zero morph bloat");

      // Parse with Three.js GLTFLoader to guarantee real WebGPU/Three.js compatibility!
      const loader = new GLTFLoader();
      const ab = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
      const gltf = await new Promise<any>((resolve, reject) => loader.parse(ab, "", resolve, reject));
      let foundMorphDict: Record<string, number> | null = null;
      gltf.scene.traverse((o: any) => {
        if (o.isSkinnedMesh && o.morphTargetDictionary && Object.keys(o.morphTargetDictionary).length > 0) {
          foundMorphDict = o.morphTargetDictionary;
        }
      });
      assert.ok(foundMorphDict, `Expected Three.js GLTFLoader to expose morphTargetDictionary on lod=${lod}`);
      assert.equal(typeof (foundMorphDict as any).mouth_open, "number");
      assert.equal(typeof (foundMorphDict as any).blink_l, "number");
    }
  }
});

test("Objaverse grounding provider plumbing, 3-word relevance gate, and objectRealism formatting", () => {
  // 1. parseGroundingProbeJson preserves provider: "objaverse" on model queries
  const probe = parseGroundingProbeJson(
    JSON.stringify({
      sceneIntent: "additive",
      sceneIntentReason: "Add Roman supply props",
      fidelityChecklist: ["Wooden supply cart near barracks"],
      referenceQueries: [],
      assetQueries: [
        { query: "roman wooden cart", kind: "model", purpose: "Fort supply wagon", provider: "objaverse" },
      ],
    }),
    "Add a Roman supply cart to the fort",
    "world"
  );
  assert.equal(probe.assetQueries.length, 1);
  assert.equal(probe.assetQueries[0].provider, "objaverse");

  // 2. isRelevantPreFetchModelHit passes high-scoring 3-word Objaverse artist titles while rejecting Poly Haven mismatches
  assert.equal(
    isRelevantPreFetchModelHit("roman wooden supply cart", {
      id: "abcdef0123456789abcdef0123456789",
      provider: "objaverse",
      kind: "model",
      name: "Ancient Supply Cart",
      description: "Roman cart",
      tags: ["roman", "cart", "supply"],
      categories: ["vehicles"],
      license: "CC-BY 4.0",
      attribution: "Objaverse",
      score: 58,
    }),
    true
  );
  assert.equal(
    isRelevantPreFetchModelHit("vintage microphone", {
      id: "vintage_radio",
      provider: "polyhaven",
      kind: "model",
      name: "Vintage Radio Transceiver",
      description: "",
      tags: ["vintage", "radio"],
      categories: ["props"],
      license: "CC0",
      attribution: "Poly Haven",
      score: 65,
    }),
    false,
    "Poly Haven adjective-only mismatch must remain strictly rejected"
  );

  // 3. FIDELITY_PROFILES exposes maxEmbeddedTexturePx & formatGroundingForExecutor surfaces objectRealism + Objaverse
  assert.equal(FIDELITY_PROFILES.performance.maxEmbeddedTexturePx, 512);
  assert.equal(FIDELITY_PROFILES.balanced.maxEmbeddedTexturePx, 1024);
  assert.equal(FIDELITY_PROFILES.cinematic.maxEmbeddedTexturePx, 2048);

  const mockBundle: PreBuildGroundingBundle = {
    sceneIntent: "additive",
    sceneIntentReason: "Add fort garrison",
    objectRealism: [classifySceneObjectRealism("roman centurion cloak"), classifySceneObjectRealism("wooden supply cart")],
    fidelity: resolveFidelityIntent("populate with roman soldiers", "balanced"),
    references: [],
    assets: [],
    elapsedMs: 12,
    estimatedUsd: 0,
  };
  const expText = formatGroundingForExpander(mockBundle, "world");
  const execText = formatGroundingForExecutor(mockBundle, "world");
  assert.match(expText, /maxEmbeddedTexturePx=1024px/);
  assert.match(expText, /cloth_draped/);
  assert.match(execText, /provider: "objaverse"/);
  assert.match(execText, /1024px/);
});

test("Snap visual/historical clarity routing and Auto-Clarify default + GPU guidance in HUD", () => {
  // Broad visual/historical prompts without era/unit specifics -> ambiguous
  const vagueFort = heuristicRoute({ instruction: "populate this fort with Roman soldiers", hasSpecialist: false });
  assert.equal(vagueFort.clarity, "ambiguous");
  const vagueKnights = heuristicRoute({ instruction: "add medieval knights", hasSpecialist: false });
  assert.equal(vagueKnights.clarity, "ambiguous");

  // Specific historical prompts with explicit era/unit/attire -> clear
  const clearRoman = heuristicRoute({
    instruction: "Spawn a 1st-century Imperial Roman Centurion wearing lorica segmentata and crimson crest",
    hasSpecialist: false,
  });
  assert.equal(clearRoman.clarity, "clear");

  // HUD defaults Auto-Clarify ON, retains 1-click Skip, and shows GPU texture-cap guidance
  const hud = buildHudScript("world");
  assert.match(hud, /let smartClarifyEnabled = true;/);
  assert.match(hud, /Smart Clarify: Auto/);
  assert.match(hud, /clarifySkipBtn/);
  assert.match(hud, /512px textures/);
  assert.match(hud, /2048px textures/);
});

test("LookDevRunner passes cached reference photos and auto-framed hero close-ups into VisionCritic", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-lookdev-"));
  try {
    // Write a valid 16x16 PNG reference photo & dummy render frame
    const px = new Uint8Array(16 * 16 * 4);
    for (let i = 0; i < px.length; i += 4) { px[i] = 120; px[i + 1] = 140; px[i + 2] = 160; px[i + 3] = 255; }
    const pngBuf = encodeRgbaToPng(16, 16, px);
    const refPhotoPath = path.join(tmpDir, "roman_ref.png");
    fs.writeFileSync(refPhotoPath, pngBuf);

    const probeCameras: any[] = [];
    const mockAdapter: any = {
      id: "mock-three",
      kind: "threejs",
      renderProbe: async (req: any) => {
        probeCameras.push(req.camera ?? null);
        return {
          ok: true,
          mode: req.mode,
          renderMs: 12,
          mimeType: "image/png",
          imageBase64: pngBuf.toString("base64"),
          width: 16,
          height: 16,
          pixelStats: { width: 16, height: 16, meanR: 120, meanG: 140, meanB: 160, meanLuminance: 136, stdLuminance: 24, nonBlackRatio: 1, clippedHighlightRatio: 0, crushedShadowRatio: 0, meanSaturation: 0.2 },
          liveState: {
            world: {
              spatial: {
                entities: [
                  { name: "Roman Centurion", bounds: { min: [-0.3, 0, -0.2], max: [0.3, 1.82, 0.2] } },
                ],
              },
            },
          },
        };
      },
    };
    const mockSession: any = {
      getStatus: () => ({ primed: true }),
      getHostAdapter: () => mockAdapter,
      getRootDir: () => tmpDir,
      getCapabilities: () => ({ renderer: "threejs" }),
      getLastReferencePhotoPaths: () => [refPhotoPath],
      mutate: async () => { throw new Error("should not mutate in dryRun"); },
      undo: () => ({ undoneId: 0, revertedFiles: [], status: {} }),
    };

    const capturedInputs: any[] = [];
    const baseCritic = new VisionCriticClient(undefined);
    const spyCritic: any = {
      getStatus: () => baseCritic.getStatus(),
      critique: async (input: any, sig?: AbortSignal) => {
        capturedInputs.push(input);
        return baseCritic.critique(input, sig);
      },
    };

    const runner = new LookDevRunner(mockSession, spyCritic);
    const report = await runner.run({ dryRun: true, goal: "Inspect Roman centurion armor" });
    assert.equal(report.dryRun, true);
    assert.equal(capturedInputs.length, 1);
    assert.deepEqual(capturedInputs[0].referencePhotoPaths, [refPhotoPath]);
    assert.equal(capturedInputs[0].closeupImagePaths?.length, 2, "Expected upper & lower hero close-up probes captured");
    assert.equal(probeCameras.length, 3, "Expected 1 wide shot + 2 auto-framed hero close-up probes");
    assert.ok(probeCameras[1]?.lookAt && probeCameras[2]?.lookAt, "Expected lookAt coordinates on hero close-up cameras");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Seam-safe topological erosion, canonical head landmarks, anatomical finger grip, and failing seam/landmark controls", async () => {
  // 1. Topological 2-ring erosion preserves open seam boundaries in `shrinkPush`, culls deep interior & hard-culled soles
  const lineNeighbors: Array<Set<number>> = Array.from({ length: 8 }, (_, i) => {
    const s = new Set<number>();
    if (i > 0) s.add(i - 1);
    if (i < 7) s.add(i + 1);
    return s;
  });
  // Covered verts = [1,2,3,4,5,6] (0 and 7 are exposed skin); hardCulled = [1] (e.g. sole)
  const eroded = erodeCoveredBodyVertices(new Set([1, 2, 3, 4, 5, 6]), lineNeighbors, new Set([1]), 2);
  assert.equal(eroded.culled.has(1), true, "Hard-culled under-sole vertex must stay culled");
  assert.equal(eroded.culled.has(3), true, "Deep interior vertex must be culled");
  assert.equal(eroded.culled.has(4), true, "Deep interior vertex must be culled");
  assert.equal(eroded.culled.has(5), false, "2-ring boundary vertex near exposed skin must NOT be deleted");
  assert.equal(eroded.culled.has(6), false, "1-ring boundary vertex near exposed skin must NOT be deleted");
  assert.equal(eroded.shrinkPush.has(5), true, "Eroded boundary safety ring must receive shrink-push recess");
  assert.equal(eroded.shrinkPush.has(6), true, "Eroded boundary safety ring must receive shrink-push recess");

  // 2. Abraham Lincoln (19th_century, chin_beard, stovepipe, frock_coat) passes beard-below-lip, wrist, and collar continuity!
  const compiler = new TornusCharacterCompiler(REPO_ROOT);
  const lincoln = await compiler.compile({
    name: "Abraham Lincoln Landmark Test",
    role: "Abraham Lincoln 1860s statesman",
    gender: "male",
    heightMeters: 1.93,
    garment: "frock_coat",
    headgear: "stovepipe",
    facialHair: "chin_beard",
    offlineOnly: true,
    animations: ["idle", "talk"],
  });
  assert.equal(lincoln.ok, true);
  assert.equal(lincoln.fidelityAudit?.passed, true, `Lincoln audit failed: ${lincoln.fidelityAudit?.issues.join("; ")}`);
  assert.ok(
    (lincoln.fidelityAudit?.beardLipClearanceMeters ?? -1) >= 0,
    `Expected chin beard strictly below lower lip (>= 0), got ${lincoln.fidelityAudit?.beardLipClearanceMeters}`
  );
  assert.ok(
    (lincoln.fidelityAudit?.wristContinuityGapMeters ?? 9) <= 0.026,
    `Expected seamless wrist continuity (<= 0.026m), got ${lincoln.fidelityAudit?.wristContinuityGapMeters}`
  );
  assert.ok(
    (lincoln.fidelityAudit?.collarContinuityGapMeters ?? 9) <= 0.028,
    `Expected seamless collar continuity (<= 0.028m), got ${lincoln.fidelityAudit?.collarContinuityGapMeters}`
  );

  // 3. Armed mid-LOD Roman Legionary with baked `handGrip: "right"` passes collar continuity & curls right hand fingers!
  const openGuard = await compiler.compile({
    name: "Guard Open Hand Test",
    role: "Roman Legionary",
    lod: "mid",
    includeFacialMorphs: false,
    handGrip: "none",
    offlineOnly: true,
    animations: ["idle"],
  });
  const gripGuard = await compiler.compile({
    name: "Guard Fist Grip Test",
    role: "Roman Legionary",
    lod: "mid",
    includeFacialMorphs: false,
    handGrip: "right",
    offlineOnly: true,
    animations: ["idle"],
  });
  assert.equal(gripGuard.fidelityAudit?.passed, true, `Mid-LOD grip guard failed: ${gripGuard.fidelityAudit?.issues.join("; ")}`);
  assert.ok(
    (gripGuard.fidelityAudit?.collarContinuityGapMeters ?? 9) <= 0.028,
    `Expected continuous mid-LOD armored collar (<= 0.028m), got ${gripGuard.fidelityAudit?.collarContinuityGapMeters}`
  );
  // Compare compiled GLB buffers: baked `handGrip: "right"` must genuinely deform hand vertices (not a no-op)!
  const openGlb = fs.readFileSync(openGuard.diskPath);
  const gripGlb = fs.readFileSync(gripGuard.diskPath);
  assert.equal(validateGlb20(gripGlb).valid, true);
  assert.notEqual(openGlb.compare(gripGlb), 0, "Expected handGrip:'right' to bake anatomical finger-curl vertex deltas into GLB");

  // 4. Mandatory FAILING controls in auditCompiledCharacterFidelity: mouth-gag beard + perched-high helmet!
  const style = resolveCharacterStyleDefaults({ name: "Failing Landmark Test", role: "Roman Legionary", gender: "male" });
  const badLandmarks = auditCompiledCharacterFidelity({
    style,
    mhBody: null,
    primitives: [{ name: "test", baseColor: [1, 1, 1, 1], metallic: 0, roughness: 0.5, pos: [0, 0, 0], norm: [0, 1, 0], uv: [0, 0], joints: [0, 0, 0, 0], weights: [1, 0, 0, 0], indices: [0] }],
    hasRigidArmorGeometry: true,
    hasDrapedSkirt: true,
    helmetToSkullWidthRatio: 1.38,
    helmetBrowOffsetMeters: 0.044,
    beardLipClearanceMeters: -0.022,
    anachronismBlocked: [],
  });
  assert.equal(badLandmarks.passed, false, "Failing landmark control MUST fail!");
  assert.ok(badLandmarks.issues.some((i) => /brow offset/i.test(i)), "Expected high-perched helmet brow failure");
  assert.ok(badLandmarks.issues.some((i) => /chin beard/i.test(i)), "Expected mouth-gag beard failure");
  assert.ok(badLandmarks.issues.some((i) => /width ratio/i.test(i)), "Expected oversized helmet width ratio failure");

  // 5. Rule 3 (UV-seam integrity) + Rule 2 (enclosed helmet hair occlusion) + Rule 4 (mature/gaunt persona biometrics)
  const lincolnStyle = resolveCharacterStyleDefaults({
    name: "Abraham Lincoln",
    role: "1860s statesman",
  });
  assert.ok(lincolnStyle.age >= 0.72, `Expected mature age >= 0.72 for Lincoln, got ${lincolnStyle.age}`);
  assert.ok(lincolnStyle.weight <= 0.30, `Expected gaunt weight <= 0.30 for Lincoln, got ${lincolnStyle.weight}`);
  assert.equal(lincolnStyle.primaryColor, "#16171b", "Expected deep black 19th-century frock-coat palette");
  assert.ok(
    (lincoln.fidelityAudit?.maxSkinUvJump ?? 9) <= 0.22,
    `Expected preserved skin UV seams (<= 0.22), got ${lincoln.fidelityAudit?.maxSkinUvJump}`
  );
  assert.equal(
    openGuard.fidelityAudit?.helmetHairLeakCount,
    0,
    `Expected zero scalp hair vertices poking through enclosed helmet, got ${openGuard.fidelityAudit?.helmetHairLeakCount}`
  );

  // Mandatory FAILING control for collapsed skin UV seams (e.g. diagonal ankle seam stretch!)
  const badUvSeam = auditCompiledCharacterFidelity({
    style: lincolnStyle,
    mhBody: null,
    primitives: [
      {
        name: "skin",
        baseColor: [1, 1, 1, 1],
        metallic: 0,
        roughness: 0.58,
        pos: [0, 0, 0, 0.02, 0, 0, 0, 0.02, 0],
        norm: [0, 0, 1, 0, 0, 1, 0, 0, 1],
        uv: [0.1, 0.1, 0.82, 0.78, 0.12, 0.11], // collapsed UV island seam jump ~0.99!
        joints: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        weights: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
        indices: [0, 1, 2],
      },
    ],
    hasRigidArmorGeometry: false,
    hasDrapedSkirt: false,
    anachronismBlocked: [],
  });
  assert.equal(badUvSeam.passed, false, "Collapsed skin UV seam control MUST fail!");
  assert.ok((badUvSeam.maxSkinUvJump ?? 0) > 0.5, "Expected large UV edge jump measured");
  assert.ok(badUvSeam.issues.some((i) => /UV seam collapse/i.test(i)), "Expected explicit UV seam collapse issue");

  // 6. High-detail bone preservation in decimatePrimitiveForLod (mid LOD MUST keep hand/finger vertices unwelded!)
  const denseHand: {
    name: string;
    pos: number[];
    norm: number[];
    uv: number[];
    joints: number[];
    weights: number[];
    indices: number[];
  } = { name: "skin", pos: [], norm: [], uv: [], joints: [], weights: [], indices: [] };
  // Build a connected 15x15 dense hand patch (2 mm spacing, 392 tris, bone 13) + connected 15x15 torso patch (4 cm spacing, 392 tris, bone 2)
  const addConnectedGrid = (cols: number, rows: number, step: number, y0: number, bone: number) => {
    const startV = denseHand.pos.length / 3;
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        denseHand.pos.push(c * step, y0 + r * step, 0);
        denseHand.norm.push(0, 0, 1);
        denseHand.uv.push(0.5, 0.5);
        denseHand.joints.push(bone, 0, 0, 0);
        denseHand.weights.push(1, 0, 0, 0);
      }
    }
    const stride = cols + 1;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = startV + r * stride + c;
        denseHand.indices.push(a, a + 1, a + stride + 1, a, a + stride + 1, a + stride);
      }
    }
  };
  addConnectedGrid(14, 14, 0.002, 0.0, 13); // 392 hand triangles inside 2.8 cm (smaller than coarse 1.7 cm mid LOD grid!)
  addConnectedGrid(14, 14, 0.12, 0.5, 2);   // 392 torso triangles spanning 1.68 m extent
  const midCollapsed = decimatePrimitiveForLod(denseHand, "mid");
  const midPreserved = decimatePrimitiveForLod(denseHand, "mid", { preserveBones: new Set([13]) });
  const countBone13Tris = (p: typeof denseHand) => {
    let n = 0;
    for (let i = 0; i + 2 < p.indices.length; i += 3) {
      if (p.joints[p.indices[i] * 4] === 13) n++;
    }
    return n;
  };
  assert.ok(countBone13Tris(midCollapsed) < 120, `Unprotected 2mm hand triangles should collapse under coarse grid (got ${countBone13Tris(midCollapsed)})`);
  assert.equal(countBone13Tris(midPreserved), 392, "preserveBones MUST keep 100% of hand/finger triangles intact on mid LOD!");

  // 7. Embedded morphed post-curl `weapon_socket_r` child node under `hand_r` (with full 3-axis orthonormal basis!)
  const gripJsonLen = gripGlb.readUInt32LE(12);
  const gripGltf = JSON.parse(gripGlb.subarray(20, 20 + gripJsonLen).toString("utf-8")) as {
    nodes: Array<{ name?: string; translation?: number[]; rotation?: number[]; children?: number[] }>;
    skins: Array<{ joints: number[] }>;
  };
  const handRIdx = gripGltf.nodes.findIndex((n) => n.name === "hand_r");
  const socketRIdx = gripGltf.nodes.findIndex((n) => n.name === "weapon_socket_r");
  assert.ok(handRIdx >= 0 && socketRIdx >= 0, "Expected compiled character GLB to embed weapon_socket_r node");
  assert.ok(
    gripGltf.nodes[handRIdx].children?.includes(socketRIdx),
    "Expected weapon_socket_r to be a direct child of hand_r"
  );
  assert.ok(
    !gripGltf.skins[0].joints.includes(socketRIdx),
    "weapon_socket_r MUST NOT inflate the 23-bone skin.joints array"
  );
  const sockT = gripGltf.nodes[socketRIdx].translation ?? [];
  const sockQ = gripGltf.nodes[socketRIdx].rotation ?? [];
  assert.equal(sockT.length, 3);
  assert.equal(sockQ.length, 4);
  const sockDist = Math.hypot(sockT[0], sockT[1], sockT[2]);
  const sockQLen = Math.hypot(sockQ[0], sockQ[1], sockQ[2], sockQ[3]);
  assert.ok(sockDist >= 0.04 && sockDist <= 0.14, `Expected realistic hand_r->grip socket distance (4..14 cm), got ${sockDist}`);
  assert.ok(Math.abs(sockQLen - 1.0) < 1e-4, `Expected unit-length socket quaternion, got |q|=${sockQLen}`);

  // 8. Rule 1 Sub-Mesh Vetting: mountGlbHelmetToHead strips low-poly (<1200-tri) alpha-card plume fins off >=3000-tri metal helmets!
  const makeTestHelmetPrim = (name: string, tris: number, alphaMode?: "BLEND" | "MASK") => {
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const joints: number[] = [];
    const weights: number[] = [];
    const indices: number[] = [];
    const cols = alphaMode ? 12 : 60;
    const rows = Math.max(2, Math.ceil(tris / (cols * 2)));
    for (let r = 0; r <= rows; r++) {
      const phi = (r / rows) * Math.PI * 0.65;
      for (let c = 0; c <= cols; c++) {
        const th = (c / cols) * Math.PI * 2;
        const rad = alphaMode ? 0.01 : 0.11;
        const yOff = alphaMode ? 0.14 + (r / rows) * 0.12 : Math.cos(phi) * 0.11;
        pos.push(Math.sin(phi) * Math.cos(th) * rad, yOff, Math.sin(phi) * Math.sin(th) * (alphaMode ? 0.12 : 0.12));
        norm.push(0, 1, 0);
        uv.push(c / cols, r / rows);
        joints.push(0, 0, 0, 0);
        weights.push(1, 0, 0, 0);
      }
    }
    const stride = cols + 1;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = r * stride + c;
        indices.push(a, a + 1, a + stride + 1, a, a + stride + 1, a + stride);
      }
    }
    return {
      name,
      baseColor: [0.75, 0.78, 0.82, 1] as [number, number, number, number],
      metallic: alphaMode ? 0.0 : 0.8,
      roughness: alphaMode ? 0.9 : 0.35,
      ...(alphaMode ? { alphaMode } : {}),
      pos,
      norm,
      uv,
      joints,
      weights,
      indices,
    };
  };
  const zeroBones = Object.fromEntries(
    ["Root", "pelvis", "spine_01", "spine_02", "spine_03", "neck_01", "head",
     "clavicle_l", "upperarm_l", "lowerarm_l", "hand_l", "clavicle_r", "upperarm_r", "lowerarm_r", "hand_r",
     "thigh_l", "calf_l", "foot_l", "ball_l", "thigh_r", "calf_r", "foot_r", "ball_r"].map((b) => [b, [0, 0, 0]])
  ) as any;
  const syntheticHelmet = encodeGlb20({
    name: "SyntheticCrestedHelmet",
    primitives: [
      makeTestHelmetPrim("SculptedHelmetBowl", 3400),
      makeTestHelmetPrim("LowResCardboardCrest", 180, "BLEND"),
    ],
    boneWorldPos: zeroBones,
    animations: [],
  });
  const mountedSynth = mountGlbHelmetToHead(syntheticHelmet.glb, {
    headBoneIndex: 6,
    skullMinX: -0.085,
    skullMaxX: 0.085,
    cranialMinX: -0.075,
    cranialMaxX: 0.075,
    skullMinZ: -0.10,
    skullForeheadZ: 0.10,
    skullEyeY: 1.66,
    browRidgeY: 1.68,
    skullCrownY: 1.78,
    skullChinY: 1.56,
    heightScale: 1.0,
    desiredCrestStyle: "transverse_arch",
  });
  assert.equal(mountedSynth.ok, true);
  assert.equal(mountedSynth.strippedLowResCrest, true, "Expected <1200-tri BLEND cardboard crest to be stripped off >=3000-tri helmet bowl");
  assert.equal(mountedSynth.primitives.length, 1, "Expected only the sculpted opaque metal helmet bowl to remain");
  assert.equal(mountedSynth.primitives[0].alphaMode, undefined, "Expected remaining mounted helmet primitive to be opaque");
  assert.ok(mountedSynth.crownTopY > 1.78 && mountedSynth.bowlRx > 0.07, `Expected valid crownTopY & bowlRx, got ${mountedSynth.crownTopY} / ${mountedSynth.bowlRx}`);
});

test("Multi-pass historical equipment atomization distinguishes officer vs enlisted kits and repairs assembly conflicts", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-hist-atomize-"));
  const tinyJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0xff, 0xd9]);
  const mockFetch = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes("generator=search")) {
      return new Response(
        JSON.stringify({
          query: {
            pages: {
              "1": {
                index: 1,
                title: "Centurion",
                extract: "A centurion commanded a century of Roman soldiers.",
                thumbnail: { source: "https://upload.wikimedia.org/wikipedia/commons/centurion_ref.jpg" },
              },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("titles=Centurion")) {
      return new Response(
        JSON.stringify({
          query: {
            pages: {
              "1": {
                title: "Centurion",
                extract:
                  "== Uniform and equipment ==\n" +
                  "Centurions wore chain-mail (lorica hamata) or scale armor (lorica squamata) in field service. " +
                  "They wore transverse crests on their helmets while the optio adopted the longitudinal crest. " +
                  "Decorated centurions displayed phalerae medals on a leather chest harness over their armor. " +
                  "They wore a red sagum cloak, metal greaves on both shins, and carried their gladius on the left side with a pugio dagger.\n",
              },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(tinyJpg, { status: 200, headers: { "Content-Type": "image/jpeg" } });
  }) as typeof fetch;

  try {
    const centDossier = await fetchDynamicCharacterReferences("Roman centurion", tmpDir, { fetchImpl: mockFetch });
    assert.ok((centDossier.equipmentText ?? "").includes("lorica hamata"), "Pass 2 MUST fetch Uniform & Equipment section");
    assert.equal(centDossier.equipmentHints?.torso, "mail_armor");
    assert.equal(centDossier.equipmentHints?.belt, "officer_belt_baldric");
    assert.equal(centDossier.equipmentHints?.underArmorSkirt, "pteruges");
    assert.equal(centDossier.equipmentHints?.chestInsignia, "phalerae_harness");
    assert.equal(centDossier.equipmentHints?.sidearm, "scabbard_left");
    assert.equal(centDossier.equipmentHints?.secondarySidearm, "dagger_right");
    assert.equal(centDossier.equipmentHints?.cloak, "asymmetric_shoulder_cloak");
    assert.equal(centDossier.equipmentHints?.shinGuards, "contoured_greaves");
    assert.equal(centDossier.equipmentHints?.footwear, "calcei_boots");
    assert.equal(centDossier.equipmentHints?.headgearCrest, "transverse_arch");
    assert.ok((centDossier.equipmentHints?.citations.length ?? 0) >= 3);

    // Enlisted legionary gets distinct rank kit (segmented armor + studded apron + right-hip gladius + openwork caligae)
    const legHints = extractHistoricalEquipmentHints(
      "Roman legionary",
      "Legionaries wore lorica segmentata, a cingulum apron belt, gladius on the right, and hobnailed caligae sandals.",
      "ancient"
    );
    assert.equal(legHints.torso, "layered_banded_armor");
    assert.equal(legHints.belt, "studded_apron");
    assert.equal(legHints.sidearm, "scabbard_right");
    assert.equal(legHints.shinGuards, "none");
    assert.equal(legHints.footwear, "caligae_sandals");

    // Optio gets longitudinal crest (distinct from centurion's transverse crest!)
    const optioHints = extractHistoricalEquipmentHints(
      "Roman optio",
      "Centurions wore transverse crests while the optio adopted the longitudinal crest.",
      "ancient"
    );
    assert.equal(optioHints.headgearCrest, "longitudinal_arch");

    // Senior commander gets sculpted cuirass + pteruges + knotted sash (cinctorium)
    const tribuneHints = extractHistoricalEquipmentHints("Roman tribune", "Senior officer wearing muscle cuirass.", "ancient");
    assert.equal(tribuneHints.torso, "plate_cuirass");
    assert.equal(tribuneHints.belt, "knotted_sash");
    assert.equal(tribuneHints.underArmorSkirt, "pteruges");

    // Whole-assembly coherence verifier repairs conflicting hybrids (enlisted apron on officer, colliding hip weapons, medieval sandals)
    const conflictingKit = {
      torso: "mail_armor",
      belt: "studded_apron",
      underArmorSkirt: "pteruges",
      chestInsignia: "phalerae_harness",
      sidearm: "scabbard_left",
      secondarySidearm: "dagger_left",
      cloak: "shoulder_cloak",
      footwear: "calcei_boots",
    };
    const report = verifyEquipmentAssemblyCoherence(conflictingKit, "ancient", "field_officer");
    assert.equal(report.coherent, false);
    assert.equal(conflictingKit.belt, "officer_belt_baldric");
    assert.equal(conflictingKit.secondarySidearm, "dagger_right");
    assert.equal(conflictingKit.cloak, "asymmetric_shoulder_cloak");
    assert.ok(report.repairs.length >= 3);

    const medievalConflict = { torso: "plate_cuirass", footwear: "caligae_sandals" };
    const medReport = verifyEquipmentAssemblyCoherence(medievalConflict, "medieval", "field_officer");
    assert.equal(medReport.coherent, false);
    assert.equal(medievalConflict.footwear, "tall_boots");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Early 3-View CPU Maquette Turnaround Spot-Check Gate catches overlay sinks, disconnected flaps & boot leaks in <25ms", async () => {
  // 1. Mandatory failing controls verify overlay depth sinks, unanchored shoulder attachments, and boot skin leaks
  verifyMaquetteGateFailingControls();

  // 2. Generalizable coarse blockout check + optional mock Flash VLM critique works without Chrome/WebGPU
  const mockVlmFetch: typeof fetch = (async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                score: 94,
                ok: true,
                issues: [],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    )) as typeof fetch;

  const gate = await runEarlyMaquetteGate({
    parts: [
      { id: "gatehouse_stone_base", role: "structural", box: { center: [0, 2.0, 0], size: [6.0, 4.0, 4.0] } },
      { id: "gatehouse_timber_upper", role: "structural", box: { center: [0, 5.2, 0], size: [6.4, 2.4, 4.4] } },
    ],
    rules: { subjectLabel: "Roman fort timber-and-stone gatehouse" },
    vlmConfig: {
      provider: "openai",
      resolvedProvider: "openai",
      apiKey: "test-key",
      model: "gpt-4o-mini",
    },
    fetchImpl: mockVlmFetch,
  });
  assert.equal(gate.passed, true);
  assert.equal(gate.vlmScore, 94);
  assert.ok(gate.png.byteLength > 400 && gate.png[0] === 0x89 && gate.png[1] === 0x50);

  // 3. Compiled Roman Centurion passes the integrated pre-GLB 3-view maquette gate with zero layer bleed or disconnected shoulder flaps!
  const compiler = new TornusCharacterCompiler(REPO_ROOT);
  const centurion = await compiler.compile({
    name: "Marcus Valerius",
    role: "Roman Centurion",
    heightMeters: 1.84,
    offlineOnly: true,
  });
  assert.ok(centurion.maquetteUrl && centurion.maquetteUrl.endsWith(".maquette.png"));
  assert.ok(centurion.maquetteAudit);
  assert.equal(
    centurion.maquetteAudit!.passed,
    true,
    `Expected clean centurion maquette, got defects: ${JSON.stringify(centurion.maquetteAudit!.defects)}`
  );
  assert.ok(centurion.maquetteAudit!.score >= 95);
  const maqFile = compiler.resolveCachedMaquette(path.basename(centurion.maquetteUrl!));
  assert.ok(maqFile && maqFile.size > 500);
});
