import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as THREE from "three";
import {
  assertAllowedUpstreamUrl,
  CMU_SEMANTIC_MOTION_SLOTS,
  parseCmuMocapIndex,
} from "../engine/assetBridge";
import {
  blendVoiceStyleVectors,
  encodePcmFloat32ToWav,
  KOKORO_VOICES,
  pickVoiceForCharacter,
} from "../engine/ttsEngine";
import { computeSpeechEnvelopeFromSpectrum } from "../world/src/runtime/audio";
import {
  applyTargetDeltas,
  buildMakeHumanSkeletonAndWeights,
  buildSmoothProceduralHumanRig,
  fitMhcloGarment,
  parseMakeHumanObj,
  parseMakeHumanTarget,
  resolveTargetSpecsForAppearance,
  resolveDefaultHairStyle,
  shouldKeepMakeHumanSkinTriangle,
  type MakeHumanRigBoneSpec,
} from "../world/src/runtime/humanCompiler";
import { createHumanoid } from "../world/src/runtime/humanoid";
import {
  applyTerrainFootPlantIk,
  retargetBvhToHumanoidClip,
  UPPER_BODY_GAME_ENGINE_BONES,
} from "../world/src/runtime/motionRetarget";

test("Orthogonal walk+talk layering: legs articulate cleanly when talking while walking and freeze on seated/idle controls", () => {
  const npc = createHumanoid({
    name: "Abraham Lincoln",
    useProceduralOnly: true,
    motionSet: "procedural",
    appearance: { heightMeters: 1.93, age: 0.72, facialHair: "chin_beard", garment: "frock_coat" },
    headgear: "stovepipe",
  });

  try {
    const info = npc.getRigInfo();
    assert.equal(info.source, "procedural-skinned");
    assert.ok(info.boneNames.includes("pelvis") && info.boneNames.includes("thigh_l") && info.boneNames.includes("calf_l"));

    // Positive control: simultaneous mode="talk" + talking=true + speed=1.4 MUST produce real bipedal leg swing!
    const thighL = npc.group.getObjectByName("thigh_l") as THREE.Bone;
    const calfL = npc.group.getObjectByName("calf_l") as THREE.Bone;
    assert.ok(thighL && calfL);

    let minThighX = Infinity;
    let maxThighX = -Infinity;
    let maxCalfX = -Infinity;
    for (let i = 0; i < 60; i++) {
      npc.update(1 / 30, { mode: "talk", talking: true, speed: 1.4 });
      minThighX = Math.min(minThighX, thighL.rotation.x);
      maxThighX = Math.max(maxThighX, thighL.rotation.x);
      maxCalfX = Math.max(maxCalfX, calfL.rotation.x);
    }
    const strideSpan = maxThighX - minThighX;
    assert.ok(strideSpan > 0.35, `Expected bipedal leg stride span > 0.35 rad while walking+talking, got ${strideSpan.toFixed(3)}`);
    assert.ok(maxCalfX > 0.25, `Expected knee bend > 0.25 rad while walking+talking, got ${maxCalfX.toFixed(3)}`);

    // Failing control 1: standing still with speed=0 settles legs back to neutral
    for (let i = 0; i < 45; i++) {
      npc.update(1 / 30, { mode: "talk", talking: true, speed: 0 });
    }
    assert.ok(Math.abs(thighL.rotation.x) < 0.08, `Idle thigh should settle near 0, got ${thighL.rotation.x.toFixed(3)}`);

    // Failing control 2: seated posture folds hips & knees deeply even if speed > 0 is passed accidentally
    for (let i = 0; i < 45; i++) {
      npc.update(1 / 30, { seated: true, talking: true, speed: 1.4 });
    }
    assert.ok(thighL.rotation.x < -1.1, `Seated thigh should fold forward (< -1.1 rad), got ${thighL.rotation.x.toFixed(3)}`);
    assert.ok(calfL.rotation.x > 1.1, `Seated knee should fold (> 1.1 rad), got ${calfL.rotation.x.toFixed(3)}`);

    // Lip-sync jaw articulation responds cleanly to live SpeechEnvelopeFrame
    const jaw = npc.group.getObjectByName("jaw") as THREE.Bone;
    assert.ok(jaw);
    npc.setSpeechEnvelope({ amplitude: 0.9, jawOpen: 0.92, aa: 0.85, ee: 0.1, oh: 0.2, ou: 0.05, speaking: true });
    for (let i = 0; i < 20; i++) npc.update(1 / 30, { mode: "idle" });
    assert.ok(jaw.rotation.x > 0.16, `Expected jaw bone pitch > 0.16 rad during loud vowel, got ${jaw.rotation.x.toFixed(3)}`);
  } finally {
    npc.dispose();
  }
});

