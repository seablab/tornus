import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import * as CANNON from "cannon-es";
import {
  LAYER1_QUOTAS,
  type AudioFeelTelemetry,
  type BoneChainRegistrationOptions,
  type CharacterFeelRegistrationOptions,
  type ControlSpec,
  type FeelSceneReport,
  type GuardrailsMode,
  type KinematicsSceneReport,
  type ModuleScope,
  type PerformanceWhyReport,
  type PlayerSnapshot,
  type ProceduralSplatArrays,
  type ProceduralSplatOptions,
  type RenderSurfaceHandle,
  type RenderSurfaceOptions,
  type ReplaceStarterSceneOptions,
  type SharedStateHandle,
  type SharedStateOptions,
  type SnapMindHandle,
  type SnapMindOptions,
  type SpatialInspectOptions,
  type SpatialSceneReport,
  type SplatDiagnostics,
  type SplatLoadOptions,
  type SplatModelHandle,
  type SplatStreamHandle,
  type SplatStreamOptions,
  type StepSimulationOptions,
  type TornusAssetBridge,
  type TornusFoliageKit,
  type TornusKinematicsKit,
  type TornusRuntime,
  type TornusSplatsBridge,
  type TouchActionBinding,
  type TouchControlsMode,
  type TouchControlsSurfacePlan,
  type Vec3Input,
  type WorldEvent,
  type WorldLabelHandle,
  type WorldLabelOptions,
  type WorldModule,
} from "./types";
import {
  computeVisibleSolidBounds,
  createEmptySpatialReport,
  inspectSpatialScene,
  type SpatialSceneEntryInput,
} from "./spatialDiagnostics";
import { createEmptyKinematicsReport, createTornusKinematics, KinematicsRegistry } from "./kinematics";
import {
  CharacterFeelRegistry,
  classifyFrameBottleneck,
  createEmptyFeelReport,
  detectInstancingCandidates,
} from "./feelDiagnostics";
import { createTornusFoliage } from "./foliage";
import { createTornusCloth, type TornusClothController } from "./clothPhysics";
import { createTornusGpuBridge, type TornusGpuBridge } from "./gpuBridge";
import { createTornusSplats, type InternalTornusSplatsBridge } from "./splats";
import { createSharedStateHandle, PersistentModuleStateRegistry } from "./stateStore";
import { resolveTouchControls, TouchControlsOverlay } from "./touchControls";
import { createTornusAudio } from "./audio";
import { createAiBridge, createGeoBridge } from "./aiBridge";
import { createAssetBridge } from "./assetClient";
import { sampleTerrainHeight } from "./builders";
import { TornusGraphicsRig } from "./graphics";
import { createTornusMaterials, type TornusMaterialsKit } from "./materials";
import { TornusSdfField } from "./sdfField";
import {
  createFirstPersonWeapon as buildFirstPersonWeapon,
  createHumanoid as buildHumanoid,
  type FirstPersonWeaponHandle,
  type FirstPersonWeaponOptions,
  type HumanoidHandle,
  type HumanoidOptions,
} from "./humanoid";

interface MountedModuleRecord {
  id: string;
  mod: WorldModule;
  objects: THREE.Object3D[];
  bodies: Array<{ body: CANNON.Body; mesh?: THREE.Object3D }>;
  intervals: Set<number>;
  timeouts: Set<number>;
  updaters: Array<(dt: number, elapsed: number) => void>;
  cleanups: Array<() => void>;
  objectClicks: Array<{ obj: THREE.Object3D; handler: (hit: THREE.Intersection) => void }>;
  canvasClicks: Array<(ray: THREE.Ray, hit: THREE.Intersection | null) => void>;
  controlEls: HTMLElement[];
  overlayEls: HTMLElement[];
  keyDownHandlers: Array<(e: KeyboardEvent) => void>;
  keyUpHandlers: Array<(e: KeyboardEvent) => void>;
  pointerDownHandlers: Array<(e: PointerEvent) => void>;
  pointerMoveHandlers: Array<(e: PointerEvent) => void>;
  pointerUpHandlers: Array<(e: PointerEvent) => void>;
  wheelHandlers: Array<(e: WheelEvent) => void>;
  contextMenuHandlers: Array<(e: MouseEvent) => void>;
  eventHandlers: Array<{ type: string; handler: (e: WorldEvent) => void }>;
  actions: TouchActionBinding[];
  emaUpdateMs: number;
  peakUpdateMs: number;
  slowFrameStrikes: number;
  errorStrikes: number;
  suspended: boolean;
}

interface ActiveWorldLabelRecord {
  moduleId: string;
  el: HTMLElement;
  textTargetEl: HTMLElement;
  target: THREE.Object3D | Vec3Input;
  offset: THREE.Vector3;
  maxDistance: number;
  fadeStartDistance: number;
  userVisible: boolean;
}

export interface RuntimeDiagnostics {
  player: PlayerSnapshot;
  pointerLocked: boolean;
  camera: {
    position: { x: number; y: number; z: number };
    fov: number;
    far: number;
    overrideOwner: string | null;
  };
  modules: string[];
  suspendedModules: string[];
  fps: number;
  objectCount: number;
  bodyCount: number;
  renderBudget: {
    guardrailsMode: GuardrailsMode;
    reflectorPasses: number;
    transmissionMeshes: number;
    heavyPasses: number;
    shadowCasters: number;
    drawCalls: number;
    triangles: number;
    drsScale: number;
    activeRenderSurfaces: number;
    budgetStatus: "healthy" | "heavy" | "strained";
  };
  sharedKeys: string[];
  lights: Array<{
    type: string;
    name: string;
    visible: boolean;
    intensity: number;
    distance?: number;
    decay?: number;
    position: { x: number; y: number; z: number };
  }>;
  topObjects: Array<{
    name: string;
    type: string;
    visible: boolean;
    childCount: number;
    position: { x: number; y: number; z: number };
    size?: { x: number; y: number; z: number };
    rotationY?: number;
  }>;
  spatial: SpatialSceneReport;
  kinematics: KinematicsSceneReport;
  feel: FeelSceneReport;
  organicAudit: {
    flags: Array<{
      name: string;
      subjectKind: "human" | "tree_foliage" | "animal_creature" | "sculpted_organic";
      primitiveTypes: string[];
      meshCount: number;
      reason: string;
    }>;
    warnings: string[];
  };
  audioFeel: AudioFeelTelemetry;
  performanceWhy: PerformanceWhyReport;
  splats: SplatDiagnostics;
  touchControls: TouchControlsSurfacePlan;
  warnings: string[];
  quotas: typeof LAYER1_QUOTAS;
  recentEvents: WorldEvent[];
  errors: Array<{ moduleId: string; message: string; timestamp: number }>;
}

function optBool(v: boolean | undefined, fallback: boolean): boolean {
  return v === undefined ? fallback : v;
}

function disposeObject3D(root: THREE.Object3D) {
  root.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (mesh.geometry && typeof mesh.geometry.dispose === "function") {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      mat.forEach((m) => m && typeof m.dispose === "function" && m.dispose());
    } else if (mat && typeof mat.dispose === "function") {
      mat.dispose();
    }
  });
}

export class TornusCore implements TornusRuntime {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: WebGPURenderer;
  readonly graphics: TornusGraphicsRig;
  readonly gpu: TornusGpuBridge;
  readonly splats: TornusSplatsBridge;
  readonly sdf: TornusSdfField;
  readonly materials: TornusMaterialsKit;
  readonly foliage: TornusFoliageKit;
  readonly cloth: TornusClothController;
  readonly kinematics: TornusKinematicsKit;
  readonly physics: CANNON.World;
  readonly audio = createTornusAudio();
  readonly ai = createAiBridge();
  readonly geo = createGeoBridge();
  readonly assets: TornusAssetBridge;
  readonly shared = new Map<string, unknown>();

  private readonly canvas: HTMLCanvasElement;
  private readonly controlsTray: HTMLElement | null;
  private readonly overlayRoot: HTMLElement | null;
  private readonly crosshairEl: HTMLElement | null;
  private readonly modules = new Map<string, MountedModuleRecord>();
  private readonly recentEvents: WorldEvent[] = [];
  private readonly errors: Array<{ moduleId: string; message: string; timestamp: number }> = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly kinematicsRegistry = new KinematicsRegistry();
  private readonly feelRegistry = new CharacterFeelRegistry();
  private readonly stateRegistry = new PersistentModuleStateRegistry();
  private readonly worldLabels = new Set<ActiveWorldLabelRecord>();
  private readonly internalSplats: InternalTornusSplatsBridge;
  private readonly postRenderHooks: Array<() => void> = [];
  private touchOverlay: TouchControlsOverlay | null = null;

  // Persistent player camera rig (survives every HMR hot-swap!)
  private readonly playerPos = new THREE.Vector3(0, 1.75, 11.5);
  private yaw = 0;
  private pitch = -0.08;
  private cameraOverrideOwner: string | null = null;
  private activeCamera: THREE.Camera;
  private activeCameraOwner: string | null = null;
  private disablePointerLockKey = false;
  private activeWalkRadius = 75;
  private customTerrainHeightFn: ((x: number, z: number) => number) | null = null;
  private readonly starterReplacements = new Map<
    string,
    { opts: ReplaceStarterSceneOptions; capturedModuleIds: Set<string> }
  >();
  private readonly takeoverSuspendedIds = new Set<string>();
  private mountEpoch = 0;
  private readonly moduleFirstMountEpoch = new Map<string, number>();
  private webglCanvasHidden = false;
  private savedStarterPlayer: { pos: THREE.Vector3; yaw: number; pitch: number } | null = null;
  private starterBodiesRemoved = false;
  private readonly keys = new Set<string>();
  private dragging = false;
  private dragMoved = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  private rafId = 0;
  private lastFrameTime = performance.now();
  private elapsed = 0;
  private fps = 60;
  private fpsFrames = 0;
  private fpsWindowStart = performance.now();
  private guardrailsMode: GuardrailsMode = "auto";
  private fidelityProfile: "performance" | "balanced" | "cinematic" = "balanced";

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.controlsTray = document.getElementById("world-controls-tray");
    this.overlayRoot = document.getElementById("world-overlay-root");
    this.crosshairEl = document.getElementById("fps-crosshair");

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color("#b7d4ec");

    this.camera = new THREE.PerspectiveCamera(
      54,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.15,
      4500
    );
    this.camera.rotation.order = "YXZ";
    this.activeCamera = this.camera;
    this.scene.add(this.camera);
    this.syncCamera();

    this.renderer = new WebGPURenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.sdf = new TornusSdfField();
    this.sdf.setGroundHeightSampler((x, z) => this.getTerrainHeight(x, z));
    this.materials = createTornusMaterials(this.sdf);
    this.foliage = createTornusFoliage();
    this.cloth = createTornusCloth();
    this.kinematics = createTornusKinematics(this.kinematicsRegistry);
    this.graphics = new TornusGraphicsRig(this.renderer, this.scene, this.camera, this.sdf);
    this.gpu = createTornusGpuBridge(this.renderer);
    this.internalSplats = createTornusSplats({
      renderer: this.renderer,
      scene: this.scene,
      graphics: this.graphics,
      getActiveCamera: () => this.activeCamera,
      screenToWorldRay: (cx, cy) => this.screenToWorldRay(cx, cy),
    });
    this.splats = this.internalSplats;
    this.assets = createAssetBridge(this.renderer, this.scene);

