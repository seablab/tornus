import * as THREE from "three";
import { PMREMGenerator, type WebGPURenderer } from "three/webgpu";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import type {
  AssetBundle,
  AssetKind,
  AssetProviderId,
  AssetResolution,
  AssetSearchHit,
  LoadedHdriResult,
  LoadedModelResult,
  LoadHdriOptions,
  LoadModelOptions,
  LoadPbrMaterialOptions,
  TornusAssetBridge,
} from "./types";

function loadTex(
  loader: THREE.TextureLoader,
  url: string,
  opts: {
    srgb?: boolean;
    repeat?: [number, number];
    anisotropy?: number;
  }
): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = opts.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        if (opts.repeat) {
          tex.repeat.set(opts.repeat[0], opts.repeat[1]);
        }
        if (opts.anisotropy) {
          tex.anisotropy = opts.anisotropy;
        }
        tex.needsUpdate = true;
        resolve(tex);
      },
      undefined,
      (err) => reject(err instanceof Error ? err : new Error(`Texture load failed: ${url}`))
    );
  });
}

/**
 * Browser-side Layer-1 Asset Bridge client.
 * Talks to Tornus's same-origin /api/tornus/assets/* endpoints (zero CORS, disk-cached CC0/open assets)
 * and builds ready-to-use PBR materials, PMREM HDRI environments, normalized GLTF models, and 2D image textures.
 */