test("AssetBridge repo-scoped SSRF guard allows MakeHuman CC0 & CMU MoCap upstreams and blocks arbitrary GitHub/traversal URLs", () => {
  // Positive controls
  assert.doesNotThrow(() =>
    assertAllowedUpstreamUrl("https://cdn.jsdelivr.net/gh/makehumancommunity/mpfb2@master/src/mpfb/data/3dobjs/base.obj")
  );
  assert.doesNotThrow(() =>
    assertAllowedUpstreamUrl("https://cdn.jsdelivr.net/gh/una-dinosauria/cmu-mocap@master/data/007/07_01.bvh")
  );
  assert.doesNotThrow(() =>
    assertAllowedUpstreamUrl("https://raw.githubusercontent.com/Makehuman-2/MH2_Asset_Repository_CCO/main/community_packs.json")
  );

  // Mandatory failing controls: untrusted repos, traversal, and non-HTTPS must all throw
  assert.throws(() =>
    assertAllowedUpstreamUrl("https://raw.githubusercontent.com/attacker/malware/main/payload.js")
  );
  assert.throws(() =>
    assertAllowedUpstreamUrl("https://cdn.jsdelivr.net/gh/evilorg/evilrepo@main/file.bvh")
  );
  assert.throws(() =>
    assertAllowedUpstreamUrl("https://cdn.jsdelivr.net/gh/makehumancommunity/mpfb2@master/../../evil/repo/x.obj")
  );
  assert.throws(() =>
    assertAllowedUpstreamUrl("http://cdn.jsdelivr.net/gh/una-dinosauria/cmu-mocap@master/data/007/07_01.bvh")
  );

  // CMU index parser & verified semantic slots
  const sampleIndex = [
    "Subject #7 (walk)",
    "07_01\twalk",
    "07_02\twalk",
    "Subject #18 (interactions)",
    "18_08\tconversation - explain with hand gestures",
  ].join("\n");
  const parsed = parseCmuMocapIndex(sampleIndex);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].subject, "007");
  assert.equal(parsed[2].id, "18_08");
  assert.equal(parsed[2].subjectSummary, "interactions");
  assert.equal(CMU_SEMANTIC_MOTION_SLOTS.walk, "07_01");
  assert.equal(CMU_SEMANTIC_MOTION_SLOTS.talk, "18_08");
});

