import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import * as THREE from "three";
import { auditDomLayout, computeContrastRatio } from "../engine/domCritic";
import { buildSnapMind, createSeededRng, sampleCalibratedChoice } from "../world/src/runtime/aiBridge";
import { createTornusAudio } from "../world/src/runtime/audio";
import {
  auditCharacterFeelSamples,
  CharacterFeelRegistry,
  classifyFrameBottleneck,
  detectInstancingCandidates,
} from "../world/src/runtime/feelDiagnostics";
import { bakeFoliageCardTexture, createTornusFoliage } from "../world/src/runtime/foliage";
import {
  auditMaterialPhysicalBounds,
  bakeRgbMaskTexture,
} from "../world/src/runtime/materials";
import { inspectSpatialScene } from "../world/src/runtime/spatialDiagnostics";
import { TornusSdfField } from "../world/src/runtime/sdfField";
import {
  createHubSharedTransport,
  createSharedStateHandle,
  PersistentModuleStateRegistry,
  SharedRoomHub,
} from "../world/src/runtime/stateStore";
import { resolveTouchControls } from "../world/src/runtime/touchControls";

test("spatialDiagnostics: detects camera near-plane wall clipping and focal-entity sightline occlusion with failing controls", () => {
  const cam = new THREE.PerspectiveCamera(54, 16 / 9, 0.2, 500);
  cam.position.set(0, 1.75, 8);
  cam.lookAt(0, 1.5, 0);
  cam.updateMatrixWorld();

  const subject = new THREE.Mesh(
    new THREE.BoxGeometry(1.0, 1.8, 1.0),
    new THREE.MeshStandardMaterial({ color: "#4299e1" })
  );
  subject.name = "palace_statue";
  subject.position.set(0, 0.9, 0);
  subject.userData.isFocalSubject = true;

  // 1. Clean baseline: unobstructed sightline and clear camera near plane
  const cleanReport = inspectSpatialScene({
    entries: [{ moduleId: "courtyardMod", object: subject, mountOrder: 1 }],
    camera: cam,
    getTerrainHeight: () => 0,
    options: { focusNames: ["palace_statue"] },
  });
  assert.equal(cleanReport.cameraSanity.nearPlaneClear, true);
  assert.ok(cleanReport.cameraSanity.clearanceMeters > 5.0 - 1e-3);
  assert.deepEqual(cleanReport.occludedFocusEntities, []);
  const cleanEntity = cleanReport.entities.find((e) => e.name === "palace_statue");
  assert.equal(cleanEntity?.sightlineClear, true);

  // 2. Failing control A: solid stone wall placed between camera (z=8) and focal statue (z=0) at z=4
  const blockerWall = new THREE.Mesh(
    new THREE.BoxGeometry(4.0, 3.0, 0.5),
    new THREE.MeshStandardMaterial({ color: "#718096" })
  );
  blockerWall.name = "intervening_wall";
  blockerWall.position.set(0, 1.5, 4.0);

  const occludedReport = inspectSpatialScene({
    entries: [
      { moduleId: "courtyardMod", object: subject, mountOrder: 1 },
      { moduleId: "courtyardMod", object: blockerWall, mountOrder: 2 },
    ],
    camera: cam,
    getTerrainHeight: () => 0,
    options: { focusNames: ["palace_statue"] },
  });
  assert.deepEqual(occludedReport.occludedFocusEntities, ["palace_statue"]);
  const occEntity = occludedReport.entities.find((e) => e.name === "palace_statue");
  assert.equal(occEntity?.sightlineClear, false);
  assert.equal(occEntity?.occludedBy, "intervening_wall");
  assert.ok(occludedReport.warnings.some((w) => w.includes('occluded by "intervening_wall"')));

  // 3. Failing control B: solid pillar placed directly onto the camera's near plane (0.08m from eye)
  const nearPillar = new THREE.Mesh(
    new THREE.BoxGeometry(0.8, 2.5, 0.8),
    new THREE.MeshStandardMaterial({ color: "#a0aec0" })
  );
  nearPillar.name = "clipping_pillar";
  nearPillar.position.set(0, 1.75, 7.65);

  const clippedReport = inspectSpatialScene({
    entries: [{ moduleId: "courtyardMod", object: nearPillar, mountOrder: 1 }],
    camera: cam,
    getTerrainHeight: () => 0,
  });
  assert.equal(clippedReport.cameraSanity.nearPlaneClear, false);
  assert.equal(clippedReport.cameraSanity.nearPlaneClipper, "clipping_pillar");
  assert.ok(clippedReport.warnings.some((w) => w.includes('Camera near-plane clips solid object "clipping_pillar"')));
});

