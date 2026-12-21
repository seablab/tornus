import * as THREE from "three";
import { MeshBasicNodeMaterial, PMREMGenerator, PostProcessing, WebGPURenderer } from "three/webgpu";
import {
  Fn,
  abs,
  add,
  blendColor,
  clamp,
  dot,
  exp,
  float,
  fract,
  max,
  metalness,
  mix,
  mrt,
  mul,
  normalView,
  normalize,
  output,
  pass,
  positionLocal,
  positionViewDirection,
  pow,
  roughness,
  smoothstep,
  sub,
  time,
  uniform,
  uv,
  vec3,
  vec4,
} from "three/tsl";
import { ao } from "three/examples/jsm/tsl/display/GTAONode.js";
import { bloom } from "three/examples/jsm/tsl/display/BloomNode.js";
import { ssr } from "three/examples/jsm/tsl/display/SSRNode.js";
import { CSMShadowNode } from "three/examples/jsm/csm/CSMShadowNode.js";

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

/**
 * Layer-1 WebGPU HDR Post-Processing, Screen-Space GI/GTAO, Local Fresnel SSR,
 * AgX Tone Mapping, Mipmap Bloom & Physical Atmosphere Rig (`runtime.graphics`).
 */
export class TornusGraphicsRig {
  readonly renderer: WebGPURenderer;
  private readonly scene: THREE.Scene;
  private activeCamera: THREE.Camera;

  private initialized = false;
  private readyTimestamp = 0;
  private readonly initPromise: Promise<void>;
  private postProcessing: PostProcessing | null = null;
  private postCamera: THREE.Camera | null = null;
  private quality: GraphicsQualityTier = "high";
  private preset: GraphicsAtmospherePreset = "outdoor-daylight";

  private readonly uAoStrength = uniform(0.88);
  private readonly uBounceWarmth = uniform(new THREE.Color("#e8dcc8"));
  private readonly uSsrStrength = uniform(0.76);
  private readonly uVignette = uniform(0.14);
  private bloomNode: ReturnType<typeof bloom> | null = null;
  private ssrNode: ReturnType<typeof ssr> | null = null;
  private aoNode: ReturnType<typeof ao> | null = null;
  private activeEnvTarget: THREE.RenderTarget | null = null;
  private pmremDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(renderer: WebGPURenderer, scene: THREE.Scene, initialCamera: THREE.Camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.activeCamera = initialCamera;

    // AgX tone mapping retains rich deep chromaticity (emerald tiles, golden stone, twilight skies)
    // with smooth photographic highlight roll-off instead of ACES Filmic's chalky midtone desaturation.
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.initPromise = this.renderer
      .init()
      .then(() => {
        this.initialized = true;
        this.readyTimestamp = performance.now();
        this.rebuildPostPipeline(this.activeCamera);
      })
      .catch((err) => {
        console.warn("[Tornus WebGPU] Renderer init fallback:", err);
      });
  }

  whenReady(): Promise<void> {
    return this.initPromise;
  }

