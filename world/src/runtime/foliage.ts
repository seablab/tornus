import * as THREE from "three";
import { MeshPhysicalNodeMaterial } from "three/webgpu";
import {
  Fn,
  add,
  attribute,
  cos,
  float,
  mul,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  time,
  vec3,
} from "three/tsl";

export type BotanicalSpecies = "oak" | "birch" | "pine" | "fir" | "olive";
export type FoliageLeafKind = "broadleaf" | "small_ovate" | "conifer_needle" | "olive_lance";

export interface FoliageCardBakeOptions {
  kind?: FoliageLeafKind;
  /** Square RGBA texture resolution in pixels (default 256). */
  size?: number;
  /** Minimum interior pixel fraction with `alpha > 128` (default 0.40). */
  minAlphaCoverage?: number;
  /** Clear transparent outer border margin in pixels so leaf tips never clip straight card edges (default 8). */
  borderMarginPx?: number;
  /** Deterministic integer seed (default 1). */
  seed?: number;
}

export interface FoliageCardBakeResult {
  texture: THREE.DataTexture;
  size: number;
  borderMarginPx: number;
  /** Fraction (`0..1`) of interior pixels whose alpha exceeds `128`. */
  alphaCoverage: number;
  /** Maximum alpha value observed along the outer `borderMarginPx` border frame (must be `0` -> zero clipped tips). */
  maxBorderAlpha: number;
  shootsDrawn: number;
}

export interface ProceduralTreeOptions {
  species?: BotanicalSpecies;
  /** Total tree height in meters (default 8.5). */
  height?: number;
  /** Deterministic variation seed (default 1). */
  seed?: number;
  /** Level of detail `1..4` (`1` = full branch & canopy richness, `4` = lightweight distant crown; default 1). */
  lod?: 1 | 2 | 3 | 4;
  /** Subtle GPU vertex wind sway amplitude `0..1.5` (default 0.35). */
  windStrength?: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
}

export interface ProceduralTreeHandle {
  readonly group: THREE.Group;
  readonly trunkMesh: THREE.Mesh;
  readonly canopyMesh: THREE.Mesh;
  readonly species: BotanicalSpecies;
  readonly height: number;
  readonly crownRadius: number;
  dispose(): void;
}

export interface ProceduralShrubOptions {
  species?: "hedge" | "bush" | "mediterranean_shrub";
  /** Dimensions `[widthX, heightY, depthZ]` in meters (default `[1.8, 1.25, 1.8]`). */
  size?: readonly [number, number, number];
  seed?: number;
  windStrength?: number;
  castShadow?: boolean;
}

export interface TornusFoliageKit {
  /** Bake a crisp procedural leaf/needle twig-spray RGBA `DataTexture` enforcing `>= 40%` alpha coverage and `0` border-edge clipping. */
  bakeFoliageCardTexture(opts?: FoliageCardBakeOptions): FoliageCardBakeResult;
  /** Build a volumetric-normal botanical tree (`oak`, `birch`, `pine`, `fir`, `olive`) sharing cached WebGPU TSL materials across instances. */
  createTree(opts?: ProceduralTreeOptions): ProceduralTreeHandle;
  /** Build a volumetric-normal bush, trimmed architectural hedge, or Mediterranean shrub sharing cached WebGPU foliage shaders. */
  createShrub(opts?: ProceduralShrubOptions): { group: THREE.Group; mesh: THREE.Mesh; dispose(): void };
}

