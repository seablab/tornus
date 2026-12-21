/**
 * Procedural animation, rigid joint-chain drift verification, attention-lead sequencing,
 * screen-space motion-jump detection, scalar track regression auditing, and part-local
 * surface wear sampling for Tornus Mode 1 (`TornusRuntime`).
 *
 * Adapted for TypeScript / Three.js WebGPU from C++ 3D Styles (`https://github.com/petergpt/cpp-3d-styles`,
 * `skills/code-to-video-cpp/scripts/check_bones.cpp`, `scripts/compare_tracks.py`,
 * `examples/wet-enamel/enamel.hpp`, and `references/motion.md`),
 * Copyright (c) 2026 petergpt and contributors, licensed under the MIT License.
 */
import * as THREE from "three";
import type {
  AttentionLeadOptions,
  AttentionLeadState,
  BoneChainAuditOptions,
  BoneChainAuditReport,
  BoneChainLinkDrift,
  BoneChainPoseSample,
  BoneChainRegistrationOptions,
  KinematicsChainDiagnostic,
  KinematicsSceneReport,
  LocalEnamelSample,
  MotionTrackComparisonReport,
  MotionTrackErrorSummary,
  MotionTrackObservation,
  MotionTrackPeakMark,
  ScreenMotionAuditOptions,
  ScreenMotionAuditReport,
  ScreenMotionFrameSample,
  TornusKinematicsKit,
  Vec3Input,
} from "./types";

function round4(n: number): number {
  return Number(n.toFixed(4));
}

function toTuple3(v: Vec3Input): [number, number, number] {
  if (!("x" in v)) {
    if (v.length !== 3) {
      throw new Error(`Expected 3D vector tuple [x, y, z], got length ${v.length}.`);
    }
    const [x, y, z] = v;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error("Non-finite coordinate in 3D vector tuple.");
    }
    return [x, y, z];
  }
  const { x, y, z } = v;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error("Non-finite coordinate in 3D vector object.");
  }
  return [x, y, z];
}

function dist3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

