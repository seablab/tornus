import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import {
  computeGpuTextureBytes,
  evaluateGpuLoadHealth,
  texelBytesForGpuFormat,
  type GpuLoadTelemetryReport,
} from "../engine/gpuLoadAudit";
import {
  analyzeStereoBedSpectrum,
  auditEnvironmentalAudioBed,
  computeAcousticPropagation,
  SPEED_OF_SOUND_AIR_MPS,
  SPEED_OF_SOUND_WATER_MPS,
  synthesizeEnvironmentalBedOffline,
} from "../world/src/runtime/audio";
import { bakeCoarseSkyVisibilityAo, createTornusFoliage } from "../world/src/runtime/foliage";
import {
  analyticDamBreak1D,
  createTornusGpuBridge,
  parseWgslGroup0Bindings,
  wrapRawGpuTexture,
  type RawGpuDeviceLike,
  type RawGpuTextureLike,
} from "../world/src/runtime/gpuBridge";
import {
  attachWebGpuDeviceLostGuard,
  beginBootLoadGuard,
  consumeUnfinishedBootLoad,
  type StorageLike,
} from "../world/src/runtime/loadGuard";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function createMemoryStorage(): StorageLike & { raw: Map<string, string> } {
  const raw = new Map<string, string>();
  return {
    raw,
    getItem: (k) => raw.get(k) ?? null,
    setItem: (k, v) => {
      raw.set(k, v);
    },
    removeItem: (k) => {
      raw.delete(k);
    },
  };
}

