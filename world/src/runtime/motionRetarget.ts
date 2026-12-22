import * as THREE from "three";
import { BVHLoader } from "three/examples/jsm/loaders/BVHLoader.js";

/**
 * Canonical bone mapping from CMU Graphics Lab `.bvh` (cgspeed / una-dinosauria)
 * onto MakeHuman MPFB2 `game_engine` skeleton bones (strictly topological: parents before children).
 */
export const CMU_TO_GAME_ENGINE_BONE_MAP: Readonly<Record<string, string>> = {
  Hips: "pelvis",
  LowerBack: "spine_01",
  Spine: "spine_02",
  Spine1: "spine_03",
  Neck: "neck_01",
  Neck1: "neck_01",
  Head: "head",
  LeftShoulder: "clavicle_l",
  LeftArm: "upperarm_l",
  LeftForeArm: "lowerarm_l",
  LeftHand: "hand_l",
  RightShoulder: "clavicle_r",
  RightArm: "upperarm_r",
  RightForeArm: "lowerarm_r",
  RightHand: "hand_r",
  LeftUpLeg: "thigh_l",
  LeftLeg: "calf_l",
  LeftFoot: "foot_l",
  LeftToeBase: "ball_l",
  RightUpLeg: "thigh_r",
  RightLeg: "calf_r",
  RightFoot: "foot_r",
  RightToeBase: "ball_r",
};

/** Limb direction pairs used to align differing T-pose (CMU) vs A-pose (MakeHuman) vs vertical (procedural) bind poses. */
const LIMB_DIRECTION_CHILD_MAP: Readonly<Record<string, { srcChild: string; tgtChild: string }>> = {
  upperarm_l: { srcChild: "LeftForeArm", tgtChild: "lowerarm_l" },
  lowerarm_l: { srcChild: "LeftHand", tgtChild: "hand_l" },
  upperarm_r: { srcChild: "RightForeArm", tgtChild: "lowerarm_r" },
  lowerarm_r: { srcChild: "RightHand", tgtChild: "hand_r" },
  thigh_l: { srcChild: "LeftLeg", tgtChild: "calf_l" },
  calf_l: { srcChild: "LeftFoot", tgtChild: "foot_l" },
  foot_l: { srcChild: "LeftToeBase", tgtChild: "ball_l" },
  thigh_r: { srcChild: "RightLeg", tgtChild: "calf_r" },
  calf_r: { srcChild: "RightFoot", tgtChild: "foot_r" },
  foot_r: { srcChild: "RightToeBase", tgtChild: "ball_r" },
};

export const UPPER_BODY_GAME_ENGINE_BONES = new Set<string>([
  "spine_01",
  "spine_02",
  "spine_03",
  "neck_01",
  "head",
  "clavicle_l",
  "upperarm_l",
  "lowerarm_l",
  "hand_l",
  "clavicle_r",
  "upperarm_r",
  "lowerarm_r",
  "hand_r",
]);

export interface RetargetedMotionClip {
  clip: THREE.AnimationClip;
  /** Strictly lower-body clip (`pelvis` + legs/feet) so walk locomotion layers cleanly beneath upper-body gestures with ZERO bone overlap. */
  lowerBodyClip: THREE.AnimationClip;
  upperBodyClip: THREE.AnimationClip;
  nominalSpeedMps: number;
  durationSec: number;
  mappedBoneCount: number;
}

const bvhLoader = new BVHLoader();
const WORLD_UP = new THREE.Vector3(0, 1, 0);

