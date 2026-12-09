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

export interface ModuleScope {
  readonly id: string;
  /** Add any Three.js Object3D (Mesh, Group, Light, Points, Sprite) to the scene; auto-disposed on HMR swap. */
  addObject<T extends THREE.Object3D>(obj: T): T;
  /** Add a Cannon-es physics body and optionally bind it to a Three.js mesh for automatic transform sync. */
  addBody(body: CANNON.Body, mesh?: THREE.Object3D): CANNON.Body;
  /** Register an interval or animation cleanup callback that runs automatically on HMR swap. */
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

export interface TornusAudio {
  unlock(): Promise<void>;
  playMaterialize(): void;
  playBeep(freq?: number, duration?: number): void;
  playImpact(strength?: number): void;
  playChime(notes?: string[]): void;
  speak(text: string, opts?: { pitch?: number; rate?: number }): void;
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
}

export interface TornusRuntime {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly physics: CANNON.World;
  readonly audio: TornusAudio;
  readonly ai: TornusAiBridge;
  /** Shared key-value state bag that persists across module hot-reloads (e.g., lighting refs, shared registries). */
  readonly shared: Map<string, unknown>;
  /** Sample the starter terrain height at world (x, z). Flat courtyard (y=0) within radius 16. */
  getTerrainHeight(x: number, z: number): number;
  /** Get the player's current world position, look vector, and ground point `distance` meters ahead. */
  getPlayerSnapshot(distance?: number): PlayerSnapshot;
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
