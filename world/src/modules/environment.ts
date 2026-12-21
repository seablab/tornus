import * as THREE from "three";
import { MeshPhysicalNodeMaterial } from "three/webgpu";
import {
  Fn,
  add,
  attribute,
  color,
  cos,
  float,
  mix,
  mul,
  normalLocal,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  time,
  transformNormalToView,
  uv,
  vec3,
} from "three/tsl";
import * as CANNON from "cannon-es";
import type { PhysicalSkyHandle } from "../runtime/graphics";
import type { SdfPrimitiveSpec } from "../runtime/sdfField";
import type { ModuleScope, TornusRuntime, WorldModule } from "../runtime/types";
import { createProceduralTexture, sampleTerrainHeight } from "../runtime/builders";

function createSoftBokehSprite(): THREE.CanvasTexture {
  const tex = createProceduralTexture(64, (ctx, s) => {
    ctx.clearRect(0, 0, s, s);
    const g = ctx.createRadialGradient(s * 0.5, s * 0.5, 0, s * 0.5, s * 0.5, s * 0.5);
    g.addColorStop(0.0, "rgba(255, 250, 236, 0.95)");
    g.addColorStop(0.38, "rgba(255, 242, 212, 0.52)");
    g.addColorStop(0.75, "rgba(255, 235, 195, 0.12)");
    g.addColorStop(1.0, "rgba(255, 235, 195, 0.0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
  });
  return tex;
}

/** High-DPI alpha-cutout Mediterranean olive/oak botanical leaf-sprig cluster texture (casts real dappled leaf shadows!). */
function createBotanicalLeafSprigTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, 256, 256);

  // Twigs
  ctx.strokeStyle = "#483a2b";
  ctx.lineWidth = 3.2;
  ctx.lineCap = "round";
  const branches: Array<[number, number, number, number]> = [
    [128, 244, 128, 38],
    [128, 185, 62, 118],
    [128, 170, 196, 108],
    [128, 115, 72, 58],
    [128, 105, 184, 54],
  ];
  for (const [x0, y0, x1, y1] of branches) {
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo((x0 + x1) * 0.5 + 6, (y0 + y1) * 0.5, x1, y1);
    ctx.stroke();
  }

  // Cluster of 42 lanceolate Mediterranean olive/laurel leaves with sunlit top & silvery-sage underside variation
  let s = 9187;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
  const palette = ["#475f36", "#587242", "#68824e", "#3d532e", "#768e5a"];
  for (let i = 0; i < 46; i++) {
    const t = rnd();
    const ang = rnd() * Math.PI * 2;
    const rad = 18 + Math.pow(t, 0.7) * 86;
    const cx = 128 + Math.cos(ang) * rad * 0.92;
    const cy = 126 + Math.sin(ang) * rad * 0.88;
    const leafLen = 20 + rnd() * 15;
    const leafW = 6.5 + rnd() * 4.2;
    const rot = Math.atan2(cy - 148, cx - 128) + (rnd() - 0.5) * 0.9;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.fillStyle = palette[i % palette.length];
    ctx.beginPath();
    ctx.ellipse(0, 0, leafLen, leafW, 0, 0, Math.PI * 2);
    ctx.fill();
    // Subtle central midrib vein
    ctx.strokeStyle = "rgba(188, 204, 152, 0.36)";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(-leafLen * 0.75, 0);
    ctx.lineTo(leafLen * 0.75, 0);
    ctx.stroke();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Build a crossed 3-plane botanical sprig cluster card so foliage has full 3D volume from every angle. */
function createCrossedSprigGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const planes = [
    { yaw: 0, tilt: 0.22 },
    { yaw: 2.094, tilt: -0.18 },
    { yaw: 4.188, tilt: 0.25 },
  ];
  let base = 0;
  const hw = 0.72;
  for (const pl of planes) {
    const cy = Math.cos(pl.yaw);
    const sy = Math.sin(pl.yaw);
    const ct = Math.cos(pl.tilt);
    const st = Math.sin(pl.tilt);
    const corners: Array<[number, number, number, number]> = [
      [-hw, -hw * 0.2, 0, 0],
      [hw, -hw * 0.2, 1, 0],
      [hw, hw * 1.5, 1, 1],
      [-hw, hw * 1.5, 0, 1],
    ];
    for (const [lx, ly, u, v] of corners) {
      const ty = ly * ct;
      const tz = ly * st;
      const rx = lx * cy - tz * sy;
      const rz = lx * sy + tz * cy;
      positions.push(rx, ty, rz);
      // Outward hemispherical normal for soft lush canopy shading!
      const nVec = new THREE.Vector3(rx, ty + 0.65, rz).normalize();
      normals.push(nVec.x, nVec.y, nVec.z);
      uvs.push(u, v);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    base += 4;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/** Build a classical 20-flute carved Doric/Tuscan column shaft geometry for crisp grazing sunlight flutes. */
function createFlutedShaftGeometry(
  topRadius: number,
  bottomRadius: number,
  height: number,
  flutes = 20
): THREE.BufferGeometry {
  const radialSegs = flutes * 4;
  const heightSegs = 12;
  const geo = new THREE.CylinderGeometry(topRadius, bottomRadius, height, radialSegs, heightSegs, false);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z);
    if (r < 1e-4) continue;
    const ny = (y + height * 0.5) / height;
    // Classical entasis (subtle convex swell at 1/3 height) + smooth flute termination near base & neck
    const entasis = Math.sin(ny * Math.PI) * 0.014;
    const fluteFade = THREE.MathUtils.smoothstep(ny, 0.03, 0.11) * (1 - THREE.MathUtils.smoothstep(ny, 0.89, 0.97));
    const angle = Math.atan2(z, x);
    const fluteWave = Math.max(0, Math.cos(angle * flutes));
    const carve = -fluteWave * 0.022 * fluteFade + entasis;
    const scale = (r + carve) / r;
    pos.setXYZ(i, x * scale, y, z * scale);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Build a lush 3-blade crossed 3D grass tuft geometry so foreground meadow turf looks dense & natural without isolated spikes. */
function createGrassBladeGeometry(): THREE.BufferGeometry {
  const segs = 4;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const blades = [
    { yaw: 0, lean: 0.13, offX: 0, offZ: 0, h: 0.38 },
    { yaw: 2.09, lean: 0.16, offX: 0.04, offZ: -0.03, h: 0.33 },
    { yaw: 4.18, lean: 0.15, offX: -0.035, offZ: 0.035, h: 0.35 },
  ];

  let vBase = 0;
  for (const b of blades) {
    const cy = Math.cos(b.yaw);
    const sy = Math.sin(b.yaw);
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const halfW = (1 - t * 0.88) * 0.028;
      const y = t * b.h;
      const bend = t * t * b.lean;
      for (const s of [-1, 1]) {
        const lx = s * halfW;
        const lz = bend;
        const rx = b.offX + lx * cy - lz * sy;
        const rz = b.offZ + lx * sy + lz * cy;
        positions.push(rx, y, rz);
        const nx = s * 0.22 * cy - 0.88 * sy;
        const nz = s * 0.22 * sy + 0.88 * cy;
        normals.push(nx, 0.42, nz);
        uvs.push(s < 0 ? 0 : 1, t);
      }
    }
    for (let i = 0; i < segs; i++) {
      const k = vBase + i * 2;
      indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
    vBase += (segs + 1) * 2;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

let motes: THREE.Points | null = null;
let skyHandleRef: PhysicalSkyHandle | null = null;
const DAY_BG = new THREE.Color("#b8d2e8");
const SPACE_BG = new THREE.Color("#02040a");
const DAY_FOG = new THREE.Color("#d6e3ee");

export const environmentModule: WorldModule = {
  name: "environment",
  order: 10,

  mount(runtime: TornusRuntime, scope: ModuleScope) {
    let disposed = false;
    scope.onCleanup(() => {
      disposed = true;
      runtime.shared.delete("updateStarterSky");
      skyHandleRef?.dispose();
      skyHandleRef = null;
    });

    // Tight 3D SDF bounds around the 36m courtyard & colonnade (~0.5m cells with smooth trilinear interpolation)
    scope.setSdfVolumeBounds({
      min: [-24, -2, -24],
      max: [24, 14, 24],
    });
    const sdfShapes: SdfPrimitiveSpec[] = [];

    // 1. Physical Preetham Rayleigh/Mie Sky + TSL Volumetric Cumulus Clouds + Live HDR PMREM Probe
    const initialAngles = (runtime.shared.get("sunAngles") as { elevDeg: number; azimDeg: number } | undefined) ?? {
      elevDeg: 28,
      azimDeg: 138,
    };
    const skyHandle = runtime.graphics.createPhysicalSky({
      elevationDeg: initialAngles.elevDeg,
      azimuthDeg: initialAngles.azimDeg,
      turbidity: 2.9,
      rayleigh: 1.55,
      cloudCoverage: 0.43,
      radius: 1400,
    });
    skyHandleRef = skyHandle;
    scope.addObject(skyHandle.sky);
    runtime.shared.set("skyDome", skyHandle.sky);
    runtime.shared.set("updateStarterSky", (elev: number, azim: number, turb: number) => {
      void skyHandle.setSunAngles(elev, azim, turb);
    });

    // 2. Rolling Meadow Terrain with Non-Repeating Stochastic TSL Turf, Rock Outcrops & Drifting Cloud Shadows
    const terrainGeo = new THREE.PlaneGeometry(240, 240, 144, 144);
    terrainGeo.rotateX(-Math.PI / 2);
    const pos = terrainGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, sampleTerrainHeight(x, z) - 0.03);
    }
    terrainGeo.computeVertexNormals();

    const terrainMat = runtime.materials.createStochasticTerrainMaterial({
      lowColor: "#496535",
      highColor: "#708846",
      cliffColor: "#7a7467",
      cloudShadows: true,
    });
    const terrain = new THREE.Mesh(terrainGeo, terrainMat);
    terrain.receiveShadow = true;
    terrain.name = "meadow_terrain";
    scope.addObject(terrain);
    runtime.shared.set("meadowTerrain", terrain);

    // 3. GPU-Instanced Wind-Swaying 3D Meadow Grass & Wildflowers Ringing the Courtyard (16,000 blades, 1 draw call!)
    const bladeCount = 16000;
    const bladeGeo = createGrassBladeGeometry();
    const phaseAttr = new Float32Array(bladeCount);
    const tintAttr = new Float32Array(bladeCount);
    const grassMat = new MeshPhysicalNodeMaterial({ side: THREE.DoubleSide });

    const aPhase = attribute("aBladePhase", "float");
    const aTint = attribute("aBladeTint", "float");
    const bladeT = uv().y;

    grassMat.positionNode = Fn(() => {
      const p = positionLocal;
      const gust = sin(
        add(
          add(mul(positionWorld.x, 0.22), mul(positionWorld.z, 0.17)),
          add(mul(time, 2.15), aPhase)
        )
      );
      const micro = cos(add(mul(time, 3.8), mul(aPhase, 2.3)));
      const bend = mul(mul(bladeT, bladeT), add(mul(gust, 0.11), mul(micro, 0.03)));
      return vec3(add(p.x, bend), p.y, add(p.z, mul(bend, 0.65)));
    })();

    grassMat.colorNode = Fn(() => {
      // Root color matches meadow terrain turf so tufts blend seamlessly into ground with zero dark spikes!
      const rootCol = color("#486434");
      const midCol = mix(color("#577539"), color("#6f8a42"), aTint);
      const tipCol = mix(color("#8ea552"), color("#b8bf6c"), aTint);
      const cLower = mix(rootCol, midCol, smoothstep(0.0, 0.52, bladeT));
      return mix(cLower, tipCol, smoothstep(0.48, 1.0, bladeT));
    })();
    grassMat.roughnessNode = mix(float(0.86), float(0.52), bladeT);
    grassMat.normalNode = transformNormalToView(normalLocal);
    // Companion reference material for `WebGPUPathTracer` (avoids custom per-instance vertex attributes not packed into BVH)
    grassMat.userData.__tornusReferenceMaterial = new MeshPhysicalNodeMaterial({
      color: new THREE.Color("#637e3d"),
      roughness: 0.72,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });

    const grassMesh = new THREE.InstancedMesh(bladeGeo, grassMat, bladeCount);
    grassMesh.name = "meadow_grass_scatter";
    grassMesh.receiveShadow = true;
    grassMesh.castShadow = false;

    const dummy = new THREE.Object3D();
    let placed = 0;
    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    while (placed < bladeCount) {
      // Concentrate dense 3-blade grass tufts tightly around the courtyard edge (15.32m..35m), tapering smoothly to terrain!
      const u = rand();
      const radius = 15.32 + Math.pow(u, 1.65) * 21.0;
      const theta = rand() * Math.PI * 2;
      const gx = Math.cos(theta) * radius;
      const gz = Math.sin(theta) * radius;
      const gy = sampleTerrainHeight(gx, gz) - 0.04;

      dummy.position.set(gx, gy, gz);
      dummy.rotation.set((rand() - 0.5) * 0.14, rand() * Math.PI * 2, (rand() - 0.5) * 0.14);
      const distFade = 1 - THREE.MathUtils.smoothstep(radius, 25.0, 36.5) * 0.65;
      const s = (0.78 + rand() * 0.68) * distFade;
      dummy.scale.set(s * (0.9 + rand() * 0.3), s, s);
      dummy.updateMatrix();
      grassMesh.setMatrixAt(placed, dummy.matrix);
      phaseAttr[placed] = rand() * Math.PI * 2;
      tintAttr[placed] = rand();
      placed++;
    }
    bladeGeo.setAttribute("aBladePhase", new THREE.InstancedBufferAttribute(phaseAttr, 1));
    bladeGeo.setAttribute("aBladeTint", new THREE.InstancedBufferAttribute(tintAttr, 1));
    grassMesh.instanceMatrix.needsUpdate = true;
    scope.addObject(grassMesh);

    // 4. GPU-Instanced Alpha-Cutout Mediterranean Olive Trees & Real Photogrammetry Mossy Boulders!
    const treeGroup = new THREE.Group();
    treeGroup.name = "meadow_perimeter_trees";
    scope.addObject(treeGroup);

    const treeSpots: Array<{ angle: number; r: number; scale: number; yaw: number }> = [
      { angle: 0.34, r: 22.8, scale: 1.12, yaw: 0.4 },
      { angle: 0.85, r: 25.5, scale: 0.96, yaw: 2.1 },
      { angle: 1.38, r: 24.0, scale: 1.18, yaw: 1.3 },
      { angle: 1.92, r: 21.8, scale: 1.05, yaw: 3.7 },
      { angle: 2.48, r: 27.5, scale: 1.24, yaw: 0.9 },
      { angle: 2.98, r: 22.6, scale: 1.10, yaw: 4.5 },
      { angle: 3.45, r: 25.8, scale: 0.94, yaw: 2.8 },
      { angle: 4.02, r: 26.5, scale: 1.16, yaw: 5.2 },
      { angle: 4.62, r: 21.6, scale: 1.06, yaw: 1.8 },
      { angle: 5.24, r: 28.5, scale: 1.20, yaw: 3.1 },
      { angle: 5.82, r: 23.4, scale: 1.02, yaw: 0.7 },
    ];

    const barkMat = runtime.materials.createDressedStoneMaterial({
      baseColor: "#5b4b3c",
      mortarColor: "#382d23",
      blockSize: [0.18, 0.95],
      polish: 0.05,
      weathering: 0.48,
    });
    const sprigTex = createBotanicalLeafSprigTexture();
    const sprigMat = new THREE.MeshStandardMaterial({
      map: sprigTex,
      alphaTest: 0.42,
      side: THREE.DoubleSide,
      roughness: 0.76,
      metalness: 0.0,
    });
    const sprigGeo = createCrossedSprigGeometry();
    const sprigsPerTree = 34;
    const sprigInstanced = new THREE.InstancedMesh(sprigGeo, sprigMat, treeSpots.length * sprigsPerTree);
    sprigInstanced.name = "meadow_olive_canopies";
    sprigInstanced.castShadow = true;
    sprigInstanced.receiveShadow = true;

    let sprigIdx = 0;
    for (let ti = 0; ti < treeSpots.length; ti++) {
      const spot = treeSpots[ti];
      const tx = Math.cos(spot.angle) * spot.r;
      const tz = Math.sin(spot.angle) * spot.r;
      const ty = sampleTerrainHeight(tx, tz) - 0.1;

      // Gnarled main trunk + 3 spreading primary boughs
      const trunkRoot = new THREE.Group();
      trunkRoot.name = `meadow_tree_trunk_${ti + 1}`;
      trunkRoot.position.set(tx, ty, tz);
      trunkRoot.rotation.y = spot.yaw;
      trunkRoot.scale.setScalar(spot.scale);

      const mainTrunk = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.34, 2.25, 10), barkMat);
      mainTrunk.position.y = 1.1;
      mainTrunk.rotation.z = 0.07;
      mainTrunk.castShadow = true;
      mainTrunk.receiveShadow = true;
      trunkRoot.add(mainTrunk);

      const boughs: Array<[number, number, number, number, number]> = [
        [-0.45, 2.35, 0.25, 0.52, -0.28],
        [0.48, 2.42, -0.22, -0.48, 0.24],
        [0.08, 2.50, 0.45, 0.12, 0.46],
      ];
      for (const [bx, by, bz, rz, rx] of boughs) {
        const bough = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.16, 1.45, 8), barkMat);
        bough.position.set(bx, by, bz);
        bough.rotation.set(rx, 0, rz);
        bough.castShadow = true;
        trunkRoot.add(bough);
      }
      treeGroup.add(trunkRoot);

      // Populate dense organic 3D alpha-cutout olive leaf crown
      for (let si = 0; si < sprigsPerTree; si++) {
        const ca = rand() * Math.PI * 2;
        const cr = Math.pow(rand(), 0.55) * 1.95 * spot.scale;
        const ch = (2.45 + Math.sin((si / sprigsPerTree) * Math.PI) * 1.45 + (rand() - 0.5) * 0.65) * spot.scale;
        dummy.position.set(tx + Math.cos(ca) * cr, ty + ch, tz + Math.sin(ca) * cr);
        dummy.rotation.set((rand() - 0.5) * 0.45, rand() * Math.PI * 2, (rand() - 0.5) * 0.45);
        const ss = (0.78 + rand() * 0.52) * spot.scale;
        dummy.scale.set(ss, ss, ss);
        dummy.updateMatrix();
        sprigInstanced.setMatrixAt(sprigIdx++, dummy.matrix);
      }
    }
    sprigInstanced.instanceMatrix.needsUpdate = true;
    treeGroup.add(sprigInstanced);

    const rockSpots: Array<{ angle: number; r: number; scale: number; yaw: number }> = [
      { angle: 0.22, r: 16.4, scale: 1.15, yaw: 0.5 },
      { angle: 1.48, r: 16.8, scale: 0.95, yaw: 2.2 },
      { angle: 2.74, r: 16.3, scale: 1.25, yaw: 4.1 },
      { angle: 3.65, r: 17.2, scale: 1.05, yaw: 1.4 },
      { angle: 4.88, r: 16.5, scale: 1.18, yaw: 3.5 },
      { angle: 5.98, r: 17.0, scale: 0.90, yaw: 5.0 },
    ];

    // Load locally cached real photogrammetry CC0 mossy boulders & ground rock PBR maps (zero network errors, unique node names!)
    void (async () => {
      const [rockAsset, groundPbr] = await Promise.all([
        runtime.assets.loadModel("rock_moss_set_02", { maxDimension: 2.3, groundBase: true }).catch(() => null),
        runtime.assets.loadPBRMaterial("dry_ground_rocks", { resolution: "1k" }).catch(() => null),
      ]);
      if (disposed) return;

      if (rockAsset) {
        for (let ri = 0; ri < rockSpots.length; ri++) {
          const rs = rockSpots[ri];
          const clone = rockAsset.group.clone(true);
          let subIdx = 0;
          clone.traverse((node) => {
            node.name = `meadow_boulder_${ri + 1}_${subIdx++}`;
          });
          const rx = Math.cos(rs.angle) * rs.r;
          const rz = Math.sin(rs.angle) * rs.r;
          const ry = sampleTerrainHeight(rx, rz) - 0.14;
          clone.position.set(rx, ry, rz);
          clone.rotation.y = rs.yaw;
          clone.scale.multiplyScalar(rs.scale);
          treeGroup.add(clone);
        }
      }

      if (groundPbr && (groundPbr.map || groundPbr.normalMap)) {
        const upgradedTerrainMat = runtime.materials.createStochasticTerrainMaterial({
          lowColor: "#486334",
          highColor: "#6d8545",
          cliffColor: "#787266",
          albedoMap: groundPbr.map,
          normalMap: groundPbr.normalMap,
          textureScale: 0.24,
          cloudShadows: true,
        });
        terrain.material = upgradedTerrainMat;
        terrainMat.dispose();
      }
    })();

    // 5. Radial Dressed Limestone & Travertine Courtyard Deck (radius 15.4m)
    // Consolidate stone materials to minimize TSL pipeline permutations (fast boot & zero hot-swap stall!)
    const deckMat = runtime.materials.createDressedStoneMaterial({
      baseColor: "#d7ccb8",
      mortarColor: "#9c9282",
      radialCourtyard: true,
      blockSize: [0.92, 0.48],
      polish: 0.46,
      weathering: 0.30,
    });
    const courtyardGeo = new THREE.CylinderGeometry(15.3, 15.75, 0.34, 96);
    const courtyard = new THREE.Mesh(courtyardGeo, deckMat);
    courtyard.position.set(0, -0.17, 0);
    courtyard.receiveShadow = true;
    courtyard.name = "stone_courtyard";
    scope.addObject(courtyard);
    runtime.shared.set("courtyardMesh", courtyard);

    // Tall 1.24m monolithic travertine drums for classical columns & architraves (no small brick joints on fluted shafts!)
    const columnStoneMat = runtime.materials.createDressedStoneMaterial({
      baseColor: "#dfd6c5",
      mortarColor: "#a89f8e",
      blockSize: [2.2, 1.24],
      polish: 0.34,
      weathering: 0.26,
    });
    const trimStoneMat = columnStoneMat;

    // Stepped Perimeter Rim & Curved Classical Stone Benches between Column Bays
    const perimeterGroup = new THREE.Group();
    perimeterGroup.name = "courtyard_perimeter_curb";
    const outerCurb = new THREE.Mesh(
      new THREE.TorusGeometry(15.05, 0.22, 12, 96),
      trimStoneMat
    );
    outerCurb.rotation.x = Math.PI / 2;
    outerCurb.scale.set(1, 1, 0.55);
    outerCurb.position.y = 0.06;
    outerCurb.receiveShadow = true;
    outerCurb.castShadow = true;
    perimeterGroup.add(outerCurb);

    // 4 curved stone benches along diagonal quadrants (leaving cardinal walkways clear!)
    for (let b = 0; b < 4; b++) {
      const startAngle = b * (Math.PI / 2) + Math.PI / 8 + 0.16;
      const arcSpan = Math.PI / 4 - 0.32;
      const benchSeat = new THREE.Mesh(
        new THREE.CylinderGeometry(13.95, 13.95, 0.14, 20, 1, false, startAngle, arcSpan),
        columnStoneMat
      );
      // Carve hollow inner radius via thin torus arc for authentic curved exedra bench!
      benchSeat.visible = false;
      const seatArc = new THREE.Mesh(
        new THREE.TorusGeometry(13.85, 0.32, 10, 24, arcSpan),
        trimStoneMat
      );
      seatArc.rotation.x = Math.PI / 2;
      seatArc.rotation.z = -startAngle - arcSpan;
      seatArc.scale.set(1, 1, 0.36);
      seatArc.position.y = 0.48;
      seatArc.castShadow = true;
      seatArc.receiveShadow = true;
      perimeterGroup.add(seatArc);

      for (const legT of [0.12, 0.88]) {
        const la = startAngle + arcSpan * legT;
        const lx = Math.cos(la) * 13.85;
        const lz = Math.sin(la) * 13.85;
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.44, 0.56), trimStoneMat);
        leg.position.set(lx, 0.22, lz);
        leg.rotation.y = -la;
        leg.castShadow = true;
        leg.receiveShadow = true;
        perimeterGroup.add(leg);
        sdfShapes.push({
          kind: "box",
          center: [lx, 0.26, lz],
          halfSize: [0.3, 0.26, 0.3],
          warmth: 0.62,
        });
      }
    }
    scope.addObject(perimeterGroup);

    // 6. 8 Classical Fluted Limestone Columns + Moulded Bases, Capitals & Paired Pergola Architraves
    const shaftGeo = createFlutedShaftGeometry(0.39, 0.46, 3.65, 20);
    const pillarRefs: THREE.Group[] = [];

    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const px = Math.cos(angle) * 13.8;
      const pz = Math.sin(angle) * 13.8;

      const pillarGroup = new THREE.Group();
      pillarGroup.name = `courtyard_pillar_${i + 1}`;
      pillarGroup.position.set(px, 0, pz);

      const plinth = new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.34, 1.32), trimStoneMat);
      plinth.position.y = 0.17;
      plinth.castShadow = true;
      plinth.receiveShadow = true;

      const subPlinth = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.18, 1.12), columnStoneMat);
      subPlinth.position.y = 0.43;
      subPlinth.castShadow = true;
      subPlinth.receiveShadow = true;

      const torusLower = new THREE.Mesh(new THREE.TorusGeometry(0.49, 0.075, 12, 32), columnStoneMat);
      torusLower.rotation.x = Math.PI / 2;
      torusLower.position.y = 0.57;
      torusLower.castShadow = true;

      const shaft = new THREE.Mesh(shaftGeo, columnStoneMat);
      shaft.position.y = 2.42;
      shaft.castShadow = true;
      shaft.receiveShadow = true;

      const echinus = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.40, 0.24, 32), columnStoneMat);
      echinus.position.y = 4.36;
      echinus.castShadow = true;
      echinus.receiveShadow = true;

      const abacus = new THREE.Mesh(new THREE.BoxGeometry(1.26, 0.26, 1.26), trimStoneMat);
      abacus.position.y = 4.61;
      abacus.castShadow = true;
      abacus.receiveShadow = true;

      pillarGroup.add(plinth, subPlinth, torusLower, shaft, echinus, abacus);
      scope.addObject(pillarGroup);
      pillarRefs.push(pillarGroup);

      // Register each column & pedestal into the 3D SDF lighting volume for deep contact AO & moss patina!
      sdfShapes.push(
        {
          kind: "box",
          center: [px, 0.26, pz],
          halfSize: [0.68, 0.26, 0.68],
          warmth: 0.64,
        },
        {
          kind: "cylinder",
          center: [px, 2.45, pz],
          radius: 0.45,
          halfHeight: 2.25,
          warmth: 0.66,
        }
      );

      const body = new CANNON.Body({
        type: CANNON.Body.STATIC,
        shape: new CANNON.Box(new CANNON.Vec3(0.62, 2.4, 0.62)),
        position: new CANNON.Vec3(px, 2.4, pz),
      });
      scope.addBody(body);
    }

    // Paired classical stone architrave lintels linking adjacent colonnade bays (4 pairs)
    const lintelGroup = new THREE.Group();
    lintelGroup.name = "courtyard_architraves";
    for (let pair = 0; pair < 4; pair++) {
      const iA = pair * 2;
      const iB = pair * 2 + 1;
      const aA = (iA / 8) * Math.PI * 2 + Math.PI / 8;
      const aB = (iB / 8) * Math.PI * 2 + Math.PI / 8;
      const pA = new THREE.Vector3(Math.cos(aA) * 13.8, 4.94, Math.sin(aA) * 13.8);
      const pB = new THREE.Vector3(Math.cos(aB) * 13.8, 4.94, Math.sin(aB) * 13.8);
      const mid = pA.clone().add(pB).multiplyScalar(0.5);
      const span = pA.distanceTo(pB) + 1.05;
      const yaw = Math.atan2(pB.x - pA.x, pB.z - pA.z);

      const beam = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.42, span), columnStoneMat);
      beam.position.copy(mid);
      beam.rotation.y = yaw;
      beam.castShadow = true;
      beam.receiveShadow = true;

      const cornice = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.16, span + 0.24), trimStoneMat);
      cornice.position.set(mid.x, mid.y + 0.29, mid.z);
      cornice.rotation.y = yaw;
      cornice.castShadow = true;
      cornice.receiveShadow = true;

      lintelGroup.add(beam, cornice);
    }
    scope.addObject(lintelGroup);

    scope.addSdfShape(sdfShapes);
    runtime.shared.set("courtyardPillars", pillarRefs);

    // Enrich courtyard travertine & columns immediately from locally cached photographed CC0 `sandstone_cracks` PBR maps
    void (async () => {
      const stonePbr = await runtime.assets
        .loadPBRMaterial("sandstone_cracks", { resolution: "1k" })
        .catch(() => runtime.assets.loadPBRMaterial("stone_tiles_02", { resolution: "1k" }).catch(() => null));
      if (disposed || !stonePbr) return;
      if (stonePbr.map || stonePbr.normalMap) {
        const upgradedDeck = runtime.materials.createDressedStoneMaterial({
          baseColor: "#d8cdb9",
          mortarColor: "#9c9282",
          radialCourtyard: true,
          blockSize: [0.92, 0.48],
          polish: 0.48,
          weathering: 0.30,
          albedoMap: stonePbr.map,
          normalMap: stonePbr.normalMap,
          textureScale: 0.34,
        });
        const upgradedColumn = runtime.materials.createDressedStoneMaterial({
          baseColor: "#e1d8c7",
          mortarColor: "#aba190",
          blockSize: [2.2, 1.24],
          polish: 0.34,
          weathering: 0.26,
          albedoMap: stonePbr.map,
          normalMap: stonePbr.normalMap,
          textureScale: 0.36,
        });
        courtyard.material = upgradedDeck;
        deckMat.dispose();
        perimeterGroup.traverse((n) => {
          const m = n as THREE.Mesh;
          if (m.isMesh) m.material = upgradedColumn;
        });
        lintelGroup.traverse((n) => {
          const m = n as THREE.Mesh;
          if (m.isMesh) m.material = upgradedColumn;
        });
        for (const pg of pillarRefs) {
          pg.traverse((n) => {
            const m = n as THREE.Mesh;
            if (m.isMesh) m.material = upgradedColumn;
          });
        }
        columnStoneMat.dispose();
      }
    })();

    // 7. Soft Sunlit Pollen / Bokeh Air Motes (circular Gaussian sprite — never raw pixel squares!)
    const moteCount = 130;
    const motePos = new Float32Array(moteCount * 3);
    const moteNorm = new Float32Array(moteCount * 3);
    const moteUv = new Float32Array(moteCount * 2);
    for (let i = 0; i < moteCount; i++) {
      const a = (i * 2.39996) % (Math.PI * 2);
      const r = 2.5 + ((i * 7.13) % 21);
      motePos[i * 3] = Math.cos(a) * r;
      motePos[i * 3 + 1] = 0.75 + ((i * 1.37) % 4.8);
      motePos[i * 3 + 2] = Math.sin(a) * r;
      moteNorm[i * 3 + 1] = 1;
      moteUv[i * 2] = 0.5;
      moteUv[i * 2 + 1] = 0.5;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute("position", new THREE.BufferAttribute(motePos, 3));
    moteGeo.setAttribute("normal", new THREE.BufferAttribute(moteNorm, 3));
    moteGeo.setAttribute("uv", new THREE.BufferAttribute(moteUv, 2));
    const moteSprite = createSoftBokehSprite();
    const moteMat = new THREE.PointsMaterial({
      color: "#fff6df",
      map: moteSprite,
      size: 0.13,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    motes = new THREE.Points(moteGeo, moteMat);
    motes.name = "ambient_motes";
    scope.addObject(motes);
  },

  update(_dt: number, elapsed: number, runtime: TornusRuntime) {
    const replaced = runtime.shared.get("starterSceneReplaced") as
      | { hideCourtyard?: boolean; hideMeadow?: boolean; hideSky?: boolean }
      | undefined;

    if (motes) {
      motes.visible = !replaced?.hideCourtyard;
      if (motes.visible) {
        motes.rotation.y = elapsed * 0.018;
        motes.position.y = Math.sin(elapsed * 0.42) * 0.1;
      }
    }

    const dist = runtime.camera.position.length();
    const spaceBlend = replaced ? 0 : THREE.MathUtils.smoothstep(dist, 75, 340);
    runtime.shared.set("spaceBlend", spaceBlend);

    const customSky = Boolean(
      replaced?.hideSky ||
        runtime.shared.get("customAtmosphere") ||
        runtime.scene.userData?.__tornusCustomHdriBg ||
        runtime.scene.background instanceof THREE.Texture
    );

    if (skyHandleRef) {
      skyHandleRef.sky.position.copy(runtime.camera.position);
      const showSky = !customSky && spaceBlend < 0.99;
      skyHandleRef.sky.visible = showSky;
    }

    if (!customSky) {
      const fog = runtime.scene.fog as THREE.FogExp2 | null;
      if (fog) {
        fog.density = 0.0038 * (1 - spaceBlend);
        if (spaceBlend > 0.01) {
          fog.color.copy(DAY_FOG).lerp(SPACE_BG, spaceBlend);
        }
      }
      if (runtime.scene.background instanceof THREE.Color) {
        runtime.scene.background.copy(DAY_BG).lerp(SPACE_BG, spaceBlend);
      }
    }

    const meadow = runtime.shared.get("meadowTerrain") as THREE.Mesh | undefined;
    if (meadow) {
      meadow.visible = !replaced?.hideMeadow && dist < 260;
    }
  },
};

export default environmentModule;
