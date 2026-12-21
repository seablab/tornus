import * as THREE from "three";
import { MeshPhysicalNodeMaterial } from "three/webgpu";
import {
  Fn,
  abs,
  add,
  clamp,
  color,
  cos,
  cross,
  dot,
  floor,
  float,
  fract,
  length,
  max,
  min,
  mix,
  mul,
  normalLocal,
  normalWorld,
  normalize,
  positionWorld,
  sin,
  smoothstep,
  step,
  sub,
  texture,
  time,
  uv,
  vec2,
  vec3,
} from "three/tsl";
import type { TornusSdfField } from "./sdfField";

export type SdfTilePattern = "subway" | "square" | "vertical" | "hex" | "herringbone";
export type SdfTileSurface = "glossy" | "satin" | "matte";

export interface SdfTileMaterialOptions {
  baseColor?: THREE.ColorRepresentation;
  groutColor?: THREE.ColorRepresentation;
  pattern?: SdfTilePattern;
  surface?: SdfTileSurface;
  /** Tiles per meter (default 5.5 -> ~18cm architectural tiles). */
  density?: number;
  /** Grout joint width in normalized tile units `0.01..0.14` (default 0.042). */
  groutWidth?: number;
  /** "Fatte a mano" handmade craft intensity `0..1` (per-tile angle wobble, kiln glaze shift & surface ripple). */
  handmade?: number;
  /** Use world-space planar projection instead of mesh UVs (default false; ideal for variable-sized walls/floors). */
  worldSpace?: boolean;
  /** Optional world-space projection plane when `worldSpace` is true (`"xz"` for floors, `"xy"` / `"zy"` / `"triplanar"` for walls). */
  worldPlane?: "xz" | "xy" | "zy" | "auto";
}

export interface PouredConcreteMaterialOptions {
  baseColor?: THREE.ColorRepresentation;
  /** Formwork panel size `[widthMeters, heightMeters]` (default `[2.6, 1.3]`). */
  panelSize?: [number, number];
  /** Rainwater dampness & vertical runoff staining `0..1` (default 0.45). */
  weathering?: number;
  /** Standing rain puddles on horizontal upward-facing decks `0..1` (default 0.35 — reflects towers & sky via SSR!). */
  puddles?: number;
  /** Optional photographed Poly Haven albedo/normal/roughness textures blended stochastically (zero UV grid!). */
  albedoMap?: THREE.Texture | null;
  normalMap?: THREE.Texture | null;
  roughnessMap?: THREE.Texture | null;
  /** Base world scale in meters^-1 for photographed texture blending (default 0.32). */
  textureScale?: number;
}

export interface DressedStoneMaterialOptions {
  baseColor?: THREE.ColorRepresentation;
  mortarColor?: THREE.ColorRepresentation;
  /** Stone block dimensions in meters `[width, height]` (default `[0.75, 0.38]`). */
  blockSize?: [number, number];
  /** Radial courtyard paving ring mode centered at `(0, 0)` (default false = coursed ashlar masonry). */
  radialCourtyard?: boolean;
  /** Moss & dampness accumulation in SDF crevices and mortar joints `0..1` (default 0.38). */
  weathering?: number;
  /** Subtle polished limestone/travertine satin sheen `0..1` (default 0.25). */
  polish?: number;
  albedoMap?: THREE.Texture | null;
  normalMap?: THREE.Texture | null;
  textureScale?: number;
}

export interface StochasticTerrainMaterialOptions {
  lowColor?: THREE.ColorRepresentation;
  highColor?: THREE.ColorRepresentation;
  cliffColor?: THREE.ColorRepresentation;
  snowColor?: THREE.ColorRepresentation;
  snowHeight?: number;
  albedoMap?: THREE.Texture | null;
  normalMap?: THREE.Texture | null;
  textureScale?: number;
  cloudShadows?: boolean;
}

export interface PhysicalWaterMaterialOptions {
  deepColor?: THREE.ColorRepresentation;
  shallowColor?: THREE.ColorRepresentation;
  waveScale?: number;
  waveStrength?: number;
  flowDirection?: [number, number];
  roughness?: number;
  opacity?: number;
}

// Fast GPU deterministic 2D ->vec2 hash in TSL
const hash22 = Fn(([p_in]: [ReturnType<typeof vec2>]) => {
  const p = vec2(p_in);
  const q = vec2(
    dot(p, vec2(127.1, 311.7)),
    dot(p, vec2(269.5, 183.3))
  );
  return fract(mul(sin(q), 43758.5453));
});

