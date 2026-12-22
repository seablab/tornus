import * as THREE from "three";
import { MeshPhysicalNodeMaterial, type Node } from "three/webgpu";
import {
  Fn,
  abs,
  add,
  cameraFar,
  cameraNear,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  color,
  cos,
  cross,
  dot,
  exp,
  float,
  floor,
  fract,
  frontFacing,
  length,
  linearDepth,
  max,
  min,
  mix,
  mul,
  normalGeometry,
  normalWorld,
  normalWorldGeometry,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  screenUV,
  select,
  sin,
  smoothstep,
  step,
  sub,
  texture,
  time,
  transformNormalByViewMatrix,
  transformNormalToView,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  vertexColor,
  viewportDepthTexture,
  viewportLinearDepth,
  viewportSharedTexture,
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
  /** Optional world-space projection plane when `worldSpace` is true (`"xz"` for floors, `"xy"` / `"zy"` / `"auto"` for walls). */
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
  /** Legacy fallback opacity; physical water now renders depth-refractive Beer-Lambert transmission automatically! */
  opacity?: number;
  /** Optical clarity depth in meters before deep-water extinction dominates (default 6.5m for rivers/reservoirs, 1.8m for shallow basins). */
  absorptionDepth?: number;
  /** Screen-space underwater bed refraction distortion strength (default 0.032). */
  refractionStrength?: number;
  /** Projected underwater sun caustics intensity `0..1.5` (default 0.55). */
  causticsIntensity?: number;
  /** Shoreline contact foam intensity `0..1` (default 0.55; lower e.g. 0.14 for calm architectural reflecting pools). */
  foamStrength?: number;
}

export interface WeatheredEnamelMaterialOptions {
  /** Primary painted enamel / lacquer coat color (default deep marine enamel `"#0a2a46"`). */
  baseColor?: THREE.ColorRepresentation;
  /** Exposed dark primer color along chipped paint margins (default `"#1b2126"`). */
  primerColor?: THREE.ColorRepresentation;
  /** Bare substrate metal color in deep scores and worn lips (default brass/steel `"#8e5f2e"`). */
  metalColor?: THREE.ColorRepresentation;
  /** Stable per-part integer seed so adjacent moving blades/doors never share identical clone scratches (default 1). */
  partSeed?: number;
  /** Spatial frequency multiplier in part-local meter space (`1.0` = 10 cm reference scale from `enamel.hpp`). */
  scale?: number;
  /** Overall paint chipping and tapered scratch exposure `0..1` (default 0.62). */
  wear?: number;
  /** Hydrophobic rounded surface water bead coverage `0..1` (default 0.45). */
  droplets?: number;
  /** Base enamel coat roughness `0.04..0.75` (default 0.16). */
  roughness?: number;
}

function colorVec3(input: THREE.ColorRepresentation): Node<"vec3"> {
  const c = new THREE.Color(input);
  const colNode = color(c);
  return vec3(colNode.r, colNode.g, colNode.b);
}

// Fast GPU deterministic 2D -> vec2 hash in TSL
const hash22 = Fn(([p_in]: [Node<"vec2">]) => {
  const p = vec2(p_in);
  const q = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(mul(sin(q), 43758.5453));
});

