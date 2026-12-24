import * as THREE from "three";
import {
  MeshBasicNodeMaterial,
  PMREMGenerator,
  RenderPipeline,
  WebGPURenderer,
  type Node,
} from "three/webgpu";
import {
  Fn,
  abs,
  add,
  builtinAOContext,
  cameraFar,
  cameraNear,
  clamp,
  color,
  cos,
  dot,
  exp,
  float,
  fract,
  getViewPosition,
  int,
  length,
  max,
  metalness,
  min,
  mix,
  mrt,
  mul,
  normalView,
  normalize,
  packNormalToRGB,
  pass,
  perspectiveDepthToViewZ,
  positionLocal,
  positionViewDirection,
  pow,
  roughness,
  sample,
  screenUV,
  sin,
  smoothstep,
  sub,
  time,
  uniform,
  unpackRGBToNormal,
  uv,
  vec2,
  vec3,
  vec4,
  viewportCoordinate,
} from "three/tsl";
import { ao } from "three/examples/jsm/tsl/display/GTAONode.js";
import { bilateralBlur } from "three/examples/jsm/tsl/display/BilateralBlurNode.js";
import { bloom } from "three/examples/jsm/tsl/display/BloomNode.js";
import { depthAwareBlend } from "three/examples/jsm/tsl/display/depthAwareBlend.js";
import { godrays } from "three/examples/jsm/tsl/display/GodraysNode.js";
import { ssr } from "three/examples/jsm/tsl/display/SSRNode.js";
import { CSMShadowNode } from "three/examples/jsm/csm/CSMShadowNode.js";
import {
  TornusReferenceRenderer,
  type ReferenceRenderOptions,
  type ReferenceRenderStatus,
  type ReferenceSkyState,
} from "./referenceRenderer";
import {
  attachWebGpuDeviceLostGuard,
  beginBootLoadGuard,
  consumeUnfinishedBootLoad,
  type UnfinishedBootRecord,
} from "./loadGuard";
import type { TornusSdfField } from "./sdfField";
import type { RenderSurfaceHandle, RenderSurfaceOptions, Vec3Input } from "./types";

export type { ReferenceRenderOptions, ReferenceRenderStatus };

export type GraphicsQualityTier = "ultra" | "high" | "balanced" | "direct";
export type GraphicsAtmospherePreset =
  | "outdoor-daylight"
  | "outdoor-golden"
  | "outdoor-overcast"
  | "interior-archviz"
  | "twilight";

export interface PhysicalSkyHandle {
  sky: THREE.Mesh;
  sunDirection: THREE.Vector3;
  setSunAngles(elevationDeg: number, azimuthDeg: number, turbidity?: number): Promise<void>;
  dispose(): void;
}

export interface CascadedSunHandle {
  csm: CSMShadowNode;
  dispose(): void;
}

export interface WaterVolumeSpec {
  id: string;
  /** World-space Y elevation of the water surface in meters. */
  level: number;
  /** Optional axis-aligned horizontal bounds `{ minX, maxX, minZ, maxZ }` or circular `{ centerX, centerZ, radius }`. */
  bounds?:
    | { minX: number; maxX: number; minZ: number; maxZ: number }
    | { centerX: number; centerZ: number; radius: number };
  deepColor?: THREE.ColorRepresentation;
  shallowColor?: THREE.ColorRepresentation;
  /** Optical clarity in meters before Beer-Lambert extinction dominates (default 14). */
  clarityMeters?: number;
}

export interface VolumetricGodraysOptions {
  density?: number;
  maxDensity?: number;
  distanceAttenuation?: number;
  raymarchSteps?: number;
  color?: THREE.ColorRepresentation;
}

/**
 * Layer-1 Three.js r188 WebGPU HDR RenderPipeline:
 * - Opaque Pre-Pass + BRDF-integrated Ground-Truth Ambient Occlusion (`builtinAOContext` + `GTAONode`)
 * - Physical Schlick-Fresnel Screen-Space Reflections (`SSRNode` r188 with dielectric early-out)
 * - Screen-Space Shadow-Raymarched Volumetric Tyndall Light Shafts (`GodraysNode` + `bilateralBlur` + `depthAwareBlend`)
 * - Continuous Above/Below-Water Camera Transition (Beer-Lambert underwater absorption, refraction ripple & caustics)
 * - AgX Tone Mapping, Mipmap Highlight Bloom & Physical Rayleigh/Mie Cumulus Sky Rig (`runtime.graphics`).
 */
export class TornusGraphicsRig {
  readonly renderer: WebGPURenderer;
  private readonly scene: THREE.Scene;
  private readonly sdf: TornusSdfField | null;
  private activeCamera: THREE.Camera;

  private initialized = false;
  private readyTimestamp = 0;
  private readonly initPromise: Promise<void>;
  private renderPipeline: RenderPipeline | null = null;
  private postCamera: THREE.Camera | null = null;
  private quality: GraphicsQualityTier = "high";
  private preset: GraphicsAtmospherePreset = "outdoor-daylight";

  private readonly uAoStrength = uniform(0.88);
  private readonly uSsrStrength = uniform(0.76);
  private readonly uVignette = uniform(0.14);
  private readonly uGrainStrength = uniform(0.85);

  // Physiological indoor-to-outdoor auto-exposure state (asymmetric pupil adaptation inside registered portal rooms)
  private basePresetExposure = 1.08;
  private adaptedExposureGain = 1.0;
  private lastExposureTickMs = 0;
  private readonly lastExposureCamPos = new THREE.Vector3(NaN, NaN, NaN);

  // Volumetric Tyndall god-rays uniforms & shadow light tracking
  private readonly uGodraysTint = uniform(new THREE.Color("#fff1d6"));
  private readonly uGodraysEdgeRadius = uniform(int(2));
  private readonly uGodraysEdgeStrength = uniform(float(2.0));
  private godraysSourceLight: THREE.DirectionalLight | THREE.PointLight | null = null;
  private godraysSourceCsm: CSMShadowNode | null = null;
  private boundGodraysShadowLight: (THREE.DirectionalLight | THREE.PointLight) | null = null;
  private godraysOpts: Required<Omit<VolumetricGodraysOptions, "color">> = {
    density: 0.42,
    maxDensity: 0.34,
    distanceAttenuation: 2.2,
    raymarchSteps: 48,
  };

  // Underwater camera state & registered water volumes
  private readonly waterVolumes = new Map<string, WaterVolumeSpec>();
  private readonly uUnderwaterBlend = uniform(0.0);
  private readonly uUnderwaterDepth = uniform(0.0);
  private readonly uWaterSurfaceY = uniform(0.0);
  private readonly uWaterDeep = uniform(new THREE.Color("#092230"));
  private readonly uWaterShallow = uniform(new THREE.Color("#1c5c6c"));
  private readonly uWaterClarity = uniform(14.0);
  private readonly uSceneProjInv = uniform(new THREE.Matrix4());
  private readonly uSceneCamWorld = uniform(new THREE.Matrix4());
  private currentlyUnderwater = false;

  private prePassNode: ReturnType<typeof pass> | null = null;
  private scenePassNode: ReturnType<typeof pass> | null = null;
  private bloomNode: ReturnType<typeof bloom> | null = null;
  private ssrNode: ReturnType<typeof ssr> | null = null;
  private aoNode: ReturnType<typeof ao> | null = null;
  private aoBlurNode: ReturnType<typeof bilateralBlur> | null = null;
  private godraysNode: ReturnType<typeof godrays> | null = null;
  private godraysBlurNode: ReturnType<typeof bilateralBlur> | null = null;
  private activeEnvTarget: THREE.RenderTarget | null = null;
  private pmremDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  // Sky state & progressive WebGPU reference path tracer (`three-gpu-pathtracer/webgpu`)
  private readonly currentSkyState: ReferenceSkyState = {
    sunDirection: new THREE.Vector3(0.45, 0.52, 0.42),
    turbidity: 2.8,
    cloudCoverage: 0.43,
  };
  private readonly referenceRenderer: TornusReferenceRenderer;
  private lastRealtimeRenderMs = 0;
  private avgRealtimeRenderMs = 0;
  private basePixelRatio = 1;
  private drsScale = 1.0;
  private highFpsWindows = 0;
  private recoveredFromCrash: UnfinishedBootRecord | null = null;
  private finishBootGuard: (() => void) | null = null;
  private firstFrameCompleted = false;
  private deviceLost = false;
  private deviceLostMessage: string | null = null;
  private readonly renderSurfaces = new Set<{
    step(nowMs: number, mainCamera: THREE.Camera): void;
    dispose(): void;
  }>();

