import * as THREE from "three";
import { MeshPhysicalNodeMaterial } from "three/webgpu";
import * as CANNON from "cannon-es";
import type { CascadedSunHandle } from "../graphics";
import type { SdfPrimitiveSpec } from "../sdfField";
import type { HumanoidHandle, ModuleScope, TornusRuntime, WorldModule } from "../types";
import { createHazardStripeTexture } from "../builders";

const CREST_HALF_WIDTH = 7.4;
const CREST_LENGTH = 220;
const RESERVOIR_LEVEL = -26;
const VALLEY_FLOOR = -52;

const BUNKER_START_X = 104;
const BUNKER_END_X = 148;
const BUNKER_MID_X = (BUNKER_START_X + BUNKER_END_X) * 0.5;
const BUNKER_SPAN = BUNKER_END_X - BUNKER_START_X;
const BUNKER_OUTER_Z = 8.2;
const BUNKER_WALL_H = 5.8;
const EXFIL_X = -96;

function damTerrainHeight(x: number, z: number): number {
  // Inside eastern bunker facility (x = 103..149, |z| <= 8.4)
  if (x >= BUNKER_START_X - 2 && x <= BUNKER_END_X + 2 && Math.abs(z) <= BUNKER_OUTER_Z + 0.5) {
    return 0;
  }
  if (Math.abs(z) <= CREST_HALF_WIDTH) return 0;
  if (z < -CREST_HALF_WIDTH) {
    return Math.max(RESERVOIR_LEVEL, (z + CREST_HALF_WIDTH) * 2.3);
  }
  return Math.max(VALLEY_FLOOR, -(z - CREST_HALF_WIDTH) * 1.65);
}

/** Displaced multi-octave alpine gorge canyon walls below crest horizon (blends cleanly into the real Poly Haven alpine HDRI peaks!). */
function createAlpineGorgeGeometry(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(780, 680, 128, 112);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;

  const noise = (x: number, z: number) =>
    Math.sin(x * 0.015 + 0.6) * Math.cos(z * 0.014 - 0.3) * 0.52 +
    Math.sin(x * 0.036 - z * 0.033 + 1.9) * 0.28 +
    Math.cos(x * 0.078 + z * 0.071) * 0.14 +
    Math.sin(x * 0.15 - z * 0.14) * 0.06;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);

    // Sculpted rocky gorge abutments rising gently around the dam flanks while letting real HDRI mountains crown the sky!
    const gorgeWallLeft = THREE.MathUtils.smoothstep(-x, 102, 260);
    const gorgeWallRight = THREE.MathUtils.smoothstep(x, 146, 290);
    const farValley = THREE.MathUtils.smoothstep(z, 175, 330) * 0.65;
    const rimEnvelope = Math.min(1.05, gorgeWallLeft + gorgeWallRight + farValley);

    const roll = 0.5 + 0.5 * noise(x, z);
    const ridge = Math.pow(roll, 1.35) * 34;

    // Deep gorge walls & valley floor below the dam crest (crowning horizon above y = -1m uses the real photographed Poly Haven alpine HDRI peaks!)
    const baseChannelY = z >= 0 ? VALLEY_FLOOR : RESERVOIR_LEVEL - 14;
    let h = Math.min(-1.2, baseChannelY + rimEnvelope * (28 + ridge * 0.65));

    // Carve open submerged alpine reservoir basin behind the upstream dam face so reservoir water (-26m) has real 8..16m depth!
    if (z < -CREST_HALF_WIDTH) {
      const basinDepthMask =
        THREE.MathUtils.smoothstep(-z, CREST_HALF_WIDTH + 1.5, CREST_HALF_WIDTH + 16) *
        (1 - THREE.MathUtils.smoothstep(Math.abs(x - 10), 115, 225)) *
        (1 - THREE.MathUtils.smoothstep(-z, 210, 325));
      h = THREE.MathUtils.lerp(h, RESERVOIR_LEVEL - 13.5 + roll * 3.2, basinDepthMask);
    }

    // Keep dam crest, downstream face, and eastern bunker completely clear of terrain
    const clearDamZone =
      (1 - THREE.MathUtils.smoothstep(Math.abs(z), CREST_HALF_WIDTH + 6, CREST_HALF_WIDTH + 32)) *
      (1 - THREE.MathUtils.smoothstep(Math.abs(x - 22), 132, 165));
    h = THREE.MathUtils.lerp(h, Math.min(h, RESERVOIR_LEVEL - 6), clearDamZone);

    pos.setY(i, h);
  }
  geo.computeVertexNormals();
  return geo;
}

interface PatrolGuard {
  rig: HumanoidHandle;
  path: THREE.Vector3[];
  index: number;
  speed: number;
  suspicion: number;
  state: "patrol" | "alert";
  phase: number;
}

interface CoverSpot {
  position: THREE.Vector3;
  radius: number;
}

interface SecurityCamera {
  pivot: THREE.Group;
  lens: THREE.Mesh;
  cone: THREE.Mesh;
  ledMat: THREE.MeshStandardMaterial;
  baseYaw: number;
  phase: number;
  disabled: boolean;
}

function segmentBlockedByCover(a: THREE.Vector3, b: THREE.Vector3, covers: CoverSpot[]): boolean {
  const segX = b.x - a.x;
  const segZ = b.z - a.z;
  const lenSq = segX * segX + segZ * segZ;
  if (lenSq < 1e-4) return false;
  for (const c of covers) {
    const cx = c.position.x - a.x;
    const cz = c.position.z - a.z;
    const t = THREE.MathUtils.clamp((cx * segX + cz * segZ) / lenSq, 0, 1);
    if (t <= 0.02 || t >= 0.98) continue;
    const px = a.x + segX * t;
    const pz = a.z + segZ * t;
    if (Math.hypot(px - c.position.x, pz - c.position.z) < c.radius) return true;
  }
  return false;
}