    if (typeof document !== "undefined" && (this.overlayRoot || document.body)) {
      this.touchOverlay = new TouchControlsOverlay(this.overlayRoot ?? document.body, {
        setVirtualKey: (code, down) => {
          if (down) this.keys.add(code);
          else this.keys.delete(code);
        },
        addLookDelta: (dx, dy) => {
          if (this.cameraOverrideOwner) return;
          this.yaw -= dx * 0.0042;
          this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.0036, -1.25, 1.25);
          this.syncCamera();
        },
        triggerAction: (actionId, keyCode) => {
          this.fireRegisteredAction(actionId, keyCode);
        },
      });
    }

    this.physics = new CANNON.World({
      gravity: new CANNON.Vec3(0, -9.82, 0),
    });
    this.physics.broadphase = new CANNON.SAPBroadphase(this.physics);
    this.physics.allowSleep = true;

    // Ground collider plane at courtyard level (y = 0)
    const groundBody = new CANNON.Body({
      type: CANNON.Body.STATIC,
      shape: new CANNON.Plane(),
    });
    groundBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    this.physics.addBody(groundBody);

    this.bindInputs();
    this.startLoop();
  }

  isStarterSceneReplaced(): boolean {
    return this.starterReplacements.size > 0;
  }

  getTerrainHeight(x: number, z: number): number {
    if (this.customTerrainHeightFn) {
      try {
        const h = this.customTerrainHeightFn(x, z);
        if (Number.isFinite(h)) return h;
      } catch {
        // Fall through to starter height
      }
    }
    return sampleTerrainHeight(x, z);
  }

  private syncStarterSceneState(): void {
    const entries = Array.from(this.starterReplacements.entries());
    const desiredSuspended = new Set<string>();
    let hideWebGLCanvas = false;

    if (entries.length === 0) {
      this.activeWalkRadius = 75;
      this.customTerrainHeightFn = null;
      this.shared.delete("starterSceneReplaced");
    } else {
      let hideCourtyard = false;
      let hideMeadow = false;
      let hideSky = false;
      let walkRadius = 75;
      let terrainFn: ((x: number, z: number) => number) | null = null;
      const ownerIds = new Set(entries.map(([ownerId]) => ownerId));
      const keepIds = new Set<string>();
      for (const [, { opts }] of entries) {
        if (Array.isArray(opts.keepModules)) {
          for (const k of opts.keepModules) keepIds.add(k);
        }
      }
      for (const [, { opts, capturedModuleIds }] of entries) {
        if (opts.hideCourtyard !== false) hideCourtyard = true;
        if (optBool(opts.hideMeadow, true)) hideMeadow = true;
        if (opts.hideSky === true) hideSky = true;
        if (opts.hideWebGLCanvas === true) hideWebGLCanvas = true;
        if (opts.suspendOtherModules === true) {
          for (const mId of capturedModuleIds) {
            if (!ownerIds.has(mId) && !keepIds.has(mId)) {
              desiredSuspended.add(mId);
            }
          }
        }
        if (typeof opts.walkRadius === "number" && opts.walkRadius > 20) {
          walkRadius = Math.max(walkRadius, opts.walkRadius);
        } else {
          walkRadius = Math.max(walkRadius, 220);
        }
        if (typeof opts.getTerrainHeight === "function") {
          terrainFn = opts.getTerrainHeight;
        }
      }
      this.activeWalkRadius = walkRadius;
      this.customTerrainHeightFn = terrainFn;
      this.shared.set("starterSceneReplaced", {
        hideCourtyard,
        hideMeadow,
        hideSky,
        hideWebGLCanvas,
        suspendOtherModules: desiredSuspended.size > 0,
      });
    }

    // Apply or restore WebGL canvas visibility (allows pure 2D HTML5 Canvas engine takeovers with 1-click Undo!)
    if (hideWebGLCanvas !== this.webglCanvasHidden) {
      this.webglCanvasHidden = hideWebGLCanvas;
      this.canvas.style.visibility = hideWebGLCanvas ? "hidden" : "";
      this.canvas.style.pointerEvents = hideWebGLCanvas ? "none" : "";
      if (hideWebGLCanvas && this.isPointerLocked()) {
        try {
          document.exitPointerLock?.();
        } catch {
          // Ignore
        }
      }
    }

    // Restore any modules no longer suspended by a takeover
    for (const prevId of Array.from(this.takeoverSuspendedIds)) {
      if (desiredSuspended.has(prevId)) continue;
      this.takeoverSuspendedIds.delete(prevId);
      const rec = this.modules.get(prevId);
      if (!rec) continue;
      rec.suspended = false;
      for (const obj of rec.objects) obj.visible = true;
      for (const el of rec.overlayEls) {
        el.style.display = el.dataset.tornusOrigDisplay ?? "";
        delete el.dataset.tornusOrigDisplay;
      }
      for (const el of rec.controlEls) {
        el.style.display = el.dataset.tornusOrigDisplay ?? "";
        delete el.dataset.tornusOrigDisplay;
      }
    }

    // Suspend & hide pre-existing modules requested by suspendOtherModules: true
    let newlySuspended = false;
    for (const targetId of desiredSuspended) {
      const rec = this.modules.get(targetId);
      if (!rec) continue;
      if (!this.takeoverSuspendedIds.has(targetId)) {
        this.takeoverSuspendedIds.add(targetId);
        newlySuspended = true;
      }
      rec.suspended = true;
      for (const obj of rec.objects) obj.visible = false;
      for (const el of rec.overlayEls) {
        if (el.dataset.tornusOrigDisplay === undefined) {
          el.dataset.tornusOrigDisplay = el.style.display;
        }
        el.style.display = "none";
      }
      for (const el of rec.controlEls) {
        if (el.dataset.tornusOrigDisplay === undefined) {
          el.dataset.tornusOrigDisplay = el.style.display;
        }
        el.style.display = "none";
      }
    }
    if (newlySuspended && typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }

    const flags = (this.shared.get("starterSceneReplaced") as {
      hideCourtyard: boolean;
      hideMeadow: boolean;
      hideSky: boolean;
    } | null) ?? { hideCourtyard: false, hideMeadow: false, hideSky: false };

    const centerpiece = this.modules.get("courtyardCenterpiece");
    if (centerpiece && !this.takeoverSuspendedIds.has("courtyardCenterpiece")) {
      centerpiece.suspended = flags.hideCourtyard;
      for (const obj of centerpiece.objects) {
        obj.visible = !flags.hideCourtyard;
        obj.traverse((child) => {
          if ((child as THREE.Light).isLight) {
            child.visible = !flags.hideCourtyard;
          }
        });
      }
    }

    const lightingMod = this.modules.get("lighting");
    if (lightingMod && !this.takeoverSuspendedIds.has("lighting")) {
      for (const el of lightingMod.controlEls) {
        el.style.display = flags.hideSky ? "none" : "";
      }
    }

    const env = this.modules.get("environment");
    if (env && !this.takeoverSuspendedIds.has("environment")) {
      for (const obj of env.objects) {
        if (obj.name === "meadow_terrain" || obj.name.startsWith("meadow_")) {
          obj.visible = !flags.hideMeadow;
        } else if (obj.name === "starter_sky_dome" || obj.name === "tornus_cumulus_layer") {
          obj.visible = !flags.hideSky;
        } else if (
          obj.name === "stone_courtyard" ||
          obj.name === "ambient_motes" ||
          obj.name.startsWith("courtyard_")
        ) {
          obj.visible = !flags.hideCourtyard;
        }
      }
    }
    this.sdf.setGroundHeightSampler((x, z) => this.getTerrainHeight(x, z));
    if (env) {
      if ((flags.hideCourtyard || this.takeoverSuspendedIds.has("environment")) && !this.starterBodiesRemoved) {
        for (const pair of env.bodies) {
          this.physics.removeBody(pair.body);
        }
        this.starterBodiesRemoved = true;
      } else if (!flags.hideCourtyard && !this.takeoverSuspendedIds.has("environment") && this.starterBodiesRemoved) {
        for (const pair of env.bodies) {
          if (!this.physics.bodies.includes(pair.body)) {
            this.physics.addBody(pair.body);
          }
        }
        this.starterBodiesRemoved = false;
      }
    }
  }

  isPointerLocked(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  togglePointerLock(): void {
    if (this.isPointerLocked()) {
      document.exitPointerLock?.();
    } else {
      try {
        this.canvas.requestPointerLock?.();
      } catch {
        // Pointer lock requires user gesture in some browsers
      }
    }
  }

  getAimRay(): THREE.Ray {
    if (this.cameraOverrideOwner) {
      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
      return new THREE.Ray(this.camera.position.clone(), dir);
    }
    const dir = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(this.pitch, this.yaw, 0, "YXZ")).normalize();
    return new THREE.Ray(this.camera.position.clone(), dir);
  }

  isInputFocused(): boolean {
    if (typeof document === "undefined") return false;
    let active: Element | null = document.activeElement;
    while (active && (active as HTMLElement).shadowRoot?.activeElement) {
      active = (active as HTMLElement).shadowRoot!.activeElement;
    }
    if (!(active instanceof HTMLElement)) return false;
    const tag = active.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || active.isContentEditable;
  }

  screenToWorldRay(clientX: number, clientY: number): THREE.Ray {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / w) * 2 - 1,
      -((clientY - rect.top) / h) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    return this.raycaster.ray.clone();
  }

  raycastGround(clientX: number, clientY: number, planeY?: number): THREE.Vector3 | null {
    const ray = this.screenToWorldRay(clientX, clientY);
    const targetY = planeY ?? 0;
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -targetY);
    const hit = new THREE.Vector3();
    if (!ray.intersectPlane(plane, hit)) return null;
    if (planeY === undefined) {
      hit.y = this.getTerrainHeight(hit.x, hit.z);
    }
    return hit;
  }

  getEntityBounds(obj: THREE.Object3D): {
    center: THREE.Vector3;
    size: THREE.Vector3;
    min: THREE.Vector3;
    max: THREE.Vector3;
  } {
    obj.updateWorldMatrix(true, true);
    const box = computeVisibleSolidBounds(obj);
    if (box.isEmpty()) {
      box.setFromObject(obj);
    }
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    if (box.isEmpty()) {
      obj.getWorldPosition(center);
      return { center, size, min: center.clone(), max: center.clone() };
    }
    box.getCenter(center);
    box.getSize(size);
    return { center, size, min: box.min.clone(), max: box.max.clone() };
  }

  setCameraOverride(moduleId: string | null, opts?: { disablePointerLockKey?: boolean }): void {
    this.cameraOverrideOwner = moduleId;
    this.disablePointerLockKey = Boolean(moduleId && opts?.disablePointerLockKey);
    if (!moduleId) {
      this.camera.rotation.order = "YXZ";
      this.syncCamera();
    }
  }

  getActiveCamera(): THREE.Camera {
    return this.activeCamera;
  }

  setActiveCamera(
    moduleId: string | null,
    camera: THREE.Camera | null,
    opts?: { disablePointerLockKey?: boolean }
  ): void {
    if (moduleId && camera) {
      this.activeCamera = camera;
      this.activeCameraOwner = moduleId;
      this.cameraOverrideOwner = moduleId;
      this.disablePointerLockKey = Boolean(opts?.disablePointerLockKey ?? true);
      if (this.isPointerLocked()) {
        try {
          document.exitPointerLock?.();
        } catch {
          // Ignore
        }
      }
      return;
    }
    if (!moduleId || this.activeCameraOwner === moduleId) {
      this.activeCamera = this.camera;
      this.activeCameraOwner = null;
      if (!moduleId || this.cameraOverrideOwner === moduleId) {
        this.setCameraOverride(null);
      }
    }
  }

  setPlayerPosition(x: number, y: number, z: number, yaw?: number, pitch?: number): void {
    this.playerPos.set(x, y, z);
    if (yaw !== undefined) this.yaw = yaw;
    if (pitch !== undefined) this.pitch = pitch;
    if (!this.cameraOverrideOwner) {
      this.syncCamera();
    }
  }

  getPlayerSnapshot(distance = 6): PlayerSnapshot {
    if (this.cameraOverrideOwner) {
      const pos = this.camera.position;
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
      const ahead = pos.clone().addScaledVector(forward, distance);
      const euler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, "YXZ");
      return {
        position: {
          x: Number(pos.x.toFixed(2)),
          y: Number(pos.y.toFixed(2)),
          z: Number(pos.z.toFixed(2)),
        },
        forward: {
          x: Number(forward.x.toFixed(3)),
          y: Number(forward.y.toFixed(3)),
          z: Number(forward.z.toFixed(3)),
        },
        pointAhead: {
          x: Number(ahead.x.toFixed(2)),
          y: Number(ahead.y.toFixed(2)),
          z: Number(ahead.z.toFixed(2)),
        },
        yaw: Number(euler.y.toFixed(3)),
        pitch: Number(euler.x.toFixed(3)),
      };
    }
    const forward = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(this.pitch, this.yaw, 0, "YXZ"));
    const horiz = new THREE.Vector3(forward.x, 0, forward.z);
    if (horiz.lengthSq() < 1e-6) horiz.set(0, 0, -1);
    horiz.normalize();
    const ax = this.playerPos.x + horiz.x * distance;
    const az = this.playerPos.z + horiz.z * distance;
    const ay = this.getTerrainHeight(ax, az);
    return {
      position: {
        x: Number(this.playerPos.x.toFixed(2)),
        y: Number(this.playerPos.y.toFixed(2)),
        z: Number(this.playerPos.z.toFixed(2)),
      },
      forward: {
        x: Number(forward.x.toFixed(3)),
        y: Number(forward.y.toFixed(3)),
        z: Number(forward.z.toFixed(3)),
      },
      pointAhead: {
        x: Number(ax.toFixed(2)),
        y: Number(ay.toFixed(2)),
        z: Number(az.toFixed(2)),
      },
      yaw: Number(this.yaw.toFixed(3)),
      pitch: Number(this.pitch.toFixed(3)),
    };
  }

  emitEvent(type: string, detail: string, position?: THREE.Vector3, data?: Record<string, unknown>): void {
    const evt: WorldEvent = {
      type,
      timestamp: Date.now(),
      detail,
      position: position
        ? { x: Number(position.x.toFixed(2)), y: Number(position.y.toFixed(2)), z: Number(position.z.toFixed(2)) }
        : undefined,
      data,
    };
    this.recentEvents.push(evt);
    if (this.recentEvents.length > 40) this.recentEvents.shift();

    for (const rec of this.modules.values()) {
      for (const sub of rec.eventHandlers) {
        if (sub.type === "*" || sub.type === type) {
          try {
            sub.handler(evt);
          } catch (err) {
            this.recordError(rec.id, err);
          }
        }
      }
    }
  }

  getRecentEvents(limit = 12): WorldEvent[] {
    return this.recentEvents.slice(-limit);
  }

  createHumanoid(opts?: HumanoidOptions): HumanoidHandle {
    return buildHumanoid(opts, {
      materials: this.materials,
      getTerrainHeight: (x, z) => this.getTerrainHeight(x, z),
    });
  }

  createFirstPersonWeapon(opts: FirstPersonWeaponOptions): FirstPersonWeaponHandle {
    return buildFirstPersonWeapon(this.camera, opts);
  }

  setGuardrailsMode(mode: GuardrailsMode): void {
    this.guardrailsMode = mode === "relaxed" ? "relaxed" : "auto";
    if (this.guardrailsMode === "relaxed") {
      // Un-suspend any module that was paused solely for slow-frame watchdog strikes
      for (const rec of this.modules.values()) {
        if (rec.suspended && rec.errorStrikes < LAYER1_QUOTAS.maxUpdateErrors) {
          rec.suspended = false;
          rec.slowFrameStrikes = 0;
        }
      }
    }
  }

  getGuardrailsMode(): GuardrailsMode {
    return this.guardrailsMode;
  }

  /** Live user-controlled Visual Fidelity & Performance Profile (`performance` | `balanced` | `cinematic`). */
  setFidelityProfile(profile: "performance" | "balanced" | "cinematic"): void {
    const clean = profile === "performance" || profile === "cinematic" ? profile : "balanced";
    this.fidelityProfile = clean;
    this.shared.set("tornus:fidelityProfile", clean);
    this.cloth.setFidelityProfile(clean);
    this.setGuardrailsMode(clean === "cinematic" ? "relaxed" : "auto");
  }

  getFidelityProfile(): "performance" | "balanced" | "cinematic" {
    return this.fidelityProfile;
  }

  getMountedModules(): string[] {
    return Array.from(this.modules.keys()).sort();
  }

  inspectSpatial(opts?: SpatialInspectOptions): SpatialSceneReport {
    if (this.webglCanvasHidden) {
      return createEmptySpatialReport();
    }
    const entries: SpatialSceneEntryInput[] = [];
    for (const rec of this.modules.values()) {
      if (rec.suspended) continue;
      const mountOrder = this.moduleFirstMountEpoch.get(rec.id) ?? 0;
      for (const obj of rec.objects) {
        entries.push({ moduleId: rec.id, object: obj, mountOrder });
      }
    }
    return inspectSpatialScene({
      entries,
      camera: this.activeCamera,
      getTerrainHeight: (x, z) => this.getTerrainHeight(x, z),
      options: opts,
    });
  }

  inspectKinematics(opts?: { moduleId?: string }): KinematicsSceneReport {
    if (this.webglCanvasHidden) {
      return createEmptyKinematicsReport();
    }
    return this.kinematicsRegistry.inspect(opts);
  }

  inspectFeel(opts?: { moduleId?: string }): FeelSceneReport {
    if (this.webglCanvasHidden) {
      return createEmptyFeelReport();
    }
    return this.feelRegistry.inspect(opts);
  }

  inspectPerformance(): PerformanceWhyReport {
    const BASE_MODULES = new Set(["environment", "lighting"]);
    const moduleObjects: Array<{ moduleId: string; objects: readonly THREE.Object3D[] }> = [];
    const moduleTimings: Array<{ moduleId: string; emaMs: number; peakMs: number }> = [];

    for (const rec of this.modules.values()) {
      if (rec.suspended) continue;
      moduleTimings.push({
        moduleId: rec.id,
        emaMs: rec.emaUpdateMs,
        peakMs: rec.peakUpdateMs,
      });
      if (!BASE_MODULES.has(rec.id)) {
        moduleObjects.push({ moduleId: rec.id, objects: rec.objects });
      }
    }

    const candidates = this.webglCanvasHidden ? [] : detectInstancingCandidates(moduleObjects);
    const drawCalls = this.renderer.info?.render?.calls ?? 0;
    const triangles = this.renderer.info?.render?.triangles ?? 0;
    return classifyFrameBottleneck({
      fps: this.fps,
      drawCalls,
      triangles,
      heavyPasses: this.graphics.getFrameStats().activeRenderSurfaces,
      moduleTimings,
      instancingCandidates: candidates,
    });
  }

  setTouchControlsMode(mode: TouchControlsMode): void {
    this.touchOverlay?.setMode(mode);
  }

  getTouchControlsPlan(): TouchControlsSurfacePlan {
    return this.touchOverlay ? this.touchOverlay.getPlan() : resolveTouchControls(this.collectActiveActions());
  }

  getModuleStateSnapshot(): Record<string, Record<string, Record<string, unknown>>> {
    return this.stateRegistry.snapshot();
  }

  private collectActiveActions(): TouchActionBinding[] {
    const all: TouchActionBinding[] = [];
    for (const rec of this.modules.values()) {
      if (rec.suspended) continue;
      for (const act of rec.actions) all.push(act);
    }
    return all;
  }

  private syncTouchActions(): void {
    this.touchOverlay?.updateBindings(this.collectActiveActions());
  }

  private fireRegisteredAction(actionId?: string, keyCode?: string): void {
    for (const rec of this.modules.values()) {
      if (rec.suspended) continue;
      for (const act of rec.actions) {
        if ((actionId && act.id === actionId) || (!actionId && keyCode && act.key === keyCode)) {
          try {
            act.onTrigger?.();
          } catch (err) {
            this.recordError(rec.id, err);
          }
        }
      }
    }
  }

  private ensureResetStateButton(): void {
    if (!this.controlsTray || typeof document === "undefined") return;
    const existing = document.getElementById("tornus-reset-state-wrap");
    if (!this.stateRegistry.hasStates()) {
      existing?.remove();
      return;
    }
    if (existing) return;
    const wrap = document.createElement("div");
    wrap.id = "tornus-reset-state-wrap";
    wrap.className = "tornus-world-control";
    const btn = document.createElement("button");
    btn.id = "tornus-reset-state-btn";
    btn.textContent = "Reset Live State";
    btn.title = "Reset persistent scope.useState(...) runtime values back to their authored defaults";
    btn.addEventListener("click", () => {
      void this.audio.unlock();
      void this.resetModuleState();
    });
    wrap.appendChild(btn);
    this.controlsTray.appendChild(wrap);
  }

  async resetModuleState(moduleId?: string): Promise<void> {
    const affected = this.stateRegistry.reset(moduleId);
    for (const id of affected) {
      const rec = this.modules.get(id);
      if (rec) {
        await this.mountOrSwap(id, rec.mod, true);
      }
    }
    this.emitEvent(
      "state_reset",
      moduleId ? `Reset live state for "${moduleId}".` : "Reset live persistent module state.",
      undefined,
      { affected }
    );
  }

  step(ticks = 1, opts?: StepSimulationOptions): RuntimeDiagnostics {
    const count = Math.max(0, Math.min(3600, Math.floor(ticks)));
    const dt = Math.max(0.001, Math.min(0.1, opts?.dt ?? 1 / 60));
    const addedKeys: string[] = [];

    if (opts?.keys) {
      for (const k of opts.keys) {
        if (!this.keys.has(k)) {
          this.keys.add(k);
          addedKeys.push(k);
        }
      }
    }

    if (opts?.pressKeys && opts.pressKeys.length > 0) {
      for (const keyCode of opts.pressKeys) {
        this.fireRegisteredAction(undefined, keyCode);
        const synthDown =
          typeof KeyboardEvent === "function"
            ? new KeyboardEvent("keydown", { code: keyCode, key: keyCode })
            : ({ code: keyCode, key: keyCode, repeat: false } as KeyboardEvent);
        for (const rec of this.modules.values()) {
          if (rec.suspended) continue;
          for (const fn of rec.keyDownHandlers) {
            try {
              fn(synthDown);
            } catch (err) {
              this.recordError(rec.id, err);
            }
          }
        }
        const synthUp =
          typeof KeyboardEvent === "function"
            ? new KeyboardEvent("keyup", { code: keyCode, key: keyCode })
            : ({ code: keyCode, key: keyCode } as KeyboardEvent);
        for (const rec of this.modules.values()) {
          if (rec.suspended) continue;
          for (const fn of rec.keyUpHandlers) {
            try {
              fn(synthUp);
            } catch (err) {
              this.recordError(rec.id, err);
            }
          }
        }
      }
    }

    try {
      for (let i = 0; i < count; i++) {
        this.elapsed += dt;
        this.advanceSimulationTick(dt);
      }
      if (opts?.render && !this.webglCanvasHidden) {
        this.internalSplats.tick(this.activeCamera);
        this.graphics.render(this.activeCamera);
      }
    } finally {
      for (const k of addedKeys) {
        this.keys.delete(k);
      }
    }

    return this.getDiagnostics();
  }

  getDiagnostics(): RuntimeDiagnostics {
    let objectCount = 0;
    let reflectorPasses = 0;
    let transmissionMeshes = 0;
    let shadowCasters = 0;
    const nameCounts = new Map<string, number>();
    const lights: RuntimeDiagnostics["lights"] = [];
    const tmpPos = new THREE.Vector3();

    this.scene.traverse((obj) => {
      objectCount++;
      if (obj !== this.scene && obj.name) {
        nameCounts.set(obj.name, (nameCounts.get(obj.name) ?? 0) + 1);
      }
      if (obj.visible) {
        if (obj.castShadow) shadowCasters++;
        const maybeSpecial = obj as THREE.Object3D & { isReflector?: boolean; isWater?: boolean };
        if (
          maybeSpecial.isReflector ||
          maybeSpecial.isWater ||
          obj.constructor?.name === "Reflector" ||
          obj.constructor?.name === "Water" ||
          obj.constructor?.name === "Water2"
        ) {
          reflectorPasses++;
        }
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh && mesh.material) {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) {
            const phys = m as THREE.MeshPhysicalMaterial;
            if (typeof phys.transmission === "number" && phys.transmission > 0.01) {
              transmissionMeshes++;
              break;
            }
          }
        }
      }
      if ((obj as THREE.Light).isLight && lights.length < 16) {
        const l = obj as THREE.Light & { distance?: number; decay?: number };
        l.getWorldPosition(tmpPos);
        lights.push({
          type: l.type,
          name: l.name || "(unnamed)",
          visible: l.visible,
          intensity: Number(l.intensity.toFixed(2)),
          ...(typeof l.distance === "number" ? { distance: l.distance } : {}),
          ...(typeof l.decay === "number" ? { decay: l.decay } : {}),
          position: {
            x: Number(tmpPos.x.toFixed(1)),
            y: Number(tmpPos.y.toFixed(1)),
            z: Number(tmpPos.z.toFixed(1)),
          },
        });
      }
    });

    const topObjects: RuntimeDiagnostics["topObjects"] = [];
    const tmpBox = new THREE.Box3();
    const tmpSize = new THREE.Vector3();
    for (const child of this.scene.children) {
      if (topObjects.length >= 32) break;
      let sizeInfo: { x: number; y: number; z: number } | undefined;
      if (!(child as THREE.Light).isLight) {
        tmpBox.setFromObject(child);
        if (!tmpBox.isEmpty()) {
          tmpBox.getSize(tmpSize);
          if (Number.isFinite(tmpSize.x) && tmpSize.x < 10_000) {
            sizeInfo = {
              x: Number(tmpSize.x.toFixed(2)),
              y: Number(tmpSize.y.toFixed(2)),
              z: Number(tmpSize.z.toFixed(2)),
            };
          }
        }
      }
      topObjects.push({
        name: child.name || `(${child.type})`,
        type: child.type,
        visible: child.visible,
        childCount: child.children.length,
        position: {
          x: Number(child.position.x.toFixed(1)),
          y: Number(child.position.y.toFixed(1)),
          z: Number(child.position.z.toFixed(1)),
        },
        ...(sizeInfo ? { size: sizeInfo } : {}),
        rotationY: Number(child.rotation.y.toFixed(2)),
      });
    }

    const warnings: string[] = [];
    for (const [name, count] of nameCounts.entries()) {
      if (count > 1) {
        warnings.push(`Duplicate scene object name "${name}" (x${count})`);
      }
    }

    const suspendedModules = Array.from(this.modules.values())
      .filter((r) => r.suspended)
      .map((r) => r.id);
    if (suspendedModules.length > 0) {
      warnings.push(`Suspended modules: ${suspendedModules.join(", ")}`);
    }

    const heavyPasses = reflectorPasses + (transmissionMeshes > 0 ? 1 : 0);
    const drawCalls = this.renderer.info?.render?.calls ?? 0;
    const triangles = this.renderer.info?.render?.triangles ?? 0;
    const budgetStatus: "healthy" | "heavy" | "strained" =
      this.fps < 24 || heavyPasses >= 6 || drawCalls > 450
        ? "strained"
        : this.fps < 40 || heavyPasses >= 3 || drawCalls > 220
          ? "heavy"
          : "healthy";

    if (this.guardrailsMode === "auto") {
      if (heavyPasses >= 4) {
        warnings.push(
          `High GPU pass count: ${heavyPasses} extra full-scene passes (${reflectorPasses} reflectors/water, ${transmissionMeshes} transmission meshes) at ${this.fps} FPS`
        );
      } else if (this.fps > 0 && this.fps < 28) {
        warnings.push(`Low frame rate (${this.fps} FPS, ${drawCalls} draw calls, ${triangles} tris)`);
      }
    }

    const spatial = this.inspectSpatial({ maxEntities: 24 });
    for (const sw of spatial.warnings) {
      warnings.push(sw);
    }
    const kinematics = this.inspectKinematics();
    for (const kw of kinematics.warnings) {
      warnings.push(kw);
    }
    const feel = this.inspectFeel();
    for (const fw of feel.warnings) {
      warnings.push(fw);
    }
    const organicAudit = this.inspectOrganicFidelity();
    for (const ow of organicAudit.warnings) {
      warnings.push(ow);
    }
    const audioFeel = this.audio.getTelemetry();
    for (const aw of audioFeel.warnings) {
      warnings.push(aw);
    }
    const performanceWhy = this.inspectPerformance();
    for (const pw of performanceWhy.warnings) {
      warnings.push(pw);
    }
    const frameStats = this.graphics.getFrameStats();
    const touchControls = this.getTouchControlsPlan();

    return {
      player: this.getPlayerSnapshot(6),
      pointerLocked: this.isPointerLocked(),
      camera: {
        position: {
          x: Number(this.camera.position.x.toFixed(2)),
          y: Number(this.camera.position.y.toFixed(2)),
          z: Number(this.camera.position.z.toFixed(2)),
        },
        fov: Number(this.camera.fov.toFixed(1)),
        far: this.camera.far,
        overrideOwner: this.cameraOverrideOwner,
      },
      modules: this.getMountedModules(),
      suspendedModules,
      fps: this.fps,
      objectCount,
      bodyCount: this.physics.bodies.length,
      renderBudget: {
        guardrailsMode: this.guardrailsMode,
        reflectorPasses,
        transmissionMeshes,
        heavyPasses: heavyPasses + frameStats.activeRenderSurfaces,
        shadowCasters,
        drawCalls,
        triangles,
        drsScale: frameStats.drsScale,
        activeRenderSurfaces: frameStats.activeRenderSurfaces,
        budgetStatus,
      },
      sharedKeys: Array.from(this.shared.keys()).sort(),
      lights,
      topObjects,
      spatial,
      kinematics,
      feel,
      organicAudit,
      audioFeel,
      performanceWhy,
      splats: this.internalSplats.getDiagnostics(),
      touchControls,
      warnings: warnings.slice(0, 16),
      quotas: LAYER1_QUOTAS,
      recentEvents: this.getRecentEvents(8),
      errors: this.errors.slice(-6),
    };
  }

  clearErrors(): void {
    this.errors.length = 0;
  }

  /**
   * Fast deterministic scan of visible organic-named scene roots to flag primitive-only proxies
   * (e.g., CylinderGeometry/ConeGeometry stick trees or CapsuleGeometry/SphereGeometry people)
   * while passing real MakeHuman skinned meshes, Layer-1 `runtime.foliage` curved trees, and loaded glTF scans.
   */
  private inspectOrganicFidelity(): RuntimeDiagnostics["organicAudit"] {
    const PRIMITIVES = new Set([
      "CylinderGeometry",
      "ConeGeometry",
      "SphereGeometry",
      "CapsuleGeometry",
      "BoxGeometry",
      "IcosahedronGeometry",
      "DodecahedronGeometry",
      "OctahedronGeometry",
      "TorusGeometry",
    ]);
    const HUMAN_RE =
      /(?:^|[\s_-])(human|humanoid|person|npc|guard|soldier|legionary|centurion|knight|villager|citizen|civilian|merchant|comedian|lincoln|character|avatar)(?:$|[\s_-\d])/i;
    const TREE_RE =
      /(?:^|[\s_-])(tree|olive|oak|pine|birch|cypress|willow|palm|bush|shrub|hedge|sapling)(?:$|[\s_-\d])/i;
    const CREATURE_RE =
      /(?:^|[\s_-])(horse|warhorse|dog|wolf|deer|stag|bear|lion|eagle|bird|dragon|creature|monster|animal)(?:$|[\s_-\d])/i;
    const SCULPTED_RE = /(?:^|[\s_-])(statue|bust|sculpture|gargoyle|amphora|relic)(?:$|[\s_-\d])/i;

    const flags: RuntimeDiagnostics["organicAudit"]["flags"] = [];
    const warnings: string[] = [];

    const SUBTREE_PROP_RE =
      /^(?:equipment_|weapon_|prop_|shield_|helmet_|armor_)/i;
    const seenFlagged = new Set<string>();

    const pushFlag = (
      name: string,
      subjectKind: "human" | "tree_foliage" | "animal_creature" | "sculpted_organic",
      primitiveTypes: string[],
      meshCount: number,
      reason: string
    ) => {
      const key = `${subjectKind}:${name}`;
      if (seenFlagged.has(key)) return;
      seenFlagged.add(key);
      flags.push({ name, subjectKind, primitiveTypes, meshCount, reason });
      warnings.push(`Organic proxy: ${reason}`);
    };

    const checkSubtreeProps = (parent: THREE.Object3D): void => {
      parent.traverse((sub) => {
        if (sub === parent || !sub.visible || !sub.name) return;
        if (!SUBTREE_PROP_RE.test(sub.name) && !sub.userData?.proceduralWeaponPlaceholder) return;
        if (sub.userData?.source === "gltf" || sub.userData?.objectClass === "tier2_scanned_model") return;
        let hasSculptedSub = false;
        let subMeshCount = 0;
        const subPrims = new Set<string>();
        sub.traverse((leaf) => {
          if (!leaf.visible) return;
          if (leaf.userData?.source === "gltf" || leaf.userData?.objectClass === "tier2_scanned_model") {
            hasSculptedSub = true;
          }
          const lm = leaf as THREE.Mesh;
          if (lm.isMesh && lm.geometry) {
            // Skip tiny muzzle-flash FX octahedron
            if (lm.geometry.type === "OctahedronGeometry" && !lm.visible) return;
            subMeshCount++;
            const gt = lm.geometry.type || "";
            const posAttr = lm.geometry.getAttribute?.("position");
            const vCount = posAttr ? posAttr.count : 0;
            if (PRIMITIVES.has(gt)) subPrims.add(gt);
            else if (vCount >= 300) hasSculptedSub = true;
          }
        });
        if (!hasSculptedSub && subPrims.size > 0 && subMeshCount >= 2) {
          const primitiveTypes = Array.from(subPrims);
          pushFlag(
            sub.name,
            "sculpted_organic",
            primitiveTypes,
            subMeshCount,
            `Attached prop/equipment "${sub.name}" uses raw primitives (${primitiveTypes.join(", ")}) instead of a real Objaverse/CC0 .glb.`
          );
        }
      });
    };

    const checkNode = (root: THREE.Object3D): void => {
      if (!root.visible || !root.name) return;
      const name = root.name.trim();
      let subjectKind: "human" | "tree_foliage" | "animal_creature" | "sculpted_organic" | null = null;
      if (HUMAN_RE.test(name)) subjectKind = "human";
      else if (TREE_RE.test(name)) subjectKind = "tree_foliage";
      else if (CREATURE_RE.test(name)) subjectKind = "animal_creature";
      else if (SCULPTED_RE.test(name)) subjectKind = "sculpted_organic";
      if (!subjectKind) return;

      let hasSkinned = false;
      let hasSculpted = false;
      let meshCount = 0;
      const prims = new Set<string>();

      root.traverse((child) => {
        if (!child.visible) return;
        const m = child as THREE.Mesh & { isSkinnedMesh?: boolean };
        if (m.isSkinnedMesh) hasSkinned = true;
        if (
          child.userData?.tornusHumanoid ||
          child.userData?.foliageSpecies ||
          child.userData?.source === "gltf" ||
          child.userData?.objectClass === "tier2_scanned_model"
        ) {
          hasSculpted = true;
        }
        if (m.isMesh && m.geometry) {
          meshCount++;
          const gType = m.geometry.type || "";
          const posAttr = m.geometry.getAttribute?.("position");
          const vCount = posAttr ? posAttr.count : 0;
          if (PRIMITIVES.has(gType)) {
            prims.add(gType);
          } else if (vCount >= 300) {
            hasSculpted = true;
          }
        }
      });

      if (!hasSkinned && !hasSculpted && prims.size > 0 && meshCount > 0) {
        const primitiveTypes = Array.from(prims);
        const reason =
          subjectKind === "human"
            ? `Human subject "${name}" uses raw primitives (${primitiveTypes.join(", ")}) instead of MakeHuman/glTF.`
            : subjectKind === "tree_foliage"
              ? `Botanical subject "${name}" uses raw primitives (${primitiveTypes.join(", ")}) instead of runtime.foliage or scanned CC0.`
              : `Organic/sculpted subject "${name}" uses raw primitives (${primitiveTypes.join(", ")}).`;
        pushFlag(name, subjectKind, primitiveTypes, meshCount, reason);
      } else if (subjectKind === "human") {
        // Independently audit attached weapons/gear subtrees so primitive Lego weapons can't hide behind a parent SkinnedMesh!
        checkSubtreeProps(root);
      }
    };

    for (const child of this.scene.children) {
      checkNode(child);
      if (child.children.length > 0 && child.children.length <= 24) {
        for (const sub of child.children) {
          checkNode(sub);
        }
      }
    }

    return { flags: flags.slice(0, 8), warnings: warnings.slice(0, 6) };
  }

  private recordError(moduleId: string, err: unknown): void {
    const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    console.error(`[Tornus module error in ${moduleId}]`, err);
    this.errors.push({ moduleId, message, timestamp: Date.now() });
    if (this.errors.length > 20) this.errors.shift();
    window.dispatchEvent(new CustomEvent("tornus:runtime-error", { detail: { moduleId, message } }));
  }

  async mountOrSwap(id: string, mod: WorldModule, isHotSwap = false): Promise<void> {
    if (!this.moduleFirstMountEpoch.has(id)) {
      this.moduleFirstMountEpoch.set(id, ++this.mountEpoch);
    }
    this.unmount(id, isHotSwap);

    const record: MountedModuleRecord = {
      id,
      mod,
      objects: [],
      bodies: [],
      intervals: new Set(),
      timeouts: new Set(),
      updaters: [],
      cleanups: [],
      objectClicks: [],
      canvasClicks: [],
      controlEls: [],
      overlayEls: [],
      keyDownHandlers: [],
      keyUpHandlers: [],
      pointerDownHandlers: [],
      pointerMoveHandlers: [],
      pointerUpHandlers: [],
      wheelHandlers: [],
      contextMenuHandlers: [],
      eventHandlers: [],
      actions: [],
      emaUpdateMs: 0,
      peakUpdateMs: 0,
      slowFrameStrikes: 0,
      errorStrikes: 0,
      suspended: false,
    };

    const scope: ModuleScope = {
      id,
      addObject: <T extends THREE.Object3D>(obj: T): T => {
        const objCap =
          this.guardrailsMode === "relaxed"
            ? LAYER1_QUOTAS.maxObjectsPerModule * 3
            : LAYER1_QUOTAS.maxObjectsPerModule;
        if (record.objects.length >= objCap) {
          throw new Error(
            `Layer-1 quota exceeded in "${id}": max ${objCap} top-level objects per module.`
          );
        }
        this.scene.add(obj);
        record.objects.push(obj);
        return obj;
      },
      addBody: (body: CANNON.Body, mesh?: THREE.Object3D): CANNON.Body => {
        const bodyCap =
          this.guardrailsMode === "relaxed"
            ? LAYER1_QUOTAS.maxBodiesPerModule * 3
            : LAYER1_QUOTAS.maxBodiesPerModule;
        if (record.bodies.length >= bodyCap) {
          throw new Error(
            `Layer-1 quota exceeded in "${id}": max ${bodyCap} physics bodies per module.`
          );
        }
        this.physics.addBody(body);
        record.bodies.push({ body, mesh });
        return body;
      },
      setInterval: (fn: () => void, ms: number): number => {
        if (record.intervals.size + record.timeouts.size >= LAYER1_QUOTAS.maxTimersPerModule) {
          throw new Error(
            `Layer-1 quota exceeded in "${id}": max ${LAYER1_QUOTAS.maxTimersPerModule} managed timers per module.`
          );
        }
        const safeMs = Math.max(LAYER1_QUOTAS.minIntervalMs, Number(ms) || LAYER1_QUOTAS.minIntervalMs);
        const timerId = window.setInterval(() => {
          if (record.suspended || !this.modules.has(id)) return;
          try {
            fn();
          } catch (err) {
            this.recordError(id, err);
          }
        }, safeMs);
        record.intervals.add(timerId);
        return timerId;
      },
      setTimeout: (fn: () => void, ms: number): number => {
        if (record.intervals.size + record.timeouts.size >= LAYER1_QUOTAS.maxTimersPerModule) {
          throw new Error(
            `Layer-1 quota exceeded in "${id}": max ${LAYER1_QUOTAS.maxTimersPerModule} managed timers per module.`
          );
        }
        const safeMs = Math.max(0, Number(ms) || 0);
        const timerId = window.setTimeout(() => {
          record.timeouts.delete(timerId);
          if (record.suspended || !this.modules.has(id)) return;
          try {
            fn();
          } catch (err) {
            this.recordError(id, err);
          }
        }, safeMs);
        record.timeouts.add(timerId);
        return timerId;
      },
      clearTimer: (timerId: number): void => {
        if (record.intervals.delete(timerId)) window.clearInterval(timerId);
        if (record.timeouts.delete(timerId)) window.clearTimeout(timerId);
      },
      onUpdate: (fn: (dt: number, elapsed: number) => void) => {
        record.updaters.push(fn);
      },
      onCleanup: (fn: () => void) => {
        record.cleanups.push(fn);
      },
      onClickObject: (obj: THREE.Object3D, handler: (hit: THREE.Intersection) => void) => {
        record.objectClicks.push({ obj, handler });
      },
      onCanvasClick: (handler: (ray: THREE.Ray, hit: THREE.Intersection | null) => void) => {
        record.canvasClicks.push(handler);
      },
      addControl: (spec: ControlSpec) => {
        if (!this.controlsTray) return;
        const el = this.buildControlElement(spec);
        this.controlsTray.appendChild(el);
        record.controlEls.push(el);
      },
      addOverlay: <T extends HTMLElement>(el: T): T => {
        const host = this.overlayRoot ?? document.body;
        host.appendChild(el);
        // Default non-canvas UI overlays above full-viewport canvas surfaces (z-index: 1) unless explicitly layered
        if (el.tagName !== "CANVAS" && !el.style.zIndex && typeof window !== "undefined") {
          const computed = window.getComputedStyle(el);
          if (computed.zIndex === "auto" || computed.zIndex === "0") {
            if (computed.position === "static") el.style.position = "relative";
            el.style.zIndex = "20";
          }
        }
        record.overlayEls.push(el);
        return el;
      },
      isKeyDown: (code: string): boolean => {
        if (this.isInputFocused()) return false;
        return this.keys.has(code);
      },
      onKeyDown: (handler: (e: KeyboardEvent) => void) => {
        record.keyDownHandlers.push(handler);
      },
      onKeyUp: (handler: (e: KeyboardEvent) => void) => {
        record.keyUpHandlers.push(handler);
      },
      onPointerDown: (handler: (e: PointerEvent) => void) => {
        record.pointerDownHandlers.push(handler);
      },
      onPointerMove: (handler: (e: PointerEvent) => void) => {
        record.pointerMoveHandlers.push(handler);
      },
      onPointerUp: (handler: (e: PointerEvent) => void) => {
        record.pointerUpHandlers.push(handler);
      },
      onWheel: (handler: (e: WheelEvent) => void) => {
        record.wheelHandlers.push(handler);
      },
      onContextMenu: (handler: (e: MouseEvent) => void) => {
        record.contextMenuHandlers.push(handler);
      },
      onEvent: (eventType: string, handler: (event: WorldEvent) => void) => {
        record.eventHandlers.push({ type: eventType, handler });
      },
      replaceStarterScene: (opts?: ReplaceStarterSceneOptions) => {
        if (this.starterReplacements.size === 0 && !this.savedStarterPlayer) {
          this.savedStarterPlayer = {
            pos: this.playerPos.clone(),
            yaw: this.yaw,
            pitch: this.pitch,
          };
        }
        const ownerEpoch = this.moduleFirstMountEpoch.get(id) ?? Number.MAX_SAFE_INTEGER;
        const capturedModuleIds = new Set<string>(
          Array.from(this.modules.keys()).filter((k) => {
            if (k === id) return false;
            const kEpoch = this.moduleFirstMountEpoch.get(k) ?? 0;
            return kEpoch < ownerEpoch;
          })
        );
        this.starterReplacements.set(id, { opts: opts ?? {}, capturedModuleIds });
        this.syncStarterSceneState();

        if (opts?.spawn && Array.isArray(opts.spawn) && opts.spawn.length === 3) {
          const [sx, sy, sz] = opts.spawn;
          let nextYaw = this.yaw;
          let nextPitch = this.pitch;
          if (opts.lookAt && Array.isArray(opts.lookAt) && opts.lookAt.length === 3) {
            const [lx, ly, lz] = opts.lookAt;
            const dx = lx - sx;
            const dy = ly - sy;
            const dz = lz - sz;
            const horiz = Math.hypot(dx, dz);
            if (horiz > 1e-4) {
              nextYaw = Math.atan2(-dx, -dz);
              nextPitch = THREE.MathUtils.clamp(Math.atan2(dy, horiz), -1.25, 1.25);
            }
          }
          this.setPlayerPosition(sx, sy, sz, nextYaw, nextPitch);
        }

        record.cleanups.push(() => {
          if (!this.starterReplacements.delete(id)) return;
          this.syncStarterSceneState();
          if (this.starterReplacements.size === 0 && this.savedStarterPlayer) {
            const prev = this.savedStarterPlayer;
            this.savedStarterPlayer = null;
            this.setPlayerPosition(prev.pos.x, prev.pos.y, prev.pos.z, prev.yaw, prev.pitch);
          }
        });
      },
      setActiveCamera: (camera: THREE.Camera | null, opts?: { disablePointerLockKey?: boolean }) => {
        this.setActiveCamera(id, camera, opts);
      },
      addSdfShape: (spec) => {
        if (Array.isArray(spec)) {
          this.sdf.addShapes(id, spec);
        } else {
          this.sdf.addShape(id, spec);
        }
      },
      addInteriorZone: (zone) => {
        this.sdf.addInteriorZone(id, zone);
      },
      setSdfVolumeBounds: (bounds) => {
        this.sdf.setVolumeBounds(id, bounds);
      },
      registerBoneChain: (
        chainId: string,
        joints: readonly THREE.Object3D[],
        opts?: BoneChainRegistrationOptions
      ) => {
        this.kinematicsRegistry.registerChain(id, chainId, joints, opts);
      },
      registerCharacterFeel: (
        characterId: string,
        root: THREE.Object3D,
        opts?: CharacterFeelRegistrationOptions
      ) => {
        this.feelRegistry.register(id, characterId, root, opts);
      },
      useState: <T extends Record<string, unknown>>(stateKey: string, initialDefaults: T): T => {
        const st = this.stateRegistry.useState(id, stateKey, initialDefaults);
        this.ensureResetStateButton();
        return st;
      },
      useSharedState: <T extends Record<string, unknown>>(
        stateKey: string,
        initialDefaults: T,
        opts?: SharedStateOptions
      ): SharedStateHandle<T> => {
        const handle = createSharedStateHandle(`${id}::${stateKey}`, initialDefaults, opts);
        record.cleanups.push(() => handle.dispose());
        return handle;
      },
      addWorldLabel: (
        target: THREE.Object3D | Vec3Input,
        content: string | HTMLElement,
        opts?: WorldLabelOptions
      ): WorldLabelHandle => {
        const host = this.overlayRoot ?? document.body;
        const wrap = document.createElement("div");
        wrap.className = `tornus-world-label${opts?.className ? ` ${opts.className}` : ""}`;
        wrap.style.cssText =
          "position:fixed;left:0;top:0;transform:translate3d(-9999px,-9999px,0);will-change:transform,opacity;" +
          `pointer-events:${opts?.interactive ? "auto" : "none"};z-index:21;`;
        let textTarget: HTMLElement;
        if (typeof content === "string") {
          const plate = document.createElement("div");
          plate.style.cssText =
            "background:rgba(13,17,23,0.82);backdrop-filter:blur(8px);border:1px solid rgba(255,255,255,0.18);" +
            "color:#f0f4f8;padding:4px 9px;border-radius:8px;font-size:11px;font-weight:600;white-space:nowrap;" +
            "box-shadow:0 4px 12px rgba(0,0,0,0.35);";
          plate.textContent = content;
          wrap.appendChild(plate);
          textTarget = plate;
        } else {
          wrap.appendChild(content);
          textTarget = content;
        }
        host.appendChild(wrap);

        const off = opts?.offset;
        const offsetVec = !off
          ? new THREE.Vector3(0, 1.9, 0)
          : "x" in off
            ? new THREE.Vector3(off.x, off.y, off.z)
            : new THREE.Vector3(off[0], off[1], off[2]);
        const maxDist = Math.max(2, opts?.maxDistance ?? 48);
        const fadeStart = Math.max(1, opts?.fadeStartDistance ?? maxDist * 0.72);

        const labelRec: ActiveWorldLabelRecord = {
          moduleId: id,
          el: wrap,
          textTargetEl: textTarget,
          target,
          offset: offsetVec,
          maxDistance: maxDist,
          fadeStartDistance: fadeStart,
          userVisible: true,
        };
        this.worldLabels.add(labelRec);

        const disposeLabel = () => {
          if (this.worldLabels.delete(labelRec)) {
            wrap.remove();
          }
        };
        record.cleanups.push(disposeLabel);

        return {
          element: wrap,
          setText: (txt: string) => {
            labelRec.textTargetEl.textContent = txt;
          },
          setVisible: (vis: boolean) => {
            labelRec.userVisible = vis;
            if (!vis) wrap.style.display = "none";
          },
          setTarget: (nextTarget: THREE.Object3D | Vec3Input) => {
            labelRec.target = nextTarget;
          },
          dispose: disposeLabel,
        };
      },
      createSnapMind: (opts: SnapMindOptions): SnapMindHandle => {
        const mind = this.ai.createSnapMind(opts);
        record.cleanups.push(() => mind.dispose());
        return mind;
      },
      registerAction: (spec: TouchActionBinding): void => {
        record.actions.push(spec);
        this.syncTouchActions();
      },
      createRenderSurface: (opts: RenderSurfaceOptions): RenderSurfaceHandle => {
        const surf = this.graphics.createRenderSurface(opts, () => ({
          x: this.playerPos.x,
          y: this.playerPos.y,
          z: this.playerPos.z,
        }));
        record.cleanups.push(() => surf.dispose());
        return surf;
      },
      loadSplat: async (opts: SplatLoadOptions): Promise<SplatModelHandle> => {
        let aborted = false;
        record.cleanups.push(() => {
          aborted = true;
        });
        const handle = await this.internalSplats.load(opts);
        if (aborted || !this.modules.has(id)) {
          handle.dispose();
          return handle;
        }
        record.cleanups.push(() => handle.dispose());
        return handle;
      },
      createProceduralSplats: async (
        arrays: ProceduralSplatArrays,
        opts?: ProceduralSplatOptions
      ): Promise<SplatModelHandle> => {
        let aborted = false;
        record.cleanups.push(() => {
          aborted = true;
        });
        const handle = await this.internalSplats.createProcedural(arrays, opts);
        if (aborted || !this.modules.has(id)) {
          handle.dispose();
          return handle;
        }
        record.cleanups.push(() => handle.dispose());
        return handle;
      },
      streamSplats: async (opts: SplatStreamOptions): Promise<SplatStreamHandle> => {
        let aborted = false;
        record.cleanups.push(() => {
          aborted = true;
        });
        const handle = await this.internalSplats.stream(opts);
        if (aborted || !this.modules.has(id)) {
          handle.dispose();
          return handle;
        }
        record.cleanups.push(() => handle.dispose());
        return handle;
      },
    };

    this.modules.set(id, record);
    try {
      await mod.mount(this, scope);
      // Re-apply starter replacement flags if a starter module itself hot-reloaded while replaced
      if ((id === "environment" || id === "courtyardCenterpiece") && this.starterReplacements.size > 0) {
        this.syncStarterSceneState();
      }
      if (isHotSwap) {
        this.audio.playMaterialize();
        this.emitEvent("module_swapped", `Hot-swapped module "${id}" live.`, undefined, { moduleId: id });
      }
    } catch (err) {
      this.recordError(id, err);
    }
  }

  unmount(id: string, preserveEpoch = false): void {
    const rec = this.modules.get(id);
    if (!rec) return;
    this.modules.delete(id);
    if (!preserveEpoch) {
      this.moduleFirstMountEpoch.delete(id);
    }
    if (this.activeCameraOwner === id) {
      this.setActiveCamera(id, null);
    }
    if (this.cameraOverrideOwner === id) {
      this.setCameraOverride(null);
    }

    // Clear all Layer-1 managed timers & flush any queued TTS utterances from previous module instances
    for (const tid of rec.intervals) window.clearInterval(tid);
    for (const tid of rec.timeouts) window.clearTimeout(tid);
    rec.intervals.clear();
    rec.timeouts.clear();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }

    for (const fn of rec.cleanups) {
      try {
        fn();
      } catch {
        // Ignore cleanup failures
      }
    }
    this.sdf.clearOwner(id);
    this.kinematicsRegistry.clearOwner(id);
    this.feelRegistry.clearOwner(id);
    if (!preserveEpoch) {
      this.stateRegistry.clearModule(id);
      this.ensureResetStateButton();
    }
    for (const lbl of Array.from(this.worldLabels)) {
      if (lbl.moduleId === id) {
        this.worldLabels.delete(lbl);
        lbl.el.remove();
      }
    }
    for (const { body } of rec.bodies) {
      this.physics.removeBody(body);
    }
    for (const obj of rec.objects) {
      this.scene.remove(obj);
      disposeObject3D(obj);
    }
    for (const el of rec.controlEls) {
      el.remove();
    }
    for (const el of rec.overlayEls) {
      el.remove();
    }
    this.syncTouchActions();
  }

  private buildControlElement(spec: ControlSpec): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "tornus-world-control";
    wrap.dataset.controlId = spec.id;

    if (spec.kind === "button") {
      const btn = document.createElement("button");
      btn.textContent = spec.label;
      btn.addEventListener("click", () => {
        void this.audio.unlock();
        spec.onClick();
      });
      wrap.appendChild(btn);
    } else if (spec.kind === "slider") {
      const lbl = document.createElement("label");
      const nameSpan = document.createElement("span");
      nameSpan.textContent = spec.label;
      const valSpan = document.createElement("span");
      valSpan.textContent = String(spec.value);
      lbl.append(nameSpan, valSpan);

      const input = document.createElement("input");
      input.type = "range";
      input.min = String(spec.min);
      input.max = String(spec.max);
      input.step = String(spec.step);
      input.value = String(spec.value);
      input.addEventListener("input", () => {
        const v = Number(input.value);
        valSpan.textContent = String(v);
        spec.onChange(v);
      });
      wrap.append(lbl, input);
    } else if (spec.kind === "toggle") {
      const lbl = document.createElement("label");
      lbl.style.cursor = "pointer";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = spec.checked;
      cb.addEventListener("change", () => spec.onChange(cb.checked));
      const span = document.createElement("span");
      span.textContent = spec.label;
      lbl.append(span, cb);
      wrap.appendChild(lbl);
    }
    return wrap;
  }

  private isTypingInUi(eOrTarget: Event | EventTarget | null): boolean {
    if (this.isInputFocused()) return true;
    if (eOrTarget && typeof (eOrTarget as Event).composedPath === "function") {
      for (const node of (eOrTarget as Event).composedPath()) {
        if (node instanceof HTMLElement) {
          const tag = node.tagName;
          if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || node.isContentEditable) {
            return true;
          }
        }
      }
      return false;
    }
    if (!(eOrTarget instanceof HTMLElement)) return false;
    const tag = eOrTarget.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || eOrTarget.isContentEditable;
  }

  private isEventInsideTornusHud(e: Event): boolean {
    if (typeof e.composedPath === "function") {
      for (const node of e.composedPath()) {
        if (
          node instanceof HTMLElement &&
          (node.id === "tornus-hud-host" || node.id === "world-controls-tray")
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private bindInputs(): void {
    window.addEventListener("resize", () => {
      this.camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
      this.camera.updateProjectionMatrix();
      this.graphics.onResize(window.innerWidth, window.innerHeight);
    });

    window.addEventListener("keydown", (e) => {
      if (this.isTypingInUi(e)) return;
      if (e.code === "KeyF" && !this.disablePointerLockKey && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        this.togglePointerLock();
        return;
      }
      this.keys.add(e.code);
      if (!e.repeat) {
        this.fireRegisteredAction(undefined, e.code);
      }
      for (const rec of this.modules.values()) {
        if (rec.suspended) continue;
        for (const fn of rec.keyDownHandlers) {
          try {
            fn(e);
          } catch (err) {
            this.recordError(rec.id, err);
          }
        }
      }
    });
    window.addEventListener("keyup", (e) => {
      this.keys.delete(e.code);
      if (this.isTypingInUi(e)) return;
      for (const rec of this.modules.values()) {
        if (rec.suspended) continue;
        for (const fn of rec.keyUpHandlers) {
          try {
            fn(e);
          } catch (err) {
            this.recordError(rec.id, err);
          }
        }
      }
    });
    window.addEventListener("blur", () => this.keys.clear());

    document.addEventListener("pointerlockchange", () => {
      const locked = this.isPointerLocked();
      this.crosshairEl?.classList.toggle("visible", locked);
      if (locked) this.dragging = false;
    });

    this.canvas.addEventListener("pointerdown", (e) => {
      void this.audio.unlock();
      for (const rec of this.modules.values()) {
        if (rec.suspended) continue;
        for (const fn of rec.pointerDownHandlers) {
          try {
            fn(e);
          } catch (err) {
            this.recordError(rec.id, err);
          }
        }
      }
      if (e.button !== 0) return;
      if (this.isPointerLocked()) {
        // In native FPS mode, clicking fires directly along the center crosshair!
        this.handleCenterAimClick();
        return;
      }
      this.dragging = true;
      this.dragMoved = false;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
    });

    this.canvas.addEventListener("wheel", (e) => {
      for (const rec of this.modules.values()) {
        if (rec.suspended) continue;
        for (const fn of rec.wheelHandlers) {
          try {
            fn(e);
          } catch (err) {
            this.recordError(rec.id, err);
          }
        }
      }
    }, { passive: false });

    this.canvas.addEventListener("contextmenu", (e) => {
      let handled = false;
      for (const rec of this.modules.values()) {
        if (rec.suspended) continue;
        for (const fn of rec.contextMenuHandlers) {
          handled = true;
          try {
            fn(e);
          } catch (err) {
            this.recordError(rec.id, err);
          }
        }
      }
      if (handled) e.preventDefault();
    });

    // When a pure 2D overlay canvas hides the WebGL canvas (hideWebGLCanvas: true), forward pointerdown,
    // wheel, and contextmenu events on the 2D canvas to scope.onPointerDown/onWheel/onContextMenu cleanly
    // while ignoring clicks inside Tornus's Shadow-DOM HUD or controls tray!
    window.addEventListener("pointerdown", (e) => {
      if (!this.webglCanvasHidden || this.isEventInsideTornusHud(e) || this.isTypingInUi(e)) return;
      void this.audio.unlock();
      for (const rec of this.modules.values()) {
        if (rec.suspended) continue;
        for (const fn of rec.pointerDownHandlers) {
          try {
            fn(e);
          } catch (err) {
            this.recordError(rec.id, err);
          }
        }
      }
    });

    window.addEventListener("wheel", (e) => {
      if (!this.webglCanvasHidden || this.isEventInsideTornusHud(e)) return;
      for (const rec of this.modules.values()) {
        if (rec.suspended) continue;
        for (const fn of rec.wheelHandlers) {
          try {
            fn(e);
          } catch (err) {
            this.recordError(rec.id, err);
          }
        }
      }
    }, { passive: false });

    window.addEventListener("contextmenu", (e) => {
      if (!this.webglCanvasHidden || this.isEventInsideTornusHud(e)) return;
      let handled = false;
      for (const rec of this.modules.values()) {
        if (rec.suspended) continue;
        for (const fn of rec.contextMenuHandlers) {
          handled = true;
          try {
            fn(e);
          } catch (err) {
            this.recordError(rec.id, err);
          }
        }
      }
      if (handled) e.preventDefault();
    });

    window.addEventListener("mousemove", (e) => {
      if (!this.isPointerLocked() || this.cameraOverrideOwner) return;
      this.yaw -= e.movementX * 0.0026;
      this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * 0.0022, -1.25, 1.25);
      this.syncCamera();
    });

    window.addEventListener("pointermove", (e) => {
      for (const rec of this.modules.values()) {
        if (rec.suspended) continue;
        for (const fn of rec.pointerMoveHandlers) {
          try {
            fn(e);
          } catch (err) {
            this.recordError(rec.id, err);
          }
        }
      }
      if (!this.dragging || this.isPointerLocked()) return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      if (Math.abs(dx) + Math.abs(dy) > 3) this.dragMoved = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      if (this.cameraOverrideOwner) return;
      this.yaw -= dx * 0.0042;
      this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.0036, -1.25, 1.25);
      this.syncCamera();
    });

    window.addEventListener("pointerup", (e) => {
      for (const rec of this.modules.values()) {
        if (rec.suspended) continue;
        for (const fn of rec.pointerUpHandlers) {
          try {
            fn(e);
          } catch (err) {
            this.recordError(rec.id, err);
          }
        }
      }
      if (!this.dragging) return;
      const wasClick = !this.dragMoved && e.target === this.canvas;
      this.dragging = false;
      if (wasClick) {
        this.handleCanvasClick(e.clientX, e.clientY);
      }
    });
  }

  private handleCenterAimClick(): void {
    this.raycaster.setFromCamera(new THREE.Vector2(0, 0), this.activeCamera);
    this.dispatchRayClick();
  }

  private handleCanvasClick(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    this.dispatchRayClick();
  }

  private dispatchRayClick(): void {
    let bestHit: THREE.Intersection | null = null;
    for (const rec of this.modules.values()) {
      if (rec.suspended) continue;
      for (const entry of rec.objectClicks) {
        const hits = this.raycaster.intersectObject(entry.obj, true);
        if (hits.length > 0) {
          if (!bestHit || hits[0].distance < bestHit.distance) {
            bestHit = hits[0];
          }
          try {
            entry.handler(hits[0]);
          } catch (err) {
            this.recordError(rec.id, err);
          }
        }
      }
    }

    const allHits = this.raycaster.intersectObjects(this.scene.children, true);
    const primaryHit = allHits[0] ?? bestHit;
    for (const rec of this.modules.values()) {
      if (rec.suspended) continue;
      for (const handler of rec.canvasClicks) {
        try {
          handler(this.raycaster.ray.clone(), primaryHit);
        } catch (err) {
          this.recordError(rec.id, err);
        }
      }
    }
  }

  private updatePlayer(dt: number): void {
    if (this.cameraOverrideOwner) return;
    const groundY = this.getTerrainHeight(this.playerPos.x, this.playerPos.z);
    const zeroGRadius = Math.max(85, this.activeWalkRadius + 25);
    const inZeroG =
      Math.hypot(this.playerPos.x, this.playerPos.z) > zeroGRadius ||
      this.playerPos.y - groundY > 45;

    if (inZeroG) {
      // Smooth zero-G EVA floating movement when stepping outside a vehicle in orbit/space (never snaps back to ±75m!)
      const forward = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(this.pitch, this.yaw, 0, "YXZ"));
      const right = new THREE.Vector3(1, 0, 0).applyEuler(new THREE.Euler(this.pitch, this.yaw, 0, "YXZ"));
      const move = new THREE.Vector3();
      if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) move.add(forward);
      if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) move.sub(forward);
      if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) move.add(right);
      if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) move.sub(right);
      if (this.keys.has("Space")) move.y += 1;
      if (this.keys.has("KeyC")) move.y -= 1;
      if (move.lengthSq() > 0) {
        move.normalize();
        const speed = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") ? 28.0 : 9.0;
        this.playerPos.addScaledVector(move, speed * dt);
      }
      this.syncCamera();
      return;
    }

    const forward = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const move = new THREE.Vector3();

    if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) move.add(forward);
    if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) move.sub(forward);
    if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) move.add(right);
    if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) move.sub(right);

    if (move.lengthSq() > 0) {
      move.normalize();
      const speed = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") ? 13.0 : 6.2;
      this.playerPos.addScaledVector(move, speed * dt);
      const r = this.activeWalkRadius;
      this.playerPos.x = THREE.MathUtils.clamp(this.playerPos.x, -r, r);
      this.playerPos.z = THREE.MathUtils.clamp(this.playerPos.z, -r, r);
    }

    const targetY = this.getTerrainHeight(this.playerPos.x, this.playerPos.z) + 1.75;
    this.playerPos.y = THREE.MathUtils.lerp(this.playerPos.y, targetY, Math.min(1, dt * 12));
    this.syncCamera();
  }

  /**
   * Pin or release a free inspection camera pose `(position, lookAt, fov)` for multi-camera visual verification
   * (including low water-refraction angles, aerial overviews, and underwater dives below `getTerrainHeight`).
   */
  setInspectionCameraPose(
    pose: { position: [number, number, number]; lookAt: [number, number, number]; fov?: number } | null
  ): void {
    if (!pose) {
      if (this.cameraOverrideOwner === "__visual_inspector__") {
        this.cameraOverrideOwner = null;
      }
      this.activeCamera = this.camera;
      if (this.camera.fov !== 68) {
        this.camera.fov = 68;
        this.camera.updateProjectionMatrix();
      }
      this.syncCamera();
      return;
    }
    this.cameraOverrideOwner = "__visual_inspector__";
    this.activeCamera = this.camera;
    if (typeof pose.fov === "number" && pose.fov !== this.camera.fov) {
      this.camera.fov = pose.fov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
    this.camera.lookAt(pose.lookAt[0], pose.lookAt[1], pose.lookAt[2]);
    this.camera.updateMatrixWorld();
  }

  /**
   * Capture the live WebGPU (or 2D-takeover overlay) canvas synchronously inside the active animation frame
   * right after `graphics.render()` completes, before WebGPU presents and clears the swapchain.
   */
  private captureLiveCanvasAfterRender(
    targetWidth: number,
    targetHeight: number
  ): Promise<{
    width: number;
    height: number;
    imageBase64: string;
    rgbaBase64: string;
  }> {
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        reject(new Error("Timed out waiting for live render frame capture."));
      }, 8_000);

      const grab = () => {
        window.clearTimeout(timeout);
        try {
          let srcCanvas: HTMLCanvasElement = this.canvas;
          if (this.webglCanvasHidden && this.overlayRoot) {
            const overlayCanvas = this.overlayRoot.querySelector("canvas");
            if (overlayCanvas instanceof HTMLCanvasElement && overlayCanvas.width > 0 && overlayCanvas.height > 0) {
              srcCanvas = overlayCanvas;
            }
          }
          const w = Math.max(64, Math.min(960, Math.round(targetWidth)));
          const h = Math.max(48, Math.min(540, Math.round(targetHeight)));
          const off = document.createElement("canvas");
          off.width = w;
          off.height = h;
          const ctx = off.getContext("2d", { willReadFrequently: true });
          if (!ctx) {
            reject(new Error("Failed to acquire 2D canvas context for render probe."));
            return;
          }
          ctx.drawImage(srcCanvas, 0, 0, w, h);
          const rgba = ctx.getImageData(0, 0, w, h).data;
          let bin = "";
          const chunk = 0x8000;
          for (let i = 0; i < rgba.length; i += chunk) {
            bin += String.fromCharCode.apply(null, Array.from(rgba.subarray(i, i + chunk)));
          }
          const dataUrl = off.toDataURL("image/png");
          const comma = dataUrl.indexOf(",");
          resolve({
            width: w,
            height: h,
            imageBase64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
            rgbaBase64: btoa(bin),
          });
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      };

      if (this.webglCanvasHidden) {
        requestAnimationFrame(() => grab());
      } else {
        this.postRenderHooks.push(grab);
      }
    });
  }

  /**
   * Capture a structured Mode 1 visual render probe (real-time viewport, isolated Asset Bench turntable,
   * and/or unbiased WebGPUPathTracer reference oracle) while cleanly restoring camera, HUD, and visibility.
   */
  async captureRenderProbe(spec?: {
    mode?: "viewport" | "pathtrace" | "turntable";
    camera?: { position: [number, number, number]; lookAt: [number, number, number]; fov?: number };
    targetModule?: string;
    samples?: number;
    maxBounces?: number;
    resolution?: [number, number];
    includeReference?: boolean;
  }): Promise<{
    ok: boolean;
    mode: "viewport" | "pathtrace" | "turntable";
    width: number;
    height: number;
    imageBase64: string;
    rgbaBase64: string;
    mimeType: "image/png";
    renderMs: number;
    referenceImageBase64?: string;
    referenceRgbaBase64?: string;
    referenceSamples?: number;
    referenceRenderMs?: number;
    liveState: Record<string, unknown>;
    metadata: Record<string, unknown>;
    error?: string;
  }> {
    const mode = spec?.mode ?? (spec?.targetModule ? "turntable" : "viewport");
    const wantRef = Boolean(spec?.includeReference || mode === "pathtrace");
    const reqW = spec?.resolution?.[0] ?? 480;
    const reqH = spec?.resolution?.[1] ?? 270;
    const w = Math.max(160, Math.min(640, Math.round(reqW)));
    const h = Math.max(100, Math.min(360, Math.round(reqH)));
    const t0 = performance.now();

    // Save live camera & HUD state for guaranteed restoration
    const prevCameraOverride = this.cameraOverrideOwner;
    const prevActiveCamera = this.activeCamera;
    const prevCamPos = this.camera.position.clone();
    const prevCamQuat = this.camera.quaternion.clone();
    const prevCamFov = this.camera.fov;
    const wasReferenceMode = this.graphics.isReferenceMode();

    const hiddenChrome: Array<{ el: HTMLElement; prevDisplay: string }> = [];
    const hiddenObjects: Array<{ obj: THREE.Object3D; prevVisible: boolean }> = [];
    let cameraMoved = false;
    let isolatedModuleId: string | null = null;
    let isolatedBoundsSummary: Record<string, unknown> | undefined;

    try {
      // Hide Tornus chrome overlays so captured pixels contain only scene output
      for (const sel of ["#tornus-hud-host", "#world-controls-tray", "#fps-crosshair", "#controls-hint"]) {
        const el = document.querySelector(sel);
        if (el instanceof HTMLElement && el.style.display !== "none") {
          hiddenChrome.push({ el, prevDisplay: el.style.display });
          el.style.display = "none";
        }
      }

      // Optional Asset Bench isolation: isolate a single mounted module on a clean 3/4 macro framing
      if (spec?.targetModule && !this.webglCanvasHidden) {
        const cleanedTarget = spec.targetModule
          .trim()
          .replace(/^.*\//, "")
          .replace(/\.(ts|tsx|js|jsx)$/i, "");
        const targetRec =
          this.modules.get(spec.targetModule) ??
          this.modules.get(cleanedTarget) ??
          Array.from(this.modules.values()).find(
            (m) => m.id.toLowerCase() === cleanedTarget.toLowerCase()
          );
        if (targetRec) {
          isolatedModuleId = targetRec.id;
          const targetBox = new THREE.Box3();
          const scratch = new THREE.Box3();
          for (const obj of targetRec.objects) {
            computeVisibleSolidBounds(obj, scratch);
            if (!scratch.isEmpty()) targetBox.union(scratch);
          }

          if (mode === "turntable") {
            const keepLightsOnly = new Set(["lighting", "environment"]);
            for (const rec of this.modules.values()) {
              if (rec.id === targetRec.id) continue;
              for (const obj of rec.objects) {
                if (keepLightsOnly.has(rec.id)) {
                  // Keep lights and sky dome visible so the isolated asset stays physically lit, hide non-sky geometry
                  obj.traverse((child) => {
                    const isLight = (child as THREE.Light).isLight;
                    const isSky = /sky|sun|dome/i.test(child.name || "");
                    if (!isLight && !isSky && (child as THREE.Mesh).isMesh && child.visible) {
                      hiddenObjects.push({ obj: child, prevVisible: true });
                      child.visible = false;
                    }
                  });
                } else if (obj.visible) {
                  hiddenObjects.push({ obj, prevVisible: true });
                  obj.visible = false;
                }
              }
            }
          }

          if (!spec.camera && !targetBox.isEmpty()) {
            const center = targetBox.getCenter(new THREE.Vector3());
            const size = targetBox.getSize(new THREE.Vector3());
            const radius = Math.max(0.45, size.length() * 0.5);
            const fov = 50;
            const dist = (radius / Math.sin(THREE.MathUtils.degToRad(fov * 0.5))) * 1.25;
            const dir = new THREE.Vector3(0.72, 0.34, 0.72).normalize();
            const camPos: [number, number, number] = [
              center.x + dir.x * dist,
              Math.max(center.y + dir.y * dist, this.getTerrainHeight(center.x + dir.x * dist, center.z + dir.z * dist) + 0.5),
              center.z + dir.z * dist,
            ];
            this.setInspectionCameraPose({
              position: camPos,
              lookAt: [center.x, center.y, center.z],
              fov,
            });
            cameraMoved = true;
            isolatedBoundsSummary = {
              center: [Number(center.x.toFixed(2)), Number(center.y.toFixed(2)), Number(center.z.toFixed(2))],
              size: [Number(size.x.toFixed(2)), Number(size.y.toFixed(2)), Number(size.z.toFixed(2))],
            };
          }
        }
      }

      if (spec?.camera) {
        this.setInspectionCameraPose(spec.camera);
        cameraMoved = true;
      }

      // Let at least 2 animation frames settle with the updated camera/isolation
      for (let i = 0; i < 2; i++) {
        await new Promise<void>((r) => requestAnimationFrame(() => r()));
      }

      const rtStart = performance.now();
      const rtShot = await this.captureLiveCanvasAfterRender(w, h);
      const rtMs = Math.round(performance.now() - rtStart);

      const liveSnap =
        typeof (window as unknown as { __TORNUS_LIVE_SNAPSHOT__?: () => Record<string, unknown> })
          .__TORNUS_LIVE_SNAPSHOT__ === "function"
          ? (window as unknown as { __TORNUS_LIVE_SNAPSHOT__: () => Record<string, unknown> }).__TORNUS_LIVE_SNAPSHOT__()
          : { mode: "world", world: this.getDiagnostics() };

      let referenceImageBase64: string | undefined;
      let referenceRgbaBase64: string | undefined;
      let referenceSamples: number | undefined;
      let referenceRenderMs: number | undefined;

      if (wantRef && !this.webglCanvasHidden && this.graphics.isReady()) {
        const refSamples = Math.max(4, Math.min(256, Math.round(spec?.samples ?? 32)));
        const refBounces = Math.max(1, Math.min(8, Math.round(spec?.maxBounces ?? 4)));
        const refStart = performance.now();
        const refStatus = await this.graphics.renderReferenceSnapshot({
          maxSamples: refSamples,
          maxBounces: refBounces,
          timeoutMs: 55_000,
        });
        const refShot = await this.captureLiveCanvasAfterRender(w, h);
        referenceImageBase64 = refShot.imageBase64;
        referenceRgbaBase64 = refShot.rgbaBase64;
        referenceSamples = refStatus.samples;
        referenceRenderMs = Math.round(performance.now() - refStart);
      }

      return {
        ok: true,
        mode,
        width: rtShot.width,
        height: rtShot.height,
        imageBase64: mode === "pathtrace" && referenceImageBase64 ? referenceImageBase64 : rtShot.imageBase64,
        rgbaBase64: rtShot.rgbaBase64,
        mimeType: "image/png",
        renderMs: rtMs,
        ...(referenceImageBase64 ? { referenceImageBase64 } : {}),
        ...(referenceRgbaBase64 ? { referenceRgbaBase64 } : {}),
        ...(typeof referenceSamples === "number" ? { referenceSamples } : {}),
        ...(typeof referenceRenderMs === "number" ? { referenceRenderMs } : {}),
        liveState: liveSnap,
        metadata: {
          totalCaptureMs: Math.round(performance.now() - t0),
          mountedModules: this.getMountedModules(),
          ...(isolatedModuleId ? { isolatedModuleId, isolatedBounds: isolatedBoundsSummary } : {}),
        },
      };
    } catch (err) {
      return {
        ok: false,
        mode,
        width: w,
        height: h,
        imageBase64: "",
        rgbaBase64: "",
        mimeType: "image/png",
        renderMs: Math.round(performance.now() - t0),
        liveState: { mode: "world", world: this.getDiagnostics() },
        metadata: {},
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (wantRef && !wasReferenceMode && this.graphics.isReferenceMode()) {
        try {
          await this.graphics.setReferenceMode(false);
        } catch {
          // ignore
        }
      }
      for (const item of hiddenObjects) {
        item.obj.visible = item.prevVisible;
      }
      if (cameraMoved) {
        this.cameraOverrideOwner = prevCameraOverride;
        this.activeCamera = prevActiveCamera;
        this.camera.position.copy(prevCamPos);
        this.camera.quaternion.copy(prevCamQuat);
        if (this.camera.fov !== prevCamFov) {
          this.camera.fov = prevCamFov;
          this.camera.updateProjectionMatrix();
        }
        if (!prevCameraOverride) {
          this.syncCamera();
        } else {
          this.camera.updateMatrixWorld();
        }
      }
      for (const item of hiddenChrome) {
        item.el.style.display = item.prevDisplay;
      }
    }
  }

  private syncCamera(): void {
    this.camera.position.copy(this.playerPos);
    this.camera.rotation.set(this.pitch, this.yaw, 0, "YXZ");
  }

  private updateWorldLabels(): void {
    if (this.worldLabels.size === 0 || typeof window === "undefined") return;
    const cam = this.activeCamera;
    cam.updateMatrixWorld();
    const camPos = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
    const worldPt = new THREE.Vector3();
    const viewPt = new THREE.Vector3();
    const ndcPt = new THREE.Vector3();
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const nearClip = Math.max(0.05, (cam as THREE.PerspectiveCamera).near ?? 0.15);

    for (const lbl of this.worldLabels) {
      const modRec = this.modules.get(lbl.moduleId);
      if (!lbl.userVisible || modRec?.suspended || this.webglCanvasHidden) {
        lbl.el.style.display = "none";
        continue;
      }
      const tgt = lbl.target as THREE.Object3D;
      if (tgt && typeof tgt.getWorldPosition === "function") {
        if (!tgt.visible) {
          lbl.el.style.display = "none";
          continue;
        }
        tgt.updateWorldMatrix(true, false);
        tgt.getWorldPosition(worldPt);
      } else if (Array.isArray(lbl.target)) {
        worldPt.set(lbl.target[0], lbl.target[1], lbl.target[2]);
      } else {
        const pt = lbl.target as { x: number; y: number; z: number };
        worldPt.set(pt.x, pt.y, pt.z);
      }
      worldPt.add(lbl.offset);

      const dist = camPos.distanceTo(worldPt);
      if (dist > lbl.maxDistance) {
        lbl.el.style.display = "none";
        continue;
      }

      // Clip in camera view space (`z <= -nearClip`) so points behind the camera never invert onto screen!
      viewPt.copy(worldPt).applyMatrix4(cam.matrixWorldInverse);
      if (viewPt.z > -nearClip) {
        lbl.el.style.display = "none";
        continue;
      }

      ndcPt.copy(viewPt).applyMatrix4(cam.projectionMatrix);
      if (Math.abs(ndcPt.x) > 1.15 || Math.abs(ndcPt.y) > 1.15) {
        lbl.el.style.display = "none";
        continue;
      }

      const sx = (ndcPt.x * 0.5 + 0.5) * vw;
      const sy = (-ndcPt.y * 0.5 + 0.5) * vh;
      const fadeSpan = Math.max(0.5, lbl.maxDistance - lbl.fadeStartDistance);
      const opacity = dist <= lbl.fadeStartDistance ? 1 : Math.max(0, 1 - (dist - lbl.fadeStartDistance) / fadeSpan);

      lbl.el.style.display = "block";
      lbl.el.style.opacity = opacity.toFixed(3);
      lbl.el.style.setProperty("--tornus-anchor-depth", `${dist.toFixed(2)}m`);
      lbl.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
    }
  }

  private advanceSimulationTick(dt: number): void {
    this.updatePlayer(dt);
    this.physics.step(1 / 60, dt, 3);
    this.cloth.step(dt, this.activeCamera.position);

    for (const rec of this.modules.values()) {
      for (const pair of rec.bodies) {
        if (pair.mesh && pair.body.type !== CANNON.Body.STATIC) {
          pair.mesh.position.set(pair.body.position.x, pair.body.position.y, pair.body.position.z);
          pair.mesh.quaternion.set(
            pair.body.quaternion.x,
            pair.body.quaternion.y,
            pair.body.quaternion.z,
            pair.body.quaternion.w
          );
        }
      }
      if ((rec.mod.update || rec.updaters.length > 0) && !rec.suspended) {
        const tMod = performance.now();
        try {
          if (rec.mod.update) {
            rec.mod.update(dt, this.elapsed, this);
          }
          for (const fn of rec.updaters) {
            fn(dt, this.elapsed);
          }
          this.kinematicsRegistry.sampleModuleChains(rec.id, this.elapsed);
          this.feelRegistry.sampleModule(rec.id, this.elapsed, (x, z) => this.getTerrainHeight(x, z));
          const modMs = performance.now() - tMod;
          rec.emaUpdateMs = rec.emaUpdateMs === 0 ? modMs : rec.emaUpdateMs * 0.85 + modMs * 0.15;
          if (modMs > rec.peakUpdateMs) rec.peakUpdateMs = modMs;

          if (this.guardrailsMode === "auto" && modMs > LAYER1_QUOTAS.watchdogFrameMs) {
            rec.slowFrameStrikes++;
            if (rec.slowFrameStrikes >= LAYER1_QUOTAS.watchdogStrikes) {
              rec.suspended = true;
              this.recordError(
                rec.id,
                new Error(
                  `Layer-1 Watchdog suspended "${rec.id}" after ${rec.slowFrameStrikes} frames exceeding ${LAYER1_QUOTAS.watchdogFrameMs}ms (last: ${modMs.toFixed(1)}ms).`
                )
              );
            }
          } else {
            rec.slowFrameStrikes = Math.max(0, rec.slowFrameStrikes - 1);
          }
        } catch (err) {
          rec.errorStrikes++;
          this.recordError(rec.id, err);
          if (rec.errorStrikes >= LAYER1_QUOTAS.maxUpdateErrors) {
            rec.suspended = true;
            this.recordError(
              rec.id,
              new Error(
                `Layer-1 Watchdog suspended "${rec.id}" after ${rec.errorStrikes} consecutive update errors.`
              )
            );
          }
        }
      }
    }

    this.updateWorldLabels();
  }

  private startLoop(): void {
    const tick = (now: number) => {
      this.rafId = requestAnimationFrame(tick);
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
      this.lastFrameTime = now;
      const inReference = this.graphics.isReferenceMode();
      if (!inReference) {
        this.elapsed += dt;
      }

      this.fpsFrames++;
      if (now - this.fpsWindowStart >= 500) {
        this.fps = Math.round((this.fpsFrames * 1000) / (now - this.fpsWindowStart));
        this.fpsFrames = 0;
        this.fpsWindowStart = now;
      }

      // Freeze physics & animated world modules while progressive path-traced Reference Mode accumulates samples
      // so toggling Real-Time <-> Reference compares the exact same frozen frame!
      if (!inReference) {
        this.advanceSimulationTick(dt);
        this.internalSplats.tick(this.activeCamera);
        this.graphics.adaptToFps(this.fps, this.guardrailsMode === "auto");
      } else {
        this.updatePlayer(dt);
      }

      if (!this.webglCanvasHidden) {
        this.graphics.render(this.activeCamera);
        if (this.postRenderHooks.length > 0) {
          const hooks = this.postRenderHooks.splice(0, this.postRenderHooks.length);
          for (const hook of hooks) {
            try {
              hook();
            } catch {
              // ignore capture hook errors
            }
          }
        }
        this.audio.updateListener(this.activeCamera);
        this.audio.setUnderwater(this.graphics.isUnderwater());
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  destroy(): void {
    cancelAnimationFrame(this.rafId);
    for (const id of Array.from(this.modules.keys())) {
      this.unmount(id);
    }
    this.touchOverlay?.dispose();
    this.stateRegistry.clearAll();
    void this.internalSplats.dispose();
    this.graphics.dispose();
    this.sdf.dispose();
    this.renderer.dispose();
  }
}

declare global {
  interface Window {
    __TORNUS_CORE__?: TornusCore;
    __TORNUS_THREE__?: typeof THREE;
    __TORNUS_WORLD_STATE__?: () => RuntimeDiagnostics;
  }
}

export function getOrCreateCore(canvas: HTMLCanvasElement): TornusCore {
  if (window.__TORNUS_CORE__) {
    return window.__TORNUS_CORE__;
  }
  const core = new TornusCore(canvas);
  window.__TORNUS_CORE__ = core;
  window.__TORNUS_THREE__ = THREE;
  window.__TORNUS_WORLD_STATE__ = () => core.getDiagnostics();
  return core;
}
