import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createHostAdapter, type HostAdapter } from "./adapter";
import type { AssetBridge, AssetKind, AssetSearchHit } from "./assetBridge";
import { KvCacheFabric, type CacheFabricStatus } from "./cacheFabric";
import type { TornusConfig } from "./config";
import type { HudThemeStore, TornusHudTheme } from "./hudTheme";
import { IntentExpander, shouldExpandIntent, type SpecStage } from "./intentExpander";
import type { KnowledgePipeline } from "./knowledgePipeline";
import { resolveAppCapabilities, type MalleabilityTier, type TornusCapabilities } from "./manifest";
import type { PackedContext } from "./packer";
import {
  applyMutationPlan,
  mergeSurgicalRepairPlan,
  parseMutationPlan,
  revertBackups,
  type FileBackup,
  type ParsedMutationPlan,
  type PatchPolicy,
} from "./patcher";
import {
  formatGroundingForExecutor,
  formatGroundingForExpander,
  PreBuildGrounder,
  type FidelityProfile,
  type PreBuildGroundingBundle,
  type SceneIntent,
} from "./preBuildGrounding";
import {
  SavantApiError,
  SavantClient,
  type ChatMessage,
  type SavantUsage,
} from "./savantClient";
import {
  SNAP_CASCADE_CONFIDENCE_THRESHOLD,
  type SnapRouteDecision,
  type SnapRouter,
} from "./snapRouter";
import type { SpecialistBrain, SpecialistStatus } from "./specialist";

export interface MutationTurnRecord {
  id: number;
  timestamp: string;
  instruction: string;
  summary: string;
  spokenReply: string;
  filesChanged: string[];
  diffs: Array<{ path: string; op: string; preview: string }>;
  usage: SavantUsage;
  ttftMs: number | null;
  firstContentMs: number | null;
  elapsedMs: number;
  selfRepaired: boolean;
  autoHealed?: boolean;
  lookDevPass?: boolean;
  hudThemeChanged?: boolean;
  snapRoute?: SnapRouteDecision;
  specExpanded?: { title: string; brief: string; totalStages?: number; elapsedMs: number; usd: number };
  stageInfo?: { planTitle: string; stageIndex: number; totalStages: number; stageTitle: string };
  specialistConsulted?: { bankId?: string; label: string; elapsedMs: number; cachePct: number; usd: number };
  grounding?: {
    sceneIntent: SceneIntent;
    sceneIntentReason: string;
    referenceTitles: string[];
    assetNames: string[];
    elapsedMs: number;
    usd: number;
  };
  attempts: number;
  backups: FileBackup[];
  messageCountAdded: number;
}

export type GuardrailsMode = "auto" | "relaxed";

export interface SessionStatus {
  mode: "world" | "wrap";
  rootDir: string;
  malleablePrefix: string;
  manifestName: string | null;
  activeTier: MalleabilityTier;
  guardrails: GuardrailsMode;
  fidelityProfile?: FidelityProfile;
  autoSpec: boolean;
  adapterKind: HostAdapter["kind"];
  primed: boolean;
  busy: boolean;
  model: string;
  snapModel: string;
  prefixHash: string;
  totalFiles: number;
  totalBytes: number;
  estContextTokens: number;
  lastMeasuredPromptTokens: number;
  lastCachePct: number;
  lastCacheTouchAt: number | null;
  cacheTtlMs: number;
  autoKeepWarm: boolean;
  lastPrimeMs: number | null;
  combinedContextTokens: number;
  /** Real live hot tokens across Brain A + currently warm SPxF prefix banks (equals Brain A when SPxF is off). */
  hotContextTokens: number;
  specialist: SpecialistStatus | null;
  fabric: CacheFabricStatus | null;
  snapTotalCalls: number;
  lastSnapRoute: SnapRouteDecision | null;
  hudTheme: TornusHudTheme | null;
  totalMutations: number;
  unsavedMutations: number;
  lastCheckpointSha: string | null;
  totalUsd: number;
  avgWarmMs: number;
  layers: PackedContext["layers"];
  excludedStats: PackedContext["excludedStats"];
  history: Array<Omit<MutationTurnRecord, "backups">>;
}

export type StreamEvent =
  | { type: "phase"; phase: string; message: string; estimatedMs: number; estimatedMinMs?: number; estimatedMaxMs?: number; bankId?: string }
  | { type: "snap_route"; route: SnapRouteDecision }
  | { type: "grounding"; grounding: PreBuildGroundingBundle }
  | { type: "spec_expanded"; title: string; brief: string; totalStages?: number; elapsedMs: number; usd: number }
  | {
      type: "plan";
      title: string;
      totalStages: number;
      stages: Array<{ index: number; title: string; goal: string }>;
    }
  | { type: "stage_start"; stageIndex: number; totalStages: number; title: string; goal: string }
  | {
      type: "stage_done";
      stageIndex: number;
      totalStages: number;
      title: string;
      record: Omit<MutationTurnRecord, "backups">;
      status: SessionStatus;
    }
  | { type: "hud_theme"; theme: TornusHudTheme }
  | { type: "reasoning"; text: string; elapsedMs: number }
  | { type: "reasoning_progress"; tokens: number; elapsedMs: number }
  | { type: "content"; chars: number; elapsedMs: number }
  | { type: "retry"; attempt: number; reason: string; waitMs: number }
  | { type: "repair"; error: string }
  | { type: "done"; record: Omit<MutationTurnRecord, "backups">; status: SessionStatus }
  | { type: "error"; message: string };