export const goldeneyeDamScenarioModule: WorldModule = {
  name: "goldeneyeDam",
  order: 15,

  mount(runtime: TornusRuntime, scope: ModuleScope) {
    let alive = true;
    let csmHandle: CascadedSunHandle | null = null;
    const humanoids: HumanoidHandle[] = [];

    scope.onCleanup(() => {
      alive = false;
      csmHandle?.dispose();
      for (const h of humanoids) h.dispose();
    });

    // Replace starter courtyard cleanly (100% reversible on Scenario switch or Undo!)
    scope.replaceStarterScene({
      hideCourtyard: true,
      hideMeadow: true,
      hideSky: true,
      spawn: [-78, 1.75, -1.2],
      lookAt: [38, 2.4, 0.4],
      walkRadius: 240,
      getTerrainHeight: damTerrainHeight,
    });

    runtime.graphics.setPreset("outdoor-overcast");
    const prevFog = runtime.scene.fog;
    runtime.scene.fog = new THREE.FogExp2("#95a3b0", 0.0021);
    scope.onCleanup(() => {
      runtime.scene.fog = prevFog;
      runtime.graphics.setPreset("outdoor-golden");
    });

    // 3D SDF bounds covering crest + checkpoint + concrete bunker facility
    scope.setSdfVolumeBounds({
      min: [-105, -6, -22],
      max: [154, 22, 22],
    });
    const sdfShapes: SdfPrimitiveSpec[] = [];

    // Register analytical 3D SDF interior portal zone for the eastern concrete bunker (x = 104..148)
    // Blocks outdoor sky light through the solid concrete roof while projecting cool overcast daylight through the west blast doorway!
    scope.addInteriorZone({
      id: "arkhangelsk_dam_bunker",
      min: [BUNKER_START_X + 0.25, 0.0, -BUNKER_OUTER_Z + 0.25],
      max: [BUNKER_END_X - 0.25, BUNKER_WALL_H - 0.15, BUNKER_OUTER_Z - 0.25],
      portalCenter: [BUNKER_START_X, 2.0, 0.0],
      portalHalf: [0.6, 2.0, 2.0],
      portalNormal: [1, 0, 0],
    });

    // =========================================================================
    // 1. OVERCAST ALPINE LIGHTING & 3-CASCADE WEBGPU SHADOWS (280m REACH!)
    // =========================================================================
    const lightGroup = new THREE.Group();
    lightGroup.name = "dam_lighting_rig";
    scope.addObject(lightGroup);

    const sun = new THREE.DirectionalLight("#e9eff7", 2.95);
    sun.position.set(62, 78, -68);
    sun.castShadow = true;
    lightGroup.add(sun);
    lightGroup.add(sun.target);
    sun.target.position.set(16, 0, 0);

    try {
      csmHandle = runtime.graphics.attachCascadedShadows(sun, {
        cascades: 3,
        maxFar: 270,
        lightMargin: 150,
      });
    } catch {
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.camera.near = 5;
      sun.shadow.camera.far = 320;
      sun.shadow.camera.left = -140;
      sun.shadow.camera.right = 140;
      sun.shadow.camera.top = 140;
      sun.shadow.camera.bottom = -140;
      sun.shadow.bias = -0.0004;
    }

    const alpineFill = new THREE.HemisphereLight("#c4d3e3", "#4c5358", 0.36);
    alpineFill.position.set(0, 60, 0);
    lightGroup.add(alpineFill);

    // =========================================================================
    // 2. SHARED TSL PROCEDURAL SDF & STOCHASTIC MATERIALS (MINIMAL PIPELINES!)
    // =========================================================================
    // Roadway concrete/tarmac with standing rain puddles (roughness 0.035 -> real SSR reflections of towers & red beacons!)
    let deckConcreteMat = runtime.materials.createPouredConcreteMaterial({
      baseColor: "#7c7e7c",
      panelSize: [3.6, 2.4],
      weathering: 0.62,
      puddles: 0.56,
    });

    // Vertical brutalist poured concrete (2.6m x 1.3m shuttering boards, tie-rod dimples, rain runoff streaks)
    let wallConcreteMat = runtime.materials.createPouredConcreteMaterial({
      baseColor: "#92928b",
      panelSize: [2.6, 1.3],
      weathering: 0.58,
      puddles: 0.0,
    });

    // Weathered Soviet industrial painted/rusted steel
    const darkSteelMat = new MeshPhysicalNodeMaterial({
      color: new THREE.Color("#3b4348"),
      roughness: 0.42,
      metalness: 0.84,
      clearcoat: 0.18,
      clearcoatRoughness: 0.35,
    });
    let rustedSteelMat: THREE.Material = new MeshPhysicalNodeMaterial({
      color: new THREE.Color("#6b4a37"),
      roughness: 0.58,
      metalness: 0.72,
    });
    const hazardMat = new THREE.MeshStandardMaterial({
      map: createHazardStripeTexture({ primary: "#a62c22", secondary: "#c8c6be", stripes: 8, repeat: 2 }),
      roughness: 0.62,
      metalness: 0.15,
    });
    const boothGlassMat = new MeshPhysicalNodeMaterial({
      color: new THREE.Color("#14222b"),
      roughness: 0.05,
      metalness: 0.1,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      transparent: true,
      opacity: 0.76,
    });

    // Industrial glazed olive-slate 2D SDF subway ceramic tile dado inside the concrete bunker!
    const bunkerTileDadoMat = runtime.materials.createSdfTileMaterial({
      baseColor: "#263b34",
      groutColor: "#787a74",
      pattern: "subway",
      surface: "glossy",
      density: 6.0,
      groutWidth: 0.045,
      handmade: 0.52,
      worldSpace: true,
    });

    const deckMeshes: THREE.Mesh[] = [];
    const wallMeshes: THREE.Mesh[] = [];
    const rustMeshes: THREE.Mesh[] = [];

    // =========================================================================
    // 3. MONUMENTAL BRUTALIST DAM SUPERSTRUCTURE & SPILLWAY INTAKE TOWERS
    // =========================================================================
    const damGroup = new THREE.Group();
    damGroup.name = "dam_superstructure";

    const addConcreteWall = (w: number, h: number, d: number, x: number, y: number, z: number, rx = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallConcreteMat);
      m.position.set(x, y, z);
      if (rx !== 0) m.rotation.x = rx;
      m.castShadow = true;
      m.receiveShadow = true;
      damGroup.add(m);
      wallMeshes.push(m);
      return m;
    };

    // Core gravity dam wall & battered downstream face (kept strictly below y = -0.6m and west of bunker x = 103 so it never pokes through deck!)
    addConcreteWall(CREST_LENGTH - 6, 62, CREST_HALF_WIDTH * 2, -4, -31.5, 0);
    addConcreteWall(CREST_LENGTH - 14, 68, 7.5, -6, -36.2, 13.6, -0.18);
    for (let i = 0; i < 10; i++) {
      addConcreteWall(2.8, 50, 5.0, -92 + i * 20, -26.5, 11.4, -0.12);
    }

    // Wet poured-concrete & worn asphalt roadway deck (receives puddles + SSR!)
    const crestDeck = new THREE.Mesh(
      new THREE.BoxGeometry(CREST_LENGTH + 20, 0.5, CREST_HALF_WIDTH * 2 + 1.0),
      deckConcreteMat
    );
    crestDeck.position.set(10, -0.25, 0);
    crestDeck.receiveShadow = true;
    damGroup.add(crestDeck);
    deckMeshes.push(crestDeck);

    // Raised concrete wheel kerbs, parapet walls & caged sodium bulkhead lamps along both edges
    const sodiumLampMat = new THREE.MeshStandardMaterial({
      color: "#ffe2a8",
      emissive: "#ff9d3b",
      emissiveIntensity: 3.2,
      roughness: 0.25,
    });

    for (const side of [-1, 1]) {
      const zParapet = side * (CREST_HALF_WIDTH - 0.32);
      const zKerb = side * (CREST_HALF_WIDTH - 1.05);

      // Raised kerbstone (creates crisp SDF + GTAO gutter crease along wet roadway!)
      addConcreteWall(CREST_LENGTH, 0.18, 0.85, 0, 0.09, zKerb);
      // Brutalist parapet wall (broken at central bungee platform z = +7.1, x = -12..-4)
      addConcreteWall(CREST_LENGTH, 1.02, 0.62, 0, 0.51, zParapet);

      sdfShapes.push({
        kind: "box",
        center: [0, 0.55, zParapet],
        halfSize: [110, 0.55, 0.5],
        warmth: 0.45,
      });

      // Caged amber sodium bulkhead fixtures every 28m casting warm pools onto wet puddles
      for (let lx = -76; lx <= 88; lx += 28) {
        const cage = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.22, 0.20), darkSteelMat);
        cage.position.set(lx, 0.82, zParapet - side * 0.34);
        const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.12, 0.12), sodiumLampMat);
        bulb.position.set(lx, 0.82, zParapet - side * 0.38);
        damGroup.add(cage, bulb);
      }
    }

    // 3 Iconic GoldenEye Brutalist Concrete Spillway / Intake Towers along the Reservoir Side (z = -9.8)
    for (const tx of [-46, -2, 54]) {
      const intakeTower = new THREE.Group();
      intakeTower.name = `dam_spillway_tower_${tx}`;
      intakeTower.position.set(tx, 0, -9.8);

      const core = new THREE.Mesh(new THREE.BoxGeometry(7.6, 44, 6.4), wallConcreteMat);
      core.position.y = -5.5;
      core.castShadow = true;
      core.receiveShadow = true;
      wallMeshes.push(core);

      const upperHouse = new THREE.Mesh(new THREE.BoxGeometry(8.8, 6.4, 7.6), wallConcreteMat);
      upperHouse.position.y = 18.2;
      upperHouse.castShadow = true;
      upperHouse.receiveShadow = true;
      wallMeshes.push(upperHouse);

      const roofOverhang = new THREE.Mesh(new THREE.BoxGeometry(9.8, 0.65, 8.6), wallConcreteMat);
      roofOverhang.position.y = 21.6;
      roofOverhang.castShadow = true;
      wallMeshes.push(roofOverhang);

      // Slit observation windows & vertical concrete pilasters
      const windowBand = new THREE.Mesh(new THREE.BoxGeometry(7.4, 1.35, 7.75), boothGlassMat);
      windowBand.position.y = 18.8;

      const bridgeDeck = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.45, 5.2), deckConcreteMat);
      bridgeDeck.position.set(0, 0.02, 3.6);
      bridgeDeck.receiveShadow = true;
      deckMeshes.push(bridgeDeck);

      // Red aviation obstruction beacon atop each intake tower
      const redBeacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 10, 8),
        new THREE.MeshStandardMaterial({
          color: "#ff2a1a",
          emissive: "#ff1e10",
          emissiveIntensity: 3.4,
        })
      );
      redBeacon.position.set(0, 22.25, 0);

      intakeTower.add(core, upperHouse, roofOverhang, windowBand, bridgeDeck, redBeacon);
      damGroup.add(intakeTower);

      sdfShapes.push({
        kind: "box",
        center: [tx, 9.5, -9.8],
        halfSize: [4.2, 12.0, 3.6],
        warmth: 0.44,
      });
    }

    // Central Valley-Side Cantilevered Bungee Jump Platform (x = -4, z = +9.4)
    const bungeeDeck = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.48, 5.2), deckConcreteMat);
    bungeeDeck.position.set(-4, 0.02, CREST_HALF_WIDTH + 1.8);
    bungeeDeck.castShadow = true;
    bungeeDeck.receiveShadow = true;
    deckMeshes.push(bungeeDeck);
    const bungeeHazard = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.52, 0.24), hazardMat);
    bungeeHazard.position.set(-4, 0.02, CREST_HALF_WIDTH + 4.35);
    damGroup.add(bungeeDeck, bungeeHazard);

    // West Tunnel Portal Entryway Behind Player Spawn (x = -96)
    addConcreteWall(14, 9.5, 22, -101, 4.5, 0);

    scope.addObject(damGroup);

    // =========================================================================
    // 4. GALVANIZED INDUSTRIAL GUARDRAILS & SECURITY CHECKPOINT GATE (x = 40)
    // =========================================================================
    const railingGroup = new THREE.Group();
    railingGroup.name = "dam_railings";
    const dummy = new THREE.Object3D();

    for (const side of [-1, 1]) {
      const count = Math.floor(CREST_LENGTH / 3.5);
      const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.08, 0.92, 0.08), darkSteelMat, count);
      for (let i = 0; i < count; i++) {
        dummy.position.set(-CREST_LENGTH * 0.5 + 2 + i * 3.5, 1.46, side * (CREST_HALF_WIDTH - 0.32));
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        posts.setMatrixAt(i, dummy.matrix);
      }
      posts.instanceMatrix.needsUpdate = true;
      posts.castShadow = true;
      railingGroup.add(posts);

      for (const railY of [1.46, 1.88]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(CREST_LENGTH, 0.06, 0.06), darkSteelMat);
        rail.position.set(0, railY, side * (CREST_HALF_WIDTH - 0.32));
        rail.castShadow = true;
        railingGroup.add(rail);
      }
    }
    scope.addObject(railingGroup);

    // Checkpoint Guardhouse Booths, Glazed Windows, Overhead Gantry & Clickable Barrier Gate (x = 40)
    const checkpoint = new THREE.Group();
    checkpoint.name = "dam_checkpoint";

    for (const side of [-1, 1]) {
      const bz = side * 4.9;
      const lowerBooth = new THREE.Mesh(new THREE.BoxGeometry(3.8, 1.35, 3.4), wallConcreteMat);
      lowerBooth.position.set(40, 0.68, bz);
      lowerBooth.castShadow = true;
      lowerBooth.receiveShadow = true;
      wallMeshes.push(lowerBooth);

      const glassCab = new THREE.Mesh(new THREE.BoxGeometry(3.55, 1.55, 3.15), boothGlassMat);
      glassCab.position.set(40, 2.12, bz);

      // Corner steel mullions + cantilevered steel roof
      const upperCrown = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.42, 4.0), darkSteelMat);
      upperCrown.position.set(40, 3.10, bz);
      upperCrown.castShadow = true;

      // Emissive interior booth monitor glow visible through glass (0 shader PointLight loop cost!)
      const boothLamp = new THREE.Mesh(
        new THREE.BoxGeometry(0.9, 0.08, 0.4),
        new THREE.MeshStandardMaterial({ color: "#ffe4b5", emissive: "#ffbe66", emissiveIntensity: 2.2 })
      );
      boothLamp.position.set(40, 2.75, bz);

      checkpoint.add(lowerBooth, glassCab, upperCrown, boothLamp);

      sdfShapes.push({
        kind: "box",
        center: [40, 1.65, bz],
        halfSize: [2.0, 1.65, 1.8],
        warmth: 0.5,
      });

      const body = new CANNON.Body({
        type: CANNON.Body.STATIC,
        shape: new CANNON.Box(new CANNON.Vec3(1.9, 1.8, 1.7)),
        position: new CANNON.Vec3(40, 1.8, bz),
      });
      scope.addBody(body);
    }

    const gantryBeam = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.68, 13.8), darkSteelMat);
    gantryBeam.position.set(40, 4.45, 0);
    gantryBeam.castShadow = true;
    checkpoint.add(gantryBeam);

    for (const side of [-1, 1]) {
      const stanchion = new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.4, 0.45), darkSteelMat);
      stanchion.position.set(40, 3.75, side * 4.9);
      stanchion.castShadow = true;
      checkpoint.add(stanchion);
    }

    const barrierGate = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.34, 6.4), hazardMat);
    barrierGate.position.set(40, 1.15, 0);
    barrierGate.castShadow = true;
    checkpoint.add(barrierGate);

    const beaconMat = new THREE.MeshStandardMaterial({
      color: "#ff2b1f",
      emissive: "#ff1a10",
      emissiveIntensity: 3.6,
      roughness: 0.25,
    });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.26, 12, 10), beaconMat);
    beacon.position.set(40, 4.95, 4.9);
    const beaconLight = new THREE.PointLight("#ff2a1a", 6.0, 14, 2);
    beaconLight.position.set(40, 5.1, 4.9);
    checkpoint.add(beacon, beaconLight);

    scope.addObject(checkpoint);

    let gateOpen = false;
    let gateY = 1.15;
    scope.onClickObject(barrierGate, () => {
      gateOpen = !gateOpen;
      runtime.audio.playBeep(gateOpen ? 520 : 340, 0.14);
      runtime.emitEvent("dam_gate", gateOpen ? "Checkpoint barrier raised." : "Checkpoint barrier lowered.", barrierGate.position);
    });

    // =========================================================================
    // 5. ALPINE GORGE MOUNTAINS & RIPPLED RESERVOIR WATER (SSR + FOAM!)
    // =========================================================================
    let alpineMat = runtime.materials.createStochasticTerrainMaterial({
      lowColor: "#2c3829",
      highColor: "#424f3c",
      cliffColor: "#505559",
      snowHeight: 9999,
      cloudShadows: true,
    });
    const alpineGorge = new THREE.Mesh(createAlpineGorgeGeometry(), alpineMat);
    alpineGorge.name = "dam_alpine_gorge";
    alpineGorge.receiveShadow = true;
    scope.addObject(alpineGorge);

    const waterGeo = new THREE.PlaneGeometry(540, 380, 16, 16);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = runtime.materials.createPhysicalWaterMaterial({
      deepColor: "#0a1f2b",
      shallowColor: "#1b4352",
      waveScale: 0.48,
      waveStrength: 0.15,
      roughness: 0.035,
      absorptionDepth: 11.5,
      refractionStrength: 0.026,
      causticsIntensity: 0.46,
    });
    const reservoir = new THREE.Mesh(waterGeo, waterMat);
    reservoir.name = "reservoir_water";
    reservoir.position.set(10, RESERVOIR_LEVEL, -195);
    reservoir.receiveShadow = true;
    scope.addObject(reservoir);

    const unregisterReservoirVolume = runtime.graphics.registerWaterVolume({
      id: "arkhangelsk_dam_reservoir",
      level: RESERVOIR_LEVEL,
      bounds: { minX: -260, maxX: 280, minZ: -385, maxZ: -CREST_HALF_WIDTH },
      deepColor: "#091c28",
      shallowColor: "#1c4d5e",
      clarityMeters: 16.0,
    });
    scope.onCleanup(unregisterReservoirVolume);

    // =========================================================================
    // 6. STEEL LATTICE WATCHTOWERS, MILITARY CARGO COVER & ARTICULATED GUARDS
    // =========================================================================
    const buildLatticeWatchtower = (tx: number, tz: number) => {
      const tower = new THREE.Group();
      tower.name = `dam_watchtower_${tx}`;
      tower.position.set(tx, 0, tz);

      for (const dx of [-1.45, 1.45]) {
        for (const dz of [-1.45, 1.45]) {
          const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 6.6, 10), rustedSteelMat);
          leg.position.set(dx, 3.3, dz);
          leg.castShadow = true;
          rustMeshes.push(leg);
          tower.add(leg);
        }
      }
      // X-lattice cross bracing on all 4 faces
      for (let tier = 0; tier < 3; tier++) {
        const yMid = 1.2 + tier * 1.95;
        for (const side of [-1.45, 1.45]) {
          for (const diag of [-1, 1]) {
            const braceZ = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.065, 0.065), darkSteelMat);
            braceZ.position.set(0, yMid, side);
            braceZ.rotation.z = diag * 0.54;
            braceZ.castShadow = true;

            const braceX = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.065, 3.2), darkSteelMat);
            braceX.position.set(side, yMid, 0);
            braceX.rotation.x = diag * 0.54;
            braceX.castShadow = true;
            tower.add(braceZ, braceX);
          }
        }
      }

      const deck = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.26, 3.8), wallConcreteMat);
      deck.position.y = 6.6;
      deck.castShadow = true;
      deck.receiveShadow = true;
      wallMeshes.push(deck);
      tower.add(deck);

      // Waist-high cabin walls + corner posts + pitched steel roof
      for (const side of [-1.75, 1.75]) {
        const railA = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.95, 0.10), rustedSteelMat);
        railA.position.set(0, 7.2, side);
        railA.castShadow = true;
        const railB = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.95, 3.6), rustedSteelMat);
        railB.position.set(side, 7.2, 0);
        railB.castShadow = true;
        rustMeshes.push(railA, railB);
        tower.add(railA, railB);
      }
      for (const dx of [-1.65, 1.65]) {
        for (const dz of [-1.65, 1.65]) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.10, 2.2, 0.10), darkSteelMat);
          post.position.set(dx, 7.7, dz);
          post.castShadow = true;
          tower.add(post);
        }
      }

      const roof = new THREE.Mesh(new THREE.ConeGeometry(3.1, 1.15, 4), rustedSteelMat);
      roof.position.y = 9.3;
      roof.rotation.y = Math.PI / 4;
      roof.castShadow = true;
      rustMeshes.push(roof);

      const searchBulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 12, 10),
        new THREE.MeshStandardMaterial({ color: "#ffe6a3", emissive: "#ffae42", emissiveIntensity: 3.4 })
      );
      searchBulb.position.set(-1.3, 8.55, -0.8);
      tower.add(roof, searchBulb);
      sdfShapes.push({
        kind: "box",
        center: [tx, 3.5, tz],
        halfSize: [1.7, 3.5, 1.7],
        warmth: 0.48,
      });
      return tower;
    };

    scope.addObject(buildLatticeWatchtower(-18, 4.4));
    scope.addObject(buildLatticeWatchtower(68, -4.4));

    // Tactical Cargo Cover Clusters along the Dam Roadway (hydrated with real CC0 GLTF Crates & Barrels!)
    const coverGroup = new THREE.Group();
    coverGroup.name = "dam_tactical_cover";
    scope.addObject(coverGroup);

    const coverCoords: Array<[number, number]> = [
      [-52, -3.6],
      [-30, 3.4],
      [-6, -3.5],
      [18, 3.6],
      [56, -3.4],
      [82, 3.3],
    ];
    const covers: CoverSpot[] = coverCoords.map(([cx, cz]) => {
      sdfShapes.push({
        kind: "box",
        center: [cx, 0.75, cz],
        halfSize: [1.1, 0.75, 0.9],
        warmth: 0.54,
      });
      return { position: new THREE.Vector3(cx, 0, cz), radius: 1.55 };
    });

    // Articulated Skeletal Soviet Guards via `runtime.createHumanoid` (zero floating green bowling-pins!)
    const patrolDefs: Array<{ waypoints: Array<[number, number]>; speed: number }> = [
      { waypoints: [[-44, -1.6], [-10, -1.6]], speed: 1.75 },
      { waypoints: [[8, 1.8], [35, 1.8]], speed: 1.85 },
      { waypoints: [[48, -1.5], [88, -1.5]], speed: 1.9 },
      { waypoints: [[110, 0.0], [126, 0.0]], speed: 1.55 }, // Interior bunker corridor sentry!
    ];

    const guards: PatrolGuard[] = patrolDefs.map((def, idx) => {
      const rig = runtime.createHumanoid({
        uniformColor: "#364230",
        pantsColor: "#2a3325",
        bootColor: "#181a18",
        beltColor: "#22201c",
        epauletteColor: "#8a2c24",
        headgear: "helmet",
        headgearColor: "#263022",
        weapon: "rifle",
      });
      rig.group.name = `dam_soviet_guard_${idx + 1}`;
      let gPart = 0;
      rig.group.traverse((node) => {
        if (node !== rig.group && node.name) {
          node.name = `${node.name}_g${idx + 1}_${gPart++}`;
        }
      });
      rig.group.position.set(def.waypoints[0][0], 0, def.waypoints[0][1]);
      humanoids.push(rig);
      scope.addObject(rig.group);
      return {
        rig,
        path: def.waypoints.map(([wx, wz]) => new THREE.Vector3(wx, 0, wz)),
        index: 1,
        speed: def.speed,
        suspicion: 0,
        state: "patrol",
        phase: idx * 1.3,
      };
    });

    // =========================================================================
    // 7. 3D-SDF-OCCLUDED EASTERN CONCRETE BUNKER FACILITY (x = 104..148)
    // =========================================================================
    const facility = new THREE.Group();
    facility.name = "dam_facility_bunker";

    const addBunkerBox = (
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      mat: THREE.Material,
      trackWall = true
    ) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      m.receiveShadow = true;
      facility.add(m);
      if (trackWall) wallMeshes.push(m);
      return m;
    };

    // Damp epoxied bunker concrete floor (subtle puddles near blast entrance reflect mainframe CRTs & doorway sky!)
    const bunkerFloor = new THREE.Mesh(
      new THREE.BoxGeometry(BUNKER_SPAN, 0.34, BUNKER_OUTER_Z * 2),
      deckConcreteMat
    );
    bunkerFloor.position.set(BUNKER_MID_X, -0.17, 0);
    bunkerFloor.receiveShadow = true;
    facility.add(bunkerFloor);
    deckMeshes.push(bunkerFloor);

    // Coffered concrete ceiling (low envMapIntensity blocks outdoor HDRI brown ground hemisphere from tinting indoor ceiling!)
    let bunkerCeilingMat = runtime.materials.createPouredConcreteMaterial({
      baseColor: "#8b9094",
      panelSize: [2.4, 2.4],
      weathering: 0.22,
      puddles: 0.0,
    });
    bunkerCeilingMat.envMapIntensity = 0.14;
    const bunkerCeilingMesh = addBunkerBox(
      BUNKER_SPAN + 0.8,
      0.55,
      BUNKER_OUTER_Z * 2 + 0.8,
      BUNKER_MID_X,
      BUNKER_WALL_H + 0.1,
      0,
      bunkerCeilingMat,
      false
    );
    addBunkerBox(BUNKER_SPAN, BUNKER_WALL_H, 0.55, BUNKER_MID_X, BUNKER_WALL_H * 0.5, -BUNKER_OUTER_Z, wallConcreteMat);
    addBunkerBox(BUNKER_SPAN, BUNKER_WALL_H, 0.55, BUNKER_MID_X, BUNKER_WALL_H * 0.5, BUNKER_OUTER_Z, wallConcreteMat);
    addBunkerBox(0.55, BUNKER_WALL_H, BUNKER_OUTER_Z * 2, BUNKER_END_X, BUNKER_WALL_H * 0.5, 0, wallConcreteMat);

    // Glazed dark-olive 2D SDF subway ceramic tile dado panels along bunker interior walls (catches local SSR!)
    addBunkerBox(BUNKER_SPAN - 1, 1.55, 0.08, BUNKER_MID_X, 0.78, -BUNKER_OUTER_Z + 0.30, bunkerTileDadoMat, false);
    addBunkerBox(BUNKER_SPAN - 1, 1.55, 0.08, BUNKER_MID_X, 0.78, BUNKER_OUTER_Z - 0.30, bunkerTileDadoMat, false);

    // West entrance facade with 4m x 4m blast doorway portal at z in [-2, 2]
    addBunkerBox(0.65, BUNKER_WALL_H, 6.2, BUNKER_START_X, BUNKER_WALL_H * 0.5, -5.1, wallConcreteMat);
    addBunkerBox(0.65, BUNKER_WALL_H, 6.2, BUNKER_START_X, BUNKER_WALL_H * 0.5, 5.1, wallConcreteMat);
    addBunkerBox(0.65, 1.85, 4.2, BUNKER_START_X, 4.88, 0, wallConcreteMat);

    const blastFrame = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.28, 4.6), darkSteelMat);
    blastFrame.position.set(BUNKER_START_X, 3.92, 0);
    facility.add(blastFrame);

    // North Control Room & South Server Bay partition walls
    addBunkerBox(0.42, BUNKER_WALL_H, 6.0, 128, BUNKER_WALL_H * 0.5, -5.0, wallConcreteMat);
    addBunkerBox(0.42, BUNKER_WALL_H, 6.0, 132, BUNKER_WALL_H * 0.5, 5.0, wallConcreteMat);

    // Crisp Industrial Cool-Daylight Ceiling Fluorescents inside the Bunker
    const ceilingFixtureMat = new THREE.MeshStandardMaterial({
      color: "#eef6ff",
      emissive: "#d8ebff",
      emissiveIntensity: 3.1,
      roughness: 0.24,
    });
    for (const lampX of [112, 125, 139]) {
      const housing = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.16, 0.62), darkSteelMat);
      housing.position.set(lampX, BUNKER_WALL_H - 0.18, 0);
      const tube = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.09, 0.42), ceilingFixtureMat);
      tube.position.set(lampX, BUNKER_WALL_H - 0.25, 0);
      facility.add(housing, tube);
      // Single centered corridor PointLight + CRT PointLight keeps fragment shader light loop lean & 50+ FPS!
      if (lampX === 125) {
        const pt = new THREE.PointLight("#e8f2ff", 24, 38, 1.5);
        pt.position.set(lampX, BUNKER_WALL_H - 1.15, 0);
        facility.add(pt);
      }
    }

    // Mainframe Terminal Console (x = 138, z = -5)
    const terminalGroup = new THREE.Group();
    terminalGroup.name = "dam_mainframe_console";
    terminalGroup.position.set(138, 0, -5.2);

    const consoleDesk = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.96, 1.15), darkSteelMat);
    consoleDesk.position.y = 0.48;
    consoleDesk.castShadow = true;
    consoleDesk.receiveShadow = true;

    const crtScreenMat = new THREE.MeshStandardMaterial({
      color: "#123e4a",
      emissive: "#22b8cf",
      emissiveIntensity: 2.1,
      roughness: 0.14,
      metalness: 0.2,
    });
    const crtScreen = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.92, 0.16), crtScreenMat);
    crtScreen.position.set(0, 1.42, 0.08);
    const crtGlow = new THREE.PointLight("#28c4dc", 5.5, 8, 2);
    crtGlow.position.set(0, 1.45, 0.65);

    terminalGroup.add(consoleDesk, crtScreen, crtGlow);
    facility.add(terminalGroup);

    // 2 Barred Soviet Industrial Steel Blast Gates (let player see deep into lighted bunker & glowing mainframe!)
    const blastGates: Array<{ mesh: THREE.Object3D; opened: boolean; openT: number }> = [];
    for (const gx of [119, 130]) {
      const gateGroup = new THREE.Group();
      gateGroup.position.set(gx, 1.7, 0);

      const topHeader = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.36, 3.9), hazardMat);
      topHeader.position.y = 1.52;
      const bottomSill = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.44, 3.9), darkSteelMat);
      bottomSill.position.y = -1.48;
      const midRail = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.18, 3.9), darkSteelMat);
      midRail.position.y = 0.05;
      gateGroup.add(topHeader, bottomSill, midRail);

      // Vertical heavy steel security bars
      for (let bz = -1.75; bz <= 1.76; bz += 0.35) {
        const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 3.1, 8), darkSteelMat);
        bar.position.z = bz;
        bar.castShadow = true;
        gateGroup.add(bar);
      }

      facility.add(gateGroup);
      const rec = { mesh: gateGroup, opened: false, openT: 0 };
      blastGates.push(rec);
      scope.onClickObject(gateGroup, () => {
        runtime.audio.playBeep(rec.opened ? 520 : 220, 0.12);
      });
    }

    scope.addObject(facility);

    // 3 Sweeping Clickable Security Cameras inside Bunker Corridor
    const cameras: SecurityCamera[] = [];
    const camSpots: Array<{ x: number; z: number; yaw: number }> = [
      { x: 109, z: 2.2, yaw: Math.PI },
      { x: 117, z: -2.2, yaw: 0 },
      { x: 125, z: 2.2, yaw: Math.PI },
    ];
    for (let i = 0; i < camSpots.length; i++) {
      const sp = camSpots[i];
      const pivot = new THREE.Group();
      pivot.name = `dam_security_cam_${i + 1}`;
      pivot.position.set(sp.x, 4.15, sp.z);

      const head = new THREE.Group();
      head.rotation.x = 0.44; // pitch camera & scan cone downward onto corridor floor (never intersects ceiling!)
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.32, 0.64), darkSteelMat);
      const ledMat = new THREE.MeshStandardMaterial({
        color: "#ff3b2b",
        emissive: "#ff1e10",
        emissiveIntensity: 2.8,
        roughness: 0.3,
      });
      const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.22, 12), ledMat);
      lens.rotation.x = Math.PI / 2;
      lens.position.z = 0.38;

      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(0.95, 4.6, 24, 1, true),
        new THREE.MeshBasicMaterial({
          color: "#ff6b3d",
          transparent: true,
          opacity: 0.028,
          depthWrite: false,
          side: THREE.FrontSide,
        })
      );
      cone.rotation.x = Math.PI / 2;
      cone.position.z = 2.6;

      head.add(body, lens, cone);
      pivot.add(head);
      pivot.rotation.y = sp.yaw;
      scope.addObject(pivot);

      const camRec: SecurityCamera = {
        pivot,
        lens,
        cone,
        ledMat,
        baseYaw: sp.yaw,
        phase: i * 1.4,
        disabled: false,
      };
      cameras.push(camRec);
    }

    scope.addSdfShape(sdfShapes);

    // =========================================================================
    // 8. ASYNC HYDRATION OF LOCALLY CACHED CC0 HDRI, PBR MAPS & GLTF PROPS
    // =========================================================================
    void (async () => {
      const [hdri, concretePbr, asphaltPbr, rustyPbr, cliffPbr, crateModel, barrelModel, tvModel] =
        await Promise.all([
          runtime.assets
            .loadHDRI("fouriesburg_mountain_cloudy", {
              setEnvironment: true,
              setBackground: true,
              backgroundIntensity: 0.96,
            })
            .catch(() => null),
          runtime.assets.loadPBRMaterial("concrete", { resolution: "1k" }).catch(() => null),
          runtime.assets.loadPBRMaterial("asphalt_02", { resolution: "1k" }).catch(() => null),
          runtime.assets.loadPBRMaterial("rusty_metal_sheet", { resolution: "1k" }).catch(() => null),
          runtime.assets.loadPBRMaterial("marble_cliff_04", { resolution: "1k" }).catch(() => null),
          runtime.assets.loadModel("wooden_crate_01", { targetHeight: 1.05, groundBase: true }).catch(() => null),
          runtime.assets.loadModel("Barrel_01", { targetHeight: 0.95, groundBase: true }).catch(() => null),
          runtime.assets.loadModel("television_02", { targetHeight: 0.58, groundBase: true }).catch(() => null),
        ]);

      if (!alive) {
        hdri?.dispose();
        return;
      }
      if (hdri) {
        scope.onCleanup(() => hdri.dispose());
      }

      if (asphaltPbr && (asphaltPbr.map || asphaltPbr.normalMap)) {
        const nextDeck = runtime.materials.createPouredConcreteMaterial({
          baseColor: "#757878",
          panelSize: [3.6, 2.4],
          weathering: 0.62,
          puddles: 0.58,
          albedoMap: asphaltPbr.map,
          normalMap: asphaltPbr.normalMap,
          textureScale: 0.34,
        });
        for (const m of deckMeshes) m.material = nextDeck;
        deckConcreteMat.dispose();
        deckConcreteMat = nextDeck;
      }

      if (concretePbr && (concretePbr.map || concretePbr.normalMap)) {
        const nextWall = runtime.materials.createPouredConcreteMaterial({
          baseColor: "#929189",
          panelSize: [2.6, 1.3],
          weathering: 0.58,
          puddles: 0.0,
          albedoMap: concretePbr.map,
          normalMap: concretePbr.normalMap,
          textureScale: 0.26,
        });
        for (const m of wallMeshes) m.material = nextWall;
        wallConcreteMat.dispose();
        wallConcreteMat = nextWall;

        const nextCeiling = runtime.materials.createPouredConcreteMaterial({
          baseColor: "#8b9094",
          panelSize: [2.4, 2.4],
          weathering: 0.20,
          puddles: 0.0,
          albedoMap: concretePbr.map,
          normalMap: concretePbr.normalMap,
          textureScale: 0.28,
        });
        nextCeiling.envMapIntensity = 0.14;
        bunkerCeilingMesh.material = nextCeiling;
        bunkerCeilingMat.dispose();
        bunkerCeilingMat = nextCeiling;
      }

      if (rustyPbr) {
        for (const m of rustMeshes) m.material = rustyPbr;
        (rustedSteelMat as THREE.Material).dispose();
        rustedSteelMat = rustyPbr;
      }

      if (cliffPbr && (cliffPbr.map || cliffPbr.normalMap)) {
        const nextAlpine = runtime.materials.createStochasticTerrainMaterial({
          lowColor: "#2c3829",
          highColor: "#424f3c",
          cliffColor: "#54595e",
          snowHeight: 9999,
          albedoMap: cliffPbr.map,
          normalMap: cliffPbr.normalMap,
          textureScale: 0.11,
          cloudShadows: true,
        });
        alpineGorge.material = nextAlpine;
        alpineMat.dispose();
        alpineMat = nextAlpine;
      }

      // Populate real scanned GLTF wooden supply crates & steel drums at all 6 tactical cover positions!
      let uid = 0;
      const renameUnique = (root: THREE.Object3D, prefix: string) => {
        root.traverse((n) => {
          n.name = `${prefix}_${uid++}`;
        });
      };

      for (let ci = 0; ci < coverCoords.length; ci++) {
        const [cx, cz] = coverCoords[ci];
        if (crateModel) {
          const c1 = crateModel.group.clone(true);
          renameUnique(c1, "dam_crate");
          c1.position.set(cx - 0.35, 0, cz - 0.38);
          c1.rotation.y = ci * 0.65;
          coverGroup.add(c1);
        }
        if (barrelModel) {
          const b1 = barrelModel.group.clone(true);
          renameUnique(b1, "dam_barrel");
          b1.position.set(cx + 0.38, 0, cz + 0.58);
          b1.rotation.y = ci * 1.1;
          coverGroup.add(b1);

          const b2 = barrelModel.group.clone(true);
          renameUnique(b2, "dam_barrel");
          b2.position.set(cx - 0.25, 0, cz + 0.72);
          coverGroup.add(b2);
        }
      }

      if (tvModel) {
        const tv = tvModel.group.clone(true);
        renameUnique(tv, "dam_bunker_monitor");
        tv.position.set(0.75, 0.96, 0.05);
        tv.rotation.y = -0.25;
        terminalGroup.add(tv);
      }
    })();

    // =========================================================================
    // 9. STEALTH HUD, MISSION OBJECTIVES & PER-FRAME SIMULATION
    // =========================================================================
    let crouching = false;
    let mainframeSliced = false;
    let exfiltrated = false;
    let maxSuspicion = 0;

    scope.addControl({
      id: "dam_reset_alarm",
      kind: "button",
      label: "Reset Alarm",
      onClick: () => {
        for (const g of guards) {
          g.suspicion = 0;
          g.state = "patrol";
        }
      },
    });
    scope.addControl({
      id: "dam_crouch_toggle",
      kind: "toggle",
      label: "Crouch",
      checked: false,
      onChange: (v) => {
        crouching = v;
      },
    });

    const hudEl = document.createElement("div");
    hudEl.style.cssText =
      "position:fixed;inset:0;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,Inter,sans-serif;";
    hudEl.innerHTML = `
      <div style="position:fixed;top:72px;right:18px;width:236px;background:rgba(12,16,22,0.82);backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,0.13);border-radius:11px;padding:11px 13px;color:#e6edf3;">
        <div style="font-size:10px;letter-spacing:0.09em;color:#8b9bb0;font-weight:700;">DAM INFILTRATION</div>
        <div id="dam-status-badge" style="margin-top:4px;font-size:13px;font-weight:700;color:#48bb78;">CLEAR</div>
        <div style="margin-top:7px;height:5px;border-radius:3px;background:rgba(255,255,255,0.12);overflow:hidden;">
          <div id="dam-susp-bar" style="width:0%;height:100%;background:#f6ad55;transition:width 0.12s;"></div>
        </div>
        <div id="dam-stance-line" style="margin-top:6px;font-size:11px;color:#a0aec0;">Stance: STANDING · exposed</div>
      </div>
      <div style="position:fixed;bottom:138px;right:18px;width:252px;background:rgba(12,16,22,0.82);backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,0.13);border-radius:11px;padding:11px 13px;color:#e6edf3;">
        <div style="font-size:10px;letter-spacing:0.09em;color:#8b9bb0;font-weight:700;margin-bottom:6px;">MISSION OBJECTIVES</div>
        <div id="dam-obj-cams" style="font-size:12px;margin:3px 0;color:#cbd5e1;">○ Disable security cameras (0/3)</div>
        <div id="dam-obj-main" style="font-size:12px;margin:3px 0;color:#cbd5e1;">○ Slice the mainframe</div>
        <div id="dam-obj-exfil" style="font-size:12px;margin:3px 0;color:#cbd5e1;">○ Escape across the dam</div>
        <div id="dam-obj-hint" style="font-size:11px;margin-top:7px;color:#f6ad55;">Cameras active — click each lens.</div>
      </div>
    `;
    scope.addOverlay(hudEl);

    const statusBadge = hudEl.querySelector("#dam-status-badge") as HTMLElement;
    const suspBar = hudEl.querySelector("#dam-susp-bar") as HTMLElement;
    const stanceLine = hudEl.querySelector("#dam-stance-line") as HTMLElement;
    const objCams = hudEl.querySelector("#dam-obj-cams") as HTMLElement;
    const objMain = hudEl.querySelector("#dam-obj-main") as HTMLElement;
    const objExfil = hudEl.querySelector("#dam-obj-exfil") as HTMLElement;
    const objHint = hudEl.querySelector("#dam-obj-hint") as HTMLElement;

    const refreshObjectives = () => {
      const downCount = cameras.filter((c) => c.disabled).length;
      const allDown = downCount === cameras.length;
      if (allDown) {
        for (const g of blastGates) g.opened = true;
      }
      objCams.textContent = `${allDown ? "●" : "○"} Disable security cameras (${downCount}/${cameras.length})`;
      objCams.style.color = allDown ? "#68d391" : "#cbd5e1";
      objMain.textContent = `${mainframeSliced ? "●" : "○"} Slice the mainframe`;
      objMain.style.color = mainframeSliced ? "#68d391" : "#cbd5e1";
      objExfil.textContent = `${exfiltrated ? "●" : "○"} Escape across the dam`;
      objExfil.style.color = exfiltrated ? "#68d391" : "#cbd5e1";
      objHint.textContent = exfiltrated
        ? "Mission accomplished — Arkhangelsk Dam infiltrated."
        : mainframeSliced
          ? "Return west to the dam overlook (-96m)."
          : allDown
            ? "Blast gates unlocked — click the mainframe CRT."
            : "Cameras active — click each lens inside the eastern bunker.";
    };

    for (let i = 0; i < cameras.length; i++) {
      const cam = cameras[i];
      scope.onClickObject(cam.lens, () => {
        if (cam.disabled) return;
        cam.disabled = true;
        cam.ledMat.color.set("#3a4652");
        cam.ledMat.emissive.set("#0a141c");
        cam.ledMat.emissiveIntensity = 0.2;
        cam.cone.visible = false;
        runtime.audio.playBeep(440, 0.1);
        refreshObjectives();
      });
    }

    scope.onClickObject(crtScreen, () => {
      if (!cameras.every((c) => c.disabled) || mainframeSliced) return;
      mainframeSliced = true;
      crtScreenMat.emissive.set("#38d9a9");
      runtime.audio.playChime(["E5", "G5", "B5"]);
      refreshObjectives();
    });

    const tmpPlayer = new THREE.Vector3();
    const tmpTarget = new THREE.Vector3();

    scope.onUpdate((dt, elapsed) => {
      const targetGateY = gateOpen ? 3.55 : 1.15;
      gateY = THREE.MathUtils.lerp(gateY, targetGateY, Math.min(1, dt * 6));
      barrierGate.position.y = gateY;
      beaconMat.emissiveIntensity = 2.4 + Math.sin(elapsed * 5.2) * 1.4;

      for (const bg of blastGates) {
        bg.openT = THREE.MathUtils.lerp(bg.openT, bg.opened ? 1 : 0, Math.min(1, dt * 4.5));
        bg.mesh.position.y = 1.7 + bg.openT * 3.2;
      }

      for (const cam of cameras) {
        if (!cam.disabled) {
          cam.pivot.rotation.y = cam.baseYaw + Math.sin(elapsed * 1.1 + cam.phase) * 0.55;
        }
      }

      const pSnap = runtime.getPlayerSnapshot();
      tmpPlayer.set(pSnap.position.x, pSnap.position.y, pSnap.position.z);
      if (mainframeSliced && !exfiltrated && tmpPlayer.x <= EXFIL_X) {
        exfiltrated = true;
        runtime.audio.playChime(["C5", "E5", "G5", "C6"]);
        refreshObjectives();
      }

      const inCover = covers.some((c) => Math.hypot(tmpPlayer.x - c.position.x, tmpPlayer.z - c.position.z) < 2.3);
      maxSuspicion = 0;

      for (const g of guards) {
        const wp = g.path[g.index];
        const dx = wp.x - g.rig.group.position.x;
        const dz = wp.z - g.rig.group.position.z;
        const dist = Math.hypot(dx, dz);

        const toPlayerX = tmpPlayer.x - g.rig.group.position.x;
        const toPlayerZ = tmpPlayer.z - g.rig.group.position.z;
        const pDist = Math.hypot(toPlayerX, toPlayerZ);
        const blocked = segmentBlockedByCover(g.rig.group.position, tmpPlayer, covers);
        const detectRange = crouching ? 16 : 26;

        if (pDist < detectRange && !blocked && !(inCover && crouching)) {
          g.suspicion = Math.min(100, g.suspicion + dt * (crouching ? 22 : 42));
          if (g.suspicion > 65) g.state = "alert";
        } else {
          g.suspicion = Math.max(0, g.suspicion - dt * 16);
          if (g.suspicion < 25) g.state = "patrol";
        }
        maxSuspicion = Math.max(maxSuspicion, g.suspicion);

        if (g.state === "alert") {
          g.rig.group.rotation.y = Math.atan2(toPlayerX, toPlayerZ);
          tmpTarget.copy(tmpPlayer);
          g.rig.update(dt, { mode: "aim", speed: 0, aimTarget: tmpTarget });
        } else {
          if (dist < 0.35) {
            g.index = (g.index + 1) % g.path.length;
          } else {
            const step = Math.min(dist, g.speed * dt);
            g.rig.group.position.x += (dx / dist) * step;
            g.rig.group.position.z += (dz / dist) * step;
            g.rig.group.rotation.y = Math.atan2(dx, dz);
          }
          g.rig.update(dt, { mode: "walk", speed: g.speed });
        }
      }

      suspBar.style.width = `${Math.round(maxSuspicion)}%`;
      if (maxSuspicion >= 65) {
        statusBadge.textContent = "ALERT";
        statusBadge.style.color = "#fc8181";
        suspBar.style.background = "#fc8181";
      } else if (maxSuspicion >= 15) {
        statusBadge.textContent = "SUSPICIOUS";
        statusBadge.style.color = "#f6ad55";
        suspBar.style.background = "#f6ad55";
      } else {
        statusBadge.textContent = "CLEAR";
        statusBadge.style.color = "#48bb78";
        suspBar.style.background = "#48bb78";
      }
      stanceLine.textContent = `Stance: ${crouching ? "CROUCHED" : "STANDING"} · ${inCover ? "in cover" : "exposed"}`;
    });
  },
};

export default goldeneyeDamScenarioModule;