test("feelDiagnostics & audio: catches bind-pose sliding, running-in-place, foot-skating, joint pops, stacked loops, and instancing bloat", () => {
  // 1. Failing control A: character slides across world at 2.0 m/s in a frozen T-pose
  const bindSamples = Array.from({ length: 12 }, (_, i) => ({
    time: i * 0.05,
    rootPos: [i * 0.1, 0, 0] as const,
    localLimbPoints: [
      [-0.4, 1.3, 0],
      [0.4, 1.3, 0],
      [-0.18, 0.05, 0],
    ] as const,
  }));
  const bindDiag = auditCharacterFeelSamples("guard_tpose", "patrolMod", bindSamples);
  assert.equal(bindDiag.passed, false);
  assert.equal(bindDiag.stuckInBindPose, true);

  // 2. Failing control B: character swings limbs vigorously while root stays stationary
  const inPlaceSamples = Array.from({ length: 12 }, (_, i) => ({
    time: i * 0.05,
    rootPos: [0, 0, 0] as const,
    localLimbPoints: [[0, 0.5, Math.sin(i * 0.8) * 0.35]] as const,
  }));
  const inPlaceDiag = auditCharacterFeelSamples("jogger_stuck", "patrolMod", inPlaceSamples);
  assert.equal(inPlaceDiag.passed, false);
  assert.equal(inPlaceDiag.runningInPlace, true);
  // Intentional in-place exercise passes when `allowInPlace: true`
  assert.equal(
    auditCharacterFeelSamples("dancer", "patrolMod", inPlaceSamples, { allowInPlace: true }).runningInPlace,
    false
  );

  // 3. Failing control C: planted stance foot skates at 1.8 m/s + single-tick 110-deg joint pop
  const qNormal = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.05);
  const qPop = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 2.1);
  const skatePopSamples = Array.from({ length: 10 }, (_, i) => {
    const q = i === 5 ? qPop : new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), i * 0.06);
    return {
      time: i * 0.05,
      rootPos: [i * 0.09, 0, 0] as const,
      localLimbPoints: [[0, 0.4, Math.sin(i * 0.5) * 0.25]] as const,
      feet: [{ worldPos: [i * 0.09, 0.02, 0] as const, groundY: 0 }],
      jointQuaternions: [[q.x, q.y, q.z, q.w]] as const,
    };
  });
  void qNormal;
  const skateDiag = auditCharacterFeelSamples("skating_npc", "patrolMod", skatePopSamples);
  assert.equal(skateDiag.footSliding, true);
  assert.ok(skateDiag.popCount >= 1);
  assert.ok(skateDiag.worstPopDeg > 70);

  // 4. Clean walk cycle with stationary planted stance foot passes 100%
  const cleanWalkSamples = Array.from({ length: 12 }, (_, i) => {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.sin(i * 0.35) * 0.35);
    const stancePhase = i % 6 < 3;
    return {
      time: i * 0.05,
      rootPos: [i * 0.07, 0, 0] as const,
      localLimbPoints: [[0, 0.4, Math.sin(i * 0.5) * 0.22]] as const,
      feet: [
        {
          worldPos: [stancePhase ? Math.floor(i / 6) * 0.42 : i * 0.07, stancePhase ? 0.02 : 0.22, 0] as const,
          groundY: 0,
        },
      ],
      jointQuaternions: [[q.x, q.y, q.z, q.w]] as const,
    };
  });
  const cleanWalkDiag = auditCharacterFeelSamples("natural_walker", "patrolMod", cleanWalkSamples);
  assert.equal(cleanWalkDiag.passed, true);

  // 5. Audio telemetry flags >= 3 stacked non-spatial loops and clears when stopped
  const audio = createTornusAudio();
  const stop1 = audio.startLoop("wind", { loopKey: "ambient_wind", spatial: false });
  const stop2 = audio.startLoop("wind", { loopKey: "ambient_wind", spatial: false });
  assert.equal(audio.getTelemetry().stackedNonSpatialLoops.length, 0);
  const stop3 = audio.startLoop("wind", { loopKey: "ambient_wind", spatial: false });
  assert.equal(audio.getTelemetry().stackedNonSpatialLoops.length, 1);
  assert.equal(audio.getTelemetry().stackedNonSpatialLoops[0].count, 3);
  stop1();
  stop2();
  stop3();
  assert.equal(audio.getTelemetry().activeLoopCount, 0);

  // 6. Frame bottleneck classifier & static-mesh instancing detector
  const sharedGeo = new THREE.BoxGeometry(0.4, 0.4, 0.4);
  const sharedMat = new THREE.MeshStandardMaterial({ color: "#cbd5e0" });
  const group = new THREE.Group();
  for (let i = 0; i < 30; i++) {
    const m = new THREE.Mesh(sharedGeo, sharedMat);
    m.name = "fence_post";
    group.add(m);
  }
  const instCandidates = detectInstancingCandidates([{ moduleId: "townMod", objects: [group] }]);
  assert.equal(instCandidates.length, 1);
  assert.equal(instCandidates[0].meshCount, 30);

  const whyCpu = classifyFrameBottleneck({
    fps: 26,
    drawCalls: 140,
    triangles: 45_000,
    heavyPasses: 0,
    moduleTimings: [
      { moduleId: "heavySim", emaMs: 13.4, peakMs: 19.2 },
      { moduleId: "hudMod", emaMs: 0.6, peakMs: 1.1 },
    ],
    instancingCandidates: instCandidates,
  });
  assert.equal(whyCpu.boundBy, "cpu_module");
  assert.equal(whyCpu.hotModule?.moduleId, "heavySim");

  // Live registry smoke test
  const feelReg = new CharacterFeelRegistry();
  const rigRoot = new THREE.Group();
  const leg = new THREE.Group();
  leg.name = "left_foot";
  rigRoot.add(leg);
  feelReg.register("modA", "npc1", rigRoot);
  for (let i = 1; i <= 6; i++) {
    rigRoot.position.x = i * 0.08;
    leg.position.z = Math.sin(i) * 0.2;
    feelReg.sampleModule("modA", i * 0.05, () => 0);
  }
  assert.equal(feelReg.inspect().characterCount, 1);
  feelReg.clearOwner("modA");
  assert.equal(feelReg.inspect().characterCount, 0);
});

