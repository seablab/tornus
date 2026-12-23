import type * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import type * as CANNON from "cannon-es";
import type { TornusGraphicsRig } from "./graphics";
import type { TornusMaterialsKit } from "./materials";
import type { InteriorPortalZone, SdfPrimitiveSpec, SdfVolumeBounds, TornusSdfField } from "./sdfField";
import type {
  FirstPersonWeaponHandle,
  FirstPersonWeaponOptions,
  HumanoidHandle,
  HumanoidOptions,
} from "./humanoid";
import type {
  CharacterFeelDiagnostic,
  CharacterFeelFrameSample,
  CharacterFeelRegistrationOptions,
  FeelSceneReport,
  FrameBottleneckKind,
  InstancingCandidateDiagnostic,
  ModuleCpuTimingSummary,
  PerformanceWhyReport,
} from "./feelDiagnostics";
import type { TornusClothController } from "./clothPhysics";
import type {
  BotanicalSpecies,
  FoliageCardBakeOptions,
  FoliageCardBakeResult,
  ProceduralShrubOptions,
  ProceduralTreeHandle,
  ProceduralTreeOptions,
  TornusFoliageKit,
} from "./foliage";
import type {
  DamBreakSample1D,
  GpuComputeKernelHandle,
  GpuComputeKernelOptions,
  GpuFieldFormat,
  GpuKernelBindingResource,
  GpuPingPongFieldHandle,
  GpuPingPongFieldOptions,
  RawGpuBufferLike,
  RawGpuDeviceLike,
  RawGpuTextureLike,
  TornusGpuBridge,
  WrapRawTextureOptions,
} from "./gpuBridge";
export type {
  CharacterFeelDiagnostic,
  CharacterFeelFrameSample,
  CharacterFeelRegistrationOptions,
  FeelSceneReport,
  FrameBottleneckKind,
  InstancingCandidateDiagnostic,
  ModuleCpuTimingSummary,
  PerformanceWhyReport,
  BotanicalSpecies,
  FoliageCardBakeOptions,
  FoliageCardBakeResult,
  ProceduralShrubOptions,
  ProceduralTreeHandle,
  ProceduralTreeOptions,
  TornusFoliageKit,
  DamBreakSample1D,
  GpuComputeKernelHandle,
  GpuComputeKernelOptions,
  GpuFieldFormat,
  GpuKernelBindingResource,
  GpuPingPongFieldHandle,
  GpuPingPongFieldOptions,
  RawGpuBufferLike,
  RawGpuDeviceLike,
  RawGpuTextureLike,
  TornusGpuBridge,
  WrapRawTextureOptions,
};
export type {
  FirstPersonWeaponHandle,
  FirstPersonWeaponKind,
  FirstPersonWeaponOptions,
  FirstPersonWeaponUpdateState,
  HumanoidAnimationMode,
  HumanoidAppearanceOptions,
  HumanoidEquipmentKind,
  HumanoidFaceMorphs,
  HumanoidFacialHairStyle,
  HumanoidGarmentPreset,
  HumanoidHairStyle,
  HumanoidHandle,
  HumanoidHeadgear,
  HumanoidMotionSet,
  HumanoidOptions,
  HumanoidUpdateState,
  HumanoidVoiceOptions,
} from "./humanoid";

export interface KnowledgeDigest {
  topic: string;
  title: string;
  summary: string;
  extract: string;
  keyFacts: string[];
  sourceUrl: string;
  cached: boolean;
  fetchedAt: string;
}

export interface GeoPlaceSnapshot {
  query: string;
  displayName: string;
  centerLat: number;
  centerLon: number;
  radiusMeters: number;
  attribution: string;
  buildings: Array<{
    id: string;
    name?: string;
    amenity?: string;
    levels: number;
    heightMeters: number;
    footprint: Array<{ x: number; z: number }>;
    center: { x: number; z: number };
  }>;
  roads: Array<{
    id: string;
    name?: string;
    highway: string;
    widthMeters: number;
    points: Array<{ x: number; z: number }>;
  }>;
  landmarks: Array<{
    id: string;
    name: string;
    kind: string;
    position: { x: number; z: number };
  }>;
  cached: boolean;
  fetchedAt: string;
}

export interface TornusGeoBridge {
  /** Fetch real OpenStreetMap building footprints, heights, roads, and landmarks in local meters (+X East, -Z North). */
  fetchPlace(query: string, radiusMeters?: number): Promise<GeoPlaceSnapshot>;
}

export type AssetKind = "texture" | "hdri" | "model" | "image" | "motion";
export type AssetResolution = "1k" | "2k";
export type AssetProviderId =
  | "polyhaven"
  | "ambientcg"
  | "paintedworlds"
  | "wikimedia"
  | "smithsonian"
  | "objaverse"
  | "cmu-mocap"
  | "makehuman";

export interface AssetSearchHit {
  id: string;
  provider: AssetProviderId;
  kind: AssetKind;
  name: string;
  description: string;
  tags: string[];
  categories: string[];
  license: string;
  attribution: string;
  thumbnailUrl?: string;
  polycount?: number;
  downloadCount?: number;
  score: number;
}

export interface AssetBundle {
  id: string;
  provider: AssetProviderId;
  kind: AssetKind;
  name: string;
  resolution: AssetResolution;
  license: string;
  attribution: string;
  cached: boolean;
  resolvedAt: string;
  urls: {
    diffuse?: string;
    normal?: string;
    roughness?: string;
    ao?: string;
    displacement?: string;
    metalness?: string;
    hdri?: string;
    gltf?: string;
    image?: string;
    bvh?: string;
  };
  files: string[];
  totalBytes: number;
}

declare global {
  interface Window {
    __TORNUS_STANDALONE__?: boolean;
    __TORNUS_DEFER_BOOT__?: boolean;
    __TORNUS_DEFAULT_SCENARIO__?: "courtyard" | "dam";
    __TORNUS_STANDALONE_RESOLVE__?: (opts: {
      query?: string;
      id?: string;
      kind: AssetKind;
      resolution?: AssetResolution;
    }) => AssetBundle | null;
  }
}

export interface LoadPbrMaterialOptions {
  resolution?: AssetResolution;
  provider?: AssetProviderId | "auto";
  repeat?: number | [number, number];
  normalScale?: number;
  roughness?: number;
  metalness?: number;
  aoMapIntensity?: number;
  envMapIntensity?: number;
  color?: THREE.ColorRepresentation;
  fallbackColor?: THREE.ColorRepresentation;
}

export interface LoadHdriOptions {
  resolution?: AssetResolution;
  /** Apply PMREM environment lighting to runtime.scene.environment (default true). */
  setEnvironment?: boolean;
  /** Replace runtime.scene.background with this HDRI skybox (automatically hides starter_sky_dome; default false). */
  setBackground?: boolean;
  backgroundBlurriness?: number;
  backgroundIntensity?: number;
}

export interface LoadedHdriResult {
  envMap: THREE.Texture;
  texture: THREE.DataTexture;
  asset: AssetBundle;
  /** Restore prior scene.environment / scene.background and dispose GPU textures cleanly (call inside scope.onCleanup!). */
  dispose(): void;
}

export interface LoadModelOptions {
  resolution?: AssetResolution;
  /** Optional model provider (`"auto" | "polyhaven" | "smithsonian" | "objaverse"`). */
  provider?: AssetProviderId | "auto";
  /** Optional triangle/face budget ceiling (default 150,000; lower for hand props or crowds). */
  maxPolycount?: number;
  /** Normalize the loaded 3D model so its bounding-box height equals targetHeight meters. */
  targetHeight?: number;
  /** Normalize the loaded 3D model so its largest dimension equals maxDimension meters. */
  maxDimension?: number;
  /** Center X/Z around local origin (default true). */
  centerXZ?: boolean;
  /** Align bottom of model flush at local y = 0 (default true). */
  groundBase?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
}

export interface LoadedModelResult {
  group: THREE.Group;
  animations: THREE.AnimationClip[];
  size: THREE.Vector3;
  asset: AssetBundle;
}