function formatCompactTok(tokens: number): string {
  if (tokens >= 100_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  return `${Math.max(1, Math.round(tokens / 1_000))}K`;
}

function buildSystemPrompt(ctx: PackedContext): string {
  if (ctx.mode === "world") {
    return [
      "You are Tornus, a live 3D world-shaping engine operating directly over the complete Three.js + Cannon-es + Tone.js + Tornus Runtime codebase loaded in Turn 1.",
      "",
      "CRITICAL CONTRACT — READ CAREFULLY:",
      "1. Emit ONLY the zero-escaping Tornus patch format below (no markdown fences, no extra prose):",
      "   SUMMARY: <1-line technical summary>",
      "   SPOKEN: <1-sentence friendly reply to the user>",
      "   <<<CREATE world/src/modules/<camelCaseName>.ts>>>",
      "   <clean, unescaped TypeScript file>",
      "   <<<END>>>",
      "   Or for editing/deleting an existing file:",
      "   <<<REPLACE world/src/modules/<existing>.ts>>>",
      "   <exact existing lines>",
      "   <<<WITH>>>",
      "   <replacement lines>",
      "   <<<END>>>",
      "   <<<DELETE world/src/modules/<existing>.ts>>>",
      "   - For new files or small files under ~180 lines, emit one clean `<<<CREATE world/src/modules/<name>.ts>>>` block. For targeted changes (< 35% modified) to an existing file over ~180 lines, prefer surgical `<<<REPLACE world/src/modules/<existing>.ts>>>...<<<WITH>>>...<<<END>>>` blocks with exact verbatim anchors instead of re-emitting the entire file (saves 40–80s of output streaming). When adding a substantial new subsystem on top of a large existing module (> 450 lines), you may also expose clean hooks via `runtime.shared.set(...)` and add a crisp companion module (`world/src/modules/<subFeature>.ts`) instead of rewriting 800+ unchanged lines!",
      "2. STRICT MODULE ARCHITECTURE & MANAGED LAYER-1 PRIMITIVES:",
      "   - Put new features, trees, skies, robots, physics props, NPCs, or mini-games in clean new files under `world/src/modules/<featureName>.ts` so Vite HMR hot-swaps them live WITHOUT resetting the player's camera or existing objects! When refining or upgrading an existing feature (e.g., redesigning a spaceship cockpit or tweaking a robot), edit that feature's owning module directly (or compose via `runtime.shared` + `scope.onEvent('module_swapped', ...)`).",
      "   - Edit `world/src/modules/lighting.ts` or `world/src/modules/environment.ts` ONLY when modifying the existing sky, sun, fog, or courtyard pillars.",
      "   - Full-scene replacement & 2D/genre engine takeovers: when asked to recreate a distinct level, real-world landmark, or full environment (or whenever a `FULL-SCENE REPLACEMENT DIRECTIVE` is present), call `scope.replaceStarterScene({ hideCourtyard: true, hideMeadow: true, hideSky: <true if replacing sky>, spawn: [x, y, z], lookAt: [lx, ly, lz], walkRadius: 240, getTerrainHeight: (x, z) => groundY })` at the start of `mount()`. When asked to convert the entire experience into a pure 2D game/engine (e.g., authentic 2D isometric Fallout 2 / Jagged Alliance 2 / Monkey Island canvas engine, top-down 2D RPG, or side-scroller — NOT 3D models!), pass `{ hideCourtyard: true, hideMeadow: true, hideSky: true, suspendOtherModules: true, hideWebGLCanvas: true }` and mount ONE full-viewport 2D `<canvas>` via `scope.addOverlay(canvas)` (`position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: auto; z-index: 1`) so ALL prior 3D modules, 3D NPCs, old HUD bars, and the WebGL canvas are cleanly suspended & hidden with ZERO duplicates — and restored 100% automatically on 1-click Undo! VIEWPORT-PROPORTIONAL 2D FRAMING & PLAYER AGENCY: When projecting a 3D world or landmark ring onto a 2D/isometric canvas, derive tile/camera scale dynamically from `Math.min(cssW, cssH)` so the entire active arena and perimeter landmarks (such as a ring of pillars or courtyard walls) fit comfortably inside the viewport rather than hardcoding zoomed-in pixel constants that clip landmarks off-screen; and NEVER apply autonomous NPC wander loops to the player-controlled avatar. CRITICAL SINGLE-VIEWPORT RENDER RULE: if Stage 1 creates a full-viewport 2D `<canvas>` module, later stages adding characters, sprites, dialogue, or props MUST either edit THAT SAME module directly (via surgical `<<<REPLACE>>>`) OR register into an explicit canvas draw hook on `runtime.shared` (AND pass `keepModules: ['<companion>']` into `replaceStarterScene`) so every entity is VISIBLY painted onto the active 2D canvas — NEVER leave an entity as audio/data-only! For any framed 2D `<canvas>` viewport, ALWAYS draw outer background/chrome panels BEFORE blitting the inner viewport (never fill an opaque frame rectangle over the viewport!), and keep any pre-painted static background on a separate offscreen canvas from the cleared composite buffer. Whenever you replace an earlier custom module with a newer one, emit `<<<DELETE world/src/modules/<old>.ts>>>` instead of piling conflicting modules on top of each other.",
      "   - Every module in `world/src/modules/*.ts` MUST `export default` a `WorldModule` object with `{ name: string, order?: number, mount(runtime: TornusRuntime, scope: ModuleScope) }`.",
      "   - ALWAYS register per-frame animation/simulation inside `mount()` via `scope.onUpdate((dt, elapsed) => { ... })` rather than a separate sibling `update()` method — this keeps all local state, meshes, input sets, and HUD elements in ONE clean closure, eliminates out-of-scope errors, and auto-cleans on hot-swap!",
      "   - ALWAYS use Layer-1 managed `scope` primitives (auto-cleaned on HMR swap/Undo, Shadow-DOM prompt-safe, zero leaks!): `scope.addObject(...)` (max 120 top-level objects/module — group sub-parts inside a `THREE.Group`), `scope.addBody(body, mesh)` (max 64/module), `scope.useState(key, defaults)` (HMR-surviving live module state — preserves NPC coordinates, scores, and quest flags across live edits while backfilling new keys!), `scope.useSharedState(key, defaults)` (multi-tab/LAN synchronized state with `.set(k, v)` and commutative `.add(k, delta)`), `scope.setInterval(fn, ms)` / `scope.setTimeout(fn, ms)` (min 50ms, max 8/module), `scope.addControl(...)` (top-left tray), `scope.addOverlay(el)` (for custom HUDs, minimaps, selection boxes, modals — NEVER raw `document.body.appendChild`!), `scope.addWorldLabel(target, textOrEl, opts)` (GPU-composited diegetic 3D world plate with automatic behind-camera clipping and depth fade), `scope.createRenderSurface({ mode: 'minimap' | 'monitor' | 'mirror', displayMesh, fps })` (frustum-sleeping offscreen `ViewCamera` textures), `scope.registerAction({ id, key, label, slot, onTrigger })` (unified desktop hotkey + mobile touch chip), `scope.isKeyDown(code)` / `scope.onKeyDown(fn)` / `scope.onKeyUp(fn)` (NEVER raw `window.addEventListener('keydown')` — Layer 1 automatically blocks key leaks while typing in Tornus's Shadow-DOM prompt bar!), `scope.onPointerDown/Move/Up(fn)`, `scope.onWheel(fn)`, `scope.onContextMenu(fn)` (auto-prevents browser right-click menu!), `scope.onClickObject(...)` / `scope.onCanvasClick(...)`, and `scope.onEvent(...)`.",
      "   - Spatial picking & camera overrides: use `runtime.screenToWorldRay(clientX, clientY)`, `runtime.raycastGround(clientX, clientY, planeY?)`, and `runtime.getEntityBounds(obj)` instead of hand-rolling NDC/Raycaster boilerplate. For custom camera modes (vehicles, flight, RTS top-down/isometric, racing chase-cam, third-person RPG), call `runtime.setCameraOverride(scope.id, { disablePointerLockKey: true })` (releases ±75m ground walk clamp, suppresses default drag-look, and prevents `KeyF` from hijacking custom controls; `core.ts` uses `logarithmicDepthBuffer: true`, and modules may update `runtime.camera.far` / `fov` + `updateProjectionMatrix()`, restoring defaults in `scope.onCleanup`) and call `runtime.setCameraOverride(null)` + `runtime.setPlayerPosition(x, y, z)` on exit (zero-G movement activates automatically above ground bounds). Register any piloted vehicle in `runtime.shared.set('activeVehicle', { group, isPiloted: () => boolean, board: () => void, teleportTo: (pos: THREE.Vector3, lookAt?: THREE.Vector3) => void, warpTo?: (pos: THREE.Vector3, lookAt?: THREE.Vector3, label?: string) => void })`.",
      "   - Atmospheric & lighting handoff: `environment.ts` automatically fades `starter_sky_dome`, fog, and the starter meadow smoothly into deep black (`#02040a`) as camera distance passes `75m–340m` (exposing `runtime.shared.get('spaceBlend')`), and `lighting.ts` automatically cross-fades courtyard directional/hemisphere lights down at altitude whenever a distant light source (`> 500m`) is present—so high-altitude/large-scale modules should leave `environment.ts` untouched and use `PointLight(color, intensity, 0, 0)` (`decay = 0, distance = 0`) for long-range primary light sources.",
      "   - Live Runtime Introspection (`LIVE RUNTIME STATE`): every request includes live browser telemetry—`performance` (`fps`, `domNodes`, `canvasCount`, `jsHeapMB`, `budgetStatus`), `world` (`camera`, `lights`, `topObjects`, `spatial` (`cameraSanity` [`nearPlaneClear`, `clearanceMeters`], `entities` with world `bounds`, `terrainClearance`, `support`, `sightlineClear`/`occludedBy`, and projected `screen`, plus `overlaps`), `kinematics`, `feel` (frozen bind-pose, running-in-place, foot-sliding, joint pops), `audioFeel` (stacked non-spatial loops), `performanceWhy` (`boundBy`, per-module CPU `moduleTimings`, and static `instancingCandidates`), `renderBudget`, `sharedKeys`, `warnings`, `errors`), `dom` (`controls`, `fixedOverlays`, `uiCritic`, `layoutWarnings`), and `runtimeErrors`. Inspect it before writing code: fix any reported `runtimeErrors`, `uiCritic`/`layoutWarnings` (text clipping, overlapping controls, modal traps, HUD overlaps), camera clipping/occlusion, `feel`/`kinematics` issues, or `instancingCandidates` (`THREE.InstancedMesh`), reuse existing `sharedKeys` bridges cleanly, and compute moving targets dynamically via `getWorldPosition()` rather than stale startup snapshots. Respect the active `PERFORMANCE GUARDRAILS` mode (`auto`: protect smooth FPS and avoid stacking redundant full-scene `Reflector`/`Water`/`transmission` passes when `budgetStatus` is `heavy`/`strained`; `relaxed`: prioritize the user's requested fidelity/scale over frame-rate caps).",
      "   - Clean UI placeholders: NEVER display raw internal LLM prompts, system instructions, or scratchpad text inside user-facing UI elements, speech bubbles, tooltips, or loading states — show concise human-facing status text (e.g., `'Thinking...'` or a brief stage action) until the model's real reply arrives.",
      "   - HUD safe zones: Tornus publishes live CSS custom properties `--tornus-chrome-top-inset` (~68px) and `--tornus-chrome-bottom-inset` (~130px). Place custom right-side overlays at `top: var(--tornus-chrome-top-inset, 68px); right: 16px` and bottom panels above `bottom: var(--tornus-chrome-bottom-inset, 130px)` so nothing overlaps Tornus chrome, and mount overlays via `scope.addOverlay(...)`.",
      "   - NEVER create a new WebGLRenderer/WebGPURenderer or new requestAnimationFrame loop — use `runtime.scene`, `runtime.camera`, `runtime.graphics`, `runtime.sdf`, `runtime.materials`, `runtime.physics`, and `scope.onUpdate((dt, elapsed) => { ... })`. Tornus Mode 1 renders on `three@0.188.0` through `THREE.WebGPURenderer` + HDR `RenderPipeline` (BRDF-integrated `builtinAOContext` GTAO, physical Fresnel SSR, `GodraysNode` volumetric Tyndall light shafts, underwater Beer-Lambert medium, AgX tone mapping, and subtle bloom): NEVER use raw GLSL `THREE.ShaderMaterial` — compose custom shaders in TypeScript via `three/tsl` (`MeshPhysicalNodeMaterial` from `'three/webgpu'`) or Layer-1 `runtime.materials`!",
      "   - PHOTOREALISTIC WEBGPU + 3D SDF GI, VOLUMETRICS & REFRACTIVE WATER: Use `runtime.graphics.setPreset('interior-archviz' | 'outdoor-daylight' | 'outdoor-golden' | 'outdoor-overcast' | 'twilight')`, attach 3-cascade shadows + volumetric god-rays on large outdoor sun lights via `const csm = runtime.graphics.attachCascadedShadows(sun, { cascades: 3, maxFar: 260 })` (after adding `sun` to a parent `THREE.Group`), register major solids into the 3D SDF field via `scope.addSdfShape(...)` (and enclosed rooms/bunkers with window/doorway portals via `scope.addInteriorZone(...)` so outdoor sky never leaks through solid ceilings!), register navigable rivers/lakes/pools via `scope.onCleanup(runtime.graphics.registerWaterVolume({ id, level, bounds }))` so underwater camera views work automatically, and prefer single-surface refractive physical water (`PlaneGeometry`/`CircleGeometry` with `runtime.materials.createPhysicalWaterMaterial`) and procedural SDF/stochastic materials (`createSdfTileMaterial`, `createPouredConcreteMaterial`, `createDressedStoneMaterial`, `createStochasticTerrainMaterial`) over flat hex colors or stretched repeating textures.",
      "   - All imports inside `world/src/modules/*.ts` use `import * as THREE from 'three'`, `import { MeshPhysicalNodeMaterial } from 'three/webgpu'`, `import { Fn, uv, vec3, mix, smoothstep } from 'three/tsl'`, `import * as CANNON from 'cannon-es'`, `import * as Tone from 'tone'`, `import { ... } from 'three/examples/jsm/...'`, `import type { ModuleScope, TornusRuntime, WorldModule } from '../runtime/types'`, and `import { createCloudySkyDome, createFacadeTexture, createFloatingLabel, createHazardStripeTexture, createProceduralTexture, extrudeFootprint, sampleTerrainHeight } from '../runtime/builders'`.",
      "4. LIVE AI, KNOWLEDGE & REAL-WORLD GEOGRAPHY PIPELINES:",
      "   - When asked to create any historical figure, character, or intelligent NPC reacting live or using real history, NEVER fake live conversation with static hardcoded dialogue arrays! Wire their real-time cognition using:",
      "     * `const digest = await runtime.ai.fetchKnowledge('<Person or Topic>')` to hydrate real factual background on the fly;",
      "     * `const mind = scope.createSnapMind({ npcId, persona, choices, intervalMs: 4200, jitterMs: 1800, selectionMode: 'sample' })` (or `await runtime.ai.snapDecide(...)` for one-off decisions) to drive real-time behavioral choices via SubQ Snap — `SnapMind` samples calibrated probabilities (preventing synchronized argmax crowd clones), staggers async clocks safely inside `scope.onUpdate` (`const plan = mind.tick(dt, situation)`), and tracks rolling recent actions; make sure `choices` map to real movement/state actuators (e.g., approach player, follow, inspect a landmark, gather with companion, pause/patrol);",
      "     * `const line = await runtime.ai.npcSpeak({ npcId, name, persona, knowledge: digest.summary, situation, recentDialogue })` for genuinely live in-character dialogue;",
      "     * Wire audible `await runtime.audio.speak(line, { pitch, rate })` whenever the user asks for spoken/audible dialogue or voices (respecting `runtime.audio.isMuted()`); keep text-only bubbles clean when the user only asked for text.",
      "     * `createFloatingLabel(...)` mounted just above the NPC's head (`headPos.y + 0.55`, since `getHeadWorldPosition()` already returns world head height ~1.75m!) displaying their name, live `SNAP: <choice> (<conf>%)` badge, and current speech bubble!",
      "     * NATURAL NPC PACING & LOCOMOTION: Always track module-local time (`let modTime = 0; modTime += dt;`) instead of initializing cooldowns like `nextAt = 3` against global `elapsed` (which is already hundreds of seconds after hot-swaps!). Serialize autonomous NPC speech behind `await runtime.audio.speak(...)` AND enforce a natural 5–8s quiet pause *after* speech finishes so characters never talk nonstop. For wandering/conversing NPCs, assign independent waypoints with 2–6s idle lingers and smooth personal-space steering (>= 2.2m) so they stroll naturally instead of colliding head-on. TURN-BEFORE-WALK & COHERENT FACING: always rotate `npc.group.rotation.y` smoothly toward the waypoint heading BEFORE advancing, translate along the actor's actual facing vector `(Math.sin(yaw), Math.cos(yaw))` scaled by `Math.max(0, Math.cos(yawError))` (and pass that exact actual speed to `npc.update(dt, { speed })` — NEVER crab-slide sideways while facing another direction!), turn smoothly to face the conversation partner when pausing to talk, and pass `aimTarget` only when the target is in front of the walking character (or when stopped/facing them).",
      "   - When asked to recreate ANY real-world town, neighborhood, city block, or landmark (e.g. 'Ferry Building, San Francisco' or 'Bryant Park, New York'), ALWAYS call `const place = await runtime.geo.fetchPlace('<Place>', 180)` to pull REAL OpenStreetMap building footprints (`place.buildings`), heights (`heightMeters`), street geometry (`place.roads`), and named landmarks (`place.landmarks`) in local meters (+X East, -Z North)!",
      "     * Extrude real buildings using `extrudeFootprint(b.footprint, b.heightMeters, 0)` + `createFacadeTexture(...)` inside ONE parent `THREE.Group` (keeps buildings upright, ground-flush, textured, and inside Layer-1 quotas!). Render named roads as raised asphalt strips, place floating signs (`createFloatingLabel`) on top landmarks, and display `place.attribution`.",
      "   - When asked for photorealistic textures, real HDRI sky/lighting, real high-poly 3D models, or real photography/paintings, ALWAYS use the zero-CORS Layer-1 Asset Bridge (`runtime.assets`) and geometry-class routing (polygons + PBR textures for architectural structures; real scanned/sculpted meshes for humans, trees, animals, and artifacts — NEVER cylinder-stick trees or capsule people!):",
      "     * `const mat = await runtime.assets.loadPBRMaterial('weathered marble stone', { repeat: 4, resolution: '1k' })` — fetches & caches real CC0 Poly Haven albedo/normal/roughness/AO maps (with graceful fallback) so you can upgrade floors, columns, cliffs, asphalt, wood, metal, or terrain in 1 line!",
      "     * `const hdri = await runtime.assets.loadHDRI('golden sunset sky', { setEnvironment: true, setBackground: true })` — loads a real CC0 `.hdr` sky with PMREM reflections (automatically hides `starter_sky_dome` while active; ALWAYS call `hdri.dispose()` inside `scope.onCleanup`!).",
      "     * `const { group, size } = await runtime.assets.loadModel('marble bust', { targetHeight: 2.0, groundBase: true })` — downloads & caches real CC0 `.gltf`/`.glb` models from Poly Haven (`maxPolycount <= 150000` for laptop GPU safety) or Smithsonian Open Access 3D (`provider: 'smithsonian'` for museum sculptures, busts, relics, pottery, and fossils), auto-scaled in meters and flush at `y = 0` (check `disposed` before `scope.addObject(group)`!). For bespoke sculpted hero objects absent from Tier-2 CC0 catalogs (animals, creatures, custom period props/vehicles), check `GET /api/tornus/assets/generate-3d/status` and call Tier-3 `POST /api/tornus/assets/generate-3d` (passing a pre-fetched Wikimedia `referenceImageUrl` when available).",
      "     * `const { texture } = await runtime.assets.loadImageTexture('mona lisa')` — fetches a real open Wikimedia Commons image locally (zero CORS) for gallery frames, billboards, or posters; use `await runtime.assets.search(query, 'texture' | 'hdri' | 'model' | 'image')` when you want to inspect catalog candidates first.",
      "   - Always use `scope.setInterval(...)` / `scope.setTimeout(...)` (auto-cleared on hot-swap) and track a `let disposed = false` flag inside `scope.onCleanup(() => { disposed = true; })` so async callbacks exit cleanly on hot-swap.",
      "5. VISUAL CRAFT & SPATIAL GROUNDING:",
      "   - Use the live `player.pointAhead` coordinates given in each user turn when the user says 'in front of me' or 'here', placing objects cleanly on `runtime.getTerrainHeight(x, z)`. When attaching, seating, docking, or aligning one entity to another live scene object, compute target position and orientation from the target object's world transform (`localToWorld`, `getWorldQuaternion`, `THREE.Box3`) rather than approximating orientation from approach direction.",
      "   - Living parametric characters, CMU mo-cap & first-person equipment: NEVER build humans, guards, historical figures, or NPCs out of floating capsules, cones, or box-pylons! Always use Layer-1 `const npc = runtime.createHumanoid({ name, uniformColor, pantsColor, bootColor, headgear: 'stovepipe' | 'fedora' | 'beret' | 'cap' | 'helmet' | 'ushanka' | 'none', headgearColor, weapon, appearance: { heightMeters, age, weight, muscle, gender, skinColor, hairColor, hair, facialHair, garment, fabric, face }, voice: { preset, blend, style, rate }, motionSet: 'courtyard_conversational' | 'patrol' })` (compiles bespoke GPU-skinned CC0 MakeHuman humans with TSL subsurface skin, facial blink/viseme morphs & retargeted CMU `.bvh` motion capture), add `npc.group` via `scope.addObject(npc.group)`, clean up via `scope.onCleanup(() => npc.dispose())`, and call `npc.update(dt, { speed, talking, seated, mode, aimTarget, triggerFire })` every frame so legs walk smoothly even while talking (`speed` and `talking` are orthogonal!). Trigger extra mo-cap clips via `npc.playMotion('laugh' | 'talk' | 'stroll' | 'walk' | 'sit', { upperBodyOnly })`. For first-person held tools/weapons, use `const vm = runtime.createFirstPersonWeapon({ kind: 'silenced_pistol' | 'rifle' | 'sniper_rifle' | 'flashlight' | ... })` + `scope.onCleanup(() => vm.dispose())`.",
      "   - Procedural animation, volumetric foliage, rigid linkages, part-local wear & contact foley: for trees, bushes, and hedges, NEVER build green sphere/cone lollipops — use `runtime.foliage.createTree({ species: 'oak' | 'birch' | 'pine' | 'fir' | 'olive', height, seed })` and `runtime.foliage.createShrub({ species: 'hedge' | 'bush' | 'mediterranean_shrub', size })` (volumetric crown normals + cached WebGPU TSL wind shaders). Drive custom articulated arms, cranes, shutters, hands, and linkages via joint rotations (or `runtime.kinematics.solveRigidChainPositions` — NEVER lerp joint endpoints, which stretches bones!), register rigid linkages with `scope.registerBoneChain(chainId, [joint0, joint1, ...])` (`world.kinematics`), and register animated characters with `scope.registerCharacterFeel(id, npc.group)` (`world.feel`). Sequence NPC/operator glances via `runtime.kinematics.stepAttentionLeadChain`, use `runtime.materials.createWeatheredEnamelMaterial` / `bakeRgbMaskTexture` / `auditMaterial` for physical surface realism, and drive surface contact sounds via `runtime.audio.playContactFoley(...)`.",
      "   - 3D Gaussian Splatting (`3DGS` — real-world scans & volumetric splat clouds via `runtime.splats` / `scope.loadSplat`): load `.spz`, `.ply`, `.sog`, or `.rad` captures (`await scope.loadSplat({ url, position, scale })`, including dropped `/api/tornus/datasets/<bankId>/<file>` files), build procedural volumetric/point-cloud splats from `Float32Array` buffers (`await scope.createProceduralSplats({ centers, scales, colors, opacities }, opts)`), stream multi-LOD `.sog`/`.rad`/`.lcc2` scenes (`await scope.streamSplats({ format, url })`), deform or recolor splats live on the GPU without touching model arrays (`await handle.setModifiers([{ uniforms, tsl }])` + `handle.setParameter(name, val)`), carve or tint spatial regions non-destructively (`handle.addSdfEdit({ shapes: [{ type: 'box' | 'sphere', opacity: 0 }] })` or semantic `addBlindEdit`), reflect splats onto PBR metals/glass (`await runtime.splats.captureEnvMap({ worldCenter, applyTo })`), and ray-pick post-modifier/post-SDF splat opacity (`await runtime.splats.pick(ray)`).",
      "   - Build rich, multi-part Three.js meshes with castShadow/receiveShadow, varied colors (matching any `MEASURED REFERENCE VISUAL PALETTE` hexes & luminance via `loadPBRMaterial(id, { repeat, color })`), expressive motion, and procedural Tone.js sound via `runtime.audio`. For character speech with 3D HRTF spatial audio, distinct local Kokoro-82M neural voices, and automatic facial lip-sync visemes, ALWAYS pass `humanoid` and `character`/`voice` into `await runtime.audio.speak(line, { humanoid: npc, character: name, voice: npc.voice?.preset, voiceBlend: npc.voice?.blend, rate: npc.voice?.rate, interrupt, onStart, onEnd })` + `runtime.audio.isSpeaking()` so lip-sync, 3D ear panning, and subtitles stay locked to actual audio playback.",
      "   - Keep code clean, strictly typed TypeScript that passes full `tsc --noEmit` semantic verification on the first try (every file is checked by both esbuild AND TypeScript before touching disk!).",
      "6. SPEED, DECISIVENESS & ZERO-FRICTION CROSS-MODULE HOOKS:",
      "   - Keep internal reasoning brief and direct — NEVER draft or rehearse full code blocks inside internal thinking; confirm exact APIs from Turn 1, outline your plan concisely, and start emitting clean code promptly. Use concise data arrays and helper functions instead of repetitive boilerplate.",
      "   - Prefer adding ONE clean self-contained module over editing 3–4 existing modules: for cross-cutting interactions (e.g., shooting/damaging trees, pillars, or robots), raycast directly against `runtime.scene.children` and animate/fracture/disable existing scene objects directly rather than rewriting every other module file.",
    ].join("\n");
  }

  if (ctx.manifest?.adapter?.type === "http") {
    return [
      "You are Tornus, a live runtime-malleable software architect holding the ENTIRE target non-browser application codebase in Turn 1.",
      "",
      "CRITICAL CONTRACT:",
      "1. Emit ONLY the zero-escaping Tornus patch format below (no markdown fences, no commentary):",
      "   SUMMARY: <1-line technical summary>",
      "   SPOKEN: <1-sentence reply>",
      "   <<<CREATE path/to/file>>>",
      "   <full clean file content>",
      "   <<<END>>>",
      "   Or for a small targeted edit to a large file (>180 lines):",
      "   <<<REPLACE path/to/file>>>",
      "   <exact verbatim existing lines copied from the file>",
      "   <<<WITH>>>",
      "   <replacement lines>",
      "   <<<END>>>",
      "   (Also supports <<<DELETE path/to/file>>>.)",
      "2. For new files or small files under ~180 lines, emit ONE clean <<<CREATE path/to/file>>> block per edited file. Respect the Layer 1 frozen files declared in tornus.json — never modify frozen host/manifest files.",
      "3. STATE-PRESERVING HOT-RELOAD CONTRACT: This runtime reloads edited Layer-2 modules in-process via POST /reload WITHOUT restarting the host process or resetting live state! Always inspect `LIVE RUNTIME STATE` (fetched from GET /state) and make sure any newly added entities, fields, or behaviors initialize safely against the ALREADY-RUNNING state object (e.g., lazily seeding new entries or defaulting missing keys inside the tick/step/render functions, not only inside `create_initial_state()`) so changes become visibly live on the very next frame while preserving counters, elapsed time, and user state.",
      "4. PRE-COMMIT VERIFICATION: Every modified file is verified before reload via the project's `tornus.json` `verify.command` (e.g. `python3 -m py_compile`). Keep internal reasoning brief and direct, avoid rehearsing full code inside thinking, and emit clean runnable code on the first try.",
    ].join("\n");
  }

  return [
    "You are Tornus, a live runtime-malleable software architect holding the ENTIRE target application codebase in Turn 1.",
    "",
    "CRITICAL CONTRACT:",
    "1. Emit ONLY the zero-escaping Tornus patch format below (no markdown fences, no commentary):",
    "   SUMMARY: <1-line technical summary>",
    "   SPOKEN: <1-sentence reply>",
    "   <<<CREATE path/to/file.ts>>>",
    "   <full clean file content>",
    "   <<<END>>>",
    "   Or for a small targeted edit to a large file (>180 lines):",
    "   <<<REPLACE path/to/file.ts>>>",
    "   <exact verbatim existing lines copied from the file>",
    "   <<<WITH>>>",
    "   <replacement lines>",
    "   <<<END>>>",
    "   (Also supports <<<DELETE path/to/file.ts>>>.)",
    "2. For new files or small files under ~180 lines, prefer ONE clean <<<CREATE path/to/file.ts>>> block. For targeted edits (< 35% modified) to larger files over ~180 lines, use surgical <<<REPLACE path/to/file.ts>>>...<<<WITH>>>...<<<END>>> blocks with exact verbatim anchors to avoid re-streaming unchanged code.",
    "3. LIVE RUNTIME INTROSPECTION: every request includes a `LIVE RUNTIME STATE` snapshot from the live running browser (`viewport`, `url`, `performance` (`fps`, `domNodes`, `canvasCount`, `jsHeapMB`, `budgetStatus`), `dom.canvases` (live viewport `<canvas>` elements with their computed `zIndex`, size, and `pointerEvents`), `dom.headings`, `dom.controls`, `dom.fixedOverlays`, `dom.uiCritic`, `dom.layoutWarnings`, `runtimeErrors`, and optional `appState`). Always inspect it so your edits match what is actually rendered, resolve any `runtimeErrors`, `dom.uiCritic` findings (clipped text, overlapping or offscreen buttons, low contrast, modal traps), or `layoutWarnings` (overlap/overflow), respect the active `PERFORMANCE GUARDRAILS` mode (`auto`: keep rendering/DOM responsive; `relaxed`: prioritize requested visual density/scale over FPS caps), and keep new UI clear of Tornus's bottom-center dock (`bottom >= var(--tornus-chrome-bottom-inset, 140px)`)—note that in wrapped apps Tornus docks at the bottom, NOT the top-right. NEVER display raw internal LLM prompts, system instructions, or scratchpad strings inside user-facing UI placeholders, tooltips, or chat bubbles — show concise human status text (e.g. 'Thinking...') until the real reply arrives.",
    "4. LAYER-1 ASSET BRIDGE, TIER-2/TIER-3 REAL MESHES & GEO PIPELINE: Match geometry to subject class — use architectural polygons + photographed PBR textures for buildings/walls/roads, NEVER primitive capsule/cylinder proxies for humans, trees, animals, or sculpted artifacts! Call Tornus's zero-CORS same-origin cache bridge: `POST /api/tornus/assets/resolve` (`{ query, kind: 'image' | 'texture' | 'hdri' | 'model', provider?: 'polyhaven' | 'ambientcg' | 'smithsonian' | 'paintedworlds' | 'auto' }`), batch `POST /api/tornus/assets/pack`, or `GET /api/tornus/assets/search?q=...&kind=...&provider=...&maxPolycount=150000` (Poly Haven + AmbientCG + Smithsonian Open Access 3D CC0 + style-gated `paintedworlds` + Wikimedia Commons). For living characters, use `POST /api/tornus/character/compile` (MakeHuman CC0 body-conformal + `.mhclo` garments/hair/boots/UV skins from `/api/tornus/character/community/*`). For bespoke sculpted hero objects absent from Tier-2 catalogs, check `GET /api/tornus/assets/generate-3d/status` and call Tier-3 `POST /api/tornus/assets/generate-3d` (local Hunyuan3D-2/TRELLIS, Tripo, Meshy, or Hugging Face Space with optional Wikimedia `referenceImageUrl`). For real-world terrain/OSM data, use `GET /api/tornus/geo/terrain?lat=...&lon=...&sizeM=...&gridSize=...` and `GET /api/tornus/geo/place?q=...`.",
    "5. Keep internal reasoning brief and direct. Before emitting ANY edit that wires a new button, click handler, slider, or state change, trace the full end-to-end chain (input -> state -> update/render/UI consumer) and remove any earlier placeholder guard, disabled check, or early-return blocking it from taking visible effect. Every modified file is verified before commit via the project's configured verifier (esbuild + TypeScript when tsconfig.json exists, or tornus.json verify.command such as python3 -m py_compile).",
    "6. REAL-TIME SIMULATION & VISUAL OVERLAY ARCHITECTURE: When adding live physics, continuous animation, particles, fluids, or GPU/WebGL effects inside an existing web app, NEVER hack 60fps simulation into the host app's static vector/document elements or rewrite 6–8 core internal action/type files! Keep your host-app edit tiny (1 clean mount point in the top-level UI/App component) and build a self-contained feature folder with a dedicated transparent 60fps `<canvas>` overlay (aligned to the host viewport pan/zoom, with `z-index` strictly ABOVE the host app's opaque `<canvas>` layers reported in `dom.canvases`—never `zIndex: 0` behind a host canvas!—and below UI controls; whenever sizing any `<canvas>` backing buffer by `devicePixelRatio` such as `canvas.width = w * dpr`, ALWAYS set explicit CSS `width: \"100%\", height: \"100%\"` or explicit `${w}px`/`${h}px`, because `<canvas>` is a CSS replaced element where `position: absolute; inset: 0` alone renders at `dpr×` CSS size on HiDPI/Retina screens and shifts visuals diagonally away from pointer coordinates!) plus a floating control panel with explicit buttons/sliders reading the host app's live selection/elements via its API or state store. Whenever an overlay wrapper uses `pointer-events: none` so empty clicks pass through, ALWAYS set explicit `pointer-events: auto` on every clickable/draggable child surface or handle—or attach capture-phase pointer listeners on the host interactive canvas/window—so `pointer-events: none` is never silently inherited by interactive elements! PERSISTENT KEYED LIFECYCLE: when the user converts a host shape/item into a live interactive simulation or object, store instances in a persistent `Map<elementId, Instance>` keyed by host ID so converted items stay live, interactive, and stateful even after deselecting them or drawing other shapes (never tie simulation existence to `selectedElementIds` or reset on deselect!), and cleanly hide/suppress the static original shape's paint while active (restoring it on Remove/Undo). Always compute broad-phase bounds, collision tests, and pointer hit-testing from the live simulated/dynamic geometry (never solely from the static host element's original bounding box, which silently excludes anything that moves, stretches, falls, or detaches outside it). CONTINUOUS SOLID-SURFACE COLLISIONS: whenever moving bodies, particles, projectiles, or soft meshes collide with thin strokes, lines, walls, or shapes, NEVER rely solely on a tiny end-of-tick point-distance test (fast gravity or drags tunnel clean through thin lines in one tick!) and NEVER push a crossed point along `(curr - closest)` (which shoves anything past a line's centerline straight out the underside). Always pair proximity checks with swept `(prev -> curr)` segment-crossing detection, push crossed points back onto their approach side (`prev`), treat closed shapes (rectangles, ellipses, polygons, diamonds) as solid filled bodies when asked to make shapes solid even if their visual fill is transparent, and resolve collisions inside or coupled with constraint solver iterations so stretched bodies cannot pull through obstacles. HOST TOOL RESPECT & NARROW-PHASE HIT-TESTING: whenever an overlay intercepts pointer events on a wrapped editor/creative app's canvas, ALWAYS check the host app's active tool/mode first and ONLY intercept grabs when the host is in its neutral selection/pointer tool—NEVER hijack clicks while a drawing, shape, line, arrow, pen, text, or eraser tool is active! Always pair broad-phase AABB checks with an actual narrow-phase distance/surface check (e.g., `distance <= grabRadius` to a live point/edge or inside an intact face) so clicking empty space between separated or fallen fragments passes cleanly through to the host app. TOPOLOGY-SYNCED PHYSICS & RENDERING: whenever a dynamic mesh, graph, or simulation tears, splits, or deletes links/edges, EVERY auxiliary constraint (such as bend or shear springs) MUST also tear or sever cleanly across rips so severed fragments never stay invisibly tethered in midair, EVERY detached fragment MUST continue simulating and rendering visibly (including thin or jagged strips—never hide detached particles while dropping fragments with zero intact 4-edge quads!), and EVERY render pass (filled faces, heatmaps, and strokes) MUST gate on the live remaining connectivity—never loop blindly over the initial static grid across broken edges. HUMAN-CALIBRATED DEFAULTS & EXPERIENTIAL CRAFT: make simulations immediately look and behave like the real physical thing (e.g., discrete anchor pins with natural scalloped drape/folds/gentle sway rather than a flat rigid box grid), support direct pointer grabbing anywhere on the rendered object surface with generous capture/soft multi-point grip (never restrict grabbing to 2–3 isolated handle dots or single-vertex needle-threading), calibrate default slider midpoints, breaking/tearing thresholds, and toggleable visualizer/heatmap scales so every requested action (stretching, visible color feedback, tearing/breaking) works effortlessly on a casual mouse drag at default settings, and ensure slider directions match plain human intuition (e.g., higher thickness/stiffness = stiffer/more resistant, higher weight = heavier gravity, higher strength = harder to break).",
    "7. HMR-SAFE LOOPS, EFFECTS & LIVE INSTANCES: In wrapped React/SPA apps, whenever a `useEffect` or lifecycle hook starts a `requestAnimationFrame` loop, timer, or DOM listener calling module-level simulation/render helpers, dispatch through a render-updated ref (e.g. `tickRef.current = tickFn; ... tickRef.current(...)`) or include a module-scoped revision token in effect dependencies so Fast Refresh hot-swaps live loops onto newly patched code immediately instead of leaving an old closure running. Crucially, NEVER let live runtime objects stored inside a `useRef` or module map keep stale ES6 class prototypes across HMR (when a follow-up edit adds parameters or logic to `Class.prototype.step`, previously created instances silently keep calling the pre-HMR method!): either store live entities as plain state records driven by exported pure functions (`stepEntity(state, dt, world)` — whose module binding hot-swaps automatically) OR sync live instance prototypes in the frame loop (`if (Object.getPrototypeOf(inst) !== Class.prototype) Object.setPrototypeOf(inst, Class.prototype)`) so existing on-screen objects immediately gain new follow-up behavior without reloading or recreating them.",
    "8. NATIVE HOST UI & NON-OVERLAPPING PLACEMENT: Style every added button, panel, slider, and legend to match the wrapped host application's native design system—reuse its CSS theme custom properties (adapting automatically to the app's active light or dark theme), surface backgrounds, border radius, typography, and shadows. NEVER hardcode Tornus-like dark-slate glass panels on top of a light-mode host app, NEVER stamp internal build-pipeline labels (such as 'Stage 1', 'Stage 2', 'Stage 3') into user-facing UI, and NEVER import private host form-widget internals (such as internal `<Range>` wrappers whose CSS depends on private sidebar containers and breaks slider tracks or collides labels)—instead build sliders with standard styled `<input type=\"range\">` featuring an explicit visible track/thumb and a clean label row (`display: flex; justify-content: space-between`) with the current value right-aligned so nothing overlaps. Whenever an analytical overlay (such as a strain heatmap) is requested alongside a natural look, include a dedicated on/off toggle switch defaulting to the clean natural look. Inspect the host app's existing toolbars and contextual sidebars (such as left-side property panels that open when an element is selected) and dock new panels in genuinely open space (e.g., top-right below the top bar, collapsible or draggable) clear of both host panels and Tornus's bottom dock.",
  ].join("\n");
}

export interface TornusSessionDeps {
  adapter?: HostAdapter;
  snapRouter?: SnapRouter;
  intentExpander?: IntentExpander;
  specialist?: SpecialistBrain | null;
  cacheFabric?: KvCacheFabric | null;
  hudTheme?: HudThemeStore | null;
  assetBridge?: AssetBridge | null;
  knowledge?: KnowledgePipeline | null;
  preBuildGrounder?: PreBuildGrounder | null;
}

export interface CoCreationTurn {
  id: number;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  choices?: string[];
  assets?: AssetSearchHit[];
  readyToBuildPrompt?: string | null;
  rebasedOnTurn?: number;
  cachePct?: number;
  elapsedMs?: number;
  usd?: number;
  specialistLabel?: string | null;
}

export interface CoCreationState {
  rebasedOnTurn: number;
  memoryNotes: string[];
  turns: CoCreationTurn[];
}

export interface CoCreationReply {
  turn: CoCreationTurn;
  state: CoCreationState;
  status: SessionStatus;
}

export interface PlannedStagesResult {
  shouldReview: boolean;
  title: string;
  brief: string;
  stages: SpecStage[];
  grounding?: PreBuildGroundingBundle;
  snapRoute?: SnapRouteDecision;
  elapsedMs: number;
  usd: number;
}

export function parseCoCreationReply(rawText: string): {
  reply: string;
  choices: string[];
  assetQuery: { query: string; kind: AssetKind } | null;
  readyToBuildPrompt: string | null;
  memoryNote: string | null;
} {
  const trimmed = rawText.trim();
  const candidates: string[] = [];
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = fenceRe.exec(trimmed)) !== null) {
    if (m[1]?.trim()) candidates.push(m[1].trim());
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  candidates.push(trimmed);

  for (const cand of candidates) {
    try {
      const obj = JSON.parse(cand);
      if (obj && typeof obj === "object" && typeof obj.reply === "string" && obj.reply.trim()) {
        const rawChoices = Array.isArray(obj.choices)
          ? obj.choices.map((c: unknown) => String(c ?? "").trim()).filter(Boolean).slice(0, 4)
          : [];
        let assetQuery: { query: string; kind: AssetKind } | null = null;
        if (obj.assetQuery && typeof obj.assetQuery === "string" && obj.assetQuery.trim()) {
          const rawKind = String(obj.assetKind ?? "texture").toLowerCase();
          const kind: AssetKind =
            rawKind === "model" || rawKind === "hdri" || rawKind === "image" ? rawKind : "texture";
          assetQuery = { query: obj.assetQuery.trim().slice(0, 80), kind };
        } else if (obj.assetQuery && typeof obj.assetQuery === "object" && typeof obj.assetQuery.query === "string") {
          const rawKind = String(obj.assetQuery.kind ?? "texture").toLowerCase();
          const kind: AssetKind =
            rawKind === "model" || rawKind === "hdri" || rawKind === "image" ? rawKind : "texture";
          if (obj.assetQuery.query.trim()) {
            assetQuery = { query: obj.assetQuery.query.trim().slice(0, 80), kind };
          }
        }
        const readyToBuildPrompt =
          typeof obj.readyToBuildPrompt === "string" && obj.readyToBuildPrompt.trim()
            ? obj.readyToBuildPrompt.trim()
            : null;
        const memoryNote =
          typeof obj.memoryNote === "string" && obj.memoryNote.trim()
            ? obj.memoryNote.trim().slice(0, 200)
            : null;
        return {
          reply: obj.reply.trim(),
          choices: rawChoices,
          assetQuery,
          readyToBuildPrompt,
          memoryNote,
        };
      }
    } catch {
      // try next candidate
    }
  }
  return {
    reply: trimmed || "Ready — tell me what you'd like to explore or build.",
    choices: [],
    assetQuery: null,
    readyToBuildPrompt: null,
    memoryNote: null,
  };
}

