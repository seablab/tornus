import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import * as THREE from "three";
import {
  auditBoneChain,
  auditScreenMotionTrack,
  compareMotionTracks,
  KinematicsRegistry,
  rotateLocalSlopeToWorld2D,
  runThumbPinchEndpointLerpControl,
  sampleLocalEnamelCoat,
  solveRigidChainPositions,
  stepAttentionLeadChain,
} from "../world/src/runtime/kinematics";
import { computeContactFoleyParams } from "../world/src/runtime/audio";
import { createTornusMaterials } from "../world/src/runtime/materials";
import { TornusSdfField } from "../world/src/runtime/sdfField";

test("kinematics: rigid bone-chain verifier catches check_bones.cpp thumb-pinch endpoint-lerp control and passes rotation-first chains", () => {
  // 1. Failing control: linearly interpolating joint endpoints of a thumb pinch stretches link 1-2 by > 69%
  const badThumb = runThumbPinchEndpointLerpControl(1.0);
  assert.equal(badThumb.passed, false, "Endpoint-interpolated thumb pinch must fail 1% rigid bone-drift gate");
  assert.ok(badThumb.worstDriftPct > 50, `Expected severe >50% thumb phalanx stretch, got ${badThumb.worstDriftPct}%`);
  assert.equal(badThumb.links[1].exceeded, true);
  assert.ok(badThumb.warnings.length >= 1);

  // 2. Rotation-first rigid chain reconstruction preserves 0.0000% drift across fractional sub-frame exposures
  const linkLengths = [0.32, 0.28, 0.14] as const;
  const samples = [0, 0.125, 0.5, 1.0, 1.625, 2.4].map((t) => {
    const a1 = 0.25 + 0.9 * Math.sin(t * 1.3);
    const a2 = -0.4 + 0.75 * Math.cos(t * 1.7);
    const a3 = 0.6 * Math.sin(t * 2.1);
    const joints = solveRigidChainPositions(
      [0.4 * t, 1.35, -0.2],
      [
        [Math.cos(a1), Math.sin(a1), 0.15],
        [Math.cos(a1 + a2), Math.sin(a1 + a2), 0.08],
        [Math.cos(a1 + a2 + a3), Math.sin(a1 + a2 + a3), -0.12],
      ],
      linkLengths
    );
    return { time: t, joints };
  });

  const cleanArm = auditBoneChain(samples, { maxDriftPct: 0.01 });
  assert.equal(cleanArm.passed, true);
  assert.equal(cleanArm.worstDriftPct, 0);
  assert.deepEqual(cleanArm.warnings, []);

  // 3. Reject non-monotonic timestamps or invalid joint counts
  assert.throws(() =>
    auditBoneChain([
      { time: 1.0, joints: [[0, 0, 0], [1, 0, 0]] },
      { time: 0.5, joints: [[0, 0, 0], [1, 0, 0]] },
    ])
  );
});