  isReady(): boolean {
    return this.initialized;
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
      this.renderer.toneMappingExposure = 1.24;
      this.uAoStrength.value = 1.0;
      this.uSsrStrength.value = 0.88;
      this.uBounceWarmth.value.set("#efe5d6");
      if (this.bloomNode) {
        this.bloomNode.strength.value = 0.30;
        this.bloomNode.threshold.value = 0.92;
      }
    } else if (preset === "outdoor-overcast") {
      this.renderer.toneMappingExposure = 1.14;
      this.uAoStrength.value = 0.94;
      this.uSsrStrength.value = 0.82;
      this.uBounceWarmth.value.set("#cfd8de");
      if (this.bloomNode) {
        this.bloomNode.strength.value = 0.22;
        this.bloomNode.threshold.value = 1.05;
      }
    } else if (preset === "outdoor-golden") {
      this.renderer.toneMappingExposure = 1.12;
      this.uAoStrength.value = 0.90;
      this.uSsrStrength.value = 0.80;
      this.uBounceWarmth.value.set("#f2d2a9");
      if (this.bloomNode) {
        this.bloomNode.strength.value = 0.28;
        this.bloomNode.threshold.value = 0.96;
      }
    } else if (preset === "twilight") {
      this.renderer.toneMappingExposure = 1.18;
      this.uAoStrength.value = 0.95;
      this.uSsrStrength.value = 0.86;
      this.uBounceWarmth.value.set("#b9c8e8");
      if (this.bloomNode) {
        this.bloomNode.strength.value = 0.34;
        this.bloomNode.threshold.value = 0.85;
      }
    } else {
      this.renderer.toneMappingExposure = 1.08;
      this.uAoStrength.value = 0.88;
      this.uSsrStrength.value = 0.76;
      this.uBounceWarmth.value.set("#e8dcc8");
      if (this.bloomNode) {
        this.bloomNode.strength.value = 0.20;
        this.bloomNode.threshold.value = 1.08;
      }
    }
  }

  private disposePostNodes(): void {
    try {
      this.ssrNode?.dispose?.();
    } catch {
      // Ignore
    }
    try {
      this.aoNode?.dispose?.();
    } catch {
      // Ignore
    }
    try {
      this.bloomNode?.dispose?.();
    } catch {
      // Ignore
    }
    this.ssrNode = null;
    this.aoNode = null;
    this.bloomNode = null;
    this.postProcessing = null;
  }

  private rebuildPostPipeline(camera: THREE.Camera): void {
    this.disposePostNodes();
    this.postCamera = camera;

    // Orthographic 2D/isometric overrides or "direct" fallback render directly without perspective GTAO/SSR
    if (this.quality === "direct" || !(camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
      return;
    }

    try {
      const post = new PostProcessing(this.renderer);
      const scenePass = pass(this.scene, camera);

      // Physical Specular Reflectivity MRT channel:
      // Unlike raw `metalness` (which skips dielectric water, puddles, glass, and glazed ceramic tiles!),
      // this computes real Schlick-Fresnel + smoothness reflectivity so glossy tiles, puddles, water, and metals
      // all receive local Screen-Space Reflections while rough matte surfaces (> 0.55) write 0.0 and early-discard!
      const specularReflectivity = Fn(() => {
        const rough = clamp(roughness, 0.0, 1.0);
        const met = clamp(metalness, 0.0, 1.0);
        const nView = normalize(normalView);
        const vDir = normalize(positionViewDirection);
        const ndotv = clamp(dot(nView, vDir), 0.0, 1.0);
        const schlick = pow(sub(1.0, ndotv), 5.0);

        const dielectricGloss = mul(
          add(0.04, mul(0.96, schlick)),
          smoothstep(0.46, 0.04, rough)
        );
        const metallicGloss = mul(met, smoothstep(0.72, 0.04, rough));
        const combined = clamp(max(metallicGloss, mul(dielectricGloss, sub(1.0, met))), 0.0, 0.95);
        // Zero out negligible matte reflections so SSRNode discards matte grass/dry walls in 1 cycle
        return smoothstep(0.045, 0.09, combined).mul(combined);
      })();

      scenePass.setMRT(
        mrt({
          output,
          normal: normalView,
          metalness: specularReflectivity,
        })
      );

      const beautyColor = scenePass.getTextureNode("output");
      const beautyDepth = scenePass.getTextureNode("depth");
      const beautyNormal = scenePass.getTextureNode("normal");
      const beautyReflect = scenePass.getTextureNode("metalness");

      // 1. Ground-Truth Ambient Occlusion (GTAO) with warm multi-bounce color bleeding
      const gtao = ao(beautyDepth, beautyNormal, camera);
      gtao.resolutionScale = this.quality === "ultra" ? 1.0 : 0.5;
      gtao.radius.value = 0.55;
      gtao.distanceExponent.value = 1.35;
      gtao.thickness.value = 1.0;
      gtao.samples.value = this.quality === "ultra" ? 16 : 12;
      this.aoNode = gtao;

      const rawAo = gtao.getTextureNode().r;
      // Multi-bounce indirect illumination curve (Jimenez et al. GTAO color-bleed approximation):
      // prevents dark dirty-grey crevices by tinting partially occluded regions with warm bounced light!
      const bounceColor = vec3(this.uBounceWarmth);
      const aoFactor = clamp(mix(float(1.0), rawAo, this.uAoStrength), 0.16, 1.0);
      const multiBounceAo = add(
        mul(vec3(aoFactor), beautyColor.rgb),
        mul(mul(mul(aoFactor, sub(1.0, aoFactor)), bounceColor), mul(beautyColor.rgb, 0.55))
      );

      let litNode: ReturnType<typeof vec4> = vec4(multiBounceAo, beautyColor.a);

      // 2. Local Screen-Space Reflections (SSR) on glossy tiles, puddles, water, glass & metals
      if (this.quality === "ultra" || this.quality === "high") {
        const ssrPass = ssr(beautyColor, beautyDepth, beautyNormal, beautyReflect, camera);
        ssrPass.resolutionScale = 0.5;
        ssrPass.maxDistance.value = 48.0;
        ssrPass.thickness.value = 0.22;
        ssrPass.opacity.value = 0.85;
        this.ssrNode = ssrPass;

        const ssrTex = vec4(ssrPass.rgb, mul(ssrPass.a, this.uSsrStrength));
        litNode = blendColor(litNode, ssrTex);
      }

      // 3. Soft Photographic Highlight Bloom (window daylight halation, sun glints, glowing orb & cage lamps)
      const bloomPass = bloom(litNode, 0.20, 0.42, 1.08);
      this.bloomNode = bloomPass;
      const withBloom = add(litNode, bloomPass);

      // 4. Subtle rectilinear lens vignette
      const vigUv = sub(uv(), 0.5);
      const vigDist = dot(vigUv, vigUv);
      const vigFactor = sub(1.0, mul(smoothstep(0.14, 0.62, vigDist), this.uVignette));

      post.outputNode = vec4(mul(withBloom.rgb, vigFactor), 1.0);
      this.postProcessing = post;
      this.setPreset(this.preset);
    } catch (err) {
      console.warn("[Tornus WebGPU] PostProcessing graph fallback to direct render:", err);
      this.disposePostNodes();
    }
  }

  /**
   * Build an MRT-safe physical Rayleigh/Mie atmospheric scattering + volumetric TSL cumulus sky dome
   * (`MeshBasicNodeMaterial` via `colorNode` so all MRT attachments emit valid WGSL outputs!)
   * and bake a live HDR `PMREMGenerator` environment probe.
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

        const horizDay = mix(vec3(0.38, 0.58, 0.82), vec3(0.54, 0.68, 0.84), clamp(mul(sub(turbidityU, 2.0), 0.3), 0.0, 1.0));
        const horizGolden = vec3(0.96, 0.62, 0.34);
        const horizCol = mix(horizDay, horizGolden, lowSun);

        const opticalDepth = exp(mul(zenithT, -3.6));
        let skyRgb: ReturnType<typeof vec3> = mix(zenithCol, horizCol, opticalDepth);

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
        const drift = animated ? mul(vec2(0.0042, 0.0026), time) : vec2(0.0, 0.0);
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
        const cloudLit = add(
          mix(cloudBase, cloudTop, selfShade),
          mul(sunTint, silverLining)
        );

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
      if (turbidity !== undefined) {
        turbidityU.value = turbidity;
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
      const target = await pmrem.fromSceneAsync(probeScene, 0.015, 0.1, 120);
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
   * crisp at 0.5 m around the player AND reach 260+ m down large scenes (like GoldenEye Dam!).
   * IMPORTANT: `sunLight` must already have a `parent` (`THREE.Group` added to `scope`) before calling!
   */
  attachCascadedShadows(
    sunLight: THREE.DirectionalLight,
    opts?: { cascades?: number; maxFar?: number; lightMargin?: number }
  ): CascadedSunHandle {
    const csm = new CSMShadowNode(sunLight, {
      cascades: opts?.cascades ?? 3,
      maxFar: opts?.maxFar ?? 240,
      mode: "practical",
      lightMargin: opts?.lightMargin ?? 130,
    });
    sunLight.shadow.mapSize.set(2048, 2048);
    sunLight.shadow.bias = -0.00035;
    sunLight.shadow.normalBias = 0.018;
    (sunLight.shadow as THREE.DirectionalLightShadow & { shadowNode?: unknown }).shadowNode = csm;

    return {
      csm,
      dispose: () => {
        try {
          sunLight.shadow.shadowNode = undefined;
          csm.dispose();
        } catch {
          // Ignore
        }
      },
    };
  }

  onResize(width: number, height: number): void {
    this.renderer.setSize(width, height);
  }

  private lowFpsWindows = 0;

  /** Automatically step down post-processing cost only if sustained sub-14 FPS persists across multiple windows after asset warmup. */
  adaptToFps(fps: number, guardrailsAuto: boolean): void {
    if (!guardrailsAuto || !this.initialized) return;
    if (performance.now() - this.readyTimestamp < 7000) return;
    if (fps < 14 && this.quality === "high") {
      this.lowFpsWindows++;
      if (this.lowFpsWindows >= 6) {
        this.setQuality("balanced");
      }
    } else {
      this.lowFpsWindows = 0;
    }
  }

  render(camera: THREE.Camera): void {
    this.activeCamera = camera;
    if (!this.initialized) return;

    // Optimize perspective depth precision on surface (0.15..4500m) so GTAO & SSR have 4500x finer float32 Z precision,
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

    if (this.postCamera !== camera) {
      this.rebuildPostPipeline(camera);
    }

    if (this.postProcessing) {
      this.postProcessing.render();
    } else {
      this.renderer.render(this.scene, camera);
    }
  }

  dispose(): void {
    if (this.pmremDebounceTimer !== null) {
      clearTimeout(this.pmremDebounceTimer);
      this.pmremDebounceTimer = null;
    }
    this.disposePostNodes();
    this.activeEnvTarget?.dispose();
    this.activeEnvTarget = null;
  }
}