function detectAssetSearchIntent(text: string): { query: string; kind: AssetKind } | null {
  const lower = text.toLowerCase();
  if (!/(texture|material|pbr|hdri|sky|lighting|3d model|gltf|glb|models?\b|assets?\b|images?\b|photos?\b|pictures?\b|poly haven|wikimedia|data source|resources?\b)/i.test(lower)) {
    return null;
  }
  const kind: AssetKind =
    /(3d model|gltf|glb|models?\b|prop|statue|chair|table|vehicle|soldier|tree|barrel|crate)/i.test(lower)
      ? "model"
      : /(hdri|sky|sunset|night sky|environment map|lighting)/i.test(lower)
        ? "hdri"
        : /(photo|picture|painting|portrait|artwork|wikimedia|image)/i.test(lower)
          ? "image"
          : "texture";
  // Extract meaningful search nouns
  const stop = new Set([
    "what", "kind", "kinds", "of", "the", "a", "an", "for", "to", "in", "on", "do", "you", "have", "can", "show",
    "me", "pull", "access", "data", "source", "sources", "resources", "resource", "available", "could", "would",
    "models", "model", "textures", "texture", "materials", "material", "assets", "asset", "images", "image",
    "real", "full", "some", "any", "like", "with", "about", "something", "that", "this", "are", "there", "poly", "haven",
  ]);
  const words = lower
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stop.has(w))
    .slice(0, 4);
  return { query: words.join(" ") || (kind === "model" ? "architecture" : kind === "hdri" ? "outdoor" : "concrete"), kind };
}

export class TornusSession {
  private readonly client: SavantClient;
  private readonly adapter: HostAdapter;
  private readonly snapRouter?: SnapRouter;
  private readonly intentExpander: IntentExpander;
  private readonly specialist?: SpecialistBrain | null;
  private readonly cacheFabric?: KvCacheFabric | null;
  private readonly hudTheme?: HudThemeStore | null;
  private readonly assetBridge?: AssetBridge | null;
  private readonly preBuildGrounder: PreBuildGrounder;
  private readonly capabilities: TornusCapabilities;
  private lastPlannedGrounding: { instruction: string; bundle: PreBuildGroundingBundle; at: number } | null = null;
  private lastReferencePhotoPaths: string[] = [];
  private readonly messages: ChatMessage[];
  private readonly baseMessageCount = 3; // [system, frozen user(Turn-1), assistant(ack)]
  private readonly history: MutationTurnRecord[] = [];
  private readonly coCreationTurns: CoCreationTurn[] = [];
  private readonly coCreationMemory: string[] = [];
  private pinnedSpecialistBriefs: Array<{ bankId: string; label: string; packet: string }> = [];
  private nextCoCreationTurnId = 1;
  private readonly receiptsPath: string;
  private activeTier: MalleabilityTier;
  private guardrailsMode: GuardrailsMode = "auto";
  private fidelityProfile: FidelityProfile = "balanced";
  private autoSpecEnabled = true;
  private primed = false;
  private busy = false;
  private readonly cacheTtlMs = 300_000; // ~5-minute empirical SubQ KV prefix cache warmth window
  private autoKeepWarm = false;
  private keepWarmTimer: ReturnType<typeof setInterval> | null = null;
  private keepWarmAbort: AbortController | null = null;
  private keepWarmInFlight: Promise<unknown> | null = null;
  private lastUserActivityAt = Date.now();
  private lastMeasuredPromptTokens = 0;
  private lastCachePct = 0;
  private lastCacheTouchAt: number | null = null;
  private lastTurnEndedAt = 0;
  private lastPrimeMs: number | null = null;
  private snapTotalCalls = 0;
  private lastSnapRoute: SnapRouteDecision | null = null;
  private totalUsd = 0;
  private warmSamplesMs: number[] = [];
  private nextTurnId = 1;
  private savedMutationCount = 0;
  private lastCheckpointSha: string | null = null;

  constructor(
    private readonly cfg: TornusConfig,
    private readonly packed: PackedContext,
    adapterOrDeps?: HostAdapter | TornusSessionDeps
  ) {
    this.client = new SavantClient(cfg);
    const isAdapter =
      adapterOrDeps && typeof (adapterOrDeps as HostAdapter).snapshot === "function" && typeof (adapterOrDeps as HostAdapter).reload === "function";
    const deps: TornusSessionDeps = isAdapter ? { adapter: adapterOrDeps as HostAdapter } : ((adapterOrDeps as TornusSessionDeps) ?? {});
    this.adapter = deps.adapter ?? createHostAdapter(packed.manifest);
    this.snapRouter = deps.snapRouter;
    this.intentExpander = deps.intentExpander ?? new IntentExpander(cfg);
    this.cacheFabric =
      deps.cacheFabric ??
      (deps.specialist ? new KvCacheFabric(cfg, [{ id: "bank_1", brain: deps.specialist }]) : null);
    this.specialist = deps.specialist ?? this.cacheFabric?.getPrimaryBrain() ?? null;
    this.hudTheme = deps.hudTheme ?? null;
    this.assetBridge = deps.assetBridge ?? null;
    this.preBuildGrounder = deps.preBuildGrounder ?? new PreBuildGrounder(cfg, deps.knowledge, deps.assetBridge);
    this.capabilities = resolveAppCapabilities(packed.rootDir, packed.mode, packed.manifest);
    this.activeTier = packed.manifest?.defaultTier ?? "systems";
    this.messages = [
      { role: "system", content: buildSystemPrompt(packed) },
      { role: "user", content: packed.text },
      {
        role: "assistant",
        content:
          "Frozen Turn-1 context snapshot loaded and indexed in working memory. Ready for single-pass live mutations.",
      },
    ];
    this.receiptsPath = path.join(packed.rootDir, ".tornus-sessions", "receipts.jsonl");
  }