export interface TornusAssetBridge {
  /** Search Poly Haven / AmbientCG / Smithsonian / Objaverse (798k CC GLBs) / Painted Worlds / Wikimedia Commons open assets. */
  search(
    query: string,
    kind?: AssetKind,
    limit?: number,
    opts?: { provider?: AssetProviderId | "auto"; maxPolycount?: number }
  ): Promise<AssetSearchHit[]>;
  /** Resolve and locally cache an asset bundle (returns zero-CORS /api/tornus/assets/files/... URLs). */
  resolve(opts: {
    query?: string;
    id?: string;
    kind: AssetKind;
    resolution?: AssetResolution;
    provider?: AssetProviderId | "auto";
    maxPolycount?: number;
  }): Promise<AssetBundle>;
  /** One-line PBR material loader (diffuse + normal_gl + roughness + ao + metalness with graceful fallback). */
  loadPBRMaterial(queryOrId: string, opts?: LoadPbrMaterialOptions): Promise<THREE.MeshStandardMaterial>;
  /** One-line CC0 HDRI sky + PMREM IBL environment loader (call returned handle.dispose() in scope.onCleanup!). */
  loadHDRI(queryOrId: string, opts?: LoadHdriOptions): Promise<LoadedHdriResult>;
  /** One-line CC0 GLTF 3D model loader with automatic meter scaling and ground-flush alignment. */
  loadModel(queryOrId: string, opts?: LoadModelOptions): Promise<LoadedModelResult>;
  /** One-line open Wikimedia Commons image texture loader (zero CORS, cached locally). */
  loadImageTexture(queryOrId: string, opts?: { repeat?: number | [number, number] }): Promise<{ texture: THREE.Texture; asset: AssetBundle }>;
}

export interface SnapDecisionResult {
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
  latencyMs: number;
  model: string;
  fallback: boolean;
}

export interface NpcSpeakResult {
  text: string;
  latencyMs: number;
  model: string;
}

export interface WorldEvent {
  type: string;
  timestamp: number;
  position?: { x: number; y: number; z: number };
  detail: string;
  data?: Record<string, unknown>;
}

export interface PlayerSnapshot {
  position: { x: number; y: number; z: number };
  forward: { x: number; y: number; z: number };
  pointAhead: { x: number; y: number; z: number };
  yaw: number;
  pitch: number;
}

export type SpatialSupportKind = "ground" | "object" | "floating" | "sunken" | "aerial_or_env";

export interface SpatialScreenProjection {
  /** True when the object's world AABB intersects the active camera frustum. */
  inFrustum: boolean;
  /** Normalized viewport X/Y bounds (0,0 = top-left, 1,1 = bottom-right), near-plane clipped. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** Fraction (0..1) of the object's projected screen box that lies inside the [0..1] viewport. */
  insideFraction: number;
  /** Fraction (0..1) of total viewport area covered by the clamped screen box. */
  viewportCoverage: number;
  /** Euclidean distance in meters from active camera to object AABB center. */
  distance: number;
}

export interface SpatialEntityDiagnostic {
  name: string;
  moduleId: string;
  type: string;
  bounds: {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
    size: { x: number; y: number; z: number };
    center: { x: number; y: number; z: number };
  };
  terrainY: number;
  /** Signed vertical gap in meters (`bounds.min.y - terrainY`; positive = above terrain, negative = below terrain). */
  terrainClearance: number;
  support: SpatialSupportKind;
  supportedBy?: string;
  /** True when a ray from the active camera eye reaches this entity's focal point without hitting another solid obstacle. */
  sightlineClear?: boolean;
  /** Name of the intervening solid object blocking the camera's line of sight to this entity, when occluded. */
  occludedBy?: string;
  screen: SpatialScreenProjection;
}

export interface SpatialCameraSanity {
  /** Radius in meters of the bounding sphere around the camera eye containing the near clip rectangle. */
  nearRadiusMeters: number;
  /** Distance in meters from the camera eye to the nearest solid non-attached mesh surface (clamped at 5.0m). */
  clearanceMeters: number;
  /** False when the camera near-plane sphere intersects a solid wall, prop, or collider (`clearanceMeters < nearRadiusMeters`). */
  nearPlaneClear: boolean;
  /** Name of the solid entity clipping the camera's near plane, when `nearPlaneClear` is false. */
  nearPlaneClipper?: string;
}

export interface SpatialOverlapDiagnostic {
  entityA: string;
  moduleA: string;
  entityB: string;
  moduleB: string;
  /** Intersection volume divided by the smaller entity's AABB volume (0..1). */
  overlapRatio: number;
  overlapMeters: { x: number; y: number; z: number };
}

export interface SpatialInspectOptions {
  /** Optional module ID filter (still evaluates cross-module support surfaces before filtering output). */
  moduleId?: string;
  /** Optional exact object names to query. */
  names?: string[];
  /** Optional explicit focal entity names to prioritize for sightline occlusion auditing & warnings. */
  focusNames?: string[];
  /** Maximum entities returned in `entities` array (default 24, max 120). */
  maxEntities?: number;
}

export interface SpatialSceneReport {
  entityCount: number;
  inFrustumCount: number;
  floatingEntities: string[];
  sunkenEntities: string[];
  occludedFocusEntities: string[];
  cameraSanity: SpatialCameraSanity;
  overlaps: SpatialOverlapDiagnostic[];
  entities: SpatialEntityDiagnostic[];
  warnings: string[];
}

export type Vec3Input =
  | readonly [number, number, number]
  | { readonly x: number; readonly y: number; readonly z: number };

export interface BoneChainPoseSample {
  /** Monotonically increasing timestamp or frame number (supports fractional exposure times). */
  time: number;
  /** Ordered 3D joint positions along one rigid chain in model or world space before projection. */
  joints: readonly Vec3Input[];
}

export interface BoneChainAuditOptions {
  /** Allowed percentage link-length drift from the reference pose before flagging failure (default 1.0%). */
  maxDriftPct?: number;
}

export interface BoneChainRegistrationOptions {
  /** Allowed percentage link-length drift from initial world link lengths (default 1.0%). */
  maxDriftPct?: number;
}

export interface BoneChainLinkDrift {
  linkIndex: number;
  label: string;
  referenceLength: number;
  observedLength: number;
  peakDriftPct: number;
  peakTime: number;
  exceeded: boolean;
}

export interface BoneChainAuditReport {
  passed: boolean;
  sampleCount: number;
  maxDriftPct: number;
  worstDriftPct: number;
  worstLinkIndex: number;
  links: BoneChainLinkDrift[];
  warnings: string[];
}

export interface KinematicsChainDiagnostic {
  chainId: string;
  moduleId: string;
  jointCount: number;
  sampleCount: number;
  maxDriftPct: number;
  worstDriftPct: number;
  worstLinkIndex: number;
  passed: boolean;
  links: BoneChainLinkDrift[];
}

export interface KinematicsSceneReport {
  chainCount: number;
  driftedChains: string[];
  chains: KinematicsChainDiagnostic[];
  warnings: string[];
}

export interface AttentionLeadState {
  gazeAngle: number;
  gazeVelocity: number;
  headAngle: number;
  headVelocity: number;
  torsoAngle: number;
  torsoVelocity: number;
}

export interface AttentionLeadOptions {
  /** Natural frequency (rad/s) for rapid eye/glance acquisition (default 28). */
  gazeOmega?: number;
  /** Natural frequency (rad/s) for secondary head turn (default 10.5). */
  headOmega?: number;
  /** Natural frequency (rad/s) for delayed torso/coat follow-through (default 4.2). */
  torsoOmega?: number;
  /** Fraction `0..1` of relative gaze delta absorbed by the head turn (default 1.0). */
  headFollowRatio?: number;
  /** Fraction `0..1` of relative gaze delta absorbed by torso yaw (default 1.0). */
  torsoFollowRatio?: number;
}

export interface ScreenMotionFrameSample {
  frame: number;
  worldPos: Vec3Input;
  camera?: THREE.Camera;
  screenX?: number;
  screenY?: number;
  inFrustum?: boolean;
}

export interface ScreenMotionAuditOptions {
  viewportWidth?: number;
  viewportHeight?: number;
  /** Maximum allowed ratio of peak single-frame screen step to median screen step (default 3.2). */
  maxJumpRatio?: number;
  /** Minimum normalized viewport step (`0..1`) before flagging a screen-space leap (default 0.035). */
  minFlagStepNorm?: number;
}

export interface ScreenMotionAuditReport {
  passed: boolean;
  frameCount: number;
  outOfFrustumFrames: number;
  medianScreenStepNorm: number;
  maxScreenStepNorm: number;
  medianScreenStepPx: number;
  maxScreenStepPx: number;
  maxWorldStepMeters: number;
  jumpRatio: number;
  worstStepFrame: number;
  warnings: string[];
}

export interface MotionTrackObservation {
  shot: string;
  frame: number;
  feature: string;
  target: number | null;
  before: number | null;
  after: number | null;
}