test("kinematics: live KinematicsRegistry verifies hierarchical THREE.Group pivots, flags stretched chains, and clears on unmount", () => {
  const registry = new KinematicsRegistry();

  // Good chain: hierarchical shoulder -> elbow -> wrist -> tip rotated via Euler angles
  const shoulder = new THREE.Group();
  shoulder.position.set(0, 1.4, 0);
  const elbow = new THREE.Group();
  elbow.position.set(0, -0.34, 0);
  const wrist = new THREE.Group();
  wrist.position.set(0, -0.29, 0);
  const tip = new THREE.Group();
  tip.position.set(0, -0.12, 0);
  shoulder.add(elbow);
  elbow.add(wrist);
  wrist.add(tip);

  // Bad chain (failing control): detached world nodes whose endpoints are linearly lerped mid-swing
  const badBase = new THREE.Group();
  badBase.position.set(0, 1.0, 0);
  const badMid = new THREE.Group();
  badMid.position.set(1.0, 1.0, 0);
  const badEnd = new THREE.Group();
  badEnd.position.set(2.0, 1.0, 0);

  registry.registerChain("craneMod", "articulated_arm", [shoulder, elbow, wrist, tip], { maxDriftPct: 1.0 });
  registry.registerChain("brokenMod", "lerped_arm", [badBase, badMid, badEnd], { maxDriftPct: 1.0 });

  for (let step = 1; step <= 8; step++) {
    const t = step / 8;
    shoulder.rotation.z = 0.85 * t;
    elbow.rotation.z = 1.15 * t;
    wrist.rotation.x = -0.5 * t;

    // Linearly lerp badMid from (1,1,0) to (0,2,0): at t=0.5 distance from (0,1,0) shrinks from 1.0m to sqrt(0.5)=0.7071m (29.29% drift!)
    badMid.position.set(1 - t, 1 + t, 0);
    badEnd.position.set(2 * (1 - t), 1 + 2 * t, 0);

    registry.sampleAll(step * 0.05);
  }

  const report = registry.inspect();
  assert.equal(report.chainCount, 2);
  assert.deepEqual(report.driftedChains, ["lerped_arm"]);
  const goodDiag = report.chains.find((c) => c.chainId === "articulated_arm");
  const badDiag = report.chains.find((c) => c.chainId === "lerped_arm");
  assert.ok(goodDiag && badDiag);
  assert.equal(goodDiag.passed, true);
  assert.equal(goodDiag.worstDriftPct, 0);
  assert.equal(badDiag.passed, false);
  assert.ok(badDiag.worstDriftPct > 28, `Expected ~29.29% chord-shortening drift, got ${badDiag.worstDriftPct}%`);
  assert.ok(report.warnings.some((w) => w.includes('Bone-length drift in "lerped_arm"')));

  // Unmounting brokenMod removes its chains cleanly
  registry.clearOwner("brokenMod");
  const afterUnmount = registry.inspect();
  assert.equal(afterUnmount.chainCount, 1);
  assert.deepEqual(afterUnmount.driftedChains, []);
});

test("kinematics: attention-lead sequencer orders gaze -> head -> torso and wraps shortest-arc across +/-pi", () => {
  let state = {
    gazeAngle: 0,
    gazeVelocity: 0,
    headAngle: 0,
    headVelocity: 0,
    torsoAngle: 0,
    torsoVelocity: 0,
  };
  const target = 0.9; // ~51.5 deg turn

  // Step 60 ms (~3.6 frames at 60 fps): glance leads head, head leads torso
  for (let i = 0; i < 6; i++) {
    state = stepAttentionLeadChain(state, target, 0.01, {
      gazeOmega: 28,
      headOmega: 10.5,
      torsoOmega: 4.2,
    });
  }
  assert.ok(
    state.gazeAngle > state.headAngle && state.headAngle > state.torsoAngle,
    `Expected gaze (${state.gazeAngle}) > head (${state.headAngle}) > torso (${state.torsoAngle}) at 60ms`
  );

  // Shortest-arc wrap check across +pi / -pi seam (+3.05 rad -> -3.05 rad is a +0.183 rad CCW turn, NOT a -6.10 rad spin!)
  let seamState = {
    gazeAngle: 3.05,
    gazeVelocity: 0,
    headAngle: 3.05,
    headVelocity: 0,
    torsoAngle: 3.05,
    torsoVelocity: 0,
  };
  seamState = stepAttentionLeadChain(seamState, -3.05, 0.02);
  assert.ok(
    seamState.gazeAngle > 3.05 || seamState.gazeAngle < -3.0,
    `Expected shortest-arc step across +/-pi seam, got ${seamState.gazeAngle}`
  );
});