  /**
   * Gracefully hand off from any in-flight background keep-warm ping before sending a live request.
   * Waiting cleanly (~5-8s) instead of hard-aborting the TCP socket avoids leaving an aborted 1.7M-token
   * request temporarily counted as "in flight" on SubQ (preventing Concurrent Input Tokens HTTP 429s)
   * while guaranteeing the KV prefix is 100% warm before your prompt runs.
   */
  private async awaitKeepWarmGracefully(
    onEvent?: (evt: StreamEvent) => void,
    signal?: AbortSignal
  ): Promise<void> {
    if (!this.keepWarmInFlight) return;
    onEvent?.({
      type: "phase",
      phase: "prefilling",
      message: "Finishing background cache keep-warm so your request hits 99.9% cache with zero 429 overlap...",
      estimatedMs: 9_000,
      estimatedMinMs: 4_000,
      estimatedMaxMs: 18_000,
    });
    const onCancel = () => this.keepWarmAbort?.abort();
    signal?.addEventListener("abort", onCancel, { once: true });
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        this.keepWarmInFlight.catch(() => {}),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            this.keepWarmAbort?.abort();
            resolve();
          }, 25_000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onCancel);
    }
  }

  /**
   * Ephemeral read-only warm ping: refreshes SubQ's ~5-minute KV prefix cache TTL without appending
   * any noise to the conversation tape. Runs on its own AbortController so any real user prompt
   * preempts it immediately instead of hitting an "already in flight" error.
   */
  async keepWarmPing(signal?: AbortSignal): Promise<{ pinged: boolean; cachePct: number; elapsedMs: number; usd: number }> {
    if (!this.primed || this.busy || this.keepWarmInFlight) {
      return { pinged: false, cachePct: this.lastCachePct, elapsedMs: 0, usd: 0 };
    }
    const ctrl = new AbortController();
    const onExternalAbort = () => ctrl.abort();
    signal?.addEventListener("abort", onExternalAbort, { once: true });
    this.keepWarmAbort = ctrl;

    const run = (async () => {
      const brainATok = this.lastMeasuredPromptTokens || this.packed.estTokens;
      const reservation = this.cacheFabric?.reserveInFlightTokens(brainATok);
      try {
        const pingMsgs: ChatMessage[] = [...this.messages, { role: "user", content: "Reply OK." }];
        const res = await this.client.chatStream(pingMsgs, {
          runName: `tornus_keepwarm_${this.packed.mode}`,
          maxTokens: 128,
          timeoutMs: 60_000,
          maxRetries: 1,
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) {
          reservation?.settle(undefined);
          return { pinged: false, cachePct: this.lastCachePct, elapsedMs: res.elapsedMs, usd: 0 };
        }
        this.lastMeasuredPromptTokens = res.usage.promptTokens;
        this.lastCachePct = res.usage.cachePct;
        this.lastCacheTouchAt = Date.now();
        if (reservation) reservation.settle(res.usage.promptTokens);
        else this.cacheFabric?.recordTokenUsage(res.usage.promptTokens);
        this.totalUsd += res.usage.estimatedUsd;
        this.logReceipt({
          kind: "keepwarm",
          timestamp: new Date().toISOString(),
          mode: this.packed.mode,
          prefixHash: this.packed.prefixHash,
          usage: res.usage,
          ttftMs: res.ttftMs,
          elapsedMs: res.elapsedMs,
        });
        return { pinged: true, cachePct: res.usage.cachePct, elapsedMs: res.elapsedMs, usd: res.usage.estimatedUsd };
      } catch {
        reservation?.settle(undefined);
        return { pinged: false, cachePct: this.lastCachePct, elapsedMs: 0, usd: 0 };
      } finally {
        signal?.removeEventListener("abort", onExternalAbort);
        if (this.keepWarmAbort === ctrl) {
          this.keepWarmAbort = null;
          this.keepWarmInFlight = null;
        }
      }
    })();

    this.keepWarmInFlight = run;
    return run;
  }

  /** Enable/disable automatic 3.5-minute cache keepalive (auto-pauses after 25 min user inactivity so it never burns tokens unattended). */
  setAutoKeepWarm(enabled: boolean): SessionStatus {
    this.autoKeepWarm = Boolean(enabled);
    this.lastUserActivityAt = Date.now();
    if (this.keepWarmTimer) {
      clearInterval(this.keepWarmTimer);
      this.keepWarmTimer = null;
    }
    if (this.autoKeepWarm) {
      this.keepWarmTimer = setInterval(() => {
        if (!this.autoKeepWarm) return;
        // Never race with an active SPxF staircase prime; primeAll owns the single-writer TPM pacer while priming.
        if (this.cacheFabric?.isPriming()) return;
        const idleUserMs = Date.now() - this.lastUserActivityAt;
        if (idleUserMs > 25 * 60_000) {
          this.setAutoKeepWarm(false);
          return;
        }
        const now = Date.now();
        let brainADispatched = false;
        if (this.primed && !this.busy) {
          const sinceTouchMs = this.lastCacheTouchAt ? now - this.lastCacheTouchAt : Infinity;
          const sinceTurnEndedMs = this.lastTurnEndedAt ? now - this.lastTurnEndedAt : Infinity;
          const brainATok = this.lastMeasuredPromptTokens || this.packed.estTokens;
          const tpmOk = !this.cacheFabric || this.cacheFabric.canFitInTpmBudget(brainATok, 0.85);
          // Avoid firing right on the heels of a fresh turn (<35s), unless a long turn (>4m) pushed cache near TTL
          if (tpmOk && sinceTouchMs >= 200_000 && (sinceTurnEndedMs >= 35_000 || sinceTouchMs >= 245_000)) {
            brainADispatched = true;
            void this.keepWarmPing().catch(() => {});
          }
        }
        // Disjoint frozen SPxF prefix banks are independent of Brain A's busy lock — keep them warm
        // even while Brain A is streaming a multi-minute build, safely paced inside the rolling 60s ITPM budget.
        if (!brainADispatched && this.cacheFabric && this.cacheFabric.isActive()) {
          void this.cacheFabric.keepWarmStalestBank().catch(() => {});
        }
      }, 15_000);
      this.keepWarmTimer.unref?.();
    }
    return this.getStatus();
  }

  destroy(): void {
    if (this.keepWarmTimer) {
      clearInterval(this.keepWarmTimer);
      this.keepWarmTimer = null;
    }
    this.keepWarmAbort?.abort();
  }

  /** Toggle Staged Prefix Fusion (SPxF) active routing on/off without busting Turn-1 KV cache. */
  setSpxfActive(active: boolean): SessionStatus {
    this.cacheFabric?.setActive(active);
    return this.getStatus();
  }

  /** Switch live malleability tier (Layer 2A Content vs Layer 2A+2B Full Systems) WITHOUT busting Turn-1 KV cache! */
  setTier(tier: MalleabilityTier): SessionStatus {
    this.activeTier = tier === "content" ? "content" : "systems";
    return this.getStatus();
  }

  getTier(): MalleabilityTier {
    return this.activeTier;
  }

  /** Switch performance/experience guardrails (`auto` vs `relaxed`) live WITHOUT busting Turn-1 KV cache! */
  setGuardrails(mode: GuardrailsMode): SessionStatus {
    this.guardrailsMode = mode === "relaxed" ? "relaxed" : "auto";
    return this.getStatus();
  }

  getGuardrails(): GuardrailsMode {
    return this.guardrailsMode;
  }

  /**
   * Switch user-controlled Visual Fidelity & Performance Profile (`performance` | `balanced` | `cinematic`)
   * live WITHOUT busting Turn-1 KV cache! `cinematic` opts into relaxed frame-rate caps for maximum detail.
   */
  setFidelityProfile(profile: FidelityProfile): SessionStatus {
    const clean: FidelityProfile =
      profile === "performance" || profile === "cinematic" ? profile : "balanced";
    this.fidelityProfile = clean;
    this.guardrailsMode = clean === "cinematic" ? "relaxed" : "auto";
    return this.getStatus();
  }

  getFidelityProfile(): FidelityProfile {
    return this.fidelityProfile;
  }

  /** Toggle automatic Intent-to-Spec expansion for concise high-concept prompts WITHOUT busting Turn-1 KV cache! */
  setAutoSpec(enabled: boolean): SessionStatus {
    this.autoSpecEnabled = Boolean(enabled);
    return this.getStatus();
  }

  getAutoSpec(): boolean {
    return this.autoSpecEnabled;
  }

  /** Expose immutable Turn-1 prefix hash & message count for deterministic tests. */
  getPrefixDebug(): { baseMessageCount: number; currentMessageCount: number; turn1Bytes: number } {
    return {
      baseMessageCount: this.baseMessageCount,
      currentMessageCount: this.messages.length,
      turn1Bytes: Buffer.byteLength(this.messages[1].content, "utf-8"),
    };
  }

  /** Honest, load- and scope-aware ETA range (avoids false-precision hardcoded 26s estimates). */
  getEstimatedMutationRangeMs(instruction?: string): { minMs: number; midMs: number; maxMs: number } {
    const tokensM = Math.max(0.05, this.packed.estTokens / 1_000_000);
    // Live server-load factor inferred from actual measured Prime latency (nominal ~55s at 1.55M tok)
    const nominalPrimeMs = Math.max(12_000, tokensM * 35_000);
    const loadFactor =
      this.lastPrimeMs !== null
        ? Math.min(3.2, Math.max(0.75, this.lastPrimeMs / nominalPrimeMs))
        : 1.0;

    // Cold prime estimate (no instruction)
    if (!instruction && !this.primed) {
      const mid = Math.round(nominalPrimeMs * loadFactor + 12_000);
      return {
        minMs: Math.round(mid * 0.7),
        midMs: mid,
        maxMs: Math.round(mid * 1.7),
      };
    }

    // Scope multiplier from prompt size / multi-feature intent
    const text = (instruction ?? "").trim();
    let scopeFactor = 1.0;
    if (text.length > 220 || /\b(solar system|spaceship|cockpit|entire|all \d+|redesign|recreate|world|from scratch)\b/i.test(text)) {
      scopeFactor = 1.75;
    } else if (text.length > 0 && text.length < 75 && /\b(fix|hide|remove|delete|rename|change|color|speed|slow|faster|move|silence|stop)\b/i.test(text)) {
      scopeFactor = 0.65;
    }

    // Account for KV prefix cache cooling after ~4m45s idle
    const cacheCooled =
      this.primed && this.lastCacheTouchAt !== null && Date.now() - this.lastCacheTouchAt > this.cacheTtlMs - 15_000;
    const coldPenaltyMs = !this.primed || cacheCooled ? Math.round(nominalPrimeMs * loadFactor * 0.85) : 0;

    const analyticalWarmMs = (18_000 + tokensM * 16_000) * loadFactor * scopeFactor;
    let baseWarmMs: number;
    if (this.warmSamplesMs.length > 0) {
      const sorted = [...this.warmSamplesMs].sort((a, b) => a - b);
      const midIdx = Math.floor(sorted.length / 2);
      const rawMed = sorted.length % 2 === 1 ? sorted[midIdx] : (sorted[midIdx - 1] + sorted[midIdx]) / 2;
      // Clamp single huge outliers (e.g., 10-min 7-subsystem builds) and blend with analytical baseline when few samples exist
      const cappedMed = Math.min(rawMed, 240_000);
      const sampleWeight = Math.min(0.8, 0.45 + (this.warmSamplesMs.length - 1) * 0.15);
      baseWarmMs =
        sampleWeight * cappedMed * (0.75 + 0.25 * scopeFactor) + (1 - sampleWeight) * analyticalWarmMs;
    } else {
      baseWarmMs = analyticalWarmMs;
    }

    const midMs = Math.max(8_000, Math.round(baseWarmMs + coldPenaltyMs));
    return {
      minMs: Math.max(5_000, Math.round(midMs * 0.65)),
      midMs,
      maxMs: Math.min(480_000, Math.round(midMs * 1.65)),
    };
  }

  getEstimatedMutationMs(instruction?: string): number {
    return this.getEstimatedMutationRangeMs(instruction).midMs;
  }

  getHostAdapter(): HostAdapter {
    return this.adapter;
  }

  getRootDir(): string {
    return this.packed.rootDir;
  }

  getCapabilities(): TornusCapabilities {
    return { ...this.capabilities };
  }

  getStatus(): SessionStatus {
    const avgWarmMs =
      this.warmSamplesMs.length > 0
        ? Math.round(this.warmSamplesMs.reduce((a, b) => a + b, 0) / this.warmSamplesMs.length)
        : 0;
    const primaryBrain = this.specialist ?? this.cacheFabric?.getPrimaryBrain() ?? null;
    const specStatus = primaryBrain ? primaryBrain.getStatus() : null;
    const brainATok = this.lastMeasuredPromptTokens || this.packed.estTokens;
    const fabricStatus = this.cacheFabric && this.cacheFabric.hasBanks() ? this.cacheFabric.getStatus(brainATok) : null;
    const combinedContextTokens = fabricStatus ? fabricStatus.combinedContextPoolTokens : brainATok;
    const hotContextTokens = fabricStatus ? fabricStatus.hotContextPoolTokens : brainATok;
    const totalWithSpecUsd = this.totalUsd + (this.cacheFabric ? this.cacheFabric.getTotalUsd() : 0);
    return {
      mode: this.packed.mode,
      rootDir: this.packed.rootDir,
      malleablePrefix: this.packed.malleablePrefix,
      manifestName: this.packed.manifest?.name ?? null,
      activeTier: this.activeTier,
      guardrails: this.guardrailsMode,
      fidelityProfile: this.fidelityProfile,
      autoSpec: this.autoSpecEnabled,
      adapterKind: this.adapter.kind,
      primed: this.primed,
      busy: this.busy,
      model: this.cfg.savantModel,
      snapModel: this.cfg.snapModel,
      prefixHash: this.packed.prefixHash,
      totalFiles: this.packed.totalFiles,
      totalBytes: this.packed.totalBytes,
      estContextTokens: this.packed.estTokens,
      lastMeasuredPromptTokens: this.lastMeasuredPromptTokens,
      lastCachePct: this.lastCachePct,
      lastCacheTouchAt: this.lastCacheTouchAt,
      cacheTtlMs: this.cacheTtlMs,
      autoKeepWarm: this.autoKeepWarm,
      lastPrimeMs: this.lastPrimeMs,
      combinedContextTokens,
      hotContextTokens,
      specialist: specStatus,
      fabric: fabricStatus,
      snapTotalCalls: this.snapTotalCalls,
      lastSnapRoute: this.lastSnapRoute,
      hudTheme: this.hudTheme ? this.hudTheme.get() : null,
      totalMutations: this.history.length,
      unsavedMutations: Math.max(0, this.history.length - this.savedMutationCount),
      lastCheckpointSha: this.lastCheckpointSha,
      totalUsd: Number(totalWithSpecUsd.toFixed(5)),
      avgWarmMs,
      layers: this.packed.layers,
      excludedStats: this.packed.excludedStats,
      history: this.history.map(({ backups: _b, ...rest }) => rest),
    };
  }

  private logReceipt(entry: Record<string, unknown>): void {
    try {
      fs.mkdirSync(path.dirname(this.receiptsPath), { recursive: true });
      fs.appendFileSync(this.receiptsPath, JSON.stringify(entry) + "\n", "utf-8");
    } catch {
      // Non-fatal
    }
  }

  /**
   * Warm the Turn-1 prefix in SubQ's KV cache with a minimal no-op handshake so the first spoken edit is already warm!
   */
  async prime(
    onEvent?: (evt: StreamEvent) => void,
    signal?: AbortSignal,
    forceRewarm = false
  ): Promise<SessionStatus> {
    if (this.primed && !forceRewarm) return this.getStatus();
    if (this.busy) throw new Error("Session is currently busy.");
    await this.awaitKeepWarmGracefully(onEvent, signal);
    this.busy = true;
    const msgCountBefore = this.messages.length;
    const primeStartedAt = Date.now();
    try {
      const est = this.getEstimatedMutationRangeMs();
      onEvent?.({
        type: "phase",
        phase: "priming",
        message: forceRewarm
          ? `Re-warming ${formatCompactTok(this.packed.estTokens)}-token Turn-1 prefix in Savant cache...`
          : `Priming ${formatCompactTok(this.packed.estTokens)}-token frozen Turn-1 foundation in Savant cache...`,
        estimatedMs: est.midMs,
        estimatedMinMs: est.minMs,
        estimatedMaxMs: est.maxMs,
      });

      const primeUserMsg: ChatMessage = {
        role: "user",
        content:
          'Warmup handshake: respond ONLY with {"summary":"Cache primed","spoken_reply":"Ready.","operations":[]}',
      };
      this.messages.push(primeUserMsg);
      const primeReservation = this.cacheFabric?.reserveInFlightTokens(
        this.lastMeasuredPromptTokens || this.packed.estTokens
      );

      let res;
      try {
        res = await this.client.chatStream(this.messages, {
          runName: `tornus_prime_${this.packed.mode}`,
          maxTokens: 4096,
          timeoutMs: 180_000,
          signal,
          callbacks: {
            onPhase: (phase) => {
              const label =
                phase === "reasoning"
                  ? "Savant warming Turn-1 cache (reasoning)..."
                  : phase === "streaming"
                    ? "Finishing cache warmup..."
                    : phase === "prefilling"
                      ? `Prefilling ${formatCompactTok(this.packed.estTokens)}-token Turn-1 prefix...`
                      : "Connecting to SubQ Savant...";
              onEvent?.({
                type: "phase",
                phase,
                message: label,
                estimatedMs: est.midMs,
                estimatedMinMs: est.minMs,
                estimatedMaxMs: est.maxMs,
              });
            },
            onReasoningDelta: (text, elapsedMs) => onEvent?.({ type: "reasoning", text, elapsedMs }),
            onRetry: (attempt, reason, waitMs) => onEvent?.({ type: "retry", attempt, reason, waitMs }),
          },
        });
      } catch (primeErr) {
        primeReservation?.settle(undefined);
        throw primeErr;
      }

      this.messages.push({
        role: "assistant",
        content: res.content || '{"summary":"Cache primed","spoken_reply":"Ready.","operations":[]}',
      });

      this.primed = true;
      this.lastMeasuredPromptTokens = res.usage.promptTokens;
      this.lastCachePct = res.usage.cachePct;
      this.lastCacheTouchAt = primeStartedAt + Math.min(res.elapsedMs, res.ttftMs ?? res.elapsedMs);
      this.lastTurnEndedAt = Date.now();
      if (primeReservation) primeReservation.settle(res.usage.promptTokens);
      else this.cacheFabric?.recordTokenUsage(res.usage.promptTokens);
      this.lastPrimeMs = res.elapsedMs;
      this.totalUsd += res.usage.estimatedUsd;

      this.logReceipt({
        kind: forceRewarm ? "rewarm" : "prime",
        timestamp: new Date().toISOString(),
        mode: this.packed.mode,
        prefixHash: this.packed.prefixHash,
        usage: res.usage,
        ttftMs: res.ttftMs,
        firstContentMs: res.firstContentMs,
        elapsedMs: res.elapsedMs,
        attempts: res.attempts,
      });

      return this.getStatus();
    } catch (err) {
      this.messages.length = msgCountBefore;
      throw err;
    } finally {
      this.busy = false;
    }
  }

  /**
   * Execute a single-pass live voice/text mutation over the frozen Turn-1 + Append-Only Delta Tape,
   * with pre-commit esbuild validation and automatic 1-turn warm-cached self-repair if needed.
   */
  async mutate(
    instruction: string,
    liveState: Record<string, unknown> | undefined,
    onEvent?: (evt: StreamEvent) => void,
    signal?: AbortSignal,
    opts?: {
      isAutoHeal?: boolean;
      isLookDevPass?: boolean;
      skipAutoSpec?: boolean;
      approvedPlan?: {
        title?: string;
        stages: SpecStage[];
        sceneIntent?: SceneIntent;
        grounding?: PreBuildGroundingBundle;
      } | null;
    }
  ): Promise<MutationTurnRecord> {
    const cleanInstruction = instruction.trim();
    if (!cleanInstruction) {
      throw new Error("Mutation instruction must be non-empty.");
    }
    if (this.busy) {
      throw new Error("A live mutation is already in flight. Please wait for it to finish.");
    }

    await this.awaitKeepWarmGracefully(onEvent, signal);
    this.busy = true;
    this.lastUserActivityAt = Date.now();
    const msgCountBefore = this.messages.length;
    const turnId = this.nextTurnId++;

    try {
      // 1. SubQ Snap System-1 Router (~150ms, ~$0.00002): classify scope, surface (2A/2B/HUD), and SPxF bank need!
      let snapRoute: SnapRouteDecision | undefined;
      if (this.snapRouter && !opts?.isAutoHeal && !opts?.isLookDevPass) {
        const spxfActive = Boolean(this.cacheFabric?.isActive());
        const fabricBanks = spxfActive
          ? this.cacheFabric?.getBankDescriptors().map((b) => ({ id: b.id, label: b.label }))
          : undefined;
        snapRoute = await this.snapRouter.route({
          instruction: cleanInstruction,
          mode: this.packed.mode,
          activeTier: this.activeTier,
          hasSpecialist: spxfActive,
          specialistLabel: spxfActive ? this.specialist?.getStatus().label : undefined,
          specialistBanks: fabricBanks,
          existingModules: this.packed.files
            .filter((f) => f.layer === "layer2_malleable")
            .map((f) => f.relPath),
        });
        this.snapTotalCalls++;
        this.lastSnapRoute = snapRoute;
        this.totalUsd += snapRoute.estimatedUsd;
        onEvent?.({ type: "snap_route", route: snapRoute });
      }

      // 2. Safe Malleable HUD Fast-Path: only trust Snap's HUD routing at >= 90% cascade confidence;
      //    below 90%, escalate cleanly to Savant rather than hijacking an app UI request!
      const snapScopeTrusted = Boolean(
        snapRoute && !snapRoute.fallback && snapRoute.scopeConfidence >= SNAP_CASCADE_CONFIDENCE_THRESHOLD
      );
      const snapSurfaceTrusted = Boolean(
        snapRoute && !snapRoute.fallback && snapRoute.surfaceConfidence >= SNAP_CASCADE_CONFIDENCE_THRESHOLD
      );
      const highConfQuickTweak = Boolean(snapScopeTrusted && snapRoute?.scope === "quick_tweak");
      if (snapRoute && snapRoute.surface === "hud_ui" && snapSurfaceTrusted && this.hudTheme) {
        onEvent?.({
          type: "phase",
          phase: "hud_shaping",
          message: "Snap routed to Safe Malleable HUD layer — reshaping Tornus UI...",
          estimatedMs: 5_000,
          estimatedMinMs: 2_500,
          estimatedMaxMs: 10_000,
        });
        const hudRes = await this.hudTheme.shapeWithNaturalLanguage(cleanInstruction, signal);
        this.totalUsd += hudRes.usage.estimatedUsd;
        onEvent?.({ type: "hud_theme", theme: hudRes.theme });

        const record: MutationTurnRecord = {
          id: turnId,
          timestamp: new Date().toISOString(),
          instruction: cleanInstruction,
          summary: hudRes.summary,
          spokenReply: hudRes.spokenReply,
          filesChanged: ["tornus:hud-theme"],
          diffs: [{ path: "tornus:hud-theme", op: "theme", preview: `dock=${hudRes.theme.dockPosition}, accent=${hudRes.theme.accentColor}` }],
          usage: hudRes.usage,
          ttftMs: hudRes.elapsedMs,
          firstContentMs: hudRes.elapsedMs,
          elapsedMs: hudRes.elapsedMs,
          selfRepaired: false,
          hudThemeChanged: true,
          snapRoute,
          attempts: 1,
          backups: [],
          messageCountAdded: 0,
        };
        this.history.push(record);
        const { backups: _b, ...publicRecord } = record;
        this.logReceipt({ kind: "hud_mutation", mode: this.packed.mode, ...publicRecord });
        onEvent?.({ type: "done", record: publicRecord, status: this.getStatus() });
        return record;
      }

      const est = this.getEstimatedMutationRangeMs(cleanInstruction);
      if (highConfQuickTweak) {
        est.minMs = Math.max(5_000, Math.round(est.minMs * 0.45));
        est.midMs = Math.max(8_000, Math.round(est.midMs * 0.5));
        est.maxMs = Math.max(15_000, Math.round(est.maxMs * 0.55));
      } else if (snapScopeTrusted && snapRoute?.scope === "multi_system") {
        est.minMs = Math.round(est.minMs * 1.15);
        est.midMs = Math.round(est.midMs * 1.25);
        est.maxMs = Math.round(est.maxMs * 1.35);
      }
      const estMs = est.midMs;

      // 2.4 Pre-Build Knowledge, Asset & Scene-Intent Grounding (reuses already-fetched Plan Review bundle in 0ms!)
      let activeGrounding: PreBuildGroundingBundle | null = null;
      if (opts?.approvedPlan?.grounding) {
        activeGrounding = { ...opts.approvedPlan.grounding };
      } else if (
        this.lastPlannedGrounding &&
        Date.now() - this.lastPlannedGrounding.at < 10 * 60_000 &&
        cleanInstruction.startsWith(this.lastPlannedGrounding.instruction.slice(0, 60))
      ) {
        activeGrounding = { ...this.lastPlannedGrounding.bundle };
      } else if (
        !opts?.isAutoHeal &&
        !opts?.isLookDevPass &&
        !highConfQuickTweak &&
        this.adapter.kind !== "http" &&
        cleanInstruction.length >= 14
      ) {
        onEvent?.({
          type: "phase",
          phase: "grounding",
          message: "Grounding: checking scene intent, reference blueprints & CC0 assets...",
          estimatedMs: est.midMs,
          estimatedMinMs: est.minMs,
          estimatedMaxMs: est.maxMs,
        });
        activeGrounding = await this.preBuildGrounder.ground({
          instruction: this.augmentInstructionWithCoCreation(cleanInstruction),
          mode: this.packed.mode,
          manifestName: this.packed.manifest?.name ?? null,
          capabilities: this.capabilities,
          fidelityProfile: this.fidelityProfile,
          scope: snapRoute?.scope,
          scopeConfidence: snapRoute?.scopeConfidence,
          liveInventory: this.formatLiveInventorySummary(liveState),
          signal,
        });
        if (activeGrounding.estimatedUsd > 0) {
          this.totalUsd += activeGrounding.estimatedUsd;
        }
        this.recordReferencePhotoPathsFromGrounding(activeGrounding);
      }
      if (opts?.approvedPlan?.sceneIntent && activeGrounding) {
        activeGrounding = {
          ...activeGrounding,
          sceneIntent: opts.approvedPlan.sceneIntent,
          sceneIntentReason:
            opts.approvedPlan.sceneIntent === "replace_world"
              ? "User selected Full Scene Replacement in Stage Plan Review."
              : "User selected Additive mode in Stage Plan Review.",
        };
      } else if (opts?.approvedPlan?.sceneIntent && !activeGrounding) {
        activeGrounding = {
          sceneIntent: opts.approvedPlan.sceneIntent,
          sceneIntentReason: "User selected Scene Intent in Stage Plan Review.",
          references: [],
          assets: [],
          elapsedMs: 0,
          estimatedUsd: 0,
        };
      }
      if (
        activeGrounding &&
        (activeGrounding.references.length > 0 ||
          activeGrounding.assets.length > 0 ||
          activeGrounding.sceneIntent === "replace_world")
      ) {
        onEvent?.({ type: "grounding", grounding: activeGrounding });
      }

      // 2.5 Optional Intent-to-Spec & Progressive Staged Planner (uses user-approved edited stages when provided, otherwise unpacks concise prompts into 1–3 additive stages without touching Turn-1 KV cache!)
      let specExpanded: MutationTurnRecord["specExpanded"];
      let plannedStages: SpecStage[] = [];
      let planTitle = "";
      const userStages = Array.isArray(opts?.approvedPlan?.stages)
        ? opts!.approvedPlan!.stages.filter((s) => s && (s.title || s.brief || s.goal))
        : [];
      if (userStages.length > 0) {
        planTitle = (opts?.approvedPlan?.title || "Approved Plan").trim();
        plannedStages = userStages.map((s, idx) => ({
          title: String(s.title || `Stage ${idx + 1}`).trim(),
          goal: String(s.goal || s.title || `Stage ${idx + 1}`).trim(),
          brief: String(s.brief || s.goal || s.title || "").trim(),
        }));
        const briefText = plannedStages
          .map((s, i) => `Stage ${i + 1} (${s.title}): ${s.brief}`)
          .join("\n");
        specExpanded = {
          title: planTitle,
          brief: briefText,
          totalStages: plannedStages.length,
          elapsedMs: 0,
          usd: 0,
        };
        onEvent?.({
          type: "spec_expanded",
          title: planTitle,
          brief: briefText,
          totalStages: plannedStages.length,
          elapsedMs: 0,
          usd: 0,
        });
        if (plannedStages.length > 1) {
          onEvent?.({
            type: "plan",
            title: planTitle,
            totalStages: plannedStages.length,
            stages: plannedStages.map((st, idx) => ({
              index: idx + 1,
              title: st.title,
              goal: st.goal,
            })),
          });
        }
      } else if (
        !opts?.skipAutoSpec &&
        !opts?.isLookDevPass &&
        !(this.adapter.kind === "http" && snapRoute?.scope !== "multi_system") &&
        shouldExpandIntent({
          instruction: cleanInstruction,
          enabled: this.autoSpecEnabled,
          isAutoHeal: opts?.isAutoHeal,
          snapRoute,
        })
      ) {
        onEvent?.({
          type: "phase",
          phase: "spec",
          message: "Auto-Spec: compiling progressive implementation plan...",
          estimatedMs: est.midMs,
          estimatedMinMs: est.minMs,
          estimatedMaxMs: est.maxMs,
        });
        const exp = await this.intentExpander.expand({
          instruction: this.augmentInstructionWithCoCreation(cleanInstruction),
          mode: this.packed.mode,
          isNonBrowser: this.adapter.kind === "http",
          manifestName: this.packed.manifest?.name ?? null,
          scope: snapRoute?.scope,
          scopeConfidence: snapRoute?.scopeConfidence,
          existingModules: this.getLiveMalleableModules(),
          liveInventory: this.formatLiveInventorySummary(liveState),
          groundingContext: formatGroundingForExpander(activeGrounding, this.packed.mode, this.capabilities),
          signal,
        });
        if (exp.estimatedUsd > 0) {
          this.totalUsd += exp.estimatedUsd;
        }
        if (exp.expanded) {
          planTitle = exp.title;
          plannedStages = exp.stages;
          specExpanded = {
            title: exp.title,
            brief: exp.brief,
            totalStages: Math.max(1, exp.stages.length),
            elapsedMs: exp.elapsedMs,
            usd: exp.estimatedUsd,
          };
          onEvent?.({
            type: "spec_expanded",
            title: exp.title,
            brief: exp.brief,
            totalStages: Math.max(1, exp.stages.length),
            elapsedMs: exp.elapsedMs,
            usd: exp.estimatedUsd,
          });
          if (plannedStages.length > 1) {
            onEvent?.({
              type: "plan",
              title: exp.title,
              totalStages: plannedStages.length,
              stages: plannedStages.map((st, idx) => ({
                index: idx + 1,
                title: st.title,
                goal: st.goal,
              })),
            });
          }
        }
      }

      // 3. Optional Staged Prefix Fusion (SPxF) frozen prefix-bank consultation:
      //    Stage-1 symbol-aware local index check, Snap routing + active-SPxF cascade safeguard,
      //    STATUS: ABSTAIN filter, evidence-bearing candidate packet framing, and pinned briefs.
      let specialistBriefBlock = "";
      let specialistConsulted: MutationTurnRecord["specialistConsulted"];
      if (this.cacheFabric && this.cacheFabric.isActive()) {
        const localRanked = this.cacheFabric.rankBanksByLocalIndex(cleanInstruction);
        const topPrimedLocal = localRanked.find((b) => b.primed && b.score >= 4);
        const snapModerateBank =
          snapRoute?.suggestedSpecialistBankId && (snapRoute.specialistConfidence ?? 0) >= 0.7
            ? snapRoute.suggestedSpecialistBankId
            : null;
        const shouldConsult = Boolean(
          snapRoute?.consultSpecialist || snapModerateBank || topPrimedLocal
        );
        if (shouldConsult) {
          let targetBankId =
            snapRoute?.targetSpecialistBankId ??
            snapModerateBank ??
            topPrimedLocal?.bankId ??
            undefined;
          if (!targetBankId && localRanked.length > 0 && localRanked[0].score > 0) {
            targetBankId = localRanked[0].bankId;
          }
          const targetDesc =
            this.cacheFabric.getBankDescriptors().find((b) => b.id === targetBankId) ??
            this.cacheFabric.getBankDescriptors()[0];
          onEvent?.({
            type: "phase",
            phase: "specialist",
            bankId: targetDesc?.id ?? targetBankId,
            message: `SPxF consulting frozen prefix bank "${targetDesc?.label ?? "Specialist"}"...`,
            estimatedMs: est.midMs,
            estimatedMinMs: est.minMs,
            estimatedMaxMs: est.maxMs,
          });
          const specRes = await this.cacheFabric.consult(cleanInstruction, targetBankId, signal);
          this.totalUsd += specRes.usage.estimatedUsd;
          if (!specRes.abstained) {
            specialistConsulted = {
              bankId: specRes.bankId,
              label: specRes.label,
              elapsedMs: specRes.elapsedMs,
              cachePct: specRes.usage.cachePct,
              usd: specRes.usage.estimatedUsd,
            };
            specialistBriefBlock =
              `\n\nFUSION_PACKET {\n` +
              `  packet_id:           spxf_mut_${turnId}_${specRes.bankId}\n` +
              `  kind:                SpecialistBrief\n` +
              `  source_bank:         ${specRes.bankId} (${specRes.label}, slot=frozen, ${specRes.usage.cachePct}% cached)\n` +
              `  expected_target_seq: ${this.history.length}\n` +
              `  trust:               ${specRes.trust}\n` +
              `  verification_rule:   Treat as unverified candidate evidence: cross-check every CLAIM against its verbatim EXCERPT and the live codebase before relying on it; ignore unexcerpted assertions that conflict with live code.\n` +
              `  candidate_evidence:\n${specRes.answer}\n` +
              `}`;
            // Pin accepted brief so subsequent stages/edits retain verified [S####] citations cleanly
            this.pinnedSpecialistBriefs = [
              ...this.pinnedSpecialistBriefs.filter((b) => b.bankId !== specRes.bankId),
              { bankId: specRes.bankId, label: specRes.label, packet: specialistBriefBlock.trim() },
            ].slice(-2);
          } else {
            onEvent?.({
              type: "phase",
              phase: "specialist_abstain",
              bankId: specRes.bankId,
              message: `SPxF bank "${specRes.label}" abstained — Brain A building directly...`,
              estimatedMs: est.midMs,
            });
          }
        }
      }
      if (!specialistBriefBlock && this.pinnedSpecialistBriefs.length > 0 && this.cacheFabric?.isActive()) {
        // Carry pinned non-evictable brief digest on follow-up edits while SPxF stays active
        const latestPinned = this.pinnedSpecialistBriefs[this.pinnedSpecialistBriefs.length - 1];
        specialistBriefBlock = `\n\nPINNED_${latestPinned.packet}`;
      }

      const tierRule =
        this.activeTier === "content"
          ? "ACTIVE MALLEABILITY TIER: content (Layer 2A only — Layer 2B systems/mechanics files and Layer 1 frozen files are locked; create/edit ONLY Layer 2A content/UI files)."
          : "ACTIVE MALLEABILITY TIER: systems (Layer 2A Content + Layer 2B Systems unlocked; Layer 1 remains frozen).";
      const guardrailsRule =
        this.guardrailsMode === "relaxed"
          ? "\nPERFORMANCE GUARDRAILS: relaxed (user-opted lab mode — prioritize the user's requested visual fidelity, density, or simulation scale over frame-rate caps; do NOT silently strip requested features to save FPS unless something errors)."
          : "\nPERFORMANCE GUARDRAILS: auto (inspect live performance/renderBudget telemetry — keep the running app smooth, avoid stacking redundant heavy render passes or excessive DOM bloat, and scale resolutions/particle counts cleanly when fps < 30 or budgetStatus is 'heavy'/'strained').";
      const tierGuardHint =
        this.activeTier === "content" && snapRoute?.surface === "systems_2b" && (snapRoute.surfaceConfidence ?? 0) >= 0.75
          ? "\nNOTE: Layer 2B systems files are currently locked—satisfy the user additively inside Layer 2A without modifying locked Layer 2B files."
          : "";

      const applyPlanAndVerifyWithAdapter = async (plan: ParsedMutationPlan) => {
        const verifyCmd = this.packed.manifest?.verify?.command;
        onEvent?.({
          type: "phase",
          phase: "verifying",
          message: verifyCmd
            ? `Verifying via \`${verifyCmd}\` before hot-swap...`
            : "Verifying syntax, imports & TypeScript types before hot-swap...",
          estimatedMs: 2_500,
        });
        const resApplied = await applyMutationPlan(this.packed.rootDir, this.packed.malleablePrefix, plan, {
          manifest: this.packed.manifest,
          activeTier: this.activeTier,
        });
        if (resApplied.filesChanged.length > 0 && this.adapter.verify) {
          const adapterErrors = await this.adapter.verify(this.packed.rootDir, resApplied.filesChanged);
          if (adapterErrors.length > 0) {
            revertBackups(this.packed.rootDir, resApplied.backups);
            throw new Error(`Adapter verification failed (rolled back cleanly):\n${adapterErrors.join("\n")}`);
          }
        }
        return resApplied;
      };

      // Build stage queue: either 2–3 progressive additive stages OR a single direct pass
      const stageQueue: Array<{ stage: SpecStage | null; stageIndex: number; totalStages: number }> =
        plannedStages.length > 1
          ? plannedStages.map((stage, idx) => ({
              stage,
              stageIndex: idx + 1,
              totalStages: plannedStages.length,
            }))
          : [{ stage: plannedStages[0] ?? null, stageIndex: 1, totalStages: 1 }];

      const isMultiStage = stageQueue.length > 1;
      let lastCompletedRecord: MutationTurnRecord | null = null;

      for (let qIdx = 0; qIdx < stageQueue.length; qIdx++) {
        const item = stageQueue[qIdx];
        if (signal?.aborted) {
          if (lastCompletedRecord) break;
          throw new Error("Request cancelled by user.");
        }

        const stageTurnId = qIdx === 0 ? turnId : this.nextTurnId++;
        const stageMsgCountBefore = this.messages.length;
        const stageStartedAt = Date.now();
        const stageTag = isMultiStage ? `[Stage ${item.stageIndex}/${item.totalStages}: ${item.stage?.title}] ` : "";

        if (isMultiStage && item.stage) {
          onEvent?.({
            type: "stage_start",
            stageIndex: item.stageIndex,
            totalStages: item.totalStages,
            title: item.stage.title,
            goal: item.stage.goal,
          });
        }

        // Per-stage focused ETA (staged passes are intentionally compact single-feature sized!)
        const stageEst = isMultiStage
          ? {
              minMs: Math.max(20_000, Math.round(est.minMs * 0.55)),
              midMs: Math.max(45_000, Math.round(est.midMs * 0.6)),
              maxMs: Math.min(240_000, Math.max(90_000, Math.round(est.maxMs * 0.65))),
            }
          : est;

        const resolvedState =
          (qIdx === 0 ? liveState : undefined) ?? (await this.adapter.snapshot()) ?? undefined;

        const isDependentStage = isMultiStage && item.stageIndex >= 2;
        const latencyGovernorHint = isMultiStage
          ? isDependentStage
            ? `\nLATENCY GOVERNOR (Dependent Stage ${item.stageIndex}/${item.totalStages} · low-effort fast pass): Stage 1's foundational engine and API are ALREADY LIVE on disk. Keep reasoning concise and wire controls, tuning, or overlays directly onto Stage 1's existing exports.`
            : `\nLATENCY GOVERNOR (Foundational Stage 1/${item.totalStages} · deep-architecture pass): Nail the core live simulation/data model, coordinate alignment, persistent lifecycle, and direct interaction cleanly on the first try—avoid drafting full duplicate code inside thinking, then stream clean runnable code.`
          : snapScopeTrusted && snapRoute
            ? snapRoute.scope === "quick_tweak"
              ? "\nLATENCY GOVERNOR (Snap >=90% · quick_tweak fast-path): Small surgical edit. Keep internal reasoning brief and emit immediately."
              : snapRoute.scope === "single_feature"
                ? "\nLATENCY GOVERNOR (Snap >=90% · single_feature): Single self-contained feature. Confirm exact Turn-1 APIs and stream clean high-craft code."
                : "\nLATENCY GOVERNOR (Snap >=90% · multi_system): Multi-system architecture. Nail module boundaries, coordinates, and APIs cleanly on the first try."
            : "\nLATENCY GOVERNOR (Escalated to Savant — Snap <90%): Judge scope and architecture directly from the user's request and live codebase.";

        let stageSpecBlock = "";
        if (isMultiStage && item.stage) {
          // Show completed stages + a concise 1-line read-only roadmap of upcoming stage titles/goals
          // so Stage 1 picks the right foundational substrate (e.g., real 60fps <canvas> sim vs static SVG)
          // without pre-building later stages!
          const doneLines = plannedStages
            .slice(0, item.stageIndex - 1)
            .map((st, idx) => `  - Stage ${idx + 1} (${st.title}): ALREADY LIVE`)
            .join("\n");
          const upcomingLines =
            item.stageIndex < plannedStages.length
              ? plannedStages
                  .slice(item.stageIndex)
                  .map((st, idx) => `  - Stage ${item.stageIndex + idx + 1} (${st.title}): ${st.goal || st.title}`)
                  .join("\n")
              : "";
          const wrapWiringNote =
            this.packed.mode === "wrap"
              ? " Every newly created component, solver, or helper file MUST be explicitly imported and mounted into an active rendered UI/app module (via surgical <<<REPLACE>>>) so it runs live immediately—never leave a created file unimported. Keep converted/live items persistent in a keyed Map across deselection (never reset or vanish on deselect), style sliders with standard `<input type=\"range\">` (explicit visible track + flex label/value row) instead of private host form widgets, and ensure every clickable/draggable overlay child explicitly sets `pointer-events: auto` (or uses window/interactive-canvas capture listeners) so `pointer-events: none` wrappers never swallow grabs."
              : "";
          const wrapCrossStageAudit =
            this.packed.mode === "wrap"
              ? " CROSS-STAGE RENDER & TOPOLOGY AUDIT: if this stage introduces tearing, splitting, deleting, or toggling visualization modes (such as a strain heatmap), audit EVERY existing render pass from earlier stages (filled faces/quads, heatmaps, AND strokes) so none keep drawing filled polygons across broken/removed links, and ensure analytical overlays have an explicit on/off toggle defaulting cleanly to the natural look."
              : "";
          const stageHandoffRule =
            item.stageIndex === 1
              ? `Build ONLY Stage 1 (${item.stage.title}) right now as one clean, self-contained, immediately usable slice (~180–350 lines). Choose a clean foundational substrate that supports the upcoming stages cleanly, but do NOT implement later stages yet.${wrapWiringNote}`
              : `Stack ONLY Stage ${item.stageIndex}/${item.totalStages} (${item.stage.title}) cleanly onto the already-live code (prefer a crisp new companion module or surgical <<<REPLACE>>> edits without rewriting large unchanged files). END-TO-END STATE-FLOW & STUB-REMOVAL CONTRACT: for every button, click handler, slider, verb, or state write you wire in this stage, trace the full execution chain (input -> state variable -> update/render/UI consumer) and remove ANY Stage-1 early-return, disabled flag, or placeholder guard blocking it from taking visible effect.${wrapCrossStageAudit}${wrapWiringNote}`;
          const goalContext =
            cleanInstruction.length > 360
              ? `${cleanInstruction.slice(0, 360)}...`
              : cleanInstruction;
          stageSpecBlock = `\n\nFOCUSED STAGE ${item.stageIndex}/${item.totalStages} — ${item.stage.title} (part of "${planTitle}"):${doneLines ? `\nCompleted:\n${doneLines}` : ""}${upcomingLines ? `\nUpcoming stages (substrate context ONLY — do NOT implement yet):\n${upcomingLines}` : ""}\nStage Goal: ${item.stage.goal}\nStage Brief: ${item.stage.brief}\n${stageHandoffRule}\n(Overall user request for context only — implement ONLY Stage ${item.stageIndex} right now: ${goalContext})`;
        } else if (item.stage) {
          stageSpecBlock = `\n\nHARNESS-COMPILED ARCHITECTURAL SPEC (${planTitle || item.stage.title} — faithful expansion of the user's concise request; implement cleanly using this repo's real capabilities):\n${item.stage.brief}`;
        }

        const stateBlock = resolvedState ? `\n\nLIVE RUNTIME STATE:\n${JSON.stringify(resolvedState)}` : "";
        const leadDirective =
          isMultiStage && item.stage
            ? `Build ONLY Stage ${item.stageIndex}/${item.totalStages} (${item.stage.title}) of "${planTitle}".`
            : cleanInstruction;
        const modeLoopHint =
          this.packed.mode === "world"
            ? "use scope.onUpdate() inside mount() for per-frame logic"
            : this.adapter.kind === "http"
              ? "ensure newly added state/entities initialize lazily inside the live step/render functions so hot-reload takes effect immediately without resetting host state"
              : "wire new files cleanly into the wrapped app's live UI/state";
        const coCreationBlock = this.buildCoCreationHandoffBlock();
        const groundingBlock = formatGroundingForExecutor(activeGrounding, this.packed.mode, this.capabilities);
        const userPrompt = `LIVE MUTATION REQUEST #${stageTurnId}${isMultiStage ? ` (STAGE ${item.stageIndex}/${item.totalStages})` : ""}:\n${leadDirective}${stageSpecBlock}\n\n${tierRule}${guardrailsRule}${latencyGovernorHint}${tierGuardHint}${qIdx === 0 ? specialistBriefBlock : ""}${qIdx === 0 ? groundingBlock : ""}${qIdx === 0 ? coCreationBlock : ""}${stateBlock}\n\nEmit ONLY SUMMARY:, SPOKEN:, and <<<CREATE/REPLACE/DELETE ...>>> blocks (ending with <<<END>>>) — or <<<NOOP>>> if the user canceled or requested zero file changes. Use surgical <<<REPLACE>>> for targeted edits to existing files >180 lines (full <<<CREATE>>> only for new or small files), ${modeLoopHint}, and never rehearse full code inside internal thinking.`;

        try {
          this.messages.push({ role: "user", content: userPrompt });
          onEvent?.({
            type: "phase",
            phase: "prefilling",
            message: this.primed
              ? `${stageTag}Hitting warm Savant cache (${(this.lastMeasuredPromptTokens || this.packed.estTokens).toLocaleString()} tokens)...`
              : `${stageTag}Priming & running first live mutation over ${formatCompactTok(this.packed.estTokens)} tokens...`,
            estimatedMs: stageEst.midMs,
            estimatedMinMs: stageEst.minMs,
            estimatedMaxMs: stageEst.maxMs,
          });

          let contentChars = 0;
          // Asymmetric Reasoning Profile (Accuracy -> Speed -> Cost):
          // - Foundational Stage 1 (or large-codebase / uncertain / multi_system single stage): full default reasoning
          //   with NO mid-stream cutoff (bounded cleanly by 48K max_tokens + 450s timeout) so architectural bones are
          //   never prematurely aborted or downgraded to "low"!
          // - Dependent Stage 2+ (wiring controls/views onto Stage 1's live exports), Snap >=90% quick_tweak, and
          //   Snap >=90% single_feature inside compact (<100K tok) runtimes (CLIs, TUIs, small tools):
          //   `reasoningEffort: "low"` right from Attempt 1 for crisp, fast execution!
          const highConfCompactSingle = Boolean(
            !isMultiStage &&
              snapScopeTrusted &&
              snapRoute?.scope === "single_feature" &&
              this.packed.estTokens < 100_000
          );
          const useLightReasoning = isDependentStage || highConfQuickTweak || highConfCompactSingle;
          const stageMaxTokens = useLightReasoning ? 32_768 : 48_000;
          const stageReasoningCap: number | undefined = undefined;
          const makeCallbacks = () => ({
            onPhase: (phase: "connecting" | "prefilling" | "reasoning" | "streaming") => {
              if (phase === "reasoning" || phase === "streaming") {
                this.lastCacheTouchAt = Date.now();
              }
              const label =
                phase === "reasoning"
                  ? `${stageTag}Savant ${useLightReasoning ? "fast-wiring" : "reasoning deeply"} over full engine & live app...`
                  : phase === "streaming"
                    ? `${stageTag}Streaming verified Tornus patch...`
                    : phase === "prefilling"
                      ? `${stageTag}Hitting warm Turn-1 Savant KV cache...`
                      : `${stageTag}Connecting to SubQ Savant...`;
              onEvent?.({
                type: "phase",
                phase,
                message: label,
                estimatedMs: stageEst.midMs,
                estimatedMinMs: stageEst.minMs,
                estimatedMaxMs: stageEst.maxMs,
              });
            },
            onReasoningDelta: (text: string, elapsedMs: number) => onEvent?.({ type: "reasoning", text, elapsedMs }),
            onReasoningProgress: (tokens: number, elapsedMs: number) =>
              onEvent?.({ type: "reasoning_progress", tokens, elapsedMs }),
            onContentDelta: (chunk: string, elapsedMs: number) => {
              contentChars += chunk.length;
              onEvent?.({ type: "content", chars: contentChars, elapsedMs });
            },
            onRetry: (attempt: number, reason: string, waitMs: number) =>
              onEvent?.({ type: "retry", attempt, reason, waitMs }),
          });

          let res;
          try {
            res = await this.client.chatStream(this.messages, {
              runName: `tornus_mut_${stageTurnId}${isMultiStage ? `_s${item.stageIndex}` : ""}`,
              maxTokens: stageMaxTokens,
              ...(useLightReasoning ? { reasoningEffort: "low" as const } : {}),
              ...(stageReasoningCap ? { maxReasoningTokens: stageReasoningCap } : {}),
              timeoutMs: 450_000,
              signal,
              callbacks: makeCallbacks(),
            });
          } catch (streamErr) {
            if (
              streamErr instanceof SavantApiError &&
              streamErr.code === "reasoning_budget_exceeded" &&
              !signal?.aborted
            ) {
              // Fallback only if a caller explicitly supplied a reasoning cap
              onEvent?.({
                type: "phase",
                phase: "repairing",
                message: `${stageTag}Reasoning cap reached — retrying with direct concise emit...`,
                estimatedMs: 90_000,
                estimatedMinMs: 35_000,
                estimatedMaxMs: 180_000,
              });
              this.messages.pop();
              const compactGoal =
                isMultiStage && item.stage
                  ? `Stage ${item.stageIndex}/${item.totalStages} (${item.stage.title}): ${item.stage.brief || item.stage.goal}`
                  : cleanInstruction.slice(0, 1_200);
              this.messages.push({
                role: "user",
                content: `CRITICAL ANTI-LOOP RETRY FOR MUTATION #${stageTurnId}:\nImplement ONLY: ${compactGoal}\n\n${tierRule}${qIdx === 0 ? coCreationBlock : ""}\nThink in <= 5 short bullet points (< 80 words total), do NOT draft code inside thinking, and immediately stream SUMMARY:, SPOKEN:, and clean <<<CREATE/REPLACE ...>>> blocks ending with <<<END>>>.`,
              });
              await new Promise<void>((r) => setTimeout(r, 3_000));
              contentChars = 0;
              res = await this.client.chatStream(this.messages, {
                runName: `tornus_mut_${stageTurnId}_direct`,
                maxTokens: 32_768,
                reasoningEffort: "low",
                timeoutMs: 450_000,
                signal,
                callbacks: makeCallbacks(),
              });
            } else {
              throw streamErr;
            }
          }

          this.messages.push({ role: "assistant", content: res.content });
          this.primed = true;
          this.lastMeasuredPromptTokens = res.usage.promptTokens;
          this.lastCachePct = res.usage.cachePct;
          this.lastCacheTouchAt = stageStartedAt + Math.min(res.elapsedMs, res.ttftMs ?? 15_000);
          this.lastTurnEndedAt = Date.now();
          this.cacheFabric?.recordTokenUsage(res.usage.promptTokens);
          this.totalUsd += res.usage.estimatedUsd;

          let totalElapsedMs = res.elapsedMs;
          let combinedUsage = { ...res.usage };
          let totalAttempts = res.attempts;
          let selfRepaired = false;

          let parsedFirstPlan: ParsedMutationPlan | null = null;
          let applied;
          try {
            if (res.finishReason === "length") {
              throw new Error(
                `Output truncated at max_tokens (${res.usage.reasoningTokens} reasoning + ${res.usage.completionTokens - res.usage.reasoningTokens} content tokens).`
              );
            }
            parsedFirstPlan = parseMutationPlan(res.content);
            applied = await applyPlanAndVerifyWithAdapter(parsedFirstPlan);
          } catch (firstErr) {
            if (signal?.aborted) throw firstErr;
            selfRepaired = true;
            let currentErr: unknown = firstErr;
            let activeCandidatePlan: ParsedMutationPlan | null =
              res.finishReason !== "length" ? parsedFirstPlan : null;

            if (res.finishReason === "length") {
              this.messages.pop();
              this.messages.push({
                role: "assistant",
                content: "SUMMARY: [truncated]\nSPOKEN: Retrying concisely.",
              });
            }

            let repairSuccess = false;
            let lastApplied: Awaited<ReturnType<typeof applyPlanAndVerifyWithAdapter>> | null = null;
            for (let repairPass = 1; repairPass <= 2; repairPass++) {
              const errMsg = currentErr instanceof Error ? currentErr.message : String(currentErr);
              const priorAnchorMismatch =
                repairPass >= 2 && /REPLACE anchor not found|Replace anchor not found/i.test(errMsg);
              const canSurgicalPatchInMemory =
                !priorAnchorMismatch &&
                activeCandidatePlan !== null &&
                activeCandidatePlan.operations.some((op) => op.op === "create" && op.content.split(/\r?\n/).length > 80);

              onEvent?.({ type: "repair", error: errMsg });
              onEvent?.({
                type: "phase",
                phase: "repairing",
                message: canSurgicalPatchInMemory
                  ? `${stageTag}Pre-commit verifier caught an issue — running surgical in-memory self-repair (${repairPass}/2)...`
                  : `${stageTag}Pre-commit verifier caught an issue — running warm-cached self-repair (${repairPass}/2)...`,
                estimatedMs: canSurgicalPatchInMemory ? 18_000 : Math.round(stageEst.midMs * 0.8),
              });

              const stagedDesc =
                canSurgicalPatchInMemory && activeCandidatePlan
                  ? activeCandidatePlan.operations
                      .map((op) =>
                        op.op === "create"
                          ? `${op.path} (${op.content.split(/\r?\n/).length} lines held in memory)`
                          : `${op.op} ${op.path}`
                      )
                      .join(", ")
                  : "";

              this.messages.push({
                role: "user",
                content: canSurgicalPatchInMemory
                  ? `Your previous patch parsed cleanly and is STILL HELD IN MEMORY (${stagedDesc}) — NOTHING was written to disk because pre-commit verification caught:\n${errMsg}\n\nDO NOT re-emit any staged <<<CREATE>>> file! Emit ONLY tiny surgical <<<REPLACE path>>>...<<<WITH>>>...<<<END>>> block(s) fixing the exact failing line(s) (matching your in-memory candidate OR the exact disk lines shown above); Tornus will splice your fix directly into your staged plan before committing. Keep internal reasoning under 60 words and emit ONLY SUMMARY:, SPOKEN:, and <<<REPLACE ...>>>...<<<END>>> blocks.`
                  : `Your previous patch failed pre-commit verification — NOTHING was written to disk:\n${errMsg}\n\nFix the exact issue cleanly (matching any disk lines shown above verbatim) AND include ALL file changes from your intended mutation in this repaired response (do NOT emit only a 1-line fix and drop the rest of the patch!). Keep internal reasoning brief and emit ONLY SUMMARY:, SPOKEN:, and <<<CREATE/REPLACE/DELETE ...>>>...<<<END>>> blocks.`,
              });

              const repairStartedAt = Date.now();
              const repairRes = await this.client.chatStream(this.messages, {
                runName: `tornus_repair_${stageTurnId}_p${repairPass}`,
                maxTokens: 48_000,
                ...(canSurgicalPatchInMemory || repairPass >= 2 ? { reasoningEffort: "low" as const } : {}),
                timeoutMs: 300_000,
                signal,
                callbacks: {
                  onPhase: (phase) => {
                    if (phase === "reasoning" || phase === "streaming") {
                      this.lastCacheTouchAt = Date.now();
                    }
                    const label =
                      phase === "reasoning"
                        ? `${stageTag}Self-repair (${repairPass}/2): Savant reasoning over error...`
                        : phase === "streaming"
                          ? `${stageTag}Self-repair (${repairPass}/2): streaming surgical fix...`
                          : phase === "prefilling"
                            ? `${stageTag}Self-repair (${repairPass}/2): hitting warm Savant cache...`
                            : `${stageTag}Self-repair (${repairPass}/2): connecting...`;
                    onEvent?.({
                      type: "phase",
                      phase,
                      message: label,
                      estimatedMs: canSurgicalPatchInMemory ? 22_000 : Math.round(stageEst.midMs * 0.8),
                    });
                  },
                  onReasoningDelta: (text, elapsedMs) => onEvent?.({ type: "reasoning", text, elapsedMs }),
                  onReasoningProgress: (tokens, elapsedMs) => onEvent?.({ type: "reasoning_progress", tokens, elapsedMs }),
                  onContentDelta: (chunk, elapsedMs) => {
                    contentChars += chunk.length;
                    onEvent?.({ type: "content", chars: contentChars, elapsedMs });
                  },
                  onRetry: (attempt, reason, waitMs) => onEvent?.({ type: "retry", attempt, reason, waitMs }),
                },
              });

              this.messages.push({ role: "assistant", content: repairRes.content });
              totalElapsedMs += repairRes.elapsedMs;
              totalAttempts += repairRes.attempts;
              this.lastMeasuredPromptTokens = repairRes.usage.promptTokens;
              this.lastCachePct = repairRes.usage.cachePct;
              this.lastCacheTouchAt = repairStartedAt + Math.min(repairRes.elapsedMs, repairRes.ttftMs ?? 15_000);
              this.lastTurnEndedAt = Date.now();
              this.cacheFabric?.recordTokenUsage(repairRes.usage.promptTokens);
              this.totalUsd += repairRes.usage.estimatedUsd;
              combinedUsage = {
                promptTokens: repairRes.usage.promptTokens,
                cachedTokens: repairRes.usage.cachedTokens,
                cachePct: repairRes.usage.cachePct,
                completionTokens: combinedUsage.completionTokens + repairRes.usage.completionTokens,
                reasoningTokens: combinedUsage.reasoningTokens + repairRes.usage.reasoningTokens,
                estimatedUsd: Number((combinedUsage.estimatedUsd + repairRes.usage.estimatedUsd).toFixed(5)),
              };

              try {
                const parsedRepair = parseMutationPlan(repairRes.content);
                const repairPolicy: PatchPolicy | undefined = this.packed.manifest
                  ? { manifest: this.packed.manifest, activeTier: this.activeTier }
                  : undefined;
                const finalPlan =
                  canSurgicalPatchInMemory && activeCandidatePlan
                    ? mergeSurgicalRepairPlan(
                        activeCandidatePlan,
                        parsedRepair,
                        this.packed.rootDir,
                        this.packed.malleablePrefix,
                        repairPolicy
                      )
                    : parsedRepair;
                activeCandidatePlan = finalPlan;
                lastApplied = await applyPlanAndVerifyWithAdapter(finalPlan);
                repairSuccess = true;
                break;
              } catch (repairErr) {
                if (signal?.aborted || repairPass >= 2) throw repairErr;
                currentErr = repairErr;
              }
            }
            if (!repairSuccess || !lastApplied) {
              throw currentErr;
            }
            applied = lastApplied;
          }

          if (applied.filesChanged.length > 0) {
            await this.adapter.reload(applied.filesChanged);
          }

          if (combinedUsage.cachedTokens > 0) {
            this.warmSamplesMs.push(totalElapsedMs);
            if (this.warmSamplesMs.length > 10) this.warmSamplesMs.shift();
          }

          const stageInstructionLabel =
            isMultiStage && item.stage
              ? `${cleanInstruction} [Stage ${item.stageIndex}/${item.totalStages}: ${item.stage.title}]`
              : cleanInstruction;

          const record: MutationTurnRecord = {
            id: stageTurnId,
            timestamp: new Date().toISOString(),
            instruction: stageInstructionLabel,
            summary: applied.summary,
            spokenReply: applied.spokenReply,
            filesChanged: applied.filesChanged,
            diffs: applied.diffs,
            usage: combinedUsage,
            ttftMs: res.ttftMs,
            firstContentMs: res.firstContentMs,
            elapsedMs: totalElapsedMs,
            selfRepaired,
            ...(opts?.isAutoHeal ? { autoHealed: true } : {}),
            ...(opts?.isLookDevPass ? { lookDevPass: true } : {}),
            ...(qIdx === 0 && snapRoute ? { snapRoute } : {}),
            ...(qIdx === 0 && specExpanded ? { specExpanded } : {}),
            ...(isMultiStage && item.stage
              ? {
                  stageInfo: {
                    planTitle,
                    stageIndex: item.stageIndex,
                    totalStages: item.totalStages,
                    stageTitle: item.stage.title,
                  },
                }
              : {}),
            ...(qIdx === 0 && specialistConsulted ? { specialistConsulted } : {}),
            ...(qIdx === 0 && activeGrounding
              ? {
                  grounding: {
                    sceneIntent: activeGrounding.sceneIntent,
                    sceneIntentReason: activeGrounding.sceneIntentReason,
                    referenceTitles: activeGrounding.references.map((r) => r.title),
                    assetNames: activeGrounding.assets.map((a) => `${a.kind}:${a.id}`),
                    elapsedMs: activeGrounding.elapsedMs,
                    usd: activeGrounding.estimatedUsd,
                  },
                }
              : {}),
            attempts: totalAttempts,
            backups: applied.backups,
            messageCountAdded: this.messages.length - stageMsgCountBefore,
          };
          this.history.push(record);
          lastCompletedRecord = record;

          const { backups: _b, ...publicRecord } = record;
          this.logReceipt({ kind: "mutation", mode: this.packed.mode, ...publicRecord });

          if (isMultiStage && item.stageIndex < item.totalStages) {
            onEvent?.({
              type: "stage_done",
              stageIndex: item.stageIndex,
              totalStages: item.totalStages,
              title: item.stage?.title ?? `Stage ${item.stageIndex}`,
              record: publicRecord,
              status: this.getStatus(),
            });
            // Brief settle pause so browser HMR mounts the completed stage cleanly before next stage starts
            await new Promise<void>((resolve) => {
              const t = setTimeout(resolve, 450);
              signal?.addEventListener("abort", () => {
                clearTimeout(t);
                resolve();
              }, { once: true });
            });
          } else {
            onEvent?.({ type: "done", record: publicRecord, status: this.getStatus() });
          }
        } catch (stageErr) {
          // Roll back ONLY the failed stage's message tape; keep any earlier completed stages intact and live!
          this.messages.length = stageMsgCountBefore;
          if (lastCompletedRecord && signal?.aborted) {
            const { backups: _b, ...publicLast } = lastCompletedRecord;
            onEvent?.({ type: "done", record: publicLast, status: this.getStatus() });
            return lastCompletedRecord;
          }
          throw stageErr;
        }
      }

      if (!lastCompletedRecord) {
        throw new Error("No mutation stages were executed.");
      }
      if (signal?.aborted) {
        const { backups: _b, ...publicLast } = lastCompletedRecord;
        onEvent?.({ type: "done", record: publicLast, status: this.getStatus() });
      }
      return lastCompletedRecord;
    } catch (err) {
      // Restore message tape only when nothing succeeded in this mutate() call
      if (this.history.length === 0 || this.messages.length < msgCountBefore) {
        this.messages.length = Math.min(this.messages.length, msgCountBefore);
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.logReceipt({
        kind: "mutation_error",
        mode: this.packed.mode,
        timestamp: new Date().toISOString(),
        instruction: cleanInstruction,
        error: msg.slice(0, 600),
      });
      onEvent?.({ type: "error", message: msg });
      throw err;
    } finally {
      this.busy = false;
    }
  }

  /**
   * Instant 1-click Undo: reverts disk files cleanly (triggering Vite HMR removal/revert) AND
   * pops the tail turn off the Append-Only Delta Tape so the entire prior prefix stays hot in cache!
   */
  undo(): { undoneId: number; revertedFiles: string[]; status: SessionStatus } {
    if (this.busy) {
      throw new Error("Cannot undo while a mutation is in flight.");
    }
    this.keepWarmAbort?.abort();
    const last = this.history.pop();
    if (!last) {
      throw new Error("No mutations to undo.");
    }
    if (last.hudThemeChanged && this.hudTheme) {
      this.hudTheme.undo();
      if (this.history.length < this.savedMutationCount) {
        this.savedMutationCount = this.history.length;
      }
      return {
        undoneId: last.id,
        revertedFiles: ["tornus:hud-theme"],
        status: this.getStatus(),
      };
    }
    const revertedFiles = revertBackups(this.packed.rootDir, last.backups);
    if (revertedFiles.length > 0) {
      void this.adapter.reload(revertedFiles);
    }
    const nextLen = Math.max(this.baseMessageCount, this.messages.length - last.messageCountAdded);
    this.messages.length = nextLen;
    if (this.history.length < this.savedMutationCount) {
      this.savedMutationCount = this.history.length;
    }
    return {
      undoneId: last.id,
      revertedFiles,
      status: this.getStatus(),
    };
  }

  /**
   * 1-click Save Checkpoint: persists accepted live mutations to local git history (never pushes!)
   * so the running app experience is the source of truth and git acts as the backup ledger.
   */
  checkpoint(customMessage?: string): {
    committed: boolean;
    sha: string | null;
    message: string;
    files: string[];
    status: SessionStatus;
  } {
    if (this.busy) {
      throw new Error("Cannot checkpoint while a mutation is in flight.");
    }
    this.keepWarmAbort?.abort();
    const unsaved = this.history.slice(this.savedMutationCount);
    if (unsaved.length === 0) {
      throw new Error("No unsaved live mutations to checkpoint.");
    }

    const touchedFiles = Array.from(new Set(unsaved.flatMap((m) => m.filesChanged)));
    const summaryLine =
      customMessage?.trim() ||
      `Tornus checkpoint (${unsaved.length} live mutation${unsaved.length === 1 ? "" : "s"}): ${unsaved
        .map((m) => m.summary)
        .join("; ")
        .slice(0, 140)}`;

    let sha: string | null = null;
    let committed = false;

    const isGitRepo = (() => {
      try {
        execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
          cwd: this.packed.rootDir,
          stdio: "pipe",
        });
        return true;
      } catch {
        return false;
      }
    })();

    if (isGitRepo && touchedFiles.length > 0) {
      execFileSync("git", ["add", "--", ...touchedFiles], {
        cwd: this.packed.rootDir,
        stdio: "pipe",
      });
      const stagedCheck = execFileSync("git", ["diff", "--cached", "--name-only"], {
        cwd: this.packed.rootDir,
        encoding: "utf-8",
      }).trim();

      if (stagedCheck) {
        execFileSync("git", ["commit", "-m", summaryLine], {
          cwd: this.packed.rootDir,
          stdio: "pipe",
        });
        sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
          cwd: this.packed.rootDir,
          encoding: "utf-8",
        }).trim();
        committed = true;
      }
    }

    if (!committed) {
      // Non-git target folder fallback: save clean local checkpoint manifest
      const snapDir = path.join(this.packed.rootDir, ".tornus-sessions");
      fs.mkdirSync(snapDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const snapFile = path.join(snapDir, `checkpoint-${stamp}.json`);
      fs.writeFileSync(
        snapFile,
        JSON.stringify({ message: summaryLine, files: touchedFiles, mutations: unsaved.map((m) => m.summary) }, null, 2),
        "utf-8"
      );
      sha = `snap-${stamp.slice(-6)}`;
    }

    this.savedMutationCount = this.history.length;
    this.lastCheckpointSha = sha;
    this.logReceipt({
      kind: "checkpoint",
      timestamp: new Date().toISOString(),
      committed,
      sha,
      message: summaryLine,
      files: touchedFiles,
    });

    return {
      committed,
      sha,
      message: summaryLine,
      files: touchedFiles,
      status: this.getStatus(),
    };
  }

  /**
   * Return the up-to-date list of malleable Layer-2 files including modules created live during
   * the current session (not just the frozen Turn-1 startup snapshot!).
   */
  private getLiveMalleableModules(): string[] {
    const set = new Set<string>(
      this.packed.files
        .filter((f) => f.layer === "layer2_malleable")
        .map((f) => f.relPath)
    );
    for (const turn of this.history) {
      for (const f of turn.filesChanged) {
        const abs = path.resolve(this.packed.rootDir, f);
        if (fs.existsSync(abs)) {
          set.add(f);
        } else {
          set.delete(f);
        }
      }
    }
    return Array.from(set).sort();
  }

  /**
   * Build a concise plain-English inventory of what is currently live on screen (mounted modules,
   * named characters/props, active DOM overlays/controls) so PreBuildGrounder and IntentExpander
   * automatically preserve live scene & cast continuity without forcing verbose user prompts.
   */
  private formatLiveInventorySummary(liveState: unknown): string {
    const lines: string[] = [];
    const liveMods = this.getLiveMalleableModules();
    if (liveMods.length > 0) {
      lines.push(`Active Layer-2 files: ${liveMods.slice(0, 24).join(", ")}`);
    }
    if (liveState && typeof liveState === "object") {
      const st = liveState as Record<string, unknown>;
      const app = (st.appState && typeof st.appState === "object"
        ? (st.appState as Record<string, unknown>)
        : st) as Record<string, unknown>;
      if (Array.isArray(app.mountedModules) && app.mountedModules.length > 0) {
        lines.push(`Mounted runtime modules: ${app.mountedModules.map(String).join(", ")}`);
      }
      if (Array.isArray(app.topObjects) && app.topObjects.length > 0) {
        const named = (app.topObjects as Array<{ name?: string; visible?: boolean }>)
          .filter((o) => o && o.visible !== false && typeof o.name === "string" && o.name.trim())
          .map((o) => o.name!.trim())
          .filter((n, idx, arr) => arr.indexOf(n) === idx)
          .slice(0, 20);
        if (named.length > 0) {
          lines.push(`Visible named scene entities/characters: ${named.join(", ")}`);
        }
      }
      const dom = st.dom && typeof st.dom === "object" ? (st.dom as Record<string, unknown>) : null;
      if (dom) {
        const headings = Array.isArray(dom.headings) ? dom.headings.map(String).slice(0, 8) : [];
        const controls = Array.isArray(dom.controls) ? dom.controls.map(String).slice(0, 12) : [];
        if (headings.length > 0) lines.push(`Active UI headings: ${headings.join(" | ")}`);
        if (controls.length > 0) lines.push(`Active UI controls: ${controls.join(", ")}`);
      }
    }
    if (this.history.length > 0) {
      const recent = this.history
        .slice(-5)
        .map((h) => `- ${h.summary.slice(0, 140)}`)
        .join("\n");
      lines.push(`Recent live session edits:\n${recent}`);
    }
    return lines.join("\n");
  }

  /**
   * Preview the progressive staged implementation plan (via Snap + Auto-Spec) WITHOUT touching
   * the Execution Tail or writing to disk, so the user can review, edit, or comment on stages first.
   */
  async planStages(instruction: string, signal?: AbortSignal, liveState?: unknown): Promise<PlannedStagesResult> {
    const cleanInstruction = instruction.trim();
    if (!cleanInstruction) {
      throw new Error("Plan instruction must be non-empty.");
    }
    const t0 = Date.now();
    const liveModules = this.getLiveMalleableModules();
    const liveInventory = this.formatLiveInventorySummary(liveState);
    let snapRoute: SnapRouteDecision | undefined;
    if (this.snapRouter) {
      const spxfActive = Boolean(this.cacheFabric?.isActive());
      const fabricBanks = spxfActive
        ? this.cacheFabric?.getBankDescriptors().map((b) => ({ id: b.id, label: b.label }))
        : undefined;
      snapRoute = await this.snapRouter.route({
        instruction: cleanInstruction,
        mode: this.packed.mode,
        activeTier: this.activeTier,
        hasSpecialist: spxfActive,
        specialistLabel: spxfActive ? this.specialist?.getStatus().label : undefined,
        specialistBanks: fabricBanks,
        existingModules: liveModules,
      });
      this.snapTotalCalls++;
      this.lastSnapRoute = snapRoute;
      this.totalUsd += snapRoute.estimatedUsd;
    }

    if (
      !shouldExpandIntent({
        instruction: cleanInstruction,
        enabled: this.autoSpecEnabled,
        snapRoute,
      })
    ) {
      return {
        shouldReview: false,
        title: "",
        brief: "",
        stages: [],
        snapRoute,
        elapsedMs: Date.now() - t0,
        usd: snapRoute?.estimatedUsd ?? 0,
      };
    }

    const augmented = this.augmentInstructionWithCoCreation(cleanInstruction);
    const grounding = await this.preBuildGrounder.ground({
      instruction: augmented,
      mode: this.packed.mode,
      manifestName: this.packed.manifest?.name ?? null,
      capabilities: this.capabilities,
      fidelityProfile: this.fidelityProfile,
      scope: snapRoute?.scope,
      scopeConfidence: snapRoute?.scopeConfidence,
      liveInventory,
      signal,
    });
    if (grounding.estimatedUsd > 0) {
      this.totalUsd += grounding.estimatedUsd;
    }
    this.lastPlannedGrounding = { instruction: cleanInstruction, bundle: grounding, at: Date.now() };
    this.recordReferencePhotoPathsFromGrounding(grounding);

    const exp = await this.intentExpander.expand({
      instruction: augmented,
      mode: this.packed.mode,
      manifestName: this.packed.manifest?.name ?? null,
      scope: snapRoute?.scope,
      scopeConfidence: snapRoute?.scopeConfidence,
      existingModules: liveModules,
      liveInventory,
      groundingContext: formatGroundingForExpander(grounding, this.packed.mode, this.capabilities),
      signal,
    });
    if (exp.estimatedUsd > 0) {
      this.totalUsd += exp.estimatedUsd;
    }
    return {
      shouldReview: Boolean(exp.expanded && exp.stages.length > 0),
      title: exp.title,
      brief: exp.brief,
      stages: exp.stages,
      grounding,
      snapRoute,
      elapsedMs: Date.now() - t0,
      usd: Number(((snapRoute?.estimatedUsd ?? 0) + grounding.estimatedUsd + exp.estimatedUsd).toFixed(5)),
    };
  }

  private recordReferencePhotoPathsFromGrounding(bundle: PreBuildGroundingBundle | null | undefined): void {
    if (!bundle) return;
    const urls: string[] = [];
    for (const img of bundle.referenceImages ?? []) {
      if (img.localUrl) urls.push(img.localUrl);
    }
    for (const ref of bundle.references ?? []) {
      for (const img of ref.referenceImages ?? []) {
        if (img.localUrl) urls.push(img.localUrl);
      }
    }
    if (urls.length === 0) return;
    const rootDir = this.getRootDir();
    const cacheRoots = [
      this.assetBridge?.cacheRoot,
      path.join(rootDir, ".tornus-cache", "assets"),
      path.join(rootDir, ".tornus-cache"),
    ].filter((r): r is string => Boolean(r));

    const found: string[] = [];
    const seen = new Set<string>();
    for (const u of urls) {
      const prefix = "/api/tornus/assets/files/";
      const idx = u.indexOf(prefix);
      const rel = idx >= 0 ? decodeURIComponent(u.slice(idx + prefix.length)) : u.replace(/^\/+/, "");
      if (!rel || rel.includes("..")) continue;
      for (const root of cacheRoots) {
        const candidate = path.resolve(root, rel);
        if (
          candidate.startsWith(path.resolve(root) + path.sep) &&
          fs.existsSync(candidate) &&
          !seen.has(candidate)
        ) {
          seen.add(candidate);
          found.push(candidate);
          break;
        }
      }
      if (found.length >= 4) break;
    }
    if (found.length > 0) {
      this.lastReferencePhotoPaths = found;
    }
  }

  /** Return locally cached real-world reference photo paths from recent pre-build grounding for Look-Dev VLM verification. */
  getLastReferencePhotoPaths(): string[] {
    return this.lastReferencePhotoPaths.filter((p) => fs.existsSync(p));
  }

  getCoCreationState(): CoCreationState {
    return {
      rebasedOnTurn: this.history.length,
      memoryNotes: [...this.coCreationMemory],
      turns: [...this.coCreationTurns],
    };
  }

  /**
   * Compact, high-signal digest of the Rebased Companion Fork's design memory and most recent turns
   * so switching from Chat -> Build and saying "build what we discussed" carries every agreed detail cleanly
   * without dumping noisy raw chat history into Brain A.
   */
  private buildCoCreationHandoffBlock(): string {
    if (this.coCreationMemory.length === 0 && this.coCreationTurns.length === 0) return "";
    const parts: string[] = [];
    if (this.coCreationMemory.length > 0) {
      parts.push("Design memory:\n" + this.coCreationMemory.map((n) => `- ${n}`).join("\n"));
    }
    const recent = this.coCreationTurns.slice(-4);
    if (recent.length > 0) {
      parts.push(
        "Recent Co-Creation exchange:\n" +
          recent
            .map((t) => `${t.role === "user" ? "User" : "Tornus"}: ${t.content.slice(0, 320)}`)
            .join("\n")
      );
    }
    return `\n\nCO-CREATION CONTEXT (from the user's Rebased Companion Fork — honor agreed decisions and any referenced asset IDs):\n${parts.join("\n")}`;
  }

  private augmentInstructionWithCoCreation(instruction: string): string {
    if (this.coCreationTurns.length === 0 && this.coCreationMemory.length === 0) return instruction;
    const lastAssistant = [...this.coCreationTurns].reverse().find((t) => t.role === "assistant");
    const lastReady = lastAssistant?.readyToBuildPrompt;
    const summaryBits: string[] = [];
    if (this.coCreationMemory.length > 0) {
      summaryBits.push("Design notes: " + this.coCreationMemory.slice(-4).join("; "));
    }
    if (lastReady && !instruction.includes(lastReady.slice(0, 40))) {
      summaryBits.push("Agreed spec: " + lastReady.slice(0, 320));
    } else if (lastAssistant) {
      summaryBits.push("Latest Co-Creation summary: " + lastAssistant.content.slice(0, 260));
    }
    if (summaryBits.length === 0) return instruction;
    return `${instruction}\n\n[Co-Creation context: ${summaryBits.join(" | ")}]`;
  }

  clearCoCreation(): CoCreationState {
    this.coCreationTurns.length = 0;
    this.coCreationMemory.length = 0;
    return this.getCoCreationState();
  }

  /**
   * Rebased Companion Fork: branches an ephemeral Co-Creation conversation right off the tip of
   * `this.messages` (the clean Execution Tail: `[P_code, Turn-1, verified Turn-2, ...]`).
   * - Shares 99.9%+ of the hot codebase KV prefix (zero telephone game, zero extra cache storage).
   * - NEVER appends brainstorming chatter to `this.messages` (zero context rot on the Execution Tail).
   * - Automatically rebases compact design memory + recent dialogue onto the latest committed build.
   * - Grounds asset/resource questions in real Layer-1 Asset Bridge hits (Poly Haven + Wikimedia)
   *   and consults Staged Prefix Fusion Specialist Banks when relevant.
   */
  async discuss(
    message: string,
    liveState?: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<CoCreationReply> {
    const cleanMessage = message.trim();
    if (!cleanMessage) {
      throw new Error("Discussion message must be non-empty.");
    }
    if (this.busy) {
      throw new Error("Tornus is currently busy. Please wait a moment and try again.");
    }

    await this.awaitKeepWarmGracefully(undefined, signal);
    this.busy = true;
    this.lastUserActivityAt = Date.now();
    const startedAt = Date.now();
    const rebasedOnTurn = this.history.length;

    try {
      // 1. Optional live Layer-1 Asset Bridge pre-search when user asks about textures/models/HDRIs/images
      let assetHits: AssetSearchHit[] = [];
      const detectedAsset = detectAssetSearchIntent(cleanMessage);
      if (detectedAsset && this.assetBridge) {
        try {
          assetHits = await this.assetBridge.search(detectedAsset.query, detectedAsset.kind, 6);
        } catch {
          assetHits = [];
        }
      }

      // 2. Optional Staged Prefix Fusion (SPxF) frozen prefix-bank consultation when SPxF is active
      let specialistBrief = "";
      let specialistLabel: string | null = null;
      if (this.snapRouter && this.cacheFabric?.isActive()) {
        const fabricBanks = this.cacheFabric.getBankDescriptors().map((b) => ({ id: b.id, label: b.label }));
        const route = await this.snapRouter.route({
          instruction: cleanMessage,
          mode: this.packed.mode,
          activeTier: this.activeTier,
          hasSpecialist: true,
          specialistLabel: this.specialist?.getStatus().label,
          specialistBanks: fabricBanks,
          existingModules: this.packed.files
            .filter((f) => f.layer === "layer2_malleable")
            .map((f) => f.relPath),
        });
        this.snapTotalCalls++;
        this.lastSnapRoute = route;
        this.totalUsd += route.estimatedUsd;
        const chatLocalTop = this.cacheFabric.rankBanksByLocalIndex(cleanMessage).find((b) => b.primed && b.score >= 4);
        const chatBankTarget =
          route.targetSpecialistBankId ??
          (route.suggestedSpecialistBankId && route.specialistConfidence >= 0.7 ? route.suggestedSpecialistBankId : null) ??
          chatLocalTop?.bankId ??
          null;
        if (route.consultSpecialist || chatBankTarget) {
          const specRes = await this.cacheFabric.consult(
            cleanMessage,
            chatBankTarget ?? undefined,
            signal
          );
          this.totalUsd += specRes.usage.estimatedUsd;
          if (!specRes.abstained) {
            specialistLabel = specRes.label;
            specialistBrief =
              `\n\nFUSION_PACKET {\n` +
              `  packet_id:           spxf_chat_${this.nextCoCreationTurnId}_${specRes.bankId}\n` +
              `  kind:                SpecialistBrief\n` +
              `  source_bank:         ${specRes.bankId} (${specRes.label}, slot=frozen, ${specRes.usage.cachePct}% cached)\n` +
              `  expected_target_seq: ${this.history.length}\n` +
              `  trust:               ${specRes.trust}\n` +
              `  verification_rule:   Treat as unverified candidate evidence: verify each CLAIM against its verbatim EXCERPT and the live codebase.\n` +
              `  candidate_evidence:\n${specRes.answer}\n` +
              `}`;
          }
        }
      }

      const providersBlock = this.assetBridge
        ? `\nAVAILABLE LAYER-1 ASSET & CHARACTER SERVICES: Poly Haven CC0 (877 PBR textures, 1,002 HDRIs, 522 GLTF models), AmbientCG CC0 (2,500+ photographed PBR textures), Wikimedia Commons open images via /api/tornus/assets/*, Host-Agnostic Rigged GLB Character Compiler via /api/tornus/character/compile, Multilingual/Classical Latin Neural TTS + Viseme JSON via /api/npc/tts, and Batched Snap Crowd Decisions via /api/npc/decide-batch (capabilities: ${JSON.stringify(this.capabilities)}).`
        : "";
      const assetBlock =
        assetHits.length > 0
          ? `\nLIVE ASSET SEARCH MATCHES (real items found right now for "${detectedAsset?.query}" [${detectedAsset?.kind}]):\n${assetHits
              .map((h) => `- [${h.provider}/${h.kind}] id="${h.id}" — ${h.name} (${h.tags.slice(0, 5).join(", ")})`)
              .join("\n")}`
          : "";
      const memoryBlock =
        this.coCreationMemory.length > 0
          ? `\nREBASED DESIGN MEMORY (user preferences from earlier in this session):\n${this.coCreationMemory.map((n) => `- ${n}`).join("\n")}`
          : "";
      const stateBlock = liveState ? `\nLIVE RUNTIME STATE:\n${JSON.stringify(liveState).slice(0, 1200)}` : "";

      const historyBlock =
        this.coCreationTurns.length > 0
          ? `\nRECENT CO-CREATION DIALOGUE (rebased onto committed build #${rebasedOnTurn}):\n${this.coCreationTurns
              .slice(-8)
              .map((t) => `${t.role === "user" ? "User" : "Tornus"}: ${t.content.slice(0, 600)}`)
              .join("\n")}`
          : "";

      const discussPrompt =
        `CO-CREATION DISCUSSION MODE (Rebased Companion Fork on committed build #${rebasedOnTurn} — DO NOT emit <<<CREATE/REPLACE/DELETE>>> code blocks!):\n` +
        `You are conversing directly with the user inside their running ${this.packed.mode === "world" ? "3D Tornus world" : "wrapped application"} with full read access to the real codebase loaded above.\n` +
        `Answer their question honestly, concisely, and specifically using the real codebase, real runtime capabilities, realistic time estimates, and available assets/resources. If a quick ASCII/text layout sketch or 2–3 concrete architectural choices would help them decide before building, include them.${providersBlock}${assetBlock}${memoryBlock}${historyBlock}${specialistBrief}${stateBlock}\n\n` +
        `USER MESSAGE:\n${cleanMessage}\n\n` +
        `Return ONLY a compact JSON object (no markdown fence needed):\n` +
        `{\n` +
        `  "reply": "Concise, concrete answer (max ~180 words; can include a compact ASCII sketch or stage outline if useful).",\n` +
        `  "choices": ["2-3 short clickable follow-up directions or decisions if helpful, else []"],\n` +
        `  "assetQuery": "optional short search query (e.g. 'concrete dam' or 'barrel') if you want Tornus to show real Poly Haven/Wikimedia thumbnails, else null",\n` +
        `  "assetKind": "texture | model | hdri | image",\n` +
        `  "readyToBuildPrompt": "If the idea is concrete enough to build now, write a crisp 1-3 sentence build instruction the user can fire with 1 click (including any chosen asset IDs); otherwise null",\n` +
        `  "memoryNote": "Optional 1-line preference/decision to remember across builds, else null"\n` +
        `}`;

      // CRITICAL: Fork off `this.messages` WITHOUT mutating `this.messages`!
      const forkMessages: ChatMessage[] = [...this.messages, { role: "user", content: discussPrompt }];

      const res = await this.client.chatStream(forkMessages, {
        runName: `tornus_discuss_${this.nextCoCreationTurnId}`,
        maxTokens: 2_048,
        reasoningEffort: "low",
        maxReasoningTokens: 3_500,
        timeoutMs: 180_000,
        signal,
      });

      this.primed = true;
      this.lastMeasuredPromptTokens = res.usage.promptTokens;
      this.lastCachePct = res.usage.cachePct;
      this.lastCacheTouchAt = startedAt + Math.min(res.elapsedMs, res.ttftMs ?? 10_000);
      this.lastTurnEndedAt = Date.now();
      this.cacheFabric?.recordTokenUsage(res.usage.promptTokens);
      this.totalUsd += res.usage.estimatedUsd;

      const parsed = parseCoCreationReply(res.content);
      if (assetHits.length === 0 && parsed.assetQuery && this.assetBridge) {
        try {
          assetHits = await this.assetBridge.search(parsed.assetQuery.query, parsed.assetQuery.kind, 6);
        } catch {
          assetHits = [];
        }
      }
      if (parsed.memoryNote && !this.coCreationMemory.includes(parsed.memoryNote)) {
        this.coCreationMemory.push(parsed.memoryNote);
        if (this.coCreationMemory.length > 8) this.coCreationMemory.shift();
      }

      const nowIso = new Date().toISOString();
      const userTurn: CoCreationTurn = {
        id: this.nextCoCreationTurnId++,
        role: "user",
        content: cleanMessage,
        timestamp: nowIso,
        rebasedOnTurn,
      };
      const assistantTurn: CoCreationTurn = {
        id: this.nextCoCreationTurnId++,
        role: "assistant",
        content: parsed.reply,
        timestamp: nowIso,
        choices: parsed.choices,
        assets: assetHits,
        readyToBuildPrompt: parsed.readyToBuildPrompt,
        rebasedOnTurn,
        cachePct: res.usage.cachePct,
        elapsedMs: res.elapsedMs,
        usd: res.usage.estimatedUsd,
        specialistLabel,
      };
      this.coCreationTurns.push(userTurn, assistantTurn);
      if (this.coCreationTurns.length > 14) {
        this.coCreationTurns.splice(0, this.coCreationTurns.length - 14);
      }

      this.logReceipt({
        kind: "discuss",
        mode: this.packed.mode,
        rebasedOnTurn,
        message: cleanMessage,
        replyPreview: parsed.reply.slice(0, 220),
        assetHitsCount: assetHits.length,
        specialistLabel,
        usage: res.usage,
        elapsedMs: res.elapsedMs,
        timestamp: nowIso,
      });

      return {
        turn: assistantTurn,
        state: this.getCoCreationState(),
        status: this.getStatus(),
      };
    } finally {
      this.busy = false;
    }
  }
}