test("Raw-WGSL <-> Three.js compute bridge: binding parser, ExternalTexture sampler conservation, async kernel & Ritter dam-break physics", async () => {
  const wgslSrc = /* wgsl */ `
    // @group(0) @binding(99) var fakeCommented: texture_2d<f32>;
    @group(0) @binding(2) var nextWave: texture_storage_2d<rgba16float, write>;
    @group(0) @binding(0) var<uniform> params: vec4f;
    @group(0) @binding(1) var prevWave: texture_2d<f32>;

    @compute @workgroup_size(8, 8, 1)
    fn step_wave(@builtin(global_invocation_id) gid: vec3u) {}
  `;
  const parsed = parseWgslGroup0Bindings(wgslSrc);
  assert.deepEqual(parsed, [
    { binding: 0, name: "params", isStorageTexture: false },
    { binding: 1, name: "prevWave", isStorageTexture: false },
    { binding: 2, name: "nextWave", isStorageTexture: true },
  ]);

  const rawArrayTex: RawGpuTextureLike = {
    label: "foam_layers",
    width: 128,
    height: 128,
    depthOrArrayLayers: 4,
    mipLevelCount: 3,
    format: "rgba16float",
    createView: () => ({}),
    destroy: () => {},
  };
  const nearestWrapped = wrapRawGpuTexture(rawArrayTex, { filter: "nearest", wrap: "repeat" });
  assert.equal(nearestWrapped.magFilter, THREE.NearestFilter);
  assert.equal(nearestWrapped.minFilter, THREE.NearestFilter);
  assert.equal(nearestWrapped.wrapS, THREE.RepeatWrapping);
  assert.equal((nearestWrapped as unknown as { isArrayTexture?: boolean }).isArrayTexture, true);
  assert.equal(nearestWrapped.generateMipmaps, false);

  const linearMipWrapped = wrapRawGpuTexture(rawArrayTex, { filter: "linear" });
  assert.equal(linearMipWrapped.minFilter, THREE.LinearMipmapLinearFilter);

  // Mock WebGPU device verifying async compute pipeline compilation (`createComputePipelineAsync`) & zero-recompile ping-pong swaps
  let asyncCompiles = 0;
  let submits = 0;
  let destroyedCount = 0;
  const mockDevice: RawGpuDeviceLike = {
    createTexture(desc) {
      const sz = desc.size as number[];
      return {
        label: String(desc.label ?? ""),
        width: sz[0] ?? 64,
        height: sz[1] ?? 64,
        depthOrArrayLayers: sz[2] ?? 1,
        mipLevelCount: Number(desc.mipLevelCount ?? 1),
        format: String(desc.format ?? "rgba16float"),
        createView: () => ({ viewOf: desc.label }),
        destroy: () => {
          destroyedCount++;
        },
      };
    },
    createBuffer(desc) {
      return {
        label: String(desc.label ?? ""),
        size: Number(desc.size ?? 16),
        destroy: () => {
          destroyedCount++;
        },
      };
    },
    createSampler: () => ({}),
    createShaderModule: (d) => ({ code: d.code }),
    async createComputePipelineAsync() {
      asyncCompiles++;
      return { getBindGroupLayout: () => ({}) };
    },
    createBindGroup: (d) => d,
    createCommandEncoder() {
      return {
        beginComputePass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          };
        },
        finish: () => ({}),
      };
    },
    queue: {
      writeBuffer() {},
      submit() {
        submits++;
      },
      async onSubmittedWorkDone() {},
    },
  };

  const mockRenderer = { backend: { device: mockDevice } } as never;
  const bridge = createTornusGpuBridge(mockRenderer);
  const field = bridge.createPingPongField({ name: "swashHeight", width: 64, height: 64, format: "rgba16float" });
  const initialTexA = field.nowNode.value;
  const initialTexB = field.beforeNode.value;
  assert.notEqual(initialTexA, initialTexB);

  const paramBuf = bridge.createBuffer("params", new Float32Array([0.016, 9.81, 64, 0]), "uniform");
  const kernel = await bridge.createComputeKernel({ label: "wave_step", code: wgslSrc });
  assert.equal(asyncCompiles, 1);
  assert.equal(kernel.entryPoint, "step_wave");

  kernel.dispatch(8, 8, 1, {
    params: paramBuf,
    prevWave: field.readTexture,
    nextWave: field.writeTexture,
  });
  field.swap();
  field.follow(true);
  assert.equal(submits, 1);
  assert.equal(field.nowNode.value, initialTexB);
  assert.equal(field.beforeNode.value, initialTexA);

  // Failing control: missing binding must throw loudly rather than submitting an incomplete bind group
  assert.throws(
    () => kernel.dispatch(8, 8, 1, { params: paramBuf, prevWave: field.readTexture }),
    /missing binding "nextWave"/
  );

  paramBuf.destroy();
  field.destroy();
  assert.equal(destroyedCount, 3);

  // Ritter (1892) 1D dry-bed shallow-water dam-break analytic invariants ($h_L = 4.0\text{ m}, g = 9.81$)
  const g = 9.81;
  const hL = 4.0;
  const c0 = Math.sqrt(g * hL);
  const t = 2.5;
  const upstream = analyticDamBreak1D(-c0 * t - 1.0, t, hL, g);
  assert.equal(upstream.height, hL);
  assert.equal(upstream.velocity, 0);

  const gate = analyticDamBreak1D(0, t, hL, g);
  assert.ok(Math.abs(gate.height - (4 / 9) * hL) < 1e-9, "Ritter dam-break height at gate x=0 must be (4/9)*h_L");
  assert.ok(Math.abs(gate.velocity - (2 / 3) * c0) < 1e-9, "Ritter dam-break velocity at gate x=0 must be (2/3)*c_0");

  const beyondFront = analyticDamBreak1D(2 * c0 * t + 0.5, t, hL, g);
  assert.equal(beyondFront.height, 0);
  assert.equal(beyondFront.velocity, 0);
});

