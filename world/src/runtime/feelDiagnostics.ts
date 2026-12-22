import * as THREE from "three";

export interface CharacterFeelFrameSample {
  time: number;
  rootPos: readonly [number, number, number];
  /** Local-space positions of key limb/extremity points in the character root's frame (meters). */
  localLimbPoints: ReadonlyArray<readonly [number, number, number]>;
  /** Optional world-space foot positions `[x, y, z]` paired with sampled ground height underneath each foot. */
  feet?: ReadonlyArray<{ worldPos: readonly [number, number, number]; groundY: number }>;
  /** Optional local joint orientations `[x, y, z, w]` unit quaternions for single-tick pop detection. */
  jointQuaternions?: ReadonlyArray<readonly [number, number, number, number]>;
}

export interface CharacterFeelAuditOptions {
  /** True when the character is intentionally exercising/dancing in place without root translation. */
  allowInPlace?: boolean;
  /** Minimum root horizontal/3D speed (m/s) above which zero local pose deviation flags `stuckInBindPose` (default 0.35). */
  minMovingRootSpeedMps?: number;
  /** Maximum planted foot horizontal slip speed (m/s) before flagging `footSliding` (default 0.48). */
  maxPlantedFootSlipMps?: number;
  /** Vertical clearance threshold above ground (meters) defining stance/planted foot contact (default 0.08). */
  plantedClearanceMeters?: number;
  /** Single-tick joint rotation discontinuity threshold in degrees (default 62). */
  popAngleThresholdDeg?: number;
}

export interface CharacterFeelDiagnostic {
  characterId: string;
  moduleId: string;
  sampleCount: number;
  avgRootSpeedMps: number;
  maxBindDeviationMeters: number;
  avgLimbSpeedMps: number;
  maxPlantedFootSlipMps: number;
  stuckInBindPose: boolean;
  runningInPlace: boolean;
  footSliding: boolean;
  popCount: number;
  worstPopDeg: number;
  passed: boolean;
  warnings: string[];
}

export interface CharacterFeelRegistrationOptions extends CharacterFeelAuditOptions {
  /** Limb/joint `THREE.Object3D` nodes to sample in the character root's local frame (auto-discovers child meshes/groups if omitted). */
  limbs?: readonly THREE.Object3D[];
  /** Foot/ankle `THREE.Object3D` nodes for planted foot-slip tracking. */
  feet?: readonly THREE.Object3D[];
}

export interface InstancingCandidateDiagnostic {
  moduleId: string;
  sampleName: string;
  meshCount: number;
  trianglesEach: number;
  totalTriangles: number;
  suggestion: string;
}

export interface ModuleCpuTimingSummary {
  moduleId: string;
  emaMs: number;
  peakMs: number;
  sharePct: number;
}

export type FrameBottleneckKind =
  | "vsync_or_idle"
  | "cpu_module"
  | "draw_calls"
  | "gpu_passes"
  | "frame_budget";

export interface PerformanceWhyReport {
  boundBy: FrameBottleneckKind;
  headline: string;
  totalModuleCpuMs: number;
  hotModule: ModuleCpuTimingSummary | null;
  moduleTimings: ModuleCpuTimingSummary[];
  instancingCandidates: InstancingCandidateDiagnostic[];
  warnings: string[];
}

export interface FeelSceneReport {
  characterCount: number;
  flaggedCharacters: string[];
  characters: CharacterFeelDiagnostic[];
  warnings: string[];
}

function round3(n: number): number {
  return Number(n.toFixed(3));
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function dist3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function quatAngleDeg(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number]
): number {
  const dot = Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]));
  return (2 * Math.acos(dot) * 180) / Math.PI;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

/**
 * Pure non-visual character animation & locomotion "feel" verifier:
 * detects frozen bind/T-pose sliding, running-in-place without world travel,
 * planted stance-foot skating, and 1-tick joint rotation pops.
 */