  constructor(
    renderer: WebGPURenderer,
    scene: THREE.Scene,
    initialCamera: THREE.Camera,
    sdf?: TornusSdfField | null
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.sdf = sdf ?? null;
    this.activeCamera = initialCamera;
    this.referenceRenderer = new TornusReferenceRenderer(renderer, scene);
    this.basePixelRatio =
      typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;

    // Detect whether the previous visit crashed mid-boot (e.g. driver TDR reset / Dawn watchdog)
    // and automatically boot in safe "balanced" quality + 0.78x DRS instead of crash-looping!
    const priorCrash = consumeUnfinishedBootLoad();
    if (priorCrash) {
      this.recoveredFromCrash = priorCrash;
      this.quality = "balanced";
      this.drsScale = 0.78;
      this.renderer.setPixelRatio(this.basePixelRatio * this.drsScale);
    }
    this.finishBootGuard = beginBootLoadGuard();

    // AgX tone mapping retains rich deep chromaticity (emerald tiles, golden stone, underwater teals, twilight skies)
    // with smooth photographic highlight roll-off instead of ACES Filmic's chalky midtone desaturation.
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.initPromise = this.initializeRenderer();
  }

  private async initializeRenderer(): Promise<void> {
    try {
      const gpu = (typeof navigator !== "undefined" ? (navigator as unknown as { gpu?: { requestAdapter?: (opts?: { powerPreference?: string }) => Promise<{ limits?: Record<string, number> } | null> } }).gpu : undefined);
      if (gpu?.requestAdapter) {
        const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" }).catch(() => null);
        const backendParams = (this.renderer as unknown as { backend?: { parameters?: { requiredLimits?: Record<string, number> } } })?.backend?.parameters;
        if (adapter?.limits && backendParams) {
          backendParams.requiredLimits = {
            ...backendParams.requiredLimits,
            maxSampledTexturesPerShaderStage: Math.min(48, adapter.limits.maxSampledTexturesPerShaderStage ?? 16),
            maxTextureArrayLayers: Math.min(1024, adapter.limits.maxTextureArrayLayers ?? 256),
          };
        }
      }
      await this.renderer.init();
      const rawDevice = (this.renderer as unknown as { backend?: { device?: unknown } })?.backend?.device;
      attachWebGpuDeviceLostGuard(rawDevice, (info) => {
        this.deviceLost = true;
        this.deviceLostMessage = `${info.reason}: ${info.message}`;
      });
      this.initialized = true;
      this.readyTimestamp = performance.now();
      this.rebuildPostPipeline(this.activeCamera);
    } catch (err) {
      this.finishBootGuard?.();
      this.finishBootGuard = null;
      console.warn("[Tornus WebGPU] Renderer init fallback:", err);
    }
  }

  whenReady(): Promise<void> {
    return this.initPromise;
  }

  isReady(): boolean {
    return this.initialized;
  }

  isUnderwater(): boolean {
    return this.currentlyUnderwater;
  }

  hasActiveGodrays(): boolean {
    return this.godraysNode !== null;
  }

  /** Non-null when this session automatically downgraded into safe `"balanced"` mode after an unfinished crashed boot. */
  wasRecoveredFromCrash(): UnfinishedBootRecord | null {
    return this.recoveredFromCrash;
  }

  /** True if the underlying WebGPU `GPUDevice` suffered an unexpected driver reset (`device.lost`). */
  isDeviceLost(): boolean {
    return this.deviceLost;
  }

  /**
   * Asynchronously precompile all scene materials on Dawn worker threads (`renderer.compileAsync`)
   * so the first rendered frame never stalls the browser GPU-process compositor thread.
   */
  async precompileMaterialsAsync(camera?: THREE.Camera): Promise<void> {
    if (!this.initialized || this.deviceLost) return;
    const cam = camera ?? this.activeCamera;
    const compileFn = (this.renderer as unknown as {
      compileAsync?: (s: THREE.Scene, c: THREE.Camera) => Promise<unknown>;
    }).compileAsync;
    if (typeof compileFn === "function") {
      await compileFn.call(this.renderer, this.scene, cam);
    }
  }

  /** Rolling real-time WebGPU render pass duration in milliseconds and active Dynamic Resolution Scale (`0.55..1.0`). */
  getFrameStats(): {
    lastRenderMs: number;
    avgRenderMs: number;
    quality: GraphicsQualityTier;
    drsScale: number;
    activeRenderSurfaces: number;
    recoveredFromCrash: boolean;
    deviceLost: boolean;
    deviceLostMessage: string | null;
  } {
    return {
      lastRenderMs: Number(this.lastRealtimeRenderMs.toFixed(3)),
      avgRenderMs: Number(this.avgRealtimeRenderMs.toFixed(3)),
      quality: this.quality,
      drsScale: Number(this.drsScale.toFixed(2)),
      activeRenderSurfaces: this.renderSurfaces.size,
      recoveredFromCrash: this.recoveredFromCrash !== null,
      deviceLost: this.deviceLost,
      deviceLostMessage: this.deviceLostMessage,
    };
  }

  getDrsScale(): number {
    return this.drsScale;
  }

  setDrsScale(scale: number): void {
    const clamped = Number(Math.max(0.5, Math.min(1.0, scale)).toFixed(2));
    if (Math.abs(clamped - this.drsScale) < 0.01) return;
    this.drsScale = clamped;
    this.renderer.setPixelRatio(this.basePixelRatio * this.drsScale);
  }

