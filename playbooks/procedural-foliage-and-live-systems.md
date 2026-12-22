# Tornus Capability Playbook: Volumetric Foliage, Live State Persistence, Calibrated Crowd Minds & View Surfaces

Use this playbook (`tornus://playbooks/procedural-foliage-and-live-systems`) whenever building inhabited parks, forests, gardens, multi-turn stateful simulations, intelligent crowds, security monitors, planar mirrors, minimaps, or mobile-playable worlds in Tornus Mode 1 (`world`).

---

## 1. Volumetric Botanical Trees, Shrubs & Shader Pipeline Economy (`runtime.foliage` & `runtime.materials`)

Never build trees or bushes out of plain green cones or spheres ("lollipop trees"), and never compile a separate WebGPU `MeshPhysicalNodeMaterial` per tree or prop variant:

- **Use `runtime.foliage.createTree` and `runtime.foliage.createShrub`:**
  ```ts
  const oak = runtime.foliage.createTree({
    species: "oak", // "oak" | "birch" | "pine" | "fir" | "olive"
    height: 9.5,
    seed: 42,
    windStrength: 0.35,
  });
  oak.group.position.set(x, runtime.getTerrainHeight(x, z), z);
  scope.addObject(oak.group);
  scope.onCleanup(() => oak.dispose());

  const hedge = runtime.foliage.createShrub({
    species: "hedge", // "hedge" | "bush" | "mediterranean_shrub"
    size: [4.2, 1.2, 1.0],
    seed: 7,
  });
  hedge.group.position.set(hx, runtime.getTerrainHeight(hx, hz), hz);
  scope.addObject(hedge.group);
  scope.onCleanup(() => hedge.dispose());
  ```
- **Why it shades cleanly and runs at 60 FPS:** `runtime.foliage` rasterizes crisp twig-spray RGBA cards with `>= 40%` interior alpha coverage and zero clipped border tips, points canopy vertex normals radially outward from each crown lobe so Three.js `r188` GTAO and cascaded sun shadows shade the tree as a cohesive 3D volume, caps primary limbs with branch-following tip cards so bare woody sticks never poke out, bakes coarse `8×8×8` upper-hemisphere sky-visibility AO with chlorophyll green shift into vertex colors, and shares cached TSL node materials across all trees of the same leaf class (`"many shapes, few shaders"`).
- **3-Channel RGB Motif Masks & Physical Albedo Bounds (`runtime.materials`):**
  - Pack up to 3 procedural 2D `[0..1] -> [0..1]` wear/motif/ trim masks into one linear texture via `runtime.materials.bakeRgbMaskTexture({ size: 256, red, green, blue })` so custom TSL shaders read 3 masks in a single fetch.
  - Validate custom material physical plausibility via `runtime.materials.auditMaterial(mat, { surfaceClass: "asphalt" | "stone" | "brick" | "moss" | "wood" | "iron", wet, mesh })` so dark surfaces (asphalt `0.025..0.16` linear albedo, moss `0.03..0.14`) never blow out and large meshes never suffer `< 8 cm` UV micro-tiling.

---

## 2. HMR-Surviving Module State (`scope.useState`) & Local/LAN Co-Play (`scope.useSharedState`)

Module-local `let score = 0` variables reset whenever a follow-up edit hot-swaps a module. Keep live player progress, NPC coordinates, scores, and inventories persistent across live edits:

- **Single-browser HMR-persistent state (`scope.useState`):**
  ```ts
  const state = scope.useState("quest", {
    keysCollected: 0,
    doorUnlocked: false,
    npcX: 4.0,
    npcZ: -3.5,
  });
  ```
  Existing fields retain their live runtime values across hot-swaps, newly added fields in `initialDefaults` backfill automatically, **Undo** purges removed module state cleanly, and the user can reset to authored defaults anytime via the **Reset Live State** button (`runtime.resetModuleState()`).
- **Multi-tab / local-LAN shared room state (`scope.useSharedState`):**
  ```ts
  const shared = scope.useSharedState("beacon", { charge: 0, phase: "charging" });
  // Commutative += delta merges concurrent contributions across tabs/devices without overwriting:
  shared.add("charge", dt * 10);
  if (shared.state.charge >= 100 && shared.state.phase !== "open") {
    shared.set("phase", "open");
  }
  ```

---

## 3. Calibrated `SnapMind` Crowd & NPC Decisions (`scope.createSnapMind`)

When multiple guards, shoppers, or companions use SubQ Snap (`/v1/systemone`), taking `argmax` turns them into synchronized clones and polling inside `onUpdate` without jitter causes request bursts:

- **Wrap NPC cognition in `scope.createSnapMind`:**
  ```ts
  const mind = scope.createSnapMind({
    npcId: "courtyard_guard_1",
    persona: "Alert palace sentry patrolling the colonnade",
    choices: ["patrol_north", "inspect_fountain", "greet_visitor", "hold_watch"],
    intervalMs: 4200,
    jitterMs: 1800,
    selectionMode: "sample", // Samples calibrated probabilities instead of argmax clones!
  });

  scope.onUpdate((dt) => {
    const plan = mind.tick(dt, `Player is ${dist.toFixed(1)}m away near the fountain.`);
    // Drive real movement/pose actuators from `plan` every frame
  });
  ```
- **Register animated characters for non-visual feel verification:** Call `scope.registerCharacterFeel("guard_1", npc.group)` so `LIVE RUNTIME STATE` (`world.feel`) automatically flags frozen bind-pose sliding, stationary running-in-place, planted foot skating, or single-tick joint pops.

---

## 4. Declarative `ViewCamera` Surfaces, World Plates & Mobile-Ready Actions

- **Minimaps, security monitors & planar mirrors (`scope.createRenderSurface`):**
  ```ts
  const minimap = scope.createRenderSurface({
    mode: "minimap", // "minimap" | "monitor" | "mirror"
    orthoHalfExtent: 26,
    fps: 20,
    displayMesh: monitorScreenMesh, // Automatically sleeps at 0 GPU cost when off-screen!
  });
  monitorScreenMesh.material = minimap.material;
  ```
- **Diegetic world-anchored HTML plates (`scope.addWorldLabel`):**
  Use `const label = scope.addWorldLabel(npc.group, "Sentry · Patrol", { offset: [0, 2.15, 0], maxDistance: 42 })` instead of manual NDC projection so behind-camera clipping and depth fading work out of the box.
- **Desktop + Auto-Touch Unified Verb Registration (`scope.registerAction`) & Chrome Insets:**
  Register key verbs via `scope.registerAction({ id: "interact", key: "KeyE", label: "INTERACT", slot: 1, onTrigger: () => ... })` so desktop keyboards and mobile/tablet touch chips fire the same handler, and keep custom fixed HUD panels clear of `var(--tornus-chrome-top-inset, 68px)` and `var(--tornus-chrome-bottom-inset, 130px)`.