export function auditCharacterFeelSamples(
  characterId: string,
  moduleId: string,
  samples: readonly CharacterFeelFrameSample[],
  opts?: CharacterFeelAuditOptions
): CharacterFeelDiagnostic {
  const minMovingSpeed = opts?.minMovingRootSpeedMps ?? 0.35;
  const maxFootSlip = opts?.maxPlantedFootSlipMps ?? 0.48;
  const plantedClearance = opts?.plantedClearanceMeters ?? 0.08;
  const popThresholdDeg = opts?.popAngleThresholdDeg ?? 62;
  const allowInPlace = Boolean(opts?.allowInPlace);

  if (samples.length < 4) {
    return {
      characterId,
      moduleId,
      sampleCount: samples.length,
      avgRootSpeedMps: 0,
      maxBindDeviationMeters: 0,
      avgLimbSpeedMps: 0,
      maxPlantedFootSlipMps: 0,
      stuckInBindPose: false,
      runningInPlace: false,
      footSliding: false,
      popCount: 0,
      worstPopDeg: 0,
      passed: true,
      warnings: [],
    };
  }

  const refLimbs = samples[0].localLimbPoints;
  let maxBindDev = 0;
  let sumRootSpeed = 0;
  let sumLimbSpeed = 0;
  let stepPairs = 0;
  const plantedFootSlips: number[] = [];
  const jointStepAnglesByIdx: number[][] = [];

  for (let i = 0; i < samples.length; i++) {
    const cur = samples[i];
    for (let k = 0; k < Math.min(refLimbs.length, cur.localLimbPoints.length); k++) {
      const dev = dist3(cur.localLimbPoints[k], refLimbs[k]);
      if (dev > maxBindDev) maxBindDev = dev;
    }

    if (i > 0) {
      const prev = samples[i - 1];
      const dt = cur.time - prev.time;
      if (dt > 1e-5) {
        stepPairs++;
        sumRootSpeed += dist3(cur.rootPos, prev.rootPos) / dt;

        const limbCount = Math.min(prev.localLimbPoints.length, cur.localLimbPoints.length);
        if (limbCount > 0) {
          let maxStepLimbSpeed = 0;
          for (let k = 0; k < limbCount; k++) {
            const s = dist3(cur.localLimbPoints[k], prev.localLimbPoints[k]) / dt;
            if (s > maxStepLimbSpeed) maxStepLimbSpeed = s;
          }
          sumLimbSpeed += maxStepLimbSpeed;
        }

        if (cur.feet && prev.feet) {
          const fCount = Math.min(cur.feet.length, prev.feet.length);
          for (let f = 0; f < fCount; f++) {
            const cf = cur.feet[f];
            const pf = prev.feet[f];
            const curPlanted = cf.worldPos[1] - cf.groundY <= plantedClearance;
            const prevPlanted = pf.worldPos[1] - pf.groundY <= plantedClearance;
            if (curPlanted && prevPlanted) {
              const horizSlip = Math.hypot(cf.worldPos[0] - pf.worldPos[0], cf.worldPos[2] - pf.worldPos[2]) / dt;
              plantedFootSlips.push(horizSlip);
            }
          }
        }

        if (cur.jointQuaternions && prev.jointQuaternions) {
          const qCount = Math.min(cur.jointQuaternions.length, prev.jointQuaternions.length);
          for (let q = 0; q < qCount; q++) {
            const deg = quatAngleDeg(prev.jointQuaternions[q], cur.jointQuaternions[q]);
            if (!jointStepAnglesByIdx[q]) jointStepAnglesByIdx[q] = [];
            jointStepAnglesByIdx[q].push(deg);
          }
        }
      }
    }
  }

  const avgRootSpeedMps = stepPairs > 0 ? sumRootSpeed / stepPairs : 0;
  const avgLimbSpeedMps = stepPairs > 0 ? sumLimbSpeed / stepPairs : 0;
  const p75FootSlip =
    plantedFootSlips.length >= 3
      ? [...plantedFootSlips].sort((a, b) => a - b)[Math.floor(plantedFootSlips.length * 0.75)]
      : plantedFootSlips.length > 0
        ? Math.max(...plantedFootSlips)
        : 0;

  let popCount = 0;
  let worstPopDeg = 0;
  for (const series of jointStepAnglesByIdx) {
    if (!series || series.length < 3) continue;
    const med = Math.max(2.0, median(series));
    for (const deg of series) {
      if (deg >= popThresholdDeg && deg >= med * 3.5) {
        popCount++;
        if (deg > worstPopDeg) worstPopDeg = deg;
      }
    }
  }

  const hasLimbs = refLimbs.length > 0;
  const stuckInBindPose =
    hasLimbs && samples.length >= 8 && avgRootSpeedMps >= minMovingSpeed && maxBindDev < 0.008;
  const runningInPlace =
    hasLimbs &&
    !allowInPlace &&
    samples.length >= 10 &&
    avgLimbSpeedMps >= 0.28 &&
    avgRootSpeedMps < 0.04;
  const footSliding = plantedFootSlips.length >= 3 && p75FootSlip > maxFootSlip;

  const warnings: string[] = [];
  if (stuckInBindPose) {
    warnings.push(
      `Character "${characterId}" (${moduleId}) moves at ${round2(
        avgRootSpeedMps
      )} m/s in a frozen bind pose (limb deviation ${round3(maxBindDev)}m)`
    );
  }
  if (runningInPlace) {
    warnings.push(
      `Character "${characterId}" (${moduleId}) animates limbs (${round2(
        avgLimbSpeedMps
      )} m/s) while stationary (root speed ${round3(avgRootSpeedMps)} m/s)`
    );
  }
  if (footSliding) {
    warnings.push(
      `Foot sliding on "${characterId}" (${moduleId}): planted stance foot slips at ${round2(
        p75FootSlip
      )} m/s (> ${maxFootSlip} m/s)`
    );
  }
  if (popCount > 0) {
    warnings.push(
      `Pose discontinuity pop on "${characterId}" (${moduleId}): ${popCount} single-tick joint snap(s), worst ${round2(
        worstPopDeg
      )} deg`
    );
  }

  return {
    characterId,
    moduleId,
    sampleCount: samples.length,
    avgRootSpeedMps: round3(avgRootSpeedMps),
    maxBindDeviationMeters: round3(maxBindDev),
    avgLimbSpeedMps: round3(avgLimbSpeedMps),
    maxPlantedFootSlipMps: round3(p75FootSlip),
    stuckInBindPose,
    runningInPlace,
    footSliding,
    popCount,
    worstPopDeg: round2(worstPopDeg),
    passed: warnings.length === 0,
    warnings,
  };
}