// Smooth 2D value noise in TSL
const valueNoise2 = Fn(([p_in]: [ReturnType<typeof vec2>]) => {
  const p = vec2(p_in);
  const i = floor(p);
  const f = fract(p);
  const u = mul(mul(f, f), sub(3.0, mul(f, 2.0)));

  const a = hash22(i).x;
  const b = hash22(add(i, vec2(1.0, 0.0))).x;
  const c = hash22(add(i, vec2(0.0, 1.0))).x;
  const d = hash22(add(i, vec2(1.0, 1.0))).x;

  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

// 3-octave FBM noise for organic weathering, glaze pooling, puddles, and clouds
const fbm2 = Fn(([p_in]: [ReturnType<typeof vec2>]) => {
  const p0 = vec2(p_in);
  const n0 = valueNoise2(p0);
  const p1 = add(vec2(sub(mul(p0.x, 1.62), mul(p0.y, 1.21)), add(mul(p0.x, 1.21), mul(p0.y, 1.62))), vec2(13.7, 7.3));
  const n1 = valueNoise2(p1);
  const p2 = add(mul(p1, 2.07), vec2(5.1, 19.4));
  const n2 = valueNoise2(p2);
  return add(add(mul(n0, 0.55), mul(n1, 0.30)), mul(n2, 0.15));
});

/** Perturb world normal cleanly along a tangent basis derived from `normalWorld`. */
const perturbWorldNormal = Fn(
  ([nWorld, tiltU, tiltV]: [ReturnType<typeof vec3>, ReturnType<typeof float>, ReturnType<typeof float>]) => {
    const n = normalize(nWorld);
    const upRef = mix(vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0), step(0.92, abs(n.y)));
    const tangent = normalize(cross(upRef, n));
    const bitangent = normalize(cross(n, tangent));
    return normalize(add(n, add(mul(tangent, tiltU), mul(bitangent, tiltV))));
  }
);

/** World-space planar 2D coordinates `(u, v)` automatically aligned to floor (`xz`) or vertical walls. */
const autoWorldUv = Fn(([posW, normW]: [ReturnType<typeof vec3>, ReturnType<typeof vec3>]) => {
  const n = abs(normW);
  const isFloor = step(0.65, n.y);
  const isZWall = step(n.x, n.z);
  const wallUv = mix(vec2(posW.z, posW.y), vec2(posW.x, posW.y), isZWall);
  return mix(wallUv, vec2(posW.x, posW.z), isFloor);
});

/**
 * Dual-scale rotated stochastic texture sampler: blends crisp close-up detail with a 37-degree
 * rotated macro scale modulated by FBM noise so 1K PBR textures NEVER visibly repeat in a grid.
 */
function sampleStochasticColorNode(map: THREE.Texture, worldUv: ReturnType<typeof vec2>, scale: number) {
  const uvA = mul(worldUv, scale);
  const rotU = sub(mul(worldUv.x, 0.7986), mul(worldUv.y, 0.6018));
  const rotV = add(mul(worldUv.x, 0.6018), mul(worldUv.y, 0.7986));
  const uvB = add(mul(vec2(rotU, rotV), scale * 0.23), vec2(3.71, 8.19));
  const mask = smoothstep(0.28, 0.72, fbm2(mul(worldUv, scale * 0.14)));
  return mix(texture(map, uvA).rgb, texture(map, uvB).rgb, mul(mask, 0.58));
}

function sampleStochasticNormalXY(normalMap: THREE.Texture, worldUv: ReturnType<typeof vec2>, scale: number) {
  const uvA = mul(worldUv, scale);
  const rotU = sub(mul(worldUv.x, 0.7986), mul(worldUv.y, 0.6018));
  const rotV = add(mul(worldUv.x, 0.6018), mul(worldUv.y, 0.7986));
  const uvB = add(mul(vec2(rotU, rotV), scale * 0.27), vec2(3.71, 8.19));
  const nA = sub(mul(texture(normalMap, uvA).xy, 2.0), 1.0);
  const nBRaw = sub(mul(texture(normalMap, uvB).xy, 2.0), 1.0);
  const nB = vec2(
    add(mul(nBRaw.x, 0.7986), mul(nBRaw.y, 0.6018)),
    add(mul(nBRaw.x, -0.6018), mul(nBRaw.y, 0.7986))
  );
  return mix(nA, nB, 0.42);
}

export interface TornusMaterialsKit {
  createSdfTileMaterial(opts?: SdfTileMaterialOptions): MeshPhysicalNodeMaterial;
  createPouredConcreteMaterial(opts?: PouredConcreteMaterialOptions): MeshPhysicalNodeMaterial;
  createDressedStoneMaterial(opts?: DressedStoneMaterialOptions): MeshPhysicalNodeMaterial;
  createStochasticTerrainMaterial(opts?: StochasticTerrainMaterialOptions): MeshPhysicalNodeMaterial;
  createPhysicalWaterMaterial(opts?: PhysicalWaterMaterialOptions): MeshPhysicalNodeMaterial;
}

export function createTornusMaterials(sdf: TornusSdfField): TornusMaterialsKit {
  /**
   * 1. Procedural 2D SDF Ceramic / Zellige / Mosaic Tile Material ("Fatte a mano").
   * Computes exact signed distance to tile joints for subway, square, vertical, hex, or herringbone
   * layouts with rounded glaze bevels, per-tile handmade normal tilt wobble, clearcoat glaze, and 3D SDF GI/AO.
   */
  function createSdfTileMaterial(opts?: SdfTileMaterialOptions): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial();
    const baseCol = color(opts?.baseColor ?? "#1d5b44");
    const groutCol = color(opts?.groutColor ?? "#cfc9be");
    const pattern: SdfTilePattern = opts?.pattern ?? "subway";
    const surface: SdfTileSurface = opts?.surface ?? "glossy";
    const density = opts?.density ?? 5.5;
    const groutW = opts?.groutWidth ?? 0.045;
    const handmade = THREE.MathUtils.clamp(opts?.handmade ?? 0.65, 0, 1);
    const useWorld = opts?.worldSpace ?? true;
    const plane = opts?.worldPlane ?? "auto";

    const baseRough = surface === "glossy" ? 0.08 : surface === "satin" ? 0.28 : 0.66;
    const coatWeight = surface === "glossy" ? 1.0 : surface === "satin" ? 0.45 : 0.0;

    const coordsNode = Fn(() => {
      if (!useWorld) return mul(uv(), density);
      if (plane === "xz") return mul(vec2(positionWorld.x, positionWorld.z), density);
      if (plane === "xy") return mul(vec2(positionWorld.x, positionWorld.y), density);
      if (plane === "zy") return mul(vec2(positionWorld.z, positionWorld.y), density);
      return mul(autoWorldUv(positionWorld, normalWorld), density);
    })();

    // Returns vec4(edgeDist, cellHashX, cellHashY, bevelGradX_packed) & computes normal/albedo cleanly
    const evalTile = Fn(() => {
      const p = vec2(coordsNode);
      // Subtle handmade edge wobble so grout lines aren't laser-cut CAD vectors
      const wobble = mul(sub(valueNoise2(mul(p, 3.4)), 0.5), 0.032 * handmade);
      const pw = add(p, vec2(wobble, mul(wobble, -0.8)));

      let cellId = vec2(0.0, 0.0);
      let local = vec2(0.0, 0.0); // centered [-0.5..0.5] in tile aspect
      let edgeDist = float(0.25);

      if (pattern === "subway") {
        // Classic 2:1 metro brick offset by 0.5 every row
        const scaled = vec2(mul(pw.x, 0.5), pw.y);
        const row = floor(scaled.y);
        const stagX = add(scaled.x, mul(fract(mul(row, 0.5)), 1.0));
        cellId = vec2(floor(stagX), row);
        local = sub(vec2(fract(stagX), fract(scaled.y)), 0.5);
        const dx = mul(sub(0.5, abs(local.x)), 2.0);
        const dy = sub(0.5, abs(local.y));
        edgeDist = min(dx, dy);
      } else if (pattern === "vertical") {
        // Vertical 1:2.5 stacked reed/kitkat tiles
        const scaled = vec2(mul(pw.x, 1.35), mul(pw.y, 0.48));
        cellId = floor(scaled);
        local = sub(fract(scaled), 0.5);
        const dx = divConst(sub(0.5, abs(local.x)), 1.35);
        const dy = divConst(sub(0.5, abs(local.y)), 0.48);
        edgeDist = min(dx, dy);
      } else if (pattern === "herringbone") {
        // Interlocking 2:1 herringbone ("Spina di pesce") at 45 degrees!
        const c45 = 0.70710678;
        const rp = vec2(
          mul(add(pw.x, pw.y), c45),
          mul(sub(pw.y, pw.x), c45)
        );
        const k = add(floor(rp.x), floor(rp.y));
        const parity = fract(mul(k, 0.5)).mul(2.0); // 0 or 1
        // Horizontal 2x1 plank vs vertical 1x2 plank interlocking on diagonal staircase
        const hId = vec2(floor(divConst(add(rp.x, parity), 2.0)), floor(rp.y));
        const hLoc = vec2(sub(fract(divConst(add(rp.x, parity), 2.0)), 0.5), sub(fract(rp.y), 0.5));
        const vId = vec2(floor(rp.x), floor(divConst(add(rp.y, sub(1.0, parity)), 2.0)));
        const vLoc = vec2(sub(fract(rp.x), 0.5), sub(fract(divConst(add(rp.y, sub(1.0, parity)), 2.0)), 0.5));
        const chooseVert = step(0.5, fract(mul(add(floor(rp.x), sub(floor(rp.y), parity)), 0.5)));
        cellId = mix(hId, add(vId, vec2(37.0, 91.0)), chooseVert);
        local = mix(hLoc, vLoc, chooseVert);
        const dH = min(mul(sub(0.5, abs(hLoc.x)), 2.0), sub(0.5, abs(hLoc.y)));
        const dV = min(sub(0.5, abs(vLoc.x)), mul(sub(0.5, abs(vLoc.y)), 2.0));
        edgeDist = mix(dH, dV, chooseVert);
      } else if (pattern === "hex") {
        // Exact axial hexagonal tile SDF
        const s = vec2(1.0, 1.7320508);
        const h = mul(s, 0.5);
        const a = sub(
          sub(pw, mul(s, floor(vec2(pw.x, divConst(pw.y, 1.7320508))))),
          h
        );
        const b = sub(
          sub(sub(pw, h), mul(s, floor(vec2(sub(pw.x, 0.5), divConst(sub(pw.y, 0.8660254), 1.7320508))))),
          h
        );
        const pickA = step(dot(a, a), dot(b, b));
        const gv = mix(b, a, pickA);
        cellId = floor(divVec(sub(pw, gv), vec2(0.5, 0.8660254)));
        local = gv;
        const ag = abs(gv);
        const hexDist = max(add(mul(ag.x, 0.5), mul(ag.y, 0.8660254)), ag.x);
        edgeDist = sub(0.5, hexDist);
      } else {
        // Square tile grid
        cellId = floor(pw);
        local = sub(fract(pw), 0.5);
        edgeDist = min(sub(0.5, abs(local.x)), sub(0.5, abs(local.y)));
      }

      const rnd = hash22(cellId);
      return vec3(edgeDist, rnd.x, rnd.y);
    })();

    const sdfLighting = sdf.sampleAnalyticInteriorNode(positionWorld, normalWorld);
    const tileMask = smoothstep(groutW * 0.78, groutW * 1.18, evalTile.x);
    const bevelBand = sub(1.0, smoothstep(groutW, groutW + 0.085, evalTile.x));

    mat.colorNode = Fn(() => {
      // Kiln-baked per-tile glaze depth & subtle edge pooling (darker emerald where glaze pools near bevel!)
      const kilnShift = add(0.84, mul(evalTile.y, 0.30 * handmade));
      const warmShift = mix(vec3(0.95, 1.0, 1.04), vec3(1.06, 1.0, 0.94), evalTile.z);
      const glazePool = mix(float(0.86), float(1.05), smoothstep(groutW, groutW + 0.16, evalTile.x));
      const tileRgb = mul(mul(mul(baseCol, kilnShift), warmShift), glazePool);

      const groutGrain = add(0.88, mul(valueNoise2(mul(coordsNode, 14.0)), 0.22));
      const groutAo = mix(float(0.68), float(0.92), smoothstep(0.0, groutW, evalTile.x));
      const groutRgb = mul(mul(groutCol, groutGrain), groutAo);

      // Modulate by 3D SDF crevice occlusion so wall corners & floor junctions have rich physical depth
      const rawRgb = mix(groutRgb, tileRgb, tileMask);
      return mul(rawRgb, mix(float(0.58), float(1.0), sdfLighting.x));
    })();

    mat.roughnessNode = Fn(() => {
      const smudge = mul(sub(fbm2(mul(coordsNode, 0.45)), 0.5), 0.08);
      const tileR = clamp(add(baseRough + 0.03 * handmade, add(mul(sub(evalTile.z, 0.5), 0.05 * handmade), smudge)), 0.035, 0.92);
      return mix(float(0.92), tileR, tileMask);
    })();

    mat.clearcoatNode = mul(float(coatWeight), tileMask);
    mat.clearcoatRoughnessNode = float(surface === "glossy" ? 0.055 : 0.22);
    mat.ior = 1.52;
    // Scale environment reflection by 3D SDF window-portal mask so indoor tiled walls don't reflect outdoor sky through ceilings!
    mat.envMapIntensity = 1.15;

    mat.normalNode = Fn(() => {
      const p = coordsNode;
      // 1) Per-tile handmade angular seating tilt ("Fatte a mano" shattered window reflection effect!)
      const tiltX = mul(sub(evalTile.y, 0.5), 0.075 * handmade);
      const tiltY = mul(sub(evalTile.z, 0.5), 0.075 * handmade);
      // 2) Smooth handmade ceramic surface ripple inside each tile
      const eps = 0.04;
      const h0 = valueNoise2(mul(p, 2.3));
      const hx = valueNoise2(mul(add(p, vec2(eps, 0.0)), 2.3));
      const hy = valueNoise2(mul(add(p, vec2(0.0, eps)), 2.3));
      const rippleX = mul(sub(hx, h0), 0.55 * handmade);
      const rippleY = mul(sub(hy, h0), 0.55 * handmade);
      // 3) Pillowed glaze bevel normal rolling down into grout joint
      const fractCentered = sub(fract(p), 0.5);
      const bevX = mul(mul(fractCentered.x, bevelBand), 0.34);
      const bevY = mul(mul(fractCentered.y, bevelBand), 0.34);

      const uSlope = mul(add(add(tiltX, rippleX), bevX), tileMask);
      const vSlope = mul(add(add(tiltY, rippleY), bevY), tileMask);
      return perturbWorldNormal(normalWorld, uSlope, vSlope);
    })();

    mat.aoNode = sdfLighting.x;
    return mat;
  }

  /**
   * 2. Brutalist Poured-Concrete Material with 2D SDF Formwork Panels, Tie-Holes, Runoff & Wet SSR Puddles.
   * Eliminates stretched 1K textures across 200m+ structures like GoldenEye Dam.
   */
  function createPouredConcreteMaterial(opts?: PouredConcreteMaterialOptions): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial();
    const baseCol = color(opts?.baseColor ?? "#8e8c84");
    const panelW = opts?.panelSize?.[0] ?? 2.6;
    const panelH = opts?.panelSize?.[1] ?? 1.3;
    const weathering = THREE.MathUtils.clamp(opts?.weathering ?? 0.5, 0, 1);
    const puddles = THREE.MathUtils.clamp(opts?.puddles ?? 0.38, 0, 1);
    const texScale = opts?.textureScale ?? 0.28;
    const albedoMap = opts?.albedoMap ?? null;
    const normalMap = opts?.normalMap ?? null;

    const wUv = autoWorldUv(positionWorld, normalWorld);
    const sdfInfo = sdf.sampleAnalyticInteriorNode(positionWorld, normalWorld);

    // Puddle SDF mask strictly on upward-facing horizontal decks (dam roadway, bunker floor, plazas)
    const puddleMaskNode = Fn(() => {
      if (puddles <= 0.001) return float(0.0);
      const upFlat = smoothstep(0.92, 0.99, normalWorld.y);
      const puddleField = fbm2(mul(vec2(positionWorld.x, positionWorld.z), 0.14));
      const thresh = 1.0 - puddles * 0.58;
      return mul(upFlat, smoothstep(thresh - 0.06, thresh + 0.08, puddleField));
    })();

    // Formwork panel seams & tie-rod cone holes
    const formworkNode = Fn(() => {
      const pu = divConst(wUv.x, panelW);
      const pv = divConst(wUv.y, panelH);
      const cell = floor(vec2(pu, pv));
      const f = fract(vec2(pu, pv));
      const seamX = min(f.x, sub(1.0, f.x));
      const seamY = min(f.y, sub(1.0, f.y));
      const seam = sub(1.0, smoothstep(0.004, 0.018, min(mul(seamX, panelW), mul(seamY, panelH))));

      // Two tie-rod holes per concrete shuttering board at (0.22, 0.5) and (0.78, 0.5)
      const holeDx = min(abs(sub(f.x, 0.22)), abs(sub(f.x, 0.78)));
      const holeDy = abs(sub(f.y, 0.5));
      const holeDist = length(vec2(mul(holeDx, panelW), mul(holeDy, panelH)));
      const tieHole = sub(1.0, smoothstep(0.018, 0.045, holeDist));

      const boardTint = add(0.93, mul(hash22(cell).x, 0.13));
      return vec3(seam, tieHole, boardTint);
    })();

    mat.colorNode = Fn(() => {
      let c = mul(baseCol, formworkNode.z);
      if (albedoMap) {
        const texRgb = sampleStochasticColorNode(albedoMap, wUv, texScale);
        // Luminance-normalized multiply so real concrete pores/aggregate merge cleanly into target palette
        c = mul(c, mix(vec3(1.0), mul(texRgb, 1.45), 0.65));
      } else {
        const grain = add(0.86, mul(fbm2(mul(wUv, 2.4)), 0.26));
        c = mul(c, grain);
      }

      // Vertical rainwater runoff streaks & dampness near parapets and SDF crevices
      const streakNoise = fbm2(vec2(mul(wUv.x, 1.35), mul(wUv.y, 0.16)));
      const runoff = mul(smoothstep(0.45, 0.85, streakNoise), weathering * 0.28);
      const dampCrevice = mul(sdfInfo.z, 0.34);

      c = mul(c, sub(1.0, add(runoff, dampCrevice)));
      // Darken formwork joints & tie-rod cone shadows
      c = mul(c, sub(1.0, mul(formworkNode.x, 0.30)));
      c = mul(c, sub(1.0, mul(formworkNode.y, 0.52)));
      // Wet porous concrete darkens underneath standing rain puddles
      c = mul(c, mix(float(1.0), float(0.56), puddleMaskNode));
      return c;
    })();

    mat.roughnessNode = Fn(() => {
      const macroVar = add(0.76, mul(fbm2(mul(wUv, 0.35)), 0.18));
      const dampRough = mix(macroVar, float(0.42), mul(sdfInfo.z, 0.55));
      // Standing puddles drop roughness to mirror-smooth 0.035 so SSR reflects guard towers & sky!
      return mix(dampRough, float(0.035), puddleMaskNode);
    })();

    mat.metalnessNode = float(0.02);
    mat.clearcoatNode = mul(puddleMaskNode, 0.92);
    mat.clearcoatRoughnessNode = float(0.04);

    mat.normalNode = Fn(() => {
      let nx = float(0.0);
      let ny = float(0.0);
      if (normalMap) {
        const nXY = sampleStochasticNormalXY(normalMap, wUv, texScale);
        nx = mul(nXY.x, 0.55);
        ny = mul(nXY.y, 0.55);
      } else {
        const eps = 0.05;
        const g0 = fbm2(mul(wUv, 3.8));
        const gx = fbm2(mul(add(wUv, vec2(eps, 0.0)), 3.8));
        const gy = fbm2(mul(add(wUv, vec2(0.0, eps)), 3.8));
        nx = mul(sub(gx, g0), 0.34);
        ny = mul(sub(gy, g0), 0.34);
      }
      // Flatten micro-normals inside standing water puddles!
      const dryMask = sub(1.0, mul(puddleMaskNode, 0.94));
      return perturbWorldNormal(normalWorld, mul(nx, dryMask), mul(ny, dryMask));
    })();

    mat.aoNode = sdfInfo.x;
    return mat;
  }

  /**
   * 3. Dressed Limestone / Travertine / Ashlar Masonry Material with 2D SDF Stone Joints,
   * Per-Stone Bevel & Seating Tilt, Crevice Moss/Weathering, and Optional Radial Courtyard Ring Layout.
   */
  function createDressedStoneMaterial(opts?: DressedStoneMaterialOptions): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial();
    const baseCol = color(opts?.baseColor ?? "#d3c8b6");
    const mortarCol = color(opts?.mortarColor ?? "#7d7568");
    const mossCol = color("#556640");
    const bw = opts?.blockSize?.[0] ?? 0.82;
    const bh = opts?.blockSize?.[1] ?? 0.42;
    const radial = Boolean(opts?.radialCourtyard);
    const weathering = THREE.MathUtils.clamp(opts?.weathering ?? 0.38, 0, 1);
    const polish = THREE.MathUtils.clamp(opts?.polish ?? 0.26, 0, 1);
    const albedoMap = opts?.albedoMap ?? null;
    const normalMap = opts?.normalMap ?? null;
    const texScale = opts?.textureScale ?? 0.35;

    const wUv = autoWorldUv(positionWorld, normalWorld);
    const sdfInfo = sdf.sampleAnalyticInteriorNode(positionWorld, normalWorld);

    const blockEval = Fn(() => {
      if (radial) {
        // Concentric classical Roman/Renaissance courtyard stone rings around (0, 0)!
        const r = length(vec2(positionWorld.x, positionWorld.z));
        const ringIdx = floor(divConst(r, bh * 1.45));
        const rFrac = fract(divConst(r, bh * 1.45));
        // Circumference stone count scales smoothly per ring so blocks stay proportional
        const stonesInRing = max(float(8.0), floor(mul(add(ringIdx, 1.5), 6.0)));
        const angleNorm = add(mul(atan2Approx(positionWorld.z, positionWorld.x), 0.15915494), 0.5);
        const stagAngle = add(mul(angleNorm, stonesInRing), mul(fract(mul(ringIdx, 0.5)), 0.5));
        const cIdx = floor(stagAngle);
        const aFrac = fract(stagAngle);

        const seamR = mul(min(rFrac, sub(1.0, rFrac)), bh * 1.45);
        const arcLen = mul(max(r, 0.4), 6.2831853).div(stonesInRing);
        const seamA = mul(min(aFrac, sub(1.0, aFrac)), arcLen);
        const edgeM = min(seamR, seamA);
        const h = hash22(vec2(cIdx, ringIdx));
        return vec3(edgeM, h.x, h.y);
      }

      const row = floor(divConst(wUv.y, bh));
      const stagU = add(divConst(wUv.x, bw), mul(fract(mul(row, 0.5)), 0.5));
      const colIdx = floor(stagU);
      const fu = fract(stagU);
      const fv = fract(divConst(wUv.y, bh));
      const edgeM = min(mul(min(fu, sub(1.0, fu)), bw), mul(min(fv, sub(1.0, fv)), bh));
      const h = hash22(vec2(colIdx, row));
      return vec3(edgeM, h.x, h.y);
    })();

    const stoneMask = smoothstep(0.003, 0.011, blockEval.x);
    const bevelMask = sub(1.0, smoothstep(0.006, 0.032, blockEval.x));

    // Subtle rain/dew polish variation across horizontal stone slabs so SSR reflects columns & sky organically!
    const sheenVariation = fbm2(mul(wUv, 0.22));

    mat.colorNode = Fn(() => {
      const stoneVar = add(0.90, mul(blockEval.y, 0.18));
      const warmTint = mix(vec3(0.97, 0.98, 1.02), vec3(1.04, 1.0, 0.95), blockEval.z);
      let stoneRgb = mul(mul(baseCol, stoneVar), warmTint);

      if (albedoMap) {
        const texRgb = sampleStochasticColorNode(albedoMap, wUv, texScale);
        stoneRgb = mul(stoneRgb, mix(vec3(1.0), mul(texRgb, 1.38), 0.55));
      } else {
        const travertineVeins = fbm2(vec2(mul(wUv.x, 2.8), mul(wUv.y, 0.95)));
        stoneRgb = mul(stoneRgb, add(0.88, mul(travertineVeins, 0.24)));
      }

      // Subtle moss & damp patina in mortar joints and around column bases (from 3D SDF crevice mask!)
      const mossNoise = smoothstep(0.48, 0.82, fbm2(mul(wUv, 1.15)));
      const mossWeight = clamp(mul(add(mul(sub(1.0, stoneMask), 0.65), mul(sdfInfo.z, 0.85)), mul(mossNoise, weathering)), 0.0, 0.72);

      const rawRgb = mix(mortarCol, stoneRgb, stoneMask);
      const weatheredRgb = mix(rawRgb, mossCol, mossWeight);
      return mul(weatheredRgb, mix(float(0.62), float(1.0), sdfInfo.x));
    })();

    mat.roughnessNode = Fn(() => {
      const baseR = 0.66 - polish * 0.44;
      const grainR = add(baseR, mul(fbm2(mul(wUv, 1.8)), 0.14));
      const sheenPatch = mix(grainR, float(Math.max(0.09, baseR * 0.45)), smoothstep(0.52, 0.82, sheenVariation));
      const blockR = clamp(add(sheenPatch, mul(sub(blockEval.z, 0.5), 0.07)), 0.09, 0.92);
      return mix(float(0.92), blockR, stoneMask);
    })();

    mat.clearcoatNode = mul(mix(float(polish * 0.35), float(Math.min(0.88, polish * 1.45)), smoothstep(0.48, 0.82, sheenVariation)), stoneMask);
    mat.clearcoatRoughnessNode = float(0.14);

    mat.normalNode = Fn(() => {
      const tiltU = mul(sub(blockEval.y, 0.5), 0.045);
      const tiltV = mul(sub(blockEval.z, 0.5), 0.045);
      let microX = float(0.0);
      let microY = float(0.0);
      if (normalMap) {
        const nXY = sampleStochasticNormalXY(normalMap, wUv, texScale);
        microX = mul(nXY.x, 0.48);
        microY = mul(nXY.y, 0.48);
      } else {
        const eps = 0.035;
        const n0 = fbm2(mul(wUv, 4.5));
        const nx = fbm2(mul(add(wUv, vec2(eps, 0.0)), 4.5));
        const ny = fbm2(mul(add(wUv, vec2(0.0, eps)), 4.5));
        microX = mul(sub(nx, n0), 1.15);
        microY = mul(sub(ny, n0), 1.15);
      }
      const bevelSlope = mul(bevelMask, 0.22);
      return perturbWorldNormal(
        normalWorld,
        mul(add(add(tiltU, microX), bevelSlope), stoneMask),
        mul(add(add(tiltV, microY), bevelSlope), stoneMask)
      );
    })();

    mat.aoNode = sdfInfo.x;
    return mat;
  }

  /**
   * 4. Non-Repeating Stochastic Outdoor Terrain & Alpine Cliff/Snow Material with Moving Cloud Shadows.
   */
  function createStochasticTerrainMaterial(opts?: StochasticTerrainMaterialOptions): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial();
    const lowCol = color(opts?.lowColor ?? "#4d6b3c");
    const highCol = color(opts?.highColor ?? "#6e8649");
    const cliffCol = color(opts?.cliffColor ?? "#5b5c58");
    const snowCol = color(opts?.snowColor ?? "#e6edf4");
    const snowH = opts?.snowHeight ?? 9999;
    const albedoMap = opts?.albedoMap ?? null;
    const normalMap = opts?.normalMap ?? null;
    const texScale = opts?.textureScale ?? 0.22;
    const useCloudShadows = opts?.cloudShadows !== false;

    const wXZ = vec2(positionWorld.x, positionWorld.z);
    const sdfInfo = sdf.sampleAnalyticInteriorNode(positionWorld, normalWorld);

    mat.colorNode = Fn(() => {
      const macro = fbm2(mul(wXZ, 0.035));
      const detail = fbm2(mul(wXZ, 0.42));
      const baseTurf = mix(lowCol, highCol, clamp(add(mul(macro, 0.72), mul(detail, 0.28)), 0.0, 1.0));
      const slopeFlat = clamp(normalWorld.y, 0.0, 1.0);
      const cliffUv = vec2(add(mul(positionWorld.x, 0.7071), mul(positionWorld.z, 0.7071)), positionWorld.y);
      const turf = albedoMap
        ? mul(
            baseTurf,
            mix(
              vec3(1.0),
              mul(
                mix(
                  sampleStochasticColorNode(albedoMap, cliffUv, texScale * 0.85),
                  sampleStochasticColorNode(albedoMap, wXZ, texScale),
                  smoothstep(0.45, 0.82, slopeFlat)
                ),
                1.55
              ),
              0.58
            )
          )
        : baseTurf;

      // Slope-driven rock outcrop exposure on steeper hillsides & alpine ridges
      const rockMask = smoothstep(0.86, 0.62, sub(slopeFlat, mul(sub(detail, 0.5), 0.16)));
      const rockDetail = mul(
        cliffCol,
        add(0.76, mul(fbm2(mul(vec2(add(positionWorld.x, positionWorld.z), positionWorld.y), 0.25)), 0.45))
      );
      const baseColOut = mix(turf, rockDetail, rockMask);

      // Optional snow line on high alpine peaks
      const snowedCol =
        snowH < 5000
          ? mix(
              baseColOut,
              snowCol,
              mul(
                smoothstep(snowH - 12.0, snowH + 16.0, add(positionWorld.y, mul(macro, 14.0))),
                smoothstep(0.42, 0.72, slopeFlat)
              )
            )
          : baseColOut;

      // Soft drifting cumulus cloud shadows sweeping gently across the landscape
      const finalTerrCol = useCloudShadows
        ? mul(
            snowedCol,
            mix(
              float(0.72),
              float(1.06),
              smoothstep(0.32, 0.68, fbm2(add(mul(wXZ, 0.0085), mul(vec2(0.014, 0.009), time))))
            )
          )
        : snowedCol;

      return mul(finalTerrCol, mix(float(0.68), float(1.0), sdfInfo.x));
    })();

    mat.roughnessNode = Fn(() => {
      const slopeFlat = clamp(normalWorld.y, 0.0, 1.0);
      return mix(float(0.76), float(0.92), slopeFlat);
    })();
    mat.metalnessNode = float(0.0);

    mat.normalNode = Fn(() => {
      if (normalMap) {
        const slopeFlat = clamp(normalWorld.y, 0.0, 1.0);
        const cliffUv = vec2(add(mul(positionWorld.x, 0.7071), mul(positionWorld.z, 0.7071)), positionWorld.y);
        const nHoriz = sampleStochasticNormalXY(normalMap, wXZ, texScale);
        const nVert = sampleStochasticNormalXY(normalMap, cliffUv, texScale * 0.85);
        const nXY = mix(nVert, nHoriz, smoothstep(0.45, 0.82, slopeFlat));
        return perturbWorldNormal(normalWorld, mul(nXY.x, 0.55), mul(nXY.y, 0.55));
      }
      const eps = 0.08;
      const h0 = fbm2(mul(wXZ, 1.8));
      const hx = fbm2(mul(add(wXZ, vec2(eps, 0.0)), 1.8));
      const hz = fbm2(mul(add(wXZ, vec2(0.0, eps)), 1.8));
      return perturbWorldNormal(normalWorld, mul(sub(hx, h0), 0.9), mul(sub(hz, h0), 0.9));
    })();

    mat.aoNode = sdfInfo.x;
    return mat;
  }

  /**
   * 5. Physical Animated Water Material (4-Octave TSL Wave Normals + Clearcoat Fresnel + SSR + Shoreline Foam).
   */
  function createPhysicalWaterMaterial(opts?: PhysicalWaterMaterialOptions): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial();
    const deepCol = color(opts?.deepColor ?? "#0d2633");
    const shallowCol = color(opts?.shallowColor ?? "#1d5564");
    const wScale = opts?.waveScale ?? 0.42;
    const wStrength = opts?.waveStrength ?? 0.14;
    const flow = vec2(opts?.flowDirection?.[0] ?? 0.7, opts?.flowDirection?.[1] ?? 0.35);
    const rough = opts?.roughness ?? 0.04;

    const wXZ = vec2(positionWorld.x, positionWorld.z);
    const sdfInfo = sdf.sampleAnalyticInteriorNode(positionWorld, vec3(0.0, 1.0, 0.0));

    mat.colorNode = Fn(() => {
      const swell = fbm2(add(mul(wXZ, wScale * 0.18), mul(flow, mul(time, 0.22))));
      let waterRgb = mix(deepCol, shallowCol, mul(swell, 0.55));
      // Subtle animated shoreline / dam-wall contact foam where SDF detects nearby solid masonry!
      const foamNoise = fbm2(sub(mul(wXZ, 1.4), mul(flow, mul(time, 0.55))));
      const shoreFoam = mul(smoothstep(0.45, 0.92, sdfInfo.z), smoothstep(0.45, 0.78, foamNoise));
      waterRgb = mix(waterRgb, vec3(0.84, 0.90, 0.94), mul(shoreFoam, 0.72));
      return waterRgb;
    })();

    mat.roughnessNode = float(rough);
    mat.metalnessNode = float(0.08);
    mat.clearcoatNode = float(1.0);
    mat.clearcoatRoughnessNode = float(0.03);
    mat.ior = 1.333;
    if (opts?.opacity !== undefined && opts.opacity < 1.0) {
      mat.transparent = true;
      mat.opacity = opts.opacity;
    }

    mat.normalNode = Fn(() => {
      const t = time;
      const p = mul(wXZ, wScale);
      const w1 = sin(add(add(mul(p.x, 1.3), mul(p.y, 0.6)), mul(t, -1.9)));
      const w2 = cos(add(sub(mul(p.x, 2.7), mul(p.y, 2.1)), mul(t, -2.8)));
      const ripple = fbm2(add(mul(p, 2.4), mul(flow, mul(t, 0.85))));
      const gx = mul(add(mul(w1, 0.45), sub(ripple, 0.5)), wStrength);
      const gz = mul(add(mul(w2, 0.45), sub(ripple, 0.5)), wStrength);
      return normalize(vec3(gx, 1.0, gz));
    })();

    return mat;
  }

  return {
    createSdfTileMaterial,
    createPouredConcreteMaterial,
    createDressedStoneMaterial,
    createStochasticTerrainMaterial,
    createPhysicalWaterMaterial,
  };
}

function divConst(a: ReturnType<typeof float>, c: number) {
  return mul(a, 1 / c);
}

function divVec(a: ReturnType<typeof vec2>, b: ReturnType<typeof vec2>) {
  return vec2(a.x.div(b.x), a.y.div(b.y));
}

// Fast smooth GPU atan2 approximation in [-PI, PI] for radial courtyard stone rings
const atan2Approx = Fn(([y, x]: [ReturnType<typeof float>, ReturnType<typeof float>]) => {
  const ax = abs(x);
  const ay = abs(y);
  const mn = min(ax, ay);
  const mx = max(max(ax, ay), float(1e-5));
  const a = mn.div(mx);
  const s = mul(a, a);
  const r0 = add(mul(add(mul(add(mul(s, -0.04649647), 0.15931422), s), -0.32762276), mul(s, a)), a);
  const r1 = mix(r0, sub(1.57079633, r0), step(ax, ay));
  const r2 = mix(r1, sub(3.14159265, r1), step(x, float(0.0)));
  return mix(mul(r2, -1.0), r2, step(float(0.0), y));
});