test("Clean-room MakeHuman parametric compiler: OBJ body filtering, target morphs, normalized top-4 skin weights, and .mhclo barycentric garment fit", () => {
  // Synthetic mini MakeHuman base.obj: 4 body verts (0..3) + 2 helper/joint-cube verts (4..5)
  const miniObj = [
    "v 0.0 0.0 0.0",
    "v 1.0 0.0 0.0",
    "v 1.0 2.0 0.0",
    "v 0.0 2.0 0.0",
    "v 0.5 1.0 0.0", // helper joint cube vert 4
    "v 0.5 1.0 0.0", // helper joint cube vert 5
    "vt 0 0",
    "vt 1 0",
    "vt 1 1",
    "vt 0 1",
    "f 1/1 2/2 3/3 4/4", // body quad -> 2 triangles (6 corners)
    "f 1/1 5/2 6/3", // helper face -> MUST be excluded by bodyMaxVertex=3!
  ].join("\n");

  const parsed = parseMakeHumanObj(miniObj, 3);
  assert.equal(parsed.vertexCount, 6);
  assert.equal(parsed.cornerCount, 6, "Quad must triangulate to 6 corners while helper face is excluded");

  const targetText = ["# comment", "2 0.25 0.50 -0.10", "4 0.10 0.20 0.00"].join("\n");
  const deltas = parseMakeHumanTarget(targetText);
  assert.equal(deltas.length, 2);

  const morphed = applyTargetDeltas(parsed.rawVertices, [{ deltas, weight: 0.5 }]);
  assert.ok(Math.abs(morphed[2 * 3] - 1.125) < 1e-5);
  assert.ok(Math.abs(morphed[2 * 3 + 1] - 2.25) < 1e-5);
  assert.ok(Math.abs(morphed[4 * 3 + 1] - 1.1) < 1e-5, "Morph deltas must also move joint cube vertices");

  // Build skeleton + top-4 normalized skinning weights (5 bones competing on vert 2 -> top 4 kept & renormalized to 1.0)
  const rigSpec: Record<string, MakeHumanRigBoneSpec> = {
    Root: { parent: "", head: { strategy: "CUBE", cube_name: "joint-ground" } },
    pelvis: { parent: "Root", head: { strategy: "CUBE", cube_name: "joint-pelvis" } },
    spine_01: { parent: "pelvis", head: { default_position: [0, 0, 0.15] } },
    spine_02: { parent: "spine_01", head: { default_position: [0, 0, 0.30] } },
    head: { parent: "spine_02", head: { default_position: [0, 0, 0.55] } },
  };
  const vgroups = { "joint-ground": [[0, 1]], "joint-pelvis": [[4, 5]] };
  const weightsJson: { weights: Record<string, Array<[number, number]>> } = {
    weights: {
      pelvis: [[2, 0.5], [0, 1.0]],
      spine_01: [[2, 0.4]],
      spine_02: [[2, 0.3]],
      head: [[2, 0.2]],
      Root: [[2, 0.05]], // 5th smallest weight -> pruned, remaining 4 renormalized to 1.0
    },
  };
  const morphedMeters = new Float32Array(morphed.length);
  for (let i = 0; i < morphed.length; i++) morphedMeters[i] = morphed[i] * 0.1;

  const built = buildMakeHumanSkeletonAndWeights(morphedMeters, 0, 0.1, rigSpec, weightsJson, vgroups, parsed.vertexCount);
  assert.equal(built.bones.length, 5);
  const wSumV2 =
    built.skinWeightsPerOrigVert[2 * 4] +
    built.skinWeightsPerOrigVert[2 * 4 + 1] +
    built.skinWeightsPerOrigVert[2 * 4 + 2] +
    built.skinWeightsPerOrigVert[2 * 4 + 3];
  assert.ok(Math.abs(wSumV2 - 1.0) < 1e-4, `Top-4 skin weights must sum to 1.0, got ${wSumV2}`);

  // Clean-room .mhclo barycentric garment fit
  const mhclo = [
    "verts 0",
    "0 1 2 0.25 0.25 0.50 0.0 0.0 0.1",
    "delete_verts",
    "0-1",
  ].join("\n");
  const fitted = fitMhcloGarment(
    mhclo,
    morphedMeters,
    built.skinIndicesPerOrigVert,
    built.skinWeightsPerOrigVert,
    0.1
  );
  const expectedX = morphedMeters[0] * 0.25 + morphedMeters[3] * 0.25 + morphedMeters[6] * 0.5;
  const expectedZ = morphedMeters[2] * 0.25 + morphedMeters[5] * 0.25 + morphedMeters[8] * 0.5 + 0.1 * 0.1;
  assert.ok(Math.abs(fitted.positions[0] - expectedX) < 1e-5);
  assert.ok(Math.abs(fitted.positions[2] - expectedZ) < 1e-5, "Barycentric dz offset must scale cleanly");
  assert.equal(fitted.deletedBodyVertices.has(0) && fitted.deletedBodyVertices.has(1), true);

  // Target spec selector for Abraham Lincoln includes facial morphs & expression blendshapes
  const specs = resolveTargetSpecsForAppearance({
    gender: "male",
    age: 0.72,
    weight: 0.24,
    face: { gaunt: 0.8, cheekbones: 0.85, chin: 0.7 },
  });
  assert.ok(specs.bodyTargets.some((t) => t.path.includes("cheek-bones-incr")));
  assert.ok(specs.expressionTargets.some((e) => e.key === "mouth_open"));
  assert.ok(specs.expressionTargets.some((e) => e.key === "blink_l"));
});