interface RegisteredFeelEntry {
  moduleId: string;
  characterId: string;
  root: THREE.Object3D;
  limbs: THREE.Object3D[];
  feet: THREE.Object3D[];
  opts?: CharacterFeelAuditOptions;
  samples: CharacterFeelFrameSample[];
}

export class CharacterFeelRegistry {
  private readonly entries = new Map<string, RegisteredFeelEntry>();
  private readonly maxSamples = 48;

  register(
    moduleId: string,
    characterId: string,
    root: THREE.Object3D,
    opts?: CharacterFeelRegistrationOptions
  ): void {
    const discoveredLimbs: THREE.Object3D[] = [];
    const discoveredFeet: THREE.Object3D[] = [];
    if (!opts?.limbs || !opts?.feet) {
      root.traverse((child) => {
        if (child === root) return;
        const nm = (child.name || "").toLowerCase();
        if (!opts?.feet && /\b(foot|ankle|toe|sole|heel)\b/.test(nm) && discoveredFeet.length < 4) {
          discoveredFeet.push(child);
        }
        if (!opts?.limbs && discoveredLimbs.length < 12 && (child.children.length > 0 || (child as THREE.Mesh).isMesh)) {
          discoveredLimbs.push(child);
        }
      });
    }
    const key = `${moduleId}::${characterId}`;
    this.entries.set(key, {
      moduleId,
      characterId,
      root,
      limbs: opts?.limbs ? [...opts.limbs] : discoveredLimbs,
      feet: opts?.feet ? [...opts.feet] : discoveredFeet,
      opts,
      samples: [],
    });
  }