test("kinematics: screen-space motion auditor passes smooth tracking and catches 1-frame camera+subject leaps; compareMotionTracks matches compare_tracks.py", () => {
  const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 200);
  const smoothFrames = [];
  const jumpedFrames = [];

  for (let f = 0; f < 12; f++) {
    const cSmooth = cam.clone();
    cSmooth.position.set(f * 0.12, 1.6, 8);
    cSmooth.lookAt(f * 0.12, 1.2, 0);
    smoothFrames.push({
      frame: f,
      worldPos: [f * 0.14 - 0.6, 1.2, 0] as [number, number, number],
      camera: cSmooth,
    });

    const cJump = cam.clone();
    // On frame 6, an abrupt camera pan combines with subject motion to create a 1-frame screen leap
    const panOffset = f >= 6 ? -2.4 : 0;
    cJump.position.set(f * 0.12, 1.6, 8);
    cJump.lookAt(f * 0.12 + panOffset, 1.2, 0);
    jumpedFrames.push({
      frame: f,
      worldPos: [f * 0.14 - 0.6, 1.2, 0] as [number, number, number],
      camera: cJump,
    });
  }

  const smoothReport = auditScreenMotionTrack(smoothFrames);
  assert.equal(smoothReport.passed, true);

  const jumpedReport = auditScreenMotionTrack(jumpedFrames);
  assert.equal(jumpedReport.passed, false, "1-frame camera/subject screen leap must be flagged");
  assert.equal(jumpedReport.worstStepFrame, 6);
  assert.ok(jumpedReport.jumpRatio > 3.2);

  // Exact verification of compare_tracks.py example from performance.md:
  // Median |error| improves (2 -> 0), yet frame 42 loses the lip seal (0 -> 3)!
  const reports = compareMotionTracks([
    { shot: "line", frame: 41, feature: "lip_gap_px", target: 4, before: 6, after: 4 },
    { shot: "line", frame: 42, feature: "lip_gap_px", target: 0, before: 0, after: 3 },
    { shot: "line", frame: 43, feature: "lip_gap_px", target: 2, before: 5, after: 2 },
    { shot: "line", frame: 45, feature: "lip_gap_px", target: 1, before: null, after: 1 },
  ]);
  assert.equal(reports.length, 1);
  const rep = reports[0];
  assert.equal(rep.pairedCount, 3);
  assert.deepEqual(rep.unpairedFrames, [45]);
  assert.deepEqual(rep.unlistedRanges, [[44, 44]]);
  assert.ok(rep.before && rep.after);
  assert.ok(rep.after.medianAbs < rep.before.medianAbs, "Median error improved");
  assert.ok(rep.largestRegression, "Single-frame seal regression at frame 42 must still be caught");
  assert.equal(rep.largestRegression!.frame, 42);
  assert.equal(rep.largestRegression!.amount, 3);
});

test("kinematics & materials: part-local enamel wear stays locked to rotating blades, rejects world-space & single-seed controls, and builds valid TSL material", () => {
  // Follow a fixed local point on blade 3 across 5 blade rotation angles (wet-enamel/test.cpp invariant)
  const localFeature: [number, number] = [0.083, -0.047];
  const refCoat = sampleLocalEnamelCoat(localFeature, 3);
  const angles = [0, 0.19, 0.38, 0.57, 0.78];

  let worldSampleDrifted = false;
  for (const angle of angles) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const worldPoint: [number, number] = [
      c * localFeature[0] - s * localFeature[1],
      s * localFeature[0] + c * localFeature[1],
    ];
    // Undo rotation -> part-local coordinates stay invariant
    const recoveredLocal: [number, number] = [
      c * worldPoint[0] + s * worldPoint[1],
      -s * worldPoint[0] + c * worldPoint[1],
    ];
    const localCoat = sampleLocalEnamelCoat(recoveredLocal, 3);
    assert.ok(Math.abs(localCoat.primer - refCoat.primer) < 1e-9);
    assert.ok(Math.abs(localCoat.metal - refCoat.metal) < 1e-9);
    assert.ok(Math.abs(localCoat.bead - refCoat.bead) < 1e-9);

    // Slope rotates cleanly into world lighting space with preserved magnitude
    const worldSlope = rotateLocalSlopeToWorld2D([localCoat.dx, localCoat.dy], angle);
    assert.ok(
      Math.abs(Math.hypot(worldSlope[0], worldSlope[1]) - Math.hypot(refCoat.dx, refCoat.dy)) < 1e-9
    );

    // Failing control A: sampling in world coordinates swims across the moving blade
    if (angle > 0) {
      const wrongWorldCoat = sampleLocalEnamelCoat(worldPoint, 3);
      if (Math.abs(wrongWorldCoat.grain - refCoat.grain) > 1e-3) {
        worldSampleDrifted = true;
      }
    }
  }
  assert.equal(worldSampleDrifted, true, "World-space sampling control must drift across blade rotation");

  // Failing control B: 10 distinct partSeeds produce 10 distinct finishes (whereas reusing 1 seed clones every blade)
  const finishFingerprints = new Set<string>();
  for (let part = 0; part < 10; part++) {
    const c = sampleLocalEnamelCoat(localFeature, part);
    finishFingerprints.add(`${c.grain.toFixed(6)}:${c.primer.toFixed(6)}:${c.bead.toFixed(6)}`);
  }
  assert.equal(finishFingerprints.size, 10, "Each moving partSeed must produce a distinct wear signature");

  // Verify TSL MeshPhysicalNodeMaterial construction on TornusMaterialsKit
  const sdf = new TornusSdfField();
  const materials = createTornusMaterials(sdf);
  const mat = materials.createWeatheredEnamelMaterial({
    baseColor: "#0a2a46",
    primerColor: "#1b2126",
    metalColor: "#8e5f2e",
    partSeed: 3,
    wear: 0.7,
    droplets: 0.5,
  });
  assert.ok(mat.colorNode, "Expected TSL colorNode");
  assert.ok(mat.aoNode, "Expected TSL aoNode");
  assert.ok(mat.roughnessNode, "Expected TSL roughnessNode");
  assert.ok(mat.metalnessNode, "Expected TSL metalnessNode");
  assert.ok(mat.clearcoatNode, "Expected TSL clearcoatNode");
  assert.ok(mat.normalNode, "Expected view-space TSL normalNode");
});

