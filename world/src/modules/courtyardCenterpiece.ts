import * as THREE from "three";
import { MeshPhysicalNodeMaterial } from "three/webgpu";
import type { ModuleScope, TornusRuntime, WorldModule } from "../runtime/types";

let outerRing: THREE.Mesh | null = null;
let middleRing: THREE.Mesh | null = null;
let innerRing: THREE.Mesh | null = null;
let coreOrb: THREE.Mesh | null = null;
let coreLight: THREE.PointLight | null = null;

export const courtyardCenterpieceModule: WorldModule = {
  name: "courtyardCenterpiece",
  order: 20,

  mount(runtime: TornusRuntime, scope: ModuleScope) {
    const group = new THREE.Group();
    group.name = "tornus_lathe_monument";

    let disposed = false;
    scope.onCleanup(() => {
      disposed = true;
    });

    // Carved travertine pedestal & basin coping (horizontal ashlar courses on vertical basin walls!)
    const travertineMat = runtime.materials.createDressedStoneMaterial({
      baseColor: "#dfd5c3",
      mortarColor: "#a29785",
      radialCourtyard: false,
      blockSize: [0.92, 0.26],
      polish: 0.48,
      weathering: 0.24,
    });

    // Handmade glazed emerald-teal herringbone zellige ceramic lining inside the reflecting basin
    // ("Fatte a mano" 2D SDF bevels + per-tile angle wobble + clearcoat glaze!)
    const zelligeTileMat = runtime.materials.createSdfTileMaterial({
      baseColor: "#165943",
      groutColor: "#cfc6b5",
      pattern: "herringbone",
      surface: "glossy",
      density: 7.2,
      groutWidth: 0.042,
      handmade: 0.76,
      worldSpace: true,
    });

    // Crystal-clear refractive reflecting basin water (viewportSharedTexture bed refraction + Beer-Lambert depth + TSL caustics!)
    const basinWaterMat = runtime.materials.createPhysicalWaterMaterial({
      deepColor: "#0e3b38",
      shallowColor: "#246c63",
      waveScale: 2.2,
      waveStrength: 0.055,
      roughness: 0.025,
      absorptionDepth: 1.65,
      refractionStrength: 0.022,
      causticsIntensity: 0.72,
      foamStrength: 0.12,
    });

    const unregisterBasinWater = runtime.graphics.registerWaterVolume({
      id: "courtyard_reflecting_basin",
      level: 0.54,
      bounds: { centerX: 0, centerZ: 0, radius: 2.74 },
      deepColor: "#0e3b38",
      shallowColor: "#246c63",
      clarityMeters: 4.5,
    });
    scope.onCleanup(unregisterBasinWater);

    // Precision-machined antique brushed brass & blued bronze astrolabe gimbals
    const antiqueBrassMat = new MeshPhysicalNodeMaterial({
      color: new THREE.Color("#d9a952"),
      roughness: 0.19,
      metalness: 0.94,
      clearcoat: 0.38,
      clearcoatRoughness: 0.14,
      envMapIntensity: 1.35,
    });
    const darkBronzeMat = new MeshPhysicalNodeMaterial({
      color: new THREE.Color("#5a4631"),
      roughness: 0.32,
      metalness: 0.88,
      clearcoat: 0.25,
    });

    // Physical refractive/iridescent luminous core sphere
    const orbMat = new MeshPhysicalNodeMaterial({
      color: new THREE.Color("#7cc8ff"),
      emissive: new THREE.Color("#2980d9"),
      emissiveIntensity: 1.45,
      roughness: 0.06,
      metalness: 0.12,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      ior: 1.58,
    });

    // 1. Stepped Octagonal Reflecting Pool & Zellige-Tiled Basin (vertical step riser avoids diagonal UV distortion)
    const baseStep = new THREE.Mesh(new THREE.CylinderGeometry(3.38, 3.42, 0.20, 8), travertineMat);
    baseStep.position.y = 0.11;
    baseStep.receiveShadow = true;
    baseStep.castShadow = true;

    // Outer octagonal basin walls (4 carved travertine rim segments via hollow cylinder/ring)
    const basinFloor = new THREE.Mesh(new THREE.CylinderGeometry(2.82, 2.82, 0.08, 8), zelligeTileMat);
    basinFloor.position.y = 0.24;
    basinFloor.receiveShadow = true;

    const basinRimGroup = new THREE.Group();
    for (let side = 0; side < 8; side++) {
      const a = (side / 8) * Math.PI * 2 + Math.PI / 8;
      const rWall = 2.88;
      const sideLen = 2 * rWall * Math.tan(Math.PI / 8) + 0.22;

      const outerWall = new THREE.Mesh(new THREE.BoxGeometry(sideLen, 0.44, 0.32), travertineMat);
      outerWall.position.set(Math.cos(a) * rWall, 0.42, Math.sin(a) * rWall);
      outerWall.rotation.y = -a + Math.PI / 2;
      outerWall.castShadow = true;
      outerWall.receiveShadow = true;

      const innerTileLiner = new THREE.Mesh(new THREE.BoxGeometry(sideLen - 0.14, 0.38, 0.06), zelligeTileMat);
      innerTileLiner.position.set(Math.cos(a) * (rWall - 0.16), 0.40, Math.sin(a) * (rWall - 0.16));
      innerTileLiner.rotation.y = -a + Math.PI / 2;
      innerTileLiner.receiveShadow = true;

      const copingCap = new THREE.Mesh(new THREE.BoxGeometry(sideLen + 0.08, 0.09, 0.42), travertineMat);
      copingCap.position.set(Math.cos(a) * rWall, 0.66, Math.sin(a) * rWall);
      copingCap.rotation.y = -a + Math.PI / 2;
      copingCap.castShadow = true;
      copingCap.receiveShadow = true;

      basinRimGroup.add(outerWall, innerTileLiner, copingCap);
    }

    const waterDiscGeo = new THREE.CircleGeometry(2.74, 48);
    waterDiscGeo.rotateX(-Math.PI / 2);
    const waterDisc = new THREE.Mesh(waterDiscGeo, basinWaterMat);
    waterDisc.position.y = 0.54;
    waterDisc.receiveShadow = true;

    // 2. Central Carved Astrolabe Plinth Rising from the Reflecting Pool
    const plinthBase = new THREE.Mesh(new THREE.CylinderGeometry(0.98, 1.16, 0.72, 16), travertineMat);
    plinthBase.position.y = 0.58;
    plinthBase.castShadow = true;
    plinthBase.receiveShadow = true;

    const tileCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.84, 0.88, 0.34, 16), zelligeTileMat);
    tileCollar.position.y = 1.08;
    tileCollar.castShadow = true;
    tileCollar.receiveShadow = true;

    const bronzeCradle = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.86, 0.18, 24), darkBronzeMat);
    bronzeCradle.position.y = 1.32;
    bronzeCradle.castShadow = true;

    // 3. Triple Precision Brass & Bronze Astrolabe Gimbal Rings + Luminous Core
    outerRing = new THREE.Mesh(new THREE.TorusGeometry(1.06, 0.048, 20, 72), antiqueBrassMat);
    outerRing.position.y = 2.55;
    outerRing.castShadow = true;

    middleRing = new THREE.Mesh(new THREE.TorusGeometry(0.82, 0.038, 18, 64), darkBronzeMat);
    middleRing.position.y = 2.55;
    middleRing.castShadow = true;

    innerRing = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.032, 16, 56), antiqueBrassMat);
    innerRing.position.y = 2.55;
    innerRing.castShadow = true;

    coreOrb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.27, 4), orbMat);
    coreOrb.position.y = 2.55;
    coreOrb.castShadow = true;

    coreLight = new THREE.PointLight("#6cc4ff", 3.2, 9.5, 2);
    coreLight.position.set(0, 2.55, 0);

    group.add(
      baseStep,
      basinFloor,
      basinRimGroup,
      waterDisc,
      plinthBase,
      tileCollar,
      bronzeCradle,
      outerRing,
      middleRing,
      innerRing,
      coreOrb,
      coreLight
    );
    scope.addObject(group);

    void (async () => {
      const stonePbr = await runtime.assets.loadPBRMaterial("sandstone_cracks", { resolution: "1k" }).catch(() => null);
      if (disposed || !stonePbr || (!stonePbr.map && !stonePbr.normalMap)) return;
      const upgradedTrav = runtime.materials.createDressedStoneMaterial({
        baseColor: "#dfd5c3",
        mortarColor: "#a29785",
        radialCourtyard: false,
        blockSize: [0.92, 0.26],
        polish: 0.50,
        weathering: 0.24,
        albedoMap: stonePbr.map,
        normalMap: stonePbr.normalMap,
        textureScale: 0.42,
      });
      group.traverse((n) => {
        const m = n as THREE.Mesh;
        if (m.isMesh && m.material === travertineMat) m.material = upgradedTrav;
      });
      travertineMat.dispose();
    })();

    // Register monument basin & plinth into 3D SDF volume for crisp courtyard contact AO
    scope.addSdfShape([
      { kind: "cylinder", center: [0, 0.35, 0], radius: 3.1, halfHeight: 0.35, warmth: 0.52 },
      { kind: "cylinder", center: [0, 0.85, 0], radius: 1.05, halfHeight: 0.65, warmth: 0.58 },
    ]);

    scope.onClickObject(coreOrb, () => {
      runtime.audio.playChime(["C5", "E5", "G5", "C6"]);
      runtime.emitEvent("monument_pulsed", "Player activated the central Tornus astrolabe.", coreOrb!.position);
    });
  },

  update(_dt: number, elapsed: number) {
    if (outerRing) {
      outerRing.rotation.y = elapsed * 0.38;
      outerRing.rotation.x = Math.sin(elapsed * 0.29) * 0.32;
    }
    if (middleRing) {
      middleRing.rotation.y = -elapsed * 0.52;
      middleRing.rotation.z = Math.cos(elapsed * 0.34) * 0.48;
    }
    if (innerRing) {
      innerRing.rotation.x = elapsed * 0.68;
      innerRing.rotation.z = elapsed * 0.41;
    }
    if (coreOrb) {
      const bobY = 2.55 + Math.sin(elapsed * 1.7) * 0.07;
      coreOrb.rotation.y = -elapsed * 0.85;
      coreOrb.position.y = bobY;
      if (coreLight) {
        coreLight.position.y = bobY;
        coreLight.intensity = 2.9 + Math.sin(elapsed * 2.4) * 0.45;
      }
    }
  },
};

export default courtyardCenterpieceModule;
