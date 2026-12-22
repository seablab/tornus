import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import {
  exportStandaloneWorldHtml,
  STANDALONE_HTML_HARD_LIMIT_BYTES,
} from "../engine/htmlExporter";
import { createTornusHttpRuntime } from "../engine/vitePlugin";
import { computeVisibleSolidBounds } from "../world/src/runtime/spatialDiagnostics";
import { buildBinaryGaussianPly } from "../world/src/runtime/splats";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

test("buildBinaryGaussianPly: serializes little-endian Inria 3DGS PLY with finite SH0, logit opacity, ln scales & WXYZ quats", () => {
  const centers = new Float32Array([0, 1.5, -2.0, 1.25, 2.0, -3.5]);
  const scales = new Float32Array([0.08, 0.04, 0.08, 0.12, 0.12, 0.06]);
  const colors = new Float32Array([0.9, 0.3, 0.1, 0.1, 0.7, 0.95]);
  const quaternions = new Float32Array([0, 0, 0, 1, 0, 0.70710678, 0, 0.70710678]);
  const opacities = new Float32Array([0.85, 0.5]);

  const plyBytes = buildBinaryGaussianPly({
    centers,
    scales,
    colors,
    quaternions,
    opacities,
  });

  // Failing control: mismatched scale array length must throw
  assert.throws(() => {
    buildBinaryGaussianPly({
      centers,
      scales: new Float32Array([0.1, 0.1]),
    });
  }, /Expected scales length 6/);

  const textPrefix = new TextDecoder().decode(plyBytes.subarray(0, 420));
  const endMarker = "end_header\n";
  const endIdx = textPrefix.indexOf(endMarker);
  assert.ok(endIdx > 0, "Expected binary_little_endian PLY header terminator");
  assert.match(textPrefix, /format binary_little_endian 1\.0/);
  assert.match(textPrefix, /element vertex 2/);

  const headerByteLen = new TextEncoder().encode(textPrefix.slice(0, endIdx + endMarker.length)).length;
  assert.equal(plyBytes.byteLength - headerByteLen, 2 * 14 * 4);

  const dv = new DataView(plyBytes.buffer, plyBytes.byteOffset + headerByteLen, 2 * 14 * 4);
  // Vertex 0: x=0, y=1.5, z=-2.0, opacity=ln(0.85/0.15), scale_0=ln(0.08), rot_0(w)=1
  assert.ok(Math.abs(dv.getFloat32(0, true) - 0) < 1e-6);
  assert.ok(Math.abs(dv.getFloat32(4, true) - 1.5) < 1e-6);
  assert.ok(Math.abs(dv.getFloat32(8, true) - -2.0) < 1e-6);
  assert.ok(Math.abs(dv.getFloat32(24, true) - Math.log(0.85 / 0.15)) < 1e-5);
  assert.ok(Math.abs(dv.getFloat32(28, true) - Math.log(0.08)) < 1e-5);
  assert.ok(Math.abs(dv.getFloat32(40, true) - 1.0) < 1e-6); // rot_0 = qw

  // Vertex 1: opacity=0.5 -> logit 0.0, rot_0(w)=0.7071, rot_2(y)=0.7071
  const v1 = 14 * 4;
  assert.ok(Math.abs(dv.getFloat32(v1 + 24, true) - 0.0) < 1e-6);
  assert.ok(Math.abs(dv.getFloat32(v1 + 40, true) - 0.70710678) < 1e-5); // qw
  assert.ok(Math.abs(dv.getFloat32(v1 + 48, true) - 0.70710678) < 1e-5); // qy
});