test("domCritic: catches clipped text, overlapping buttons, offscreen controls, low contrast, modal traps, and chrome collisions", () => {
  assert.ok((computeContrastRatio("#ffffff", "#0d1117") ?? 0) > 15);
  assert.ok((computeContrastRatio("#222831", "#1a202c") ?? 99) < 1.5);

  // Clean HUD passes with 0 findings
  const clean = auditDomLayout(
    [
      {
        id: "score-card",
        tag: "div",
        label: "SCORE 120",
        rect: { left: 20, top: 84, right: 180, bottom: 136, width: 160, height: 52 },
        position: "fixed",
        textLength: 9,
        fgColor: "#f0f4f8",
        bgColor: "#0d1117",
      },
      {
        id: "btn-a",
        tag: "button",
        label: "Deploy",
        interactive: true,
        rect: { left: 20, top: 150, right: 110, bottom: 186, width: 90, height: 36 },
      },
      {
        id: "btn-b",
        tag: "button",
        label: "Reset",
        interactive: true,
        rect: { left: 122, top: 150, right: 212, bottom: 186, width: 90, height: 36 },
      },
    ],
    { width: 1280, height: 720 },
    {
      chromeRects: [
        { name: "top-right bar", rect: { left: 860, top: 12, right: 1266, bottom: 58, width: 406, height: 46 } },
      ],
    }
  );
  assert.equal(clean.passed, true);
  assert.equal(clean.findings.length, 0);

  // Failing controls across all 6 defect classes
  const defective = auditDomLayout(
    [
      {
        id: "clipped-btn",
        tag: "button",
        label: "Download Complete Telemetry Archive",
        interactive: true,
        overflowX: "hidden",
        clientWidth: 80,
        scrollWidth: 210,
        rect: { left: 40, top: 100, right: 120, bottom: 136, width: 80, height: 36 },
      },
      {
        id: "overlap-btn",
        tag: "button",
        label: "Cancel",
        interactive: true,
        rect: { left: 70, top: 104, right: 150, bottom: 140, width: 80, height: 36 },
      },
      {
        id: "offscreen-btn",
        tag: "button",
        label: "Next Level",
        interactive: true,
        rect: { left: 1240, top: 300, right: 1360, bottom: 340, width: 120, height: 40 },
      },
      {
        id: "murky-badge",
        tag: "span",
        label: "Stealth Active",
        textLength: 14,
        fontSizePx: 13,
        fgColor: "#28303d",
        bgColor: "#1b222c",
        rect: { left: 40, top: 200, right: 160, bottom: 228, width: 120, height: 28 },
      },
      {
        id: "dead-modal",
        tag: "div",
        label: "Game Over",
        position: "fixed",
        pointerEvents: "auto",
        interactiveDescendantCount: 0,
        rect: { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 },
      },
      {
        id: "chrome-clasher",
        tag: "div",
        label: "HUD Mini Status",
        position: "fixed",
        pointerEvents: "auto",
        rect: { left: 980, top: 14, right: 1260, bottom: 56, width: 280, height: 42 },
      },
    ],
    { width: 1280, height: 720 },
    {
      chromeRects: [
        { name: "top-right bar", rect: { left: 860, top: 12, right: 1266, bottom: 58, width: 406, height: 46 } },
      ],
    }
  );
  assert.equal(defective.passed, false);
  assert.equal(defective.countsByCode["ui-text-overflow"], 1);
  assert.equal(defective.countsByCode["ui-control-overlap"], 1);
  assert.equal(defective.countsByCode["ui-offscreen-control"], 1);
  assert.equal(defective.countsByCode["ui-low-contrast"], 1);
  assert.equal(defective.countsByCode["ui-modal-trap"], 1);
  assert.equal(defective.countsByCode["ui-chrome-collision"], 1);
});