export interface MotionTrackPeakMark {
  frame: number;
  amount: number;
  target: number;
  before: number;
  after: number;
  previousFrame?: {
    frame: number;
    target: number;
    before: number;
    after: number;
  };
}

export interface MotionTrackErrorSummary {
  medianAbs: number;
  p90Abs: number;
  medianSigned: number;
  worstError: MotionTrackPeakMark | null;
  worstStepEnding: MotionTrackPeakMark | null;
}

export interface MotionTrackComparisonReport {
  shot: string;
  feature: string;
  pairedCount: number;
  rowCount: number;
  unpairedFrames: number[];
  unlistedRanges: Array<[number, number]>;
  before: MotionTrackErrorSummary | null;
  after: MotionTrackErrorSummary | null;
  largestRegression: MotionTrackPeakMark | null;
}

export interface LocalEnamelSample {
  primer: number;
  metal: number;
  dx: number;
  dy: number;
  bead: number;
  grain: number;
}

export interface TornusKinematicsKit {
  /** Audit a rigid joint chain across pose samples and fail if any link length drifts beyond `maxDriftPct` (default 1%). */
  auditBoneChain(samples: readonly BoneChainPoseSample[], opts?: BoneChainAuditOptions): BoneChainAuditReport;
  /** Reconstruct exact 3D joint positions from unit directions and fixed rest lengths (0% bone-length drift). */
  solveRigidChainPositions(
    root: Vec3Input,
    linkDirections: readonly Vec3Input[],
    linkLengths: readonly number[]
  ): Array<[number, number, number]>;
  /** Step a 3-stage `gaze -> head -> torso` critically damped attention cascade with shortest-arc wrapping. */
  stepAttentionLeadChain(
    state: AttentionLeadState,
    targetAngleRad: number,
    dtSec: number,
    opts?: AttentionLeadOptions
  ): AttentionLeadState;
  /** Audit a moving subject in both world coordinates and projected camera screen coordinates for 1-frame leaps. */
  auditScreenMotionTrack(
    frames: readonly ScreenMotionFrameSample[],
    opts?: ScreenMotionAuditOptions
  ): ScreenMotionAuditReport;
  /** Compare `before` and `after` scalar feature tracks against `target`, surfacing p90, step jumps, and single-frame regressions. */
  compareMotionTracks(rows: readonly MotionTrackObservation[]): MotionTrackComparisonReport[];
  /** Deterministic CPU mirror of part-local weathered enamel, scratches, and water beads (`10 cm` scale in meters). */
  sampleLocalEnamelCoat(localXYMeters: readonly [number, number], partSeed: number): LocalEnamelSample;
  /** Rotate a part-local 2D surface slope `(dx, dy)` back into world/lighting space by `angleRad`. */
  rotateLocalSlopeToWorld2D(slopeXY: readonly [number, number], angleRad: number): [number, number];
  /** Inspect live bone-length drift across all `scope.registerBoneChain(...)` articulated chains. */
  inspect(opts?: { moduleId?: string }): KinematicsSceneReport;
}

export type ContactFoleyMaterial = "metal" | "stone" | "wood" | "wet_asphalt" | "cloth_foliage";
export type ContactFoleyPhase = "strike" | "loaded_damping" | "slip" | "release";

export interface ContactFoleyOptions {
  material?: ContactFoleyMaterial;
  phase?: ContactFoleyPhase;
  /** Normal impact speed in m/s (default 1.4). */
  approachSpeed?: number;
  /** Normalized sustained contact load `0..1` (default 0.55). */
  pressure?: number;
  /** Tangential scraping/scuff speed in m/s (default 0). */
  tangentialSlip?: number;
  /** Distance from active camera/listener in meters for level & high-frequency rolloff (default 1.5). */
  distanceMeters?: number;
  /** True when line-of-sight to the listener is obstructed by walls/floors (applies physical low-pass muffling). */
  occluded?: boolean;
  /** Monotonic stroke/step counter so consecutive strokes vary naturally without sounding like a motor. */
  strokeIndex?: number;
}

export interface ComputedContactFoleyProfile {
  material: ContactFoleyMaterial;
  phase: ContactFoleyPhase;
  baseFreqHz: number;
  filterCutoffHz: number;
  decaySec: number;
  gainDb: number;
  membraneWeight: number;
  noiseWeight: number;
}

export type ControlSpec =
  | {
      id: string;
      kind: "button";
      label: string;
      onClick: () => void;
    }
  | {
      id: string;
      kind: "slider";
      label: string;
      min: number;
      max: number;
      step: number;
      value: number;
      onChange: (value: number) => void;
    }
  | {
      id: string;
      kind: "toggle";
      label: string;
      checked: boolean;
      onChange: (checked: boolean) => void;
    };

export type GuardrailsMode = "auto" | "relaxed";

export const LAYER1_QUOTAS = {
  maxObjectsPerModule: 120,
  maxBodiesPerModule: 64,
  maxTimersPerModule: 8,
  minIntervalMs: 50,
  watchdogFrameMs: 18,
  watchdogStrikes: 12,
  maxUpdateErrors: 5,
} as const;

export interface ReplaceStarterSceneOptions {
  /** Hide starter stone courtyard, 8 columns, ambient motes, and central astrolabe orb (default true). */
  hideCourtyard?: boolean;
  /** Hide starter rolling green meadow terrain (default true). */
  hideMeadow?: boolean;
  /** Hide starter sunlit sky dome so custom HDRI/fog/sky takes over (default false; auto-true when loadHDRI setBackground is used). */
  hideSky?: boolean;
  /** Teleport player immediately to `[x, y, z]` (saved and restored automatically on Undo!). */
  spawn?: [number, number, number];
  /** World coordinates `[x, y, z]` for the player to face at spawn (computes exact yaw & pitch). */
  lookAt?: [number, number, number];
  /** Expanded ground walking radius in meters (default 220m instead of starter ±75m, preventing false Zero-G triggers on large levels). */
  walkRadius?: number;
  /** Optional custom ground/walkway elevation sampler `(x, z) => number` so walking stays flush on your custom terrain/ramps/dams! */
  getTerrainHeight?: (x: number, z: number) => number;
  /**
   * Suspend and hide ALL other previously mounted modules (their 3D objects, DOM overlays, controls,
   * timers, and update loops) so a full genre/engine conversion (e.g., 3D -> pure 2D isometric canvas)
   * runs with zero leftover 3D models, duplicate NPCs, or overlapping HUD bars. Automatically restored on Undo!
   */
  suspendOtherModules?: boolean;
  /** Optional companion module IDs to keep active when `suspendOtherModules` is true (modules mounted after this call stay active automatically). */
  keepModules?: string[];
  /** Hide the Three.js WebGL canvas and pause 3D rendering while this module is active (ideal for pure 2D HTML5 Canvas takeovers; auto-restored on Undo!). */
  hideWebGLCanvas?: boolean;
}

