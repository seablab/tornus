# Tornus Capability Playbook: Interactive Spaces, Articulated Props & Spatial Room Acoustics

> **Attribution & License Notice:** Core interaction mechanics and acoustic transmission models in this playbook are adapted for Tornus (`TornusRuntime` / `THREE.WebGPURenderer`) from **AHA-3D** ([`KevinXu02/aha-3d`](https://github.com/KevinXu02/aha-3d), `.agents/skills/aha3d-showcase-interaction` and `.agents/skills/aha3d-showcase-sound`), **Copyright 2026 Congrong Xu**, licensed under the **Apache License, Version 2.0** (`http://www.apache.org/licenses/LICENSE-2.0`).

Use this playbook (`tornus://playbooks/interactive-spaces-and-foley`) whenever building or upgrading inhabited 3D interiors, architectural walkthroughs, museums, cockpits, workshops, or historic buildings in Tornus Mode 1 (`world`) or wrapped 3D apps (`wrap`) so rooms feel physically tactile and acoustically alive rather than static museum dioramas.

---

## 1. Drag-Guarded Reach Raycasting & Throttled Hover (`20 Hz` Zero-Idle Cost)

Never raycast complex `glTF` furniture every frame and never fire prop clicks at the end of a camera drag-look gesture:

- **Cap Interaction Reach (`3.0 m`):** Set `raycaster.far = 3.0` so players cannot toggle switches or open cabinets across a courtyard or hallway.
- **Matrix-Gated `20 Hz` Hover Check:** Recompute crosshair/cursor hover affordances at most every `50 ms`, and **skip raycasting completely** when `camera.matrixWorld` has not changed since the last check and no articulated prop is currently moving:
  ```ts
  const lastCamMatrix = new THREE.Matrix4();
  let lastHoverAt = -Infinity;
  let propsDirty = true;

  function isHoverDue(camera: THREE.Camera, nowMs: number): boolean {
    if (nowMs - lastHoverAt < 50) return false;
    if (!propsDirty && lastCamMatrix.equals(camera.matrixWorld)) return false;
    lastHoverAt = nowMs;
    propsDirty = false;
    lastCamMatrix.copy(camera.matrixWorld);
    return true;
  }
  ```
- **Click-vs-Look Drag Guard (`5 px`):** Track `{ x, y, dx: 0, dy: 0 }` on `scope.onPointerDown` (`e.button === 0`), accumulate `movementX/Y` on `scope.onPointerMove`, and cancel if `Math.max(Math.hypot(dx, dy), Math.hypot(e.clientX - x, e.clientY - y)) > 5`. On `scope.onPointerUp`, raycast along `runtime.getAimRay()` when `runtime.isPointerLocked()` is true, or `runtime.screenToWorldRay(e.clientX, e.clientY)` when unlocked.

---

## 2. Analytical Critically-Damped Hinges, Drawers, Switches & Motors

Never animate doors, cabinets, drawers, or wall switches with linear `lerp` or fixed-duration tweens that snap when clicked mid-swing:

- **World-Pivot Reparenting:** Create a `const pivotGroup = scope.addObject(new THREE.Group())`, set `pivotGroup.position.set(px, py, pz)` to the world hinge/slide origin, and call `pivotGroup.attach(movingPartMesh)` so world transforms stay exact without custom Blender pivot authoring. Restore original parentage in `scope.onCleanup` when wrapping pre-existing scene meshes.
- **Exact Analytical Critically-Damped Spring ($\omega = 9\text{ rad/s}$):** Store normalized `value` (`0..1`), `velocity`, and binary/fractional `target` (`0..1`). Clicking mid-swing simply flips `state.target = 1 - state.target`, preserving momentum and reversing smoothly with zero overshoot:
  ```ts
  const w = prop.frequency ?? 9; // rad/s (use 14–18 for crisp rocker switches, 7–9 for heavy doors)
  const e = Math.exp(-w * dt);
  const offset = state.value - state.target;
  const b = state.velocity + w * offset;
  const prev = state.value;

  state.value = THREE.MathUtils.clamp(state.target + (offset + b * dt) * e, 0, 1);
  state.velocity = (state.velocity - w * b * dt) * e;
  if (Math.abs(state.value - state.target) + Math.abs(state.velocity) < 1e-4) {
    state.value = state.target;
    state.velocity = 0;
  }
  // Normalized acoustic/visual aperture (0 closed -> 1 at >= 90 deg)
  state.open = Math.sin(Math.min(Math.PI / 2, Math.abs(state.value * (prop.angle ?? Math.PI / 2))));

  if (Math.abs(prev - state.value) > 1e-7) {
    if (prop.displacement) {
      pivotGroup.position.copy(prop.pivot).addScaledVector(prop.displacement, state.value);
    } else {
      pivotGroup.setRotationFromAxisAngle(prop.axis, state.value * prop.angle);
    }
    propsDirty = true;
    if (state.velocity === 0 && prev !== state.target) playFoley("latch_stop", pivotGroup);
  }
  ```
- **3-Event Foley Lifecycle:** Trigger `openClip` on activation toward `1`, `closeClip` on reversal toward `0`, and `stopClip` (latch click / cabinet thud) on the exact frame `velocity` settles to `0`.
- **Damped Motors & Turntables:** For fans, tape reels, or machinery, damp angular speed via `vel = THREE.MathUtils.damp(vel, target * maxSpeed, target ? 3 : 1.5, dt)`, advance angle `value += vel * dt`, and modulate a looped motor voice's `playbackRate` (`0.4 + 0.6 * normSpeed`) and gain (`0.45 * normSpeed`).

---

## 3. Smoothstep Seating Transfers, Door-Sweep Clearance & Seated Yaw Clamp

Let players sit on sofas, benches, cockpit seats, or study chairs (`eye` `0.55–0.65 m` above the cushion surface, oriented toward the room's focal view; `exitPos` at standing eye height `1.65–1.70 m` on clear floor):

- **Door-Sweep Safety Check:** Before initiating a sit or stand transfer between `from` and `to`, project every door `pivot` onto the 2D XZ transfer segment and verify clearance exceeds `Math.hypot(leafX, leafZ) + playerRadius` (`0.18 m`) so an opening door leaf never traps the camera.
- **`0.65 s` Smoothstep Arc via `runtime.setCameraOverride(scope.id)`:**
  - Claim camera control with `runtime.setCameraOverride(scope.id)` (and **always** register `scope.onCleanup(() => runtime.setCameraOverride(null))` so Undo/HMR never strands the player!).
  - Advance `t = Math.min(1, t + dt / 0.65)` with `k = THREE.MathUtils.smoothstep(t, 0, 1)`, lerping `runtime.camera.position.lerpVectors(fromPos, toPos, k)` and shortest-arc yaw `startYaw + Math.atan2(Math.sin(targetYaw - startYaw), Math.cos(targetYaw - startYaw)) * k`.
- **Seated Head-Turn Clamp & Natural Exit:** While seated, suppress walk head-bob and clamp yaw to `seat.yaw ± 1.35 rad` (`±77°`, preventing unnatural 360° neck spin). Pressing `Space` or any `WASD` movement key plays `standClip`, runs the `0.65 s` reverse transfer to `exitPos`, calls `runtime.setPlayerPosition(exitPos.x, exitFloorY, exitPos.z, yaw, pitch)`, and releases `runtime.setCameraOverride(null)`.

---

## 4. Web Audio 3D HRTF Graph, Zero-Asset Room Convolver & BFS Door Occlusion

Tornus's `runtime.audio` provides quick global UI synths and TTS speech; for inhabited 3D rooms, build a scoped Web Audio spatial graph (unlocked on first user gesture and closed cleanly in `scope.onCleanup`):

### A. Zero-Asset Procedural Stereo Room Impulse Responses (`ConvolverNode`)
Synthesize realistic stereo room reverb in memory with zero external `.wav` downloads (`-60 dB` exponential decay `-6.908`):
```ts
function createProceduralIR(ctx: AudioContext, rt60Seconds: number): AudioBuffer {
  const length = Math.ceil(ctx.sampleRate * rt60Seconds);
  const ir = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp((-6.908 * i) / length);
    }
  }
  return ir;
}
```
- **Contact Reverb Bus (`rt60 = 0.30 s`):** Route through a `4500 Hz` lowpass `BiquadFilterNode` into `ConvolverNode`. Use wet send `[0.08, 0.11]` (`[footsteps, props]`) in furnished rooms and `[0.14, 0.15]` in stone halls or bare corridors.
- **Music & Instrument Reverb Bus (`rt60 = 1.05 s`):** Route through an `18 ms` pre-delay (`DelayNode`) and `-3 dB @ 3800 Hz` `highshelf` warmth filter into a second `ConvolverNode`.

### B. Breadth-First Door-Portal Acoustic Occlusion (`paths()`)
Connect rooms across shared doors using each door's live aperture `open` (`0..1`). Run a tiny BFS from the listener's active room whenever the listener crosses a doorway or a door swings:
- **Same room (`hops === 0`):** `gain = 1.0`, `lowpass = 18000 - 6000 * far`, `highpass = 32 + 38 * far`, where `far = THREE.MathUtils.clamp((dist - 1.0) / 4.5, 0, 1)`.
- **Adjacent room (`hops === 1`):** `through = door.open`, `gain = 0.30 + 0.38 * through`, `lowpass = 900 + 3300 * through` (muffles to `900 Hz` when shut, opens smoothly to `4200 Hz` as the door swings!), `highpass = 65 + 10 * far + 10 * (1 - through)`.
- **Multi-room (`hops >= 2`):** `through = 0.2 * (prev.through + door.open) + 0.6 * prev.through * door.open`, `gain = (0.18 + 0.24 * through) * Math.pow(0.6, hops - 2)`, `lowpass = 520 + 1080 * through`.
- **Per-Voice Chain:** `source -> highpass -> lowpass -> levelGain -> PannerNode (panningModel: "HRTF", distanceModel: "inverse", refDistance: 1.1, rolloffFactor: 1.3)`. Smooth every parameter update via `param.setTargetAtTime(target, ctx.currentTime, 0.08)` so door swings never click or zipper, and sync `ctx.listener` (`positionX/Y/Z`, `forwardX/Y/Z`, `upX/Y/Z`) from `runtime.camera` every frame.

---

## 5. Stride-Accumulated Surface Footsteps, Window Portals & Playable Instruments

- **Stride-Accumulated Footsteps (`0.64 m`, Never Timer-Based):** Sample horizontal movement `d = Math.hypot(pos.x - prevX, pos.z - prevZ)` from `runtime.getPlayerSnapshot()`. Accumulate `groundDist += d` and fire a footstep only when `groundDist >= 0.64` (`groundDist %= 0.64`) — pushing against a wall produces zero steps, and step cadence naturally tracks walk/sprint speed and camera head-bob `0.016 * bob * Math.sin(2 * Math.PI * strideTotal / 0.64)`.
  - Test 2D XZ floor polygons (`hard` wood/stone/slate: `220 Hz` body filter, gain `0.145` vs. `soft` rug/grass/carpet: `170 Hz`, gain `0.095`), cycle non-repeating takes (`if (idx === lastIdx) idx = (idx + 1) % count`), and jitter `playbackRate` by `0.96 + 0.08 * Math.random()`.
  - When no audio files are bundled, synthesize crisp procedural footsteps in Web Audio (short `25–45 ms` bandpass/lowpass noise burst + subtle `90–140 Hz` sine thump) routed into the exact same HRTF + Contact Convolver bus.
- **Window Acoustic Portals:** Place looped HRTF sources at window centers (`1050 Hz` glass-filtered lowpass) crossfading daytime and nighttime exterior ambience against the room's time-of-day state `night` (`0..1`), with randomized `9–18 s` outdoor accents (birds, wind gusts, harbor gulls) injected upstream of the glass filter.
- **Playable In-World Instruments (Pianos, Synths, Bells):** Map individual key/string meshes to MIDI notes with `velocity` (`0..1`): scale lowpass brightness as `THREE.MathUtils.lerp(1800, 14000, Math.pow(velocity, 1.5))`, gain as `0.89 * Math.pow(velocity, 1.3)`, add a warm body resonance filter (`peaking`, `235 Hz`, `Q = 0.76`, `+1.65 dB`), cap polyphony at `16` voices (`7 ms` steal fade on oldest voice), and scale release decay from `0.24 s` (low bass) to `0.09 s` (high treble).

---

## 6. Non-Destructive In-World Prop Inspection & Easter Eggs (`WebGPURenderer`-Safe)

Keep collectibles, historical artifacts, manuscripts, and Easter eggs discoverable in-world rather than listing them in the top-left controls tray:

- **Never Mutate `WebGLRenderer` Viewport/Shadow State Directly:** Tornus Mode 1 renders through `THREE.WebGPURenderer` + Multi-Render-Target `PostProcessing`. Instead of hijacking raw renderer viewports mid-frame:
  1. Build a frosted-glass inspection HUD card via `scope.addOverlay(card)` inside Tornus's safe zone (`top: 72px; right: 16px` or centered above `bottom: 140px`), exiting pointer lock while open.
  2. Either mount an isolated studio rig offset cleanly from the room (or on a dedicated camera layer via `scope.setActiveCamera(inspectCamera)`) illuminated by a 3-point studio setup (`key` warm `0xfff3df @ 2.2`, `rim` cool `0xdae8ff @ 1.1`, `fill` `0xf2f0eb @ 0.5`), **cloning only lightweight `THREE.Mesh` wrappers** that share the prop's existing `geometry` and cloned `material` normalized by `1 / Math.max(boundingSphere.radius, 1e-4)`.
  3. On close (`Escape` or button) or `scope.onCleanup`, dispose only the cloned inspection materials, restore the player camera, and leave the original prop's world transform, `SDF` volume shape, and room lighting 100% untouched.

---

## 7. Speed-of-Sound Shockwave Arrival, Submerged `< 700 Hz` Muffling & `AudioWorklet` Beds

*(Adapted from [`Zicore/swash`](https://github.com/Zicore/swash), `docs/notes/audio.md`, MIT License — Copyright (c) 2026 Zicore.)*

- **Distant Impacts Arrive at the Speed of Sound (`runtime.audio.playDistantImpact`):**
  For lightning, artillery, asteroid airbursts, rockfalls, or distant demolitions (`distanceMeters > 40`), never fire the boom on the same frame as the visual flash. Call:
  ```ts
  const acoustic = runtime.audio.playDistantImpact({
    distanceMeters: runtime.camera.position.distanceTo(blastOrigin),
    strength: 0.92,
    occluded: behindRidge,
  });
  // `acoustic.arrivalDelaySec` = distance / 343.2 s in air (or / 1482.0 s underwater!)
  ```
- **Continuous Off-Thread Environmental Beds (`runtime.audio.startEnvironmentalBed`):**
  Start zero-sample stereo `AudioWorklet` surf, wind, or underwater pressure beds off the main thread (`128`-sample DSP blocks) and always clean them up on hot-swap/Undo:
  ```ts
  const stopSurf = runtime.audio.startEnvironmentalBed("surf", { intensity: 0.85 });
  scope.onCleanup(() => stopSurf());
  ```
  `TornusCore` automatically syncs `runtime.audio.setUnderwater(runtime.graphics.isUnderwater())` every frame: diving below a registered water volume drops the master bus and environmental beds below `~650 Hz` (`> 13 dB/octave` high-frequency extinction, `-10.5 dB` level drop, and near-mono `~0.96` stereo coherence) and opens back up smoothly on surfacing.