function createMulberry32(seed: number): () => number {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

/**
 * Clean-room coarse 3D grid sky-visibility vertex ambient occlusion (`O(T + V)`, zero raytracing):
 * accumulates canopy leaf-card triangle area into an `8x8x8` crown grid and integrates upper-hemisphere
 * optical depth above each vertex (`skyVis = exp(-0.28 * tau)`), darkening inner/lower boughs while
 * preserving slightly higher green chlorophyll transmittance (`G/R` shifts higher in deep canopy shade).
 */
export function bakeCoarseSkyVisibilityAo(
  positions: readonly number[],
  colors: number[],
  indices: readonly number[],
  gridRes = 8
): { minSkyVis: number; maxSkyVis: number } {
  const vertCount = Math.floor(positions.length / 3);
  if (vertCount === 0 || indices.length < 3) {
    return { minSkyVis: 1, maxSkyVis: 1 };
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const g = Math.max(4, Math.min(16, Math.floor(gridRes)));
  const spanX = Math.max(0.25, maxX - minX + 1e-3);
  const spanY = Math.max(0.25, maxY - minY + 1e-3);
  const spanZ = Math.max(0.25, maxZ - minZ + 1e-3);
  const cellAreaXZ = Math.max(0.02, (spanX / g) * (spanZ / g));
  const areaGrid = new Float32Array(g * g * g);

  const cellIdx = (ix: number, iy: number, iz: number) => (iy * g + iz) * g + ix;
  const toGrid = (val: number, lo: number, span: number) =>
    Math.max(0, Math.min(g - 1, Math.floor(((val - lo) / span) * g)));

  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t] * 3;
    const i1 = indices[t + 1] * 3;
    const i2 = indices[t + 2] * 3;
    const ax = positions[i1] - positions[i0];
    const ay = positions[i1 + 1] - positions[i0 + 1];
    const az = positions[i1 + 2] - positions[i0 + 2];
    const bx = positions[i2] - positions[i0];
    const by = positions[i2 + 1] - positions[i0 + 1];
    const bz = positions[i2 + 2] - positions[i0 + 2];
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    const triArea = 0.5 * Math.hypot(cx, cy, cz);
    const mx = (positions[i0] + positions[i1] + positions[i2]) / 3;
    const my = (positions[i0 + 1] + positions[i1 + 1] + positions[i2 + 1]) / 3;
    const mz = (positions[i0 + 2] + positions[i1 + 2] + positions[i2 + 2]) / 3;
    // Distribute leaf area across triangle centroid + 3 corners so wide cards cover their full footprint cells
    const quarter = triArea * 0.25;
    areaGrid[cellIdx(toGrid(mx, minX, spanX), toGrid(my, minY, spanY), toGrid(mz, minZ, spanZ))] += quarter;
    areaGrid[cellIdx(toGrid(positions[i0], minX, spanX), toGrid(positions[i0 + 1], minY, spanY), toGrid(positions[i0 + 2], minZ, spanZ))] += quarter;
    areaGrid[cellIdx(toGrid(positions[i1], minX, spanX), toGrid(positions[i1 + 1], minY, spanY), toGrid(positions[i1 + 2], minZ, spanZ))] += quarter;
    areaGrid[cellIdx(toGrid(positions[i2], minX, spanX), toGrid(positions[i2 + 1], minY, spanY), toGrid(positions[i2 + 2], minZ, spanZ))] += quarter;
  }

  let minSkyVis = 1;
  let maxSkyVis = 0;
  for (let v = 0; v < vertCount; v++) {
    const vx = positions[v * 3];
    const vy = positions[v * 3 + 1];
    const vz = positions[v * 3 + 2];
    const gx = toGrid(vx, minX, spanX);
    const gy = toGrid(vy, minY, spanY);
    const gz = toGrid(vz, minZ, spanZ);

    // Self-cell partial overhead leaf mass + vertical sky column + 4 upper-diagonal dome neighbors
    let overheadArea = areaGrid[cellIdx(gx, gy, gz)] * 0.35;
    for (let y = gy + 1; y < g; y++) {
      overheadArea += areaGrid[cellIdx(gx, y, gz)];
      if (gx > 0) overheadArea += areaGrid[cellIdx(gx - 1, y, gz)] * 0.22;
      if (gx + 1 < g) overheadArea += areaGrid[cellIdx(gx + 1, y, gz)] * 0.22;
      if (gz > 0) overheadArea += areaGrid[cellIdx(gx, y, gz - 1)] * 0.22;
      if (gz + 1 < g) overheadArea += areaGrid[cellIdx(gx, y, gz + 1)] * 0.22;
    }

    const tau = overheadArea / (cellAreaXZ * 3.4);
    const skyVis = Math.max(0.32, Math.min(1.0, Math.exp(-0.26 * tau)));
    if (skyVis < minSkyVis) minSkyVis = skyVis;
    if (skyVis > maxSkyVis) maxSkyVis = skyVis;

    // Preserves slightly richer green chlorophyll transmittance inside shaded lower boughs
    colors[v * 3] *= 0.52 + 0.48 * skyVis;
    colors[v * 3 + 1] *= 0.60 + 0.40 * skyVis;
    colors[v * 3 + 2] *= 0.48 + 0.52 * skyVis;
  }

  return {
    minSkyVis: Number(minSkyVis.toFixed(4)),
    maxSkyVis: Number(maxSkyVis.toFixed(4)),
  };
}

/**
 * Software SDF botanical leaf/needle twig-spray rasterizer:
 * runs identically in Node unit tests and browser WebGPU without DOM font/canvas differences,
 * guarantees a clean `alpha = 0` outer margin (`borderMarginPx`) so cards never show hard quad edges,
 * and adaptively layers darker under-sprigs + sunlit top shoots until `alphaCoverage >= minAlphaCoverage`.
 */