test("CMU BVH retargeting maps onto game_engine skeleton, strips root XZ drift, measures nominal speed, and applies rigid 2-bone terrain IK", () => {
  const rig = buildSmoothProceduralHumanRig({ heightMeters: 1.8 });
  try {
    // Minimal valid CMU-schema BVH with 4 frames of walking hips + thigh/arm motion
    const sampleBvh = `HIERARCHY
ROOT Hips
{
  OFFSET 0.0 0.0 0.0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Yrotation Xrotation
  JOINT LeftUpLeg
  {
    OFFSET 1.8 -1.7 0.0
    CHANNELS 3 Zrotation Yrotation Xrotation
    JOINT LeftLeg
    {
      OFFSET 0.0 -7.0 0.0
      CHANNELS 3 Zrotation Yrotation Xrotation
      End Site
      {
        OFFSET 0.0 -7.0 0.0
      }
    }
  }
  JOINT RightUpLeg
  {
    OFFSET -1.8 -1.7 0.0
    CHANNELS 3 Zrotation Yrotation Xrotation
    JOINT RightLeg
    {
      OFFSET 0.0 -7.0 0.0
      CHANNELS 3 Zrotation Yrotation Xrotation
      End Site
      {
        OFFSET 0.0 -7.0 0.0
      }
    }
  }
  JOINT LowerBack
  {
    OFFSET 0.0 2.0 0.0
    CHANNELS 3 Zrotation Yrotation Xrotation
    JOINT Spine
    {
      OFFSET 0.0 2.5 0.0
      CHANNELS 3 Zrotation Yrotation Xrotation
      JOINT Head
      {
        OFFSET 0.0 3.0 0.0
        CHANNELS 3 Zrotation Yrotation Xrotation
        End Site
        {
          OFFSET 0.0 2.0 0.0
        }
      }
      JOINT LeftArm
      {
        OFFSET 3.0 2.0 0.0
        CHANNELS 3 Zrotation Yrotation Xrotation
        JOINT LeftForeArm
        {
          OFFSET 0.0 -4.5 0.0
          CHANNELS 3 Zrotation Yrotation Xrotation
          End Site
          {
            OFFSET 0.0 -4.0 0.0
          }
        }
      }
      JOINT RightArm
      {
        OFFSET -3.0 2.0 0.0
        CHANNELS 3 Zrotation Yrotation Xrotation
        JOINT RightForeArm
        {
          OFFSET 0.0 -4.5 0.0
          CHANNELS 3 Zrotation Yrotation Xrotation
          End Site
          {
            OFFSET 0.0 -4.0 0.0
          }
        }
      }
    }
  }
}
MOTION
Frames: 4
Frame Time: 0.1
0.0 16.0 0.0 0 0 0   0 0 15  0 0 5   0 0 -15  0 0 10   0 0 0  0 0 0  0 0 0  0 0 -10  0 0 5   0 0 10  0 0 5
0.0 16.4 2.5 0 0 0   0 0 5   0 0 20  0 0 -5   0 0 15   0 0 2  0 0 2  0 0 3  0 0 5    0 0 12  0 0 -5  0 0 12
0.0 16.0 5.0 0 0 0   0 0 -15 0 0 10  0 0 15   0 0 5    0 0 0  0 0 0  0 0 0  0 0 12   0 0 8   0 0 -12 0 0 8
0.0 16.5 7.5 0 0 0   0 0 -5  0 0 15  0 0 5    0 0 20   0 0 -2 0 0 -2 0 0 -3 0 0 -4   0 0 15  0 0 4   0 0 15
`;

    const ret = retargetBvhToHumanoidClip(sampleBvh, rig.skeleton, { clipName: "test_walk" });
    assert.ok(ret.mappedBoneCount >= 10, `Expected >= 10 mapped bones, got ${ret.mappedBoneCount}`);
    assert.ok(ret.durationSec >= 0.25, `Expected multi-frame retargeted clip duration >= 0.25s, got ${ret.durationSec}`);
    assert.ok(ret.nominalSpeedMps > 0.8 && ret.nominalSpeedMps < 2.5, `Expected realistic measured walk speed ~1.4 m/s, got ${ret.nominalSpeedMps}`);

    // Verify retargeted thigh rotation track actually animates across frames (non-constant keyframes!)
    const thighTrack = ret.clip.tracks.find((t) => t.name === "thigh_l.quaternion");
    assert.ok(thighTrack && thighTrack.times.length === 4, "thigh_l.quaternion must carry all 4 retargeted keyframes");
    let quatDiff = 0;
    for (let k = 0; k < 4; k++) {
      quatDiff += Math.abs(thighTrack!.values[k] - thighTrack!.values[8 + k]);
    }
    assert.ok(quatDiff > 0.05, `Expected non-static retargeted thigh_l rotation across frames, got delta ${quatDiff.toFixed(4)}`);

    // Verify root XZ translation was stripped to stay in-place while Y bob was preserved
    const posTrack = ret.clip.tracks.find((t) => t.name === "pelvis.position");
    assert.ok(posTrack, "Retargeted clip must include pelvis.position for vertical bob");
    const basePelvisX = rig.bones.get("pelvis")!.position.x;
    const basePelvisZ = rig.bones.get("pelvis")!.position.z;
    for (let i = 0; i < posTrack!.values.length; i += 3) {
      assert.ok(Math.abs(posTrack!.values[i] - basePelvisX) < 1e-5, "pelvis X drift must be stripped");
      assert.ok(Math.abs(posTrack!.values[i + 2] - basePelvisZ) < 1e-5, "pelvis Z drift must be stripped");
    }

    // Upper-body masked clip must ONLY contain spine/head/arm bones, and lowerBodyClip must be strictly disjoint!
    assert.ok(ret.upperBodyClip.tracks.length > 0);
    assert.ok(ret.lowerBodyClip.tracks.length > 0);
    const upperTrackNames = new Set(ret.upperBodyClip.tracks.map((t) => t.name));
    const lowerTrackNames = new Set(ret.lowerBodyClip.tracks.map((t) => t.name));
    for (const tr of ret.upperBodyClip.tracks) {
      const boneName = tr.name.split(".")[0];
      assert.ok(UPPER_BODY_GAME_ENGINE_BONES.has(boneName), `Upper-body clip leaked lower-body bone "${boneName}"`);
      assert.equal(lowerTrackNames.has(tr.name), false, `Disjoint violation: "${tr.name}" appeared in both upper and lower clips`);
    }
    for (const tr of ret.lowerBodyClip.tracks) {
      const boneName = tr.name.split(".")[0];
      assert.equal(UPPER_BODY_GAME_ENGINE_BONES.has(boneName), false, `Lower-body clip leaked upper-body bone "${boneName}"`);
    }
    assert.equal(
      upperTrackNames.size + lowerTrackNames.size,
      ret.clip.tracks.length,
      "lowerBodyClip + upperBodyClip must partition full clip tracks cleanly"
    );

    // 2-bone terrain foot-plant IK ignores flat-floor micro-ripples (< 2.2cm) and bends knee cleanly on real steps
    const thigh = rig.bones.get("thigh_l")!;
    const calf = rig.bones.get("calf_l")!;
    const origCalfOffsetLen = calf.position.length();
    const beforeKneeX = calf.rotation.x;
    applyTerrainFootPlantIk(thigh, calf, 0.01);
    assert.equal(calf.rotation.x, beforeKneeX, "Micro-ripple <= 2.2cm on flat stone must not bend knee");
    applyTerrainFootPlantIk(thigh, calf, 0.14);
    assert.ok(calf.rotation.x > beforeKneeX + 0.15, "Raised terrain step must flex the knee via 2-bone IK");
    assert.ok(Math.abs(calf.position.length() - origCalfOffsetLen) < 1e-6, "2-bone IK must never stretch bone length");
  } finally {
    rig.dispose();
  }
});