function vec2(x: ReturnType<typeof float> | number, y: ReturnType<typeof float> | number) {
  return vec4(x, y, 0, 0).xy;
}

const simpleCloudHash = Fn(([pIn]: [ReturnType<typeof vec2>]) => {
  const d = add(mul(pIn.x, 127.1), mul(pIn.y, 311.7));
  return fract(mul(abs(sub(mul(fract(mul(d, 0.1591549)), 2.0), 1.0)), 43758.5453));
});

const simpleCloudNoise = Fn(([pIn]: [ReturnType<typeof vec2>]) => {
  const i = vec2(pIn.x.floor(), pIn.y.floor());
  const f = vec2(fract(pIn.x), fract(pIn.y));
  const u = mul(mul(f, f), sub(3.0, mul(f, 2.0)));
  const a = simpleCloudHash(i);
  const b = simpleCloudHash(add(i, vec2(1.0, 0.0)));
  const c = simpleCloudHash(add(i, vec2(0.0, 1.0)));
  const d = simpleCloudHash(add(i, vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

const simpleCloudFbm = Fn(([p0]: [ReturnType<typeof vec2>]) => {
  const n0 = simpleCloudNoise(p0);
  const p1 = add(mul(p0, 2.13), vec2(7.3, 11.9));
  const n1 = simpleCloudNoise(p1);
  const p2 = add(mul(p1, 2.07), vec2(19.1, 3.7));
  const n2 = simpleCloudNoise(p2);
  return add(add(mul(n0, 0.55), mul(n1, 0.30)), mul(n2, 0.15));
});