export function bakeFoliageCardTexture(opts?: FoliageCardBakeOptions): FoliageCardBakeResult {
  const kind: FoliageLeafKind = opts?.kind ?? "broadleaf";
  const size = Math.max(64, Math.min(512, Math.floor(opts?.size ?? 256)));
  const margin = Math.max(4, Math.min(Math.floor(size * 0.12), Math.floor(opts?.borderMarginPx ?? 8)));
  const minCoverage = Math.max(0.15, Math.min(0.78, opts?.minAlphaCoverage ?? 0.41));
  const rand = createMulberry32(opts?.seed ?? 17);

  const data = new Uint8Array(size * size * 4);
  const interiorMin = margin;
  const interiorMax = size - 1 - margin;
  const interiorPixels = Math.max(1, (interiorMax - interiorMin + 1) * (interiorMax - interiorMin + 1));

  const palette: Record<
    FoliageLeafKind,
    { dark: [number, number, number]; lit: [number, number, number]; stem: [number, number, number]; aspect: number }
  > = {
    broadleaf: { dark: [38, 68, 30], lit: [108, 152, 66], stem: [74, 58, 40], aspect: 1.85 },
    small_ovate: { dark: [46, 82, 34], lit: [132, 174, 72], stem: [92, 82, 66], aspect: 1.65 },
    conifer_needle: { dark: [22, 50, 30], lit: [64, 112, 60], stem: [70, 52, 36], aspect: 5.6 },
    olive_lance: { dark: [52, 74, 46], lit: [144, 162, 120], stem: [80, 68, 52], aspect: 3.35 },
  };
  const pal = palette[kind];

  const stampPixel = (px: number, py: number, r: number, g: number, b: number, a01: number) => {
    if (px < interiorMin || px > interiorMax || py < interiorMin || py > interiorMax) return;
    const idx = (py * size + px) * 4;
    const a255 = clampByte(a01 * 255);
    if (a255 <= 4) return;
    const prevA = data[idx + 3] / 255;
    const srcA = a255 / 255;
    const outA = srcA + prevA * (1 - srcA);
    if (outA <= 1e-5) return;
    data[idx] = clampByte((r * srcA + data[idx] * prevA * (1 - srcA)) / outA);
    data[idx + 1] = clampByte((g * srcA + data[idx + 1] * prevA * (1 - srcA)) / outA);
    data[idx + 2] = clampByte((b * srcA + data[idx + 2] * prevA * (1 - srcA)) / outA);
    data[idx + 3] = clampByte(outA * 255);
  };

  const drawSegment = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    halfWidth: number,
    col: readonly [number, number, number]
  ) => {
    const minX = Math.max(interiorMin, Math.floor(Math.min(x0, x1) - halfWidth - 1));
    const maxX = Math.min(interiorMax, Math.ceil(Math.max(x0, x1) + halfWidth + 1));
    const minY = Math.max(interiorMin, Math.floor(Math.min(y0, y1) - halfWidth - 1));
    const maxY = Math.min(interiorMax, Math.ceil(Math.max(y0, y1) + halfWidth + 1));
    const dx = x1 - x0;
    const dy = y1 - y0;
    const lenSq = Math.max(1e-4, dx * dx + dy * dy);
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / lenSq));
        const dist = Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy));
        const w = halfWidth * (1 - 0.45 * t);
        if (dist <= w + 1.0) {
          const cov = Math.max(0, Math.min(1, w + 0.65 - dist));
          stampPixel(x, y, col[0], col[1], col[2], cov);
        }
      }
    }
  };

  const drawLeafBlade = (cx: number, cy: number, angle: number, lengthPx: number, light01: number) => {
    const halfLen = lengthPx * 0.5;
    const halfWid = Math.max(1.6, halfLen / pal.aspect);
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    // Safe bounding radius kept strictly inside `[interiorMin + 2, interiorMax - 2]`
    const safeR = halfLen + 2;
    const clampedCx = Math.max(interiorMin + safeR, Math.min(interiorMax - safeR, cx));
    const clampedCy = Math.max(interiorMin + safeR, Math.min(interiorMax - safeR, cy));

    const minX = Math.max(interiorMin, Math.floor(clampedCx - safeR));
    const maxX = Math.min(interiorMax, Math.ceil(clampedCx + safeR));
    const minY = Math.max(interiorMin, Math.floor(clampedCy - safeR));
    const maxY = Math.min(interiorMax, Math.ceil(clampedCy + safeR));

    for (let y = minY; y <= maxY; y++) {
      const dy = y - clampedCy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - clampedCx;
        const u = (dx * cosA + dy * sinA) / halfLen; // -1..1 along blade
        if (Math.abs(u) > 1.04) continue;
        // Pointed botanical silhouette (`(1 - u^2)^0.72`)
        const profile = Math.pow(Math.max(0, 1 - u * u), kind === "conifer_needle" ? 0.42 : 0.72);
        const vAbs = Math.abs(-dx * sinA + dy * cosA);
        const maxV = halfWid * profile;
        if (vAbs <= maxV + 0.9) {
          const alpha = Math.max(0, Math.min(1, maxV + 0.55 - vAbs));
          const tipSun = Math.max(0, Math.min(1, light01 + u * 0.16 - (vAbs / Math.max(1, halfWid)) * 0.12));
          const midVein = vAbs < 0.85 && kind !== "conifer_needle" ? 0.09 : 0;
          const tCol = Math.min(1, tipSun + midVein);
          const r = pal.dark[0] + (pal.lit[0] - pal.dark[0]) * tCol;
          const g = pal.dark[1] + (pal.lit[1] - pal.dark[1]) * tCol;
          const b = pal.dark[2] + (pal.lit[2] - pal.dark[2]) * tCol;
          stampPixel(x, y, r, g, b, alpha);
        }
      }
    }
  };

  // Delicate forked woody twig skeleton (main shoot + two spreading upper fork twigs)
  const mainTopX = size * (0.5 + (rand() - 0.5) * 0.08);
  drawSegment(size * 0.5, size * 0.10, mainTopX, size * 0.84, size * 0.011, pal.stem);
  drawSegment(size * 0.5, size * 0.34, size * 0.24, size * 0.68, size * 0.008, pal.stem);
  drawSegment(size * 0.5, size * 0.36, size * 0.76, size * 0.70, size * 0.008, pal.stem);

  const measureCoverage = (): number => {
    let solid = 0;
    for (let y = interiorMin; y <= interiorMax; y++) {
      for (let x = interiorMin; x <= interiorMax; x++) {
        if (data[(y * size + x) * 4 + 3] > 128) solid++;
      }
    }
    return solid / interiorPixels;
  };

  let shootsDrawn = 0;
  const drawSprigCluster = (layerLightBase: number, count: number) => {
    for (let s = 0; s < count; s++) {
      shootsDrawn++;
      // Radiate crisp branching sub-twigs across an airy organic crown spray so outer leaves separate sharply against sky
      const side = s % 2 === 0 ? 1 : -1;
      const hFrac = 0.16 + 0.72 * Math.pow(rand(), 0.82);
      const sx = size * (0.5 + (rand() - 0.5) * 0.24);
      const sy = size * hFrac;
      const branchLen = size * (0.16 + 0.24 * (1 - Math.abs(hFrac - 0.54)));
      const bAngle = Math.PI * 0.5 + side * (0.38 + rand() * 0.72) + (rand() - 0.5) * 0.25;
      const ex = Math.max(interiorMin + margin + 2, Math.min(interiorMax - margin - 2, sx + Math.cos(bAngle) * branchLen));
      const ey = Math.max(interiorMin + margin + 2, Math.min(interiorMax - margin - 2, sy + Math.sin(bAngle) * branchLen * 0.72));
      drawSegment(sx, sy, ex, ey, size * 0.005, pal.stem);

      // Finer individual botanical leaf blades (instead of oversized overlapping paddles!)
      const leavesPerShoot = kind === "conifer_needle" ? 22 : kind === "olive_lance" ? 13 : 11;
      const bladeLen =
        kind === "conifer_needle"
          ? size * (0.085 + rand() * 0.038)
          : kind === "olive_lance"
            ? size * (0.088 + rand() * 0.032)
            : kind === "small_ovate"
              ? size * (0.072 + rand() * 0.028)
              : size * (0.088 + rand() * 0.034);

      for (let l = 0; l < leavesPerShoot; l++) {
        const t = (l + 0.25) / leavesPerShoot;
        const lx = sx + (ex - sx) * t + (rand() - 0.5) * size * 0.025;
        const ly = sy + (ey - sy) * t + (rand() - 0.5) * size * 0.025;
        const fan = (l % 2 === 0 ? 1 : -1) * (0.46 + rand() * 0.42);
        // Stronger light-to-shadow modulation across individual blades for lacy botanical sparkle
        const light = Math.max(0.04, Math.min(0.98, layerLightBase + hFrac * 0.24 + (l % 2 === 0 ? 0.11 : -0.09) + (rand() - 0.5) * 0.18));
        drawLeafBlade(lx, ly, bAngle + fan, bladeLen * (1.08 - 0.30 * t), light);
      }
    }
  };

  // Pass 1: Deep shaded under-twigs, mid-canopy shoots, then sunlit silvery-tip outer shoots
  drawSprigCluster(0.10, kind === "conifer_needle" ? 14 : 14);
  drawSprigCluster(0.38, kind === "conifer_needle" ? 14 : 15);
  drawSprigCluster(0.64, kind === "conifer_needle" ? 12 : 12);

  // Pass 2: Adaptive coverage guarantee (`alphaCoverage >= minCoverage`)
  let coverage = measureCoverage();
  let guard = 0;
  while (coverage < minCoverage && guard < 24) {
    guard++;
    drawSprigCluster(0.28 + 0.42 * (guard / 24), 5);
    coverage = measureCoverage();
  }

  let maxBorderAlpha = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const onBorder = x < margin || x >= size - margin || y < margin || y >= size - margin;
      if (onBorder) {
        const a = data[(y * size + x) * 4 + 3];
        if (a > maxBorderAlpha) maxBorderAlpha = a;
      }
    }
  }

  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;

  return {
    texture,
    size,
    borderMarginPx: margin,
    alphaCoverage: Number(coverage.toFixed(4)),
    maxBorderAlpha,
    shootsDrawn,
  };
}