export interface ModuleScope {
  readonly id: string;
  /** Add any Three.js Object3D (Mesh, Group, Light, Points, Sprite) to the scene; auto-disposed on HMR swap (capped by Layer-1 quota). */
  addObject<T extends THREE.Object3D>(obj: T): T;
  /** Add a Cannon-es physics body and optionally bind it to a Three.js mesh for automatic transform sync (capped by Layer-1 quota). */
  addBody(body: CANNON.Body, mesh?: THREE.Object3D): CANNON.Body;
  /** Managed interval (min 50ms, capped at 8 active timers per module) automatically cleared on hot-swap/unmount. */
  setInterval(fn: () => void, ms: number): number;
  /** Managed timeout automatically cleared on hot-swap/unmount. */
  setTimeout(fn: () => void, ms: number): number;
  /** Clear a timer created via scope.setInterval or scope.setTimeout. */
  clearTimer(id: number): void;
  /** Register a per-frame update callback (runs inside Layer-1 watchdog, auto-cleared on hot-swap/unmount). Prefer this over module.update() so local state stays cleanly inside mount(). */
  onUpdate(fn: (dt: number, elapsed: number) => void): void;
  /** Register an animation or custom cleanup callback that runs automatically on HMR swap. */
  onCleanup(fn: () => void): void;
  /** Register a clickable object handler (called when the player clicks the object in 3D space). */
  onClickObject(obj: THREE.Object3D, handler: (hit: THREE.Intersection) => void): void;
  /** Register a global pointer click handler (called with ray from camera when clicking the 3D canvas). */
  onCanvasClick(handler: (ray: THREE.Ray, hit: THREE.Intersection | null) => void): void;
  /** Register a live UI control (button, slider, or toggle) in the top-left World Controls tray. */
  addControl(spec: ControlSpec): void;
  /** Mount a custom DOM overlay (HUD, minimap, selection marquee, modal, inspector) inside the managed overlay root — auto-removed on HMR swap/Undo! */
  addOverlay<T extends HTMLElement>(el: T): T;
  /** Poll whether a keyboard key (KeyboardEvent.code, e.g. 'KeyW', 'Space', 'ShiftLeft') is currently held (automatically false while typing in Tornus HUD or any input). */
  isKeyDown(code: string): boolean;
  /** Subscribe to keydown events (automatically ignores typing inside inputs/Shadow-DOM HUD; auto-removed on HMR swap/Undo). */
  onKeyDown(handler: (e: KeyboardEvent) => void): void;
  /** Subscribe to keyup events (auto-removed on HMR swap/Undo). */
  onKeyUp(handler: (e: KeyboardEvent) => void): void;
  /** Subscribe to canvas pointerdown events (auto-removed on HMR swap/Undo). */
  onPointerDown(handler: (e: PointerEvent) => void): void;
  /** Subscribe to window pointermove events (auto-removed on HMR swap/Undo). */
  onPointerMove(handler: (e: PointerEvent) => void): void;
  /** Subscribe to window pointerup events (auto-removed on HMR swap/Undo). */
  onPointerUp(handler: (e: PointerEvent) => void): void;
  /** Subscribe to canvas mouse-wheel events (auto-removed on HMR swap/Undo). */
  onWheel(handler: (e: WheelEvent) => void): void;
  /** Subscribe to canvas right-click (contextmenu) events — automatically suppresses the browser context menu and auto-removes on HMR swap/Undo! */
  onContextMenu(handler: (e: MouseEvent) => void): void;
  /** Subscribe to world events (e.g. 'pillar_collapsed', 'npc_spoke', 'explosion'). */
  onEvent(eventType: string, handler: (event: WorldEvent) => void): void;
  /**
   * Cleanly hide the starter courtyard/orb/meadow, teleport player to your level's spawn vantage,
   * widen walk radius, and optionally supply a custom ground height sampler.
   * Automatically and completely restored when this module unmounts (1-click Undo)!
   */
  replaceStarterScene(opts?: ReplaceStarterSceneOptions): void;
  /**
   * Swap the active rendering & raycasting camera to any custom THREE.Camera (e.g., an OrthographicCamera
   * for true isometric/2D/top-down modes). Automatically restores the default PerspectiveCamera on unmount/Undo!
   */
  setActiveCamera(camera: THREE.Camera | null, opts?: { disablePointerLockKey?: boolean }): void;
  /** Register a 3D Signed Distance Field primitive (box, cylinder, sphere, or CSG subtraction cutout) for soft shadows, AO & weathering; auto-removed on Undo/HMR. */
  addSdfShape(spec: SdfPrimitiveSpec | SdfPrimitiveSpec[]): void;
  /** Register an enclosed architectural room/bunker with a window/doorway portal for physical indoor sky occlusion & portal light cones; auto-removed on Undo/HMR. */
  addInteriorZone(zone: Omit<InteriorPortalZone, "ownerId">): void;
  /** Override the 3D SDF volume world bounds while this module is mounted; auto-restored on Undo/HMR. */
  setSdfVolumeBounds(bounds: SdfVolumeBounds): void;
  /**
   * Register an articulated rigid joint chain (`>= 2` `THREE.Object3D` pivots/tips) for automatic post-update
   * link-length drift verification (`maxDriftPct` default `1.0%`); auto-cleaned on HMR swap/Undo.
   */
  registerBoneChain(chainId: string, joints: readonly THREE.Object3D[], opts?: BoneChainRegistrationOptions): void;
  /**
   * Register an animated character root for automatic non-visual locomotion & pose "feel" diagnostics
   * (detects frozen bind/T-pose motion, stationary running-in-place, planted foot sliding, and 1-tick joint pops).
   */
  registerCharacterFeel(
    characterId: string,
    root: THREE.Object3D,
    opts?: CharacterFeelRegistrationOptions
  ): void;
  /**
   * Persistent module state store that survives live HMR code swaps!
   * Existing top-level keys keep their live runtime values across hot-swaps while newly added keys in `initialDefaults`
   * backfill automatically. Completely cleared when the module is removed/undone or `runtime.resetModuleState()` runs.
   */
  useState<T extends Record<string, unknown>>(stateKey: string, initialDefaults: T): T;
  /**
   * Multi-tab / local-LAN synchronized state block backed by Tornus's loopback SSE/HTTP room relay
   * (with `BroadcastChannel` fallback in standalone single-file HTML exports). Supports direct `set(key, value)`
   * and commutative numeric `add(key, delta)` updates across connected browser tabs/devices.
   */
  useSharedState<T extends Record<string, unknown>>(
    stateKey: string,
    initialDefaults: T,
    opts?: SharedStateOptions
  ): SharedStateHandle<T>;
  /**
   * Attach a GPU-accelerated diegetic HTML world plate/label anchored to a 3D `THREE.Object3D` or `[x, y, z]` world point.
   * Automatically clips behind the camera, exposes `--tornus-anchor-depth` (meters), fades past `maxDistance`, and disposes on HMR/Undo.
   */
  addWorldLabel(
    target: THREE.Object3D | Vec3Input,
    content: string | HTMLElement,
    opts?: WorldLabelOptions
  ): WorldLabelHandle;
  /**
   * Create a managed SubQ Snap behavioral mind with calibrated probability-distribution sampling (preventing argmax crowd clones),
   * per-entity jittered async decision clocks (safe to call `mind.tick(dt, situation)` every 60fps frame), and rolling action memory.
   */
  createSnapMind(opts: SnapMindOptions): SnapMindHandle;
  /**
   * Register a named player action verb (`key`, `label`, `onTrigger`) so keyboard presses AND auto-projected
   * mobile/tablet touch control chips trigger the exact same handler cleanly.
   */
  registerAction(spec: TouchActionBinding): void;
  /**
   * Create a managed offscreen WebGPU `ViewCamera` render surface (`"minimap"`, `"monitor"`, or `"mirror"`)
   * with automatic frustum sleep when off-screen, throttled refresh rate (`fps`), and zero-leak HMR/Undo disposal.
   */
  createRenderSurface(opts: RenderSurfaceOptions): RenderSurfaceHandle;
  /**
   * Lazy-load a 3D Gaussian Splatting model (`.spz`, `.ply`, `.sog`, or `.rad`) on `Three.js r188` WebGPU with
   * automatic HMR/Undo disposal. Zero runtime or bundle overhead when unused.
   */
  loadSplat(opts: SplatLoadOptions): Promise<SplatModelHandle>;
  /**
   * Build a live 3D Gaussian Splatting model directly from typed `Float32Array` attributes (`centers`, `scales`, `colors`, `quaternions`, `opacities`)
   * with automatic HMR/Undo disposal.
   */
  createProceduralSplats(
    arrays: ProceduralSplatArrays,
    opts?: ProceduralSplatOptions
  ): Promise<SplatModelHandle>;
  /**
   * Start camera-driven multi-LOD 3D Gaussian Splatting streaming (`"sog"`, `"rad"`, or `"lcc2"`)
   * ticked automatically every frame and disposed cleanly on HMR/Undo.
   */
  streamSplats(opts: SplatStreamOptions): Promise<SplatStreamHandle>;
}

export interface WorldLabelOptions {
  /** World-space `[x, y, z]` offset added to the target's world position (default `[0, 1.9, 0]`). */
  offset?: Vec3Input;
  /** Maximum camera distance in meters before hiding the plate (default 48). */
  maxDistance?: number;
  /** Distance in meters where smooth opacity fade begins (default `maxDistance * 0.72`). */
  fadeStartDistance?: number;
  /** Optional CSS class name added to the floating plate wrapper. */
  className?: string;
  /** Allow pointer clicks on the world plate (default false). */
  interactive?: boolean;
}

export interface WorldLabelHandle {
  readonly element: HTMLElement;
  setText(text: string): void;
  setVisible(visible: boolean): void;
  setTarget(target: THREE.Object3D | Vec3Input): void;
  dispose(): void;
}

export interface SnapMindActionRecord {
  atSec: number;
  choice: string;
  probability: number;
  fallback: boolean;
}