// Smooth 2D value noise in TSL
const valueNoise2 = Fn(([p_in]: [Node<"vec2">]) => {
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
const fbm2 = Fn(([p_in]: [Node<"vec2">]) => {
  const p0 = vec2(p_in);
  const n0 = valueNoise2(p0);
  const p1 = add(
    vec2(sub(mul(p0.x, 1.62), mul(p0.y, 1.21)), add(mul(p0.x, 1.21), mul(p0.y, 1.62))),
    vec2(13.7, 7.3)
  );
  const n1 = valueNoise2(p1);
  const p2 = add(mul(p1, 2.07), vec2(5.1, 19.4));
  const n2 = valueNoise2(p2);
  return add(add(mul(n0, 0.55), mul(n1, 0.30)), mul(n2, 0.15));
});

/** Perturb geometric world normal along a tangent basis and transform cleanly into view space for `material.normalNode`. */
const perturbWorldNormalToView = Fn(([nWorld, tiltU, tiltV]: [Node<"vec3">, Node<"float">, Node<"float">]) => {
  const n = normalize(nWorld);
  const upRef = mix(vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0), step(0.92, abs(n.y)));
  const tangent = normalize(cross(upRef, n));
  const bitangent = normalize(cross(n, tangent));
  const worldPerturbed = normalize(add(n, add(mul(tangent, tiltU), mul(bitangent, tiltV))));
  return transformNormalByViewMatrix(worldPerturbed, cameraViewMatrix);
});

/** World-space planar 2D coordinates `(u, v)` automatically aligned to floor (`xz`) or vertical walls. */
const autoWorldUv = Fn(([posW, normW]: [Node<"vec3">, Node<"vec3">]) => {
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
function sampleStochasticColorNode(map: THREE.Texture, worldUv: Node<"vec2">, scale: number): Node<"vec3"> {
  const uvA = mul(worldUv, scale);
  const rotU = sub(mul(worldUv.x, 0.7986), mul(worldUv.y, 0.6018));
  const rotV = add(mul(worldUv.x, 0.6018), mul(worldUv.y, 0.7986));
  const uvB = add(mul(vec2(rotU, rotV), scale * 0.23), vec2(3.71, 8.19));
  const mask = smoothstep(0.28, 0.72, fbm2(mul(worldUv, scale * 0.14)));
  return mix(texture(map, uvA).rgb, texture(map, uvB).rgb, mul(mask, 0.58));
}

function sampleStochasticNormalXY(normalMap: THREE.Texture, worldUv: Node<"vec2">, scale: number): Node<"vec2"> {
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

export type PbrSurfaceClass =
  | "asphalt"
  | "concrete"
  | "stone"
  | "brick"
  | "plaster"
  | "wood"
  | "foliage"
  | "moss"
  | "soil"
  | "sand"
  | "snow"
  | "iron"
  | "painted_metal"
  | "water";

export interface MaterialAuditOptions {
  /** Target physical surface class (inferred from material/mesh name when omitted). */
  surfaceClass?: PbrSurfaceClass;
  /** True when evaluating a rain-soaked / wet porous surface (physically lowers albedo & roughness). */
  wet?: boolean;
  /** Optional mesh wearing this material, used to compute world-space UV repeat `tileSizeMeters`. */
  mesh?: THREE.Mesh;
}

export interface MaterialAuditReport {
  passed: boolean;
  surfaceClass: PbrSurfaceClass;
  wet: boolean;
  linearLuminance: number;
  expectedLuminanceRange: [number, number];
  roughness: number;
  expectedRoughnessRange: [number, number];
  metalness: number;
  tileSizeMeters?: number;
  warnings: string[];
}

export interface RgbMaskBakeOptions {
  /** Square texture size in pixels (default 256). */
  size?: number;
  /** Analytical `[0..1] x [0..1] -> [0..1]` mask evaluator for Red channel. */
  red?: (u: number, v: number) => number;
  /** Analytical `[0..1] x [0..1] -> [0..1]` mask evaluator for Green channel. */
  green?: (u: number, v: number) => number;
  /** Analytical `[0..1] x [0..1] -> [0..1]` mask evaluator for Blue channel. */
  blue?: (u: number, v: number) => number;
  wrap?: THREE.Wrapping;
}

const SURFACE_ENVELOPES: Record<
  PbrSurfaceClass,
  { lum: [number, number]; rough: [number, number]; metallic: boolean; porous: boolean }
> = {
  asphalt: { lum: [0.025, 0.16], rough: [0.55, 0.96], metallic: false, porous: true },
  concrete: { lum: [0.12, 0.54], rough: [0.52, 0.96], metallic: false, porous: true },
  stone: { lum: [0.09, 0.58], rough: [0.42, 0.95], metallic: false, porous: true },
  brick: { lum: [0.07, 0.36], rough: [0.58, 0.96], metallic: false, porous: true },
  plaster: { lum: [0.28, 0.86], rough: [0.52, 0.96], metallic: false, porous: true },
  wood: { lum: [0.06, 0.46], rough: [0.38, 0.92], metallic: false, porous: true },
  foliage: { lum: [0.04, 0.28], rough: [0.42, 0.90], metallic: false, porous: false },
  moss: { lum: [0.03, 0.14], rough: [0.72, 1.0], metallic: false, porous: true },
  soil: { lum: [0.04, 0.24], rough: [0.68, 1.0], metallic: false, porous: true },
  sand: { lum: [0.18, 0.62], rough: [0.62, 0.98], metallic: false, porous: true },
  snow: { lum: [0.58, 0.94], rough: [0.48, 0.92], metallic: false, porous: false },
  iron: { lum: [0.14, 0.72], rough: [0.14, 0.78], metallic: true, porous: false },
  painted_metal: { lum: [0.03, 0.82], rough: [0.06, 0.68], metallic: false, porous: false },
  water: { lum: [0.01, 0.28], rough: [0.01, 0.22], metallic: false, porous: false },
};

export function inferSurfaceClassFromName(name: string): PbrSurfaceClass {
  const n = name.toLowerCase();
  if (n.includes("asphalt") || n.includes("tarmac") || n.includes("road")) return "asphalt";
  if (n.includes("moss") || n.includes("lichen")) return "moss";
  if (n.includes("leaf") || n.includes("foliage") || n.includes("grass") || n.includes("canopy")) return "foliage";
  if (n.includes("brick") || n.includes("terracotta")) return "brick";
  if (n.includes("plaster") || n.includes("stucco") || n.includes("limewash")) return "plaster";
  if (n.includes("wood") || n.includes("timber") || n.includes("oak") || n.includes("plank")) return "wood";
  if (n.includes("snow") || n.includes("ice")) return "snow";
  if (n.includes("sand") || n.includes("beach")) return "sand";
  if (n.includes("soil") || n.includes("dirt") || n.includes("mud")) return "soil";
  if (n.includes("iron") || n.includes("steel") || n.includes("brass") || n.includes("alloy")) return "iron";
  if (n.includes("enamel") || n.includes("lacquer") || n.includes("paint")) return "painted_metal";
  if (n.includes("water") || n.includes("ocean") || n.includes("river")) return "water";
  if (n.includes("concrete") || n.includes("cement")) return "concrete";
  return "stone";
}

/**
 * Audit a PBR material against measured physical surface reflectance, wet/dry roughness,
 * dielectric vs. metallic rules, and optional mesh world-space UV repeat scale (`tileSizeMeters`).
 */
export function auditMaterialPhysicalBounds(
  material: THREE.Material,
  opts?: MaterialAuditOptions
): MaterialAuditReport {
  const std = material as THREE.MeshStandardMaterial & {
    color?: THREE.Color;
    roughness?: number;
    metalness?: number;
    map?: THREE.Texture | null;
  };
  const label = material.name || opts?.mesh?.name || material.type;
  const surfaceClass = opts?.surfaceClass ?? inferSurfaceClassFromName(label);
  const wet = Boolean(opts?.wet ?? /\bwet\b/i.test(label));
  const env = SURFACE_ENVELOPES[surfaceClass];

  const col = std.color instanceof THREE.Color ? std.color : new THREE.Color(0.5, 0.5, 0.5);
  // THREE.Color stores linear-sRGB components in Three.js r152+
  const linearLuminance = Number((0.2126 * col.r + 0.7152 * col.g + 0.0722 * col.b).toFixed(4));
  const roughness = Number((typeof std.roughness === "number" ? std.roughness : 0.5).toFixed(3));
  const metalness = Number((typeof std.metalness === "number" ? std.metalness : 0.0).toFixed(3));

  const lumMin = Number((wet && env.porous ? env.lum[0] * 0.58 : env.lum[0]).toFixed(4));
  const lumMax = Number((wet && env.porous ? env.lum[1] * 0.85 : env.lum[1]).toFixed(4));
  const roughMin = Number((wet ? Math.min(0.08, env.rough[0]) : env.rough[0]).toFixed(3));
  const roughMax = Number((wet ? Math.min(0.38, env.rough[1]) : env.rough[1]).toFixed(3));

  const warnings: string[] = [];
  // Only flag baseColor luminance out-of-band when no diffuse texture map is carrying the surface darkness,
  // or when baseColor tint itself exceeds physical white ceiling (> 0.96) or crushes to dead black (< 0.008).
  const hasMap = Boolean(std.map);
  if (!hasMap && (linearLuminance < lumMin || linearLuminance > lumMax)) {
    warnings.push(
      `Material "${label}" (${surfaceClass}${wet ? ", wet" : ""}) linear albedo ${linearLuminance} is outside physical range [${lumMin}, ${lumMax}]`
    );
  } else if (hasMap && linearLuminance > 1.05) {
    warnings.push(`Material "${label}" albedo tint (${linearLuminance}) exceeds energy-conserving 1.0 ceiling`);
  }

  if (roughness < roughMin || roughness > roughMax) {
    warnings.push(
      `Material "${label}" (${surfaceClass}${wet ? ", wet" : ""}) roughness ${roughness} is outside expected [${roughMin}, ${roughMax}]`
    );
  }

  if (!env.metallic && metalness > 0.18) {
    warnings.push(
      `Dielectric surface "${label}" (${surfaceClass}) sets non-physical metalness=${metalness} (expected <= 0.15)`
    );
  } else if (env.metallic && metalness < 0.55) {
    warnings.push(
      `Metallic surface "${label}" (${surfaceClass}) sets low metalness=${metalness} (expected >= 0.60)`
    );
  }

  let tileSizeMeters: number | undefined;
  if (opts?.mesh && opts.mesh.geometry) {
    opts.mesh.updateWorldMatrix(true, false);
    if (!opts.mesh.geometry.boundingBox) {
      opts.mesh.geometry.computeBoundingBox();
    }
    if (opts.mesh.geometry.boundingBox && !opts.mesh.geometry.boundingBox.isEmpty()) {
      const worldBox = opts.mesh.geometry.boundingBox.clone().applyMatrix4(opts.mesh.matrixWorld);
      const size = worldBox.getSize(new THREE.Vector3());
      const spanMeters = Math.max(size.x, size.y, size.z);
      const repX = std.map?.repeat?.x && std.map.repeat.x > 0 ? std.map.repeat.x : 1;
      const repY = std.map?.repeat?.y && std.map.repeat.y > 0 ? std.map.repeat.y : 1;
      const maxRep = Math.max(repX, repY);
      if (spanMeters > 0.05) {
        tileSizeMeters = Number((spanMeters / maxRep).toFixed(3));
        if (spanMeters >= 4.0 && tileSizeMeters < 0.08) {
          warnings.push(
            `Severe UV micro-tiling on "${label}": 1 texture repeat spans only ${tileSizeMeters}m across a ${spanMeters.toFixed(
              1
            )}m mesh`
          );
        } else if (hasMap && spanMeters >= 8.0 && tileSizeMeters > 24.0) {
          warnings.push(
            `Stretched UV macro-tiling on "${label}": 1 texture repeat stretches across ${tileSizeMeters}m (increase texture.repeat)`
          );
        }
      }
    }
  }

  return {
    passed: warnings.length === 0,
    surfaceClass,
    wet,
    linearLuminance,
    expectedLuminanceRange: [lumMin, lumMax],
    roughness,
    expectedRoughnessRange: [roughMin, roughMax],
    metalness,
    ...(tileSizeMeters !== undefined ? { tileSizeMeters } : {}),
    warnings,
  };
}

/**
 * Pack up to 3 procedural 2D `[0..1] x [0..1] -> [0..1]` motif, wear, or glyph masks into the R, G, B
 * channels of a single linear `THREE.DataTexture` so TSL shaders sample 3 crisp masks in 1 fetch.
 */
export function bakeRgbMaskTexture(opts?: RgbMaskBakeOptions): THREE.DataTexture {
  const size = Math.max(16, Math.min(1024, Math.floor(opts?.size ?? 256)));
  const fnR = opts?.red ?? (() => 0);
  const fnG = opts?.green ?? (() => 0);
  const fnB = opts?.blue ?? (() => 0);
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const idx = (y * size + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(fnR(u, v) * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(fnG(u, v) * 255)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(fnB(u, v) * 255)));
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  const wrap = opts?.wrap ?? THREE.RepeatWrapping;
  tex.wrapS = wrap;
  tex.wrapT = wrap;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export interface SkinMaterialOptions {
  /** Base skin tone color (default warm medium tone `#d5a484`). */
  skinColor?: THREE.ColorRepresentation;
  /** Warm hemoglobin subsurface sheen tint (default `#c65a42`). */
  subsurfaceTint?: THREE.ColorRepresentation;
  /** Subtle age/micro-texture intensity `0..1` (default `0.35`). */
  age?: number;
  /** Base surface roughness `0.32..0.72` (default `0.50`). */
  roughness?: number;
  /** Multiply by anatomical vertex-color tint (lips, eye-socket crease depth, mouth interior). */
  useVertexColor?: boolean;
}

export type GarmentFabricKind = "wool" | "linen" | "cotton" | "leather" | "velvet" | "metal";

export interface GarmentMaterialOptions {
  color?: THREE.ColorRepresentation;
  fabric?: GarmentFabricKind;
  roughness?: number;
  /** Optional photographed CC0 diffuse/normal/roughness PBR maps from AssetBridge. */
  albedoMap?: THREE.Texture | null;
  normalMap?: THREE.Texture | null;
  roughnessMap?: THREE.Texture | null;
  weaveScale?: number;
  /** Render side (`THREE.FrontSide` or `THREE.DoubleSide` for open coat lapels/hems). */
  side?: THREE.Side;
}

export interface TornusMaterialsKit {
  createSdfTileMaterial(opts?: SdfTileMaterialOptions): MeshPhysicalNodeMaterial;
  createPouredConcreteMaterial(opts?: PouredConcreteMaterialOptions): MeshPhysicalNodeMaterial;
  createDressedStoneMaterial(opts?: DressedStoneMaterialOptions): MeshPhysicalNodeMaterial;
  createStochasticTerrainMaterial(opts?: StochasticTerrainMaterialOptions): MeshPhysicalNodeMaterial;
  createPhysicalWaterMaterial(opts?: PhysicalWaterMaterialOptions): MeshPhysicalNodeMaterial;
  createWeatheredEnamelMaterial(opts?: WeatheredEnamelMaterialOptions): MeshPhysicalNodeMaterial;
  /** WebGPU TSL anatomical skin shader with warm subsurface sheen, dual-lobe specular, and micro-pore variation. */
  createSkinMaterial(opts?: SkinMaterialOptions): MeshPhysicalNodeMaterial;
  /** WebGPU TSL garment shader for wool, linen, cotton, leather, velvet, or metallic trim with microfiber sheen. */
  createGarmentMaterial(opts?: GarmentMaterialOptions): MeshPhysicalNodeMaterial;
  /** Audit a material's linear albedo, wet/dry roughness, metalness, and mesh world-space UV tile scale against physical surface envelopes. */
  auditMaterial(material: THREE.Material, opts?: MaterialAuditOptions): MaterialAuditReport;
  /** Pack 3 procedural 2D `[0..1]` masks into the R, G, B channels of a single WebGPU-ready `THREE.DataTexture`. */
  bakeRgbMaskTexture(opts?: RgbMaskBakeOptions): THREE.DataTexture;
}

// Module-level shared TSL node functions for skin & garments so Three.js WebGPU compiles
// ONE WGSL pipeline shared across ALL characters regardless of skin tone, cloth color, or count!
const skinColorBaseFn = Fn(
  ([baseCol, sssTint, ageAmt]: [Node<"vec3">, Node<"vec3">, Node<"float">]) => {
    const macroMottle = fbm2(mul(uv(), 10.0));
    const mottle = sub(macroMottle, 0.5);
    const warmFlush = mul(sssTint, add(0.035, mul(macroMottle, 0.045)));
    const shade = add(baseCol, add(mul(baseCol, mul(mottle, add(0.04, mul(ageAmt, 0.03)))), warmFlush));
    return clamp(shade, 0.015, 0.96);
  }
);

const skinColorVColFn = Fn(
  ([baseCol, sssTint, ageAmt]: [Node<"vec3">, Node<"vec3">, Node<"float">]) => {
    const macroMottle = fbm2(mul(uv(), 10.0));
    const mottle = sub(macroMottle, 0.5);
    const warmFlush = mul(sssTint, add(0.035, mul(macroMottle, 0.045)));
    const shade = add(baseCol, add(mul(baseCol, mul(mottle, add(0.04, mul(ageAmt, 0.03)))), warmFlush));
    return clamp(mul(shade, vertexColor().rgb), 0.015, 0.96);
  }
);

const skinRoughnessFn = Fn(([baseRough, ageAmt]: [Node<"float">, Node<"float">]) => {
  const finePores = valueNoise2(mul(uv(), 92.0));
  const poreDelta = mul(sub(finePores, 0.5), add(0.06, mul(ageAmt, 0.045)));
  return clamp(add(baseRough, poreDelta), 0.34, 0.82);
});

const garmentColorProcFn = Fn(([baseCol, weaveScale]: [Node<"vec3">, Node<"float">]) => {
  const pUv = mul(uv(), weaveScale);
  const warp = sin(mul(pUv.x, 6.28318));
  const weft = sin(mul(pUv.y, 6.28318));
  const weave = mul(add(mul(warp, weft), 1.0), 0.5);
  const macroCrease = fbm2(mul(uv(), 9.0));
  const grain = add(0.88, add(mul(weave, 0.07), mul(macroCrease, 0.12)));
  return clamp(mul(baseCol, grain), 0.015, 0.98);
});

const garmentRoughnessProcFn = Fn(([targetRough, weaveScale]: [Node<"float">, Node<"float">]) => {
  const pUv = mul(uv(), weaveScale);
  const warp = sin(mul(pUv.x, 6.28318));
  const weft = sin(mul(pUv.y, 6.28318));
  const weave = mul(add(mul(warp, weft), 1.0), 0.5);
  return clamp(add(targetRough, mul(sub(weave, 0.5), 0.08)), 0.08, 0.96);
});

export function createTornusMaterials(sdf: TornusSdfField): TornusMaterialsKit {
  /**
   * 1. Procedural 2D SDF Ceramic / Zellige / Mosaic Tile Material ("Fatte a mano").
   */
  function createSdfTileMaterial(opts?: SdfTileMaterialOptions): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial();
    const baseCol = colorVec3(opts?.baseColor ?? "#1d5b44");
    const groutCol = colorVec3(opts?.groutColor ?? "#cfc9be");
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

    const evalTile = Fn(() => {
      const p = vec2(coordsNode);
      const wobble = mul(sub(valueNoise2(mul(p, 3.4)), 0.5), 0.032 * handmade);
      const pw = add(p, vec2(wobble, mul(wobble, -0.8)));

      let cellId: Node<"vec2"> = vec2(0.0, 0.0);
      let local: Node<"vec2"> = vec2(0.0, 0.0);
      let edgeDist: Node<"float"> = float(0.25);

      if (pattern === "subway") {
        const scaled = vec2(mul(pw.x, 0.5), pw.y);
        const row = floor(scaled.y);
        const stagX = add(scaled.x, mul(fract(mul(row, 0.5)), 1.0));
        cellId = vec2(floor(stagX), row);
        local = sub(vec2(fract(stagX), fract(scaled.y)), 0.5);
        const dx = mul(sub(0.5, abs(local.x)), 2.0);
        const dy = sub(0.5, abs(local.y));
        edgeDist = min(dx, dy);
      } else if (pattern === "vertical") {
        const scaled = vec2(mul(pw.x, 1.35), mul(pw.y, 0.48));
        cellId = floor(scaled);
        local = sub(fract(scaled), 0.5);
        const dx = divConst(sub(0.5, abs(local.x)), 1.35);
        const dy = divConst(sub(0.5, abs(local.y)), 0.48);
        edgeDist = min(dx, dy);
      } else if (pattern === "herringbone") {
        const c45 = 0.70710678;
        const rp = vec2(mul(add(pw.x, pw.y), c45), mul(sub(pw.y, pw.x), c45));
        const k = add(floor(rp.x), floor(rp.y));
        const parity = fract(mul(k, 0.5)).mul(2.0);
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
        const s = vec2(1.0, 1.7320508);
        const h = mul(s, 0.5);
        const a = sub(sub(pw, mul(s, floor(vec2(pw.x, divConst(pw.y, 1.7320508))))), h);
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
      const kilnShift = add(0.84, mul(evalTile.y, 0.30 * handmade));
      const warmShift = mix(vec3(0.95, 1.0, 1.04), vec3(1.06, 1.0, 0.94), evalTile.z);
      const glazePool = mix(float(0.86), float(1.05), smoothstep(groutW, groutW + 0.16, evalTile.x));
      const tileRgb = mul(mul(mul(baseCol, kilnShift), warmShift), glazePool);

      const groutGrain = add(0.88, mul(valueNoise2(mul(coordsNode, 14.0)), 0.22));
      const groutAo = mix(float(0.68), float(0.92), smoothstep(0.0, groutW, evalTile.x));
      const groutRgb = mul(mul(groutCol, groutGrain), groutAo);

      return mix(groutRgb, tileRgb, tileMask);
    })();

    mat.roughnessNode = Fn(() => {
      const smudge = mul(sub(fbm2(mul(coordsNode, 0.45)), 0.5), 0.08);
      const tileR = clamp(
        add(baseRough + 0.03 * handmade, add(mul(sub(evalTile.z, 0.5), 0.05 * handmade), smudge)),
        0.035,
        0.92
      );
      return mix(float(0.92), tileR, tileMask);
    })();

    mat.clearcoatNode = mul(float(coatWeight), tileMask);
    mat.clearcoatRoughnessNode = float(surface === "glossy" ? 0.055 : 0.22);
    mat.ior = 1.52;
    mat.envMapIntensity = 1.15;

    mat.normalNode = Fn(() => {
      const p = coordsNode;
      const tiltX = mul(sub(evalTile.y, 0.5), 0.075 * handmade);
      const tiltY = mul(sub(evalTile.z, 0.5), 0.075 * handmade);
      const eps = 0.04;
      const h0 = valueNoise2(mul(p, 2.3));
      const hx = valueNoise2(mul(add(p, vec2(eps, 0.0)), 2.3));
      const hy = valueNoise2(mul(add(p, vec2(0.0, eps)), 2.3));
      const rippleX = mul(sub(hx, h0), 0.55 * handmade);
      const rippleY = mul(sub(hy, h0), 0.55 * handmade);
      const fractCentered = sub(fract(p), 0.5);
      const bevX = mul(mul(fractCentered.x, bevelBand), 0.34);
      const bevY = mul(mul(fractCentered.y, bevelBand), 0.34);

      const uSlope = mul(add(add(tiltX, rippleX), bevX), tileMask);
      const vSlope = mul(add(add(tiltY, rippleY), bevY), tileMask);
      return perturbWorldNormalToView(normalWorldGeometry, uSlope, vSlope);
    })();

    mat.aoNode = min(sdfLighting.x, sdfLighting.y);
    return mat;
  }

  /**
   * 2. Brutalist Poured-Concrete Material with 2D SDF Formwork Panels, Tie-Holes, Runoff & Wet SSR Puddles.
   */
  function createPouredConcreteMaterial(opts?: PouredConcreteMaterialOptions): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial();
    const baseCol = colorVec3(opts?.baseColor ?? "#8e8c84");
    const panelW = opts?.panelSize?.[0] ?? 2.6;
    const panelH = opts?.panelSize?.[1] ?? 1.3;
    const weathering = THREE.MathUtils.clamp(opts?.weathering ?? 0.5, 0, 1);
    const puddles = THREE.MathUtils.clamp(opts?.puddles ?? 0.38, 0, 1);
    const texScale = opts?.textureScale ?? 0.28;
    const albedoMap = opts?.albedoMap ?? null;
    const normalMap = opts?.normalMap ?? null;

    const wUv = autoWorldUv(positionWorld, normalWorld);
    const sdfInfo = sdf.sampleAnalyticInteriorNode(positionWorld, normalWorld);

    const puddleMaskNode = Fn(() => {
      if (puddles <= 0.001) return float(0.0);
      const upFlat = smoothstep(0.92, 0.99, normalWorld.y);
      const puddleField = fbm2(mul(vec2(positionWorld.x, positionWorld.z), 0.14));
      const thresh = 1.0 - puddles * 0.58;
      return mul(upFlat, smoothstep(thresh - 0.06, thresh + 0.08, puddleField));
    })();

    const formworkNode = Fn(() => {
      const pu = divConst(wUv.x, panelW);
      const pv = divConst(wUv.y, panelH);
      const cell = floor(vec2(pu, pv));
      const f = fract(vec2(pu, pv));
      const seamX = min(f.x, sub(1.0, f.x));
      const seamY = min(f.y, sub(1.0, f.y));
      const seam = sub(1.0, smoothstep(0.004, 0.018, min(mul(seamX, panelW), mul(seamY, panelH))));

      const holeDx = min(abs(sub(f.x, 0.22)), abs(sub(f.x, 0.78)));
      const holeDy = abs(sub(f.y, 0.5));
      const holeDist = length(vec2(mul(holeDx, panelW), mul(holeDy, panelH)));
      const tieHole = sub(1.0, smoothstep(0.018, 0.045, holeDist));

      const boardTint = add(0.93, mul(hash22(cell).x, 0.13));
      return vec3(seam, tieHole, boardTint);
    })();

    mat.colorNode = Fn(() => {
      let c: Node<"vec3"> = mul(baseCol, formworkNode.z);
      if (albedoMap) {
        const texRgb = sampleStochasticColorNode(albedoMap, wUv, texScale);
        c = mul(c, mix(vec3(1.0), mul(texRgb, 1.45), 0.65));
      } else {
        const grain = add(0.86, mul(fbm2(mul(wUv, 2.4)), 0.26));
        c = mul(c, grain);
      }

      const streakNoise = fbm2(vec2(mul(wUv.x, 1.35), mul(wUv.y, 0.16)));
      const runoff = mul(smoothstep(0.45, 0.85, streakNoise), weathering * 0.28);
      const dampCrevice = mul(sdfInfo.z, 0.34);

      c = mul(c, sub(1.0, add(runoff, dampCrevice)));
      c = mul(c, sub(1.0, mul(formworkNode.x, 0.30)));
      c = mul(c, sub(1.0, mul(formworkNode.y, 0.52)));
      c = mul(c, mix(float(1.0), float(0.56), puddleMaskNode));
      return c;
    })();

    mat.roughnessNode = Fn(() => {
      const macroVar = add(0.76, mul(fbm2(mul(wUv, 0.35)), 0.18));
      const dampRough = mix(macroVar, float(0.42), mul(sdfInfo.z, 0.55));
      return mix(dampRough, float(0.035), puddleMaskNode);
    })();

    mat.metalnessNode = float(0.02);
    mat.clearcoatNode = mul(puddleMaskNode, 0.92);
    mat.clearcoatRoughnessNode = float(0.04);

    mat.normalNode = Fn(() => {
      let nx: Node<"float"> = float(0.0);
      let ny: Node<"float"> = float(0.0);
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
      const dryMask = sub(1.0, mul(puddleMaskNode, 0.94));
      return perturbWorldNormalToView(normalWorldGeometry, mul(nx, dryMask), mul(ny, dryMask));
    })();

    mat.aoNode = min(sdfInfo.x, sdfInfo.y);
    return mat;
  }

  /**
   * 3. Dressed Limestone / Travertine / Ashlar Masonry Material with 2D SDF Stone Joints.
   */
  function createDressedStoneMaterial(opts?: DressedStoneMaterialOptions): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial();
    const baseCol = colorVec3(opts?.baseColor ?? "#d3c8b6");
    const mortarCol = colorVec3(opts?.mortarColor ?? "#7d7568");
    const mossCol = colorVec3("#556640");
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
        const r = length(vec2(positionWorld.x, positionWorld.z));
        const ringIdx = floor(divConst(r, bh * 1.45));
        const rFrac = fract(divConst(r, bh * 1.45));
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
    const sheenVariation = fbm2(mul(wUv, 0.22));

    mat.colorNode = Fn(() => {
      const stoneVar = add(0.90, mul(blockEval.y, 0.18));
      const warmTint = mix(vec3(0.97, 0.98, 1.02), vec3(1.04, 1.0, 0.95), blockEval.z);
      let stoneRgb: Node<"vec3"> = mul(mul(baseCol, stoneVar), warmTint);

      if (albedoMap) {
        const texRgb = sampleStochasticColorNode(albedoMap, wUv, texScale);
        stoneRgb = mul(stoneRgb, mix(vec3(1.0), mul(texRgb, 1.38), 0.55));
      } else {
        const travertineVeins = fbm2(vec2(mul(wUv.x, 2.8), mul(wUv.y, 0.95)));
        stoneRgb = mul(stoneRgb, add(0.88, mul(travertineVeins, 0.24)));
      }

      const mossNoise = smoothstep(0.48, 0.82, fbm2(mul(wUv, 1.15)));
      const mossWeight = clamp(
        mul(add(mul(sub(1.0, stoneMask), 0.65), mul(sdfInfo.z, 0.85)), mul(mossNoise, weathering)),
        0.0,
        0.72
      );

      const rawRgb = mix(mortarCol, stoneRgb, stoneMask);
      return mix(rawRgb, mossCol, mossWeight);
    })();

    mat.roughnessNode = Fn(() => {
      const baseR = 0.66 - polish * 0.44;
      const grainR = add(baseR, mul(fbm2(mul(wUv, 1.8)), 0.14));
      const sheenPatch = mix(grainR, float(Math.max(0.09, baseR * 0.45)), smoothstep(0.52, 0.82, sheenVariation));
      const blockR = clamp(add(sheenPatch, mul(sub(blockEval.z, 0.5), 0.07)), 0.09, 0.92);
      return mix(float(0.92), blockR, stoneMask);
    })();

    mat.clearcoatNode = mul(
      mix(float(polish * 0.35), float(Math.min(0.88, polish * 1.45)), smoothstep(0.48, 0.82, sheenVariation)),
      stoneMask
    );
    mat.clearcoatRoughnessNode = float(0.14);

    mat.normalNode = Fn(() => {
      const tiltU = mul(sub(blockEval.y, 0.5), 0.045);
      const tiltV = mul(sub(blockEval.z, 0.5), 0.045);
      let microX: Node<"float"> = float(0.0);
      let microY: Node<"float"> = float(0.0);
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
      return perturbWorldNormalToView(
        normalWorldGeometry,
        mul(add(add(tiltU, microX), bevelSlope), stoneMask),
        mul(add(add(tiltV, microY), bevelSlope), stoneMask)
      );
    })();

    mat.aoNode = min(sdfInfo.x, sdfInfo.y);
    return mat;
  }

  /**
   * 4. Non-Repeating Stochastic Outdoor Terrain & Alpine Cliff/Snow Material with Moving Cloud Shadows.
   */
  function createStochasticTerrainMaterial(opts?: StochasticTerrainMaterialOptions): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial();
    const lowCol = colorVec3(opts?.lowColor ?? "#4d6b3c");
    const highCol = colorVec3(opts?.highColor ?? "#6e8649");
    const cliffCol = colorVec3(opts?.cliffColor ?? "#5b5c58");
    const snowCol = colorVec3(opts?.snowColor ?? "#e6edf4");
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

      const rockMask = smoothstep(0.86, 0.62, sub(slopeFlat, mul(sub(detail, 0.5), 0.16)));
      const rockDetail = mul(
        cliffCol,
        add(0.76, mul(fbm2(mul(vec2(add(positionWorld.x, positionWorld.z), positionWorld.y), 0.25)), 0.45))
      );
      const baseColOut = mix(turf, rockDetail, rockMask);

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

      return finalTerrCol;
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
        return perturbWorldNormalToView(normalWorldGeometry, mul(nXY.x, 0.55), mul(nXY.y, 0.55));
      }
      const eps = 0.08;
      const h0 = fbm2(mul(wXZ, 1.8));
      const hx = fbm2(mul(add(wXZ, vec2(eps, 0.0)), 1.8));
      const hz = fbm2(mul(add(wXZ, vec2(0.0, eps)), 1.8));
      return perturbWorldNormalToView(normalWorldGeometry, mul(sub(hx, h0), 0.9), mul(sub(hz, h0), 0.9));
    })();

    mat.aoNode = min(sdfInfo.x, sdfInfo.y);
    return mat;
  }

  /**
   * 5. True Refractive, Depth-Attenuated, Caustic Physical Water Material (`three@0.188.0` TSL):
   * - Multi-octave Gerstner + capillary FBM wave normals
   * - Foreground-guarded screen-space bed refraction (`viewportSharedTexture` + `viewportDepthTexture`)
   * - Meter-calibrated Beer-Lambert chromatic depth absorption (`exp(-depthMeters * sigmaRGB)`)
   * - Dual-phase projected underwater sun caustics on submerged rocks/tiles
   * - Double-sided Snell's total-internal-reflection window when looking up from underwater
   * - Real depth-buffer + 3D SDF shoreline contact foam & Fresnel clearcoat specular reflections.
   */
  function createPhysicalWaterMaterial(opts?: PhysicalWaterMaterialOptions): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial();
    const deepCol = colorVec3(opts?.deepColor ?? "#092230");
    const shallowCol = colorVec3(opts?.shallowColor ?? "#1e616e");
    const wScale = opts?.waveScale ?? 0.48;
    const wStrength = opts?.waveStrength ?? 0.14;
    const flow = vec2(opts?.flowDirection?.[0] ?? 0.7, opts?.flowDirection?.[1] ?? 0.35);
    const rough = opts?.roughness ?? 0.032;
    const clarityMeters = Math.max(0.45, opts?.absorptionDepth ?? 5.5);
    const refractAmp = opts?.refractionStrength ?? 0.028;
    const causticsAmp = opts?.causticsIntensity ?? 0.52;
    const foamAmp = THREE.MathUtils.clamp(opts?.foamStrength ?? 0.55, 0, 1);

    // Render double-sided after opaque pass so `viewportSharedTexture` + `viewportDepthTexture` hold the entire submerged bed,
    // and looking upward from below the surface renders Snell's window cleanly!
    mat.transparent = true;
    mat.depthWrite = false;
    mat.side = THREE.DoubleSide;

    const wXZ = vec2(positionWorld.x, positionWorld.z);
    const sdfInfo = sdf.sampleAnalyticInteriorNode(positionWorld, vec3(0.0, 1.0, 0.0));

    // Shared multi-octave capillary + swell wave gradient `(gx, gz)`
    const waveGradNode = Fn(() => {
      const t = time;
      const p = mul(wXZ, wScale);
      const w1 = sin(add(add(mul(p.x, 1.3), mul(p.y, 0.6)), mul(t, -1.9)));
      const w2 = cos(add(sub(mul(p.x, 2.7), mul(p.y, 2.1)), mul(t, -2.8)));
      const w3 = sin(add(add(mul(p.x, -4.1), mul(p.y, 3.4)), mul(t, 3.4)));
      const ripple = fbm2(add(mul(p, 2.45), mul(flow, mul(t, 0.85))));
      const gx = mul(add(add(mul(w1, 0.42), mul(w3, 0.18)), sub(ripple, 0.5)), wStrength);
      const gz = mul(add(add(mul(w2, 0.42), mul(w3, -0.18)), sub(ripple, 0.5)), wStrength);
      return vec2(gx, gz);
    })();

    mat.colorNode = Fn(() => {
      const viewVec = sub(cameraPosition, positionWorld);
      const viewDist = max(length(viewVec), float(0.35));
      const viewDir = normalize(viewVec);

      const grad = waveGradNode;
      // Attenuate screen-space UV distortion gently with distance so far horizons stay crisp
      const uvOffset = mul(grad, divConst(float(refractAmp * 8.0), 1.0).div(add(float(1.5), mul(viewDist, 0.14))));
      const candidateUv = clamp(add(screenUV, uvOffset), 0.002, 0.998);

      // Foreground depth guard: if refracted UV lands on a dry pillar/wall IN FRONT of the water plane, fall back to screenUV!
      const surfNormDepth = linearDepth();
      const refractedNormDepth = linearDepth(viewportDepthTexture(candidateUv).r);
      const isBehindWater = step(surfNormDepth, refractedNormDepth);
      const safeUv = mix(vec2(screenUV), candidateUv, isBehindWater);
      const bedNormDepth = mix(float(viewportLinearDepth), refractedNormDepth, isBehindWater);

      // Exact optical path thickness through water in meters
      const depthSpan = sub(cameraFar, cameraNear);
      const waterMeters = clamp(mul(max(float(0.0), sub(bedNormDepth, surfNormDepth)), depthSpan), 0.0, 120.0);

      // Sample refracted underwater bed (zellige tiles, submerged stones, intake tower concrete, riverbanks)
      const refractedBed = viewportSharedTexture(safeUv).rgb;

      // Dual-phase intersecting underwater caustics projected onto the submerged bed
      const cA = add(mul(wXZ, wScale * 2.15), add(mul(grad, 2.2), mul(flow, mul(time, 0.72))));
      const cB = sub(mul(vec2(wXZ.y, wXZ.x), wScale * 2.55), mul(flow, mul(time, 0.58)));
      const causticCell = mul(
        add(0.5, mul(0.5, sin(add(mul(cA.x, 3.1), cos(mul(cA.y, 2.9)))))),
        add(0.5, mul(0.5, cos(sub(mul(cB.x, 3.3), sin(mul(cB.y, 2.7))))))
      );
      const causticSpark = mul(
        pow(clamp(causticCell, 0.0, 1.0), 3.6),
        mul(
          float(causticsAmp),
          mul(smoothstep(0.03, 0.35, waterMeters), exp(mul(waterMeters, -0.26)))
        )
      );
      const litBed = mul(refractedBed, add(vec3(1.0), mul(vec3(0.75, 0.96, 1.05), causticSpark)));

      // Beer-Lambert chromatic depth absorption (red absorbs first, then green, leaving rich turquoise -> deep teal)
      const invClear = 1.0 / clarityMeters;
      const sigma = vec3(2.35 * invClear, 0.86 * invClear, 0.52 * invClear);
      const transmittance = exp(mul(sigma, mul(waterMeters, -1.0)));

      const swell = fbm2(add(mul(wXZ, wScale * 0.22), mul(flow, mul(time, 0.22))));
      const depthMix = clamp(sub(1.0, exp(mul(waterMeters, -0.45 * invClear * 3.2))), 0.0, 1.0);
      const bodyScatter = mix(shallowCol, deepCol, clamp(add(mul(depthMix, 0.82), mul(swell, 0.18)), 0.0, 1.0));

      let aboveWaterRgb: Node<"vec3"> = add(
        mul(litBed, transmittance),
        mul(bodyScatter, sub(vec3(1.0), transmittance))
      );

      // Shoreline contact foam: combines real depth-buffer shallows (< 0.22m) AND 3D SDF masonry contact!
      const foamNoise = fbm2(sub(mul(wXZ, 1.85), mul(flow, mul(time, 0.62))));
      const depthShoreMask = mul(
        sub(1.0, smoothstep(0.01, 0.20, waterMeters)),
        step(0.002, waterMeters)
      );
      const sdfShoreMask = smoothstep(0.62, 0.95, sdfInfo.z);
      const shoreFoam = mul(max(mul(depthShoreMask, 0.65), sdfShoreMask), smoothstep(0.46, 0.80, foamNoise));
      aboveWaterRgb = mix(aboveWaterRgb, vec3(0.88, 0.93, 0.96), mul(shoreFoam, foamAmp));

      // Underneath view (`!frontFacing`): Snell's 48.6-degree critical-angle window looking up into the refracted sky,
      // surrounded by shimmering deep teal total-internal-reflection outside the critical cone!
      const cosUp = clamp(abs(viewDir.y), 0.0, 1.0);
      const snellWindow = smoothstep(0.62, 0.84, cosUp);
      const underSky = viewportSharedTexture(clamp(add(screenUV, mul(grad, 0.055)), 0.002, 0.998)).rgb;
      const tirRipple = add(0.55, mul(swell, 0.75));
      const totalInternalRefl = mul(mix(deepCol, shallowCol, clamp(mul(tirRipple, 0.72), 0.12, 0.88)), 1.15);
      const snellSkyTint = mul(underSky, vec3(0.46, 0.86, 1.06));
      const belowWaterRgb = mix(totalInternalRefl, snellSkyTint, snellWindow);

      return select(frontFacing, aboveWaterRgb, belowWaterRgb);
    })();

    mat.opacityNode = float(1.0);
    // Disable mirror-like HDRI horizon reflections on the underside (`!frontFacing`) so total internal reflection stays deep marine teal!
    mat.roughnessNode = select(frontFacing, float(rough), float(0.68));
    mat.metalnessNode = select(frontFacing, float(0.06), float(0.0));
    mat.clearcoatNode = select(frontFacing, float(1.0), float(0.0));
    mat.clearcoatRoughnessNode = float(0.028);
    mat.ior = 1.333;

    const waterViewNormalNode = Fn(() => {
      const grad = waveGradNode;
      const upSign = select(frontFacing, float(1.0), float(-1.0));
      return transformNormalByViewMatrix(normalize(vec3(grad.x, upSign, grad.y)), cameraViewMatrix);
    })();
    mat.normalNode = waterViewNormalNode;

    // Companion unbiased dielectric path-tracing material for `WebGPUPathTracer` reference mode
    // (traces real Snell refraction, Fresnel reflections, and Beer-Lambert volume attenuation without `viewportSharedTexture`).
    const refWaterMat = new MeshPhysicalNodeMaterial({
      color: new THREE.Color("#ffffff"),
      roughness: rough,
      metalness: 0.0,
      transmission: 1.0,
      ior: 1.333,
      thickness: clarityMeters * 2.0,
      attenuationColor: new THREE.Color(opts?.shallowColor ?? "#1e616e"),
      attenuationDistance: clarityMeters,
      clearcoat: 1.0,
      clearcoatRoughness: 0.028,
      side: THREE.DoubleSide,
    });
    refWaterMat.normalNode = waterViewNormalNode;
    mat.userData.__tornusReferenceMaterial = refWaterMat;

    // Lightweight cubemap capture proxy without `viewportDepthTexture` / `viewportSharedTexture` framebuffer copies
    // (prevents `depth32float` vs `depth24plus` `copyFramebufferToTexture` format mismatch inside `CubeRenderTarget`).
    mat.userData.__tornusCubemapProxyMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(opts?.shallowColor ?? "#1e616e"),
      roughness: rough,
      metalness: 0.12,
      transparent: true,
      opacity: 0.86,
      side: THREE.DoubleSide,
    });

    return mat;
  }

  /**
   * 6. Part-Local Weathered Enamel, Tapered Scratches & Hydrophobic Water Beads (`positionLocal` TSL).
   * Adapted from `petergpt/cpp-3d-styles` (`examples/wet-enamel/enamel.hpp`, MIT License):
   * evaluates paint grain, primer chips, tapered bare-metal scores, and rounded water droplets strictly
   * in the moving mesh's own local coordinates (`positionLocal` + `partSeed`) and transforms perturbed
   * local bevel/droplet normals through `modelViewMatrix` via `transformNormalToView` so wear rides
   * rotating blades, doors, instruments, and vehicles while highlights stay anchored to world lights.
   */
  function createWeatheredEnamelMaterial(opts?: WeatheredEnamelMaterialOptions): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial();
    const paintCol = colorVec3(opts?.baseColor ?? "#0a2a46");
    const primerCol = colorVec3(opts?.primerColor ?? "#1b2126");
    const metalCol = colorVec3(opts?.metalColor ?? "#8e5f2e");
    const partSeed = Math.max(0, Math.floor(opts?.partSeed ?? 1));
    const unitScale = Math.max(0.1, opts?.scale ?? 1.0) * 10.0; // 1 unit = 10 cm = 0.10 m
    const wearAmt = THREE.MathUtils.clamp(opts?.wear ?? 0.62, 0, 1);
    const dropletAmt = THREE.MathUtils.clamp(opts?.droplets ?? 0.45, 0, 1);
    const baseRough = THREE.MathUtils.clamp(opts?.roughness ?? 0.16, 0.04, 0.75);

    const seedOffset = vec2((partSeed * 17.371) % 97.0, (partSeed * 41.839) % 89.0);

    // Triplanar local-space 2D coordinate (zero world-space swimming on rotating/moving parts!)
    const localPlaneUv = Fn(() => {
      const an = abs(normalGeometry);
      const p = mul(positionLocal, unitScale);
      const uvXY = vec2(p.x, p.y);
      const uvXZ = vec2(p.x, p.z);
      const uvZY = vec2(p.z, p.y);
      const horizOrSide = mix(uvXY, uvXZ, step(an.z, an.y));
      const picked = mix(horizOrSide, uvZY, step(max(an.y, an.z), an.x));
      return add(picked, seedOffset);
    })();

    // Pack (primerMask, metalMask, bead, grain) into vec4 and (dx, dy) into vec2 as pure WGSL vector nodes
    const enamelCoatNode = Fn(() => {
      const p = vec2(localPlaneUv);
      const grain = valueNoise2(mul(p, 38.0));
      const mottling = fbm2(mul(p, 9.5));
      const macro = valueNoise2(mul(p, 2.4));

      const chipThreshold = 0.96 - wearAmt * 0.28;
      const chips = smoothstep(
        chipThreshold,
        chipThreshold + 0.18,
        add(add(mul(grain, 0.46), mul(mottling, 0.33)), mul(macro, 0.21))
      );

      const scoreGrid = mul(p, 3.2);
      const cellId = floor(scoreGrid);
      const cellLocal = sub(fract(scoreGrid), 0.5);
      const cellRnd = hash22(add(cellId, vec2(partSeed * 3.1, partSeed * 7.7)));
      const slant = sub(mul(cellRnd.y, 1.65), 0.825);
      const reach = add(0.14, mul(hash22(add(cellId, vec2(1.0, 5.0))).x, 0.28));
      const along = clamp(divConst(cellLocal.x, 0.32), -1.0, 1.0);
      const taper = max(float(0.0), sub(1.0, mul(along, along)));
      const cut = add(sub(cellLocal.y, mul(slant, cellLocal.x)), mul(0.05, mul(along, along)));
      const halfWidth = mul(add(0.006, mul(0.018, mul(cellRnd.x, cellRnd.x))), taper);
      const activeMask = mul(step(0.62 - wearAmt * 0.18, cellRnd.x), step(abs(cellLocal.x), reach));
      const scratch = mul(
        activeMask,
        mul(sub(1.0, smoothstep(mul(halfWidth, 0.25), add(halfWidth, 0.012), abs(cut))), cellRnd.x)
      );

      const totalWear = mul(max(chips, scratch), wearAmt);
      const primerMask = smoothstep(0.18, 0.54, totalWear);
      const metalMask = smoothstep(0.52, 0.86, totalWear);

      const beadGrid = mul(p, 16.0);
      const bCell = floor(beadGrid);
      const bRnd = hash22(add(bCell, vec2(14.0 + partSeed, 29.0)));
      const bCenter = add(vec2(0.32, 0.32), mul(hash22(add(bCell, vec2(3.0, 7.0))), 0.36));
      const bRadius = add(0.08, mul(0.22, bRnd.x));
      const bDelta = mul(sub(fract(beadGrid), bCenter), float(1.0).div(bRadius));
      const bDistSq = dot(bDelta, bDelta);
      const beadActive = mul(step(1.02 - dropletAmt * 0.42, bRnd.x), step(bDistSq, 1.0));
      const bead = mul(beadActive, sub(1.0, smoothstep(0.54, 1.0, bDistSq)));

      return vec4(primerMask, metalMask, bead, grain);
    })();

    const enamelSlopeNode = Fn(() => {
      const p = vec2(localPlaneUv);
      const grain = enamelCoatNode.w;
      const mottling = fbm2(mul(p, 9.5));

      const scoreGrid = mul(p, 3.2);
      const cellId = floor(scoreGrid);
      const cellLocal = sub(fract(scoreGrid), 0.5);
      const cellRnd = hash22(add(cellId, vec2(partSeed * 3.1, partSeed * 7.7)));
      const slant = sub(mul(cellRnd.y, 1.65), 0.825);
      const reach = add(0.14, mul(hash22(add(cellId, vec2(1.0, 5.0))).x, 0.28));
      const along = clamp(divConst(cellLocal.x, 0.32), -1.0, 1.0);
      const taper = max(float(0.0), sub(1.0, mul(along, along)));
      const cut = add(sub(cellLocal.y, mul(slant, cellLocal.x)), mul(0.05, mul(along, along)));
      const halfWidth = mul(add(0.006, mul(0.018, mul(cellRnd.x, cellRnd.x))), taper);
      const activeMask = mul(step(0.62 - wearAmt * 0.18, cellRnd.x), step(abs(cellLocal.x), reach));
      const scratch = mul(
        activeMask,
        mul(sub(1.0, smoothstep(mul(halfWidth, 0.25), add(halfWidth, 0.012), abs(cut))), cellRnd.x)
      );

      const beadGrid = mul(p, 16.0);
      const bCell = floor(beadGrid);
      const bRnd = hash22(add(bCell, vec2(14.0 + partSeed, 29.0)));
      const bCenter = add(vec2(0.32, 0.32), mul(hash22(add(bCell, vec2(3.0, 7.0))), 0.36));
      const bRadius = add(0.08, mul(0.22, bRnd.x));
      const bDelta = mul(sub(fract(beadGrid), bCenter), float(1.0).div(bRadius));
      const bead = enamelCoatNode.z;

      const wallSign = clamp(cut.div(add(mul(halfWidth, 0.35), 0.002)), -1.0, 1.0);
      const scratchWall = mul(mul(0.38 * wearAmt, scratch), wallSign);
      const baseDx = add(mul(0.03, sub(grain, 0.5)), mul(scratchWall, mul(slant, -1.0)));
      const baseDy = add(mul(0.032, sub(mottling, 0.5)), scratchWall);
      const hasBead = step(0.02, bead);
      const dx = mix(baseDx, mul(bDelta.x, mul(bead, -0.72)), hasBead);
      const dy = mix(baseDy, mul(bDelta.y, mul(bead, -0.72)), hasBead);
      return vec2(dx, dy);
    })();

    const sdfInfo = sdf.sampleAnalyticInteriorNode(positionWorld, normalWorld);

    mat.colorNode = Fn(() => {
      const grainShade = add(0.84, mul(0.3, enamelCoatNode.w));
      const painted = mix(mul(paintCol, grainShade), primerCol, enamelCoatNode.x);
      const exposed = mix(painted, mul(metalCol, add(0.72, mul(0.5, enamelCoatNode.w))), enamelCoatNode.y);
      return mul(exposed, sub(1.0, mul(0.18, enamelCoatNode.z)));
    })();

    mat.aoNode = min(sdfInfo.x, sdfInfo.y);
    mat.roughnessNode = Fn(() => {
      const rPrimer = mix(float(baseRough), float(0.58), enamelCoatNode.x);
      const rMetal = mix(rPrimer, float(0.24), enamelCoatNode.y);
      return clamp(mix(rMetal, float(0.035), enamelCoatNode.z), 0.03, 0.92);
    })();
    mat.metalnessNode = clamp(mul(enamelCoatNode.y, 0.92), 0.0, 1.0);
    mat.clearcoatNode = clamp(
      max(sub(float(0.85), mul(enamelCoatNode.x, 0.7)), enamelCoatNode.z),
      0.0,
      1.0
    );
    mat.clearcoatRoughnessNode = mix(float(0.09), float(0.02), enamelCoatNode.z);

    mat.normalNode = Fn(() => {
      const nLoc = normalize(normalGeometry);
      const an = abs(nLoc);
      const refAxis = mix(vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), step(0.9, an.y));
      const tLoc = normalize(cross(refAxis, nLoc));
      const bLoc = normalize(cross(nLoc, tLoc));
      const perturbedLocal = normalize(
        add(add(nLoc, mul(tLoc, enamelSlopeNode.x)), mul(bLoc, enamelSlopeNode.y))
      );
      return transformNormalToView(perturbedLocal);
    })();

    return mat;
  }

  /**
   * 7. Anatomical Subsurface Skin Material (TSL WebGPU).
   * Combines warm hemoglobin subsurface sheen, subtle grazing rim scatter, micro-pore roughness breakup,
   * and organic chromatic tone shift so skinned human faces & hands never look flat or plastic.
   */
  function createSkinMaterial(opts?: SkinMaterialOptions): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial();
    const baseC = new THREE.Color(opts?.skinColor ?? "#d5a484");
    const sssC = new THREE.Color(opts?.subsurfaceTint ?? "#c65a42");
    const uBase = uniform(new THREE.Vector3(baseC.r, baseC.g, baseC.b));
    const uSss = uniform(new THREE.Vector3(sssC.r, sssC.g, sssC.b));
    const uAge = uniform(THREE.MathUtils.clamp(opts?.age ?? 0.35, 0, 1));
    const uRough = uniform(THREE.MathUtils.clamp(opts?.roughness ?? 0.52, 0.32, 0.78));

    mat.colorNode = opts?.useVertexColor
      ? skinColorVColFn(uBase, uSss, uAge)
      : skinColorBaseFn(uBase, uSss, uAge);
    mat.roughnessNode = skinRoughnessFn(uRough, uAge);

    mat.metalness = 0.0;
    mat.sheen = 0.3;
    mat.sheenRoughness = 0.65;
    mat.sheenColor = new THREE.Color(opts?.subsurfaceTint ?? "#c96a52");
    mat.clearcoat = 0.05;
    mat.clearcoatRoughness = 0.44;
    return mat;
  }

  /**
   * 8. Anatomical Garment Material (TSL WebGPU).
   * Renders tailored wool, linen, cotton, velvet, leather, or metallic accents with woven micro-grain
   * and physical microfiber sheen (plus optional CC0 PBR textures from AssetBridge).
   */
  function createGarmentMaterial(opts?: GarmentMaterialOptions): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial();
    const fabric: GarmentFabricKind = opts?.fabric ?? "wool";
    const baseColorObj = new THREE.Color(opts?.color ?? "#2a2b32");
    const weaveScale = opts?.weaveScale ?? (fabric === "linen" ? 95 : fabric === "wool" ? 72 : 110);

    const defaults: Record<GarmentFabricKind, { rough: number; metal: number; sheen: number; sheenRough: number; coat: number }> = {
      wool: { rough: 0.88, metal: 0.0, sheen: 0.65, sheenRough: 0.78, coat: 0.0 },
      linen: { rough: 0.84, metal: 0.0, sheen: 0.45, sheenRough: 0.72, coat: 0.0 },
      cotton: { rough: 0.82, metal: 0.0, sheen: 0.38, sheenRough: 0.7, coat: 0.0 },
      velvet: { rough: 0.76, metal: 0.0, sheen: 0.95, sheenRough: 0.42, coat: 0.0 },
      leather: { rough: 0.46, metal: 0.04, sheen: 0.12, sheenRough: 0.55, coat: 0.18 },
      metal: { rough: 0.28, metal: 0.88, sheen: 0.0, sheenRough: 0.5, coat: 0.12 },
    };
    const d = defaults[fabric];
    const targetRough = THREE.MathUtils.clamp(opts?.roughness ?? d.rough, 0.08, 0.96);

    const uBase = uniform(new THREE.Vector3(baseColorObj.r, baseColorObj.g, baseColorObj.b));
    const uWeave = uniform(weaveScale);
    const uRough = uniform(targetRough);

    if (opts?.albedoMap) {
      const macroCrease = fbm2(mul(uv(), 9.0));
      mat.colorNode = clamp(mul(mul(texture(opts.albedoMap, mul(uv(), 4.0)).rgb, uBase), add(0.86, mul(macroCrease, 0.22))), 0.015, 0.98);
    } else {
      mat.colorNode = garmentColorProcFn(uBase, uWeave);
    }

    if (opts?.roughnessMap) {
      mat.roughnessNode = clamp(mul(texture(opts.roughnessMap, mul(uv(), 4.0)).r, targetRough * 1.1), 0.08, 0.96);
    } else {
      mat.roughnessNode = garmentRoughnessProcFn(uRough, uWeave);
    }

    mat.metalness = d.metal;
    mat.sheen = d.sheen;
    mat.sheenRoughness = d.sheenRough;
    mat.sheenColor = baseColorObj.clone().lerp(new THREE.Color("#e8e4dc"), 0.35);
    mat.clearcoat = d.coat;
    mat.clearcoatRoughness = 0.32;
    if (opts?.side !== undefined) {
      mat.side = opts.side;
    }
    return mat;
  }

  return {
    createSdfTileMaterial,
    createPouredConcreteMaterial,
    createDressedStoneMaterial,
    createStochasticTerrainMaterial,
    createPhysicalWaterMaterial,
    createWeatheredEnamelMaterial,
    createSkinMaterial,
    createGarmentMaterial,
    auditMaterial: auditMaterialPhysicalBounds,
    bakeRgbMaskTexture,
  };
}

function divConst(a: Node<"float">, c: number): Node<"float"> {
  return mul(a, 1 / c);
}

function divVec(a: Node<"vec2">, b: Node<"vec2">): Node<"vec2"> {
  return vec2(a.x.div(b.x), a.y.div(b.y));
}

// Fast smooth GPU atan2 approximation in [-PI, PI] for radial courtyard stone rings
const atan2Approx = Fn(([y, x]: [Node<"float">, Node<"float">]) => {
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