interface SpeciesProfile {
  leaf: FoliageLeafKind;
  barkColor: string;
  trunkRatio: number;
  crownBaseFrac: number;
  spreadRatio: number;
  lobes: number;
  coniferPow?: number;
  droop?: number;
}

const SPECIES_PROFILES: Record<BotanicalSpecies, SpeciesProfile> = {
  oak: {
    leaf: "broadleaf",
    barkColor: "#544537",
    trunkRatio: 0.036,
    crownBaseFrac: 0.24,
    spreadRatio: 0.88,
    lobes: 9,
  },
  birch: {
    leaf: "small_ovate",
    barkColor: "#d9d4cb",
    trunkRatio: 0.019,
    crownBaseFrac: 0.32,
    spreadRatio: 0.48,
    lobes: 8,
  },
  pine: {
    leaf: "conifer_needle",
    barkColor: "#5c4232",
    trunkRatio: 0.028,
    crownBaseFrac: 0.3,
    spreadRatio: 0.46,
    lobes: 7,
    coniferPow: 0.66,
    droop: 0.22,
  },
  fir: {
    leaf: "conifer_needle",
    barkColor: "#483a30",
    trunkRatio: 0.025,
    crownBaseFrac: 0.12,
    spreadRatio: 0.42,
    lobes: 8,
    coniferPow: 0.9,
    droop: 0.52,
  },
  olive: {
    leaf: "olive_lance",
    barkColor: "#63584b",
    trunkRatio: 0.042,
    crownBaseFrac: 0.26,
    spreadRatio: 0.92,
    lobes: 8,
  },
};