test("stateStore & door-test protocol: HMR-surviving useState, 4-point locked-door bug/fix/undo cycle, and commutative multi-peer useSharedState", () => {
  const reg = new PersistentModuleStateRegistry();

  // 4-point Locked-Door protocol (reproduce broken door -> fix rule preserving live state -> verify both paths -> undo/reset)
  const runBrokenDoor = (interactBeforeKey: boolean) => {
    const s = reg.useState("dungeonRoom", "doorState", { hasKey: false, doorOpen: false });
    // Buggy rule: opens even without key!
    if (interactBeforeKey) s.doorOpen = true;
    return { ...s };
  };

  // Step A (Reproduce bug): interacting without key wrongly opens the door
  assert.equal(runBrokenDoor(true).doorOpen, true);
  reg.reset("dungeonRoom");
  assert.equal(reg.useState("dungeonRoom", "doorState", { hasKey: false, doorOpen: false }).doorOpen, false);

  // Player picks up key in live world, then developer hot-swaps fixed door rule + new `attempts` field
  const liveBeforeSwap = reg.useState("dungeonRoom", "doorState", { hasKey: false, doorOpen: false });
  liveBeforeSwap.hasKey = true;

  // Hot-swap adds `attempts: 0` while preserving `hasKey === true`!
  const afterSwap = reg.useState("dungeonRoom", "doorState", {
    hasKey: false,
    doorOpen: false,
    attempts: 0,
  });
  assert.equal(afterSwap.hasKey, true, "Live hasKey state must survive HMR hot-swap");
  assert.equal(afterSwap.attempts, 0, "Newly added schema field must backfill from defaults");

  // Step B (Verify fixed rule on fresh reset: blocked without key, opens with key)
  reg.reset("dungeonRoom");
  const tryFixedDoor = (pickupKeyFirst: boolean) => {
    const s = reg.useState("dungeonRoom", "doorState", { hasKey: false, doorOpen: false, attempts: 0 });
    if (pickupKeyFirst) s.hasKey = true;
    s.attempts++;
    if (s.hasKey) s.doorOpen = true;
    return { ...s };
  };
  assert.equal(tryFixedDoor(false).doorOpen, false, "Without key, passage remains blocked");
  assert.equal(tryFixedDoor(true).doorOpen, true, "With key, door opens");

  // Step C (Permanent module unmount / Undo purges state cleanly)
  reg.clearModule("dungeonRoom");
  assert.equal(reg.hasStates("dungeonRoom"), false);

  // Multi-peer commutative `useSharedState` (`+=` beacon charge across two concurrent clients)
  const hub = new SharedRoomHub();
  const peerA = createSharedStateHandle(
    "coopMod::beacon",
    { charge: 0, gateOpen: false },
    { room: "test-room" },
    createHubSharedTransport(hub),
    "peer_A"
  );
  const peerB = createSharedStateHandle(
    "coopMod::beacon",
    { charge: 0, gateOpen: false },
    { room: "test-room" },
    createHubSharedTransport(hub),
    "peer_B"
  );

  peerA.add("charge", 35);
  peerB.add("charge", 65);
  assert.equal(peerA.state.charge, 100);
  assert.equal(peerB.state.charge, 100);
  assert.equal(peerA.getPeerCount(), 2);

  peerB.set("gateOpen", true);
  assert.equal(peerA.state.gateOpen, true);

  peerA.dispose();
  peerB.dispose();
});