  sampleModule(moduleId: string, elapsedSec: number, getTerrainHeight: (x: number, z: number) => number): void {
    const rootWorld = new THREE.Vector3();
    const rootInv = new THREE.Matrix4();
    const tmpWorld = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();

    for (const entry of this.entries.values()) {
      if (entry.moduleId !== moduleId || !entry.root.visible) continue;
      if (entry.samples.length > 0 && elapsedSec <= entry.samples[entry.samples.length - 1].time) {
        continue;
      }
      entry.root.updateWorldMatrix(true, true);
      entry.root.getWorldPosition(rootWorld);
      rootInv.copy(entry.root.matrixWorld).invert();

      const localLimbPoints: Array<[number, number, number]> = [];
      const jointQuaternions: Array<[number, number, number, number]> = [];
      for (const limb of entry.limbs) {
        limb.getWorldPosition(tmpWorld);
        tmpWorld.applyMatrix4(rootInv);
        localLimbPoints.push([tmpWorld.x, tmpWorld.y, tmpWorld.z]);
        tmpQuat.copy(limb.quaternion);
        jointQuaternions.push([tmpQuat.x, tmpQuat.y, tmpQuat.z, tmpQuat.w]);
      }

      const feet =
        entry.feet.length > 0
          ? entry.feet.map((foot) => {
              foot.getWorldPosition(tmpWorld);
              return {
                worldPos: [tmpWorld.x, tmpWorld.y, tmpWorld.z] as const,
                groundY: getTerrainHeight(tmpWorld.x, tmpWorld.z),
              };
            })
          : undefined;

      entry.samples.push({
        time: elapsedSec,
        rootPos: [rootWorld.x, rootWorld.y, rootWorld.z],
        localLimbPoints,
        feet,
        jointQuaternions,
      });
      if (entry.samples.length > this.maxSamples) {
        entry.samples.shift();
      }
    }
  }

  clearOwner(moduleId: string): void {
    for (const [k, v] of this.entries.entries()) {
      if (v.moduleId === moduleId) {
        this.entries.delete(k);
      }
    }
  }

  inspect(opts?: { moduleId?: string }): FeelSceneReport {
    const characters: CharacterFeelDiagnostic[] = [];
    const flaggedCharacters: string[] = [];
    const warnings: string[] = [];

    for (const entry of this.entries.values()) {
      if (opts?.moduleId && entry.moduleId !== opts.moduleId) continue;
      const diag = auditCharacterFeelSamples(entry.characterId, entry.moduleId, entry.samples, entry.opts);
      characters.push(diag);
      if (!diag.passed) {
        flaggedCharacters.push(entry.characterId);
        for (const w of diag.warnings) warnings.push(w);
      }
    }

    return {
      characterCount: characters.length,
      flaggedCharacters,
      characters,
      warnings: warnings.slice(0, 8),
    };
  }
}

export function createEmptyFeelReport(): FeelSceneReport {
  return {
    characterCount: 0,
    flaggedCharacters: [],
    characters: [],
    warnings: [],
  };
}

/**
 * Scan mounted module object trees for repeated static `THREE.Mesh` instances sharing
 * identical geometry signatures that should be batched into `THREE.InstancedMesh`.
 */
export function detectInstancingCandidates(
  moduleObjects: ReadonlyArray<{ moduleId: string; objects: readonly THREE.Object3D[] }>,
  opts?: { minCopies?: number }
): InstancingCandidateDiagnostic[] {
  const minCopies = Math.max(4, opts?.minCopies ?? 24);
  const buckets = new Map<
    string,
    { moduleId: string; sampleName: string; count: number; trianglesEach: number }
  >();

  for (const { moduleId, objects } of moduleObjects) {
    for (const root of objects) {
      if (!root.visible) continue;
      root.traverse((node) => {
        if (!node.visible) return;
        const mesh = node as THREE.Mesh & {
          isInstancedMesh?: boolean;
          isSkinnedMesh?: boolean;
        };
        if (!mesh.isMesh || mesh.isInstancedMesh || mesh.isSkinnedMesh || !mesh.geometry) return;
        const posAttr = mesh.geometry.getAttribute("position");
        if (!posAttr || posAttr.count < 4) return;
        const idxCount = mesh.geometry.index ? mesh.geometry.index.count : posAttr.count;
        const tris = Math.max(1, Math.floor(idxCount / 3));
        const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        const matSig = mat ? `${mat.type}:${(mat as THREE.MeshStandardMaterial).color?.getHexString?.() ?? ""}` : "none";
        const key = `${moduleId}::${posAttr.count}:${idxCount}:${matSig}`;
        const prev = buckets.get(key);
        if (prev) {
          prev.count++;
        } else {
          buckets.set(key, {
            moduleId,
            sampleName: mesh.name || root.name || mesh.type,
            count: 1,
            trianglesEach: tris,
          });
        }
      });
    }
  }

  const out: InstancingCandidateDiagnostic[] = [];
  for (const b of buckets.values()) {
    if (b.count >= minCopies) {
      out.push({
        moduleId: b.moduleId,
        sampleName: b.sampleName,
        meshCount: b.count,
        trianglesEach: b.trianglesEach,
        totalTriangles: b.count * b.trianglesEach,
        suggestion: `Batch ${b.count} static "${b.sampleName}" meshes in "${b.moduleId}" into a single THREE.InstancedMesh to save ${
          b.count - 1
        } draw calls.`,
      });
    }
  }
  out.sort((a, b) => b.meshCount - a.meshCount);
  return out.slice(0, 6);
}

