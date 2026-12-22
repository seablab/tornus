import * as THREE from "three";
import { WGSLNodeBuilder, type WebGPURenderer } from "three/webgpu";

let r188ShimApplied = false;

/**
 * Three.js r188 (`0.188.0`) split `NodeBuilder.getCodeFromNode()` and `NodeBuilder.addCode(codeNode)`.
 * `three-gpu-pathtracer@0.0.31`'s `MaterialGraphBuilder` subclasses `WGSLNodeBuilder` and delegates
 * `getCodeFromNode()` to `this.kernelBuilder`, so top-level `addCode()` calls inside material TSL graphs
 * must likewise register their `NodeCode` (and recursive includes such as `getGraphPosition`) on `kernelBuilder`.
 */
function ensureThreeR188PathTracerShim(): void {
  if (r188ShimApplied) return;
  r188ShimApplied = true;
  const proto = WGSLNodeBuilder.prototype as unknown as {
    addCode?: (codeNode: any) => void;
    registerDeclaration?: (node: any) => void;
  };
  if (typeof proto.addCode === "function") {
    const origAddCode = proto.addCode;
    proto.addCode = function (this: any, codeNode: any) {
      if (this.kernelBuilder && this.currentFunctionNode === null) {
        const kb = this.kernelBuilder;
        const kbData = kb.getDataFromNode(codeNode);
        if (kbData.codeAdded === true) return;
        kbData.codeAdded = true;
        for (const include of codeNode.getIncludes(this)) {
          include.build(this, "void");
        }
        if (kbData.code) {
          const codes = kb.codes[kb.shaderStage] || (kb.codes[kb.shaderStage] = []);
          if (!codes.includes(kbData.code)) {
            codes.push(kbData.code);
          }
        }
        return;
      }
      return origAddCode.call(this, codeNode);
    };
  }
}

export interface ReferenceSkyState {
  sunDirection: THREE.Vector3;
  turbidity: number;
  cloudCoverage: number;
}

export interface ReferenceRenderOptions {
  maxSamples?: number;
  maxBounces?: number;
  filterGlossyFactor?: number;
}

export interface ReferenceRenderStatus {
  active: boolean;
  stage: "idle" | "preparing" | "compiling" | "rendering" | "complete" | "error";
  samples: number;
  maxSamples: number;
  samplesPerSecond: number;
  elapsedMs: number;
  error?: string;
}

interface SavedSceneOverrides {
  prevEnvironment: THREE.Texture | null;
  prevBackground: THREE.Color | THREE.Texture | THREE.CubeTexture | null;
  prevFog: THREE.Scene["fog"];
  hiddenObjects: Array<{ obj: THREE.Object3D; prevVisible: boolean }>;
  detachedHiddenNodes: Array<{ parent: THREE.Object3D; obj: THREE.Object3D }>;
  swappedMaterials: Array<{ mesh: THREE.Mesh; prevMaterial: THREE.Material | THREE.Material[] }>;
}

function fractNum(x: number): number {
  return x - Math.floor(x);
}