test("Humanoid gaze FOV, MakeHuman shoulder-blade skin culling, and cyclic BVH heading/head stabilization", () => {
  // 1. MakeHuman skin-triangle culler: keeps face/neck/hands, strictly culls trapezius/back-of-shoulder poke-through!
  const neckY = 1.45;
  const neckZ = 0.007;
  const headY = 1.56;
  // Positive control: center neck & face & hands are kept
  assert.equal(
    shouldKeepMakeHumanSkinTriangle({ cx: 0.02, cy: 1.48, cz: 0.04, wHead: 0.85, wHand: 0, headWorldY: headY, neckWorldY: neckY, neckWorldZ: neckZ, scaleHeight: 1.0 }),
    true
  );
  assert.equal(
    shouldKeepMakeHumanSkinTriangle({ cx: 0.42, cy: 1.05, cz: 0.12, wHead: 0, wHand: 0.8, headWorldY: headY, neckWorldY: neckY, neckWorldZ: neckZ, scaleHeight: 1.0 }),
    true
  );
  // Failing controls: upper shoulder blade behind blazer (|cx|=8cm, back z, even with 0.48 neck weight!) must be culled
  assert.equal(
    shouldKeepMakeHumanSkinTriangle({ cx: -0.08, cy: 1.439, cz: -0.02, wHead: 0.48, wHand: 0, headWorldY: headY, neckWorldY: neckY, neckWorldZ: neckZ, scaleHeight: 1.0 }),
    false,
    "Upper back shoulder-blade skin must be culled so it never pokes through coat shoulders"
  );
  assert.equal(
    shouldKeepMakeHumanSkinTriangle({ cx: 0.03, cy: 1.42, cz: -0.05, wHead: 0.35, wHand: 0, headWorldY: headY, neckWorldY: neckY, neckWorldZ: neckZ, scaleHeight: 1.0 }),
    false,
    "Low back-of-neck skin below blazer collar line must be culled"
  );

  assert.equal(resolveDefaultHairStyle({ gender: "female" }), "bob");
  assert.equal(resolveDefaultHairStyle({ gender: "male" }), "short");
  assert.equal(resolveDefaultHairStyle({ gender: "female", hair: "ponytail" }), "ponytail");
  assert.equal(resolveDefaultHairStyle({ gender: "female", hair: "auto" }), "bob");

  // 2. Gaze FOV guard: never crank head sideways toward a target BEHIND a walking/standing character!
  const npc = createHumanoid({
    name: "Comedian",
    useProceduralOnly: true,
    motionSet: "procedural",
    appearance: { gender: "female", heightMeters: 1.68, garment: "blazer" },
  });
  try {
    const head = npc.group.getObjectByName("head") as THREE.Bone;
    assert.ok(head);
    // Target behind-right of character (z = -3.0 while character faces +Z): must ignore and look ahead!
    const behindTarget = new THREE.Vector3(2.2, 1.65, -3.0);
    for (let i = 0; i < 45; i++) {
      npc.update(1 / 30, { mode: "walk", speed: 1.1, aimTarget: behindTarget });
    }
    assert.ok(
      Math.abs(head.rotation.y) < 0.16,
      `Head must NOT crank sideways toward behind target, got ${head.rotation.y.toFixed(3)} rad`
    );

    // Target inside forward FOV (front-left): head turns smoothly toward it
    const frontTarget = new THREE.Vector3(1.6, 1.65, 2.8);
    for (let i = 0; i < 45; i++) {
      npc.update(1 / 30, { mode: "idle", speed: 0, aimTarget: frontTarget });
    }
    assert.ok(
      head.rotation.y > 0.14,
      `Head should glance toward forward-FOV target, got ${head.rotation.y.toFixed(3)} rad`
    );
  } finally {
    npc.dispose();
  }

  // 3. Multi-frame cyclic BVH: smooth heading stabilization strips 90° actor turn, clamps studio off-axis head yaw, and blends loop seam!
  const rig = buildSmoothProceduralHumanRig({ heightMeters: 1.8 });
  try {
    const frames: string[] = [];
    for (let f = 0; f < 20; f++) {
      const hipsYawDeg = (f / 19) * 90; // actor drifts 90° right during capture
      const thighX = Math.sin((f / 19) * Math.PI * 1.4) * 28; // non-periodic raw end so seam cross-fade is exercised
      const headOffAxisYaw = 55; // studio off-camera head stare
      frames.push(`0.0 ${16.0 + (f % 4) * 0.15} ${(f * 1.8).toFixed(2)} 0 ${hipsYawDeg.toFixed(1)} 0   0 0 ${thighX.toFixed(1)}  0 0 12   0 0 ${(-thighX).toFixed(1)}  0 0 12   0 0 0  0 0 0  0 ${headOffAxisYaw} 0`);
    }
    const turnBvh = `HIERARCHY
ROOT Hips
{
  OFFSET 0.0 0.0 0.0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Yrotation Xrotation
  JOINT LeftUpLeg
  {
    OFFSET 1.8 -1.7 0.0
    CHANNELS 3 Zrotation Yrotation Xrotation
    JOINT LeftLeg
    {
      OFFSET 0.0 -7.0 0.0
      CHANNELS 3 Zrotation Yrotation Xrotation
      End Site
      {
        OFFSET 0.0 -7.0 0.0
      }
    }
  }
  JOINT RightUpLeg
  {
    OFFSET -1.8 -1.7 0.0
    CHANNELS 3 Zrotation Yrotation Xrotation
    JOINT RightLeg
    {
      OFFSET 0.0 -7.0 0.0
      CHANNELS 3 Zrotation Yrotation Xrotation
      End Site
      {
        OFFSET 0.0 -7.0 0.0
      }
    }
  }
  JOINT LowerBack
  {
    OFFSET 0.0 2.0 0.0
    CHANNELS 3 Zrotation Yrotation Xrotation
    JOINT Spine
    {
      OFFSET 0.0 2.5 0.0
      CHANNELS 3 Zrotation Yrotation Xrotation
      JOINT Head
      {
        OFFSET 0.0 3.0 0.0
        CHANNELS 3 Zrotation Yrotation Xrotation
        End Site
        {
          OFFSET 0.0 2.0 0.0
        }
      }
    }
  }
}
MOTION
Frames: ${frames.length}
Frame Time: 0.05
${frames.join("\n")}
`;
    const ret = retargetBvhToHumanoidClip(turnBvh, rig.skeleton, { clipName: "turn_test" });
    const pelTrack = ret.clip.tracks.find((t) => t.name === "pelvis.quaternion")!;
    const headTrack = ret.clip.tracks.find((t) => t.name === "head.quaternion")!;
    const thighTrack = ret.clip.tracks.find((t) => t.name === "thigh_l.quaternion")!;
    assert.ok(pelTrack && headTrack && thighTrack);

    // Every frame's pelvis forward yaw stays stabilized near +Z (< 25° even across a 90° source turn!)
    const nFrames = pelTrack.times.length;
    let maxPelYaw = 0;
    for (let k = 0; k < nFrames; k++) {
      const q = new THREE.Quaternion(pelTrack.values[k * 4], pelTrack.values[k * 4 + 1], pelTrack.values[k * 4 + 2], pelTrack.values[k * 4 + 3]);
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
      maxPelYaw = Math.max(maxPelYaw, Math.abs(Math.atan2(fwd.x, fwd.z)));
    }
    assert.ok(maxPelYaw < 0.44, `Expected smoothed pelvis yaw < 25° (0.44 rad), got ${(maxPelYaw * 57.3).toFixed(1)}°`);

    // Studio off-camera head stare (55°) is damped cleanly (<= 0.22 rad)
    const mid = Math.floor(nFrames / 2);
    const qHead = new THREE.Quaternion(headTrack.values[mid * 4], headTrack.values[mid * 4 + 1], headTrack.values[mid * 4 + 2], headTrack.values[mid * 4 + 3]);
    const eHead = new THREE.Euler().setFromQuaternion(qHead, "YXZ");
    assert.ok(Math.abs(eHead.y) <= 0.22, `Head yaw should be damped <= 0.22 rad, got ${eHead.y.toFixed(3)}`);

    // Cyclic seam blend brings last frame seamlessly onto frame 0
    const qFirst = new THREE.Quaternion(thighTrack.values[0], thighTrack.values[1], thighTrack.values[2], thighTrack.values[3]);
    const lastOff = (nFrames - 1) * 4;
    const qLast = new THREE.Quaternion(thighTrack.values[lastOff], thighTrack.values[lastOff + 1], thighTrack.values[lastOff + 2], thighTrack.values[lastOff + 3]);
    assert.ok(qFirst.angleTo(qLast) < 0.02, `Expected seamless loop closure (< 0.02 rad), got ${qFirst.angleTo(qLast).toFixed(4)}`);
  } finally {
    rig.dispose();
  }
});