export interface SnapMindOptions {
  npcId: string;
  persona: string;
  choices: readonly string[];
  /** Base interval between async Snap decisions in milliseconds (default 4200). */
  intervalMs?: number;
  /** Random uniform jitter added per cycle in milliseconds so crowds never poll in lockstep (default 1800). */
  jitterMs?: number;
  /** Selection rule: `"sample"` draws from calibrated `probabilities` (default); `"argmax"` takes top choice. */
  selectionMode?: "sample" | "argmax";
  /** Number of recent `{ atSec, choice }` actions retained and fed into subsequent decisions (default 4). */
  recentLimit?: number;
  /** Optional deterministic `[0, 1)` RNG function (defaults to seeded per-npcId PRNG or `Math.random`). */
  rng?: () => number;
  /** Initial plan before the first async response arrives (defaults to `choices[0]`). */
  initialPlan?: string;
  /** Optional callback fired whenever a new decision lands. */
  onDecision?: (choice: string, result: SnapDecisionResult) => void;
}

export interface SnapMindHandle {
  readonly npcId: string;
  /** Current active behavioral choice (always valid immediately from `initialPlan` / `choices[0]`). */
  getPlan(): string;
  /** Bounded history of recent chosen actions. */
  getRecent(): readonly SnapMindActionRecord[];
  /** True while an async `/api/npc/decide` request is in flight. */
  isPending(): boolean;
  /** Safe to invoke every frame inside `scope.onUpdate(dt)`: only dispatches when this entity's jittered clock expires. */
  tick(dtSec: number, situation: string): string;
  /** Force an immediate async decision refresh outside the regular timer. */
  decideNow(situation: string): Promise<string>;
  dispose(): void;
}

export interface SharedStateOptions {
  /** Logical room identifier (default `"main"`). */
  room?: string;
  /** Optional callback invoked whenever a local or remote field update lands. */
  onChange?: (state: Record<string, unknown>, key: string, origin: "local" | "remote") => void;
}

export interface SharedStateHandle<T extends Record<string, unknown>> {
  readonly state: T;
  readonly clientId: string;
  /** Assign a top-level field and broadcast to all peers in the room. */
  set<K extends keyof T>(key: K, value: T[K]): void;
  /** Commutative numeric `+=` / `-=` delta update that merges concurrent peer contributions without overwriting. */
  add<K extends keyof T>(key: K, delta: number): void;
  /** Number of recently active peers observed in this room (including self). */
  getPeerCount(): number;
  dispose(): void;
}

export type TouchControlsMode = "auto" | "on" | "off";

export interface TouchActionBinding {
  id: string;
  /** Keyboard code bound on desktop (e.g. `"KeyE"`, `"Space"`, `"KeyR"`). */
  key: string;
  /** Concise human-readable button chip label (e.g. `"INTERACT"`, `"JUMP"`). */
  label: string;
  /** Optional priority slot `1..4` (`1` = primary larger thumb button). */
  slot?: number;
  /** Invoked on desktop key press or mobile touch-chip tap. */
  onTrigger?: () => void;
}

export interface TouchControlsDiagnostic {
  code: "capped-action-dropped" | "duplicate-slot" | "invalid-binding";
  actionId: string;
  message: string;
}

export interface TouchControlsSurfacePlan {
  moveStick: boolean;
  dragLook: boolean;
  chips: Array<{ id: string; key: string; label: string; slot: number; primary: boolean }>;
  droppedActions: string[];
  diagnostics: TouchControlsDiagnostic[];
}

export interface RenderSurfaceOptions {
  mode: "minimap" | "monitor" | "mirror";
  /** Target offscreen texture resolution in pixels (default 256 for minimap, 384 for monitor/mirror). */
  resolution?: number;
  /** Maximum offscreen refresh rate in frames/sec (default 20 for minimap/monitor, 30 for mirror). */
  fps?: number;
  /** Orthographic half-extent in meters when `mode === "minimap"` (default 28). */
  orthoHalfExtent?: number;
  /** Follow active player XZ automatically when `mode === "minimap"` (default true). */
  followPlayer?: boolean;
  /** World-space camera eye `[x, y, z]` for `"monitor"` mode (or mirror center for `"mirror"`). */
  eye?: Vec3Input;
  /** World-space look target `[x, y, z]` for `"monitor"` mode (or plane normal for `"mirror"`). */
  target?: Vec3Input;
  /** Vertical field of view in degrees for `"monitor"` / `"mirror"` (default 55). */
  fov?: number;
  /** Optional Three.js camera layer indices to render (defaults to layer 0). */
  layers?: readonly number[];
  /** Optional host mesh whose visibility/frustum presence gates offscreen rendering (zero cost when unseen!). */
  displayMesh?: THREE.Object3D;
  /** Hide meshes during offscreen capture (e.g. local player body or the monitor screen itself). */
  excludeObjects?: readonly THREE.Object3D[];
}

export interface RenderSurfaceHandle {
  readonly texture: THREE.Texture;
  readonly renderTarget: THREE.RenderTarget;
  readonly camera: THREE.Camera;
  /** Pre-built unlit display material textured with the live offscreen view (`MeshBasicNodeMaterial`). */
  readonly material: THREE.Material;
  setPose(eye: Vec3Input, target: Vec3Input): void;
  renderNow(): void;
  dispose(): void;
}

export interface StepSimulationOptions {
  /** Fixed simulation delta per tick in seconds (default `1 / 60`). */
  dt?: number;
  /** Keyboard codes (e.g. `["KeyW", "ShiftLeft"]`) held down for the duration of these ticks. */
  keys?: readonly string[];
  /** Tap-fire discrete `keydown` + `keyup` actions on tick 0 before stepping. */
  pressKeys?: readonly string[];
  /** Render one WebGPU frame after stepping completes (default false for sub-millisecond headless tests). */
  render?: boolean;
}

export interface AudioLoopOptions {
  /** Logical loop group key (3+ non-spatial loops sharing the same key trigger a `stackedNonSpatialLoops` feel warning). */
  loopKey?: string;
  /** Pulse/drone base frequency in Hz (default 196). */
  freq?: number;
  /** Optional arpeggio/chord note names (e.g. `["C3", "G3"]`). */
  notes?: readonly string[];
  /** Loop cadence in milliseconds (default 650, min 140). */
  intervalMs?: number;
  /** True when placed at a 3D world coordinate with distance attenuation; false for centered non-spatial loops. */
  spatial?: boolean;
  position?: { x: number; y: number; z: number };
  volumeDb?: number;
}

export interface AudioFeelTelemetry {
  muted: boolean;
  underwater: boolean;
  speaking: boolean;
  voicesStarted: number;
  activeLoopCount: number;
  activeBedCount: number;
  stackedNonSpatialLoops: Array<{ loopKey: string; count: number }>;
  recentCues: string[];
  warnings: string[];
}

export type EnvironmentalBedKind = "surf" | "underwater" | "wind";

export interface AcousticPropagationOptions {
  /** Euclidean distance from sound source to listener in meters (`>= 0`). */
  distanceMeters: number;
  /** Normalized impulse strength `0..1` (default 0.85). */
  strength?: number;
  /** True when listener is submerged underwater (`1482 m/s` propagation + `< 700 Hz` low-pass muffling). */
  underwater?: boolean;
  /** True when terrain or architecture blocks direct line of sight to the source. */
  occluded?: boolean;
}

export interface AcousticPropagationProfile {
  distanceMeters: number;
  speedOfSoundMps: number;
  /** Physical travel delay `distanceMeters / speedOfSoundMps` in seconds (`343.2 m/s` air, `1482.0 m/s` water). */
  arrivalDelaySec: number;
  distanceAttenDb: number;
  gainDb: number;
  lowpassCutoffHz: number;
  /** Target L/R Pearson stereo coherence (`~0.42` wide air field vs. `~0.96` submerged near-mono). */
  targetStereoCoherence: number;
  underwater: boolean;
}

export interface StereoAudioSpectrumMetrics {
  sampleRate: number;
  durationSec: number;
  rmsDbFs: number;
  peakDbFs: number;
  crestDb: number;
  dcOffset: number;
  /** Pearson L/R inter-channel correlation `[-1..1]` (`~0.3..0.5` wide surf, `~0.95` submerged mono). */
  lrCorrelation: number;
  /** Octave-band RMS power in dBFS keyed by center frequency (`63`, `125`, `250`, `500`, `1000`, `2000`, `4000`, `8000`). */
  octaveBandsDbFs: Record<number, number>;
}

export interface VoiceBlendSpec {
  voice: string;
  weight: number;
}