function smoothstepNum(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function cloudHashCpu(ix: number, iy: number): number {
  const d = ix * 127.1 + iy * 311.7;
  return fractNum(Math.abs(fractNum(d * 0.1591549) * 2.0 - 1.0) * 43758.5453);
}

function cloudNoiseCpu(px: number, py: number): number {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * (3.0 - 2.0 * fx);
  const uy = fy * fy * (3.0 - 2.0 * fy);
  const a = cloudHashCpu(ix, iy);
  const b = cloudHashCpu(ix + 1, iy);
  const c = cloudHashCpu(ix, iy + 1);
  const d = cloudHashCpu(ix + 1, iy + 1);
  return (a + (b - a) * ux) + ((c + (d - c) * ux) - (a + (b - a) * ux)) * uy;
}

function cloudFbmCpu(px: number, py: number): number {
  const n0 = cloudNoiseCpu(px, py);
  const p1x = px * 2.13 + 7.3;
  const p1y = py * 2.13 + 11.9;
  const n1 = cloudNoiseCpu(p1x, p1y);
  const p2x = p1x * 2.07 + 19.1;
  const p2y = p1y * 2.07 + 3.7;
  const n2 = cloudNoiseCpu(p2x, p2y);
  return n0 * 0.55 + n1 * 0.30 + n2 * 0.15;
}

/**
 * Bake an exact 2:1 equirectangular HalfFloat HDR sky texture matching `TornusGraphicsRig.createPhysicalSky`
 * so `WebGPUPathTracer` samples identical Rayleigh/Mie atmosphere, solar aureole, cumulus clouds, and ground bounce.
 */
export function buildProceduralEquirectSkyTexture(
  sky: ReferenceSkyState,
  width = 256,
  height = 128
): THREE.DataTexture {
  const data = new Uint16Array(width * height * 4);
  const sLen = Math.max(1e-6, sky.sunDirection.length());
  const sx = sky.sunDirection.x / sLen;
  const sy = sky.sunDirection.y / sLen;
  const sz = sky.sunDirection.z / sLen;

  const sunElev = Math.max(-0.1, Math.min(1.0, sy));
  const lowSun = 1.0 - smoothstepNum(0.06, 0.42, sunElev);
  const turbMix = Math.max(0, Math.min(1, (sky.turbidity - 2.0) * 0.3));

  const zenithR = 0.055 + (0.07 - 0.055) * lowSun;
  const zenithG = 0.19 + (0.15 - 0.19) * lowSun;
  const zenithB = 0.56 + (0.42 - 0.56) * lowSun;

  const hDayR = 0.38 + (0.54 - 0.38) * turbMix;
  const hDayG = 0.58 + (0.68 - 0.58) * turbMix;
  const hDayB = 0.82 + (0.84 - 0.82) * turbMix;

  const horizR = hDayR + (0.96 - hDayR) * lowSun;
  const horizG = hDayG + (0.62 - hDayG) * lowSun;
  const horizB = hDayB + (0.34 - hDayB) * lowSun;

  const sunTintR = 1.12 + (1.30 - 1.12) * lowSun;
  const sunTintG = 1.02 + (0.68 - 1.02) * lowSun;
  const sunTintB = 0.88 + (0.28 - 0.88) * lowSun;

  const thresh = 1.0 - sky.cloudCoverage;
  let ptr = 0;

  for (let y = 0; y < height; y++) {
    // Three.js equirectangular v=1 is north pole (+Y), v=0 is south pole (-Y)
    const v = (y + 0.5) / height;
    const theta = (1.0 - v) * Math.PI;
    const sinTheta = Math.sin(theta);
    const dy = Math.cos(theta);

    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      // Three.js equirectDirectionToUv maps atan2(dir.z, dir.x) / (2*PI) + 0.5 -> u
      const phi = (u - 0.5) * Math.PI * 2.0;
      const dx = sinTheta * Math.cos(phi);
      const dz = sinTheta * Math.sin(phi);

      const zenithT = Math.max(0, Math.min(1, dy));
      const optDepth = Math.exp(zenithT * -3.6);
      let r = zenithR + (horizR - zenithR) * optDepth;
      let g = zenithG + (horizG - zenithG) * optDepth;
      let b = zenithB + (horizB - zenithB) * optDepth;

      const cosTheta = Math.max(0, Math.min(1, dx * sx + dy * sy + dz * sz));
      const mieHalo = Math.pow(cosTheta, 6.0) * (0.36 + (0.95 - 0.36) * lowSun);
      const mieTight = Math.pow(cosTheta, 56.0) * 1.45;
      // Cap solar disc peak slightly so MIS directional light + environment don't double-count direct sun energy
      const sunDisc = smoothstepNum(0.9985, 0.9998, cosTheta) * 2.2;
      const sunGlow = mieHalo + mieTight + sunDisc;
      r += sunTintR * sunGlow;
      g += sunTintG * sunGlow;
      b += sunTintB * sunGlow;

      const gbMix = smoothstepNum(-0.35, 0.02, dy);
      const gbR = 0.26 + (horizR - 0.26) * gbMix;
      const gbG = 0.24 + (horizG - 0.24) * gbMix;
      const gbB = 0.20 + (horizB - 0.20) * gbMix;
      const skyMask = smoothstepNum(-0.04, 0.03, dy);
      r = gbR + (r - gbR) * skyMask;
      g = gbG + (g - gbG) * skyMask;
      b = gbB + (b - gbB) * skyMask;

      const horizonMask = smoothstepNum(0.03, 0.22, dy);
      if (horizonMask > 0.001) {
        const denom = Math.max(dy, 0.06) + 0.19;
        const projX = dx / denom;
        const projY = dz / denom;
        const n1 = cloudFbmCpu(projX * 1.15, projY * 1.15);
        const n2 = cloudFbmCpu(projX * 2.75 + n1 * 0.48, projY * 2.75 - n1 * 0.38);
        const n3 = cloudNoiseCpu(projX * 6.4, projY * 6.4);
        const density = Math.max(0, Math.min(1, n1 * 0.56 + n2 * 0.30 + n3 * 0.14));
        const cloudAlpha = smoothstepNum(thresh - 0.07, thresh + 0.19, density) * horizonMask * 0.90;
        if (cloudAlpha > 0.001) {
          const silver = Math.pow(cosTheta, 4.5) * 0.62;
          const topR = 1.18 + (1.22 - 1.18) * lowSun;
          const topG = 1.15 + (0.78 - 1.15) * lowSun;
          const topB = 1.10 + (0.46 - 1.10) * lowSun;
          const baseR = 0.36 + (0.30 - 0.36) * lowSun;
          const baseG = 0.44 + (0.26 - 0.44) * lowSun;
          const baseB = 0.58 + (0.38 - 0.58) * lowSun;
          const selfShade = smoothstepNum(thresh - 0.04, thresh + 0.24, density + dy * 0.08);
          const cR = baseR + (topR - baseR) * selfShade + sunTintR * silver;
          const cG = baseG + (topG - baseG) * selfShade + sunTintG * silver;
          const cB = baseB + (topB - baseB) * selfShade + sunTintB * silver;
          r += (cR - r) * cloudAlpha;
          g += (cG - g) * cloudAlpha;
          b += (cB - b) * cloudAlpha;
        }
      }

      data[ptr++] = THREE.DataUtils.toHalfFloat(Math.max(0, r));
      data[ptr++] = THREE.DataUtils.toHalfFloat(Math.max(0, g));
      data[ptr++] = THREE.DataUtils.toHalfFloat(Math.max(0, b));
      data[ptr++] = THREE.DataUtils.toHalfFloat(1.0);
    }
  }

  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Unbiased WebGPU Compute Path-Tracing Reference Renderer (`three-gpu-pathtracer/webgpu`).
 *
 * Implements the reference-oracle workflow: switch on the fly between Tornus's real-time WebGPU
 * `RenderPipeline` (`GTAO`, `SSR`, `Godrays`, `CSM`, screen-space water refraction) and an unbiased
 * progressive multi-bounce Monte Carlo path tracer on the exact same `THREE.Scene` and `Camera`.
 */
export class TornusReferenceRenderer {
  private readonly renderer: WebGPURenderer;
  private readonly scene: THREE.Scene;

  private pathTracer: any | null = null;
  private active = false;
  private preparingPromise: Promise<void> | null = null;
  private savedOverrides: SavedSceneOverrides | null = null;
  private proceduralSkyTex: THREE.DataTexture | null = null;
  private startedAtMs = 0;
  private lastCameraMatrix = new THREE.Matrix4();
  private lastCameraFov = 0;
  private statusListeners = new Set<(status: ReferenceRenderStatus) => void>();

  private status: ReferenceRenderStatus = {
    active: false,
    stage: "idle",
    samples: 0,
    maxSamples: 128,
    samplesPerSecond: 0,
    elapsedMs: 0,
  };

  constructor(renderer: WebGPURenderer, scene: THREE.Scene) {
    this.renderer = renderer;
    this.scene = scene;
  }

  isActive(): boolean {
    return this.active;
  }

  getStatus(): ReferenceRenderStatus {
    return { ...this.status };
  }

  onStatusChange(listener: (status: ReferenceRenderStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.getStatus());
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private emitStatus(patch: Partial<ReferenceRenderStatus>): void {
    this.status = { ...this.status, ...patch };
    const snap = this.getStatus();
    for (const fn of this.statusListeners) {
      try {
        fn(snap);
      } catch {
        // Ignore listener error
      }
    }
  }

  async enable(
    camera: THREE.Camera,
    skyState: ReferenceSkyState,
    opts?: ReferenceRenderOptions
  ): Promise<void> {
    const maxSamples = Math.max(4, Math.min(2048, Math.round(opts?.maxSamples ?? 128)));
    const maxBounces = Math.max(2, Math.min(16, Math.round(opts?.maxBounces ?? 6)));
    const filterGlossy = opts?.filterGlossyFactor ?? 0.35;

    if (this.active && this.preparingPromise) {
      await this.preparingPromise;
      return;
    }
    if (this.active && this.pathTracer) {
      this.pathTracer.maxSamples = maxSamples;
      this.pathTracer.maxBounces = maxBounces;
      this.pathTracer.reset();
      this.startedAtMs = performance.now();
      this.emitStatus({
        active: true,
        stage: "rendering",
        samples: 0,
        maxSamples,
        samplesPerSecond: 0,
        elapsedMs: 0,
        error: undefined,
      });
      return;
    }

    this.active = true;
    this.startedAtMs = performance.now();
    this.emitStatus({
      active: true,
      stage: "preparing",
      samples: 0,
      maxSamples,
      samplesPerSecond: 0,
      elapsedMs: 0,
      error: undefined,
    });

    const prepare = async () => {
      try {
        ensureThreeR188PathTracerShim();
        const mod = await import("three-gpu-pathtracer/webgpu");
        if (!this.active) return;

        this.applySceneOverrides(skyState);
        this.scene.updateMatrixWorld(true);
        camera.updateMatrixWorld(true);
        this.captureCameraPose(camera);

        if (!this.pathTracer) {
          const pt = new mod.WebGPUPathTracer(this.renderer);
          // Guard `AtlasTexture._renderTextures` against `Texture.clone()` incrementing the shared `TextureSource.version`
          // in Three.js r188 (which otherwise causes `ShadingModel.updateTextures()` to re-pack duplicate atlas pages every frame).
          const atlas = pt.textureAtlas as { _renderTextures?: (...args: any[]) => void } | undefined;
          if (atlas && typeof atlas._renderTextures === "function") {
            const origRenderTextures = atlas._renderTextures.bind(atlas);
            atlas._renderTextures = (rendererArg: any, texturesArg: THREE.Texture[], placementsArg: any) => {
              const savedVersions = texturesArg.map((t) => t?.source?.version);
              try {
                return origRenderTextures(rendererArg, texturesArg, placementsArg);
              } finally {
                texturesArg.forEach((t, idx) => {
                  if (t?.source && typeof savedVersions[idx] === "number") {
                    t.source.version = savedVersions[idx]!;
                  }
                });
              }
            };
          }
          pt.setRandom(mod.RANDOM_BLUE_DITHER);
          pt.multipleImportanceSampling = true;
          pt.dynamicLowRes = false;
          pt.renderScale = 1.0;
          pt.fadeDuration = 0;
          pt.renderDelay = 0;
          pt.synchronizeRenderSize = true;
          pt.renderToCanvas = true;

          pt.addEventListener("progress", (evt: any) => {
            if (!this.active) return;
            const stage = evt?.stage === "compiling" ? "compiling" : evt?.stage === "building" ? "preparing" : "rendering";
            const sc = evt?.samples;
            this.emitStatus({
              stage,
              samples: sc ? Math.floor(sc.avg ?? this.status.samples) : this.status.samples,
              samplesPerSecond: sc ? Number((sc.samplesPerSecond ?? 0).toFixed(1)) : this.status.samplesPerSecond,
              elapsedMs: Math.round(performance.now() - this.startedAtMs),
            });
          });

          pt.addEventListener("complete", () => {
            if (!this.active) return;
            this.emitStatus({
              stage: "complete",
              samples: this.status.maxSamples,
              elapsedMs: Math.round(performance.now() - this.startedAtMs),
            });
          });

          this.pathTracer = pt;
        }

        this.pathTracer.maxSamples = maxSamples;
        this.pathTracer.maxBounces = maxBounces;
        this.pathTracer.maxTransparentBounces = 6;
        this.pathTracer.filterGlossyFactor = filterGlossy;

        this.emitStatus({ stage: "compiling" });
        await this.pathTracer.setScene(this.scene, camera);
        if (!this.active) {
          this.restoreSceneOverrides();
          return;
        }
        this.pathTracer.reset();
        this.startedAtMs = performance.now();
        this.emitStatus({
          stage: "rendering",
          samples: 0,
          elapsedMs: 0,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[Tornus Reference PathTracer] Failed to initialize:", err);
        this.restoreSceneOverrides();
        this.active = false;
        this.emitStatus({
          active: false,
          stage: "error",
          error: msg,
        });
        throw err;
      } finally {
        this.preparingPromise = null;
      }
    };

    this.preparingPromise = prepare();
    await this.preparingPromise;
  }

  disable(): void {
    this.active = false;
    this.restoreSceneOverrides();
    this.emitStatus({
      active: false,
      stage: "idle",
      error: undefined,
    });
  }

  private applySceneOverrides(skyState: ReferenceSkyState): void {
    if (this.savedOverrides) {
      this.restoreSceneOverrides();
    }

    const saved: SavedSceneOverrides = {
      prevEnvironment: this.scene.environment,
      prevBackground: this.scene.background,
      prevFog: this.scene.fog,
      hiddenObjects: [],
      detachedHiddenNodes: [],
      swappedMaterials: [],
    };

    // Determine equirectangular HDR environment:
    // - If a custom equirectangular HDRI background is active (e.g. Poly Haven alpine HDRI on GoldenEye Dam), use it directly!
    // - Otherwise bake our analytical equirectangular Rayleigh/Mie + cumulus procedural sky texture and hide the unlit BackSide sky sphere.
    const bgTex = this.scene.background as THREE.Texture | null;
    if (bgTex && bgTex.isTexture && !(bgTex as any).isRenderTargetTexture) {
      this.scene.environment = bgTex;
    } else {
      this.proceduralSkyTex?.dispose();
      this.proceduralSkyTex = buildProceduralEquirectSkyTexture(skyState);
      this.scene.environment = this.proceduralSkyTex;
      this.scene.background = this.proceduralSkyTex;
    }

    const toDetach: Array<{ parent: THREE.Object3D; obj: THREE.Object3D }> = [];

    const visit = (obj: THREE.Object3D) => {
      if (obj !== this.scene && !obj.visible) {
        if (obj.parent) {
          toDetach.push({ parent: obj.parent, obj });
        }
        return;
      }

      const isCsmShadowStub =
        Boolean((obj as any).isDirectionalLight || (obj as any).isPointLight || (obj as any).isSpotLight) &&
        !(obj as THREE.Light).color;
      if (
        isCsmShadowStub ||
        obj.userData?.__tornusIgnoreReference === true ||
        obj.name === "starter_sky_dome" ||
        obj.name === "tornus_cumulus_layer" ||
        (obj as THREE.Points).isPoints ||
        (obj as THREE.Sprite).isSprite ||
        (obj as THREE.Line).isLine
      ) {
        if (obj.visible) {
          saved.hiddenObjects.push({ obj, prevVisible: true });
          obj.visible = false;
        }
        if (obj.parent) {
          toDetach.push({ parent: obj.parent, obj });
        }
        return;
      }

      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        const mat = mesh.material;
        if (Array.isArray(mat)) {
          let changed = false;
          const next = mat.map((m) => {
            const refMat = m?.userData?.__tornusReferenceMaterial as THREE.Material | undefined;
            if (refMat) {
              changed = true;
              return refMat;
            }
            return m;
          });
          if (changed) {
            saved.swappedMaterials.push({ mesh, prevMaterial: mat });
            mesh.material = next;
          }
        } else if (mat?.userData?.__tornusReferenceMaterial) {
          saved.swappedMaterials.push({ mesh, prevMaterial: mat });
          mesh.material = mat.userData.__tornusReferenceMaterial as THREE.Material;
        }
      }

      for (const child of obj.children) {
        visit(child);
      }
    };

    visit(this.scene);
    for (const item of toDetach) {
      item.parent.remove(item.obj);
      saved.detachedHiddenNodes.push(item);
    }

    this.savedOverrides = saved;
  }

  private restoreSceneOverrides(): void {
    const saved = this.savedOverrides;
    if (!saved) return;
    this.savedOverrides = null;

    this.scene.environment = saved.prevEnvironment;
    this.scene.background = saved.prevBackground;
    this.scene.fog = saved.prevFog;

    for (let i = saved.detachedHiddenNodes.length - 1; i >= 0; i--) {
      const item = saved.detachedHiddenNodes[i]!;
      item.parent.add(item.obj);
    }
    for (const item of saved.hiddenObjects) {
      item.obj.visible = item.prevVisible;
    }
    for (const item of saved.swappedMaterials) {
      item.mesh.material = item.prevMaterial;
    }
  }

  private captureCameraPose(camera: THREE.Camera): void {
    this.lastCameraMatrix.copy(camera.matrixWorld);
    this.lastCameraFov = (camera as THREE.PerspectiveCamera).isPerspectiveCamera
      ? (camera as THREE.PerspectiveCamera).fov
      : 0;
  }

  private hasCameraMoved(camera: THREE.Camera): boolean {
    const a = this.lastCameraMatrix.elements;
    const b = camera.matrixWorld.elements;
    for (let i = 0; i < 16; i++) {
      if (Math.abs(a[i]! - b[i]!) > 1e-4) return true;
    }
    const fov = (camera as THREE.PerspectiveCamera).isPerspectiveCamera
      ? (camera as THREE.PerspectiveCamera).fov
      : 0;
    return Math.abs(fov - this.lastCameraFov) > 1e-3;
  }

  renderFrame(camera: THREE.Camera): boolean {
    if (!this.active || !this.pathTracer || this.preparingPromise) {
      return false;
    }

    if (this.hasCameraMoved(camera)) {
      this.captureCameraPose(camera);
      this.pathTracer.setCamera(camera);
      this.pathTracer.updateCamera();
      this.pathTracer.reset();
      this.startedAtMs = performance.now();
      this.emitStatus({
        stage: "rendering",
        samples: 0,
        elapsedMs: 0,
      });
    }

    if (!this.pathTracer.complete) {
      this.pathTracer.renderSample();
    } else {
      // Re-present the converged accumulated image without advancing samples
      this.pathTracer.renderTo(null);
    }
    return true;
  }

  /**
   * Accumulate path-traced samples asynchronously across animation frames until `targetSamples`
   * are reached. Because `core.ts`'s RAF loop calls `renderFrame(camera)` on each frame while
   * Reference Mode is active, we simply wait for kernel compilation to settle and poll sample
   * progress gently every 180ms without double-submitting or stalling the GPU queue.
   */
  async renderToConvergence(
    camera: THREE.Camera,
    skyState: ReferenceSkyState,
    opts?: ReferenceRenderOptions & { timeoutMs?: number }
  ): Promise<ReferenceRenderStatus> {
    const targetSamples = Math.max(4, Math.min(2048, Math.round(opts?.maxSamples ?? 128)));
    const timeoutMs = opts?.timeoutMs ?? 60_000;

    await this.enable(camera, skyState, { ...opts, maxSamples: targetSamples });
    if (!this.pathTracer) {
      throw new Error("Reference path tracer failed to initialize.");
    }

    const t0 = performance.now();
    while (this.active && !this.pathTracer.complete) {
      const elapsed = performance.now() - t0;
      if (elapsed > timeoutMs) {
        const stageHint = this.pathTracer.compiling ? "compiling WGSL kernels" : "accumulating samples";
        throw new Error(
          `Reference path tracer timed out after ${Math.round(elapsed)}ms (${stageHint}) at ${this.status.samples}/${targetSamples} spp.`
        );
      }
      await new Promise<void>((r) => setTimeout(r, 150));
      if (this.pathTracer && !this.pathTracer.compiling) {
        const counts = await this.pathTracer.getSampleCountsAsync();
        const avg = Math.floor(counts.avg ?? 0);
        this.emitStatus({
          stage: avg >= targetSamples || this.pathTracer.complete ? "complete" : "rendering",
          samples: Math.min(targetSamples, avg),
          samplesPerSecond: Number((counts.samplesPerSecond ?? 0).toFixed(1)),
          elapsedMs: Math.round(performance.now() - t0),
        });
        if (avg >= targetSamples) break;
      }
    }

    const finalCounts = await this.pathTracer.getSampleCountsAsync();
    this.pathTracer.renderTo(null);
    this.emitStatus({
      stage: "complete",
      samples: Math.max(this.status.samples, Math.floor(finalCounts.avg ?? targetSamples)),
      samplesPerSecond: Number((finalCounts.samplesPerSecond ?? this.status.samplesPerSecond).toFixed(1)),
      elapsedMs: Math.round(performance.now() - t0),
    });
    return this.getStatus();
  }

  dispose(): void {
    this.disable();
    try {
      this.pathTracer?.dispose?.();
    } catch {
      // Ignore
    }
    this.pathTracer = null;
    this.proceduralSkyTex?.dispose();
    this.proceduralSkyTex = null;
    this.statusListeners.clear();
  }
}