test("spatialDiagnostics: unions initialized SplatMesh 3D bounds while ignoring GaussianSplatRenderer billboard carrier", () => {
  const root = new THREE.Group();

  // Internal GaussianSplatRenderer carrier mesh (must be skipped via ignoreSpatialBounds)
  const fakeRendererCarrier = new THREE.Mesh(
    new THREE.BoxGeometry(999, 999, 999),
    new THREE.MeshBasicMaterial()
  );
  fakeRendererCarrier.userData.ignoreSpatialBounds = true;
  root.add(fakeRendererCarrier);

  // Initialized SplatMesh stub translated to (2, 1, -3)
  const fakeSplatMesh = new THREE.Object3D() as THREE.Object3D & {
    isInitialized: boolean;
    getBoundingBox: () => THREE.Box3;
  };
  fakeSplatMesh.userData.isSplatMesh = true;
  fakeSplatMesh.isInitialized = true;
  fakeSplatMesh.position.set(2, 1, -3);
  fakeSplatMesh.getBoundingBox = () =>
    new THREE.Box3(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 2.0, 0.5));
  root.add(fakeSplatMesh);

  const bounds = computeVisibleSolidBounds(root);
  assert.equal(bounds.isEmpty(), false);
  assert.ok(Math.abs(bounds.min.x - 1.5) < 1e-6);
  assert.ok(Math.abs(bounds.max.x - 2.5) < 1e-6);
  assert.ok(Math.abs(bounds.min.y - 1.0) < 1e-6);
  assert.ok(Math.abs(bounds.max.y - 3.0) < 1e-6);
  assert.ok(Math.abs(bounds.min.z - -3.5) < 1e-6);
  assert.ok(Math.abs(bounds.max.z - -2.5) < 1e-6);
});