test("Neural TTS voice casting, style-vector blending, WAV encoder, and spectral lip-sync formant analyzer", () => {
  // 1. Distinct automatic voice casting
  const abe = pickVoiceForCharacter({ character: "Abraham Lincoln" });
  const comic = pickVoiceForCharacter({ character: "witty stand-up comedian" });
  const brit = pickVoiceForCharacter({ character: "British professor", voiceStyle: "refined British male" });
  assert.notEqual(abe.label, comic.label, "Abraham Lincoln and stand-up comedian must cast to distinct voices");
  assert.ok(abe.blend.length === 2 && abe.speed < 1.0);
  assert.ok(comic.speed > 1.0);
  assert.ok(brit.primaryVoice.startsWith("bm_"), `British male should pick bm_* voice, got ${brit.primaryVoice}`);
  assert.ok(KOKORO_VOICES.length >= 28);

  // 2. Style-vector blending + failing controls
  const vA = new Float32Array([1, 0, -1, 0.5]);
  const vB = new Float32Array([0, 1, 1, -0.5]);
  const blended = blendVoiceStyleVectors([
    { vector: vA, weight: 0.75 },
    { vector: vB, weight: 0.25 },
  ]);
  assert.ok(Math.abs(blended[0] - 0.75) < 1e-5);
  assert.ok(Math.abs(blended[1] - 0.25) < 1e-5);
  assert.ok(Math.abs(blended[2] - -0.5) < 1e-5);
  assert.throws(() => blendVoiceStyleVectors([]));
  assert.throws(() =>
    blendVoiceStyleVectors([
      { vector: new Float32Array(4), weight: 1 },
      { vector: new Float32Array(5), weight: 1 },
    ])
  );

  // 3. Pure-Node RIFF PCM WAV encoder
  const samples = new Float32Array([0, 0.5, -0.5, 1.0, -1.0]);
  const wav = encodePcmFloat32ToWav(samples, 24000);
  assert.equal(wav.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(wav.subarray(8, 12).toString("ascii"), "WAVE");
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.length, 44 + samples.length * 2);

  // 4. Formant lip-sync envelope analyzer (silence failing control vs mid/high vowels)
  const silence = new Uint8Array(128);
  const envSilent = computeSpeechEnvelopeFromSpectrum(silence, 48000, 256);
  assert.equal(envSilent.speaking, false);
  assert.equal(envSilent.amplitude, 0);
  assert.equal(envSilent.jawOpen, 0);

  // Mid-band vowel (/ɑ/ around 900-1300 Hz -> bins 5..7 at 187.5 Hz/bin)
  const aaBins = new Uint8Array(128);
  aaBins[5] = 220;
  aaBins[6] = 230;
  aaBins[7] = 210;
  const envAa = computeSpeechEnvelopeFromSpectrum(aaBins, 48000, 256);
  assert.equal(envAa.speaking, true);
  assert.ok(envAa.jawOpen > 0.25 && envAa.aa > envAa.ee, "Mid-band vowel must drive jawOpen & aa higher than ee");

  // High-band spread vowel (/i/ around 2200-3200 Hz -> bins 12..17)
  const eeBins = new Uint8Array(128);
  for (let b = 12; b <= 17; b++) eeBins[b] = 220;
  const envEe = computeSpeechEnvelopeFromSpectrum(eeBins, 48000, 256);
  assert.equal(envEe.speaking, true);
  assert.ok(envEe.ee > envEe.ou, "High-band formants must drive ee higher than ou");
});

// Keep fs/os/path referenced cleanly if expanded with temp disk cache tests later
void fs;
void os;
void path;