export function createTornusFoliage(): TornusFoliageKit {
  // Pipeline-sharing cache ("many shapes, few shaders"): all trees of a leaf/bark class reuse 1 compiled WebGPU TSL program!
  const cardCache = new Map<FoliageLeafKind, FoliageCardBakeResult>();
  const canopyMaterialCache = new Map<string, MeshPhysicalNodeMaterial>();
  const barkMaterialCache = new Map<string, MeshPhysicalNodeMaterial>();

  const getSharedCard = (kind: FoliageLeafKind): FoliageCardBakeResult => {
    let hit = cardCache.get(kind);
    if (!hit) {
      // Crisp 384px botanical sprig texture (2.25x finer leaf detail than 256px while fast to bake & light on VRAM)
      hit = bakeFoliageCardTexture({ kind, size: 384, borderMarginPx: 12, seed: kind.length * 37 + 11 });
      cardCache.set(kind, hit);
    }
    return hit;
  };

  const barkTexCache = new Map<string, THREE.DataTexture>();
  const getSharedBarkTexture = (species: BotanicalSpecies, hexColor: string): THREE.DataTexture => {
    const key = `${species}:${hexColor}`;
    let tex = barkTexCache.get(key);
    if (tex) return tex;
    const w = 128;
    const h = 128;
    const data = new Uint8Array(w * h * 4);
    const base = new THREE.Color(hexColor);
    const r0 = Math.round(base.r * 255);
    const g0 = Math.round(base.g * 255);
    const b0 = Math.round(base.b * 255);
    const rand = createMulberry32(species.length * 91 + 7);
    const colNoise = new Float32Array(w);
    for (let x = 0; x < w; x++) colNoise[x] = rand();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Organic vertical furrowed bark ridges (or horizontal lenticels on birch)
        const nx = (x / w) * Math.PI * 2;
        const ny = (y / h) * Math.PI * 2;
        let ridge: number;
        if (species === "birch") {
          const lenticel = Math.sin(ny * 14 + Math.sin(nx * 3) * 1.4) > 0.86 ? -0.34 : 0;
          ridge = 0.94 + lenticel + (rand() - 0.5) * 0.06;
        } else {
          const warp = Math.sin(ny * 3 + Math.cos(nx * 4) * 1.2) * 1.6;
          const furrow = Math.sin(nx * 14 + warp) * 0.16 + Math.sin(nx * 29 - warp * 0.7) * 0.08;
          const gnarl = (colNoise[(x + Math.floor(Math.sin(ny * 2) * 3) + w) % w] - 0.5) * 0.14;
          ridge = 0.86 + furrow + gnarl + (rand() - 0.5) * 0.05;
        }
        const idx = (y * w + x) * 4;
        data[idx] = clampByte(r0 * ridge);
        data[idx + 1] = clampByte(g0 * ridge);
        data[idx + 2] = clampByte(b0 * ridge);
        data[idx + 3] = 255;
      }
    }
    tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(2, 3);
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    barkTexCache.set(key, tex);
    return tex;
  };

  const getSharedCanopyMaterial = (kind: FoliageLeafKind, windStrength: number): MeshPhysicalNodeMaterial => {
    const bucketWind = Number((Math.round(windStrength * 10) / 10).toFixed(1));
    const key = `${kind}:${bucketWind}`;
    let mat = canopyMaterialCache.get(key);
    if (!mat) {
      const card = getSharedCard(kind);
      mat = new MeshPhysicalNodeMaterial({
        map: card.texture,
        alphaTest: 0.44,
        side: THREE.DoubleSide,
        roughness: kind === "olive_lance" ? 0.78 : 0.84,
        metalness: 0.0,
        specularIntensity: 0.2,
        vertexColors: true,
      });
      if (bucketWind > 0.01) {
        const amp = float(bucketWind * 0.085);
        mat.positionNode = Fn(() => {
          const pLoc = positionLocal;
          const pWorld = positionWorld;
          const heightWeight = smoothstep(0.6, 5.5, pLoc.y);
          const phase = add(mul(time, 1.85), add(mul(pWorld.x, 0.37), mul(pWorld.z, 0.41)));
          const swayX = mul(mul(sin(phase), amp), heightWeight);
          const swayZ = mul(mul(cos(mul(phase, 0.83)), mul(amp, 0.75)), heightWeight);
          return add(pLoc, vec3(swayX, float(0.0), swayZ));
        })();
      }
      canopyMaterialCache.set(key, mat);
    }
    return mat;
  };

  const getSharedBarkMaterial = (species: BotanicalSpecies, hexColor: string): MeshPhysicalNodeMaterial => {
    const key = `${species}:${hexColor}`;
    let mat = barkMaterialCache.get(key);
    if (!mat) {
      const barkTex = getSharedBarkTexture(species, hexColor);
      mat = new MeshPhysicalNodeMaterial({
        color: new THREE.Color("#ffffff"),
        map: barkTex,
        roughness: species === "birch" ? 0.72 : 0.90,
        metalness: 0.0,
        vertexColors: true,
      });
      barkMaterialCache.set(key, mat);
    }
    return mat;
  };

  function appendTube(
    positions: number[],
    normals: number[],
    uvs: number[],
    colors: number[],
    indices: number[],
    pathPts: readonly THREE.Vector3[],
    radii: readonly number[],
    sides: number,
    baseTint: THREE.Color
  ): void {
    if (pathPts.length < 2) return;
    const ringStarts: number[] = [];
    const upHint = new THREE.Vector3(0, 1, 0.02).normalize();

    for (let i = 0; i < pathPts.length; i++) {
      const p = pathPts[i];
      const tangent =
        i === 0
          ? new THREE.Vector3().subVectors(pathPts[1], pathPts[0]).normalize()
          : i === pathPts.length - 1
            ? new THREE.Vector3().subVectors(pathPts[i], pathPts[i - 1]).normalize()
            : new THREE.Vector3().subVectors(pathPts[i + 1], pathPts[i - 1]).normalize();
      const side = new THREE.Vector3().crossVectors(tangent, upHint);
      if (side.lengthSq() < 1e-5) side.set(1, 0, 0);
      side.normalize();
      const ortho = new THREE.Vector3().crossVectors(tangent, side).normalize();
      const r = radii[Math.min(i, radii.length - 1)];

      const startVert = positions.length / 3;
      ringStarts.push(startVert);
      const vCoord = (i / Math.max(1, pathPts.length - 1)) * 3.0;
      const shade = 0.78 + 0.22 * (i / Math.max(1, pathPts.length - 1));

      for (let k = 0; k <= sides; k++) {
        const theta = (k / sides) * Math.PI * 2;
        const nx = side.x * Math.cos(theta) + ortho.x * Math.sin(theta);
        const ny = side.y * Math.cos(theta) + ortho.y * Math.sin(theta);
        const nz = side.z * Math.cos(theta) + ortho.z * Math.sin(theta);
        positions.push(p.x + nx * r, p.y + ny * r, p.z + nz * r);
        normals.push(nx, ny, nz);
        uvs.push(k / sides, vCoord);
        colors.push(baseTint.r * shade, baseTint.g * shade, baseTint.b * shade);
      }
    }

    const stride = sides + 1;
    for (let i = 0; i < ringStarts.length - 1; i++) {
      const r0 = ringStarts[i];
      const r1 = ringStarts[i + 1];
      for (let k = 0; k < sides; k++) {
        const a = r0 + k;
        const b = r0 + k + 1;
        const c = r1 + k + 1;
        const d = r1 + k;
        indices.push(a, c, b, a, d, c);
      }
    }
  }

  function appendVolumetricCard(
    positions: number[],
    normals: number[],
    uvs: number[],
    colors: number[],
    indices: number[],
    foot: THREE.Vector3,
    upDir: THREE.Vector3,
    faceDir: THREE.Vector3,
    width: number,
    height: number,
    crownCenter: THREE.Vector3,
    crownRadii: THREE.Vector3,
    shadeMul: number,
    tint: THREE.Color
  ): void {
    const xAxis = new THREE.Vector3().crossVectors(upDir, faceDir);
    if (xAxis.lengthSq() < 1e-5) xAxis.set(1, 0, 0);
    xAxis.normalize();

    const halfW = width * 0.5;
    const p0 = new THREE.Vector3().copy(foot).addScaledVector(xAxis, -halfW);
    const p1 = new THREE.Vector3().copy(foot).addScaledVector(xAxis, halfW);
    const p2 = new THREE.Vector3().copy(p1).addScaledVector(upDir, height);
    const p3 = new THREE.Vector3().copy(p0).addScaledVector(upDir, height);

    const corners = [p0, p1, p2, p3];
    const cornerUvs: ReadonlyArray<readonly [number, number]> = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    const baseIdx = positions.length / 3;

    for (let i = 0; i < 4; i++) {
      const pt = corners[i];
      positions.push(pt.x, pt.y, pt.z);
      // Outward ellipsoidal crown normal so all crossing cards shade as one cohesive 3D botanical volume!
      const vn = new THREE.Vector3(
        (pt.x - crownCenter.x) / Math.max(0.25, crownRadii.x),
        (pt.y - crownCenter.y) / Math.max(0.25, crownRadii.y) + 0.32,
        (pt.z - crownCenter.z) / Math.max(0.25, crownRadii.z)
      ).normalize();
      normals.push(vn.x, vn.y, vn.z);
      uvs.push(cornerUvs[i][0], cornerUvs[i][1]);
      colors.push(tint.r * shadeMul, tint.g * shadeMul, tint.b * shadeMul);
    }

    indices.push(baseIdx, baseIdx + 1, baseIdx + 2, baseIdx, baseIdx + 2, baseIdx + 3);
  }

  function createTree(opts?: ProceduralTreeOptions): ProceduralTreeHandle {
    const species: BotanicalSpecies = opts?.species ?? "oak";
    const profile = SPECIES_PROFILES[species];
    const H = Math.max(2.2, opts?.height ?? 8.5);
    const lod = opts?.lod ?? 1;
    const rand = createMulberry32(opts?.seed ?? 101);
    const windStrength = opts?.windStrength ?? 0.35;
    const castShadow = opts?.castShadow ?? true;
    const receiveShadow = opts?.receiveShadow ?? true;

    const r0 = H * profile.trunkRatio;
    const yb = H * profile.crownBaseFrac;
    const crownW = H * profile.spreadRatio * 0.5;
    const crownCenter = new THREE.Vector3(0, (yb + H) * 0.5, 0);
    const crownRadii = new THREE.Vector3(crownW, Math.max(0.6, (H - yb) * 0.5), crownW);

    const tPos: number[] = [];
    const tNorm: number[] = [];
    const tUv: number[] = [];
    const tCol: number[] = [];
    const tIdx: number[] = [];
    const barkTint = new THREE.Color("#ffffff");

    const cPos: number[] = [];
    const cNorm: number[] = [];
    const cUv: number[] = [];
    const cCol: number[] = [];
    const cIdx: number[] = [];
    const leafTint = new THREE.Color().setHSL((rand() - 0.5) * 0.03, 0.04, 0.96);

    // Scale foliage sprig cards proportionally to crown size so compact 4-6m olive trees stay feathery instead of 2m paper slabs!
    const cardSize = Math.max(0.58, Math.min(1.48, (0.48 + lod * 0.14) * Math.sqrt(Math.max(0.45, crownW))));

    if (profile.droop !== undefined && profile.coniferPow !== undefined) {
      // Conifer architecture: straight tapered spire + whorled drooping bough tiers
      appendTube(
        tPos,
        tNorm,
        tUv,
        tCol,
        tIdx,
        [new THREE.Vector3(0, -0.15, 0), new THREE.Vector3(0, H * 0.48, 0), new THREE.Vector3(0, H * 0.96, 0)],
        [r0 * 1.35, r0 * 0.78, r0 * 0.14],
        lod <= 2 ? 7 : 5,
        barkTint
      );

      const tierStep = [0, 0.95, 1.35, 2.1, 3.0][lod];
      const tiers = Math.max(4, Math.round((H - yb) / tierStep));
      for (let i = 0; i < tiers; i++) {
        const t = i / tiers;
        const rim = crownW * Math.pow(1 - t, profile.coniferPow) + 0.32;
        const perTier = Math.max(5, Math.ceil((4.6 * rim) / cardSize));
        for (let j = 0; j < perTier; j++) {
          const az = ((j + rand() * 0.55) / perTier) * Math.PI * 2 + t * 2.7;
          const out = new THREE.Vector3(
            Math.cos(az),
            -profile.droop * (0.45 + rand() * 0.75),
            Math.sin(az)
          ).normalize();
          const reach = rim * (0.82 + rand() * 0.34);
          const stepS = Math.min(cardSize, reach);
          for (let k = 0; k < reach; k += stepS * 0.78) {
            const foot = new THREE.Vector3(0, yb + (H - yb) * t, 0).addScaledVector(out, k);
            const shade = 0.68 + 0.26 * t + rand() * 0.08;
            const face = new THREE.Vector3(0, 1, 0).addScaledVector(out, 0.28).normalize();
            appendVolumetricCard(
              cPos,
              cNorm,
              cUv,
              cCol,
              cIdx,
              foot,
              out,
              face,
              stepS,
              stepS * 1.08,
              crownCenter,
              crownRadii,
              shade,
              leafTint
            );
            if (lod <= 2) {
              appendVolumetricCard(
                cPos,
                cNorm,
                cUv,
                cCol,
                cIdx,
                foot,
                out,
                new THREE.Vector3(-out.z, 0.55, out.x).normalize(),
                stepS * 0.92,
                stepS * 0.95,
                crownCenter,
                crownRadii,
                shade * 0.88,
                leafTint
              );
            }
          }
        }
      }
      // Conifer leader apex tuft wrapping `0.84*H .. 1.02*H` so the top trunk spire never pokes out bare
      const leaderSprays = lod <= 2 ? 6 : 4;
      const leaderSize = Math.max(0.75, cardSize * 0.72);
      for (let m = 0; m < leaderSprays; m++) {
        const az = (m / leaderSprays) * Math.PI * 2 + rand() * 0.35;
        const frac = m / Math.max(1, leaderSprays - 1);
        const foot = new THREE.Vector3(0, H * (0.83 + 0.11 * frac), 0);
        const upAxis = new THREE.Vector3(Math.cos(az) * 0.42, 0.91, Math.sin(az) * 0.42).normalize();
        const faceAxis = new THREE.Vector3(-Math.sin(az), 0.35, Math.cos(az)).normalize();
        const s = leaderSize * (1.0 - 0.22 * frac);
        appendVolumetricCard(cPos, cNorm, cUv, cCol, cIdx, foot, upAxis, faceAxis, s, s * 1.15, crownCenter, crownRadii, 0.94, leafTint);
      }
    } else {
      // Broadleaf / Mediterranean architecture: gently curved trunk, forked primary limbs, and Fibonacci crown lobes
      const leanX = (rand() - 0.5) * r0 * 5.0;
      const leanZ = (rand() - 0.5) * r0 * 5.0;
      appendTube(
        tPos,
        tNorm,
        tUv,
        tCol,
        tIdx,
        [
          new THREE.Vector3(0, -0.15, 0),
          new THREE.Vector3(leanX * 0.3, yb * 0.55, leanZ * 0.3),
          new THREE.Vector3(leanX * 0.7, yb, leanZ * 0.7),
          new THREE.Vector3(leanX, crownCenter.y, leanZ),
        ],
        [r0 * 1.55, r0 * 1.12, r0 * 0.88, r0 * 0.42],
        lod <= 2 ? 7 : 5,
        barkTint
      );

      const lobeCount = lod >= 4 ? Math.ceil(profile.lobes * 0.5) : profile.lobes;
      const lw = crownW * 0.46;
      const lv = crownRadii.y * 0.52;
      const lobes: Array<{ center: THREE.Vector3; scale: number }> = [
        { center: new THREE.Vector3(0, H - lv * 0.85, 0), scale: 1.0 },
        { center: new THREE.Vector3(0, crownCenter.y - lv * 0.35, 0), scale: 1.35 },
      ];

      for (let i = 1; i < lobeCount; i++) {
        const golden = i * 2.39996 + rand() * 0.42;
        const yNorm = 1 - (i / Math.max(1, lobeCount - 1)) * 1.85;
        const ring = (crownW - lw * 0.75) * Math.sqrt(Math.max(0.12, 1 - Math.min(0.92, yNorm * yNorm)));
        const lc = new THREE.Vector3(
          Math.cos(golden) * ring,
          crownCenter.y + yNorm * (crownRadii.y - lv * 0.65),
          Math.sin(golden) * ring
        );
        const branchStart = new THREE.Vector3(
          leanX * 0.7,
          yb * 0.92 + (crownCenter.y - yb) * rand() * 0.5,
          leanZ * 0.7
        );
        if (lod <= 3) {
          const mid = new THREE.Vector3().lerpVectors(branchStart, lc, 0.48);
          mid.y -= 0.18;
          const branchEnd = new THREE.Vector3().lerpVectors(branchStart, lc, 0.86);
          appendTube(
            tPos,
            tNorm,
            tUv,
            tCol,
            tIdx,
            [branchStart, mid, branchEnd],
            [r0 * 0.52, r0 * 0.31, r0 * 0.12],
            5,
            barkTint
          );
          // Branch-following tip card extending past `branchEnd` so woody limb tips never poke out bare
          const tipAxis = new THREE.Vector3().subVectors(branchEnd, mid).normalize();
          const tipFoot = new THREE.Vector3().copy(branchEnd).addScaledVector(tipAxis, -cardSize * 0.36);
          const tipFace = new THREE.Vector3(tipAxis.x * 0.25, 1.0, tipAxis.z * 0.25).normalize();
          appendVolumetricCard(
            cPos,
            cNorm,
            cUv,
            cCol,
            cIdx,
            tipFoot,
            tipAxis,
            tipFace,
            cardSize * 0.94,
            cardSize * 1.04,
            crownCenter,
            crownRadii,
            0.88 + rand() * 0.08,
            leafTint
          );
        }
        lobes.push({ center: lc, scale: 0.85 + rand() * 0.32 });
      }

      for (const lobe of lobes) {
        const w = lw * lobe.scale;
        const v = lv * lobe.scale;
        const cards = Math.max(11, Math.ceil((7.4 / lod) * w * v));
        for (let j = 0; j < cards; j++) {
          const dir = new THREE.Vector3(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1);
          if (dir.lengthSq() < 1e-4) dir.set(0, 1, 0);
          dir.normalize();
          const up = new THREE.Vector3(dir.x, dir.y + 1.45, dir.z).normalize();
          const s = cardSize * (0.78 + rand() * 0.44);
          // Place dark heart cards (`q` small) so sky doesn't punch holes through the center, and bright rim cards (`q` near 1)
          const q = 0.26 + 0.74 * Math.sqrt(rand());
          const shade = 0.62 + 0.32 * q + rand() * 0.07;
          const foot = new THREE.Vector3(
            lobe.center.x + dir.x * w * q,
            lobe.center.y + dir.y * v * q,
            lobe.center.z + dir.z * w * q
          ).addScaledVector(up, -s * 0.48);
          const face = new THREE.Vector3(dir.x + (rand() - 0.5) * 0.7, rand() * 0.45, dir.z + (rand() - 0.5) * 0.7).normalize();
          appendVolumetricCard(cPos, cNorm, cUv, cCol, cIdx, foot, up, face, s, s, crownCenter, crownRadii, shade, leafTint);
        }
      }
    }

    const trunkGeo = new THREE.BufferGeometry();
    trunkGeo.setAttribute("position", new THREE.Float32BufferAttribute(tPos, 3));
    trunkGeo.setAttribute("normal", new THREE.Float32BufferAttribute(tNorm, 3));
    trunkGeo.setAttribute("uv", new THREE.Float32BufferAttribute(tUv, 2));
    trunkGeo.setAttribute("color", new THREE.Float32BufferAttribute(tCol, 3));
    trunkGeo.setIndex(tIdx);
    trunkGeo.computeBoundingBox();

    bakeCoarseSkyVisibilityAo(cPos, cCol, cIdx, 8);

    const canopyGeo = new THREE.BufferGeometry();
    canopyGeo.setAttribute("position", new THREE.Float32BufferAttribute(cPos, 3));
    canopyGeo.setAttribute("normal", new THREE.Float32BufferAttribute(cNorm, 3));
    canopyGeo.setAttribute("uv", new THREE.Float32BufferAttribute(cUv, 2));
    canopyGeo.setAttribute("color", new THREE.Float32BufferAttribute(cCol, 3));
    canopyGeo.setIndex(cIdx);
    canopyGeo.computeBoundingBox();

    const trunkMesh = new THREE.Mesh(trunkGeo, getSharedBarkMaterial(species, profile.barkColor));
    trunkMesh.name = `${species}_trunk`;
    trunkMesh.castShadow = castShadow;
    trunkMesh.receiveShadow = receiveShadow;

    const canopyMesh = new THREE.Mesh(canopyGeo, getSharedCanopyMaterial(profile.leaf, windStrength));
    canopyMesh.name = `${species}_canopy`;
    canopyMesh.castShadow = castShadow;
    canopyMesh.receiveShadow = receiveShadow;

    const group = new THREE.Group();
    group.name = `tree_${species}`;
    group.add(trunkMesh, canopyMesh);

    return {
      group,
      trunkMesh,
      canopyMesh,
      species,
      height: H,
      crownRadius: crownW,
      dispose: () => {
        trunkGeo.dispose();
        canopyGeo.dispose();
      },
    };
  }

  function createShrub(opts?: ProceduralShrubOptions): { group: THREE.Group; mesh: THREE.Mesh; dispose(): void } {
    const kind = opts?.species ?? "bush";
    const [wx, hy, dz] = opts?.size ?? (kind === "hedge" ? [3.2, 1.15, 0.95] : [1.7, 1.15, 1.7]);
    const rand = createMulberry32(opts?.seed ?? 53);
    const windStrength = opts?.windStrength ?? 0.2;
    const leafKind: FoliageLeafKind = kind === "mediterranean_shrub" ? "olive_lance" : "small_ovate";

    const center = new THREE.Vector3(0, hy * 0.5, 0);
    const radii = new THREE.Vector3(wx * 0.5, hy * 0.5, dz * 0.5);
    const cardS = Math.max(0.42, Math.min(0.76, hy * 0.56));
    const volumeArea = Math.max(1, wx * hy + dz * hy + wx * dz * 0.5);
    const cardCount = Math.min(260, Math.max(44, Math.ceil(volumeArea * 24)));

    const pos: number[] = [];
    const norm: number[] = [];
    const uvs: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const tint = new THREE.Color().setHSL((rand() - 0.5) * 0.02, 0.03, 0.95);

    for (let i = 0; i < cardCount; i++) {
      const q = 0.24 + 0.76 * Math.sqrt(rand());
      let px: number;
      let py: number;
      let pz: number;
      const s = cardS * (0.78 + rand() * 0.34);
      if (kind === "hedge") {
        const padX = Math.max(0.08, radii.x - s * 0.36);
        const padY = Math.max(0.08, radii.y - s * 0.34);
        const padZ = Math.max(0.08, radii.z - s * 0.36);
        px = (rand() * 2 - 1) * padX;
        py = center.y + (rand() * 2 - 1) * padY;
        pz = (rand() * 2 - 1) * padZ;
      } else {
        const d = new THREE.Vector3(rand() * 2 - 1, rand() * 1.8 - 0.7, rand() * 2 - 1).normalize();
        px = d.x * radii.x * q * 0.88;
        py = Math.max(0.12, center.y + d.y * radii.y * q * 0.88);
        pz = d.z * radii.z * q * 0.88;
      }
      const out = new THREE.Vector3(px / Math.max(0.2, radii.x), (py - center.y) / Math.max(0.2, radii.y) + 0.4, pz / Math.max(0.2, radii.z)).normalize();
      const up = new THREE.Vector3(out.x * 0.38, 1.15, out.z * 0.38).normalize();
      const foot = new THREE.Vector3(px, Math.max(0.02, py - s * 0.44), pz);
      const shade = 0.6 + 0.36 * q + rand() * 0.06;
      appendVolumetricCard(pos, norm, uvs, col, idx, foot, up, out, s, s, center, radii, shade, tint);
    }

    bakeCoarseSkyVisibilityAo(pos, col, idx, 6);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(norm, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeBoundingBox();

    const mesh = new THREE.Mesh(geo, getSharedCanopyMaterial(leafKind, windStrength));
    mesh.name = `${kind}_foliage`;
    mesh.castShadow = opts?.castShadow ?? true;
    mesh.receiveShadow = true;

    const group = new THREE.Group();
    group.name = `shrub_${kind}`;
    group.add(mesh);

    return {
      group,
      mesh,
      dispose: () => {
        geo.dispose();
      },
    };
  }

  return {
    bakeFoliageCardTexture,
    createTree,
    createShrub,
  };
}

// Unused import reference guard if future per-instance TSL attributes are added
void attribute;