/**
 * One-call frame bottleneck attribution (`PerformanceWhyReport`):
 * distinguishes display-paced healthy frames from CPU script hotspots, draw-call bloat, and multi-pass GPU load.
 */
export function classifyFrameBottleneck(params: {
  fps: number;
  drawCalls: number;
  triangles: number;
  heavyPasses: number;
  moduleTimings: ReadonlyArray<{ moduleId: string; emaMs: number; peakMs: number }>;
  instancingCandidates?: readonly InstancingCandidateDiagnostic[];
}): PerformanceWhyReport {
  const { fps, drawCalls, triangles, heavyPasses } = params;
  const candidates = params.instancingCandidates ? [...params.instancingCandidates] : [];
  const totalCpu = params.moduleTimings.reduce((acc, m) => acc + Math.max(0, m.emaMs), 0);

  const timings: ModuleCpuTimingSummary[] = [...params.moduleTimings]
    .sort((a, b) => b.emaMs - a.emaMs)
    .slice(0, 6)
    .map((m) => ({
      moduleId: m.moduleId,
      emaMs: round3(m.emaMs),
      peakMs: round3(m.peakMs),
      sharePct: totalCpu > 0.05 ? round2((m.emaMs / totalCpu) * 100) : 0,
    }));

  const hotModule = timings[0] && timings[0].emaMs >= 0.25 ? timings[0] : null;
  const warnings: string[] = [];

  for (const c of candidates) {
    warnings.push(c.suggestion);
  }

  let boundBy: FrameBottleneckKind = "vsync_or_idle";
  let headline = `vsync/idle paced (${fps} FPS, ${round2(totalCpu)}ms module CPU, ${drawCalls} draws)`;

  if (hotModule && (hotModule.emaMs >= 7.5 || (fps < 45 && hotModule.emaMs >= 4.0 && hotModule.sharePct >= 45))) {
    boundBy = "cpu_module";
    headline = `cpu_module bound: "${hotModule.moduleId}" uses ${hotModule.emaMs}ms/frame (${hotModule.sharePct}% of script CPU, peak ${hotModule.peakMs}ms) at ${fps} FPS`;
    warnings.unshift(headline);
  } else if (heavyPasses >= 3 && fps < 48) {
    boundBy = "gpu_passes";
    headline = `gpu_passes bound: ${heavyPasses} extra full-scene reflection/transmission passes at ${fps} FPS`;
  } else if (drawCalls > 240 && (fps < 50 || candidates.length > 0)) {
    boundBy = "draw_calls";
    headline = `draw_calls bound: ${drawCalls} draw calls (${triangles} tris) at ${fps} FPS`;
  } else if (fps > 0 && fps < 35) {
    boundBy = "frame_budget";
    headline = `frame_budget strained: ${fps} FPS (${round2(totalCpu)}ms script CPU, ${drawCalls} draws, ${triangles} tris)`;
  }

  return {
    boundBy,
    headline,
    totalModuleCpuMs: round3(totalCpu),
    hotModule,
    moduleTimings: timings,
    instancingCandidates: candidates,
    warnings: warnings.slice(0, 8),
  };
}