  /**
   * Create a managed offscreen WebGPU `ViewCamera` render surface (`"minimap"`, `"monitor"`, or `"mirror"`):
   * - Automatically sleeps when `displayMesh` is hidden or outside the active camera frustum (0 wasted GPU passes!)
   * - Throttles refresh rate to `opts.fps` (default 20 Hz for minimap/monitor, 30 Hz for mirror)
   * - Excludes `displayMesh` and `opts.excludeObjects` during capture to prevent recursive feedback loops.
   */
  createRenderSurface(
    opts: RenderSurfaceOptions,
    getPlayerPos?: () => { x: number; y: number; z: number }
  ): RenderSurfaceHandle {
    const res = Math.max(64, Math.min(1024, Math.floor(opts.resolution ?? (opts.mode === "minimap" ? 256 : 384))));
    const maxFps = Math.max(1, Math.min(60, opts.fps ?? (opts.mode === "mirror" ? 30 : 20)));
    const minIntervalMs = 1000 / maxFps;

    const target = new THREE.RenderTarget(res, res, {
      depthBuffer: true,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    target.texture.colorSpace = THREE.SRGBColorSpace;

    const toVec3 = (v: Vec3Input | undefined, fallback: [number, number, number]): THREE.Vector3 => {
      if (!v) return new THREE.Vector3(...fallback);
      if ("x" in v) return new THREE.Vector3(v.x, v.y, v.z);
      return new THREE.Vector3(v[0], v[1], v[2]);
    };

    let viewCam: THREE.Camera;
    if (opts.mode === "minimap") {
      const half = Math.max(4, opts.orthoHalfExtent ?? 28);
      const ortho = new THREE.OrthographicCamera(-half, half, half, -half, 0.5, 420);
      const startEye = toVec3(opts.eye, [0, 85, 0]);
      ortho.position.copy(startEye);
      ortho.up.set(0, 0, -1);
      ortho.lookAt(startEye.x, 0, startEye.z);
      viewCam = ortho;
    } else {
      const persp = new THREE.PerspectiveCamera(opts.fov ?? 55, 1, 0.15, 1200);
      const eye = toVec3(opts.eye, [0, 3.2, 8]);
      const aim = toVec3(opts.target, [0, 1.4, 0]);
      persp.position.copy(eye);
      persp.lookAt(aim);
      viewCam = persp;
    }

    if (opts.layers && opts.layers.length > 0) {
      viewCam.layers.disableAll();
      for (const layerIdx of opts.layers) {
        viewCam.layers.enable(Math.max(0, Math.min(31, Math.floor(layerIdx))));
      }
    }

    const displayMat = new MeshBasicNodeMaterial({
      map: target.texture,
      side: opts.mode === "mirror" ? THREE.FrontSide : THREE.DoubleSide,
    });
    // WebGPU RenderTarget attachments use top-left framebuffer origin; invert V so world +Y / North renders at screen top
    target.texture.wrapT = THREE.RepeatWrapping;
    target.texture.repeat.y = -1;
    target.texture.offset.y = 1;
    if (opts.mode === "mirror") {
      // Flip horizontal UV on planar mirrors so reflections match physical mirror handedness
      target.texture.wrapS = THREE.RepeatWrapping;
      target.texture.repeat.x = -1;
      target.texture.offset.x = 1;
    }

    let lastDrawAt = -Infinity;
    let disposed = false;
    const frustum = new THREE.Frustum();
    const projScreen = new THREE.Matrix4();
    const displayBox = new THREE.Box3();
    const mirrorPos = new THREE.Vector3();
    const mirrorNormal = new THREE.Vector3(0, 0, 1);
    const camToMirror = new THREE.Vector3();
    const reflectedDir = new THREE.Vector3();

    const executePass = (mainCam?: THREE.Camera) => {
      if (disposed || !this.initialized) return;

      if (opts.mode === "minimap" && opts.followPlayer !== false && getPlayerPos) {
        const p = getPlayerPos();
        viewCam.position.set(p.x, p.y + 82, p.z);
        viewCam.up.set(0, 0, -1);
        viewCam.lookAt(p.x, p.y, p.z);
      } else if (opts.mode === "mirror" && mainCam) {
        if (opts.displayMesh) {
          opts.displayMesh.updateWorldMatrix(true, false);
          opts.displayMesh.getWorldPosition(mirrorPos);
          mirrorNormal.set(0, 0, 1).transformDirection(opts.displayMesh.matrixWorld).normalize();
        } else {
          mirrorPos.copy(toVec3(opts.eye, [0, 1.8, 0]));
          mirrorNormal.copy(toVec3(opts.target, [0, 0, 1])).normalize();
        }
        const mainEye = new THREE.Vector3().setFromMatrixPosition(mainCam.matrixWorld);
        camToMirror.subVectors(mainEye, mirrorPos);
        const dist = camToMirror.dot(mirrorNormal);
        // Place virtual mirror eye symmetrically behind the mirror plane
        viewCam.position.copy(mainEye).addScaledVector(mirrorNormal, -2 * dist);
        const mainForward = new THREE.Vector3(0, 0, -1).transformDirection(mainCam.matrixWorld);
        reflectedDir.copy(mainForward).reflect(mirrorNormal);
        viewCam.lookAt(
          viewCam.position.x + reflectedDir.x * 10,
          viewCam.position.y + reflectedDir.y * 10,
          viewCam.position.z + reflectedDir.z * 10
        );
      }

      viewCam.updateMatrixWorld();

      const hiddenBefore: Array<{ obj: THREE.Object3D; vis: boolean }> = [];
      const toHide: THREE.Object3D[] = [];
      if (opts.displayMesh) toHide.push(opts.displayMesh);
      if (opts.excludeObjects) toHide.push(...opts.excludeObjects);
      for (const obj of toHide) {
        if (obj && obj.visible) {
          hiddenBefore.push({ obj, vis: true });
          obj.visible = false;
        }
      }

      const prevTarget = this.renderer.getRenderTarget();
      try {
        this.renderer.setRenderTarget(target);
        this.renderer.render(this.scene, viewCam);
      } finally {
        this.renderer.setRenderTarget(prevTarget);
        for (const h of hiddenBefore) {
          h.obj.visible = h.vis;
        }
      }
    };

    const entry = {
      step: (nowMs: number, mainCamera: THREE.Camera) => {
        if (disposed || nowMs - lastDrawAt < minIntervalMs) return;
        if (opts.displayMesh) {
          if (!opts.displayMesh.visible) return;
          opts.displayMesh.updateWorldMatrix(true, true);
          displayBox.setFromObject(opts.displayMesh);
          if (!displayBox.isEmpty()) {
            projScreen.multiplyMatrices(mainCamera.projectionMatrix, mainCamera.matrixWorldInverse);
            frustum.setFromProjectionMatrix(projScreen);
            if (!frustum.intersectsBox(displayBox)) {
              // Zero-cost frustum sleep while monitor/mirror is off-screen
              return;
            }
          }
        }
        lastDrawAt = nowMs;
        executePass(mainCamera);
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        this.renderSurfaces.delete(entry);
        displayMat.dispose();
        target.dispose();
      },
    };

    this.renderSurfaces.add(entry);

    return {
      texture: target.texture,
      renderTarget: target,
      camera: viewCam,
      material: displayMat,
      setPose(eye: Vec3Input, lookTarget: Vec3Input) {
        const e = toVec3(eye, [0, 3, 8]);
        const t = toVec3(lookTarget, [0, 1, 0]);
        viewCam.position.copy(e);
        viewCam.lookAt(t);
        viewCam.updateMatrixWorld();
      },
      renderNow: () => {
        executePass(this.activeCamera);
      },
      dispose: entry.dispose,
    };
  }

  isReferenceMode(): boolean {
    return this.referenceRenderer.isActive();
  }

  getReferenceStatus(): ReferenceRenderStatus {
    return this.referenceRenderer.getStatus();
  }

  onReferenceStatusChange(listener: (status: ReferenceRenderStatus) => void): () => void {
    return this.referenceRenderer.onStatusChange(listener);
  }

  async setReferenceMode(enabled: boolean, opts?: ReferenceRenderOptions): Promise<void> {
    await this.initPromise;
    if (!enabled) {
      this.referenceRenderer.disable();
      return;
    }
    await this.referenceRenderer.enable(this.activeCamera, this.currentSkyState, opts);
  }

  async toggleReferenceMode(opts?: ReferenceRenderOptions): Promise<boolean> {
    const next = !this.referenceRenderer.isActive();
    await this.setReferenceMode(next, opts);
    return next;
  }

  /** Render an unbiased multi-bounce WebGPU path-traced reference snapshot to `opts.maxSamples` (`128` default). */
  async renderReferenceSnapshot(
    opts?: ReferenceRenderOptions & { timeoutMs?: number }
  ): Promise<ReferenceRenderStatus> {
    await this.initPromise;
    return this.referenceRenderer.renderToConvergence(this.activeCamera, this.currentSkyState, opts);
  }

  getQuality(): GraphicsQualityTier {
    return this.quality;
  }

  setQuality(tier: GraphicsQualityTier): void {
    if (this.quality === tier) return;
    this.quality = tier;
    if (this.initialized) {
      this.rebuildPostPipeline(this.activeCamera);
    }
  }

  getPreset(): GraphicsAtmospherePreset {
    return this.preset;
  }

  setPreset(preset: GraphicsAtmospherePreset): void {
    this.preset = preset;
    if (preset === "interior-archviz") {
      this.basePresetExposure = 1.24;
      this.uAoStrength.value = 1.0;
      this.uSsrStrength.value = 0.88;
      this.uGodraysTint.value.set("#fff4e2");
      if (this.godraysNode) {
        this.godraysNode.density.value = 0.52;
        this.godraysNode.maxDensity.value = 0.40;
      }
      if (this.bloomNode) {
        this.bloomNode.strength.value = 0.30;
        this.bloomNode.threshold.value = 0.92;
      }
    } else if (preset === "outdoor-overcast") {
      this.basePresetExposure = 1.14;
      this.uAoStrength.value = 0.94;
      this.uSsrStrength.value = 0.82;
      this.uGodraysTint.value.set("#d8e3ee");
      if (this.godraysNode) {
        this.godraysNode.density.value = 0.10;
        this.godraysNode.maxDensity.value = 0.07;
      }
      if (this.bloomNode) {
        this.bloomNode.strength.value = 0.14;
        this.bloomNode.threshold.value = 1.14;
      }
    } else if (preset === "outdoor-golden") {
      this.basePresetExposure = 1.12;
      this.uAoStrength.value = 0.90;
      this.uSsrStrength.value = 0.80;
      this.uGodraysTint.value.set("#ffd9a6");
      if (this.godraysNode) {
        this.godraysNode.density.value = 0.46;
        this.godraysNode.maxDensity.value = 0.36;
      }
      if (this.bloomNode) {
        this.bloomNode.strength.value = 0.28;
        this.bloomNode.threshold.value = 0.96;
      }
    } else if (preset === "twilight") {
      this.basePresetExposure = 1.18;
      this.uAoStrength.value = 0.95;
      this.uSsrStrength.value = 0.86;
      this.uGodraysTint.value.set("#b9c8e8");
      if (this.godraysNode) {
        this.godraysNode.density.value = 0.48;
        this.godraysNode.maxDensity.value = 0.35;
      }
      if (this.bloomNode) {
        this.bloomNode.strength.value = 0.34;
        this.bloomNode.threshold.value = 0.85;
      }
    } else {
      this.basePresetExposure = 1.08;
      this.uAoStrength.value = 0.88;
      this.uSsrStrength.value = 0.76;
      this.uGodraysTint.value.set("#fff2dc");
      if (this.godraysNode) {
        this.godraysNode.density.value = this.godraysOpts.density;
        this.godraysNode.maxDensity.value = this.godraysOpts.maxDensity;
      }
      if (this.bloomNode) {
        this.bloomNode.strength.value = 0.20;
        this.bloomNode.threshold.value = 1.08;
      }
    }
    this.renderer.toneMappingExposure = this.basePresetExposure * this.adaptedExposureGain;
  }

  /**
   * Register a navigable water body so dipping the camera below `spec.level` inside `spec.bounds`
   * transitions smoothly into underwater refraction, Beer-Lambert depth absorption, and sun caustics.
   * Returns a cleanup function suitable for `scope.onCleanup(...)`.
   */
  registerWaterVolume(spec: WaterVolumeSpec): () => void {
    this.waterVolumes.set(spec.id, spec);
    return () => {
      this.waterVolumes.delete(spec.id);
    };
  }

  /**
   * Attach volumetric Tyndall light shafts (`GodraysNode`) to a shadow-casting `DirectionalLight` or `PointLight`.
   * Automatically resolves Cascade-0 when `CSMShadowNode` is attached to `light`.
   */
  attachVolumetricGodrays(
    light: THREE.DirectionalLight | THREE.PointLight | null,
    opts?: VolumetricGodraysOptions,
    csm?: CSMShadowNode | null
  ): () => void {
    this.godraysSourceLight = light;
    this.godraysSourceCsm = csm ?? null;
    if (opts?.density !== undefined) this.godraysOpts.density = opts.density;
    if (opts?.maxDensity !== undefined) this.godraysOpts.maxDensity = opts.maxDensity;
    if (opts?.distanceAttenuation !== undefined) this.godraysOpts.distanceAttenuation = opts.distanceAttenuation;
    if (opts?.raymarchSteps !== undefined) this.godraysOpts.raymarchSteps = opts.raymarchSteps;
    if (opts?.color !== undefined) this.uGodraysTint.value.set(opts.color);

    if (light === null && this.boundGodraysShadowLight !== null) {
      this.boundGodraysShadowLight = null;
      if (this.initialized) this.rebuildPostPipeline(this.activeCamera);
    }

    return () => {
      if (this.godraysSourceLight === light) {
        this.godraysSourceLight = null;
        this.godraysSourceCsm = null;
        if (this.boundGodraysShadowLight !== null) {
          this.boundGodraysShadowLight = null;
          if (this.initialized) this.rebuildPostPipeline(this.activeCamera);
        }
      }
    };
  }

  private resolveReadyShadowLight(): (THREE.DirectionalLight | THREE.PointLight) | null {
    const src = this.godraysSourceLight;
    if (!src || !src.visible || !src.castShadow) return null;

    if (this.godraysSourceCsm) {
      const csmLights = (this.godraysSourceCsm as unknown as { lights?: Array<THREE.DirectionalLight> }).lights;
      const cascade0 = csmLights?.[0];
      if (cascade0 && cascade0.shadow?.map?.depthTexture) {
        (cascade0 as THREE.DirectionalLight & { isDirectionalLight: boolean }).isDirectionalLight = true;
        return cascade0;
      }
      return null;
    }

    if (src.shadow?.map?.depthTexture) {
      return src;
    }
    return null;
  }

  private disposePostNodes(): void {
    try {
      this.ssrNode?.dispose?.();
    } catch {
      // Ignore
    }
    try {
      this.aoBlurNode?.dispose?.();
    } catch {
      // Ignore
    }
    try {
      this.aoNode?.dispose?.();
    } catch {
      // Ignore
    }
    try {
      this.godraysBlurNode?.dispose?.();
    } catch {
      // Ignore
    }
    try {
      this.godraysNode?.dispose?.();
    } catch {
      // Ignore
    }
    try {
      this.bloomNode?.dispose?.();
    } catch {
      // Ignore
    }
    try {
      this.scenePassNode?.dispose?.();
    } catch {
      // Ignore
    }
    try {
      this.prePassNode?.dispose?.();
    } catch {
      // Ignore
    }
    try {
      (this.renderPipeline as unknown as { dispose?: () => void } | null)?.dispose?.();
    } catch {
      // Ignore
    }
    this.ssrNode = null;
    this.aoBlurNode = null;
    this.aoNode = null;
    this.godraysBlurNode = null;
    this.godraysNode = null;
    this.bloomNode = null;
    this.scenePassNode = null;
    this.prePassNode = null;
    this.renderPipeline = null;
  }

  private rebuildPostPipeline(camera: THREE.Camera): void {
    this.disposePostNodes();
    this.postCamera = camera;

    // Orthographic 2D/isometric overrides or "direct" fallback render directly without perspective GTAO/SSR
    if (this.quality === "direct" || !(camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
      return;
    }

    try {
      const pipeline = new RenderPipeline(this.renderer);

      // Physical Specular Reflectivity & Roughness packed into 8-bit pre-pass attachment:
      // Computes real Schlick-Fresnel + dielectric smoothness reflectivity so glossy tiles, puddles, water, and metals
      // all receive local Screen-Space Reflections while rough matte surfaces (> 0.55) write 0.0 and early-discard in 1 cycle!
      const packedMaterialProps = Fn(() => {
        const rough = clamp(roughness, 0.0, 1.0);
        const met = clamp(metalness, 0.0, 1.0);
        const nView = normalize(normalView);
        const vDir = normalize(positionViewDirection);
        const ndotv = clamp(dot(nView, vDir), 0.0, 1.0);
        const schlick = pow(sub(1.0, ndotv), 5.0);

        const dielectricGloss = mul(add(0.04, mul(0.96, schlick)), smoothstep(0.46, 0.04, rough));
        const metallicGloss = mul(met, smoothstep(0.72, 0.04, rough));
        const combined = clamp(max(metallicGloss, mul(dielectricGloss, sub(1.0, met))), 0.0, 0.95);
        const reflectWeight = smoothstep(0.045, 0.09, combined).mul(combined);
        return vec4(reflectWeight, rough, 0.0, 1.0);
      })();

      // 0. Compact 8-bit Opaque Pre-Pass (normals + depth + Fresnel reflectivity; skips transparent water/glass!)
      const prePass = pass(this.scene, camera, { type: THREE.UnsignedByteType });
      this.prePassNode = prePass;
      prePass.transparent = false;
      prePass.setMRT(
        mrt({
          output: packNormalToRGB(normalView),
          metalness: packedMaterialProps,
        })
      );

      const prePassNormalTex = prePass.getTextureNode("output");
      const prePassMatTex = prePass.getTextureNode("metalness");
      const prePassDepth = prePass.getTextureNode("depth");
      const prePassNormal = sample((uvCoord) => unpackRGBToNormal(prePassNormalTex.sample(uvCoord)));

      // 1. Ground-Truth Ambient Occlusion (GTAO) + edge-preserving Bilateral Blur denoiser injected into the
      //    Three.js r188 material BRDF (`builtinAOContext`): smooths stochastic blue-noise horizon samples cleanly
      //    so tight crevices (helmet cheek-guards, chin/neck, armor folds) render as soft contact shadows instead of speckled dots!
      const gtao = ao(prePassDepth, prePassNormal, camera);
      gtao.resolutionScale = this.quality === "ultra" ? 1.0 : 0.5;
      gtao.radius.value = 0.42;
      gtao.distanceExponent.value = 1.35;
      gtao.thickness.value = 0.85;
      gtao.samples.value = this.quality === "ultra" ? 12 : 9;
      this.aoNode = gtao;

      const aoBlur = bilateralBlur(gtao.getTextureNode(), undefined, 1.5, 0.36);
      this.aoBlurNode = aoBlur;

      const smoothAoSample = aoBlur.getTextureNode().sample(screenUV).r;
      const brdfAoFactor = clamp(mix(float(1.0), smoothAoSample, this.uAoStrength), 0.16, 1.0);

      // 2. Clean Single-Target HDR Beauty Pass (allows transparent refractive water to use `viewportSharedTexture` cleanly!)
      const scenePass = pass(this.scene, camera);
      this.scenePassNode = scenePass;
      scenePass.contextNode = builtinAOContext(brdfAoFactor);

      const beautyColor = scenePass.getTextureNode("output");
      const beautyDepth = scenePass.getTextureNode("depth");

      let litNode: Node<"vec4"> = beautyColor;

      // 3. Volumetric Tyndall Light Shafts (`GodraysNode` + `bilateralBlur` + `depthAwareBlend`)
      // IMPORTANT: `depthAwareBlend` calls `textureSize(baseNode)` and `baseNode.sample(uv)`, so `baseNode` MUST be `beautyColor` (`PassTextureNode`)!
      const readyShadowLight = this.boundGodraysShadowLight;
      if (readyShadowLight && (this.quality === "ultra" || this.quality === "high")) {
        try {
          const grNode = godrays(beautyDepth, camera, readyShadowLight);
          grNode.resolutionScale = 0.5;
          grNode.raymarchSteps.value = this.quality === "ultra" ? 60 : this.godraysOpts.raymarchSteps;
          grNode.density.value = this.godraysOpts.density;
          grNode.maxDensity.value = this.godraysOpts.maxDensity;
          grNode.distanceAttenuation.value = this.godraysOpts.distanceAttenuation;
          this.godraysNode = grNode;

          const grBlur = bilateralBlur(grNode.getTextureNode());
          this.godraysBlurNode = grBlur;

          const withGodrays = depthAwareBlend(beautyColor, grBlur.getTextureNode(), beautyDepth, camera, {
            blendColor: this.uGodraysTint,
            edgeRadius: this.uGodraysEdgeRadius,
            edgeStrength: this.uGodraysEdgeStrength,
          });
          // Smoothly suppress above-water atmospheric godrays when camera dives underwater
          litNode = mix(withGodrays, beautyColor, this.uUnderwaterBlend);
        } catch (grErr) {
          console.warn("[Tornus WebGPU] GodraysNode skipped:", grErr);
          this.godraysBlurNode = null;
          this.godraysNode = null;
        }
      }

      // 4. Three.js r188 Physical Screen-Space Reflections (SSR) weighted by Schlick-Fresnel reflectivity
      if (this.quality === "ultra" || this.quality === "high") {
        const ssrPass = ssr(beautyColor, prePassDepth, prePassNormal, {
          metalnessNode: prePassMatTex.r,
          roughnessNode: prePassMatTex.g,
          reflectNonMetals: false,
          binaryRefine: true,
          camera,
        });
        ssrPass.resolutionScale = 0.5;
        ssrPass.maxDistance.value = 48.0;
        ssrPass.thickness.value = 0.22;
        ssrPass.quality.value = this.quality === "ultra" ? 0.65 : 0.45;
        this.ssrNode = ssrPass;

        const baseBeforeSsr = litNode;
        litNode = Fn(() => {
          const base = baseBeforeSsr;
          const ssrSample = ssrPass;
          const fresnelWeight = clamp(mul(prePassMatTex.r, this.uSsrStrength), 0.0, 0.92);
          const cov = clamp(mul(ssrSample.a, fresnelWeight), 0.0, 0.92);
          const reflRgb = mul(ssrSample.rgb, fresnelWeight);
          // Fade out screen-space surface reflection when submerged underwater
          const dryWeight = sub(1.0, this.uUnderwaterBlend);
          const rgb = mix(base.rgb, add(mul(base.rgb, sub(1.0, cov)), reflRgb), dryWeight);
          return vec4(rgb, base.a);
        })();
      }

      // 5. Continuous Underwater Camera Medium (refraction distortion, Beer-Lambert depth absorption & 3D world-space caustics!)
      const baseBeforeUnderwater = litNode;
      const underwaterAdjusted = Fn(() => {
        const subBlend = this.uUnderwaterBlend;
        const base = baseBeforeUnderwater;

        // Subtle underwater optical wave shear when camera is submerged
        const uvs = uv();
        const waveU = mul(sin(add(mul(uvs.y, 18.0), mul(time, 2.3))), 0.0034);
        const waveV = mul(cos(add(mul(uvs.x, 15.0), mul(time, 1.9))), 0.0028);
        const warpedUv = clamp(add(uvs, mul(vec2(waveU, waveV), subBlend)), 0.002, 0.998);
        const refractedScene = beautyColor.sample(warpedUv).rgb;
        const sceneRgb = mix(base.rgb, refractedScene, mul(subBlend, 0.88));

        // Reconstruct exact 3D view-space & world-space position using the perspective SCENE camera matrices
        // (never `cameraProjectionMatrixInverse`, which inside RenderPipeline refers to QuadMesh's [-1,1] ortho camera!)
        const rawD = beautyDepth.sample(warpedUv).r;
        const viewPos = getViewPosition(warpedUv, rawD, this.uSceneProjInv);
        const worldPos = this.uSceneCamWorld.mul(vec4(viewPos, 1.0)).xyz;
        // Clamp optical path across any above-water terrain/sky seen through the underside of the water surface (`worldPos.y > uWaterSurfaceY`)
        const aboveSurfaceMask = smoothstep(sub(this.uWaterSurfaceY, 0.05), add(this.uWaterSurfaceY, 0.35), worldPos.y);
        const solidDistMeters = clamp(length(viewPos), 0.0, 180.0);
        const distMeters = mix(solidDistMeters, min(solidDistMeters, add(this.uUnderwaterDepth, float(8.5))), aboveSurfaceMask);

        // Beer-Lambert underwater wavelength extinction (red absorbs fastest, then green, leaving rich marine blue-teal)
        const invClarity = float(1.0).div(max(this.uWaterClarity, float(1.5)));
        const sigma = mul(vec3(3.45, 1.12, 0.48), invClarity);
        const transmittance = exp(mul(sigma, mul(distMeters, -1.0)));

        // Depth-graded scatter radiance (brighter turquoise looking upward -> deep abyssal teal looking down)
        const depthDarken = exp(mul(this.uUnderwaterDepth, -0.048));
        const scatterCol = mul(
          mix(
            vec3(this.uWaterDeep.r, this.uWaterDeep.g, this.uWaterDeep.b),
            vec3(this.uWaterShallow.r, this.uWaterShallow.g, this.uWaterShallow.b),
            clamp(mul(depthDarken, 0.82), 0.16, 0.94)
          ),
          add(0.46, mul(smoothstep(0.08, 0.92, uvs.y), 0.68))
        );

        // Crisp 3D world-space underwater sun caustics projected strictly onto submerged solid surfaces (`worldPos.y < uWaterSurfaceY`)!
        const subDepthBelowSurface = max(float(0.0), sub(this.uWaterSurfaceY, worldPos.y));
        const wCausticPos = add(vec2(worldPos.x, worldPos.z), mul(vec2(worldPos.y, worldPos.y), 0.35));
        const cUvA = add(mul(wCausticPos, 0.58), mul(vec2(0.55, 0.34), time));
        const cUvB = sub(mul(vec2(wCausticPos.y, wCausticPos.x), 0.72), mul(vec2(0.41, -0.48), time));
        const cWave = mul(
          add(0.5, mul(0.5, sin(add(mul(cUvA.x, 2.7), cos(mul(cUvA.y, 2.5)))))),
          add(0.5, mul(0.5, cos(sub(mul(cUvB.y, 2.9), sin(mul(cUvB.x, 2.3))))))
        );
        const submergedSurfaceMask = mul(sub(1.0, aboveSurfaceMask), sub(1.0, smoothstep(0.9992, 0.99995, rawD)));
        const causticGlow = mul(
          mul(pow(clamp(cWave, 0.0, 1.0), 3.6), submergedSurfaceMask),
          mul(
            exp(mul(solidDistMeters, -0.045)),
            mul(exp(mul(subDepthBelowSurface, -0.06)), 0.48)
          )
        );

        const submergedRgb = add(
          add(mul(sceneRgb, transmittance), mul(scatterCol, sub(vec3(1.0), transmittance))),
          mul(vec3(0.32, 0.84, 0.98), causticGlow)
        );

        return vec4(mix(base.rgb, submergedRgb, subBlend), 1.0);
      })();

      // 6. Soft Photographic Highlight Bloom (window daylight halation, sun glints, glowing orb & cage lamps)
      const bloomPass = bloom(underwaterAdjusted, 0.20, 0.42, 1.08);
      this.bloomNode = bloomPass;
      const withBloom = add(underwaterAdjusted, bloomPass);

      // 7. Subtle rectilinear lens vignette (deepens slightly underwater for diving mask periphery)
      const vigUv = sub(uv(), 0.5);
      const vigDist = dot(vigUv, vigUv);
      const effVig = add(this.uVignette, mul(this.uUnderwaterBlend, 0.14));
      const vigFactor = sub(1.0, mul(smoothstep(0.14, 0.62, vigDist), effVig));
      const vignettedRgb = mul(withBloom.rgb, vigFactor);

      // Signal-dependent optical micro-grain & AgX-compensated anti-banding dither (Interleaved Gradient Noise):
      // Pure ALU (zero texture fetches); scales gently with pre-tonemap radiance to counteract AgX highlight shoulder
      // compression on sky/wall gradients while gating to exact zero in deep black shadows (`L < 0.001`).
      const finishedRgb = Fn(() => {
        const px = viewportCoordinate.xy;
        const ignA = fract(mul(52.9829189, fract(add(mul(px.x, 0.06711056), mul(px.y, 0.00583715)))));
        const ignB = fract(mul(52.9829189, fract(add(mul(add(px.x, 17.0), 0.06711056), mul(add(px.y, 31.0), 0.00583715)))));
        const triNoise = sub(add(ignA, ignB), 1.0);
        const lumRaw = clamp(dot(vignettedRgb, vec3(0.2126, 0.7152, 0.0722)), 0.0, 2.2);
        const shadowGate = smoothstep(0.001, 0.024, lumRaw);
        const agxCompAmp = mul(shadowGate, add(0.0038, mul(0.0082, lumRaw)));
        const amp = mul(agxCompAmp, this.uGrainStrength);
        return max(vec3(0.0), add(vignettedRgb, mul(vec3(triNoise), amp)));
      })();

      pipeline.outputNode = vec4(finishedRgb, 1.0);
      this.renderPipeline = pipeline;
      this.setPreset(this.preset);
    } catch (err) {
      console.warn("[Tornus WebGPU] RenderPipeline fallback to direct render:", err);
      this.disposePostNodes();
    }
  }

  /**
   * Build an MRT-safe physical Rayleigh/Mie atmospheric scattering + volumetric TSL cumulus sky dome
   * (`MeshBasicNodeMaterial` via `colorNode`) and bake a live HDR `PMREMGenerator` environment probe.
   */
  createPhysicalSky(opts?: {
    elevationDeg?: number;
    azimuthDeg?: number;
    turbidity?: number;
    rayleigh?: number;
    cloudCoverage?: number;
    radius?: number;
  }): PhysicalSkyHandle {
    const radius = opts?.radius ?? 1400;
    const sunDirU = uniform(new THREE.Vector3(0.45, 0.52, 0.42));
    const turbidityU = uniform(opts?.turbidity ?? 2.8);
    const coverageU = uniform(opts?.cloudCoverage ?? 0.43);

    const buildSkyMaterial = (animated: boolean) => {
      const mat = new MeshBasicNodeMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
      });
      mat.colorNode = Fn(() => {
        const d = normalize(positionLocal);
        const sDir = normalize(vec3(sunDirU));
        const sunElev = clamp(sDir.y, -0.1, 1.0);
        const lowSun = sub(1.0, smoothstep(0.06, 0.42, sunElev));
        const zenithT = clamp(d.y, 0.0, 1.0);

        // Rayleigh zenith-to-horizon scattering + Mie solar aureole & sunset horizon glow
        const zenithDay = vec3(0.055, 0.19, 0.56);
        const zenithGolden = vec3(0.07, 0.15, 0.42);
        const zenithCol = mix(zenithDay, zenithGolden, lowSun);

        const horizDay = mix(
          vec3(0.38, 0.58, 0.82),
          vec3(0.54, 0.68, 0.84),
          clamp(mul(sub(turbidityU, 2.0), 0.3), 0.0, 1.0)
        );
        const horizGolden = vec3(0.96, 0.62, 0.34);
        const horizCol = mix(horizDay, horizGolden, lowSun);

        const opticalDepth = exp(mul(zenithT, -3.6));
        let skyRgb: Node<"vec3"> = mix(zenithCol, horizCol, opticalDepth);

        // Warm azimuthal sunset/sunrise scatter band + solar Mie forward scattering + crisp sun disc
        const cosTheta = clamp(dot(d, sDir), 0.0, 1.0);
        const mieHalo = mul(pow(cosTheta, 6.0), mix(float(0.36), float(0.95), lowSun));
        const mieTight = mul(pow(cosTheta, 56.0), 1.45);
        const sunDisc = mul(smoothstep(0.99935, 0.99985, cosTheta), 7.0);
        const sunTint = mix(vec3(1.12, 1.02, 0.88), vec3(1.30, 0.68, 0.28), lowSun);
        skyRgb = add(skyRgb, mul(sunTint, add(add(mieHalo, mieTight), sunDisc)));

        // Subtle warm earth/limestone horizon bounce below y = 0
        const groundBounce = mix(vec3(0.26, 0.24, 0.20), horizCol, smoothstep(-0.35, 0.02, d.y));
        skyRgb = mix(groundBounce, skyRgb, smoothstep(-0.04, 0.03, d.y));

        // Layered multi-octave volumetric cumulus clouds with crisp 3D sunlit tops & shadowed bases
        const horizonMask = smoothstep(0.03, 0.22, d.y);
        const drift: Node<"vec2"> = animated ? mul(vec2(0.0042, 0.0026), time) : vec2(0.0, 0.0);
        const proj = add(
          vec2(d.x.div(add(max(d.y, 0.06), 0.19)), d.z.div(add(max(d.y, 0.06), 0.19))),
          drift
        );
        const n1 = simpleCloudFbm(mul(proj, 1.15));
        const n2 = simpleCloudFbm(add(mul(proj, 2.75), vec2(n1.mul(0.48), n1.mul(-0.38))));
        const n3 = simpleCloudNoise(mul(proj, 6.4));
        const density = clamp(add(add(mul(n1, 0.56), mul(n2, 0.30)), mul(n3, 0.14)), 0.0, 1.0);
        const thresh = sub(1.0, coverageU);
        const cloudAlpha = mul(smoothstep(sub(thresh, 0.07), add(thresh, 0.19), density), mul(horizonMask, 0.90));

        const silverLining = mul(pow(cosTheta, 4.5), 0.62);
        const cloudTop = mix(vec3(1.18, 1.15, 1.10), vec3(1.22, 0.78, 0.46), lowSun);
        const cloudBase = mix(vec3(0.36, 0.44, 0.58), vec3(0.30, 0.26, 0.38), lowSun);
        const selfShade = smoothstep(sub(thresh, 0.04), add(thresh, 0.24), add(density, mul(d.y, 0.08)));
        const cloudLit = add(mix(cloudBase, cloudTop, selfShade), mul(sunTint, silverLining));

        return mix(skyRgb, cloudLit, cloudAlpha);
      })();
      return mat;
    };

    const skyGeo = new THREE.SphereGeometry(radius, 48, 28);
    const skyMat = buildSkyMaterial(true);
    const sky = new THREE.Mesh(skyGeo, skyMat);
    sky.name = "starter_sky_dome";
    sky.renderOrder = -10;

    const sunDirection = new THREE.Vector3();

    const setSunAngles = async (elevationDeg: number, azimuthDeg: number, turbidity?: number) => {
      const phi = THREE.MathUtils.degToRad(90 - elevationDeg);
      const theta = THREE.MathUtils.degToRad(azimuthDeg);
      sunDirection.setFromSphericalCoords(1, phi, theta).normalize();
      sunDirU.value.copy(sunDirection);
      this.currentSkyState.sunDirection.copy(sunDirection);
      this.currentSkyState.cloudCoverage = coverageU.value;
      if (turbidity !== undefined) {
        turbidityU.value = turbidity;
        this.currentSkyState.turbidity = turbidity;
      }
      // Defer & debounce PMREMGenerator off the synchronous boot / slider-drag path (zero 160-580ms stall!)
      if (!this.scene.userData.__tornusCustomHdriBg) {
        if (this.pmremDebounceTimer !== null) {
          clearTimeout(this.pmremDebounceTimer);
        }
        const delayMs = this.activeEnvTarget === null ? 40 : 140;
        this.pmremDebounceTimer = setTimeout(() => {
          this.pmremDebounceTimer = null;
          if (!this.scene.userData.__tornusCustomHdriBg) {
            void this.bakeSkyProbe(buildSkyMaterial(false));
          }
        }, delayMs);
      }
    };

    void setSunAngles(opts?.elevationDeg ?? 28, opts?.azimuthDeg ?? 138, opts?.turbidity);

    return {
      sky,
      sunDirection,
      setSunAngles,
      dispose: () => {
        skyGeo.dispose();
        skyMat.dispose();
      },
    };
  }

  private async bakeSkyProbe(probeSkyMat: MeshBasicNodeMaterial): Promise<void> {
    await this.initPromise;
    if (!this.initialized) {
      probeSkyMat.dispose();
      return;
    }
    try {
      const probeScene = new THREE.Scene();
      const probeDome = new THREE.Mesh(new THREE.SphereGeometry(60, 32, 20), probeSkyMat);
      probeScene.add(probeDome);

      const pmrem = new PMREMGenerator(this.renderer);
      const target = pmrem.fromScene(probeScene, 0.015, 0.1, 120);
      pmrem.dispose();
      const prev = this.activeEnvTarget;
      this.activeEnvTarget = target;
      if (!this.scene.userData.__tornusCustomHdriBg) {
        this.scene.environment = target.texture;
      }
      if (prev && prev !== target) prev.dispose();
      probeDome.geometry.dispose();
      probeSkyMat.dispose();
    } catch (err) {
      probeSkyMat.dispose();
      console.warn("[Tornus WebGPU] Sky PMREM bake skipped:", err);
    }
  }

  /**
   * Attach 3-cascade WebGPU `CSMShadowNode` onto a directional sun light so outdoor shadows stay
   * crisp at 0.5 m around the player AND reach 260+ m down large scenes (like GoldenEye Dam!),
   * and optionally wire Cascade-0 into `GodraysNode` volumetric Tyndall light shafts (`volumetricGodrays: true`, default).
   * IMPORTANT: `sunLight` must already have a `parent` (`THREE.Group` added to `scope`) before calling!
   */
  attachCascadedShadows(
    sunLight: THREE.DirectionalLight,
    opts?: {
      cascades?: number;
      maxFar?: number;
      lightMargin?: number;
      volumetricGodrays?: boolean;
      godrays?: VolumetricGodraysOptions;
    }
  ): CascadedSunHandle {
    const csm = new CSMShadowNode(sunLight, {
      cascades: opts?.cascades ?? 3,
      maxFar: opts?.maxFar ?? 240,
      mode: "practical",
      lightMargin: opts?.lightMargin ?? 130,
    });
    sunLight.shadow.mapSize.set(2048, 2048);
    sunLight.shadow.bias = -0.00050;
    sunLight.shadow.normalBias = 0.022;
    (sunLight.shadow as THREE.DirectionalLightShadow & { shadowNode?: unknown }).shadowNode = csm;

    const cleanupGodrays =
      opts?.volumetricGodrays !== false
        ? this.attachVolumetricGodrays(sunLight, opts?.godrays, csm)
        : () => {};

    return {
      csm,
      dispose: () => {
        cleanupGodrays();
        try {
          sunLight.shadow.shadowNode = undefined;
          csm.dispose();
          sunLight.shadow.map?.dispose();
          sunLight.shadow.map = null;
        } catch {
          // Ignore
        }
      },
    };
  }

  onResize(width: number, height: number): void {
    this.basePixelRatio =
      typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    this.renderer.setPixelRatio(this.basePixelRatio * this.drsScale);
    this.renderer.setSize(width, height);
  }

  private lowFpsWindows = 0;

  /**
   * Closed-loop Dynamic Resolution Scaling (DRS) & post-processing governor:
   * smoothly steps internal render scale (`0.55..1.0`) under sustained frame pressure so mobile
   * and integrated GPUs stay smooth, recovering back to `1.0` when headroom returns.
   */
  adaptToFps(fps: number, guardrailsAuto: boolean): void {
    if (!guardrailsAuto || !this.initialized) {
      if (!guardrailsAuto && this.drsScale < 1.0) {
        this.setDrsScale(1.0);
      }
      return;
    }
    if (performance.now() - this.readyTimestamp < 7000) return;

    if (fps > 0 && fps < 24) {
      this.highFpsWindows = 0;
      this.lowFpsWindows++;
      if (this.lowFpsWindows >= 3 && this.drsScale > 0.55) {
        this.setDrsScale(Math.max(0.55, this.drsScale - 0.12));
        this.lowFpsWindows = 0;
      } else if (this.lowFpsWindows >= 6 && this.quality === "high") {
        this.setQuality("balanced");
        this.lowFpsWindows = 0;
      }
    } else if (fps >= 56 && this.drsScale < 1.0) {
      this.lowFpsWindows = 0;
      this.highFpsWindows++;
      if (this.highFpsWindows >= 8) {
        this.setDrsScale(Math.min(1.0, this.drsScale + 0.1));
        this.highFpsWindows = 0;
      }
    } else {
      this.lowFpsWindows = 0;
      this.highFpsWindows = 0;
    }
  }

  private updateUnderwaterUniforms(camera: THREE.Camera): void {
    if (this.waterVolumes.size === 0) {
      this.uUnderwaterBlend.value = 0;
      this.uUnderwaterDepth.value = 0;
      this.currentlyUnderwater = false;
      return;
    }

    const cx = camera.position.x;
    const cy = camera.position.y;
    const cz = camera.position.z;
    let deepestHit: { spec: WaterVolumeSpec; depth: number } | null = null;

    for (const spec of this.waterVolumes.values()) {
      const b = spec.bounds;
      if (b) {
        if ("radius" in b) {
          const dx = cx - b.centerX;
          const dz = cz - b.centerZ;
          if (dx * dx + dz * dz > b.radius * b.radius) continue;
        } else {
          if (cx < b.minX || cx > b.maxX || cz < b.minZ || cz > b.maxZ) continue;
        }
      }
      // Smooth 14cm meniscus band around `spec.level`
      const depth = spec.level - cy;
      if (depth > -0.14 && (!deepestHit || depth > deepestHit.depth)) {
        deepestHit = { spec, depth };
      }
    }

    if (!deepestHit) {
      this.uUnderwaterBlend.value = 0;
      this.uUnderwaterDepth.value = 0;
      this.currentlyUnderwater = false;
      return;
    }

    const blend = THREE.MathUtils.smoothstep(deepestHit.depth, -0.10, 0.14);
    this.uUnderwaterBlend.value = blend;
    this.uUnderwaterDepth.value = Math.max(0, deepestHit.depth);
    this.uWaterSurfaceY.value = deepestHit.spec.level;
    this.uWaterClarity.value = deepestHit.spec.clarityMeters ?? 14.0;
    if (deepestHit.spec.deepColor !== undefined) {
      this.uWaterDeep.value.set(deepestHit.spec.deepColor);
    }
    if (deepestHit.spec.shallowColor !== undefined) {
      this.uWaterShallow.value.set(deepestHit.spec.shallowColor);
    }
    this.currentlyUnderwater = blend > 0.5;
  }

  private updateExposureAdaptation(camera: THREE.Camera): void {
    const nowMs = performance.now();
    const dtSec =
      this.lastExposureTickMs > 0
        ? Math.min(0.25, Math.max(0.001, (nowMs - this.lastExposureTickMs) / 1000))
        : 0.016;
    this.lastExposureTickMs = nowMs;

    const cp = camera.position;
    const camJumpMeters = Number.isFinite(this.lastExposureCamPos.x)
      ? cp.distanceTo(this.lastExposureCamPos)
      : Infinity;
    this.lastExposureCamPos.copy(cp);

    let targetGain = 1.0;
    if (
      this.sdf &&
      !this.currentlyUnderwater &&
      !this.referenceRenderer.isActive() &&
      this.preset !== "interior-archviz"
    ) {
      const enclosure = this.sdf.sampleEnclosureAt(cp.x, cp.y, cp.z);
      if (enclosure > 0.001) {
        // Up to +0.48 EV (~1.39x) pupil dilation deep inside enclosed concrete bunkers / portal rooms
        targetGain = Math.pow(2.0, 0.48 * enclosure);
      }
    }

    if (!Number.isFinite(camJumpMeters) || camJumpMeters > 8.0) {
      this.adaptedExposureGain = !Number.isFinite(camJumpMeters)
        ? targetGain
        : this.adaptedExposureGain + (targetGain - this.adaptedExposureGain) * 0.85;
    } else {
      // Biological pupil asymmetry: bright adaptation (0.28s) is ~2.7x faster than dark adaptation (0.75s)
      const tauSec = targetGain < this.adaptedExposureGain ? 0.28 : 0.75;
      const alpha = 1 - Math.exp(-dtSec / tauSec);
      this.adaptedExposureGain += (targetGain - this.adaptedExposureGain) * alpha;
    }

    this.renderer.toneMappingExposure = this.basePresetExposure * this.adaptedExposureGain;
  }

  render(camera: THREE.Camera): void {
    this.activeCamera = camera;
    if (!this.initialized || this.deviceLost) return;

    this.updateUnderwaterUniforms(camera);
    this.updateExposureAdaptation(camera);

    // Optimize perspective depth precision on surface (0.15..4500m) so GTAO, SSR & water depth refraction have 4500x finer float32 Z precision,
    // expanding automatically only if the camera climbs above 700m toward orbital space!
    const persp = camera as THREE.PerspectiveCamera;
    if (persp.isPerspectiveCamera) {
      const alt = camera.position.length();
      if (alt < 700 && persp.far > 50_000) {
        persp.near = 0.15;
        persp.far = 4500;
        persp.updateProjectionMatrix();
      } else if (alt >= 700 && persp.far < 100_000) {
        persp.near = 0.25;
        persp.far = 2_000_000;
        persp.updateProjectionMatrix();
      }
    }

    camera.updateMatrixWorld();

    if (this.referenceRenderer.isActive()) {
      this.referenceRenderer.renderFrame(camera);
      return;
    }

    this.uSceneProjInv.value.copy(camera.projectionMatrixInverse);
    this.uSceneCamWorld.value.copy(camera.matrixWorld);

    // Update any active ViewCamera offscreen surfaces (minimaps, security monitors, mirrors) before main pass
    if (this.renderSurfaces.size > 0) {
      const nowMs = performance.now();
      for (const surf of this.renderSurfaces) {
        surf.step(nowMs, camera);
      }
    }

    // Check whether the active volumetric shadow map was allocated during the first frame (or detached/hidden)
    const readyShadow = this.resolveReadyShadowLight();
    if (this.postCamera !== camera || readyShadow !== this.boundGodraysShadowLight) {
      this.boundGodraysShadowLight = readyShadow;
      this.rebuildPostPipeline(camera);
    }

    const t0 = performance.now();
    if (this.renderPipeline) {
      this.renderPipeline.render();
    } else {
      this.renderer.render(this.scene, camera);
    }
    const elapsed = performance.now() - t0;
    this.lastRealtimeRenderMs = elapsed;
    this.avgRealtimeRenderMs =
      this.avgRealtimeRenderMs === 0 ? elapsed : this.avgRealtimeRenderMs * 0.88 + elapsed * 0.12;
    if (!this.firstFrameCompleted) {
      this.firstFrameCompleted = true;
      this.finishBootGuard?.();
      this.finishBootGuard = null;
    }
  }

  dispose(): void {
    this.finishBootGuard?.();
    this.finishBootGuard = null;
    if (this.pmremDebounceTimer !== null) {
      clearTimeout(this.pmremDebounceTimer);
      this.pmremDebounceTimer = null;
    }
    this.referenceRenderer.dispose();
    for (const surf of Array.from(this.renderSurfaces)) {
      surf.dispose();
    }
    this.renderSurfaces.clear();
    this.waterVolumes.clear();
    this.disposePostNodes();
    this.activeEnvTarget?.dispose();
    this.activeEnvTarget = null;
  }
}

const simpleCloudHash = Fn(([pIn]: [Node<"vec2">]) => {
  const d = add(mul(pIn.x, 127.1), mul(pIn.y, 311.7));
  return fract(mul(abs(sub(mul(fract(mul(d, 0.1591549)), 2.0), 1.0)), 43758.5453));
});

const simpleCloudNoise = Fn(([pIn]: [Node<"vec2">]) => {
  const i = vec2(pIn.x.floor(), pIn.y.floor());
  const f = vec2(fract(pIn.x), fract(pIn.y));
  const u = mul(mul(f, f), sub(3.0, mul(f, 2.0)));
  const a = simpleCloudHash(i);
  const b = simpleCloudHash(add(i, vec2(1.0, 0.0)));
  const c = simpleCloudHash(add(i, vec2(0.0, 1.0)));
  const d = simpleCloudHash(add(i, vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

const simpleCloudFbm = Fn(([p0]: [Node<"vec2">]) => {
  const n0 = simpleCloudNoise(p0);
  const p1 = add(mul(p0, 2.13), vec2(7.3, 11.9));
  const n1 = simpleCloudNoise(p1);
  const p2 = add(mul(p1, 2.07), vec2(19.1, 3.7));
  const n2 = simpleCloudNoise(p2);
  return add(add(mul(n0, 0.55), mul(n1, 0.30)), mul(n2, 0.15));
});
