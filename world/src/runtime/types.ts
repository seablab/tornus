import type * as THREE from "three";
import type * as CANNON from "cannon-es";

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

export const LAYER1_QUOTAS = {
  maxObjectsPerModule: 120,
  maxBodiesPerModule: 64,
  maxTimersPerModule: 8,
  minIntervalMs: 50,
  watchdogFrameMs: 18,
  watchdogStrikes: 12,
  maxUpdateErrors: 5,
} as const;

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
  /** Subscribe to world events (e.g. 'pillar_collapsed', 'npc_spoke', 'explosion'). */
  onEvent(eventType: string, handler: (event: WorldEvent) => void): void;
}

export interface SpeakOptions {
  pitch?: number;
  rate?: number;
  /** Cancel any currently playing speech immediately before starting this utterance. */
  interrupt?: boolean;
  /** Fired when actual browser speech playback begins. */
  onStart?: () => void;
  /** Fired once when playback finishes, errors, or is cancelled. */
  onEnd?: () => void;
}

export interface TornusAudio {
  unlock(): Promise<void>;
  playMaterialize(): void;
  playBeep(freq?: number, duration?: number): void;
  playImpact(strength?: number): void;
  playChime(notes?: string[]): void;
  /** Speak aloud via Web Speech API with real onStart/onEnd lifecycle callbacks and completion Promise. */
  speak(text: string, opts?: SpeakOptions): Promise<void>;
  /** True while browser speech synthesis is actively speaking. */
  isSpeaking(): boolean;
  /** Immediately cancel any queued or active speech playback. */
  cancelSpeech(): void;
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
}

export interface TornusRuntime {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly physics: CANNON.World;
  readonly audio: TornusAudio;
  readonly ai: TornusAiBridge;
  readonly geo: TornusGeoBridge;
  /** Shared key-value state bag that persists across module hot-reloads (e.g., lighting refs, shared registries). */
  readonly shared: Map<string, unknown>;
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
  /**
   * Hand camera/movement control to a vehicle/spaceship/flight module (disables ground snapping & ±75m walk clamp).
   * Automatically released when the owning module unmounts or hot-swaps!
   */
  setCameraOverride(moduleId: string | null): void;
  /** Teleport the walking player position cleanly (e.g., exiting a spaceship back at a landing pad or waypoint). */
  setPlayerPosition(x: number, y: number, z: number, yaw?: number, pitch?: number): void;
  /** Broadcast a named world event to all active modules & NPCs. */
  emitEvent(type: string, detail: string, position?: THREE.Vector3, data?: Record<string, unknown>): void;
  /** Read the most recent world events (for NPC situational awareness). */
  getRecentEvents(limit?: number): WorldEvent[];
  /** Access active mounted module IDs. */
  getMountedModules(): string[];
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