test("SnapMind: samples calibrated probabilities across crowds without argmax cloning, staggers clocks, and feeds rolling action memory", async () => {
  const probs = { patrol: 0.55, inspect: 0.30, rest: 0.15 };
  const choices = ["patrol", "inspect", "rest"] as const;
  const rng = createSeededRng("crowd_distribution_test");
  const counts: Record<string, number> = { patrol: 0, inspect: 0, rest: 0 };

  for (let i = 0; i < 400; i++) {
    const picked = sampleCalibratedChoice(probs, choices, rng(), "sample");
    counts[picked.choice]++;
  }
  // Every plausible behavior is represented roughly near its calibrated probability (unlike argmax = 400/0/0)
  assert.ok(counts.patrol > 170 && counts.patrol < 270, `Expected ~220 patrol, got ${counts.patrol}`);
  assert.ok(counts.inspect > 80 && counts.inspect < 165, `Expected ~120 inspect, got ${counts.inspect}`);
  assert.ok(counts.rest > 30 && counts.rest < 95, `Expected ~60 rest, got ${counts.rest}`);
  assert.equal(sampleCalibratedChoice(probs, choices, 0.99, "argmax").choice, "patrol");

  const observedSituations: string[] = [];
  const mind = buildSnapMind(
    async (params) => {
      observedSituations.push(params.situation);
      return {
        choice: "patrol",
        probabilities: { patrol: 0.2, greet: 0.8 },
        confidence: 0.8,
        latencyMs: 12,
        model: "mock-snap",
        fallback: false,
      };
    },
    {
      npcId: "sentry_1",
      persona: "Courtyard guard",
      choices: ["patrol", "greet"],
      intervalMs: 1000,
      jitterMs: 200,
      recentLimit: 3,
      rng: createSeededRng(7),
    }
  );

  // Calling tick() 30 times inside 0.5s dispatches at most 1 initial staggered request (never 30!)
  for (let f = 0; f < 30; f++) {
    mind.tick(1 / 60, "Visitor entered courtyard");
  }
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(observedSituations.length <= 1);

  await mind.decideNow("Visitor waved");
  await mind.decideNow("Visitor spoke");
  assert.ok(observedSituations[observedSituations.length - 1].includes("[Recent actions:"));
  assert.ok(mind.getRecent().length >= 2 && mind.getRecent().length <= 3);
  mind.dispose();
});