/**
 * Clean-room BVH-to-`game_engine` motion retargeter:
 * - Parses any standard `.bvh` clip via Three.js's built-in `BVHLoader`.
 * - Skips CMU's Frame-0 T-pose calibration spike automatically when real motion frames exist.
 * - Normalizes the clip's initial `Hips` horizontal yaw to `+Z` so clips captured facing `-Z` or
 *   sideways (such as CMU `18_08.bvh`) layer seamlessly over walking clips without torso twist.
 * - Aligns differing bind poses (CMU horizontal T-pose vs MakeHuman 40° A-pose vs vertical procedural
 *   limbs) via exact bone-axis shortest-arc quaternions (`qAlign`), preventing arms from clipping
 *   into the ribcage or legs from crossing.
 * - Strips horizontal XZ root translation from `pelvis.position` while preserving vertical pelvis
 *   bob and measuring `nominalSpeedMps` for stride-speed warping.
 * - Also builds an upper-body masked clip (`spine_01` and above) so talk gestures layer over walking.
 */
export function retargetBvhToHumanoidClip(
  bvhText: string,
  targetSkeleton: THREE.Skeleton,
  opts?: {
    clipName?: string;
    maxFrames?: number;
    /** Approximate BVH world-unit-to-meters scale (CMU cgspeed BVH is ~0.05644 m/unit, i.e. ~17.7 units/m). */
    bvhToMeters?: number;
  }
): RetargetedMotionClip {
  const parsed = bvhLoader.parse(bvhText);
  const srcClip = parsed.clip;
  const srcSkeleton = parsed.skeleton;
  const bvhToMeters = opts?.bvhToMeters ?? 0.05644;

  const srcBoneMap = new Map<string, THREE.Bone>();
  for (const b of srcSkeleton.bones) {
    srcBoneMap.set(b.name, b);
  }
  const tgtBoneMap = new Map<string, THREE.Bone>();
  for (const b of targetSkeleton.bones) {
    tgtBoneMap.set(b.name, b);
  }

  // Ensure both skeletons are measured in their exact immutable rest bind pose (immune to live animation state)
  const srcRoot = srcSkeleton.bones[0];
  srcRoot?.updateMatrixWorld(true);
  const tgtRoot = targetSkeleton.bones[0];
  const savedTgtLocal = targetSkeleton.bones.map((b) => ({
    bone: b,
    pos: b.position.clone(),
    quat: b.quaternion.clone(),
  }));
  if (targetSkeleton.boneInverses.length === targetSkeleton.bones.length && targetSkeleton.boneInverses.length > 0) {
    targetSkeleton.pose();
  }
  tgtRoot?.updateMatrixWorld(true);

  const srcBindWorldQuat = new Map<string, THREE.Quaternion>();
  const srcBindLocalQuat = new Map<string, THREE.Quaternion>();
  const srcBindWorldPos = new Map<string, THREE.Vector3>();
  for (const b of srcSkeleton.bones) {
    const wq = new THREE.Quaternion();
    const wp = new THREE.Vector3();
    b.getWorldQuaternion(wq);
    b.getWorldPosition(wp);
    srcBindWorldQuat.set(b.name, wq);
    srcBindLocalQuat.set(b.name, b.quaternion.clone());
    srcBindWorldPos.set(b.name, wp);
  }

  const tgtBindWorldQuat = new Map<string, THREE.Quaternion>();
  const tgtBindParentWorldQuatInv = new Map<string, THREE.Quaternion>();
  const tgtBindWorldPos = new Map<string, THREE.Vector3>();
  for (const b of targetSkeleton.bones) {
    const wq = new THREE.Quaternion();
    const wp = new THREE.Vector3();
    b.getWorldQuaternion(wq);
    b.getWorldPosition(wp);
    tgtBindWorldQuat.set(b.name, wq);
    tgtBindWorldPos.set(b.name, wp);
    const pwq = new THREE.Quaternion();
    if (b.parent) b.parent.getWorldQuaternion(pwq);
    tgtBindParentWorldQuatInv.set(b.name, pwq.invert());
  }

  // Restore target skeleton's live animated pose immediately after bind snapshot
  for (const s of savedTgtLocal) {
    s.bone.position.copy(s.pos);
    s.bone.quaternion.copy(s.quat);
  }
  tgtRoot?.updateMatrixWorld(true);

  // Index source tracks by bone name + property (`.quaternion` or `.position`)
  const srcQuatTracks = new Map<string, THREE.QuaternionKeyframeTrack>();
  let hipsPosTrack: THREE.VectorKeyframeTrack | null = null;
  let sampleTimes: Float32Array = new Float32Array([0]);

  for (const track of srcClip.tracks) {
    const m = track.name.match(/^(?:\.bones\[([^\]]+)\]|([^.[\]]+))\.(quaternion|position)$/);
    if (!m) continue;
    const bName = m[1] || m[2];
    const prop = m[3];
    if (prop === "quaternion" && track instanceof THREE.QuaternionKeyframeTrack) {
      srcQuatTracks.set(bName, track);
      if (track.times.length > sampleTimes.length) {
        sampleTimes = new Float32Array(track.times);
      }
    } else if (prop === "position" && bName === "Hips" && track instanceof THREE.VectorKeyframeTrack) {
      hipsPosTrack = track;
    }
  }

  // Detect & skip CMU's Frame-0 calibration T-pose spike when clip has >= 10 real frames
  let startFrame = 0;
  if (sampleTimes.length >= 10 && srcQuatTracks.has("LeftArm") && srcQuatTracks.has("Hips")) {
    const laTrack = srcQuatTracks.get("LeftArm")!;
    if (laTrack.values.length >= 8) {
      const q0 = new THREE.Quaternion(laTrack.values[0], laTrack.values[1], laTrack.values[2], laTrack.values[3]);
      const q1 = new THREE.Quaternion(laTrack.values[4], laTrack.values[5], laTrack.values[6], laTrack.values[7]);
      // CMU Frame 0 is near identity (T-pose) and jumps sharply (>25 deg) to Frame 1
      if (q0.angleTo(q1) > 0.42) {
        startFrame = 1;
      }
    }
  }

  // Downsample dense 120Hz CMU clips cleanly to ~30Hz (<= maxFrames) for tiny memory footprint and fast runtime sampling
  const maxFrames = Math.max(12, opts?.maxFrames ?? 180);
  const availFrames = Math.max(1, sampleTimes.length - startFrame);
  const stride = Math.max(1, Math.ceil(availFrames / maxFrames));
  const frameIndices: number[] = [];
  for (let i = startFrame; i < sampleTimes.length; i += stride) {
    frameIndices.push(i);
  }
  if (frameIndices[frameIndices.length - 1] !== sampleTimes.length - 1) {
    frameIndices.push(sampleTimes.length - 1);
  }

  const timeOrigin = sampleTimes[frameIndices[0]] ?? 0;
  const outTimes = new Float32Array(frameIndices.length);
  for (let k = 0; k < frameIndices.length; k++) {
    outTimes[k] = Math.max(0, sampleTimes[frameIndices[k]] - timeOrigin);
  }

  // Estimate smooth per-frame horizontal heading so clips with turns or 180° flips (like CMU 18_08) stay facing +Z
  // while preserving natural subtle pelvic stride counter-rotation (±10°).
  const rawYaws = new Float32Array(frameIndices.length);
  const hipsTrack = srcQuatTracks.get("Hips");
  if (hipsTrack && hipsTrack.values.length >= 4) {
    let prevYaw = 0;
    for (let k = 0; k < frameIndices.length; k++) {
      const fi = Math.min(frameIndices[k], Math.floor(hipsTrack.values.length / 4) - 1);
      const qH = new THREE.Quaternion(
        hipsTrack.values[fi * 4],
        hipsTrack.values[fi * 4 + 1],
        hipsTrack.values[fi * 4 + 2],
        hipsTrack.values[fi * 4 + 3]
      );
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(qH);
      let yaw = Math.hypot(fwd.x, fwd.z) > 0.15 ? Math.atan2(fwd.x, fwd.z) : prevYaw;
      if (k > 0) {
        while (yaw - prevYaw > Math.PI) yaw -= Math.PI * 2;
        while (yaw - prevYaw < -Math.PI) yaw += Math.PI * 2;
      }
      rawYaws[k] = yaw;
      prevYaw = yaw;
    }
  }
  // Low-pass smooth yaw trend (half-window 18 frames ~0.6s) to strip macro turns while preserving stride sway
  const smoothYaws = new Float32Array(frameIndices.length);
  const winHalf = Math.min(18, Math.max(2, Math.floor(frameIndices.length / 8)));
  for (let k = 0; k < frameIndices.length; k++) {
    let sum = 0;
    let cnt = 0;
    const lo = Math.max(0, k - winHalf);
    const hi = Math.min(frameIndices.length - 1, k + winHalf);
    for (let j = lo; j <= hi; j++) {
      sum += rawYaws[j];
      cnt++;
    }
    smoothYaws[k] = cnt > 0 ? sum / cnt : 0;
  }
  const headingFixQ = new THREE.Quaternion();

  // Estimate nominal horizontal ground speed (m/s) from Hips XZ travel and extract vertical pelvis bob
  let nominalSpeedMps = 1.25;
  const pelvisPosValues = new Float32Array(frameIndices.length * 3);
  const tgtPelvis = tgtBoneMap.get("pelvis");
  const tgtPelvisBasePos = tgtPelvis ? tgtPelvis.position.clone() : new THREE.Vector3(0, 0.94, 0);

  if (hipsPosTrack && hipsPosTrack.values.length >= 6) {
    let totalHorizDist = 0;
    let sumY = 0;
    const ys: number[] = [];
    for (let k = 0; k < frameIndices.length; k++) {
      const fi = Math.min(frameIndices[k], Math.floor(hipsPosTrack.values.length / 3) - 1);
      const x = hipsPosTrack.values[fi * 3] * bvhToMeters;
      const y = hipsPosTrack.values[fi * 3 + 1] * bvhToMeters;
      const z = hipsPosTrack.values[fi * 3 + 2] * bvhToMeters;
      ys.push(y);
      sumY += y;
      if (k > 0) {
        const prevFi = Math.min(frameIndices[k - 1], Math.floor(hipsPosTrack.values.length / 3) - 1);
        const px = hipsPosTrack.values[prevFi * 3] * bvhToMeters;
        const pz = hipsPosTrack.values[prevFi * 3 + 2] * bvhToMeters;
        totalHorizDist += Math.hypot(x - px, z - pz);
      }
    }
    const meanY = sumY / Math.max(1, ys.length);
    const dur = Math.max(0.1, outTimes[outTimes.length - 1] - outTimes[0]);
    const measured = totalHorizDist / dur;
    if (Number.isFinite(measured) && measured > 0.12 && measured < 12.0) {
      nominalSpeedMps = Number(measured.toFixed(3));
    }
    for (let k = 0; k < frameIndices.length; k++) {
      const bob = THREE.MathUtils.clamp(ys[k] - meanY, -0.18, 0.18);
      pelvisPosValues[k * 3] = tgtPelvisBasePos.x;
      pelvisPosValues[k * 3 + 1] = tgtPelvisBasePos.y + bob;
      pelvisPosValues[k * 3 + 2] = tgtPelvisBasePos.z;
    }
  } else {
    for (let k = 0; k < frameIndices.length; k++) {
      pelvisPosValues[k * 3] = tgtPelvisBasePos.x;
      pelvisPosValues[k * 3 + 1] = tgtPelvisBasePos.y;
      pelvisPosValues[k * 3 + 2] = tgtPelvisBasePos.z;
    }
  }

  // Build topological list of mapped bones + exact bind-pose limb-direction alignment quaternions
  const mappedPairs: Array<{ srcName: string; tgtName: string }> = [];
  const usedTargets = new Set<string>();
  for (const [srcName, tgtName] of Object.entries(CMU_TO_GAME_ENGINE_BONE_MAP)) {
    if (srcBoneMap.has(srcName) && tgtBoneMap.has(tgtName) && !usedTargets.has(tgtName)) {
      mappedPairs.push({ srcName, tgtName });
      usedTargets.add(tgtName);
    }
  }

  // Exact rest-pose bone-axis alignment: maps target bone's bind limb direction (`v_tgt`) onto source's (`v_src`)
  const limbAlignQ = new Map<string, THREE.Quaternion>();
  for (const { srcName, tgtName } of mappedPairs) {
    const pair = LIMB_DIRECTION_CHILD_MAP[tgtName];
    if (pair) {
      const sA = srcBindWorldPos.get(srcName);
      const sB = srcBindWorldPos.get(pair.srcChild);
      const tA = tgtBindWorldPos.get(tgtName);
      const tB = tgtBindWorldPos.get(pair.tgtChild);
      if (sA && sB && tA && tB) {
        const vSrc = sB.clone().sub(sA);
        const vTgt = tB.clone().sub(tA);
        if (vSrc.lengthSq() > 1e-6 && vTgt.lengthSq() > 1e-6) {
          vSrc.normalize();
          vTgt.normalize();
          const q = new THREE.Quaternion().setFromUnitVectors(vTgt, vSrc);
          limbAlignQ.set(tgtName, q);
          continue;
        }
      }
    }
    limbAlignQ.set(tgtName, new THREE.Quaternion());
  }
  // Hands inherit forearm alignment so wrists stay naturally oriented instead of twisting against MakeHuman's bent A-pose
  if (limbAlignQ.has("lowerarm_l")) limbAlignQ.set("hand_l", limbAlignQ.get("lowerarm_l")!.clone());
  if (limbAlignQ.has("lowerarm_r")) limbAlignQ.set("hand_r", limbAlignQ.get("lowerarm_r")!.clone());

  const outQuatBuffers = new Map<string, Float32Array>();
  for (const { tgtName } of mappedPairs) {
    outQuatBuffers.set(tgtName, new Float32Array(frameIndices.length * 4));
  }

  const tmpSrcWorldQ = new THREE.Quaternion();
  const tmpDeltaWorldQ = new THREE.Quaternion();
  const tmpTgtWorldQ = new THREE.Quaternion();
  const tmpTgtParentWorldQ = new THREE.Quaternion();
  const tmpTgtLocalQ = new THREE.Quaternion();
  const tmpClampEuler = new THREE.Euler();
  const solvedTgtWorldQ = new Map<string, THREE.Quaternion>();

  for (let k = 0; k < frameIndices.length; k++) {
    const fi = frameIndices[k];
    headingFixQ.setFromAxisAngle(WORLD_UP, -smoothYaws[k]);
    // Pose source skeleton at frame `fi`
    for (const [bName, track] of srcQuatTracks.entries()) {
      const bone = srcBoneMap.get(bName);
      if (!bone) continue;
      const idx4 = Math.min(fi, Math.floor(track.values.length / 4) - 1) * 4;
      bone.quaternion.set(
        track.values[idx4],
        track.values[idx4 + 1],
        track.values[idx4 + 2],
        track.values[idx4 + 3]
      );
    }
    srcRoot?.updateMatrixWorld(true);
    solvedTgtWorldQ.clear();

    for (const b of targetSkeleton.bones) {
      solvedTgtWorldQ.set(b.name, tgtBindWorldQuat.get(b.name)!.clone());
    }

    for (const { srcName, tgtName } of mappedPairs) {
      const srcBone = srcBoneMap.get(srcName)!;
      const tgtBone = tgtBoneMap.get(tgtName)!;
      srcBone.getWorldQuaternion(tmpSrcWorldQ);
      // Normalize overall actor heading smoothly to +Z
      tmpSrcWorldQ.premultiply(headingFixQ);

      // World-space rotation delta of source bone relative to its rest bind orientation
      const srcBindInv = srcBindWorldQuat.get(srcName)!.clone().invert();
      tmpDeltaWorldQ.copy(tmpSrcWorldQ).multiply(srcBindInv);

      // Gently damp clavicle roll so shoulders stay naturally level
      if (tgtName === "clavicle_l" || tgtName === "clavicle_r") {
        tmpDeltaWorldQ.slerp(new THREE.Quaternion(), 0.65);
      }

      // Align target bone's rest axis (MakeHuman A-pose or vertical procedural) to source T-pose, then apply delta
      const qAlign = limbAlignQ.get(tgtName)!;
      tmpTgtWorldQ.copy(tmpDeltaWorldQ).multiply(qAlign).multiply(tgtBindWorldQuat.get(tgtName)!);

      // Convert target world quaternion into target parent's current animated world frame
      const parentName = tgtBone.parent?.name ?? "";
      if (parentName && solvedTgtWorldQ.has(parentName)) {
        tmpTgtParentWorldQ.copy(solvedTgtWorldQ.get(parentName)!).invert();
      } else {
        tmpTgtParentWorldQ.copy(tgtBindParentWorldQuatInv.get(tgtName)!);
      }
      tmpTgtLocalQ.copy(tmpTgtParentWorldQ).multiply(tmpTgtWorldQ).normalize();

      // Enforce clean anatomical bounds so mismatched T-pose -> A-pose arm twist, knee twist, or off-axis head yaw never clips or twists unnaturally
      if (tgtName === "upperarm_l" || tgtName === "upperarm_r") {
        const isLeft = tgtName === "upperarm_l";
        tmpClampEuler.setFromQuaternion(tmpTgtLocalQ, "XYZ");
        tmpClampEuler.y = THREE.MathUtils.clamp(tmpClampEuler.y, -0.45, 0.45);
        // Prevent upper arms from crossing inside the ribcage/coat silhouette
        if (isLeft) tmpClampEuler.z = THREE.MathUtils.clamp(tmpClampEuler.z, -0.62, 0.85);
        else tmpClampEuler.z = THREE.MathUtils.clamp(tmpClampEuler.z, -0.85, 0.62);
        tmpTgtLocalQ.setFromEuler(tmpClampEuler);
      } else if (tgtName === "thigh_l" || tgtName === "thigh_r") {
        const isLeft = tgtName === "thigh_l";
        tmpClampEuler.setFromQuaternion(tmpTgtLocalQ, "XYZ");
        tmpClampEuler.y = THREE.MathUtils.clamp(tmpClampEuler.y, -0.18, 0.18);
        // Keep thighs from scissoring across the centerline
        if (isLeft) tmpClampEuler.z = THREE.MathUtils.clamp(tmpClampEuler.z, -0.14, 0.16);
        else tmpClampEuler.z = THREE.MathUtils.clamp(tmpClampEuler.z, -0.16, 0.14);
        tmpTgtLocalQ.setFromEuler(tmpClampEuler);
      } else if (tgtName === "calf_l" || tgtName === "calf_r") {
        // Knee is primarily a 1-DOF X-hinge; clamp spurious axial twist/varus roll so feet track straight forward
        tmpClampEuler.setFromQuaternion(tmpTgtLocalQ, "XYZ");
        tmpClampEuler.y = THREE.MathUtils.clamp(tmpClampEuler.y, -0.1, 0.1);
        tmpClampEuler.z = THREE.MathUtils.clamp(tmpClampEuler.z, -0.12, 0.12);
        tmpTgtLocalQ.setFromEuler(tmpClampEuler);
      } else if (tgtName === "foot_l" || tgtName === "foot_r") {
        tmpClampEuler.setFromQuaternion(tmpTgtLocalQ, "XYZ");
        tmpClampEuler.y = THREE.MathUtils.clamp(tmpClampEuler.y, -0.16, 0.16);
        tmpClampEuler.z = THREE.MathUtils.clamp(tmpClampEuler.z, -0.14, 0.14);
        tmpTgtLocalQ.setFromEuler(tmpClampEuler);
      } else if (tgtName === "neck_01" || tgtName === "head") {
        // Keep subtle conversational nods & micro-glances from mocap while stripping studio off-camera head stares
        const maxYaw = tgtName === "head" ? 0.18 : 0.12;
        tmpClampEuler.setFromQuaternion(tmpTgtLocalQ, "YXZ");
        tmpClampEuler.y = THREE.MathUtils.clamp(tmpClampEuler.y, -maxYaw, maxYaw);
        tmpClampEuler.z = THREE.MathUtils.clamp(tmpClampEuler.z, -0.16, 0.16);
        tmpTgtLocalQ.setFromEuler(tmpClampEuler);
      }

      // Recompute actual solved world quaternion from clamped local rotation so children stay strictly consistent!
      if (parentName && solvedTgtWorldQ.has(parentName)) {
        tmpTgtWorldQ.copy(solvedTgtWorldQ.get(parentName)!).multiply(tmpTgtLocalQ).normalize();
      } else {
        tmpTgtWorldQ.copy(tmpTgtLocalQ);
      }
      solvedTgtWorldQ.set(tgtName, tmpTgtWorldQ.clone());

      const buf = outQuatBuffers.get(tgtName)!;
      buf[k * 4] = tmpTgtLocalQ.x;
      buf[k * 4 + 1] = tmpTgtLocalQ.y;
      buf[k * 4 + 2] = tmpTgtLocalQ.z;
      buf[k * 4 + 3] = tmpTgtLocalQ.w;
    }
  }

  // Seamless cyclic loop cross-fade on the final 12% of frames so repeated walk/stroll/talk clips never snap at loop seam!
  const frameCount = frameIndices.length;
  const seamFrames = frameCount >= 16 ? Math.max(3, Math.min(18, Math.floor(frameCount * 0.12))) : 0;
  if (seamFrames > 0) {
    const qCur = new THREE.Quaternion();
    const qStart = new THREE.Quaternion();
    for (const buf of outQuatBuffers.values()) {
      qStart.set(buf[0], buf[1], buf[2], buf[3]);
      for (let s = 0; s < seamFrames; s++) {
        const k = frameCount - seamFrames + s;
        const alpha = (s + 1) / seamFrames;
        const smoothA = alpha * alpha * (3 - 2 * alpha);
        qCur.set(buf[k * 4], buf[k * 4 + 1], buf[k * 4 + 2], buf[k * 4 + 3]);
        if (qCur.dot(qStart) < 0) qStart.set(-qStart.x, -qStart.y, -qStart.z, -qStart.w);
        qCur.slerp(qStart, smoothA).normalize();
        buf[k * 4] = qCur.x;
        buf[k * 4 + 1] = qCur.y;
        buf[k * 4 + 2] = qCur.z;
        buf[k * 4 + 3] = qCur.w;
      }
    }
    const p0x = pelvisPosValues[0], p0y = pelvisPosValues[1], p0z = pelvisPosValues[2];
    for (let s = 0; s < seamFrames; s++) {
      const k = frameCount - seamFrames + s;
      const alpha = (s + 1) / seamFrames;
      const smoothA = alpha * alpha * (3 - 2 * alpha);
      pelvisPosValues[k * 3] = THREE.MathUtils.lerp(pelvisPosValues[k * 3], p0x, smoothA);
      pelvisPosValues[k * 3 + 1] = THREE.MathUtils.lerp(pelvisPosValues[k * 3 + 1], p0y, smoothA);
      pelvisPosValues[k * 3 + 2] = THREE.MathUtils.lerp(pelvisPosValues[k * 3 + 2], p0z, smoothA);
    }
  }

  // Restore source skeleton bind pose cleanly
  for (const [bName, q] of srcBindLocalQuat.entries()) {
    srcBoneMap.get(bName)?.quaternion.copy(q);
  }

  const fullTracks: THREE.KeyframeTrack[] = [];
  const lowerTracks: THREE.KeyframeTrack[] = [];
  const upperTracks: THREE.KeyframeTrack[] = [];

  if (tgtPelvis) {
    const pelTrack = new THREE.VectorKeyframeTrack("pelvis.position", outTimes, pelvisPosValues);
    fullTracks.push(pelTrack);
    lowerTracks.push(pelTrack.clone());
  }

  for (const { tgtName } of mappedPairs) {
    const qBuf = outQuatBuffers.get(tgtName)!;
    const track = new THREE.QuaternionKeyframeTrack(`${tgtName}.quaternion`, outTimes, qBuf);
    fullTracks.push(track);
    if (UPPER_BODY_GAME_ENGINE_BONES.has(tgtName)) {
      upperTracks.push(track.clone());
    } else {
      lowerTracks.push(track.clone());
    }
  }

  const clipName = opts?.clipName ?? srcClip.name ?? "cmu_mocap";
  const clip = new THREE.AnimationClip(clipName, -1, fullTracks);
  const lowerBodyClip = new THREE.AnimationClip(`${clipName}_lower`, -1, lowerTracks);
  const upperBodyClip = new THREE.AnimationClip(`${clipName}_upper`, -1, upperTracks);

  return {
    clip,
    lowerBodyClip,
    upperBodyClip,
    nominalSpeedMps,
    durationSec: clip.duration,
    mappedBoneCount: mappedPairs.length,
  };
}