test("WebGPU load guard & GPU telemetry auditor: normal pagehide vs abrupt TDR crash recovery + 4 failing controls", async () => {
  const storage = createMemoryStorage();
  const listeners = new Map<string, Set<() => void>>();
  const eventTarget = {
    addEventListener(type: string, fn: () => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
  };

  // Case 1: Normal user tab close / reload fires `pagehide` -> next boot sees NO crash
  beginBootLoadGuard({ storage, eventTarget, scenario: "courtyard" });
  assert.equal(storage.raw.size, 1);
  for (const fn of listeners.get("pagehide") ?? []) fn();
  assert.equal(storage.raw.size, 0);
  assert.equal(consumeUnfinishedBootLoad({ storage }), null);

  // Case 2: Abrupt GPU-process TDR reset kills page WITHOUT `pagehide` -> next boot consumes crash once and clears it
  beginBootLoadGuard({ storage, eventTarget, scenario: "dam" });
  assert.equal(storage.raw.size, 1);
  const crash = consumeUnfinishedBootLoad({ storage });
  assert.ok(crash !== null && crash.scenario === "dam");
  assert.equal(consumeUnfinishedBootLoad({ storage }), null, "Crash marker must clear after one-shot safe-mode recovery");

  // Case 3: `device.lost` ignores intentional `"destroyed"` teardown but flags unexpected driver loss
  let unexpectedLossCount = 0;
  attachWebGpuDeviceLostGuard({ lost: Promise.resolve({ reason: "destroyed", message: "clean dispose" }) }, () => {
    unexpectedLossCount++;
  });
  attachWebGpuDeviceLostGuard({ lost: Promise.resolve({ reason: "unknown", message: "D3D12 TDR reset" }) }, () => {
    unexpectedLossCount++;
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(unexpectedLossCount, 1);

  // Byte math across mip-chains, array layers, and BC1/BC7 block compression
  assert.equal(texelBytesForGpuFormat("bc1-rgba-unorm"), 0.5);
  assert.equal(texelBytesForGpuFormat("bc7-rgba-unorm"), 1);
  assert.equal(texelBytesForGpuFormat("rgba16float"), 8);
  const mipBytes = computeGpuTextureBytes({
    size: [4, 4, 2],
    format: "rgba8unorm",
    mipLevelCount: 3, // (16 + 4 + 1) * 2 layers * 4 B = 168 B
  });
  assert.equal(mipBytes, 168);

  const healthyGpu: GpuLoadTelemetryReport = {
    adapterRequestedAtMs: 14,
    aliveBytes: 180 * 1024 * 1024,
    peakBytes: 240 * 1024 * 1024,
    aliveMb: 180,
    peakMb: 240,
    buffers: 48,
    textures: 36,
    shaderModules: 22,
    wgslBytes: 185000,
    wgslKb: 180.7,
    syncPipelines: 6,
    asyncPipelines: 16,
    submits: 45,
    longestSubmitMs: 42.5,
    longestSubmitFrom: "world/src/runtime/graphics.ts",
    largeAllocations: [],
    deviceLost: false,
    deviceLostReason: null,
    uncapturedErrors: [],
  };
  assert.equal(evaluateGpuLoadHealth(healthyGpu).ok, true);

  // 4 Failing Negative Controls for `evaluateGpuLoadHealth`
  assert.equal(
    evaluateGpuLoadHealth({ ...healthyGpu, textures: 0, shaderModules: 0, syncPipelines: 0, asyncPipelines: 0 }).ok,
    false,
    "Control 1: broken zero-capture hook must fail"
  );
  assert.equal(
    evaluateGpuLoadHealth({ ...healthyGpu, deviceLost: true, deviceLostReason: "unknown" }).ok,
    false,
    "Control 2: lost WebGPU device must fail"
  );
  assert.equal(
    evaluateGpuLoadHealth({ ...healthyGpu, peakMb: 1680 }).ok,
    false,
    "Control 3: >1400 MiB VRAM spike must fail"
  );
  assert.equal(
    evaluateGpuLoadHealth({ ...healthyGpu, longestSubmitMs: 2150 }).ok,
    false,
    "Control 4: >1500 ms TDR-risk single GPU submission must fail"
  );
});

test("Speed-of-sound propagation, submerged <700 Hz muffling & offline spectral/coherence audio verifier + 4 failing controls", () => {
  // 686.4 m blast takes 2.000 s in air (343.2 m/s), vs ~0.4632 s underwater (1482 m/s) with <700 Hz low-pass
  const airBlast = computeAcousticPropagation({ distanceMeters: 686.4, strength: 0.9, underwater: false });
  const waterBlast = computeAcousticPropagation({ distanceMeters: 686.4, strength: 0.9, underwater: true });
  assert.equal(airBlast.speedOfSoundMps, SPEED_OF_SOUND_AIR_MPS);
  assert.equal(waterBlast.speedOfSoundMps, SPEED_OF_SOUND_WATER_MPS);
  assert.ok(Math.abs(airBlast.arrivalDelaySec - 2.0) < 1e-3);
  assert.ok(waterBlast.arrivalDelaySec < airBlast.arrivalDelaySec * 0.25);
  assert.ok(waterBlast.lowpassCutoffHz < 700, "Submerged acoustic propagation must clamp low-pass cutoff below 700 Hz");
  assert.ok(waterBlast.targetStereoCoherence >= 0.95);

  const surfPcm = synthesizeEnvironmentalBedOffline({ kind: "surf", durationSec: 3.5, sampleRate: 48000, seed: 42 });
  const waterPcm = synthesizeEnvironmentalBedOffline({
    kind: "underwater",
    durationSec: 3.5,
    sampleRate: 48000,
    seed: 42,
  });
  const windPcm = synthesizeEnvironmentalBedOffline({ kind: "wind", durationSec: 3.5, sampleRate: 48000, seed: 42 });

  const surfSpec = analyzeStereoBedSpectrum(surfPcm.left, surfPcm.right, surfPcm.sampleRate);
  const waterSpec = analyzeStereoBedSpectrum(waterPcm.left, waterPcm.right, waterPcm.sampleRate);
  const windSpec = analyzeStereoBedSpectrum(windPcm.left, windPcm.right, windPcm.sampleRate);

  const surfAudit = auditEnvironmentalAudioBed("surf", surfSpec);
  assert.equal(surfAudit.ok, true, `Surf bed failed audit: ${surfAudit.reasons.join("; ")}`);

  const windAudit = auditEnvironmentalAudioBed("wind", windSpec);
  assert.equal(windAudit.ok, true, `Wind bed failed audit: ${windAudit.reasons.join("; ")}`);

  const waterAudit = auditEnvironmentalAudioBed("underwater", waterSpec, surfSpec);
  assert.equal(waterAudit.ok, true, `Underwater bed failed audit: ${waterAudit.reasons.join("; ")}`);

  // 4 Failing Negative Controls for `auditEnvironmentalAudioBed`
  assert.equal(
    auditEnvironmentalAudioBed("underwater", surfSpec, surfSpec).ok,
    false,
    "Control 1: unattenuated open-air surf passed as underwater must fail >700 Hz extinction & mono coherence"
  );

  const monoSurf = analyzeStereoBedSpectrum(surfPcm.left, surfPcm.left, surfPcm.sampleRate);
  assert.equal(
    auditEnvironmentalAudioBed("surf", monoSurf).ok,
    false,
    "Control 2: 100% mono signal (L===R, corr=1.0) passed as open-air surf must fail binaural width check"
  );

  const clipped = new Float32Array(24000);
  for (let i = 0; i < clipped.length; i++) clipped[i] = i % 2 === 0 ? 1.0 : -1.0;
  assert.equal(
    auditEnvironmentalAudioBed("surf", analyzeStereoBedSpectrum(clipped, clipped, 48000)).ok,
    false,
    "Control 3: 0 dBFS clipped square wave must fail headroom & crest checks"
  );

  const dcBiased = new Float32Array(surfPcm.left.length);
  for (let i = 0; i < dcBiased.length; i++) dcBiased[i] = surfPcm.left[i] + 0.05;
  assert.equal(
    auditEnvironmentalAudioBed("surf", analyzeStereoBedSpectrum(dcBiased, surfPcm.right, 48000)).ok,
    false,
    "Control 4: DC-offset audio buffer must fail DC check"
  );
});

test("Clean-room canopy sky-visibility AO, branch-tip foliage & SPxF playbook mounting", () => {
  const foliage = createTornusFoliage();
  const oak = foliage.createTree({ species: "oak", height: 9.0, seed: 77, lod: 1 });
  const posAttr = oak.canopyMesh.geometry.getAttribute("position");
  const colAttr = oak.canopyMesh.geometry.getAttribute("color");
  assert.ok(posAttr.count > 40);

  let topSumLum = 0;
  let topCount = 0;
  let deepSumLum = 0;
  let deepSumGreenToRed = 0;
  let topSumGreenToRed = 0;
  let deepCount = 0;

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const r = colAttr.getX(i);
    const g = colAttr.getY(i);
    const b = colAttr.getZ(i);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const radial = Math.hypot(x, z);
    if (y > 7.4) {
      topSumLum += lum;
      topSumGreenToRed += g / Math.max(1e-4, r);
      topCount++;
    } else if (y < 4.8 && radial < 1.8) {
      deepSumLum += lum;
      deepSumGreenToRed += g / Math.max(1e-4, r);
      deepCount++;
    }
  }

  assert.ok(topCount > 0 && deepCount > 0, "Expected both upper-crown and deep inner-crown vertices");
  const topMeanLum = topSumLum / topCount;
  const deepMeanLum = deepSumLum / deepCount;
  assert.ok(
    deepMeanLum < topMeanLum * 0.85,
    `Deep inner canopy vertices (${deepMeanLum.toFixed(3)}) must be shaded darker than upper sky-exposed crown (${topMeanLum.toFixed(3)})`
  );
  assert.ok(
    deepSumGreenToRed / deepCount > topSumGreenToRed / topCount,
    "Shaded lower canopy vertices must shift slightly greener (higher G/R chlorophyll ratio) than outer sunlit tips"
  );
  oak.dispose();

  // Direct geometric test on two stacked horizontal quads: lower quad under dense upper canopy must receive < 1.0 skyVis
  const stackedPos = [
    -1, 0, -1,  1, 0, -1,  1, 0, 1, -1, 0, 1, // bottom quad (y=0)
    -1, 2, -1,  1, 2, -1,  1, 2, 1, -1, 2, 1, // top canopy shield (y=2)
  ];
  const stackedCol = new Array(8 * 3).fill(1.0);
  const stackedIdx = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7];
  const aoRange = bakeCoarseSkyVisibilityAo(stackedPos, stackedCol, stackedIdx, 4);
  assert.ok(aoRange.minSkyVis < aoRange.maxSkyVis);
  assert.ok(stackedCol[1] < stackedCol[4 * 3 + 1], "Lower occluded quad must darken below upper sky-facing quad");

  // Verify `tornus.json` mounts `tornus://playbooks/webgpu-wgsl-compute-bridge` and credits `Zicore/swash` under MIT
  const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, "tornus.json"), "utf-8"));
  const pbBank = cfg.spxf.banks.find((b: { id: string }) => b.id === "tornus_3d_playbooks");
  assert.ok(pbBank.paths.includes("tornus://playbooks/webgpu-wgsl-compute-bridge"));
  const pbFile = path.join(repoRoot, "playbooks/webgpu-wgsl-compute-bridge.md");
  assert.ok(fs.existsSync(pbFile));
  const pbText = fs.readFileSync(pbFile, "utf-8");
  assert.ok(pbText.includes("Zicore/swash") && pbText.includes("MIT License"));
});