test("foliage, physical material auditor, RGB mask baker, and touchControls planner verify quality invariants", () => {
  // 1. Procedural twig-spray cards enforce >= 40% interior alpha coverage and 0 clipped border pixels
  for (const kind of ["broadleaf", "small_ovate", "conifer_needle", "olive_lance"] as const) {
    const baked = bakeFoliageCardTexture({ kind, size: 192, borderMarginPx: 8, minAlphaCoverage: 0.40 });
    assert.ok(
      baked.alphaCoverage >= 0.40,
      `Expected ${kind} card alphaCoverage >= 0.40, got ${baked.alphaCoverage}`
    );
    assert.equal(baked.maxBorderAlpha, 0, `Expected 0 clipped border pixels on ${kind}`);
  }

  // 2. Volumetric trees share cached WebGPU TSL materials across instances ("many shapes, few shaders")
  const foliage = createTornusFoliage();
  const oak1 = foliage.createTree({ species: "oak", height: 9, seed: 1 });
  const oak2 = foliage.createTree({ species: "oak", height: 11, seed: 2 });
  const pine = foliage.createTree({ species: "pine", height: 12, seed: 3 });
  const hedge = foliage.createShrub({ species: "hedge", size: [3.0, 1.2, 0.9] });
  assert.equal(oak1.canopyMesh.material, oak2.canopyMesh.material, "Same-class trees must share 1 WebGPU material");
  assert.ok((pine.canopyMesh.geometry.getAttribute("position")?.count ?? 0) > 40);
  assert.ok((hedge.mesh.geometry.getAttribute("position")?.count ?? 0) > 30);
  oak1.dispose();
  oak2.dispose();
  pine.dispose();
  hedge.dispose();

  // 3. Physical PBR material auditor catches bleached plastic asphalt & severe UV micro-tiling
  const badAsphaltMat = new THREE.MeshStandardMaterial({
    name: "highway_asphalt",
    color: new THREE.Color(0.92, 0.92, 0.92),
    roughness: 0.08,
    metalness: 0.65,
  });
  const badRoadMesh = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), badAsphaltMat);
  const dummyTex = bakeRgbMaskTexture({
    size: 64,
    red: (u) => u,
    green: (_, v) => v,
    blue: (u, v) => (u + v) * 0.5,
  });
  dummyTex.repeat.set(600, 600); // 24m / 600 = 0.04m (4cm micro-tiling!)
  badAsphaltMat.map = dummyTex;
  const tiledAudit = auditMaterialPhysicalBounds(badAsphaltMat, { mesh: badRoadMesh });
  assert.equal(tiledAudit.passed, false);
  assert.ok((tiledAudit.tileSizeMeters ?? 1) < 0.08);
  assert.ok(tiledAudit.warnings.some((w) => w.includes("micro-tiling")));

  badAsphaltMat.map = null;
  const bleachedAudit = auditMaterialPhysicalBounds(badAsphaltMat);
  assert.equal(bleachedAudit.passed, false);
  assert.ok(bleachedAudit.warnings.some((w) => w.includes("linear albedo")));
  assert.ok(bleachedAudit.warnings.some((w) => w.includes("metalness")));

  const goodDryStone = new THREE.MeshStandardMaterial({
    name: "limestone_wall",
    color: new THREE.Color(0.32, 0.30, 0.27),
    roughness: 0.76,
    metalness: 0.0,
  });
  assert.equal(auditMaterialPhysicalBounds(goodDryStone).passed, true);

  // Wet stone allows glossy water-film roughness (0.16)
  const goodWetStone = new THREE.MeshStandardMaterial({
    name: "wet_stone_deck",
    color: new THREE.Color(0.18, 0.17, 0.16),
    roughness: 0.16,
    metalness: 0.0,
  });
  assert.equal(auditMaterialPhysicalBounds(goodWetStone, { wet: true }).passed, true);

  // 4. Touch-controls planner prioritizes explicit slots & common verbs, caps at 4 chips, and reports dropped verbs
  const plan = resolveTouchControls([
    { id: "inspect_log", key: "KeyL", label: "LOG" },
    { id: "jump", key: "Space", label: "JUMP" },
    { id: "interact", key: "KeyE", label: "USE", slot: 1 },
    { id: "fire", key: "KeyF", label: "FIRE" },
    { id: "crouch", key: "KeyC", label: "CROUCH" },
  ]);
  assert.equal(plan.chips.length, 4);
  assert.equal(plan.chips[0].id, "interact");
  assert.equal(plan.chips[0].primary, true);
  assert.deepEqual(plan.droppedActions, ["inspect_log"]);
  assert.ok(plan.diagnostics.some((d) => d.code === "capped-action-dropped"));

  // 5. Verify new playbook exists and is mounted in tornus.json
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "tornus.json"), "utf-8"));
  const pbBank = manifest.spxf.banks.find((b: { id: string }) => b.id === "tornus_3d_playbooks");
  assert.ok(pbBank.paths.includes("tornus://playbooks/procedural-foliage-and-live-systems"));
  assert.ok(fs.existsSync(path.join(repoRoot, "playbooks/procedural-foliage-and-live-systems.md")));

  // 6. Portal-enclosure auto-exposure sampler ramps smoothly from 0 outdoors through doorway mouth into deep bunker rooms
  const sdf = new TornusSdfField();
  sdf.addInteriorZone("bunker", {
    id: "dam_bunker",
    min: [-6, 0, 0],
    max: [6, 4.5, 18],
    portalCenter: [0, 1.5, 0],
    portalHalf: [1.5, 1.5, 0.4],
    portalNormal: [0, 0, 1],
  });
  const outEnc = sdf.sampleEnclosureAt(0, 1.7, -4.0);
  const mouthEnc = sdf.sampleEnclosureAt(0, 1.7, 0.6);
  const deepEnc = sdf.sampleEnclosureAt(0, 1.7, 14.0);
  assert.equal(outEnc, 0);
  assert.ok(mouthEnc > 0.15 && mouthEnc < deepEnc, `Expected doorway mouth enclosure < deep interior (${mouthEnc} vs ${deepEnc})`);
  assert.ok(deepEnc > 0.85, `Expected deep bunker enclosure > 0.85, got ${deepEnc}`);
  sdf.clearOwner("bunker");
  assert.equal(sdf.sampleEnclosureAt(0, 1.7, 14.0), 0);
  sdf.dispose();
});