export function createAssetBridge(
  renderer: WebGPURenderer,
  scene: THREE.Scene
): TornusAssetBridge {
  const bundleCache = new Map<string, Promise<AssetBundle>>();
  const texLoader = new THREE.TextureLoader();
  const rgbeLoader = new HDRLoader();
  const gltfLoader = new GLTFLoader();

  const maxAniso = 8;

  async function search(
    query: string,
    kind: AssetKind = "texture",
    limit = 6,
    opts?: { provider?: AssetProviderId | "auto"; maxPolycount?: number }
  ): Promise<AssetSearchHit[]> {
    if (typeof window !== "undefined" && window.__TORNUS_STANDALONE__) {
      return [];
    }
    const provParam = opts?.provider ? `&provider=${encodeURIComponent(opts.provider)}` : "";
    const polyParam =
      typeof opts?.maxPolycount === "number" && opts.maxPolycount > 0
        ? `&maxPolycount=${encodeURIComponent(String(Math.round(opts.maxPolycount)))}`
        : "";
    const resp = await fetch(
      `/api/tornus/assets/search?q=${encodeURIComponent(query)}&kind=${encodeURIComponent(kind)}&limit=${encodeURIComponent(String(limit))}${provParam}${polyParam}`
    );
    if (!resp.ok) {
      throw new Error(`Asset search failed (${resp.status}): ${await resp.text()}`);
    }
    const data = (await resp.json()) as { hits?: AssetSearchHit[] };
    return Array.isArray(data.hits) ? data.hits : [];
  }

  function resolve(opts: {
    query?: string;
    id?: string;
    kind: AssetKind;
    resolution?: AssetResolution;
    provider?: AssetProviderId | "auto";
    maxPolycount?: number;
  }): Promise<AssetBundle> {
    if (typeof window !== "undefined" && window.__TORNUS_STANDALONE__) {
      const hit = window.__TORNUS_STANDALONE_RESOLVE__?.(opts) ?? null;
      if (hit) return Promise.resolve(hit);
      return Promise.reject(
        new Error(`Standalone asset not embedded: ${opts.id ?? opts.query ?? opts.kind}`)
      );
    }

    const key = `${opts.provider ?? "auto"}:${opts.kind}:${opts.resolution ?? "1k"}:${opts.maxPolycount ?? ""}:${(opts.id ?? "").trim().toLowerCase()}:${(opts.query ?? "").trim().toLowerCase()}`;
    const existing = bundleCache.get(key);
    if (existing) return existing;

    const p = (async () => {
      const resp = await fetch("/api/tornus/assets/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(opts),
      });
      if (!resp.ok) {
        bundleCache.delete(key);
        throw new Error(`Asset resolve failed (${resp.status}): ${await resp.text()}`);
      }
      return (await resp.json()) as AssetBundle;
    })();

    bundleCache.set(key, p);
    return p;
  }

  function resolveQueryOrId(
    queryOrId: string,
    kind: AssetKind,
    resolution?: AssetResolution,
    provider?: AssetProviderId | "auto",
    maxPolycount?: number
  ): Promise<AssetBundle> {
    const clean = queryOrId.trim();
    const looksLikeExactId =
      clean.startsWith("https://") ||
      /^[a-f0-9]{32}$/i.test(clean) ||
      /^#?(?:effects\/)?PW_\d{3}(?:[_:-]effect)?$/i.test(clean) ||
      (/^[a-z0-9][a-z0-9_-]{1,80}$/i.test(clean) && !clean.includes(" "));
    return resolve(
      looksLikeExactId
        ? { id: clean, kind, resolution, provider, maxPolycount }
        : { query: clean, kind, resolution, provider, maxPolycount }
    );
  }

  async function loadPBRMaterial(
    queryOrId: string,
    opts?: LoadPbrMaterialOptions
  ): Promise<THREE.MeshStandardMaterial> {
    const rep = opts?.repeat;
    const repeat: [number, number] = Array.isArray(rep)
      ? [rep[0], rep[1]]
      : typeof rep === "number"
        ? [rep, rep]
        : [1, 1];
    const resolution: AssetResolution = opts?.resolution ?? "1k";

    try {
      const bundle = await resolveQueryOrId(queryOrId, "texture", resolution, opts?.provider);

      const [map, normalMap, roughnessMap, aoMap, metalnessMap] = await Promise.all([
        bundle.urls.diffuse
          ? loadTex(texLoader, bundle.urls.diffuse, { srgb: true, repeat, anisotropy: maxAniso }).catch(() => null)
          : Promise.resolve(null),
        bundle.urls.normal
          ? loadTex(texLoader, bundle.urls.normal, { srgb: false, repeat, anisotropy: maxAniso }).catch(() => null)
          : Promise.resolve(null),
        bundle.urls.roughness
          ? loadTex(texLoader, bundle.urls.roughness, { srgb: false, repeat, anisotropy: maxAniso }).catch(() => null)
          : Promise.resolve(null),
        bundle.urls.ao
          ? loadTex(texLoader, bundle.urls.ao, { srgb: false, repeat, anisotropy: maxAniso }).catch(() => null)
          : Promise.resolve(null),
        bundle.urls.metalness
          ? loadTex(texLoader, bundle.urls.metalness, { srgb: false, repeat, anisotropy: maxAniso }).catch(() => null)
          : Promise.resolve(null),
      ]);

      if (aoMap && "channel" in aoMap) {
        (aoMap as THREE.Texture & { channel: number }).channel = 0;
      }

      const normalScale = opts?.normalScale ?? 1.0;
      const defaultAoIntensity = bundle.provider === "paintedworlds" ? 0.28 : 0.65;
      const matParams: THREE.MeshStandardMaterialParameters = {
        color: opts?.color ?? 0xffffff,
        normalScale: new THREE.Vector2(normalScale, normalScale),
        roughness: opts?.roughness ?? (roughnessMap ? 1.0 : 0.78),
        aoMapIntensity: opts?.aoMapIntensity ?? defaultAoIntensity,
        metalness: opts?.metalness ?? (metalnessMap ? 1.0 : 0.05),
        envMapIntensity: opts?.envMapIntensity ?? 1.0,
      };
      if (map) matParams.map = map;
      if (normalMap) matParams.normalMap = normalMap;
      if (roughnessMap) matParams.roughnessMap = roughnessMap;
      if (aoMap) matParams.aoMap = aoMap;
      if (metalnessMap) matParams.metalnessMap = metalnessMap;
      const mat = new THREE.MeshStandardMaterial(matParams);
      mat.userData.tornusAsset = {
        id: bundle.id,
        name: bundle.name,
        attribution: bundle.attribution,
        license: bundle.license,
      };
      return mat;
    } catch (err) {
      if (typeof window === "undefined" || !window.__TORNUS_STANDALONE__) {
        console.warn(`[Tornus AssetBridge] PBR fallback for "${queryOrId}":`, err);
      }
      return new THREE.MeshStandardMaterial({
        color: opts?.fallbackColor ?? opts?.color ?? "#b8b0a2",
        roughness: opts?.roughness ?? 0.78,
        metalness: opts?.metalness ?? 0.08,
      });
    }
  }

  async function loadHDRI(
    queryOrId: string,
    opts?: LoadHdriOptions
  ): Promise<LoadedHdriResult> {
    const bundle = await resolveQueryOrId(queryOrId, "hdri", opts?.resolution ?? "1k");
    if (!bundle.urls.hdri) {
      throw new Error(`HDRI bundle "${bundle.id}" missing .hdr URL.`);
    }

    const hdrTexture = await new Promise<THREE.DataTexture>((resolveTex, rejectTex) => {
      rgbeLoader.load(
        bundle.urls.hdri!,
        (tex) => resolveTex(tex),
        undefined,
        (err) => rejectTex(err instanceof Error ? err : new Error(`HDRI load failed: ${bundle.urls.hdri}`))
      );
    });
    hdrTexture.mapping = THREE.EquirectangularReflectionMapping;

    await renderer.init();
    const pmrem = new PMREMGenerator(renderer);
    const envTarget = pmrem.fromEquirectangular(hdrTexture);
    pmrem.dispose();
    const envMap = envTarget.texture;

    const prevEnv = scene.environment;
    const prevBg = scene.background;
    const prevBlur = scene.backgroundBlurriness;
    const prevBgIntensity = scene.backgroundIntensity;
    const prevCustomHdri = scene.userData?.__tornusCustomHdriBg;
    const skyDome = scene.getObjectByName("starter_sky_dome");
    const prevSkyVisible = skyDome ? skyDome.visible : undefined;

    const setEnv = opts?.setEnvironment !== false;
    const setBg = Boolean(opts?.setBackground);
    if (setEnv) {
      scene.environment = envMap;
    }
    if (setBg) {
      scene.userData.__tornusCustomHdriBg = true;
      if (skyDome) skyDome.visible = false;
      scene.background = hdrTexture;
      if (typeof opts?.backgroundBlurriness === "number") {
        scene.backgroundBlurriness = opts.backgroundBlurriness;
      }
      if (typeof opts?.backgroundIntensity === "number") {
        scene.backgroundIntensity = opts.backgroundIntensity;
      }
    }

    let disposed = false;
    return {
      envMap,
      texture: hdrTexture,
      asset: bundle,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        if (setEnv && scene.environment === envMap) {
          scene.environment = prevEnv;
        }
        if (setBg && scene.background === hdrTexture) {
          scene.userData.__tornusCustomHdriBg = prevCustomHdri;
          if (skyDome && prevSkyVisible !== undefined) skyDome.visible = prevSkyVisible;
          scene.background = prevBg;
          scene.backgroundBlurriness = prevBlur;
          scene.backgroundIntensity = prevBgIntensity;
        }
        envTarget.dispose();
        hdrTexture.dispose();
      },
    };
  }

  async function loadModel(
    queryOrId: string,
    opts?: LoadModelOptions
  ): Promise<LoadedModelResult> {
    const bundle = await resolveQueryOrId(
      queryOrId,
      "model",
      opts?.resolution ?? "1k",
      opts?.provider ?? "auto",
      opts?.maxPolycount
    );
    if (!bundle.urls.gltf) {
      throw new Error(`Model bundle "${bundle.id}" missing .gltf URL.`);
    }

    const gltf = await new Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>(
      (resolveGltf, rejectGltf) => {
        gltfLoader.load(
          bundle.urls.gltf!,
          (res) => resolveGltf({ scene: res.scene, animations: res.animations ?? [] }),
          undefined,
          (err) => rejectGltf(err instanceof Error ? err : new Error(`GLTF load failed: ${bundle.urls.gltf}`))
        );
      }
    );

    const wrapper = new THREE.Group();
    wrapper.name = `asset_model_${bundle.id}`;
    const rawScene = gltf.scene;

    const castShadow = opts?.castShadow !== false;
    const receiveShadow = opts?.receiveShadow !== false;
    rawScene.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.castShadow = castShadow;
        mesh.receiveShadow = receiveShadow;
      }
    });

    // Normalize scale & align base flush at y=0 so real-world models never spawn giant, tiny, or floating!
    rawScene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(rawScene);
    const rawSize = new THREE.Vector3();
    const rawCenter = new THREE.Vector3();
    box.getSize(rawSize);
    box.getCenter(rawCenter);

    let scaleFactor = 1;
    if (typeof opts?.targetHeight === "number" && opts.targetHeight > 0 && rawSize.y > 1e-4) {
      scaleFactor = opts.targetHeight / rawSize.y;
    } else if (typeof opts?.maxDimension === "number" && opts.maxDimension > 0) {
      const maxDim = Math.max(rawSize.x, rawSize.y, rawSize.z);
      if (maxDim > 1e-4) scaleFactor = opts.maxDimension / maxDim;
    }

    rawScene.scale.multiplyScalar(scaleFactor);
    rawScene.updateMatrixWorld(true);
    const scaledBox = new THREE.Box3().setFromObject(rawScene);
    const scaledCenter = new THREE.Vector3();
    const scaledSize = new THREE.Vector3();
    scaledBox.getCenter(scaledCenter);
    scaledBox.getSize(scaledSize);

    if (opts?.centerXZ !== false) {
      rawScene.position.x -= scaledCenter.x;
      rawScene.position.z -= scaledCenter.z;
    }
    if (opts?.groundBase !== false) {
      rawScene.position.y -= scaledBox.min.y;
    }

    wrapper.add(rawScene);
    wrapper.userData.source = "gltf";
    wrapper.userData.objectClass = "tier2_scanned_model";
    wrapper.userData.tornusAsset = {
      id: bundle.id,
      name: bundle.name,
      provider: bundle.provider,
      attribution: bundle.attribution,
      license: bundle.license,
    };

    return {
      group: wrapper,
      animations: gltf.animations,
      size: scaledSize,
      asset: bundle,
    };
  }

  async function loadImageTexture(
    queryOrId: string,
    opts?: { repeat?: number | [number, number] }
  ): Promise<{ texture: THREE.Texture; asset: AssetBundle }> {
    const bundle = await resolveQueryOrId(queryOrId, "image");
    if (!bundle.urls.image) {
      throw new Error(`Image bundle "${bundle.id}" missing image URL.`);
    }
    const rep = opts?.repeat;
    const repeat: [number, number] = Array.isArray(rep)
      ? [rep[0], rep[1]]
      : typeof rep === "number"
        ? [rep, rep]
        : [1, 1];
    const texture = await loadTex(texLoader, bundle.urls.image, {
      srgb: true,
      repeat,
      anisotropy: maxAniso,
    });
    return { texture, asset: bundle };
  }

  return {
    search,
    resolve,
    loadPBRMaterial,
    loadHDRI,
    loadModel,
    loadImageTexture,
  };
}