/** Real-time speech amplitude and coarse vowel viseme weights emitted during neural or fallback speech playback. */
export interface SpeechEnvelopeFrame {
  /** Normalized speech energy (`0..1`). */
  amplitude: number;
  /** Jaw aperture weight (`0..1`). */
  jawOpen: number;
  /** Open low vowel (`/ɑ/`, e.g. "father", `0..1`). */
  aa: number;
  /** Spread front vowel (`/i/`, e.g. "see", `0..1`). */
  ee: number;
  /** Rounded mid vowel (`/o/`, e.g. "go", `0..1`). */
  oh: number;
  /** Tight rounded vowel (`/u/`, e.g. "you", `0..1`). */
  ou: number;
  /** True while the speaker is actively voicing audio. */
  speaking: boolean;
}

export interface SpeakOptions {
  pitch?: number;
  rate?: number;
  /** Named Kokoro neural voice ID (e.g. `"am_michael"`, `"am_puck"`, `"bm_george"`, `"af_heart"`). */
  voice?: string;
  /** Optional multi-voice style vector blend (e.g. `[{ voice: "am_michael", weight: 0.6 }, { voice: "bm_george", weight: 0.4 }]`). */
  voiceBlend?: VoiceBlendSpec[];
  /** Natural-language vocal style hint used for automatic voice casting (e.g. `"deep resonant elder baritone"`). */
  voiceStyle?: string;
  /** Character name/role hint for automatic distinct voice casting (e.g. `"Abraham Lincoln"`, `"stand-up comedian"`). */
  character?: string;
  /** Optional language tag (`"en-us"`, `"en-gb"`, `"la"`, `"la-eccl"`, `"cy"`, `"it"`, `"es"`, `"fr"`, `"pt"`, `"de"`). */
  language?: string;
  /** Optional explicit Kokoro-compatible IPA phoneme string. */
  phonemes?: string;
  /** Attach 3D HRTF spatial audio directly to this moving Object3D (tracks its live world position each frame). */
  sourceObject?: THREE.Object3D;
  /** Static 3D world position for HRTF spatial audio when no `sourceObject` is given. */
  position?: Vec3Input;
  /** Optional `HumanoidHandle` to receive live lip-sync viseme envelopes automatically during speech (and anchor 3D HRTF audio at its head!). */
  humanoid?: HumanoidHandle;
  /** Force legacy browser Web Speech API instead of server-side Kokoro-82M neural TTS. */
  preferBrowserSpeech?: boolean;
  /** Cancel any currently playing speech immediately before starting this utterance. */
  interrupt?: boolean;
  /** Fired each animation frame during speech with live amplitude and viseme weights for lip-sync. */
  onEnvelope?: (frame: SpeechEnvelopeFrame) => void;
  /** Fired when actual speech playback begins. */
  onStart?: () => void;
  /** Fired once when playback finishes, errors, or is cancelled. */
  onEnd?: () => void;
}

export interface TornusAudio {
  unlock(): Promise<void>;
  playMaterialize(): void;
  playBeep(freq?: number, duration?: number): void;
  playImpact(strength?: number): void;
  /**
   * Schedule a distant explosion, thunderclap, rockfall, or shockwave using physical speed-of-sound
   * arrival delay (`distance / 343.2 m/s` in air, `distance / 1482 m/s` underwater) and atmospheric HF rolloff.
   */
  playDistantImpact(opts: AcousticPropagationOptions): AcousticPropagationProfile;
  /** Synthesize physical contact foley (`strike`, `loaded_damping`, `slip`, `release`) coupled to surface speed, load, distance & occlusion. */
  playContactFoley(opts: ContactFoleyOptions): void;
  playChime(notes?: string[]): void;
  /** Speak aloud via local neural TTS (`/api/npc/tts`, Kokoro-82M) with 3D HRTF spatialization, live lip-sync envelope, and automatic Web Speech fallback. */
  speak(text: string, opts?: SpeakOptions): Promise<void>;
  /** Synchronize the Web Audio 3D HRTF `AudioListener` pose with the active camera (called automatically each frame by `TornusCore`). */
  updateListener(camera: THREE.Camera): void;
  /** True while neural or browser speech synthesis is actively speaking. */
  isSpeaking(): boolean;
  /** Immediately cancel any queued or active speech playback. */
  cancelSpeech(): void;
  /** Start a managed repeating ambient/musical cue; returns an idempotent stop function (call inside `scope.onCleanup`). */
  startLoop(id: string, opts?: AudioLoopOptions): () => void;
  /**
   * Start an off-main-thread `AudioWorklet` zero-sample environmental bed (`"surf"`, `"underwater"`, or `"wind"`);
   * returns an idempotent stop callback (register inside `scope.onCleanup`).
   */
  startEnvironmentalBed(kind: EnvironmentalBedKind, opts?: { intensity?: number }): () => void;
  /** Synchronize underwater acoustic muffling (`< 700 Hz` low-pass + `-10.5 dB` submerged shift; synced automatically from `runtime.graphics.isUnderwater()`). */
  setUnderwater(underwater: boolean): void;
  isUnderwater(): boolean;
  /** Read non-visual audio mix telemetry (voices started, active loops, underwater state, and stacked non-spatial loop warnings). */
  getTelemetry(): AudioFeelTelemetry;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
}

export interface TornusAiBridge {
  /** Fetch live encyclopedic/historical context for any person, topic, or subject (cached locally). */
  fetchKnowledge(topic: string): Promise<KnowledgeDigest>;
  /** Ask SubQ Snap (/v1/systemone) to make a fast calibrated behavioral decision among discrete choices. */
  snapDecide(params: {
    npcId: string;
    persona: string;
    situation: string;
    choices: string[];
  }): Promise<SnapDecisionResult>;
  /** Generate concise in-character dialogue grounded in the NPC's persona, knowledge digest, and recent events. */
  npcSpeak(params: {
    npcId: string;
    name: string;
    persona: string;
    knowledge?: string;
    situation: string;
    recentDialogue?: string[];
  }): Promise<NpcSpeakResult>;
  /** Query an attached Brain-B Dual-Savant Specialist corpus (up to 4M external tokens) with cited answers. */
  consultSpecialist(question: string): Promise<{
    answer: string;
    label: string;
    elapsedMs: number;
    cachePct: number;
    available: boolean;
  }>;
  /** Create a managed calibrated `SnapMind` decision loop (prefer `scope.createSnapMind` inside modules for auto-cleanup). */
  createSnapMind(opts: SnapMindOptions): SnapMindHandle;
}

export type SplatUniformType =
  | "float"
  | "int"
  | "uint"
  | "bool"
  | "vec2"
  | "vec3"
  | "vec4"
  | "mat3"
  | "mat4"
  | "worldPosition";

export interface SplatModifierUniformSpec {
  type: SplatUniformType;
  value: unknown;
}

export interface SplatModifierSpec {
  /** Three.js Shading Language (`three/tsl`) callback receiving `{ center, scale, rotation, color, shapeAmount, seed, storageIndex, renderOrigin }` and declared `uniforms`. */
  tsl?: (splat: Record<string, any>, uniforms: Record<string, any>) => void;
  /** Raw WGSL function body mutating `center`, `scale`, `rotation`, `color`, `shapeAmount`. */
  wgsl?: string;
  /** Optional GLSL function body for WebGL2 fallback. */
  glsl?: string;
  /** Uniform declarations (`type` + default `value`; use `"worldPosition"` for camera-rebased GIS/ECEF anchors). */
  uniforms?: Record<string, SplatModifierUniformSpec>;
}

export type SplatSdfShapeType =
  | "all"
  | "plane"
  | "sphere"
  | "box"
  | "ellipsoid"
  | "cylinder"
  | "capsule"
  | "infinite_cone";

export type SplatRgbaBlendMode = "multiply_rgba" | "set_rgba" | "add_rgba";

export interface SplatSdfShapeSpec {
  type?: SplatSdfShapeType;
  position?: Vec3Input;
  rotation?: Vec3Input;
  /** Dimensions (`box` half-sizes, `ellipsoid` semi-axes, `capsule` Y length, or uniform/non-uniform scale). */
  scale?: number | Vec3Input;
  /** Sphere/cylinder/capsule radius, `box` corner rounding, or `infinite_cone` half-angle (`radius * 45°`). */
  radius?: number;
  color?: THREE.ColorRepresentation | { r?: number; g?: number; b?: number };
  opacity?: number;
  invert?: boolean;
}