/**
 * Pure 2-bone analytical knee-hinge foot-plant IK adjustment for uneven terrain/slopes.
 * Keeps upper-leg and lower-leg bone lengths strictly rigid (0% bone-stretch drift) while raising
 * or extending the knee angle when ground elevation beneath a foot differs from pelvis ground Y.
 */
export function applyTerrainFootPlantIk(
  thighBone: THREE.Bone | undefined,
  calfBone: THREE.Bone | undefined,
  footWorldDeltaY: number,
  thighLen = 0.43,
  calfLen = 0.41,
  blend = 0.75
): void {
  if (!thighBone || !calfBone || Math.abs(footWorldDeltaY) < 0.022) return;
  const maxReach = Math.max(0.1, thighLen + calfLen - 0.005);
  const minReach = Math.abs(thighLen - calfLen) + 0.06;
  const targetReach = THREE.MathUtils.clamp(maxReach - Math.max(0, footWorldDeltaY), minReach, maxReach);

  // Law of cosines for knee bend angle
  const cosKnee = THREE.MathUtils.clamp(
    (thighLen * thighLen + calfLen * calfLen - targetReach * targetReach) / (2 * thighLen * calfLen),
    -1,
    1
  );
  const kneeFlex = Math.max(0, Math.PI - Math.acos(cosKnee));
  const hipPitch = -kneeFlex * 0.52;

  thighBone.rotation.x += hipPitch * blend;
  calfBone.rotation.x += kneeFlex * blend;
}

const bvhTextCache = new Map<string, Promise<string | null>>();

/** Fetch & cache a CMU `.bvh` text clip via Tornus's same-origin `/api/tornus/assets/resolve` bridge. */
export async function fetchCmuBvhClipText(slotOrId: string): Promise<string | null> {
  const key = slotOrId.trim().toLowerCase();
  if (!key || (typeof window !== "undefined" && window.__TORNUS_STANDALONE__)) {
    return null;
  }
  const existing = bvhTextCache.get(key);
  if (existing) return existing;

  const p = (async () => {
    const resp = await fetch("/api/tornus/assets/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "motion", id: key, provider: "cmu-mocap" }),
    });
    if (!resp.ok) return null;
    const bundle = (await resp.json()) as { urls?: { bvh?: string } };
    if (!bundle.urls?.bvh) return null;
    const bvhResp = await fetch(bundle.urls.bvh);
    if (!bvhResp.ok) return null;
    return await bvhResp.text();
  })().catch(() => null);

  bvhTextCache.set(key, p);
  return p;
}