function wrapAngleRad(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function medianOfSorted(sorted: readonly number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = n >> 1;
  return n % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

/**
 * Audit one rigid joint chain across >= 2 monotonically ordered pose samples in model or world space
 * (TypeScript port of `check_bones.cpp`). Catches bone-stretching bugs caused by linearly interpolating
 * joint endpoints instead of solving joint rotations and reconstructing fixed link lengths.
 */
export function auditBoneChain(
  samples: readonly BoneChainPoseSample[],
  opts?: BoneChainAuditOptions
): BoneChainAuditReport {
  const maxDriftPct = opts?.maxDriftPct ?? 1.0;
  if (!Number.isFinite(maxDriftPct) || maxDriftPct < 0) {
    throw new Error("maxDriftPct must be a finite non-negative percentage.");
  }
  if (!Array.isArray(samples) || samples.length < 2) {
    throw new Error("Supply a reference pose and at least one later sample.");
  }

  const refLengths: number[] = [];
  const peaks: Array<{ driftPct: number; time: number; length: number }> = [];
  let prevTime = -Infinity;
  let expectedJointCount = 0;

  for (let rowIdx = 0; rowIdx < samples.length; rowIdx++) {
    const sample = samples[rowIdx];
    if (!Number.isFinite(sample.time)) {
      throw new Error(`Invalid non-finite sample timestamp at row ${rowIdx}.`);
    }
    if (rowIdx > 0 && sample.time <= prevTime) {
      throw new Error(
        `Sample timestamps must increase strictly (row ${rowIdx}: ${sample.time} <= ${prevTime}).`
      );
    }
    prevTime = sample.time;

    if (!Array.isArray(sample.joints) || sample.joints.length < 2) {
      throw new Error(`Sample at row ${rowIdx} must contain at least 2 joints.`);
    }
    const pts = sample.joints.map(toTuple3);
    if (rowIdx === 0) {
      expectedJointCount = pts.length;
    } else if (pts.length !== expectedJointCount) {
      throw new Error(
        `Inconsistent joint count at row ${rowIdx}: expected ${expectedJointCount}, got ${pts.length}.`
      );
    }

    for (let j = 0; j < pts.length - 1; j++) {
      const length = dist3(pts[j], pts[j + 1]);
      if (!Number.isFinite(length) || (rowIdx === 0 && length <= 0)) {
        throw new Error(`Invalid zero or non-finite reference link length at link ${j}-${j + 1}.`);
      }
      if (rowIdx === 0) {
        refLengths.push(length);
        peaks.push({ driftPct: 0, time: sample.time, length });
      } else {
        const driftPct = (100 * Math.abs(length - refLengths[j])) / refLengths[j];
        if (!Number.isFinite(driftPct)) {
          throw new Error(`Non-finite drift computed at row ${rowIdx}, link ${j}-${j + 1}.`);
        }
        if (driftPct > peaks[j].driftPct) {
          peaks[j] = { driftPct, time: sample.time, length };
        }
      }
    }
  }

  let worstDriftPct = 0;
  let worstLinkIndex = 0;
  const links: BoneChainLinkDrift[] = peaks.map((p, idx) => {
    if (p.driftPct > worstDriftPct) {
      worstDriftPct = p.driftPct;
      worstLinkIndex = idx;
    }
    return {
      linkIndex: idx,
      label: `${idx}-${idx + 1}`,
      referenceLength: round4(refLengths[idx]),
      observedLength: round4(p.length),
      peakDriftPct: round4(p.driftPct),
      peakTime: round4(p.time),
      exceeded: p.driftPct > maxDriftPct,
    };
  });

  const failedLinks = links.filter((l) => l.exceeded);
  return {
    passed: failedLinks.length === 0,
    sampleCount: samples.length,
    maxDriftPct,
    worstDriftPct: round4(worstDriftPct),
    worstLinkIndex,
    links,
    warnings: failedLinks.map(
      (l) =>
        `Link ${l.label} drifted ${l.peakDriftPct}% (${l.referenceLength} -> ${l.observedLength}) at t=${l.peakTime} (max ${maxDriftPct}%)`
    ),
  };
}

/**
 * Reconstruct exact rigid joint positions from a root position, per-link direction vectors,
 * and fixed link rest lengths so link-length drift is identically 0% across all poses.
 */
export function solveRigidChainPositions(
  root: Vec3Input,
  linkDirections: readonly Vec3Input[],
  linkLengths: readonly number[]
): Array<[number, number, number]> {
  if (linkDirections.length !== linkLengths.length) {
    throw new Error(
      `linkDirections length (${linkDirections.length}) must equal linkLengths length (${linkLengths.length}).`
    );
  }
  const start = toTuple3(root);
  const out: Array<[number, number, number]> = [start];
  let cx = start[0];
  let cy = start[1];
  let cz = start[2];

  for (let i = 0; i < linkLengths.length; i++) {
    const len = linkLengths[i];
    if (!Number.isFinite(len) || len <= 0) {
      throw new Error(`Link ${i} rest length must be finite and positive (got ${len}).`);
    }
    const [dx, dy, dz] = toTuple3(linkDirections[i]);
    const norm = Math.hypot(dx, dy, dz);
    if (norm <= 1e-12) {
      throw new Error(`Link ${i} direction vector has zero magnitude.`);
    }
    const inv = len / norm;
    cx += dx * inv;
    cy += dy * inv;
    cz += dz * inv;
    out.push([cx, cy, cz]);
  }
  return out;
}

/**
 * Built-in failing negative control from `check_bones.cpp --demo`:
 * Two endpoint-interpolated poses of a failed thumb pinch (units in mm, frames 320 and 357),
 * proving the bone-chain verifier rejects linear endpoint lerping (`passed === false`).
 */
export function runThumbPinchEndpointLerpControl(maxDriftPct = 1.0): BoneChainAuditReport {
  const frames = [320, 357] as const;
  const samples: BoneChainPoseSample[] = frames.map((f) => {
    const h = f === 320 ? 0.177 : 0.831;
    return {
      time: f,
      joints: [
        [-46, -18, 51],
        [-54 + 35 * h, -22 - 23 * h, 73 + 7 * h],
        [-56 + 62 * h, -26 - 14 * h, 92 + 5 * h],
      ],
    };
  });
  return auditBoneChain(samples, { maxDriftPct });
}

function stepCriticallyDampedAngle(
  angle: number,
  velocity: number,
  target: number,
  omega: number,
  dt: number
): { angle: number; velocity: number } {
  const err = wrapAngleRad(target - angle);
  // Exact analytical update for x'' + 2*w*x' + w^2*(x - target) = 0 with x_0 - target = -err
  const x0 = -err;
  const v0 = velocity;
  const expTerm = Math.exp(-omega * dt);
  const c1 = v0 + omega * x0;
  const nextOffset = (x0 + c1 * dt) * expTerm;
  const nextVel = (v0 - c1 * omega * dt) * expTerm;
  return {
    angle: wrapAngleRad(target + nextOffset),
    velocity: nextVel,
  };
}

/**
 * Step a 3-stage attention-lead cascade (`gaze -> head -> torso`, adapted from `references/motion.md`):
 * eyes acquire a new target first (~6 frames), the head turns second (~16 frames), and the torso/coat
 * absorbs residual rotation last (~28 frames) without uniform sine-wave delays or 360-degree wrap snaps.
 */
export function stepAttentionLeadChain(
  state: AttentionLeadState,
  targetAngleRad: number,
  dtSec: number,
  opts?: AttentionLeadOptions
): AttentionLeadState {
  const dt = Math.max(0, Math.min(0.25, Number.isFinite(dtSec) ? dtSec : 0));
  if (dt === 0) return { ...state };

  const gazeOmega = Math.max(1, opts?.gazeOmega ?? 28);
  const headOmega = Math.max(0.5, opts?.headOmega ?? 10.5);
  const torsoOmega = Math.max(0.25, opts?.torsoOmega ?? 4.2);
  const headFollowRatio = THREE.MathUtils.clamp(opts?.headFollowRatio ?? 1.0, 0, 1);
  const torsoFollowRatio = THREE.MathUtils.clamp(opts?.torsoFollowRatio ?? 1.0, 0, 1);

  const origin = state.torsoAngle;
  const relTarget = wrapAngleRad(targetAngleRad - origin);
  const headTarget = origin + relTarget * headFollowRatio;
  const torsoTarget = origin + relTarget * torsoFollowRatio;

  const nextGaze = stepCriticallyDampedAngle(state.gazeAngle, state.gazeVelocity, targetAngleRad, gazeOmega, dt);
  const nextHead = stepCriticallyDampedAngle(state.headAngle, state.headVelocity, headTarget, headOmega, dt);
  const nextTorso = stepCriticallyDampedAngle(state.torsoAngle, state.torsoVelocity, torsoTarget, torsoOmega, dt);

  return {
    gazeAngle: nextGaze.angle,
    gazeVelocity: nextGaze.velocity,
    headAngle: nextHead.angle,
    headVelocity: nextHead.velocity,
    torsoAngle: nextTorso.angle,
    torsoVelocity: nextTorso.velocity,
  };
}

/**
 * Audit a moving subject in both world coordinates and projected screen coordinates across frames
 * (`references/motion.md`: "If the camera travels, track the subject in screen coordinates as well
 * as world coordinates. A well-eased pan and a well-eased paw can add up to a one-frame leap.").
 */
export function auditScreenMotionTrack(
  frames: readonly ScreenMotionFrameSample[],
  opts?: ScreenMotionAuditOptions
): ScreenMotionAuditReport {
  if (!Array.isArray(frames) || frames.length < 3) {
    throw new Error("auditScreenMotionTrack requires at least 3 frame samples.");
  }
  const viewportWidth = Math.max(1, opts?.viewportWidth ?? 1920);
  const viewportHeight = Math.max(1, opts?.viewportHeight ?? 1080);
  const maxJumpRatio = Math.max(1.1, opts?.maxJumpRatio ?? 3.2);
  const minFlagStepNorm = Math.max(0.001, opts?.minFlagStepNorm ?? 0.035);

  const projVec = new THREE.Vector3();
  const projected = frames.map((f, idx) => {
    if (idx > 0 && f.frame <= frames[idx - 1].frame) {
      throw new Error(`Frame numbers must increase strictly (index ${idx}: ${f.frame}).`);
    }
    const world = toTuple3(f.worldPos);
    if (typeof f.screenX === "number" && typeof f.screenY === "number") {
      return {
        frame: f.frame,
        world,
        sx: f.screenX,
        sy: f.screenY,
        inFrustum: f.inFrustum ?? (f.screenX >= 0 && f.screenX <= 1 && f.screenY >= 0 && f.screenY <= 1),
      };
    }
    if (!f.camera) {
      throw new Error(`Frame ${f.frame} must supply either a THREE.Camera or explicit screenX/screenY.`);
    }
    f.camera.updateMatrixWorld();
    projVec.set(world[0], world[1], world[2]).project(f.camera);
    const sx = (projVec.x + 1) * 0.5;
    const sy = (1 - projVec.y) * 0.5;
    const inFrustum =
      projVec.z >= -1 && projVec.z <= 1 && projVec.x >= -1 && projVec.x <= 1 && projVec.y >= -1 && projVec.y <= 1;
    return { frame: f.frame, world, sx, sy, inFrustum };
  });

  const worldSteps: number[] = [];
  const screenStepsNorm: number[] = [];
  const screenStepsPx: number[] = [];
  let maxWorldStepMeters = 0;
  let maxScreenStepNorm = 0;
  let maxScreenStepPx = 0;
  let worstStepFrame = projected[1].frame;
  let outOfFrustumFrames = 0;

  for (let i = 0; i < projected.length; i++) {
    if (!projected[i].inFrustum) outOfFrustumFrames++;
    if (i === 0) continue;
    const prev = projected[i - 1];
    const cur = projected[i];
    const dtFrames = Math.max(1, cur.frame - prev.frame);
    const wStep = dist3(prev.world, cur.world) / dtFrames;
    const dxNorm = (cur.sx - prev.sx) / dtFrames;
    const dyNorm = (cur.sy - prev.sy) / dtFrames;
    const sNorm = Math.hypot(dxNorm, dyNorm);
    const sPx = Math.hypot(dxNorm * viewportWidth, dyNorm * viewportHeight);

    worldSteps.push(wStep);
    screenStepsNorm.push(sNorm);
    screenStepsPx.push(sPx);

    if (wStep > maxWorldStepMeters) maxWorldStepMeters = wStep;
    if (sNorm > maxScreenStepNorm) {
      maxScreenStepNorm = sNorm;
      maxScreenStepPx = sPx;
      worstStepFrame = cur.frame;
    }
  }

  const sortedNorm = [...screenStepsNorm].sort((a, b) => a - b);
  const sortedPx = [...screenStepsPx].sort((a, b) => a - b);
  const medianScreenStepNorm = medianOfSorted(sortedNorm);
  const medianScreenStepPx = medianOfSorted(sortedPx);
  const jumpRatio = maxScreenStepNorm / Math.max(medianScreenStepNorm, 1e-4);
  const hasScreenLeap = maxScreenStepNorm >= minFlagStepNorm && jumpRatio > maxJumpRatio;

  const warnings: string[] = [];
  if (hasScreenLeap) {
    warnings.push(
      `Screen-space motion leap at frame ${worstStepFrame}: ${round4(maxScreenStepPx)} px (${round4(
        jumpRatio
      )}x median ${round4(medianScreenStepPx)} px)`
    );
  }
  if (outOfFrustumFrames > 0) {
    warnings.push(`Subject left camera frustum on ${outOfFrustumFrames}/${projected.length} sampled frames`);
  }

  return {
    passed: !hasScreenLeap,
    frameCount: projected.length,
    outOfFrustumFrames,
    medianScreenStepNorm: round4(medianScreenStepNorm),
    maxScreenStepNorm: round4(maxScreenStepNorm),
    medianScreenStepPx: round4(medianScreenStepPx),
    maxScreenStepPx: round4(maxScreenStepPx),
    maxWorldStepMeters: round4(maxWorldStepMeters),
    jumpRatio: round4(jumpRatio),
    worstStepFrame,
    warnings,
  };
}

/**
 * Compare `before` and `after` scalar feature tracks against a `target` reference while preserving
 * missing/unverified intervals (`null`), reporting median, p90, worst adjacent-frame error change,
 * and largest single-frame regression (TypeScript port of `compare_tracks.py`).
 */
export function compareMotionTracks(
  rows: readonly MotionTrackObservation[]
): MotionTrackComparisonReport[] {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("compareMotionTracks requires at least one observation row.");
  }

  const groups = new Map<
    string,
    {
      shot: string;
      feature: string;
      track: Map<number, { target: number | null; before: number | null; after: number | null }>;
    }
  >();

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const shot = String(r.shot ?? "").trim();
    const feature = String(r.feature ?? "").trim();
    if (!shot || !feature || !Number.isInteger(r.frame) || r.frame < 0) {
      throw new Error(`Invalid shot, feature, or frame at row ${i}.`);
    }
    for (const key of ["target", "before", "after"] as const) {
      const val = r[key];
      if (val !== null && val !== undefined && !Number.isFinite(val)) {
        throw new Error(`Non-finite ${key} observation at row ${i} (use null for missing evidence).`);
      }
    }
    const gKey = `${shot}\u0000${feature}`;
    let group = groups.get(gKey);
    if (!group) {
      group = { shot, feature, track: new Map() };
      groups.set(gKey, group);
    }
    if (group.track.has(r.frame)) {
      throw new Error(`Duplicate observation for shot="${shot}", feature="${feature}", frame=${r.frame}.`);
    }
    group.track.set(r.frame, {
      target: r.target ?? null,
      before: r.before ?? null,
      after: r.after ?? null,
    });
  }

  const sortedKeys = Array.from(groups.keys()).sort();
  return sortedKeys.map((gKey) => {
    const { shot, feature, track } = groups.get(gKey)!;
    const frames = Array.from(track.keys()).sort((a, b) => a - b);
    const validFrames: number[] = [];
    const unpairedFrames: number[] = [];
    const unlistedRanges: Array<[number, number]> = [];

    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const obs = track.get(f)!;
      if (obs.target !== null && obs.before !== null && obs.after !== null) {
        validFrames.push(f);
      } else {
        unpairedFrames.push(f);
      }
      if (i > 0 && f > frames[i - 1] + 1) {
        unlistedRanges.push([frames[i - 1] + 1, f - 1]);
      }
    }

    if (validFrames.length === 0) {
      return {
        shot,
        feature,
        pairedCount: 0,
        rowCount: frames.length,
        unpairedFrames,
        unlistedRanges,
        before: null,
        after: null,
        largestRegression: null,
      };
    }

    const pickPeak = (
      values: Map<number, number>,
      includePrev = false
    ): MotionTrackPeakMark | null => {
      let bestFrame: number | null = null;
      let bestVal = -Infinity;
      for (const [f, v] of values.entries()) {
        if (v > bestVal) {
          bestVal = v;
          bestFrame = f;
        }
      }
      if (bestFrame === null) return null;
      const cur = track.get(bestFrame)!;
      const mark: MotionTrackPeakMark = {
        frame: bestFrame,
        amount: round4(bestVal),
        target: cur.target!,
        before: cur.before!,
        after: cur.after!,
      };
      if (includePrev && track.has(bestFrame - 1)) {
        const prev = track.get(bestFrame - 1)!;
        if (prev.target !== null && prev.before !== null && prev.after !== null) {
          mark.previousFrame = {
            frame: bestFrame - 1,
            target: prev.target,
            before: prev.before,
            after: prev.after,
          };
        }
      }
      return mark;
    };

    const absErrors = {
      before: new Map<number, number>(),
      after: new Map<number, number>(),
    };

    const summarizeSeries = (series: "before" | "after"): MotionTrackErrorSummary => {
      const signedDiffs = new Map<number, number>();
      const stepDiffs = new Map<number, number>();
      for (const f of validFrames) {
        const obs = track.get(f)!;
        const d = obs[series]! - obs.target!;
        signedDiffs.set(f, d);
        absErrors[series].set(f, Math.abs(d));
        if (signedDiffs.has(f - 1)) {
          stepDiffs.set(f, Math.abs(d - signedDiffs.get(f - 1)!));
        }
      }
      const sortedAbs = Array.from(absErrors[series].values()).sort((a, b) => a - b);
      const sortedSigned = Array.from(signedDiffs.values()).sort((a, b) => a - b);
      const p90Idx = Math.max(0, Math.ceil(0.9 * validFrames.length) - 1);
      return {
        medianAbs: round4(medianOfSorted(sortedAbs)),
        p90Abs: round4(sortedAbs[p90Idx]),
        medianSigned: round4(medianOfSorted(sortedSigned)),
        worstError: pickPeak(absErrors[series], false),
        worstStepEnding: pickPeak(stepDiffs, true),
      };
    };

    const beforeSummary = summarizeSeries("before");
    const afterSummary = summarizeSeries("after");
    const regressions = new Map<number, number>();
    for (const f of validFrames) {
      const delta = absErrors.after.get(f)! - absErrors.before.get(f)!;
      if (delta > 0) {
        regressions.set(f, delta);
      }
    }

    return {
      shot,
      feature,
      pairedCount: validFrames.length,
      rowCount: frames.length,
      unpairedFrames,
      unlistedRanges,
      before: beforeSummary,
      after: afterSummary,
      largestRegression: pickPeak(regressions, false),
    };
  });
}