test("Binary 3DGS dataset drop + HTTP 206 Range streaming + path-traversal failing control", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-3dgs-ds-"));
  fs.writeFileSync(
    path.join(tmpDir, "package.json"),
    JSON.stringify({ name: "tmp-3dgs-wrap", dependencies: { three: "^0.188.0" } }),
    "utf-8"
  );
  fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, "src/index.ts"), "export const ok = 1;\n", "utf-8");

  const runtime = createTornusHttpRuntime({
    mode: "wrap",
    repoRoot,
    targetDir: tmpDir,
  });

  const server = http.createServer(async (req, res) => {
    const handled = await runtime.handleHttpRequest(req, res);
    if (!handled) {
      res.statusCode = 404;
      res.end("not found");
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Non-UTF8 binary payload (includes 0xff, 0x80, 0x00 bytes that f.text() would corrupt)
    const rawPly = buildBinaryGaussianPly({
      centers: new Float32Array([0, 0.5, 0, 1, 1.5, -1, -1, 0.25, 2]),
      colors: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
    });
    const arbitraryBinaryChunk = Buffer.from([0x89, 0xff, 0x00, 0xfe, 0x80, 0x42, 0x13, 0x37, 0xaa, 0x55]);

    const addResp = await fetch(`${baseUrl}/api/tornus/spxf/banks/add`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label: "Castle Scan",
        autoPrime: false,
        files: [
          {
            name: "castle.ply",
            content: Buffer.from(rawPly).toString("base64"),
            encoding: "base64",
          },
          {
            name: "0_0.webp",
            relativePath: "chunks/0_0.webp",
            content: arbitraryBinaryChunk.toString("base64"),
            encoding: "base64",
          },
        ],
      }),
    });
    assert.equal(addResp.status, 200);
    const addJson = (await addResp.json()) as {
      ok: boolean;
      bank: { id: string };
      datasetUrls: string[];
    };
    assert.equal(addJson.ok, true);
    const bankId = addJson.bank.id;

    // 1. Verify _3dgs_manifest.md was auto-generated for SPxF Brain B without corrupting binary files
    const manifestPath = path.join(tmpDir, ".tornus-datasets", bankId, "_3dgs_manifest.md");
    assert.equal(fs.existsSync(manifestPath), true);
    const manifestText = fs.readFileSync(manifestPath, "utf-8");
    assert.match(manifestText, /scope\.loadSplat/);
    assert.match(manifestText, /castle\.ply/);

    // 2. Verify full binary GET is byte-for-byte identical (zero UTF-8 replacement corruption)
    const fullResp = await fetch(`${baseUrl}/api/tornus/datasets/${bankId}/castle.ply`);
    assert.equal(fullResp.status, 200);
    assert.equal(fullResp.headers.get("accept-ranges"), "bytes");
    const fullBuf = new Uint8Array(await fullResp.arrayBuffer());
    assert.deepEqual(fullBuf, rawPly);

    // 3. Verify HTTP 206 Partial Content Range streaming (used by RAD / LCC2 / SOG LOD schedulers)
    const rangeResp = await fetch(`${baseUrl}/api/tornus/datasets/${bankId}/chunks/0_0.webp`, {
      headers: { Range: "bytes=2-6" },
    });
    assert.equal(rangeResp.status, 206);
    assert.equal(rangeResp.headers.get("content-type"), "image/webp");
    assert.equal(rangeResp.headers.get("content-range"), `bytes 2-6/${arbitraryBinaryChunk.length}`);
    const sliceBuf = Buffer.from(await rangeResp.arrayBuffer());
    assert.deepEqual(sliceBuf, arbitraryBinaryChunk.subarray(2, 7));

    // 4. Failing controls: invalid byte range -> 416, path traversal -> 400
    const badRange = await fetch(`${baseUrl}/api/tornus/datasets/${bankId}/chunks/0_0.webp`, {
      headers: { Range: "bytes=999-1200" },
    });
    assert.equal(badRange.status, 416);

    const traversal = await fetch(`${baseUrl}/api/tornus/datasets/${bankId}/..%2Fpackage.json`);
    assert.equal(traversal.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("exportStandaloneWorldHtml: omits 2.0 MB gaussian-splat-lite on zero-splat worlds and bundles it (<12 MB) when used", async () => {
  // 1. Default Courtyard world uses zero splats -> omits gaussian-splat-lite completely
  const zeroSplatExport = await exportStandaloneWorldHtml({
    repoRoot,
    defaultScenario: "courtyard",
  });
  assert.equal(zeroSplatExport.includesGaussianSplatsRuntime, false);
  assert.ok(
    zeroSplatExport.byteLength < STANDALONE_HTML_HARD_LIMIT_BYTES,
    `Expected standalone HTML < 12 MB, got ${zeroSplatExport.byteLength}`
  );

  // 2. Temporarily add a splat-using module in an isolated copy of world/ (never mutating live repo modules)
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-3dgs-export-"));
  try {
    fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(tmpRepo, "node_modules"), "dir");
    fs.cpSync(path.join(repoRoot, "world"), path.join(tmpRepo, "world"), { recursive: true });
    if (fs.existsSync(path.join(repoRoot, ".tornus-cache"))) {
      fs.symlinkSync(path.join(repoRoot, ".tornus-cache"), path.join(tmpRepo, ".tornus-cache"), "dir");
    }

    // Create a local dropped .ply dataset and reference it via scope.loadSplat
    const dsDir = path.join(tmpRepo, ".tornus-datasets", "demo_scan");
    fs.mkdirSync(dsDir, { recursive: true });
    const miniPly = buildBinaryGaussianPly({
      centers: new Float32Array([0, 1, -2, 0.4, 1.2, -2.1]),
    });
    fs.writeFileSync(path.join(dsDir, "mini.ply"), miniPly);

    fs.writeFileSync(
      path.join(tmpRepo, "world/src/modules/splatProbe.ts"),
      `import type { WorldModule } from "../runtime/types";
export const splatProbe: WorldModule = {
  name: "splatProbe",
  async mount(_rt, scope) {
    await scope.loadSplat({ url: "/api/tornus/datasets/demo_scan/mini.ply" });
  },
};
export default splatProbe;
`,
      "utf-8"
    );

    const splatExport = await exportStandaloneWorldHtml({
      repoRoot: tmpRepo,
      defaultScenario: "courtyard",
    });
    assert.equal(splatExport.includesGaussianSplatsRuntime, true);
    assert.ok(
      splatExport.jsBytes > zeroSplatExport.jsBytes + 500_000,
      "Expected gaussian-splat-lite runtime + inline WASM bundled when scope.loadSplat is referenced"
    );
    assert.ok(
      splatExport.embeddedAssets.includes("/api/tornus/datasets/demo_scan/mini.ply"),
      "Expected referenced /api/tornus/datasets/ .ply asset packed into standalone offline archive"
    );
    assert.ok(
      splatExport.byteLength < STANDALONE_HTML_HARD_LIMIT_BYTES,
      `Expected splat-enabled standalone HTML < 12 MB, got ${splatExport.byteLength}`
    );
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});
