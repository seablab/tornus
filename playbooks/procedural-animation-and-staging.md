# Tornus Capability Playbook: Procedural Animation, Rigid Kinematics, Staging & Contact Foley

> **Attribution & License Notice:** Kinematic bone-drift verification, attention-lead sequencing, screen-space motion auditing, part-local weathered enamel surface laws, scalar track regression checks, and contact-coupled procedural foley in this playbook and `runtime.kinematics` / `runtime.materials.createWeatheredEnamelMaterial` are adapted for Tornus (`TornusRuntime` / `THREE.WebGPURenderer` + `three/tsl`) from **C++ 3D Styles** ([`petergpt/cpp-3d-styles`](https://github.com/petergpt/cpp-3d-styles), `skills/code-to-video-cpp/references/{motion,performance,photography,sound}.md`, `scripts/{check_bones.cpp,compare_tracks.py}`, and `examples/wet-enamel/enamel.hpp`), **Copyright (c) 2026 petergpt and contributors**, licensed under the **MIT License**.

Use this playbook (`tornus://playbooks/procedural-animation-and-staging`) whenever animating articulated characters, hands, mechanical linkages, vehicles, shutter/iris assemblies, floating vessels, or staged camera sequences in Tornus Mode 1 (`world`) or wrapped `three/webgpu` apps.

---

## 1. Rotation-First Joint Chains & Zero-Stretch Bone-Drift Gate (`scope.registerBoneChain`)

Linearly interpolating 3D joint positions (`lerp(poseA[i], poseB[i], t)`) shrinks chords mid-swing and stretches rigid bones (in one pinch study, an endpoint-lerped thumb phalanx stretched from `24.67 mm` to `41.86 mm`, `+69.7%`).

- **Always solve joint rotations first, then preserve fixed link lengths:** Drive limbs, fingers, pistons, cranes, and suspension arms through hierarchical `THREE.Group` pivots (`joint.quaternion.slerpQuaternions(...)` or hinge Euler angles on a stable bend plane) or reconstruct world joint coordinates via `runtime.kinematics.solveRigidChainPositions(rootPos, linkDirections, linkLengths)`.
- **Register every custom articulated linkage with Layer-1 `scope.registerBoneChain`:**
  ```ts
  scope.registerBoneChain("crane_arm", [shoulderPivot, elbowPivot, wristPivot, clawTip], {
    maxDriftPct: 1.0, // Default 1.0% tolerance (auto-sampled post-update, auto-cleaned on Undo/HMR)
  });
  ```
  Layer-1 samples world-space link lengths automatically after `scope.onUpdate` and surfaces any `> 1%` bone-stretching bug directly in `LIVE RUNTIME STATE` (`world.kinematics` & `world.warnings`). For offline sub-frame checks (including fractional exposure times), call `runtime.kinematics.auditBoneChain(samples, { maxDriftPct: 1.0 })`.

---

## 2. Attention Sequencing, Contact Weight & Non-Uniform Grasp

Avoid simultaneous robotic turns and uniform sine-wave phase delays across limbs or fingers:

- **Gaze Leads Head, Head Leads Torso (`runtime.kinematics.stepAttentionLeadChain`):** When an NPC, operator, turret crewman, or creature shifts attention to a new target, eyes move first (~`0.05–0.10 s`), head follows (~`0.18–0.30 s`), and torso/coat follows last (~`0.35–0.55 s`):
  ```ts
  let attn = {
    gazeAngle: 0, gazeVelocity: 0,
    headAngle: 0, headVelocity: 0,
    torsoAngle: 0, torsoVelocity: 0,
  };
  scope.onUpdate((dt) => {
    attn = runtime.kinematics.stepAttentionLeadChain(attn, targetYaw, dt, {
      gazeOmega: 28,
      headOmega: 10.5,
      torsoOmega: 4.2,
      headFollowRatio: 0.9,
      torsoFollowRatio: 0.45,
    });
    torsoGroup.rotation.y = attn.torsoAngle;
    headGroup.rotation.y = attn.headAngle - attn.torsoAngle;
    eyeRig.rotation.y = attn.gazeAngle - attn.headAngle;
  });
  ```
- **Plant, Compression, Hold & Recoil:** Separate contact phases explicitly:
  1. *Plant / Strike:* Lock the supporting foot, wheel, or hand pad in world space so contact never skates.
  2. *Sink / Compression (`0.08–0.15 s`):* Drop pelvis or suspension slightly as weight transfers onto the contact.
  3. *Loaded Carry:* Hold contact firm through the working stroke before release.
  4. *Release & Recoil:* Unload support *before* lifting the toe or opening the grip.
- **Role-Differentiated Finger & Claw Grasps:** Never curl all fingers with identical delayed sine waves. Assign distinct mechanical roles: one digit searches/leads, two digits brace opposing faces of the prop in the prop's local thickness, and the thumb or locking pawl closes last to secure load.

---

## 3. Part-Local Procedural Wear, Scratches & Water Beads (`createWeatheredEnamelMaterial`)

Sampling world-space noise (`positionWorld`) on a moving shutter blade, door, vehicle door, rotating turret, or brass instrument makes scratches, paint chips, and water droplets swim across the moving metal like a projector.

- **Lock surface detail to part-local coordinates (`positionLocal`), rotate normals to camera view space (`transformNormalToView`):** Use Layer-1 `runtime.materials.createWeatheredEnamelMaterial` with a distinct integer `partSeed` per moving piece so each blade/panel gets unique wear that rides the part while specular highlights stay anchored to the world lights:
  ```ts
  for (let i = 0; i < bladeCount; i++) {
    const bladeMat = runtime.materials.createWeatheredEnamelMaterial({
      baseColor: "#0a2a46",   // Painted enamel coat
      primerColor: "#1d2226", // Exposed dark primer along scratch lips
      metalColor: "#8f6230",  // Bare brass / steel core in deep scores
      partSeed: i + 1,        // Unique deterministic scratch & droplet layout per blade!
      scale: 1.0,             // Physical meter calibration (1.0 = 10 cm enamel unit)
      wear: 0.65,
      droplets: 0.55,
    });
    const blade = new THREE.Mesh(bladeGeo, bladeMat);
    rotorGroup.add(blade);
  }
  ```
- **Custom TSL Local-Wear Rule:** Whenever authoring custom `MeshPhysicalNodeMaterial` shaders for moving parts, sample procedural scratches/grain from `positionLocal` (never `positionWorld` or `time`), construct the perturbed normal in object-local tangent space around `normalGeometry`, and assign `material.normalNode = transformNormalToView(normalize(localNormal))` so `modelViewMatrix` rotates surface bevels accurately in both real-time `WebGPURenderer` and `Alt+R` `256 spp` `WebGPUPathTracer`.

---

## 4. Camera Staging, Screen-Space Motion Audit & Wet Reflection Optics

- **Audit Moving Subjects in Both World Space and Screen Space (`auditScreenMotionTrack`):** A smoothly eased camera pan combined with a smoothly eased subject turn can add up to a jarring single-frame jump on screen, or let the subject drift out of the frame. Verify staged moves or flythroughs with `runtime.kinematics.auditScreenMotionTrack(samples, { maxJumpRatio: 3.2 })`.
- **Separate Camera Distance from Field of View:** Holding subject height constant on screen while backing the camera away and narrowing `camera.fov` compresses background pillars/mountains and shifts point-of-view intimacy; moving close with wider `fov` expands depth and exaggerates fore-shortened reaches. Choose camera distance for geography first, then set `fov`.
- **Wet Asphalt & Puddle Reflection Staging (Recipe `#503`):** Pair low night/twilight cameras (`0.5–1.4 m` above wet ground) with `runtime.graphics.setPreset("twilight")` and either `runtime.materials.createPouredConcreteMaterial({ puddles: 0.55, weathering: 0.6 })` (physical Fresnel `SSRNode` stretching headlamps vertically in proportion to puddle roughness while breaking glow cleanly over dry painted markings) or `runtime.materials.createPhysicalWaterMaterial` for standing water sheets.

---

## 5. Contact-Coupled Procedural Foley (`runtime.audio.playContactFoley`)

Repeating the exact same sound trigger on every push, footstep, or gear stroke sounds like a motor. Drive audio directly from the moving contact's physical state:

- **Couple Foley to Approach Speed, Normal Pressure, Tangential Slip & Stroke Index:**
  ```ts
  let stroke = 0;
  // On heel / latch / blade contact:
  runtime.audio.playContactFoley({
    material: "metal",        // "metal" | "stone" | "wood" | "wet_asphalt" | "cloth_foliage"
    phase: "strike",          // "strike" | "loaded_damping" | "slip" | "release"
    approachSpeed: impactVel, // m/s normal impact speed
    pressure: normalLoad,     // 0..1 sustained normal load
    tangentialSlip: slipVel,  // m/s scraping/scuff velocity
    distanceMeters: camDist,  // Attenuates level & air absorption with range
    occluded: behindWall,     // Applies physical low-pass obstruction muffling
    strokeIndex: stroke++,    // Deterministic micro-variation so consecutive strokes never sound robotic
  });
  ```
- **Preserve Acoustic Room for Decisions:** Separate the four physical events of a contact (`strike` -> `loaded_damping` -> `slip` -> `release`), attenuate distant wash, and leave brief quiet air around a pivotal mechanical click or character hesitation instead of filling pauses with constant noise.

---

## 6. Matched Negative Controls & Scalar Track Revisions (`compareMotionTracks`)

- **Matched Ablation Control:** When testing a new mechanical linkage, secondary cloth/chain response, or wet reflection setup, compare against a matched bypass toggle (e.g., rigid skirt vs. crank-coupled pleats, dry tarmac vs. standing puddles under identical lights and framing) so you verify the mechanism actually reads in motion.
- **Inspect Worst-Frame & Adjacent-Step Regressions, Never Median Alone:** When refining keyframed or procedural motion tracks against target timings/contacts, pass `{ shot, frame, feature, target, before, after }` observations (`null` for occluded/unverified frames) to `runtime.kinematics.compareMotionTracks(rows)` and check `after.p90Abs`, `after.worstStepEnding`, and `largestRegression` — an animation pass that lowers median error while breaking a single contact seal frame still breaks the illusion.