function enamelRamp(lo: number, hi: number, x: number): number {
  const u = THREE.MathUtils.clamp((x - lo) / (hi - lo), 0, 1);
  return u * u * (3 - 2 * u);
}

function enamelRandom(x: number, y: number, part: number): number {
  let h =
    (Math.imul(x | 0, 0x8da6b343) ^
      Math.imul(y | 0, 0xd8163841) ^
      Math.imul(part >>> 0, 0xcb1ab31f)) >>>
    0;
  h = Math.imul((h ^ (h >>> 16)) >>> 0, 0x7feb352d) >>> 0;
  h = Math.imul((h ^ (h >>> 15)) >>> 0, 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

function enamelNoise(x: number, y: number, key: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = enamelRamp(0, 1, x - i);
  const v = enamelRamp(0, 1, y - j);
  const a = THREE.MathUtils.lerp(enamelRandom(i, j, key), enamelRandom(i + 1, j, key), u);
  const b = THREE.MathUtils.lerp(enamelRandom(i, j + 1, key), enamelRandom(i + 1, j + 1, key), u);
  return THREE.MathUtils.lerp(a, b, v);
}

/**
 * Deterministic CPU mirror of `examples/wet-enamel/enamel.hpp` in meters (`10 cm = 0.10 m = 1 enamel unit`).
 * Always evaluate in a moving part's own local coordinates (`localXYMeters`) with a stable `partSeed`
 * so scratches, primer chips, and water beads stay attached to moving metal while slope `{ dx, dy }`
 * rotates back into the lighting frame.
 */
export function sampleLocalEnamelCoat(
  localXYMeters: readonly [number, number],
  partSeed: number
): LocalEnamelSample {
  const part = Math.max(0, Math.floor(partSeed)) >>> 0;
  const x = localXYMeters[0] * 10.0;
  const y = localXYMeters[1] * 10.0;

  const grain = enamelNoise(x * 290, y * 290, part + 29);
  const mottling = enamelNoise(x * 67, y * 67, part + 43);
  const chips = enamelRamp(0.74, 0.98, 0.46 * grain + 0.33 * mottling + 0.21 * enamelNoise(x * 16, y * 16, part));
  let wear = chips;
  let dx = 0.028 * (grain - 0.5);
  let dy = 0.032 * (mottling - 0.5);

  for (let k = 0; k < 3; k++) {
    const scale = k === 1 ? 7.0 : 3.0;
    const u = x * scale + enamelRandom(7, k, part);
    const v = y * scale + enamelRandom(8, k, part);
    const i = Math.floor(u);
    const j = Math.floor(v);
    const s = part + 173 * k;
    const strength = enamelRandom(i, j, s);
    if (strength < 0.62) continue;

    let a = u - i - 0.5;
    let b = v - j - 0.5;
    const slant = 1.7 * enamelRandom(i + 7, j, s) - 0.85;
    if (k === 2) {
      const tmp = a;
      a = b;
      b = tmp;
    }
    const reach = 0.12 + 0.3 * enamelRandom(i, j + 5, s);
    if (Math.abs(a) >= reach) continue;

    const along = a / reach;
    const cut = b - slant * a + 0.052 * along * along + 0.009 * (grain - 0.5);
    const w = (0.002 + 0.014 * strength * strength) * (1 - along * along);
    const f = (1 - enamelRamp(w * 0.22, w + 0.004, Math.abs(cut))) * strength;
    wear = Math.max(wear, f);
    const wall = 0.44 * f * THREE.MathUtils.clamp(cut / (0.35 * w + 0.0001), -1, 1);
    dx += wall * (k === 2 ? 1.0 : -slant);
    dy += wall * (k === 2 ? -slant : 1.0);
  }

  let bead = 0;
  for (const density of [14, 41, 102] as const) {
    const u = x * density;
    const v = y * density;
    const i = Math.floor(u);
    const j = Math.floor(v);
    const s = part + density;
    const r = enamelRandom(i, j, s);
    if (r < (density === 14 ? 0.76 : 0.64)) continue;

    const radius = 0.044 + 0.21 * Math.pow(enamelRamp(0.62, 1.0, r), 2);
    let a = (u - i - 0.31 - 0.38 * enamelRandom(i + 3, j, s)) / radius;
    const b = (v - j - 0.31 - 0.38 * enamelRandom(i, j + 3, s)) / (radius * 1.08);
    a += (enamelNoise(x * 87, y * 87, s) - 0.5) * 0.14;
    const q = a * a + b * b;
    if (q >= 1.0) continue;

    bead = 1.0 - enamelRamp(0.58, 1.0, q);
    dx = -a * bead * 0.8;
    dy = -b * bead * 0.8;
    break;
  }

  return {
    primer: enamelRamp(0.21, 0.59, wear),
    metal: enamelRamp(0.58, 0.89, wear),
    dx,
    dy,
    bead,
    grain,
  };
}

/**
 * Rotate a 2D tangent-plane surface slope `(dx, dy)` sampled in part-local coordinates back into
 * the rotated world/lighting frame by `angleRad`.
 */
export function rotateLocalSlopeToWorld2D(
  slopeXY: readonly [number, number],
  angleRad: number
): [number, number] {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return [c * slopeXY[0] - s * slopeXY[1], s * slopeXY[0] + c * slopeXY[1]];
}

interface RegisteredBoneChainRecord {
  moduleId: string;
  chainId: string;
  joints: THREE.Object3D[];
  maxDriftPct: number;
  refLengths: number[] | null;
  peaks: Array<{ driftPct: number; time: number; length: number }>;
  sampleCount: number;
  lastSampleTime: number;
}

function sampleWorldJointPositions(joints: readonly THREE.Object3D[]): Array<[number, number, number]> | null {
  const tmp = new THREE.Vector3();
  const pts: Array<[number, number, number]> = [];
  for (let i = 0; i < joints.length; i++) {
    const obj = joints[i];
    if (!obj) return null;
    obj.updateWorldMatrix(true, false);
    obj.getWorldPosition(tmp);
    if (!Number.isFinite(tmp.x) || !Number.isFinite(tmp.y) || !Number.isFinite(tmp.z)) {
      return null;
    }
    pts.push([tmp.x, tmp.y, tmp.z]);
  }
  return pts;
}

export class KinematicsRegistry {
  private readonly chains = new Map<string, RegisteredBoneChainRecord>();

  registerChain(
    moduleId: string,
    chainId: string,
    joints: readonly THREE.Object3D[],
    opts?: BoneChainRegistrationOptions
  ): void {
    const cleanId = String(chainId ?? "").trim();
    if (!cleanId) {
      throw new Error("registerBoneChain requires a non-empty chainId.");
    }
    if (!Array.isArray(joints) || joints.length < 2) {
      throw new Error(`registerBoneChain("${cleanId}") requires at least 2 THREE.Object3D joint nodes.`);
    }
    const maxDriftPct = opts?.maxDriftPct ?? 1.0;
    if (!Number.isFinite(maxDriftPct) || maxDriftPct < 0) {
      throw new Error(`registerBoneChain("${cleanId}") maxDriftPct must be finite and non-negative.`);
    }

    const key = `${moduleId}::${cleanId}`;
    const rec: RegisteredBoneChainRecord = {
      moduleId,
      chainId: cleanId,
      joints: [...joints],
      maxDriftPct,
      refLengths: null,
      peaks: [],
      sampleCount: 0,
      lastSampleTime: -Infinity,
    };

    // Capture initial reference pose immediately if world positions are valid and non-degenerate
    this.sampleRecord(rec, 0);
    this.chains.set(key, rec);
  }

  sampleModuleChains(moduleId: string, elapsedSec: number): void {
    for (const rec of this.chains.values()) {
      if (rec.moduleId === moduleId) {
        this.sampleRecord(rec, elapsedSec);
      }
    }
  }

  sampleAll(elapsedSec: number): void {
    for (const rec of this.chains.values()) {
      this.sampleRecord(rec, elapsedSec);
    }
  }

  clearOwner(moduleId: string): void {
    for (const [key, rec] of Array.from(this.chains.entries())) {
      if (rec.moduleId === moduleId) {
        this.chains.delete(key);
      }
    }
  }

  inspect(opts?: { moduleId?: string }): KinematicsSceneReport {
    const diagnostics: KinematicsChainDiagnostic[] = [];
    const driftedChains: string[] = [];
    const warnings: string[] = [];

    for (const rec of this.chains.values()) {
      if (opts?.moduleId && rec.moduleId !== opts.moduleId) continue;
      const ref = rec.refLengths;
      const links: BoneChainLinkDrift[] =
        ref && rec.peaks.length === ref.length
          ? rec.peaks.map((p, idx) => ({
              linkIndex: idx,
              label: `${idx}-${idx + 1}`,
              referenceLength: round4(ref[idx]),
              observedLength: round4(p.length),
              peakDriftPct: round4(p.driftPct),
              peakTime: round4(p.time),
              exceeded: p.driftPct > rec.maxDriftPct,
            }))
          : [];

      let worstDriftPct = 0;
      let worstLinkIndex = 0;
      for (const l of links) {
        if (l.peakDriftPct > worstDriftPct) {
          worstDriftPct = l.peakDriftPct;
          worstLinkIndex = l.linkIndex;
        }
      }
      const passed = links.every((l) => !l.exceeded);
      if (!passed) {
        driftedChains.push(rec.chainId);
        const bad = links.find((l) => l.exceeded)!;
        warnings.push(
          `Bone-length drift in "${rec.chainId}" (${rec.moduleId}) link ${bad.label}: ${bad.peakDriftPct}% (${bad.referenceLength}m -> ${bad.observedLength}m, max ${rec.maxDriftPct}%)`
        );
      }

      diagnostics.push({
        chainId: rec.chainId,
        moduleId: rec.moduleId,
        jointCount: rec.joints.length,
        sampleCount: rec.sampleCount,
        maxDriftPct: rec.maxDriftPct,
        worstDriftPct: round4(worstDriftPct),
        worstLinkIndex,
        passed,
        links,
      });
    }

    return {
      chainCount: diagnostics.length,
      driftedChains,
      chains: diagnostics,
      warnings,
    };
  }

  private sampleRecord(rec: RegisteredBoneChainRecord, elapsedSec: number): void {
    const t = Number.isFinite(elapsedSec) ? elapsedSec : 0;
    const pts = sampleWorldJointPositions(rec.joints);
    if (!pts) return;

    if (!rec.refLengths) {
      const lengths: number[] = [];
      for (let j = 0; j < pts.length - 1; j++) {
        const d = dist3(pts[j], pts[j + 1]);
        if (!Number.isFinite(d) || d <= 1e-7) {
          return;
        }
        lengths.push(d);
      }
      rec.refLengths = lengths;
      rec.peaks = lengths.map((length) => ({ driftPct: 0, time: t, length }));
      rec.sampleCount = 1;
      rec.lastSampleTime = t;
      return;
    }

    for (let j = 0; j < pts.length - 1; j++) {
      const length = dist3(pts[j], pts[j + 1]);
      if (!Number.isFinite(length)) continue;
      const refLen = rec.refLengths[j];
      const driftPct = (100 * Math.abs(length - refLen)) / refLen;
      if (driftPct > rec.peaks[j].driftPct) {
        rec.peaks[j] = { driftPct, time: t, length };
      }
    }
    rec.sampleCount++;
    rec.lastSampleTime = t;
  }
}

export function createEmptyKinematicsReport(): KinematicsSceneReport {
  return {
    chainCount: 0,
    driftedChains: [],
    chains: [],
    warnings: [],
  };
}

export function createTornusKinematics(registry: KinematicsRegistry): TornusKinematicsKit {
  return {
    auditBoneChain,
    solveRigidChainPositions,
    stepAttentionLeadChain,
    auditScreenMotionTrack,
    compareMotionTracks,
    sampleLocalEnamelCoat,
    rotateLocalSlopeToWorld2D,
    inspect: (opts) => registry.inspect(opts),
  };
}