export interface SplatSdfEditSpec {
  name?: string;
  rgbaBlendMode?: SplatRgbaBlendMode;
  softEdge?: number;
  sdfSmooth?: number;
  invert?: boolean;
  shapes: readonly SplatSdfShapeSpec[];
}

export interface SplatSdfEditHandle {
  readonly edit: THREE.Object3D;
  readonly shapes: readonly THREE.Object3D[];
  remove(): void;
}

export interface SplatBlindFieldSpec {
  field: string;
  /** Exact category/object ID match (mutually exclusive with `min`/`max`). */
  value?: number;
  /** Inclusive lower bound for continuous Blind attributes. */
  min?: number;
  /** Inclusive upper bound for continuous Blind attributes. */
  max?: number;
  color?: THREE.ColorRepresentation | { r?: number; g?: number; b?: number };
  opacity?: number;
  invert?: boolean;
}

export interface SplatBlindEditSpec {
  name?: string;
  rgbaBlendMode?: SplatRgbaBlendMode;
  softEdge?: number;
  invert?: boolean;
  fields: readonly SplatBlindFieldSpec[];
}

export interface SplatBlindEditHandle {
  readonly edit: THREE.Object3D;
  readonly fields: readonly THREE.Object3D[];
  remove(): void;
}

export interface ProceduralSplatArrays {
  /** Required XYZ positions (`3 * N` finite floats). */
  centers: Float32Array;
  /** Optional XYZ scales (`3 * N` non-negative floats; default `1, 1, 1`). */
  scales?: Float32Array;
  /** Optional linear/sRGB RGB colors (`3 * N` floats in `0..1`; default white). */
  colors?: Float32Array;
  /** Optional XYZW rotations (`4 * N` floats; default identity `[0, 0, 0, 1]`). */
  quaternions?: Float32Array;
  /** Optional per-splat opacity (`N` non-negative floats; default `1`). */
  opacities?: Float32Array;
}

export interface SplatCommonPlacementOptions {
  name?: string;
  parent?: THREE.Object3D;
  position?: Vec3Input;
  rotation?: Vec3Input;
  quaternion?: [number, number, number, number] | THREE.Quaternion;
  scale?: number | Vec3Input;
  recolor?: THREE.ColorRepresentation;
  opacity?: number;
  editable?: boolean;
  raycastable?: boolean;
  modifiers?: ReadonlyArray<SplatModifierSpec | any>;
  onFrame?: (ctx: { mesh: any; time: number; deltaTime: number }) => void;
  /** Wait for `mesh.initialized` before resolving (default `true`). */
  awaitInitialized?: boolean;
  /** Synchronously flush GPU projection/sort once loaded so frame 1 & `pick()` are immediately ready (default `true`). */
  autoFlush?: boolean;
}

export interface SplatLoadOptions extends SplatCommonPlacementOptions {
  url?: string;
  file?: Blob;
  fileBytes?: Uint8Array | ArrayBuffer;
  fileType?: string;
  fileName?: string;
  maxSh?: number;
  blindData?: boolean;
  onProgress?: (event: unknown) => void;
}

export interface ProceduralSplatOptions extends SplatCommonPlacementOptions {
  /** Transfer/detach caller `Float32Array` buffers directly to the worker without `.slice()` copying (default `false`). */
  transferOwnership?: boolean;
}

export interface SplatModelHandle {
  readonly mesh: THREE.Object3D & Record<string, any>;
  readonly initialized: Promise<any>;
  readonly numSplats: number;
  readonly isInitialized: boolean;
  getLocalBounds(centersOnly?: boolean): THREE.Box3;
  getWorldBounds(centersOnly?: boolean): THREE.Box3;
  setModifiers(modifiers: ReadonlyArray<SplatModifierSpec | any>): Promise<any[]>;
  setParameter(name: string, value: unknown): void;
  getParameter(name: string): unknown;
  deleteParameter(name: string): void;
  addSdfEdit(spec: SplatSdfEditSpec): SplatSdfEditHandle;
  addBlindEdit(spec: SplatBlindEditSpec): SplatBlindEditHandle;
  dispose(): void;
}

export type SplatStreamFormat = "sog" | "rad" | "lcc2";

export interface SplatStreamOptions {
  format: SplatStreamFormat;
  /** Primary stream manifest URL (`lod-meta.json` for SOG, `.rad` for RAD, `.lcc2` for LCC2). */
  url?: string;
  /** Optional multiple positioned streaming inputs sharing one `splatBudget`. */
  sources?: ReadonlyArray<{
    url: string;
    transform?: THREE.Matrix4;
    modifiers?: ReadonlyArray<SplatModifierSpec | any>;
  }>;
  name?: string;
  parent?: THREE.Object3D;
  position?: Vec3Input;
  rotation?: Vec3Input;
  quaternion?: [number, number, number, number] | THREE.Quaternion;
  scale?: number | Vec3Input;
  modifiers?: ReadonlyArray<SplatModifierSpec | any>;
  /** Active splat budget across streamed LODs (defaults to 2.5M desktop / 1.5M mobile). */
  splatBudget?: number;
  maxConcurrentLoads?: number;
  maxSh?: number;
  blindData?: boolean;
}

export interface SplatStreamHandle {
  readonly format: SplatStreamFormat;
  readonly group: THREE.Group;
  readonly scheduler: any;
  readonly sourceIds: readonly number[];
  readonly firstRenderable: Promise<void>;
  addSource(spec: {
    url: string;
    transform?: THREE.Matrix4;
    modifiers?: ReadonlyArray<SplatModifierSpec | any>;
  }): number;
  removeSource(id: number): boolean;
  getSource(id: number): any;
  dispose(): void;
}

export interface SplatPickOptions {
  ray: THREE.Ray;
  near?: number;
  far?: number;
  /** Accumulated ray opacity threshold in `(0, 1]` (default `0.3`). */
  pickOpacity?: number;
  includeSplat?: boolean;
  filter?: (mesh: any) => boolean;
}

export interface SplatPickHit {
  object: THREE.Object3D;
  point: THREE.Vector3;
  distance: number;
  splat?: Record<string, any>;
}

export interface SplatEnvCaptureOptions {
  worldCenter?: Vec3Input;
  size?: number;
  near?: number;
  far?: number;
  hideObjects?: readonly THREE.Object3D[];
  /** Optional mesh/group (or array) whose `MeshStandardMaterial.envMap` should receive the filtered PMREM capture. */
  applyTo?: THREE.Object3D | readonly THREE.Object3D[];
}

export interface SplatDiagnostics {
  loaded: boolean;
  activeSplats: number;
  maxSplats: number;
  modelCount: number;
  streamCount: number;
  synchronousSort: boolean;
}

export interface TornusSplatsBridge {
  /** True once `gaussian-splat-lite` has been lazily imported and `GaussianSplatRenderer` is mounted. */
  isLoaded(): boolean;
  /** Lazily initialize and return the shared `GaussianSplatRenderer`. */
  ensureRenderer(): Promise<any>;
  /** Synchronously flush GPU splat projection & radix sort for the current or given camera. */
  flush(camera?: THREE.Camera): Promise<void>;
  /** Load a `.spz`, `.ply`, `.sog`, or `.rad` 3D Gaussian Splatting model (prefer `scope.loadSplat` inside modules for auto-cleanup). */
  load(opts: SplatLoadOptions): Promise<SplatModelHandle>;
  /** Create a 3D Gaussian Splatting model from typed `Float32Array` attributes (prefer `scope.createProceduralSplats` inside modules). */
  createProcedural(
    arrays: ProceduralSplatArrays,
    opts?: ProceduralSplatOptions
  ): Promise<SplatModelHandle>;
  /** Compile a reusable `TSL`, `WGSL`, or `GLSL` `SplatModifier` for live GPU deformation/recoloring. */
  createModifier(spec: SplatModifierSpec): Promise<any>;
  /** Apply a scene-wide spatial `SplatEdit` (`sphere`, `box`, `plane`, `capsule`, `cylinder`, `ellipsoid`, `infinite_cone`) across all editable splat models. */
  addSceneSdfEdit(spec: SplatSdfEditSpec): Promise<SplatSdfEditHandle>;
  /** Apply a scene-wide SOG v3 semantic `SplatEditBlind` across all editable splat models carrying matching Blind attributes. */
  addSceneBlindEdit(spec: SplatBlindEditSpec): Promise<SplatBlindEditHandle>;
  /** Start camera-driven multi-LOD streaming (`"sog"`, `"rad"`, or `"lcc2"`; prefer `scope.streamSplats` inside modules). */
  stream(opts: SplatStreamOptions): Promise<SplatStreamHandle>;
  /** Post-modifier, post-SDF-edit GPU opacity ray picking along a world-space `THREE.Ray`. */
  pick(rayOrOpts: THREE.Ray | SplatPickOptions): Promise<SplatPickHit | null>;
  /** Post-modifier, post-SDF-edit GPU opacity picking at screen `(clientX, clientY)` coordinates. */
  pickScreen(
    clientX: number,
    clientY: number,
    opts?: Omit<SplatPickOptions, "ray">
  ): Promise<SplatPickHit | null>;
  /** Render a 6-face cubemap including splats + meshes into a WebGPU PMREM environment map for PBR reflections. */
  captureEnvMap(opts?: SplatEnvCaptureOptions): Promise<THREE.Texture>;
  /** Serialize `ProceduralSplatArrays` into a standard Inria 3DGS binary little-endian `.ply` byte array. */
  buildBinaryPly(arrays: ProceduralSplatArrays): Uint8Array;
  /** Read current 3DGS runtime telemetry (`loaded`, `activeSplats`, `modelCount`, `streamCount`). */
  getDiagnostics(): SplatDiagnostics;
}