test("audio & playbooks: contact-coupled procedural foley varies by phase/distance/occlusion/stroke and SPxF playbook is mounted", () => {
  const strikeClose = computeContactFoleyParams({
    material: "metal",
    phase: "strike",
    approachSpeed: 3.2,
    pressure: 0.7,
    distanceMeters: 1.2,
    occluded: false,
    strokeIndex: 0,
  });
  const damped = computeContactFoleyParams({
    material: "metal",
    phase: "loaded_damping",
    approachSpeed: 3.2,
    pressure: 0.85,
    distanceMeters: 1.2,
    occluded: false,
    strokeIndex: 0,
  });
  const slip = computeContactFoleyParams({
    material: "metal",
    phase: "slip",
    tangentialSlip: 2.5,
    pressure: 0.6,
    distanceMeters: 1.2,
    occluded: false,
    strokeIndex: 0,
  });
  const occludedFar = computeContactFoleyParams({
    material: "metal",
    phase: "strike",
    approachSpeed: 3.2,
    pressure: 0.7,
    distanceMeters: 14.0,
    occluded: true,
    strokeIndex: 0,
  });
  const secondStroke = computeContactFoleyParams({
    material: "metal",
    phase: "strike",
    approachSpeed: 3.2,
    pressure: 0.7,
    distanceMeters: 1.2,
    occluded: false,
    strokeIndex: 1,
  });

  assert.ok(damped.decaySec < strikeClose.decaySec, "Loaded contact pressure must damp ring decay");
  assert.ok(damped.baseFreqHz < strikeClose.baseFreqHz, "Loaded damping shifts ring downward");
  assert.ok(slip.noiseWeight > strikeClose.noiseWeight, "Tangential slip increases broadband scrape energy");
  assert.ok(occludedFar.gainDb < strikeClose.gainDb - 15, "Distance + occlusion must attenuate level");
  assert.ok(occludedFar.filterCutoffHz < strikeClose.filterCutoffHz * 0.4, "Occlusion must muffle high frequencies");
  assert.notEqual(
    secondStroke.baseFreqHz,
    strikeClose.baseFreqHz,
    "Consecutive strokes must vary subtly to avoid motor-like repetition"
  );

  // Verify tornus.json mounts procedural-animation-and-staging in tornus_3d_playbooks with MIT attribution
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const tornusJson = JSON.parse(fs.readFileSync(path.join(repoRoot, "tornus.json"), "utf8"));
  const playbookBank = tornusJson.spxf.banks.find((b: { id: string }) => b.id === "tornus_3d_playbooks");
  assert.ok(playbookBank, "Expected tornus_3d_playbooks SPxF bank in tornus.json");
  assert.ok(
    playbookBank.paths.includes("tornus://playbooks/procedural-animation-and-staging"),
    "tornus_3d_playbooks must mount tornus://playbooks/procedural-animation-and-staging"
  );
  const playbookPath = path.join(repoRoot, "playbooks", "procedural-animation-and-staging.md");
  assert.equal(fs.existsSync(playbookPath), true);
  const playbookText = fs.readFileSync(playbookPath, "utf8");
  assert.ok(playbookText.includes("petergpt/cpp-3d-styles") && playbookText.includes("MIT License"));
});