export interface TornusRuntime {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: WebGPURenderer;
  readonly graphics: TornusGraphicsRig;
  readonly gpu: TornusGpuBridge;
  /** Lazy-loaded 3D Gaussian Splatting (`3DGS`) bridge (`Gaussian-Splat-Lite` v2.0 on Three.js r188 WebGPU + TSL). */
  readonly splats: TornusSplatsBridge;
  readonly sdf: TornusSdfField;
  readonly materials: TornusMaterialsKit;
  readonly foliage: TornusFoliageKit;
  /** Distance-budgeted XPBD cloth controller (baked rest drape on Fast; live cloth sway on nearest rigs in Balanced/Ultra). */
  readonly cloth: TornusClothController;
  readonly kinematics: TornusKinematicsKit;
  readonly physics: CANNON.World;
  readonly audio: TornusAudio;
  readonly ai: TornusAiBridge;
  readonly geo: TornusGeoBridge;
  readonly assets: TornusAssetBridge;
  /** Shared key-value state bag that persists across module hot-reloads (e.g., lighting refs, shared registries). */
  readonly shared: Map<string, unknown>;
  /** True while a mounted module has replaced the starter courtyard scene via scope.replaceStarterScene(). */
  isStarterSceneReplaced(): boolean;
  /** Sample the starter terrain height at world (x, z). Flat courtyard (y=0) within radius 16. */
  getTerrainHeight(x: number, z: number): number;
  /** Get the player's current world position, look vector, and ground point `distance` meters ahead. */
  getPlayerSnapshot(distance?: number): PlayerSnapshot;
  /** True when native FPS pointer-lock mouse-look mode (F key) is active. */
  isPointerLocked(): boolean;
  /** Toggle native FPS pointer-lock mouse-look mode on/off. */
  togglePointerLock(): void;
  /** Ray extending straight out from the center crosshair / camera look direction. */
  getAimRay(): THREE.Ray;
  /** True when the user is currently typing inside any text input, textarea, or Tornus's Shadow-DOM prompt bar. */
  isInputFocused(): boolean;
  /** Project screen client coordinates (clientX, clientY) through the active camera into a world-space THREE.Ray. */
  screenToWorldRay(clientX: number, clientY: number): THREE.Ray;
  /** Intersect screen client coordinates with the horizontal plane y = planeY (default 0) and snap Y to terrain height when planeY is omitted. */
  raycastGround(clientX: number, clientY: number, planeY?: number): THREE.Vector3 | null;
  /** Compute accurate world-space bounding box center, size, min, and max for any Object3D (ideal for seating, docking, stacking, or collision sizing). */
  getEntityBounds(obj: THREE.Object3D): {
    center: THREE.Vector3;
    size: THREE.Vector3;
    min: THREE.Vector3;
    max: THREE.Vector3;
  };
  /** Zero-render CPU spatial, ground-clearance, support, overlap, and camera-frustum query across mounted solid scene objects. */
  inspectSpatial(opts?: SpatialInspectOptions): SpatialSceneReport;
  /** Zero-render CPU rigid bone-length drift inspection across mounted `scope.registerBoneChain(...)` articulated chains. */
  inspectKinematics(opts?: { moduleId?: string }): KinematicsSceneReport;
  /** Zero-render CPU character motion & audio "feel" diagnostics across mounted modules. */
  inspectFeel(opts?: { moduleId?: string }): FeelSceneReport;
  /** One-call frame bottleneck attribution (`vsync_or_idle`, `cpu_module`, `draw_calls`, `gpu_passes`) and instancing candidates. */
  inspectPerformance(): PerformanceWhyReport;
  /** Deterministically advance physics, player movement, module `onUpdate` loops, and kinematics by `ticks` fixed steps without wall-clock sleeps. */
  step(ticks?: number, opts?: StepSimulationOptions): unknown;
  /** Reset `scope.useState(...)` live runtime state back to its declared `initialDefaults` (for one module or all mounted modules) without page reload. */
  resetModuleState(moduleId?: string): Promise<void>;
  /** Configure mobile/tablet touch-controls overlay (`"auto"` = coarse-pointer devices, `"on"` = always visible, `"off"` = hidden). */
  setTouchControlsMode(mode: TouchControlsMode): void;
  /** Inspect the resolved mobile touch surface plan (thumbstick, drag-look, ranked action chips, and dropped-verb diagnostics). */
  getTouchControlsPlan(): TouchControlsSurfacePlan;
  /**
   * Hand camera/movement control to a vehicle, RTS, racing, or third-person module (disables ground snapping, ±75m walk clamp, and default drag-look).
   * Pass `{ disablePointerLockKey: true }` if your module uses the `F` key or custom cursor interactions. Automatically released on unmount/hot-swap!
   */
  setCameraOverride(moduleId: string | null, opts?: { disablePointerLockKey?: boolean }): void;
  /** Return whichever camera is currently rendering and raycasting (default `runtime.camera` or an active custom camera such as an OrthographicCamera). */
  getActiveCamera(): THREE.Camera;
  /** Swap the active rendering & raycasting camera cleanly (pass `null` to restore `runtime.camera`). Prefer `scope.setActiveCamera()` for automatic Undo cleanup. */
  setActiveCamera(moduleId: string | null, camera: THREE.Camera | null, opts?: { disablePointerLockKey?: boolean }): void;
  /** Teleport the walking player position cleanly (e.g., exiting a spaceship back at a landing pad or waypoint). */
  setPlayerPosition(x: number, y: number, z: number, yaw?: number, pitch?: number): void;
  /** Broadcast a named world event to all active modules & NPCs. */
  emitEvent(type: string, detail: string, position?: THREE.Vector3, data?: Record<string, unknown>): void;
  /** Read the most recent world events (for NPC situational awareness). */
  getRecentEvents(limit?: number): WorldEvent[];
  /** Access active mounted module IDs. */
  getMountedModules(): string[];
  /**
   * Build a generalizable articulated skeletal humanoid character (~1.80m tall, feet at y=0)
   * with procedural bipedal walk/run/crouch/aim/fire/collapse animations, headgear, and realistic held weapons/equipment.
   * Add `handle.group` via `scope.addObject(handle.group)` and register `scope.onCleanup(() => handle.dispose())`.
   */
  createHumanoid(opts?: HumanoidOptions): HumanoidHandle;
  /**
   * Build and attach a detailed first-person weapon or equipment viewmodel (`silenced_pistol`, `rifle`, `sniper_rifle`, `flashlight`, etc.)
   * to `runtime.camera` with walk-bob, ADS aiming, recoil, muzzle flash, and reload animations. Always register `scope.onCleanup(() => vm.dispose())`.
   */
  createFirstPersonWeapon(opts: FirstPersonWeaponOptions): FirstPersonWeaponHandle;
}

export interface WorldModule {
  /** Unique module name (typically matches file basename). */
  name: string;
  /** Optional priority (lower mounts first; environment/lighting use 10, props/NPCs use 50). */
  order?: number;
  /** Called once when the module mounts or hot-reloads. Use `scope` to add objects/bodies/controls cleanly. */
  mount(runtime: TornusRuntime, scope: ModuleScope): void | Promise<void>;
  /** Called every animation frame with delta time `dt` (clamped <= 0.05s) and total `elapsed` seconds. */
  update?(dt: number, elapsed: number, runtime: TornusRuntime): void;
}
