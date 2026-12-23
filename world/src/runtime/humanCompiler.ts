import * as THREE from "three";
import type { GarmentFabricKind, TornusMaterialsKit } from "./materials";

export type HumanoidHeadgear =
  | "ushanka"
  | "garrison_cap"
  | "helmet"
  | "beret"
  | "cap"
  | "hood"
  | "visor"
  | "stovepipe"
  | "fedora"
  | "none";

export type HumanoidHairStyle = "short" | "short_wavy" | "bob" | "long" | "ponytail" | "slicked" | "bald" | "auto";

/** Resolve a natural default hairstyle when callers leave `appearance.hair` omitted or `"auto"`. */
export function resolveDefaultHairStyle(
  appearance?: Pick<HumanoidAppearanceOptions, "gender" | "hair">
): Exclude<HumanoidHairStyle, "auto"> {
  if (appearance?.hair && appearance.hair !== "auto") return appearance.hair;
  if (appearance?.gender === "female") return "bob";
  return "short";
}
export type HumanoidFacialHairStyle = "none" | "stubble" | "mustache" | "chin_beard" | "full_beard";
export type HumanoidGarmentPreset =
  | "frock_coat"
  | "suit_jacket"
  | "blazer"
  | "tunic"
  | "coat"
  | "shirt"
  | "uniform";

export interface HumanoidFaceMorphs {
  /** Cheek hollowness / gauntness `0..1`. */
  gaunt?: number;
  /** Prominent cheekbones `0..1`. */
  cheekbones?: number;
  /** Strong jaw / chin prominence `0..1`. */
  chin?: number;
  /** Brow/nose bridge character `0..1`. */
  noseBridge?: number;
  /** Facial maturity / lines `0..1`. */
  age?: number;
  /** Face width `-1..1` (negative narrow/long, positive broader/rounder). */
  width?: number;
}

export interface HumanoidAppearanceOptions {
  /** Target standing height in meters (default `1.78`, e.g. `1.93` for Abraham Lincoln). */
  heightMeters?: number;
  /** Normalized age `0..1` (`0.25` young adult, `0.55` middle-aged, `0.8` elder). */
  age?: number;
  /** Normalized body mass `0..1` (`0.2` lean, `0.5` average, `0.85` heavy). */
  weight?: number;
  /** Normalized muscularity `0..1` (`0.25` slight, `0.5` average, `0.85` athletic). */
  muscle?: number;
  /** Anatomical build basis (`"male" | "female" | "neutral"`). */
  gender?: "male" | "female" | "neutral";
  /** Skin tone CSS/hex color. */
  skinColor?: THREE.ColorRepresentation;
  /** Eye iris color (default warm hazel/brown `#524234`). */
  eyeColor?: THREE.ColorRepresentation;
  /** Hair & facial hair color (default `#2a1f18`). */
  hairColor?: THREE.ColorRepresentation;
  /** Hair style. */
  hair?: HumanoidHairStyle;
  /** Facial hair style (e.g. `"chin_beard"` for Lincoln). */
  facialHair?: HumanoidFacialHairStyle;
  /** Upper-body garment silhouette. */
  garment?: HumanoidGarmentPreset;
  /** Primary cloth fabric shader type (`"wool" | "linen" | "cotton" | "leather" | "velvet"`). */
  fabric?: GarmentFabricKind;
  /** Fine-grained facial structure morphs. */
  face?: HumanoidFaceMorphs;
  /** Optional raw MakeHuman target overrides (`{ "head/head-age-incr.target": 0.6 }`). */
  extraTargets?: Record<string, number>;
}

export interface ParsedMakeHumanObj {
  /** Flat raw MakeHuman vertices `[x0, y0, z0, x1, y1, z1, ...]` in MakeHuman decimeters (all vertices incl. helpers & joint cubes). */
  rawVertices: Float32Array;
  vertexCount: number;
  /** Triangulated body-only UV buffer (`2 * cornerCount`). */
  uvs: Float32Array;
  /** Mapping from each triangulated corner (`0..cornerCount-1`) to original MakeHuman vertex index (`0..bodyMaxVertex`). */
  cornerToOrigVert: Uint32Array;
  cornerCount: number;
}

export interface TargetDeltaEntry {
  index: number;
  dx: number;
  dy: number;
  dz: number;
}

export interface MakeHumanRigBoneSpec {
  parent: string;
  head: {
    strategy?: string;
    cube_name?: string;
    vertex_indices?: number[];
    default_position?: [number, number, number];
  };
  tail?: {
    strategy?: string;
    cube_name?: string;
    vertex_indices?: number[];
    default_position?: [number, number, number];
  };
  roll?: number;
}

export interface CompiledHumanoidRig {
  source: "makehuman-cc0" | "procedural-skinned";
  root: THREE.Group;
  skeleton: THREE.Skeleton;
  bones: Map<string, THREE.Bone>;
  bodyMesh: THREE.SkinnedMesh;
  garmentMeshes: THREE.SkinnedMesh[];
  leftEye: THREE.Object3D | null;
  rightEye: THREE.Object3D | null;
  jawBone: THREE.Bone | null;
  /** Named expression/viseme morph indices on `bodyMesh` (e.g. `blink_l`, `blink_r`, `mouth_open`, `mouth_purse`, `mouth_smile`, `brow_up`, `brow_down`). */
  morphIndices: Map<string, number>;
  /** All skinned meshes that share facial morph targets (e.g., `bodyMesh` plus facial hair so beards move with speech). */
  morphMeshes: THREE.SkinnedMesh[];
  /** Optional chin-beard pivot on MakeHuman rigs that tracks live jaw opening smoothly during speech. */
  beardPivot?: THREE.Object3D | null;
  /** Exact standing height in meters after compilation. */
  heightMeters: number;
  /** Exact skeleton bind-pose local rotations (used by BVH motion retargeting). */
  bindLocalRotations: Map<string, THREE.Quaternion>;
  /** Relaxed natural standing rest-pose local rotations (lowers MakeHuman's 40° A-pose arms naturally to the sides for procedural idle/talk/sit). */
  naturalRestLocalRotations: Map<string, THREE.Quaternion>;
  bindLocalPositions: Map<string, THREE.Vector3>;
  /** True when the compiled rig wears rigid torso/shoulder plate armor (enforces physical arm-abduction clearance limits). */
  hasRigidArmor?: boolean;
  dispose(): void;
}

export const MAKEHUMAN_BODY_MAX_VERTEX = 13379;

/** Canonical `game_engine` bone names shared identically by MakeHuman CC0 rigs and the smooth procedural fallback. */
export const GAME_ENGINE_CORE_BONES = [
  "Root",
  "pelvis",
  "spine_01",
  "spine_02",
  "spine_03",
  "neck_01",
  "head",
  "clavicle_l",
  "upperarm_l",
  "lowerarm_l",
  "hand_l",
  "clavicle_r",
  "upperarm_r",
  "lowerarm_r",
  "hand_r",
  "thigh_l",
  "calf_l",
  "foot_l",
  "ball_l",
  "thigh_r",
  "calf_r",
  "foot_r",
  "ball_r",
] as const;

/**
 * Clean-room Wavefront OBJ parser for MakeHuman's CC0 `base.obj` (`hm08` topology).
 * Keeps ALL vertices (`0..19157`) so morph targets move joint cubes accurately, while emitting
 * ONLY triangulated body faces (`0..bodyMaxVertex`) to exclude MakeHuman's invisible helper cages.
 */
export function parseMakeHumanObj(
  objText: string,
  bodyMaxVertex = MAKEHUMAN_BODY_MAX_VERTEX
): ParsedMakeHumanObj {
  const verts: number[] = [];
  const texCoords: number[] = [];
  const cornerOrig: number[] = [];
  const cornerUvs: number[] = [];

  const lines = objText.split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li].trim();
    if (!line || line[0] === "#") continue;

    if (line.startsWith("v ")) {
      const parts = line.split(/\s+/);
      if (parts.length >= 4) {
        verts.push(Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0);
      }
    } else if (line.startsWith("vt ")) {
      const parts = line.split(/\s+/);
      if (parts.length >= 3) {
        texCoords.push(Number(parts[1]) || 0, Number(parts[2]) || 0);
      }
    } else if (line.startsWith("f ")) {
      const parts = line.split(/\s+/).slice(1);
      if (parts.length < 3) continue;
      const vIdx: number[] = [];
      const tIdx: number[] = [];
      let allBody = true;
      for (const tok of parts) {
        const segs = tok.split("/");
        const vi = (parseInt(segs[0], 10) || 1) - 1;
        const ti = segs.length > 1 && segs[1] ? (parseInt(segs[1], 10) || 1) - 1 : -1;
        if (vi < 0 || vi > bodyMaxVertex) {
          allBody = false;
          break;
        }
        vIdx.push(vi);
        tIdx.push(ti);
      }
      if (!allBody) continue;
      // Fan-triangulate quads / n-gons cleanly
      for (let i = 1; i + 1 < vIdx.length; i++) {
        const triV = [vIdx[0], vIdx[i], vIdx[i + 1]];
        const triT = [tIdx[0], tIdx[i], tIdx[i + 1]];
        for (let k = 0; k < 3; k++) {
          cornerOrig.push(triV[k]);
          const ti = triT[k];
          if (ti >= 0 && ti * 2 + 1 < texCoords.length) {
            cornerUvs.push(texCoords[ti * 2], texCoords[ti * 2 + 1]);
          } else {
            cornerUvs.push(0, 0);
          }
        }
      }
    }
  }

  return {
    rawVertices: new Float32Array(verts),
    vertexCount: Math.floor(verts.length / 3),
    uvs: new Float32Array(cornerUvs),
    cornerToOrigVert: new Uint32Array(cornerOrig),
    cornerCount: cornerOrig.length,
  };
}

/** Parse MakeHuman plain-text `.target` file (`<vertexIndex> <dx> <dy> <dz>` per line). */
export function parseMakeHumanTarget(text: string): TargetDeltaEntry[] {
  const out: TargetDeltaEntry[] = [];
  const lines = String(text ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line[0] === "#") continue;
    const parts = line.split(/\s+/);
    if (parts.length < 4) continue;
    const index = parseInt(parts[0], 10);
    const dx = parseFloat(parts[1]);
    const dy = parseFloat(parts[2]);
    const dz = parseFloat(parts[3]);
    if (Number.isInteger(index) && index >= 0 && Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dz)) {
      out.push({ index, dx, dy, dz });
    }
  }
  return out;
}

/** Apply weighted `.target` vertex deltas onto a copy of `rawVertices` (in MakeHuman decimeter coordinates). */
export function applyTargetDeltas(
  baseRawVertices: Float32Array,
  weightedTargets: ReadonlyArray<{ deltas: readonly TargetDeltaEntry[]; weight: number }>
): Float32Array {
  const out = new Float32Array(baseRawVertices);
  const vertCount = Math.floor(out.length / 3);
  for (const { deltas, weight } of weightedTargets) {
    if (!Number.isFinite(weight) || Math.abs(weight) < 1e-5) continue;
    for (let i = 0; i < deltas.length; i++) {
      const d = deltas[i];
      if (d.index >= vertCount) continue;
      const o = d.index * 3;
      out[o] += d.dx * weight;
      out[o + 1] += d.dy * weight;
      out[o + 2] += d.dz * weight;
    }
  }
  return out;
}

export interface ParsedMhcloBinding {
  v1: number;
  v2: number;
  v3: number;
  w1: number;
  w2: number;
  w3: number;
  dx: number;
  dy: number;
  dz: number;
}

export interface FittedMhcloGarment {
  positions: Float32Array;
  skinIndices: Uint16Array;
  skinWeights: Float32Array;
  deletedBodyVertices: Set<number>;
}

/**
 * Clean-room `.mhclo` barycentric garment fitter.
 * Maps each garment vertex onto a morphed base human mesh via MakeHuman's 3-vertex barycentric
 * equation `P = w1*V1 + w2*V2 + w3*V3 + (dx, dy, dz)` and interpolates bone skinning weights cleanly.
 */
export function fitMhcloGarment(
  mhcloText: string,
  morphedBaseVertsMeters: Float32Array,
  baseSkinIndicesPerOrigVert: Uint16Array,
  baseSkinWeightsPerOrigVert: Float32Array,
  deltaScale = 0.1
): FittedMhcloGarment {
  const bindings: ParsedMhcloBinding[] = [];
  const deletedBodyVertices = new Set<number>();
  let inVerts = false;
  let inDeleteVerts = false;

  for (const rawLine of String(mhcloText ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line[0] === "#") continue;
    if (line === "verts 0") {
      inVerts = true;
      inDeleteVerts = false;
      continue;
    }
    if (line === "delete_verts") {
      inVerts = false;
      inDeleteVerts = true;
      continue;
    }
    if (inDeleteVerts) {
      for (const tok of line.split(/\s+/)) {
        if (tok.includes("-")) {
          const [aStr, bStr] = tok.split("-");
          const a = parseInt(aStr, 10);
          const b = parseInt(bStr, 10);
          if (Number.isInteger(a) && Number.isInteger(b) && a <= b) {
            for (let v = a; v <= b; v++) deletedBodyVertices.add(v);
          }
        } else {
          const v = parseInt(tok, 10);
          if (Number.isInteger(v)) deletedBodyVertices.add(v);
        }
      }
      continue;
    }
    if (inVerts) {
      const p = line.split(/\s+/);
      if (p.length === 1) {
        const v1 = parseInt(p[0], 10);
        if (Number.isInteger(v1)) {
          bindings.push({ v1, v2: v1, v3: v1, w1: 1, w2: 0, w3: 0, dx: 0, dy: 0, dz: 0 });
        }
      } else if (p.length >= 9) {
        bindings.push({
          v1: parseInt(p[0], 10) || 0,
          v2: parseInt(p[1], 10) || 0,
          v3: parseInt(p[2], 10) || 0,
          w1: parseFloat(p[3]) || 0,
          w2: parseFloat(p[4]) || 0,
          w3: parseFloat(p[5]) || 0,
          dx: parseFloat(p[6]) || 0,
          dy: parseFloat(p[7]) || 0,
          dz: parseFloat(p[8]) || 0,
        });
      }
    }
  }

  const n = bindings.length;
  const positions = new Float32Array(n * 3);
  const skinIndices = new Uint16Array(n * 4);
  const skinWeights = new Float32Array(n * 4);
  const maxBaseVert = Math.floor(morphedBaseVertsMeters.length / 3) - 1;

  for (let i = 0; i < n; i++) {
    const b = bindings[i];
    const i1 = Math.max(0, Math.min(maxBaseVert, b.v1));
    const i2 = Math.max(0, Math.min(maxBaseVert, b.v2));
    const i3 = Math.max(0, Math.min(maxBaseVert, b.v3));

    positions[i * 3] =
      morphedBaseVertsMeters[i1 * 3] * b.w1 +
      morphedBaseVertsMeters[i2 * 3] * b.w2 +
      morphedBaseVertsMeters[i3 * 3] * b.w3 +
      b.dx * deltaScale;
    positions[i * 3 + 1] =
      morphedBaseVertsMeters[i1 * 3 + 1] * b.w1 +
      morphedBaseVertsMeters[i2 * 3 + 1] * b.w2 +
      morphedBaseVertsMeters[i3 * 3 + 1] * b.w3 +
      b.dy * deltaScale;
    positions[i * 3 + 2] =
      morphedBaseVertsMeters[i1 * 3 + 2] * b.w1 +
      morphedBaseVertsMeters[i2 * 3 + 2] * b.w2 +
      morphedBaseVertsMeters[i3 * 3 + 2] * b.w3 +
      b.dz * deltaScale;

    // Blend top-4 skinning weights across the 3 anchor body vertices
    const accum = new Map<number, number>();
    const triples: Array<[number, number]> = [
      [i1, b.w1],
      [i2, b.w2],
      [i3, b.w3],
    ];
    for (const [vi, triW] of triples) {
      if (triW <= 0) continue;
      const baseOff = vi * 4;
      for (let k = 0; k < 4; k++) {
        const bw = baseSkinWeightsPerOrigVert[baseOff + k] * triW;
        if (bw <= 1e-6) continue;
        const bi = baseSkinIndicesPerOrigVert[baseOff + k];
        accum.set(bi, (accum.get(bi) ?? 0) + bw);
      }
    }
    const top4 = Array.from(accum.entries())
      .sort((a, b2) => b2[1] - a[1])
      .slice(0, 4);
    let wSum = top4.reduce((acc, [, w]) => acc + w, 0);
    if (wSum <= 1e-6) {
      skinIndices[i * 4] = 0;
      skinWeights[i * 4] = 1;
    } else {
      for (let k = 0; k < top4.length; k++) {
        skinIndices[i * 4 + k] = top4[k][0];
        skinWeights[i * 4 + k] = top4[k][1] / wSum;
      }
    }
  }

  return { positions, skinIndices, skinWeights, deletedBodyVertices };
}

function expandVertexGroupRanges(ranges: unknown): number[] {
  if (!Array.isArray(ranges)) return [];
  const out: number[] = [];
  for (const item of ranges) {
    if (typeof item === "number") {
      out.push(item);
    } else if (Array.isArray(item) && item.length >= 2) {
      const a = Number(item[0]);
      const b = Number(item[1]);
      if (Number.isInteger(a) && Number.isInteger(b) && a <= b) {
        for (let v = a; v <= b; v++) out.push(v);
      }
    }
  }
  return out;
}

function meanVertexPosMeters(
  vertsMeters: Float32Array,
  indices: readonly number[]
): THREE.Vector3 | null {
  if (indices.length === 0) return null;
  const maxV = Math.floor(vertsMeters.length / 3);
  let sx = 0, sy = 0, sz = 0, count = 0;
  for (const idx of indices) {
    if (idx < 0 || idx >= maxV) continue;
    sx += vertsMeters[idx * 3];
    sy += vertsMeters[idx * 3 + 1];
    sz += vertsMeters[idx * 3 + 2];
    count++;
  }
  if (count === 0) return null;
  return new THREE.Vector3(sx / count, sy / count, sz / count);
}

/**
 * Build a Three.js `Skeleton` and normalized top-4 per-vertex skin weights from MakeHuman's CC0
 * `rig.game_engine.json`, `weights.game_engine.json`, and `basemesh_vertex_groups.json`.
 */
export function buildMakeHumanSkeletonAndWeights(
  morphedVertsMeters: Float32Array,
  minBodyYDecimeters: number,
  unitScale: number,
  rigJson: Record<string, MakeHumanRigBoneSpec>,
  weightsJson: { weights?: Record<string, Array<[number, number]>> },
  vgroupsJson: Record<string, unknown>,
  vertexCount: number
): {
  bones: THREE.Bone[];
  boneMap: Map<string, THREE.Bone>;
  skeleton: THREE.Skeleton;
  skinIndicesPerOrigVert: Uint16Array;
  skinWeightsPerOrigVert: Float32Array;
} {
  // Topological sort so every parent bone precedes its children
  const allNames = Object.keys(rigJson);
  const sortedNames: string[] = [];
  const visited = new Set<string>();
  const visit = (name: string) => {
    if (visited.has(name) || !rigJson[name]) return;
    visited.add(name);
    const parent = rigJson[name].parent;
    if (parent && rigJson[parent]) visit(parent);
    sortedNames.push(name);
  };
  for (const n of allNames) visit(n);

  const worldPositions = new Map<string, THREE.Vector3>();
  for (const name of sortedNames) {
    const spec = rigJson[name];
    let pos: THREE.Vector3 | null = null;
    if (spec.head?.strategy === "CUBE" && spec.head.cube_name && vgroupsJson[spec.head.cube_name]) {
      pos = meanVertexPosMeters(morphedVertsMeters, expandVertexGroupRanges(vgroupsJson[spec.head.cube_name]));
    } else if (spec.head?.strategy === "MEAN" && Array.isArray(spec.head.vertex_indices)) {
      pos = meanVertexPosMeters(morphedVertsMeters, spec.head.vertex_indices);
    }
    if (!pos) {
      const def = spec.head?.default_position ?? [0, 0, 0];
      // Convert Blender Z-up meters (X right, Y back, Z up) to Three.js Y-up (+Z forward) grounded at y=0
      const yShift = -minBodyYDecimeters * unitScale;
      pos = new THREE.Vector3(def[0] * (unitScale / 0.1), def[2] * (unitScale / 0.1) + yShift, -def[1] * (unitScale / 0.1));
    }
    if (name === "Root") {
      pos.set(0, 0, 0);
    }
    worldPositions.set(name, pos);
  }

  const bones: THREE.Bone[] = [];
  const boneMap = new Map<string, THREE.Bone>();
  const boneIndexByName = new Map<string, number>();

  for (const name of sortedNames) {
    const b = new THREE.Bone();
    b.name = name;
    bones.push(b);
    boneMap.set(name, b);
    boneIndexByName.set(name, bones.length - 1);
  }

  for (const name of sortedNames) {
    const spec = rigJson[name];
    const bone = boneMap.get(name)!;
    const worldPos = worldPositions.get(name)!;
    if (spec.parent && boneMap.has(spec.parent)) {
      const parentBone = boneMap.get(spec.parent)!;
      const parentWorldPos = worldPositions.get(spec.parent)!;
      bone.position.copy(worldPos).sub(parentWorldPos);
      parentBone.add(bone);
    } else {
      bone.position.copy(worldPos);
    }
  }

  // Gather top-4 normalized weights per original MakeHuman vertex
  const rawPerVert: Array<Array<[number, number]>> = Array.from({ length: vertexCount }, () => []);
  const weightsDict = weightsJson?.weights ?? {};
  for (const [boneName, pairs] of Object.entries(weightsDict)) {
    const bIdx = boneIndexByName.get(boneName);
    if (bIdx === undefined || !Array.isArray(pairs)) continue;
    for (let i = 0; i < pairs.length; i++) {
      const pair = pairs[i];
      const vi = pair[0];
      const w = pair[1];
      if (vi >= 0 && vi < vertexCount && Number.isFinite(w) && w > 1e-5) {
        rawPerVert[vi].push([bIdx, w]);
      }
    }
  }

  const pelvisIdx = boneIndexByName.get("pelvis") ?? 0;
  const skinIndicesPerOrigVert = new Uint16Array(vertexCount * 4);
  const skinWeightsPerOrigVert = new Float32Array(vertexCount * 4);

  for (let vi = 0; vi < vertexCount; vi++) {
    const list = rawPerVert[vi];
    if (list.length === 0) {
      skinIndicesPerOrigVert[vi * 4] = pelvisIdx;
      skinWeightsPerOrigVert[vi * 4] = 1;
      continue;
    }
    list.sort((a, b) => b[1] - a[1]);
    const top = list.slice(0, 4);
    let sum = 0;
    for (const [, w] of top) sum += w;
    if (sum <= 1e-6) {
      skinIndicesPerOrigVert[vi * 4] = pelvisIdx;
      skinWeightsPerOrigVert[vi * 4] = 1;
      continue;
    }
    for (let k = 0; k < top.length; k++) {
      skinIndicesPerOrigVert[vi * 4 + k] = top[k][0];
      skinWeightsPerOrigVert[vi * 4 + k] = top[k][1] / sum;
    }
  }

  const rootBone = boneMap.get("Root") ?? bones[0];
  rootBone.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);

  return {
    bones,
    boneMap,
    skeleton,
    skinIndicesPerOrigVert,
    skinWeightsPerOrigVert,
  };
}

/**
 * Determine which CC0 MakeHuman `.target` files to request and apply for an `HumanoidAppearanceOptions` spec.
 */
export function resolveTargetSpecsForAppearance(appearance: HumanoidAppearanceOptions = {}): {
  bodyTargets: Array<{ path: string; weight: number }>;
  expressionTargets: Array<{ key: string; path: string }>;
} {
  const gender = appearance.gender ?? "male";
  const age = THREE.MathUtils.clamp(appearance.age ?? 0.42, 0, 1);
  const weight = THREE.MathUtils.clamp(appearance.weight ?? 0.45, 0, 1);
  const muscle = THREE.MathUtils.clamp(appearance.muscle ?? 0.48, 0, 1);
  const face = appearance.face ?? {};

  const bodyTargets: Array<{ path: string; weight: number }> = [];
  const gSlug = gender === "female" ? "female" : "male";

  if (gender !== "neutral") {
    const youngW = THREE.MathUtils.clamp(1 - Math.max(0, (age - 0.35) / 0.55), 0.15, 1);
    const oldW = THREE.MathUtils.clamp((age - 0.35) / 0.55, 0, 0.95);
    bodyTargets.push({ path: `macrodetails/caucasian-${gSlug}-young.target`, weight: youngW * 0.82 });
    if (oldW > 0.05) {
      bodyTargets.push({ path: `macrodetails/caucasian-${gSlug}-old.target`, weight: oldW * 0.85 });
    }
  }

  if (weight < 0.42) {
    bodyTargets.push({
      path: `macrodetails/universal-${gSlug}-young-averagemuscle-minweight.target`,
      weight: (0.42 - weight) * 1.4,
    });
  } else if (weight > 0.58) {
    bodyTargets.push({
      path: `macrodetails/universal-${gSlug}-young-averagemuscle-maxweight.target`,
      weight: (weight - 0.58) * 1.35,
    });
  }

  if (muscle > 0.58) {
    bodyTargets.push({
      path: `macrodetails/universal-${gSlug}-young-maxmuscle-averageweight.target`,
      weight: (muscle - 0.58) * 1.2,
    });
  }

  const faceAge = face.age ?? Math.max(0, (age - 0.35) * 1.3);
  if (faceAge > 0.1) {
    bodyTargets.push({ path: "head/head-age-incr.target", weight: Math.min(1, faceAge) });
  }
  if ((face.gaunt ?? 0) > 0.05) {
    bodyTargets.push({ path: "head/head-fat-decr.target", weight: Math.min(1, face.gaunt!) * 0.85 });
    bodyTargets.push({ path: "cheek/l-cheek-volume-decr.target", weight: Math.min(1, face.gaunt!) * 0.8 });
    bodyTargets.push({ path: "cheek/r-cheek-volume-decr.target", weight: Math.min(1, face.gaunt!) * 0.8 });
  }
  if ((face.cheekbones ?? 0) > 0.05) {
    bodyTargets.push({ path: "cheek/l-cheek-bones-incr.target", weight: Math.min(1, face.cheekbones!) * 0.9 });
    bodyTargets.push({ path: "cheek/r-cheek-bones-incr.target", weight: Math.min(1, face.cheekbones!) * 0.9 });
  }
  if ((face.chin ?? 0) > 0.05) {
    bodyTargets.push({ path: "chin/chin-prominent-incr.target", weight: Math.min(1, face.chin!) * 0.85 });
    bodyTargets.push({ path: "chin/chin-height-incr.target", weight: Math.min(1, face.chin!) * 0.6 });
  }
  if ((face.noseBridge ?? 0) > 0.05) {
    bodyTargets.push({ path: "nose/nose-hump-incr.target", weight: Math.min(1, face.noseBridge!) * 0.7 });
  }
  if (typeof face.width === "number" && Math.abs(face.width) > 0.05) {
    bodyTargets.push({
      path: face.width < 0 ? "head/head-scale-horiz-decr.target" : "head/head-round.target",
      weight: Math.min(0.85, Math.abs(face.width)),
    });
  }

  if (appearance.extraTargets) {
    for (const [rel, w] of Object.entries(appearance.extraTargets)) {
      if (Number.isFinite(w) && Math.abs(w) > 1e-4) {
        bodyTargets.push({ path: rel.replace(/\.gz$/i, ""), weight: w });
      }
    }
  }

  // Facial blendshapes baked directly into Three.js morphTargetAttributes for real blinking & lip-sync!
  const expressionTargets = [
    { key: "blink_l", path: "expression/units/caucasian/eye-left-closure.target" },
    { key: "blink_r", path: "expression/units/caucasian/eye-right-closure.target" },
    { key: "mouth_open", path: "expression/units/caucasian/mouth-open.target" },
    { key: "mouth_purse", path: "expression/units/caucasian/mouth-pursing.target" },
    { key: "mouth_smile", path: "expression/units/caucasian/mouth-corner-puller.target" },
    { key: "brow_up_l", path: "expression/units/caucasian/eyebrows-left-up.target" },
    { key: "brow_up_r", path: "expression/units/caucasian/eyebrows-right-up.target" },
    { key: "brow_down_l", path: "expression/units/caucasian/eyebrows-left-down.target" },
    { key: "brow_down_r", path: "expression/units/caucasian/eyebrows-right-down.target" },
  ];

  return { bodyTargets, expressionTargets };
}

/**
 * Compute area-weighted welded smooth vertex normals across original MakeHuman vertex indices (`0..vertexCount-1`).
 * Because MakeHuman faces are triangulated non-indexed for clean UV seams, welding normals by `cornerToOrigVert`
 * simultaneously eliminates skin polygon faceting AND guarantees that conformal garment/hair/beard extrusions
 * remain 100% watertight with zero gaps or wireframe cracks along triangle edges.
 */
function computeWeldedSmoothNormals(
  positions: Float32Array,
  cornerToOrigVert: Uint32Array,
  vertexCount: number
): Float32Array {
  const accum = new Float32Array(vertexCount * 3);
  const triCount = Math.floor(positions.length / 9);
  for (let t = 0; t < triCount; t++) {
    const c0 = t * 3;
    const c1 = c0 + 1;
    const c2 = c0 + 2;
    const ax = positions[c0 * 3], ay = positions[c0 * 3 + 1], az = positions[c0 * 3 + 2];
    const bx = positions[c1 * 3], by = positions[c1 * 3 + 1], bz = positions[c1 * 3 + 2];
    const cx = positions[c2 * 3], cy = positions[c2 * 3 + 1], cz = positions[c2 * 3 + 2];

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    // Area-weighted face normal (cross product)
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;

    for (let k = 0; k < 3; k++) {
      const ov = cornerToOrigVert[c0 + k];
      if (ov < vertexCount) {
        accum[ov * 3] += nx;
        accum[ov * 3 + 1] += ny;
        accum[ov * 3 + 2] += nz;
      }
    }
  }

  for (let v = 0; v < vertexCount; v++) {
    const o = v * 3;
    const len = Math.hypot(accum[o], accum[o + 1], accum[o + 2]);
    if (len > 1e-8) {
      accum[o] /= len;
      accum[o + 1] /= len;
      accum[o + 2] /= len;
    } else {
      accum[o] = 0;
      accum[o + 1] = 1;
      accum[o + 2] = 0;
    }
  }

  const cornerCount = cornerToOrigVert.length;
  const outNormals = new Float32Array(cornerCount * 3);
  for (let c = 0; c < cornerCount; c++) {
    const ov = cornerToOrigVert[c];
    outNormals[c * 3] = accum[ov * 3];
    outNormals[c * 3 + 1] = accum[ov * 3 + 1];
    outNormals[c * 3 + 2] = accum[ov * 3 + 2];
  }
  return outNormals;
}

// Shared GPU material cache keyed by visual parameters so spawning crowds (e.g. Dam guards or courtyard NPCs)
// reuses 1 fast built-in WebGPU PBR pipeline across all SkinnedMeshes (zero multi-second TSL FBM shader stalls!).
const sharedHumanMaterials = new Map<string, THREE.Material>();

function getSharedSkinMat(
  _materials: TornusMaterialsKit | undefined,
  skinColor: THREE.ColorRepresentation,
  age: number,
  useVertexColor: boolean
): THREE.Material {
  const hex = new THREE.Color(skinColor).getHexString();
  const ageB = Math.round(THREE.MathUtils.clamp(age, 0, 1) * 10);
  const key = `skin:${hex}:${ageB}:${useVertexColor ? 1 : 0}`;
  const hit = sharedHumanMaterials.get(key);
  if (hit) return hit;
  // Built-in MeshStandardMaterial compiles ONE tiny WebGPU pipeline shared across all skinned+morph faces (~15ms vs >1500ms TSL FBM)
  const warmColor = new THREE.Color(skinColor).lerp(new THREE.Color("#c96a52"), 0.06);
  const mat = new THREE.MeshStandardMaterial({
    color: warmColor,
    roughness: THREE.MathUtils.clamp(0.54 + age * 0.08, 0.42, 0.76),
    metalness: 0.0,
    vertexColors: useVertexColor,
  });
  mat.userData.__tornusSharedMat = true;
  sharedHumanMaterials.set(key, mat);
  return mat;
}

function getSharedGarmentMat(
  _materials: TornusMaterialsKit | undefined,
  color: THREE.ColorRepresentation,
  fabric: GarmentFabricKind,
  opts?: { roughness?: number; side?: THREE.Side }
): THREE.Material {
  const hex = new THREE.Color(color).getHexString();
  const rKey = opts?.roughness !== undefined ? Math.round(opts.roughness * 100) : "def";
  const sideKey = opts?.side ?? THREE.FrontSide;
  const key = `garment:${hex}:${fabric}:${rKey}:${sideKey}`;
  const hit = sharedHumanMaterials.get(key);
  if (hit) return hit;
  const roughDefaults: Record<GarmentFabricKind, number> = {
    wool: 0.88,
    linen: 0.82,
    cotton: 0.84,
    velvet: 0.78,
    leather: 0.42,
    metal: 0.30,
  };
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness: opts?.roughness ?? roughDefaults[fabric],
    metalness: fabric === "metal" ? 0.65 : fabric === "leather" ? 0.06 : 0.02,
    side: opts?.side ?? THREE.FrontSide,
  });
  mat.userData.__tornusSharedMat = true;
  sharedHumanMaterials.set(key, mat);
  return mat;
}

/** Build sculpted headwear attached cleanly to the `head` bone (centered on true cranium Z & seated snugly on brow/temples). */
export function buildSculptedHeadgear(
  kind: HumanoidHeadgear,
  color: THREE.ColorRepresentation,
  headTopOffsetY: number,
  materials?: TornusMaterialsKit,
  skullCenterRelZ = 0.004
): THREE.Group | null {
  if (kind === "none") return null;
  const group = new THREE.Group();
  group.name = `headgear_${kind}`;

  const mat = getSharedGarmentMat(
    materials,
    color,
    kind === "helmet" || kind === "visor" ? "metal" : kind === "stovepipe" ? "velvet" : "wool"
  );

  const zc = skullCenterRelZ;

  if (kind === "stovepipe") {
    // Seated snugly onto forehead/temples ~4.8cm below skull apex (historic Abraham Lincoln tall silk stovepipe!)
    const brimY = headTopOffsetY - 0.048;
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.168, 0.176, 0.012, 28), mat);
    brim.position.set(0, brimY, zc + 0.006);
    brim.scale.set(0.92, 1, 1.09);
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.114, 0.098, 0.215, 28), mat);
    crown.position.set(0, brimY + 0.108, zc + 0.002);
    crown.scale.set(0.94, 1, 1.08);
    const bandMat = new THREE.MeshStandardMaterial({ color: "#0f1014", roughness: 0.3, metalness: 0.14 });
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.103, 0.101, 0.036, 28), bandMat);
    band.position.set(0, brimY + 0.024, zc + 0.002);
    band.scale.set(0.94, 1, 1.08);
    group.add(brim, crown, band);
  } else if (kind === "fedora") {
    const brimY = headTopOffsetY - 0.046;
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.166, 0.174, 0.011, 24), mat);
    brim.position.set(0, brimY, zc + 0.01);
    brim.scale.set(0.92, 1, 1.12);
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.094, 0.108, 0.115, 22), mat);
    crown.position.set(0, brimY + 0.058, zc + 0.005);
    crown.scale.set(0.94, 1, 1.08);
    group.add(brim, crown);
  } else if (kind === "beret") {
    // Tilted snug beret hugging the upper skull rather than perched above it
    const beretY = headTopOffsetY - 0.022;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.094, 0.096, 0.024, 22), mat);
    band.position.set(0.004, beretY - 0.018, zc - 0.004);
    band.scale.set(0.96, 1, 1.08);
    band.rotation.z = -0.14;
    const puff = new THREE.Mesh(new THREE.SphereGeometry(0.122, 22, 14), mat);
    puff.scale.set(1.12, 0.44, 1.12);
    puff.position.set(0.024, beretY + 0.008, zc - 0.008);
    puff.rotation.z = -0.24;
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.008, 0.024, 8), mat);
    stem.position.set(0.036, beretY + 0.06, zc - 0.01);
    stem.rotation.z = -0.24;
    group.add(band, puff, stem);
  } else if (kind === "cap" || kind === "garrison_cap") {
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.106, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.58), mat);
    dome.position.set(0, headTopOffsetY - 0.052, zc);
    dome.scale.set(0.96, 0.94, 1.08);
    const visor = new THREE.Mesh(new THREE.CylinderGeometry(0.108, 0.114, 0.011, 18, 1, false, -0.75, 1.5), mat);
    visor.position.set(0, headTopOffsetY - 0.048, zc + 0.052);
    visor.rotation.x = 0.14;
    group.add(dome, visor);
  } else if (kind === "helmet") {
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.12, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.62), mat);
    dome.position.set(0, headTopOffsetY - 0.058, zc - 0.004);
    dome.scale.set(0.98, 0.96, 1.08);
    group.add(dome);
  } else if (kind === "ushanka") {
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.114, 0.118, 0.12, 18), mat);
    crown.position.set(0, headTopOffsetY - 0.02, zc - 0.004);
    crown.scale.set(0.98, 1, 1.08);
    const front = new THREE.Mesh(new THREE.BoxGeometry(0.185, 0.092, 0.04), mat);
    front.position.set(0, headTopOffsetY - 0.024, zc + 0.102);
    group.add(crown, front);
  } else if (kind === "visor") {
    const helm = new THREE.Mesh(new THREE.SphereGeometry(0.13, 18, 14), mat);
    helm.position.set(0, headTopOffsetY - 0.075, zc);
    const glass = new THREE.Mesh(
      new THREE.SphereGeometry(0.116, 16, 12, -0.9, 1.8, 0.85, 0.8),
      new THREE.MeshStandardMaterial({ color: "#28a4d8", roughness: 0.12, metalness: 0.88 })
    );
    glass.position.set(0, headTopOffsetY - 0.07, zc + 0.02);
    group.add(helm, glass);
  } else if (kind === "hood") {
    const hood = new THREE.Mesh(new THREE.SphereGeometry(0.134, 18, 14), mat);
    hood.position.set(0, headTopOffsetY - 0.068, zc - 0.012);
    hood.scale.set(0.98, 1.08, 1.08);
    group.add(hood);
  }

  group.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
  });
  return group;
}

function buildEyePair(
  leftCenterLocal: THREE.Vector3,
  rightCenterLocal: THREE.Vector3,
  irisColor: THREE.ColorRepresentation,
  scaleH = 1.0
): { leftEye: THREE.Group; rightEye: THREE.Group } {
  const scleraMat = new THREE.MeshStandardMaterial({ color: "#efeae0", roughness: 0.1, metalness: 0.02 });
  const limbalMat = new THREE.MeshStandardMaterial({ color: "#1a1715", roughness: 0.14, metalness: 0.04 });
  const irisMat = new THREE.MeshStandardMaterial({ color: irisColor, roughness: 0.14, metalness: 0.06 });
  const pupilMat = new THREE.MeshStandardMaterial({ color: "#07080a", roughness: 0.04, metalness: 0.08 });

  const makeEye = (pos: THREE.Vector3, name: string) => {
    const g = new THREE.Group();
    g.name = name;
    g.position.copy(pos);
    const r = 0.0126 * scaleH;
    const ball = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), scleraMat);
    const limbal = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.62, r * 0.62, r * 0.16, 16), limbalMat);
    limbal.rotation.x = Math.PI / 2;
    limbal.position.z = r * 0.86;
    const iris = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.56, r * 0.56, r * 0.18, 16), irisMat);
    iris.rotation.x = Math.PI / 2;
    iris.position.z = r * 0.89;
    const pupil = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.27, r * 0.27, r * 0.2, 14), pupilMat);
    pupil.rotation.x = Math.PI / 2;
    pupil.position.z = r * 0.93;
    g.add(ball, limbal, iris, pupil);
    return g;
  };

  return {
    leftEye: makeEye(leftCenterLocal, "eye_l"),
    rightEye: makeEye(rightCenterLocal, "eye_r"),
  };
}

/** Build sleek sculpted 3D eyebrows flush on the measured brow ridge so faces read naturally in close-ups. */
function buildEyebrowPair(
  leftEyeLocal: THREE.Vector3,
  rightEyeLocal: THREE.Vector3,
  hairColor: THREE.ColorRepresentation,
  scaleH = 1.0,
  browZOverride?: number
): THREE.Group {
  const group = new THREE.Group();
  group.name = "human_eyebrows";
  const browMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(hairColor).multiplyScalar(0.82),
    roughness: 0.86,
    metalness: 0.02,
  });

  const makeBrow = (eyePos: THREE.Vector3, sign: 1 | -1) => {
    const brow = new THREE.Group();
    const baseZ = browZOverride !== undefined ? browZOverride : eyePos.z + 0.015 * scaleH;
    // Inner arch + outer tail curving neatly along the supraorbital brow ridge
    const inner = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.0036 * scaleH, 0.022 * scaleH, 6, 10),
      browMat
    );
    inner.rotation.z = Math.PI / 2 + sign * 0.12;
    inner.rotation.y = -sign * 0.22;
    inner.position.set(eyePos.x - sign * 0.004 * scaleH, eyePos.y + 0.021 * scaleH, baseZ + 0.002 * scaleH);

    const outer = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.0028 * scaleH, 0.017 * scaleH, 6, 10),
      browMat
    );
    outer.rotation.z = Math.PI / 2 - sign * 0.2;
    outer.rotation.y = -sign * 0.48;
    outer.position.set(eyePos.x + sign * 0.016 * scaleH, eyePos.y + 0.019 * scaleH, baseZ - 0.006 * scaleH);

    brow.add(inner, outer);
    return brow;
  };

  group.add(makeBrow(leftEyeLocal, 1), makeBrow(rightEyeLocal, -1));
  return group;
}

/**
 * Append a smooth parallel-transport lofted elliptical tube along any arbitrary 3D bone chain
 * (supports angled MakeHuman A-pose sleeves, thighs, and torso shells with clean straight hems
 * and optional crisp open front gap such as jacket V-necks or frock-coat slits — zero sawtooth!).
 */
function appendOrientedLoftedTube(
  buffers: { pos: number[]; uv: number[]; si: number[]; sw: number[] },
  rings: Array<{
    center: THREE.Vector3;
    rx: number;
    rz: number;
    boneA: number;
    weightA: number;
    boneB: number;
    weightB: number;
    /** Optional front opening half-angle around +Z (radians, `0` = closed cylinder). */
    frontGapRad?: number;
    /** Optional split-thigh coat-skirt skinning (blends left/right hem vertices with `thigh_l`/`thigh_r` so strides never clip!). */
    thighSplit?: { mix: number; pelvisIdx: number; thighLIdx: number; thighRIdx: number };
  }>,
  radialSegs = 20,
  /** Optional custom world-up hint for non-vertical chains (e.g. arms). */
  refForward = new THREE.Vector3(0, 0, 1)
): void {
  const ringCount = rings.length;
  if (ringCount < 2) return;

  // Build smooth continuous orthonormal frames (right, fwd) per ring along the 3D centerline
  const frames: Array<{ right: THREE.Vector3; fwd: THREE.Vector3 }> = [];
  for (let r = 0; r < ringCount; r++) {
    const prev = rings[Math.max(0, r - 1)].center;
    const next = rings[Math.min(ringCount - 1, r + 1)].center;
    const tangent = next.clone().sub(prev);
    if (tangent.lengthSq() < 1e-8) tangent.set(0, 1, 0);
    tangent.normalize();

    let fwd = refForward.clone().addScaledVector(tangent, -refForward.dot(tangent));
    if (fwd.lengthSq() < 1e-5) {
      const alt = Math.abs(tangent.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
      fwd = alt.addScaledVector(tangent, -alt.dot(tangent));
    }
    fwd.normalize();
    const right = new THREE.Vector3().crossVectors(tangent, fwd).normalize();
    // Ensure consistent right-handedness (+X right when tangent is +Y and fwd is +Z)
    fwd.crossVectors(right, tangent).normalize();
    frames.push({ right, fwd });
  }

  const pushVert = (p: THREE.Vector3, u: number, v: number, ring: (typeof rings)[number], th: number) => {
    buffers.pos.push(p.x, p.y, p.z);
    buffers.uv.push(u, v);
    if (ring.thighSplit && ring.thighSplit.mix > 0.001) {
      const { mix, pelvisIdx, thighLIdx, thighRIdx } = ring.thighSplit;
      const sideBias = THREE.MathUtils.clamp(Math.sin(th) * 1.4, -1, 1);
      const wLeft = mix * Math.max(0, 0.5 + sideBias * 0.5);
      const wRight = mix * Math.max(0, 0.5 - sideBias * 0.5);
      const wPel = Math.max(0.15, 1 - wLeft - wRight);
      const norm = wPel + wLeft + wRight;
      buffers.si.push(pelvisIdx, thighLIdx, thighRIdx, 0);
      buffers.sw.push(wPel / norm, wLeft / norm, wRight / norm, 0);
    } else {
      buffers.si.push(ring.boneA, ring.boneB, 0, 0);
      buffers.sw.push(ring.weightA, ring.weightB, 0, 0);
    }
  };

  for (let r = 0; r < ringCount - 1; r++) {
    const a = rings[r];
    const b = rings[r + 1];
    const fA = frames[r];
    const fB = frames[r + 1];
    const v0 = r / (ringCount - 1);
    const v1 = (r + 1) / (ringCount - 1);
    const gapA = a.frontGapRad ?? 0;
    const gapB = b.frontGapRad ?? 0;

    // Parameterize angle theta in [gap, 2*PI - gap] where theta=0 points straight along `fwd` (+Z)!
    const spanA = Math.PI * 2 - gapA * 2;
    const spanB = Math.PI * 2 - gapB * 2;

    for (let s = 0; s < radialSegs; s++) {
      const t0 = s / radialSegs;
      const t1 = (s + 1) / radialSegs;
      const thA0 = gapA + t0 * spanA;
      const thA1 = gapA + t1 * spanA;
      const thB0 = gapB + t0 * spanB;
      const thB1 = gapB + t1 * spanB;

      const evalPt = (ring: typeof a, f: { right: THREE.Vector3; fwd: THREE.Vector3 }, th: number) =>
        ring.center
          .clone()
          .addScaledVector(f.right, Math.sin(th) * ring.rx)
          .addScaledVector(f.fwd, Math.cos(th) * ring.rz);

      const pA0 = evalPt(a, fA, thA0);
      const pA1 = evalPt(a, fA, thA1);
      const pB0 = evalPt(b, fB, thB0);
      const pB1 = evalPt(b, fB, thB1);

      // Outward counter-clockwise winding
      pushVert(pA0, t0, v0, a, thA0);
      pushVert(pB1, t1, v1, b, thB1);
      pushVert(pB0, t0, v1, b, thB0);

      pushVert(pA0, t0, v0, a, thA0);
      pushVert(pA1, t1, v0, a, thA1);
      pushVert(pB1, t1, v1, b, thB1);
    }
  }
}

/** Build a smooth welded-normal SkinnedMesh from a position/uv/skin buffer (welding normals by rounded 3D position). */
function buildWeldedSkinnedMesh(
  name: string,
  buf: { pos: number[]; uv: number[]; si: number[]; sw: number[] },
  skeleton: THREE.Skeleton,
  material: THREE.Material
): THREE.SkinnedMesh | null {
  if (buf.pos.length < 9) return null;
  const posArr = new Float32Array(buf.pos);
  const cornerCount = Math.floor(posArr.length / 3);
  const cornerToVert = new Uint32Array(cornerCount);
  const keyToId = new Map<string, number>();
  let nextId = 0;
  for (let c = 0; c < cornerCount; c++) {
    const key = `${Math.round(posArr[c * 3] * 2500)}_${Math.round(posArr[c * 3 + 1] * 2500)}_${Math.round(
      posArr[c * 3 + 2] * 2500
    )}`;
    let id = keyToId.get(key);
    if (id === undefined) {
      id = nextId++;
      keyToId.set(key, id);
    }
    cornerToVert[c] = id;
  }
  const smoothNormals = computeWeldedSmoothNormals(posArr, cornerToVert, nextId);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(posArr, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(smoothNormals, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(buf.uv, 2));
  geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(buf.si, 4));
  geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(buf.sw, 4));

  const mesh = new THREE.SkinnedMesh(geo, material);
  mesh.name = name;
  const isTinyDetail = name === "makehuman_necktie" || name === "makehuman_shirt";
  mesh.castShadow = !isTinyDetail;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.bind(skeleton);
  return mesh;
}

/** Build a clean sculpted volumetric hairpiece anchored directly to MakeHuman's measured skull geometry. */
function buildSculptedMakeHumanHair(
  style: HumanoidHairStyle,
  hairColor: THREE.ColorRepresentation,
  skullBounds: {
    minX: number;
    maxX: number;
    minZ: number;
    foreheadZ: number;
    crownY: number;
    eyeY: number;
  },
  scaleH: number,
  materials?: TornusMaterialsKit,
  hatWorn = false
): THREE.Group | null {
  if (style === "bald") return null;
  const group = new THREE.Group();
  group.name = `makehuman_hair_${style}`;

  const mat = new THREE.MeshStandardMaterial({
    color: hairColor,
    roughness: 0.92,
    metalness: 0.02,
  });

  const rx = Math.max(0.082 * scaleH, (skullBounds.maxX - skullBounds.minX) * 0.51);
  const zBack = skullBounds.minZ;
  const zFront = skullBounds.foreheadZ;
  const zCenter = (zBack + zFront) * 0.44;
  const rz = Math.max(0.095 * scaleH, (zFront - zBack) * 0.50);
  const crownY = skullBounds.crownY;
  const isWavy = style === "short_wavy" || style === "long" || style === "bob";

  // 1. Main cranium hair dome (clamped cleanly inside hat crown when wearing headwear so hair never pokes through brim!)
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(1, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.62),
    mat
  );
  const domeHeight = hatWorn ? (crownY - skullBounds.eyeY) * 0.78 : (crownY - skullBounds.eyeY) * 0.90;
  dome.scale.set(rx * (isWavy && !hatWorn ? 1.07 : 1.03), domeHeight, rz * (isWavy && !hatWorn ? 1.05 : 1.01));
  dome.position.set(0, crownY - domeHeight * 0.72 - (hatWorn ? 0.012 * scaleH : 0), zCenter - 0.012 * scaleH);
  dome.rotation.x = -0.18;
  group.add(dome);

  // 2. Sculpted back-of-head & nape taper
  const back = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), mat);
  back.scale.set(rx * 0.99, (crownY - skullBounds.eyeY) * 0.74, rz * 0.72);
  back.position.set(0, skullBounds.eyeY + 0.018 * scaleH, zBack + rz * 0.58);
  group.add(back);

  // 3. Natural swept front hairline / parting locks over the forehead (tucked neatly below hat brim when wearing headwear!)
  if (style !== "slicked") {
    const frontDrop = hatWorn ? 0.056 * scaleH : 0.038 * scaleH;
    const frontL = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), mat);
    frontL.scale.set(rx * 0.56, 0.022 * scaleH, 0.044 * scaleH);
    frontL.position.set(rx * 0.34, crownY - frontDrop, zFront - 0.046 * scaleH);
    frontL.rotation.set(0.24, 0.22, -0.2);
    const frontR = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), mat);
    frontR.scale.set(rx * 0.6, 0.023 * scaleH, 0.046 * scaleH);
    frontR.position.set(-rx * 0.32, crownY - frontDrop, zFront - 0.044 * scaleH);
    frontR.rotation.set(0.24, -0.22, 0.18);
    group.add(frontL, frontR);
  }

  // 4. Clean side-temple tufts sitting right above the ears
  for (const sign of [-1, 1] as const) {
    const side = new THREE.Mesh(new THREE.CapsuleGeometry(0.016 * scaleH, 0.044 * scaleH, 6, 10), mat);
    side.position.set(sign * (rx * 0.96), skullBounds.eyeY + 0.032 * scaleH, zCenter + 0.014 * scaleH);
    side.rotation.x = -0.18;
    side.rotation.z = sign * 0.08;
    group.add(side);
  }

  if (style === "bob" || style === "long") {
    const dropLen = style === "long" ? 0.14 * scaleH : 0.075 * scaleH;
    const backY = style === "long" ? skullBounds.eyeY - 0.08 * scaleH : skullBounds.eyeY - 0.042 * scaleH;
    const longBack = new THREE.Mesh(new THREE.CapsuleGeometry(rx * 0.9, dropLen, 8, 16), mat);
    longBack.scale.set(1.02, 1.0, 0.56);
    longBack.position.set(0, backY, zBack + 0.036 * scaleH);
    group.add(longBack);

    // Soft cheek/jaw-framing side drapes so female silhouettes read clearly from front and 3/4 angles
    for (const sign of [-1, 1] as const) {
      const drape = new THREE.Mesh(new THREE.CapsuleGeometry(0.024 * scaleH, dropLen * 0.82, 6, 12), mat);
      drape.scale.set(0.76, 1.0, 1.12);
      drape.position.set(
        sign * (rx * 0.94),
        skullBounds.eyeY - (style === "long" ? 0.06 : 0.032) * scaleH,
        zCenter - 0.008 * scaleH
      );
      drape.rotation.x = 0.08;
      drape.rotation.z = sign * 0.06;
      group.add(drape);
    }
  } else if (style === "ponytail") {
    const tail = new THREE.Mesh(new THREE.CapsuleGeometry(0.028 * scaleH, 0.14 * scaleH, 6, 12), mat);
    tail.position.set(0, skullBounds.eyeY - 0.055 * scaleH, zBack - 0.018 * scaleH);
    tail.rotation.x = 0.34;
    group.add(tail);
  }

  group.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
  });
  return group;
}

/** Build a sleek matte contoured 3D beard/mustache hugging MakeHuman's exact measured jawline & chin curve (zero rubber-tube look!). */
function buildSculptedFacialHair(
  style: HumanoidFacialHairStyle,
  hairColor: THREE.ColorRepresentation,
  faceMetrics: {
    chinY: number;
    chinZ: number;
    jawCornerX: number;
    jawCornerY: number;
    jawCornerZ: number;
    mouthY: number;
    mouthZ: number;
    eyeY: number;
  },
  scaleH: number
): THREE.Group | null {
  if (style === "none" || style === "stubble") return null;
  const group = new THREE.Group();
  group.name = `makehuman_beard_${style}`;

  const mat = new THREE.MeshStandardMaterial({
    color: hairColor,
    roughness: 0.95,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });

  const { chinY, chinZ, jawCornerX, jawCornerY, jawCornerZ, mouthY, mouthZ, eyeY } = faceMetrics;

  if (style === "chin_beard" || style === "full_beard") {
    // Sleek close-cropped sculpted jawline & chin beard built as a contoured elliptical ribbon hugging the jaw bone!
    const segs = 24;
    const jawPoints = [
      new THREE.Vector3(-jawCornerX * 0.95, eyeY - 0.016 * scaleH, jawCornerZ - 0.012 * scaleH),
      new THREE.Vector3(-jawCornerX * 0.90, jawCornerY + 0.004 * scaleH, jawCornerZ - 0.002 * scaleH),
      new THREE.Vector3(-jawCornerX * 0.58, chinY + 0.006 * scaleH, chinZ - 0.014 * scaleH),
      new THREE.Vector3(0, chinY + 0.001 * scaleH, chinZ - 0.005 * scaleH),
      new THREE.Vector3(jawCornerX * 0.58, chinY + 0.006 * scaleH, chinZ - 0.014 * scaleH),
      new THREE.Vector3(jawCornerX * 0.90, jawCornerY + 0.004 * scaleH, jawCornerZ - 0.002 * scaleH),
      new THREE.Vector3(jawCornerX * 0.95, eyeY - 0.016 * scaleH, jawCornerZ - 0.012 * scaleH),
    ];
    const curve = new THREE.CatmullRomCurve3(jawPoints);
    const radial = 12;
    const pos: number[] = [];
    const idx: number[] = [];

    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const p = curve.getPoint(t);
      const tang = curve.getTangent(t).normalize();
      const tipFade = Math.sin(t * Math.PI);
      const fullness = 0.45 + 0.55 * Math.pow(tipFade, 0.5);
      const outward = new THREE.Vector3(p.x, (p.y - mouthY) * 0.35, p.z - (jawCornerZ - 0.055 * scaleH)).normalize();
      const binorm = new THREE.Vector3().crossVectors(tang, outward).normalize();
      const flatOut = new THREE.Vector3().crossVectors(binorm, tang).normalize();

      const thickOut = 0.0115 * scaleH * fullness;
      const widthBand = 0.020 * scaleH * fullness;

      for (let r = 0; r <= radial; r++) {
        const phi = (r / radial) * Math.PI * 2;
        const v = p
          .clone()
          .addScaledVector(flatOut, Math.cos(phi) * thickOut)
          .addScaledVector(binorm, Math.sin(phi) * widthBand);
        pos.push(v.x, v.y, v.z);
      }
    }
    const stride = radial + 1;
    for (let i = 0; i < segs; i++) {
      for (let r = 0; r < radial; r++) {
        const a = i * stride + r;
        const b = (i + 1) * stride + r;
        const c = (i + 1) * stride + (r + 1);
        const d = i * stride + (r + 1);
        idx.push(a, c, b, a, d, c);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    group.add(new THREE.Mesh(geo, mat));

    // Smooth chin fullness hugging beneath the lower lip & underside of chin
    const chinPad = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), mat);
    chinPad.scale.set(0.044 * scaleH, 0.024 * scaleH, 0.03 * scaleH);
    chinPad.position.set(0, chinY + 0.002 * scaleH, chinZ - 0.016 * scaleH);
    group.add(chinPad);
  }

  if (style === "mustache" || style === "full_beard") {
    const stacheCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.028 * scaleH, mouthY + 0.005 * scaleH, mouthZ - 0.004 * scaleH),
      new THREE.Vector3(-0.013 * scaleH, mouthY + 0.012 * scaleH, mouthZ + 0.007 * scaleH),
      new THREE.Vector3(0, mouthY + 0.011 * scaleH, mouthZ + 0.01 * scaleH),
      new THREE.Vector3(0.013 * scaleH, mouthY + 0.012 * scaleH, mouthZ + 0.007 * scaleH),
      new THREE.Vector3(0.028 * scaleH, mouthY + 0.005 * scaleH, mouthZ - 0.004 * scaleH),
    ]);
    const stache = new THREE.Mesh(new THREE.TubeGeometry(stacheCurve, 14, 0.0055 * scaleH, 8, false), mat);
    group.add(stache);
  }

  group.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
  });
  return group;
}

/** Helper: append a smooth lofted elliptical limb/torso tube with linear-blend skin weights between 2-3 bones. */
function appendLoftedTube(
  buffers: { pos: number[]; uv: number[]; si: number[]; sw: number[] },
  rings: Array<{
    center: [number, number, number];
    rx: number;
    rz: number;
    boneA: number;
    weightA: number;
    boneB: number;
    weightB: number;
  }>,
  radialSegs = 14
): void {
  const ringCount = rings.length;
  for (let r = 0; r < ringCount - 1; r++) {
    const a = rings[r];
    const b = rings[r + 1];
    const v0 = r / Math.max(1, ringCount - 1);
    const v1 = (r + 1) / Math.max(1, ringCount - 1);

    for (let s = 0; s < radialSegs; s++) {
      const sNext = (s + 1) % radialSegs;
      const th0 = (s / radialSegs) * Math.PI * 2;
      const th1 = ((s + 1) / radialSegs) * Math.PI * 2;
      const u0 = s / radialSegs;
      const u1 = (s + 1) / radialSegs;

      const pA0: [number, number, number] = [a.center[0] + Math.cos(th0) * a.rx, a.center[1], a.center[2] + Math.sin(th0) * a.rz];
      const pA1: [number, number, number] = [a.center[0] + Math.cos(th1) * a.rx, a.center[1], a.center[2] + Math.sin(th1) * a.rz];
      const pB0: [number, number, number] = [b.center[0] + Math.cos(th0) * b.rx, b.center[1], b.center[2] + Math.sin(th0) * b.rz];
      const pB1: [number, number, number] = [b.center[0] + Math.cos(th1) * b.rx, b.center[1], b.center[2] + Math.sin(th1) * b.rz];

      const pushVert = (p: [number, number, number], u: number, v: number, ring: typeof a) => {
        buffers.pos.push(p[0], p[1], p[2]);
        buffers.uv.push(u, v);
        buffers.si.push(ring.boneA, ring.boneB, 0, 0);
        buffers.sw.push(ring.weightA, ring.weightB, 0, 0);
      };

      // Counter-clockwise outward winding
      pushVert(pA0, u0, v0, a);
      pushVert(pB0, u0, v1, b);
      pushVert(pB1, u1, v1, b);

      pushVert(pA0, u0, v0, a);
      pushVert(pB1, u1, v1, b);
      pushVert(pA1, u1, v0, a);
    }
  }
}

function appendSkinnedSpherePart(
  buffers: { pos: number[]; uv: number[]; si: number[]; sw: number[] },
  center: [number, number, number],
  rx: number,
  ry: number,
  rz: number,
  boneIdx: number,
  segW = 16,
  segH = 12
): void {
  const sph = new THREE.SphereGeometry(1, segW, segH);
  const nonIdx = sph.index ? sph.toNonIndexed() : sph;
  const p = nonIdx.getAttribute("position") as THREE.BufferAttribute;
  const u = nonIdx.getAttribute("uv") as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    buffers.pos.push(center[0] + p.getX(i) * rx, center[1] + p.getY(i) * ry, center[2] + p.getZ(i) * rz);
    buffers.uv.push(u ? u.getX(i) : 0, u ? u.getY(i) : 0);
    buffers.si.push(boneIdx, 0, 0, 0);
    buffers.sw.push(1, 0, 0, 0);
  }
  sph.dispose();
  if (nonIdx !== sph) nonIdx.dispose();
}

/**
 * Synchronous, zero-network smooth anatomical `THREE.SkinnedMesh` built on the exact `game_engine`
 * skeleton (`Root`, `pelvis`, `spine_01..03`, `neck_01`, `head`, `clavicle_*`, `upperarm_*`, `lowerarm_*`,
 * `hand_*`, `thigh_*`, `calf_*`, `foot_*`, `ball_*`). Used immediately at t=0, offline, and in `<12 MB`
 * standalone HTML exports—and seamlessly hot-upgraded in-place when MakeHuman's CC0 mesh finishes compiling.
 */
export function buildSmoothProceduralHumanRig(opts: {
  name?: string;
  heightMeters?: number;
  uniformColor?: THREE.ColorRepresentation;
  pantsColor?: THREE.ColorRepresentation;
  bootColor?: THREE.ColorRepresentation;
  skinColor?: THREE.ColorRepresentation;
  headgear?: HumanoidHeadgear;
  headgearColor?: THREE.ColorRepresentation;
  appearance?: HumanoidAppearanceOptions;
  materials?: TornusMaterialsKit;
}): CompiledHumanoidRig {
  const height = THREE.MathUtils.clamp(opts.appearance?.heightMeters ?? opts.heightMeters ?? 1.78, 1.35, 2.25);
  const s = height / 1.78;
  const weightNorm = THREE.MathUtils.clamp(opts.appearance?.weight ?? 0.45, 0, 1);
  const girth = 0.86 + weightNorm * 0.34;
  const isFemale = opts.appearance?.gender === "female";
  const shoulderW = (isFemale ? 0.175 : 0.205) * s * (0.94 + weightNorm * 0.14);
  const hipW = (isFemale ? 0.112 : 0.098) * s;

  const root = new THREE.Group();
  root.name = opts.name || "tornus_humanoid_skinned";

  // Build canonical game_engine bone hierarchy (feet flush at y = 0, facing +Z)
  const specs: Array<[string, string, [number, number, number]]> = [
    ["Root", "", [0, 0, 0]],
    ["pelvis", "Root", [0, 0.94 * s, 0]],
    ["spine_01", "pelvis", [0, 0.11 * s, 0]],
    ["spine_02", "spine_01", [0, 0.14 * s, 0]],
    ["spine_03", "spine_02", [0, 0.15 * s, 0]],
    ["neck_01", "spine_03", [0, 0.14 * s, 0]],
    ["head", "neck_01", [0, 0.10 * s, 0]],
    ["jaw", "head", [0, 0.02 * s, 0.04 * s]],
    ["clavicle_l", "spine_03", [0.06 * s, 0.09 * s, 0]],
    ["upperarm_l", "clavicle_l", [shoulderW - 0.06 * s, -0.01 * s, 0]],
    ["lowerarm_l", "upperarm_l", [0, -0.29 * s, 0]],
    ["hand_l", "lowerarm_l", [0, -0.26 * s, 0]],
    ["clavicle_r", "spine_03", [-0.06 * s, 0.09 * s, 0]],
    ["upperarm_r", "clavicle_r", [-(shoulderW - 0.06 * s), -0.01 * s, 0]],
    ["lowerarm_r", "upperarm_r", [0, -0.29 * s, 0]],
    ["hand_r", "lowerarm_r", [0, -0.26 * s, 0]],
    ["thigh_l", "pelvis", [hipW, -0.03 * s, 0]],
    ["calf_l", "thigh_l", [0, -0.43 * s, 0]],
    ["foot_l", "calf_l", [0, -0.41 * s, 0]],
    ["ball_l", "foot_l", [0, -0.06 * s, 0.10 * s]],
    ["thigh_r", "pelvis", [-hipW, -0.03 * s, 0]],
    ["calf_r", "thigh_r", [0, -0.43 * s, 0]],
    ["foot_r", "calf_r", [0, -0.41 * s, 0]],
    ["ball_r", "foot_r", [0, -0.06 * s, 0.10 * s]],
  ];

  const bones: THREE.Bone[] = [];
  const boneMap = new Map<string, THREE.Bone>();
  const idx = new Map<string, number>();

  for (const [name, parent, pos] of specs) {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(pos[0], pos[1], pos[2]);
    bones.push(b);
    boneMap.set(name, b);
    idx.set(name, bones.length - 1);
    if (parent && boneMap.has(parent)) {
      boneMap.get(parent)!.add(b);
    }
  }
  const rootBone = boneMap.get("Root")!;
  root.add(rootBone);
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);

  const bIdx = (n: string) => idx.get(n) ?? 0;
  const worldPos = (n: string): [number, number, number] => {
    const v = new THREE.Vector3();
    boneMap.get(n)!.getWorldPosition(v);
    return [v.x, v.y, v.z];
  };

  // 1. Skin mesh (head, neck, hands + smooth morphable mouth/jaw)
  const skinBuf = { pos: [] as number[], uv: [] as number[], si: [] as number[], sw: [] as number[] };
  const neckP = worldPos("neck_01");
  const headP = worldPos("head");
  appendLoftedTube(
    skinBuf,
    [
      { center: [0, neckP[1] - 0.04 * s, 0], rx: 0.062 * s, rz: 0.062 * s, boneA: bIdx("spine_03"), weightA: 0.6, boneB: bIdx("neck_01"), weightB: 0.4 },
      { center: [0, neckP[1] + 0.02 * s, 0], rx: 0.056 * s, rz: 0.058 * s, boneA: bIdx("neck_01"), weightA: 0.85, boneB: bIdx("head"), weightB: 0.15 },
      { center: [0, headP[1] + 0.01 * s, 0.004 * s], rx: 0.064 * s, rz: 0.072 * s, boneA: bIdx("head"), weightA: 0.9, boneB: bIdx("neck_01"), weightB: 0.1 },
    ],
    14
  );
  // Cranium + sculpted brow/cheek/chin oval + nose bridge + ears
  const faceWidthScale = 1 + (opts.appearance?.face?.width ?? 0) * 0.14 - (opts.appearance?.face?.gaunt ?? 0) * 0.09;
  appendSkinnedSpherePart(
    skinBuf,
    [0, headP[1] + 0.115 * s, 0.004 * s],
    0.088 * s * faceWidthScale,
    0.118 * s,
    0.102 * s,
    bIdx("head"),
    18,
    14
  );
  // Lower jaw/chin bound to `jaw` bone so speech opens the chin naturally!
  appendSkinnedSpherePart(
    skinBuf,
    [0, headP[1] + 0.028 * s, 0.044 * s],
    0.052 * s * faceWidthScale,
    0.044 * s,
    0.056 * s,
    bIdx("jaw"),
    12,
    10
  );
  // Nose + ears
  appendSkinnedSpherePart(skinBuf, [0, headP[1] + 0.098 * s, 0.104 * s], 0.016 * s, 0.028 * s, 0.022 * s, bIdx("head"), 10, 8);
  appendSkinnedSpherePart(skinBuf, [0.086 * s * faceWidthScale, headP[1] + 0.105 * s, -0.004 * s], 0.014 * s, 0.03 * s, 0.02 * s, bIdx("head"), 8, 8);
  appendSkinnedSpherePart(skinBuf, [-0.086 * s * faceWidthScale, headP[1] + 0.105 * s, -0.004 * s], 0.014 * s, 0.03 * s, 0.02 * s, bIdx("head"), 8, 8);
  // Hands
  const lh = worldPos("hand_l");
  const rh = worldPos("hand_r");
  appendSkinnedSpherePart(skinBuf, [lh[0], lh[1] - 0.055 * s, lh[2] + 0.01 * s], 0.034 * s, 0.072 * s, 0.024 * s, bIdx("hand_l"), 10, 8);
  appendSkinnedSpherePart(skinBuf, [rh[0], rh[1] - 0.055 * s, rh[2] + 0.01 * s], 0.034 * s, 0.072 * s, 0.024 * s, bIdx("hand_r"), 10, 8);

  const skinGeo = new THREE.BufferGeometry();
  skinGeo.setAttribute("position", new THREE.Float32BufferAttribute(skinBuf.pos, 3));
  skinGeo.setAttribute("uv", new THREE.Float32BufferAttribute(skinBuf.uv, 2));
  skinGeo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinBuf.si, 4));
  skinGeo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinBuf.sw, 4));
  skinGeo.computeVertexNormals();

  const skinMat = getSharedSkinMat(
    opts.materials,
    opts.appearance?.skinColor ?? opts.skinColor ?? "#d5a484",
    opts.appearance?.age ?? 0.35,
    false
  );

  const bodyMesh = new THREE.SkinnedMesh(skinGeo, skinMat);
  bodyMesh.name = "human_skin_body";
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  bodyMesh.frustumCulled = false;
  bodyMesh.bind(skeleton);
  root.add(bodyMesh);

  const garmentMeshes: THREE.SkinnedMesh[] = [];
  const makeSkinnedPart = (
    name: string,
    buf: { pos: number[]; uv: number[]; si: number[]; sw: number[] },
    mat: THREE.Material
  ) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(buf.pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(buf.uv, 2));
    geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(buf.si, 4));
    geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(buf.sw, 4));
    geo.computeVertexNormals();
    const m = new THREE.SkinnedMesh(geo, mat);
    m.name = name;
    m.castShadow = true;
    m.receiveShadow = true;
    m.frustumCulled = false;
    m.bind(skeleton);
    root.add(m);
    garmentMeshes.push(m);
  };

  // 2. Smooth tailored jacket / coat / sleeves
  const coatBuf = { pos: [] as number[], uv: [] as number[], si: [] as number[], sw: [] as number[] };
  const isFrock = opts.appearance?.garment === "frock_coat" || opts.appearance?.garment === "coat";
  const pelP = worldPos("pelvis");
  const sp1P = worldPos("spine_01");
  const sp2P = worldPos("spine_02");
  const sp3P = worldPos("spine_03");
  appendLoftedTube(
    coatBuf,
    [
      { center: [0, (isFrock ? 0.64 : 0.80) * s, 0], rx: (isFrock ? 0.205 : 0.175) * s * girth, rz: (isFrock ? 0.145 : 0.125) * s * girth, boneA: bIdx("pelvis"), weightA: 0.9, boneB: bIdx("spine_01"), weightB: 0.1 },
      { center: [0, pelP[1], 0], rx: 0.172 * s * girth, rz: 0.118 * s * girth, boneA: bIdx("pelvis"), weightA: 0.75, boneB: bIdx("spine_01"), weightB: 0.25 },
      { center: [0, sp1P[1], 0], rx: 0.158 * s * girth, rz: 0.112 * s * girth, boneA: bIdx("spine_01"), weightA: 0.85, boneB: bIdx("spine_02"), weightB: 0.15 },
      { center: [0, sp2P[1], 0.008 * s], rx: 0.186 * s * girth, rz: 0.128 * s * girth, boneA: bIdx("spine_02"), weightA: 0.75, boneB: bIdx("spine_03"), weightB: 0.25 },
      { center: [0, sp3P[1] + 0.08 * s, 0.004 * s], rx: (shoulderW + 0.025 * s), rz: 0.118 * s * girth, boneA: bIdx("spine_03"), weightA: 0.9, boneB: bIdx("neck_01"), weightB: 0.1 },
      { center: [0, neckP[1] - 0.01 * s, 0], rx: 0.088 * s, rz: 0.084 * s, boneA: bIdx("spine_03"), weightA: 0.7, boneB: bIdx("neck_01"), weightB: 0.3 },
    ],
    18
  );
  // Sleeves (left + right smoothly skinned across upperarm -> lowerarm -> wrist)
  for (const side of ["l", "r"] as const) {
    const uP = worldPos(`upperarm_${side}`);
    const lP = worldPos(`lowerarm_${side}`);
    const hP = worldPos(`hand_${side}`);
    appendLoftedTube(
      coatBuf,
      [
        { center: [uP[0], uP[1] + 0.03 * s, uP[2]], rx: 0.068 * s * girth, rz: 0.068 * s * girth, boneA: bIdx(`upperarm_${side}`), weightA: 0.7, boneB: bIdx(`clavicle_${side}`), weightB: 0.3 },
        { center: [uP[0], (uP[1] + lP[1]) * 0.5, uP[2]], rx: 0.058 * s * girth, rz: 0.058 * s * girth, boneA: bIdx(`upperarm_${side}`), weightA: 1.0, boneB: bIdx(`lowerarm_${side}`), weightB: 0 },
        { center: [lP[0], lP[1], lP[2]], rx: 0.052 * s * girth, rz: 0.052 * s * girth, boneA: bIdx(`upperarm_${side}`), weightA: 0.45, boneB: bIdx(`lowerarm_${side}`), weightB: 0.55 },
        { center: [hP[0], hP[1] + 0.02 * s, hP[2]], rx: 0.042 * s, rz: 0.042 * s, boneA: bIdx(`lowerarm_${side}`), weightA: 0.9, boneB: bIdx(`hand_${side}`), weightB: 0.1 },
      ],
      12
    );
  }
  const coatMat = getSharedGarmentMat(opts.materials, opts.uniformColor ?? "#2c2f38", opts.appearance?.fabric ?? "wool");
  makeSkinnedPart("human_garment_coat", coatBuf, coatMat);

  // 3. Smooth tailored trousers (pelvis -> thighs -> calves -> ankles)
  const pantsBuf = { pos: [] as number[], uv: [] as number[], si: [] as number[], sw: [] as number[] };
  for (const side of ["l", "r"] as const) {
    const thP = worldPos(`thigh_${side}`);
    const caP = worldPos(`calf_${side}`);
    const foP = worldPos(`foot_${side}`);
    appendLoftedTube(
      pantsBuf,
      [
        { center: [thP[0], thP[1] + 0.05 * s, thP[2]], rx: 0.095 * s * girth, rz: 0.098 * s * girth, boneA: bIdx("pelvis"), weightA: 0.55, boneB: bIdx(`thigh_${side}`), weightB: 0.45 },
        { center: [thP[0], (thP[1] + caP[1]) * 0.5, thP[2]], rx: 0.082 * s * girth, rz: 0.084 * s * girth, boneA: bIdx(`thigh_${side}`), weightA: 1.0, boneB: bIdx(`calf_${side}`), weightB: 0 },
        { center: [caP[0], caP[1], caP[2]], rx: 0.068 * s * girth, rz: 0.072 * s * girth, boneA: bIdx(`thigh_${side}`), weightA: 0.45, boneB: bIdx(`calf_${side}`), weightB: 0.55 },
        { center: [foP[0], foP[1] + 0.05 * s, foP[2]], rx: 0.054 * s, rz: 0.056 * s, boneA: bIdx(`calf_${side}`), weightA: 0.9, boneB: bIdx(`foot_${side}`), weightB: 0.1 },
      ],
      14
    );
  }
  const pantsMat = getSharedGarmentMat(opts.materials, opts.pantsColor ?? "#23252d", opts.appearance?.fabric ?? "wool");
  makeSkinnedPart("human_garment_trousers", pantsBuf, pantsMat);

  // 4. Sculpted leather boots / shoes
  const bootBuf = { pos: [] as number[], uv: [] as number[], si: [] as number[], sw: [] as number[] };
  for (const side of ["l", "r"] as const) {
    const foP = worldPos(`foot_${side}`);
    appendSkinnedSpherePart(bootBuf, [foP[0], 0.048 * s, foP[2] + 0.042 * s], 0.054 * s, 0.048 * s, 0.132 * s, bIdx(`foot_${side}`), 12, 10);
  }
  const bootMat = getSharedGarmentMat(opts.materials, opts.bootColor ?? "#1d1714", "leather");
  makeSkinnedPart("human_garment_boots", bootBuf, bootMat);

  // 5. Hair + optional facial hair (e.g. Lincoln chin beard)
  const hairCol = opts.appearance?.hairColor ?? "#271d17";
  const hairStyle = resolveDefaultHairStyle(opts.appearance);
  if (hairStyle !== "bald") {
    const hairBuf = { pos: [] as number[], uv: [] as number[], si: [] as number[], sw: [] as number[] };
    appendSkinnedSpherePart(
      hairBuf,
      [0, headP[1] + 0.145 * s, -0.016 * s],
      0.094 * s * faceWidthScale,
      0.092 * s,
      0.106 * s,
      bIdx("head"),
      14,
      10
    );
    if (hairStyle === "long" || hairStyle === "bob") {
      const dropY = hairStyle === "long" ? 0.04 * s : 0.072 * s;
      const dropH = hairStyle === "long" ? 0.13 * s : 0.092 * s;
      appendSkinnedSpherePart(hairBuf, [0, headP[1] + dropY, -0.068 * s], 0.102 * s, dropH, 0.062 * s, bIdx("head"), 12, 10);
    }
    const hairMat = getSharedGarmentMat(opts.materials, hairCol, "velvet", { roughness: 0.78 });
    makeSkinnedPart("human_hair", hairBuf, hairMat);
  }

  const facialHair = opts.appearance?.facialHair ?? "none";
  if (facialHair !== "none") {
    const beardBuf = { pos: [] as number[], uv: [] as number[], si: [] as number[], sw: [] as number[] };
    if (facialHair === "chin_beard" || facialHair === "full_beard") {
      appendSkinnedSpherePart(
        beardBuf,
        [0, headP[1] + 0.018 * s, 0.038 * s],
        0.066 * s * faceWidthScale,
        0.048 * s,
        0.062 * s,
        bIdx("jaw"),
        12,
        10
      );
    }
    if (facialHair === "mustache" || facialHair === "full_beard") {
      appendSkinnedSpherePart(beardBuf, [0, headP[1] + 0.064 * s, 0.094 * s], 0.034 * s, 0.012 * s, 0.016 * s, bIdx("head"), 10, 8);
    }
    const beardMat = new THREE.MeshStandardMaterial({ color: hairCol, roughness: 0.84 });
    makeSkinnedPart("human_facial_hair", beardBuf, beardMat);
  }

  // 6. Realistic eyeballs + optional headwear attached cleanly to `head` bone
  const headBone = boneMap.get("head")!;
  const lEyeLocal = new THREE.Vector3(0.032 * s, 0.12 * s, 0.088 * s);
  const rEyeLocal = new THREE.Vector3(-0.032 * s, 0.12 * s, 0.088 * s);
  const { leftEye, rightEye } = buildEyePair(
    lEyeLocal,
    rEyeLocal,
    opts.appearance?.eyeColor ?? "#4c4036",
    s
  );
  headBone.add(leftEye, rightEye, buildEyebrowPair(lEyeLocal, rEyeLocal, hairCol, s));

  const hat = buildSculptedHeadgear(
    opts.headgear ?? "none",
    opts.headgearColor ?? opts.uniformColor ?? "#1d1d22",
    0.228 * s,
    opts.materials,
    0.004 * s
  );
  if (hat) headBone.add(hat);

  const bindLocalRotations = new Map<string, THREE.Quaternion>();
  const naturalRestLocalRotations = new Map<string, THREE.Quaternion>();
  const bindLocalPositions = new Map<string, THREE.Vector3>();
  for (const [name, b] of boneMap.entries()) {
    bindLocalRotations.set(name, b.quaternion.clone());
    naturalRestLocalRotations.set(name, b.quaternion.clone());
    bindLocalPositions.set(name, b.position.clone());
  }

  const dispose = () => {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    root.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.isMesh) {
        if (m.geometry) geos.add(m.geometry);
        if (Array.isArray(m.material)) m.material.forEach((mm) => mats.add(mm));
        else if (m.material) mats.add(m.material);
      }
    });
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => {
      if (!m.userData?.__tornusSharedMat) m.dispose();
    });
  };

  return {
    source: "procedural-skinned",
    root,
    skeleton,
    bones: boneMap,
    bodyMesh,
    garmentMeshes,
    leftEye,
    rightEye,
    jawBone: boneMap.get("jaw") ?? null,
    morphIndices: new Map(),
    morphMeshes: [bodyMesh],
    heightMeters: height,
    bindLocalRotations,
    naturalRestLocalRotations,
    bindLocalPositions,
    dispose,
  };
}

// Module-level shared browser cache so spawning 2..N MakeHuman characters reuses parsed base.obj / weights in <35ms!
interface CachedMakeHumanBaseAssets {
  parsedObj: ParsedMakeHumanObj;
  rigJson: Record<string, MakeHumanRigBoneSpec>;
  weightsJson: { weights?: Record<string, Array<[number, number]>> };
  vgroupsJson: Record<string, unknown>;
}
let cachedBasePromise: Promise<CachedMakeHumanBaseAssets> | null = null;
const cachedTargetDeltas = new Map<string, Promise<TargetDeltaEntry[]>>();

/**
 * Determine whether a MakeHuman base-mesh triangle centroid is exposed anatomical skin
 * (head/face/ears, tight cylindrical neck column, or hands/fingers) vs covered torso/shoulders.
 * Tightly bounds the back/sides of the neck column (`|cx| < 6.4 cm`) so trapezius and upper
 * shoulder-blade triangles NEVER poke through tailored coats or shirt collars.
 */
export function shouldKeepMakeHumanSkinTriangle(params: {
  cx: number;
  cy: number;
  cz: number;
  wHead: number;
  wHand: number;
  headWorldY: number;
  neckWorldY: number;
  neckWorldZ: number;
  scaleHeight: number;
}): boolean {
  const { cx, cy, cz, wHead, wHand, headWorldY, neckWorldY, neckWorldZ, scaleHeight: sH } = params;
  const inNeckColumn = Math.abs(cx) < 0.064 * sH;
  const neckFloorY = cz < neckWorldZ + 0.008 * sH ? neckWorldY - 0.004 * sH : neckWorldY - 0.018 * sH;
  const isExposedHeadNeck =
    (cy > headWorldY - 0.062 * sH && Math.abs(cx) < 0.13 * sH) ||
    (inNeckColumn && cy > neckFloorY && (wHead > 0.22 || cy > neckWorldY - 0.002 * sH));
  const isExposedHand = wHand > 0.22;
  return isExposedHeadNeck || isExposedHand;
}

/**
 * Compile a bespoke GPU-skinned anatomical human from MakeHuman's CC0 1.0 upstream (`base.obj`,
 * `rig.game_engine.json`, `weights.game_engine.json`, `.target` body/face morphs, and `.target`
 * facial viseme/blink blendshapes), dressed with GPU-skinned conformal garments, glossy eyeballs,
 * and sculpted headwear.
 */
export async function compileParametricMakeHuman(opts: {
  name?: string;
  heightMeters?: number;
  uniformColor?: THREE.ColorRepresentation;
  pantsColor?: THREE.ColorRepresentation;
  bootColor?: THREE.ColorRepresentation;
  skinColor?: THREE.ColorRepresentation;
  headgear?: HumanoidHeadgear;
  headgearColor?: THREE.ColorRepresentation;
  appearance?: HumanoidAppearanceOptions;
  materials?: TornusMaterialsKit;
  includeFacialMorphs?: boolean;
}): Promise<CompiledHumanoidRig> {
  const { bodyTargets, expressionTargets } = resolveTargetSpecsForAppearance(opts.appearance);
  const allTargetPaths = Array.from(
    new Set([...bodyTargets.map((t) => t.path), ...expressionTargets.map((e) => e.path)])
  );

  const resp = await fetch("/api/tornus/character/bundle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ targets: allTargetPaths }),
  });
  if (!resp.ok) {
    throw new Error(`Character bundle endpoint failed (${resp.status})`);
  }
  const bundle = (await resp.json()) as {
    urls: {
      baseObj: string;
      rig: string;
      weights: string;
      vertexGroups: string;
      targets: Record<string, string>;
    };
  };

  if (!cachedBasePromise) {
    cachedBasePromise = (async () => {
      const [objText, rigJson, weightsJson, vgroupsJson] = await Promise.all([
        fetch(bundle.urls.baseObj).then((r) => r.text()),
        fetch(bundle.urls.rig).then((r) => r.json()),
        fetch(bundle.urls.weights).then((r) => r.json()),
        fetch(bundle.urls.vertexGroups).then((r) => r.json()),
      ]);
      return {
        parsedObj: parseMakeHumanObj(objText, MAKEHUMAN_BODY_MAX_VERTEX),
        rigJson: rigJson as Record<string, MakeHumanRigBoneSpec>,
        weightsJson: weightsJson as { weights?: Record<string, Array<[number, number]>> },
        vgroupsJson: vgroupsJson as Record<string, unknown>,
      };
    })().catch((err) => {
      cachedBasePromise = null;
      throw err;
    });
  }

  const base = await cachedBasePromise;

  const loadTarget = (relPath: string): Promise<TargetDeltaEntry[]> => {
    const url = bundle.urls.targets[relPath];
    if (!url) return Promise.resolve([]);
    const existing = cachedTargetDeltas.get(relPath);
    if (existing) return existing;
    const p = fetch(url)
      .then((r) => (r.ok ? r.text() : ""))
      .then((txt) => parseMakeHumanTarget(txt))
      .catch(() => []);
    cachedTargetDeltas.set(relPath, p);
    return p;
  };

  const [loadedBodyDeltas, loadedExprDeltas] = await Promise.all([
    Promise.all(bodyTargets.map(async (t) => ({ deltas: await loadTarget(t.path), weight: t.weight }))),
    Promise.all(expressionTargets.map(async (e) => ({ key: e.key, deltas: await loadTarget(e.path) }))),
  ]);

  // 1. Apply macro & facial sculpting morphs in decimeters across ALL vertices (body + joint cubes!)
  const morphedRaw = applyTargetDeltas(base.parsedObj.rawVertices, loadedBodyDeltas);

  // Measure body Y bounds (vertices 0..13379) to ground feet cleanly at y=0 and normalize to target heightMeters
  let minY = Infinity;
  let maxY = -Infinity;
  const bodyVertLimit = Math.min(MAKEHUMAN_BODY_MAX_VERTEX + 1, base.parsedObj.vertexCount);
  for (let vi = 0; vi < bodyVertLimit; vi++) {
    const y = morphedRaw[vi * 3 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const rawHeightDecimeters = Math.max(5.0, maxY - minY);
  const targetHeightMeters = THREE.MathUtils.clamp(
    opts.appearance?.heightMeters ?? opts.heightMeters ?? rawHeightDecimeters * 0.1,
    1.35,
    2.25
  );
  const unitScale = targetHeightMeters / rawHeightDecimeters;

  const morphedMeters = new Float32Array(morphedRaw.length);
  for (let vi = 0; vi < base.parsedObj.vertexCount; vi++) {
    const o = vi * 3;
    morphedMeters[o] = morphedRaw[o] * unitScale;
    morphedMeters[o + 1] = (morphedRaw[o + 1] - minY) * unitScale;
    morphedMeters[o + 2] = morphedRaw[o + 2] * unitScale;
  }

  // 2. Build morphed game_engine skeleton & normalized top-4 skinning weights
  const { bones, boneMap, skeleton, skinIndicesPerOrigVert, skinWeightsPerOrigVert } =
    buildMakeHumanSkeletonAndWeights(
      morphedMeters,
      minY,
      unitScale,
      base.rigJson,
      base.weightsJson,
      base.vgroupsJson,
      base.parsedObj.vertexCount
    );

  // 3. Assemble triangulated body geometry (head, neck, ears, wrists, hands & 10 fingers) with welded smooth normals
  const boneIndexSet = (pred: (name: string) => boolean): Set<number> => {
    const s = new Set<number>();
    bones.forEach((b, idx) => {
      if (pred(b.name)) s.add(idx);
    });
    return s;
  };
  const handBoneIds = boneIndexSet(
    (n) =>
      n.startsWith("hand_") ||
      n.startsWith("index_") ||
      n.startsWith("middle_") ||
      n.startsWith("pinky_") ||
      n.startsWith("ring_") ||
      n.startsWith("thumb_")
  );
  const headBoneIds = boneIndexSet((n) => n === "head" || n === "neck_01");
  const boneIdx = (name: string): number => bones.findIndex((b) => b.name === name);

  const sumGroupWeight = (origV: number, groupIds: Set<number>): number => {
    let sum = 0;
    const baseOff = origV * 4;
    for (let k = 0; k < 4; k++) {
      if (groupIds.has(skinIndicesPerOrigVert[baseOff + k])) {
        sum += skinWeightsPerOrigVert[baseOff + k];
      }
    }
    return sum;
  };

  const root = new THREE.Group();
  root.name = opts.name || "tornus_makehuman_cc0";
  const rootBone = boneMap.get("Root") ?? bones[0];
  root.add(rootBone);
  root.updateMatrixWorld(true);

  const sH = targetHeightMeters / 1.78;
  const getBoneW = (name: string): THREE.Vector3 => {
    const v = new THREE.Vector3();
    boneMap.get(name)?.getWorldPosition(v);
    return v;
  };
  const headBone = boneMap.get("head") ?? rootBone;
  const headWorld = getBoneW("head");
  const neckWorld = getBoneW("neck_01");
  const spine1World = getBoneW("spine_01");
  const spine2World = getBoneW("spine_02");
  const spine3World = getBoneW("spine_03");
  const pelvisWorld = getBoneW("pelvis");
  const clavLW = getBoneW("clavicle_l");
  const clavRW = getBoneW("clavicle_r");
  const upperArmLW = getBoneW("upperarm_l");
  const upperArmRW = getBoneW("upperarm_r");
  const lowerArmLW = getBoneW("lowerarm_l");
  const lowerArmRW = getBoneW("lowerarm_r");
  const handLW = getBoneW("hand_l");
  const handRW = getBoneW("hand_r");
  const thighLW = getBoneW("thigh_l");
  const thighRW = getBoneW("thigh_r");
  const calfLW = getBoneW("calf_l");
  const calfRW = getBoneW("calf_r");
  const footLW = getBoneW("foot_l");
  const footRW = getBoneW("foot_r");
  const ballLW = getBoneW("ball_l");
  const ballRW = getBoneW("ball_r");

  const lEyeW =
    meanVertexPosMeters(morphedMeters, expandVertexGroupRanges(base.vgroupsJson["helper-l-eye"])) ??
    new THREE.Vector3(0.033 * sH, headWorld.y + 0.033 * sH, headWorld.z + 0.116 * sH);
  const rEyeW =
    meanVertexPosMeters(morphedMeters, expandVertexGroupRanges(base.vgroupsJson["helper-r-eye"])) ??
    new THREE.Vector3(-0.033 * sH, headWorld.y + 0.033 * sH, headWorld.z + 0.116 * sH);
  const upperTeethW =
    meanVertexPosMeters(morphedMeters, expandVertexGroupRanges(base.vgroupsJson["helper-upper-teeth"])) ??
    new THREE.Vector3(0, headWorld.y - 0.025 * sH, headWorld.z + 0.116 * sH);
  const lowerTeethW =
    meanVertexPosMeters(morphedMeters, expandVertexGroupRanges(base.vgroupsJson["helper-lower-teeth"])) ??
    new THREE.Vector3(0, headWorld.y - 0.043 * sH, headWorld.z + 0.112 * sH);
  const mouthCenterY = (upperTeethW.y + lowerTeethW.y) * 0.5;
  const mouthZ = Math.max(upperTeethW.z, lowerTeethW.z);

  // Measure live morphed head & torso cross-sections so clothes, hair, eyebrows & beard fit EVERY body morph to the mm!
  const probeFaceZ = (tx: number, yRel: number, tolX = 0.015 * sH, tolY = 0.012 * sH): number => {
    let bestZ = -9;
    for (let vi = 0; vi < bodyVertLimit; vi++) {
      const vx = morphedMeters[vi * 3];
      const vy = morphedMeters[vi * 3 + 1] - headWorld.y;
      const vz = morphedMeters[vi * 3 + 2] - headWorld.z;
      if (Math.abs(vx - tx) < tolX && Math.abs(vy - yRel) < tolY && vz > bestZ) {
        bestZ = vz;
      }
    }
    return bestZ > -5 ? bestZ : 0.135 * sH;
  };
  let headMinX = 9, headMaxX = -9, headMinZ = 9, headCrownY = -9, headChinY = 9;
  for (let vi = 0; vi < bodyVertLimit; vi++) {
    if (sumGroupWeight(vi, headBoneIds) < 0.45) continue;
    const vx = morphedMeters[vi * 3];
    const vy = morphedMeters[vi * 3 + 1] - headWorld.y;
    const vz = morphedMeters[vi * 3 + 2] - headWorld.z;
    if (vy > -0.02 * sH) {
      if (vx < headMinX) headMinX = vx;
      if (vx > headMaxX) headMaxX = vx;
      if (vz < headMinZ) headMinZ = vz;
      if (vy > headCrownY) headCrownY = vy;
    }
    if (Math.abs(vx) < 0.03 * sH && vz > 0.07 * sH && vy < headChinY) {
      headChinY = vy;
    }
  }
  if (!Number.isFinite(headMinX) || headMinX > 0) {
    headMinX = -0.092 * sH;
    headMaxX = 0.092 * sH;
    headMinZ = -0.056 * sH;
    headCrownY = 0.162 * sH;
  }
  if (!Number.isFinite(headChinY) || headChinY > 0) headChinY = -0.086 * sH;

  const measureTorsoSlice = (targetY: number, fallbackRx: number, fallbackRz: number, fallbackCz: number) => {
    let maxX = 0, minZ = 9, maxZ = -9, hits = 0;
    for (let vi = 0; vi < bodyVertLimit; vi++) {
      const vx = morphedMeters[vi * 3];
      const vy = morphedMeters[vi * 3 + 1];
      const vz = morphedMeters[vi * 3 + 2];
      if (Math.abs(vy - targetY) < 0.025 * sH && Math.abs(vx) < 0.24 * sH) {
        if (Math.abs(vx) > maxX) maxX = Math.abs(vx);
        if (vz < minZ) minZ = vz;
        if (vz > maxZ) maxZ = vz;
        hits++;
      }
    }
    if (hits < 8 || maxX < 0.04) return { rx: fallbackRx, rz: fallbackRz, cz: fallbackCz };
    return {
      rx: Math.min(0.24 * sH, maxX),
      rz: Math.max(0.055 * sH, (maxZ - minZ) * 0.5),
      cz: (minZ + maxZ) * 0.5,
    };
  };

  // Compute full welded smooth normals BEFORE filtering body triangles so neck/wrist boundary normals stay 100% smooth
  const cCount = base.parsedObj.cornerCount;
  const origIdx = base.parsedObj.cornerToOrigVert;
  const fullPositions = new Float32Array(cCount * 3);
  for (let c = 0; c < cCount; c++) {
    const vi = origIdx[c];
    fullPositions[c * 3] = morphedMeters[vi * 3];
    fullPositions[c * 3 + 1] = morphedMeters[vi * 3 + 1];
    fullPositions[c * 3 + 2] = morphedMeters[vi * 3 + 2];
  }
  const fullWeldedNormals = computeWeldedSmoothNormals(fullPositions, origIdx, base.parsedObj.vertexCount);

  // Filter `makehuman_body` to ONLY exposed anatomical skin (head, face, ears, neck column, wrists & hands/fingers)
  // so covered shoulder/trapezius, torso, leg, and foot skin NEVER pokes through tailored coats, trousers, or shoes!
  const keptCorners: number[] = [];
  const triCount = Math.floor(cCount / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const v0 = origIdx[i0], v1 = origIdx[i0 + 1], v2 = origIdx[i0 + 2];
    const cx = (fullPositions[i0 * 3] + fullPositions[(i0 + 1) * 3] + fullPositions[(i0 + 2) * 3]) / 3;
    const cy = (fullPositions[i0 * 3 + 1] + fullPositions[(i0 + 1) * 3 + 1] + fullPositions[(i0 + 2) * 3 + 1]) / 3;
    const cz = (fullPositions[i0 * 3 + 2] + fullPositions[(i0 + 1) * 3 + 2] + fullPositions[(i0 + 2) * 3 + 2]) / 3;
    const wHead = (sumGroupWeight(v0, headBoneIds) + sumGroupWeight(v1, headBoneIds) + sumGroupWeight(v2, headBoneIds)) / 3;
    const wHand = (sumGroupWeight(v0, handBoneIds) + sumGroupWeight(v1, handBoneIds) + sumGroupWeight(v2, handBoneIds)) / 3;
    if (
      shouldKeepMakeHumanSkinTriangle({
        cx,
        cy,
        cz,
        wHead,
        wHand,
        headWorldY: headWorld.y,
        neckWorldY: neckWorld.y,
        neckWorldZ: neckWorld.z,
        scaleHeight: sH,
      })
    ) {
      keptCorners.push(i0, i0 + 1, i0 + 2);
    }
  }

  const keptCount = keptCorners.length;
  const positions = new Float32Array(keptCount * 3);
  const normals = new Float32Array(keptCount * 3);
  const uvs = new Float32Array(keptCount * 2);
  const skinIndices = new Uint16Array(keptCount * 4);
  const skinWeights = new Float32Array(keptCount * 4);
  const vertexColors = new Float32Array(keptCount * 3);
  const hasStubble = opts.appearance?.facialHair === "stubble";

  for (let i = 0; i < keptCount; i++) {
    const c = keptCorners[i];
    const vi = origIdx[c];
    const px = fullPositions[c * 3];
    const py = fullPositions[c * 3 + 1];
    const pz = fullPositions[c * 3 + 2];
    const nx = fullWeldedNormals[c * 3];
    const ny = fullWeldedNormals[c * 3 + 1];
    const nz = fullWeldedNormals[c * 3 + 2];

    positions[i * 3] = px;
    positions[i * 3 + 1] = py;
    positions[i * 3 + 2] = pz;
    normals[i * 3] = nx;
    normals[i * 3 + 1] = ny;
    normals[i * 3 + 2] = nz;
    uvs[i * 2] = base.parsedObj.uvs[c * 2];
    uvs[i * 2 + 1] = base.parsedObj.uvs[c * 2 + 1];

    skinIndices[i * 4] = skinIndicesPerOrigVert[vi * 4];
    skinIndices[i * 4 + 1] = skinIndicesPerOrigVert[vi * 4 + 1];
    skinIndices[i * 4 + 2] = skinIndicesPerOrigVert[vi * 4 + 2];
    skinIndices[i * 4 + 3] = skinIndicesPerOrigVert[vi * 4 + 3];

    skinWeights[i * 4] = skinWeightsPerOrigVert[vi * 4];
    skinWeights[i * 4 + 1] = skinWeightsPerOrigVert[vi * 4 + 1];
    skinWeights[i * 4 + 2] = skinWeightsPerOrigVert[vi * 4 + 2];
    skinWeights[i * 4 + 3] = skinWeightsPerOrigVert[vi * 4 + 3];

    let r = 1.0;
    let g = 1.0;
    let b = 1.0;

    if (py > neckWorld.y) {
      // Soft eyelid / socket ambient occlusion around both eyes
      const dEyeL = Math.hypot((px - lEyeW.x) * 0.85, (py - lEyeW.y) * 1.45, (pz - lEyeW.z) * 0.9);
      const dEyeR = Math.hypot((px - rEyeW.x) * 0.85, (py - rEyeW.y) * 1.45, (pz - rEyeW.z) * 0.9);
      const dEye = Math.min(dEyeL, dEyeR);
      if (dEye < 0.024 * sH) {
        const k = 1 - dEye / (0.024 * sH);
        const crease = k * k * 0.28;
        r *= 1 - crease * 0.82;
        g *= 1 - crease * 1.05;
        b *= 1 - crease * 1.12;
      }

      // Natural rosy lip tint & dark interior oral cavity (so open-mouth speech looks dark inside!)
      const mouthDx = Math.abs(px) / (0.032 * sH);
      const mouthDy = (py - mouthCenterY) / (0.017 * sH);
      const mouthEllip = mouthDx * mouthDx + mouthDy * mouthDy;
      if (mouthEllip < 1.35 && pz > headWorld.z + 0.05 * sH) {
        if (pz < mouthZ + 0.008 * sH || nz < 0.25) {
          const cav = THREE.MathUtils.clamp(1 - mouthEllip * 0.65, 0, 1);
          r = THREE.MathUtils.lerp(r, 0.22, cav);
          g = THREE.MathUtils.lerp(g, 0.11, cav);
          b = THREE.MathUtils.lerp(b, 0.11, cav);
        } else if (mouthEllip < 1.0) {
          const lipK = (1 - mouthEllip) * 0.56;
          r = THREE.MathUtils.lerp(r, 0.92, lipK);
          g = THREE.MathUtils.lerp(g, 0.64, lipK);
          b = THREE.MathUtils.lerp(b, 0.62, lipK);
        }
      }

      // Subtle nostril underside AO + warm cheek flush
      const noseY = (lEyeW.y + upperTeethW.y) * 0.5 - 0.006 * sH;
      if (Math.abs(px) < 0.02 * sH && Math.abs(py - noseY) < 0.012 * sH && pz > mouthZ && ny < -0.35) {
        const nos = (-ny - 0.35) * 0.45;
        r *= 1 - nos * 0.7;
        g *= 1 - nos * 0.85;
        b *= 1 - nos * 0.9;
      }
      const cheekDist = Math.min(
        Math.hypot(px - 0.046 * sH, py - (lEyeW.y - 0.028 * sH)),
        Math.hypot(px + 0.046 * sH, py - (rEyeW.y - 0.028 * sH))
      );
      if (cheekDist < 0.036 * sH && pz > headWorld.z + 0.075 * sH) {
        const blush = (1 - cheekDist / (0.036 * sH)) * 0.14;
        r = Math.min(1.06, r + blush * 0.35);
        g *= 1 - blush * 0.35;
        b *= 1 - blush * 0.45;
      }

      // Photoreal soft 5-o'clock-shadow stubble tint along jaw/chin (ZERO jagged polygons!)
      if (hasStubble) {
        const yRel = (py - headWorld.y) / sH;
        const zRel = (pz - headWorld.z) / sH;
        const xAbs = Math.abs(px) / sH;
        if (yRel < -0.022 && yRel > -0.092 && zRel > 0.055 && xAbs < 0.072 && mouthEllip > 0.9) {
          const fy = THREE.MathUtils.smoothstep(yRel, -0.092, -0.06) * (1 - THREE.MathUtils.smoothstep(yRel, -0.035, -0.02));
          const fx = 1 - THREE.MathUtils.smoothstep(xAbs, 0.052, 0.072);
          const stub = fy * fx * 0.17;
          r *= 1 - stub * 1.1;
          g *= 1 - stub * 1.02;
          b *= 1 - stub * 0.95;
        }
      }
    }

    vertexColors[i * 3] = r;
    vertexColors[i * 3 + 1] = g;
    vertexColors[i * 3 + 2] = b;
  }

  const bodyGeo = new THREE.BufferGeometry();
  bodyGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  bodyGeo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  bodyGeo.setAttribute("color", new THREE.BufferAttribute(vertexColors, 3));
  bodyGeo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  bodyGeo.setAttribute("skinIndex", new THREE.BufferAttribute(skinIndices, 4));
  bodyGeo.setAttribute("skinWeight", new THREE.BufferAttribute(skinWeights, 4));

  // Omit heavy 9-morph-target facial blendshape buffers on distant armed tactical guards when no face morphs/voice were requested
  const includeFacialMorphs = opts.includeFacialMorphs !== false;
  const morphPositionAttrs: THREE.BufferAttribute[] = [];
  const morphIndices = new Map<string, number>();
  if (includeFacialMorphs) {
    for (const expr of loadedExprDeltas) {
      if (expr.deltas.length === 0) continue;
      const deltaMap = new Map<number, TargetDeltaEntry>();
      for (const d of expr.deltas) deltaMap.set(d.index, d);
      const morphPos = new Float32Array(positions);
      let touched = 0;
      for (let i = 0; i < keptCount; i++) {
        const d = deltaMap.get(origIdx[keptCorners[i]]);
        if (!d) continue;
        morphPos[i * 3] += d.dx * unitScale;
        morphPos[i * 3 + 1] += d.dy * unitScale;
        morphPos[i * 3 + 2] += d.dz * unitScale;
        touched++;
      }
      if (touched > 0) {
        const attr = new THREE.BufferAttribute(morphPos, 3);
        attr.name = expr.key;
        morphIndices.set(expr.key, morphPositionAttrs.length);
        morphPositionAttrs.push(attr);
      }
    }
  }
  if (morphPositionAttrs.length > 0) {
    bodyGeo.morphAttributes.position = morphPositionAttrs;
    bodyGeo.morphTargetsRelative = false;
  }

  const skinMat = getSharedSkinMat(
    opts.materials,
    opts.appearance?.skinColor ?? opts.skinColor ?? "#d5a484",
    opts.appearance?.age ?? 0.4,
    true
  );

  const bodyMesh = new THREE.SkinnedMesh(bodyGeo, skinMat);
  bodyMesh.name = "makehuman_body";
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  bodyMesh.frustumCulled = false;
  bodyMesh.bind(skeleton);
  bodyMesh.updateMorphTargets();
  root.add(bodyMesh);

  // 4. Savile-Row Tailored Skinned Wardrobe fitted directly to MakeHuman's morphed skeleton & measured body radii!
  //    Zero sawtooth triangle cuts, crisp straight cuffs & hems, real 3D lapels, shirt collar, tie/bow-tie, & dress shoes.
  const garmentMeshes: THREE.SkinnedMesh[] = [];
  const morphMeshes: THREE.SkinnedMesh[] = [bodyMesh];
  const fabric: GarmentFabricKind = opts.appearance?.fabric ?? "wool";
  const garmentPreset: HumanoidGarmentPreset = opts.appearance?.garment ?? "coat";
  const isFrock = garmentPreset === "frock_coat" || garmentPreset === "coat";
  const hasLapels =
    garmentPreset === "frock_coat" ||
    garmentPreset === "suit_jacket" ||
    garmentPreset === "blazer" ||
    garmentPreset === "coat";

  const weightNorm = THREE.MathUtils.clamp(opts.appearance?.weight ?? 0.45, 0, 1);
  const girthFit = 0.94 + weightNorm * 0.2;

  const slPelvis = measureTorsoSlice(pelvisWorld.y, 0.178 * sH, 0.122 * sH, pelvisWorld.z);
  const slSp1 = measureTorsoSlice(spine1World.y, 0.172 * sH, 0.116 * sH, spine1World.z + 0.025 * sH);
  const slSp2 = measureTorsoSlice(spine2World.y, 0.158 * sH, 0.104 * sH, spine2World.z + 0.03 * sH);
  const slSp3 = measureTorsoSlice(spine3World.y, 0.168 * sH, 0.106 * sH, spine3World.z + 0.035 * sH);
  const chestY = THREE.MathUtils.lerp(spine3World.y, neckWorld.y, 0.48);
  const slChest = measureTorsoSlice(chestY, 0.194 * sH, 0.112 * sH, spine3World.z + 0.025 * sH);
  const shoulderY = (upperArmLW.y + upperArmRW.y) * 0.5;
  const slShoulder = measureTorsoSlice(shoulderY, 0.196 * sH, 0.095 * sH, neckWorld.z + 0.014 * sH);
  const collarBaseY = neckWorld.y - 0.02 * sH;
  const shoulderSpanHalf = Math.max(Math.abs(upperArmLW.x), Math.abs(upperArmRW.x));

  const pelI = Math.max(0, boneIdx("pelvis"));
  const sp1I = Math.max(0, boneIdx("spine_01"));
  const sp2I = Math.max(0, boneIdx("spine_02"));
  const sp3I = Math.max(0, boneIdx("spine_03"));
  const neckI = Math.max(0, boneIdx("neck_01"));

  const addPart = (name: string, buf: { pos: number[]; uv: number[]; si: number[]; sw: number[] }, mat: THREE.Material) => {
    const m = buildWeldedSkinnedMesh(name, buf, skeleton, mat);
    if (m) {
      root.add(m);
      garmentMeshes.push(m);
    }
  };

  // 4a. Crisp Collared Dress Shirt / Blouse + Shirt Cuffs (strictly inset inside the outer coat shoulder/torso silhouette
  //     so the inner shirt is crisp at the front V-opening & collar and NEVER pokes through the top/back of the coat shoulders!)
  const isFemale = opts.appearance?.gender === "female";
  const shirtBuf = { pos: [] as number[], uv: [] as number[], si: [] as number[], sw: [] as number[] };
  appendOrientedLoftedTube(
    shirtBuf,
    [
      { center: new THREE.Vector3(0, spine1World.y, slSp1.cz), rx: slSp1.rx * 0.86, rz: slSp1.rz * 0.9, boneA: sp1I, weightA: 0.85, boneB: pelI, weightB: 0.15 },
      { center: new THREE.Vector3(0, spine2World.y, slSp2.cz), rx: slSp2.rx * 0.88, rz: slSp2.rz * 0.94, boneA: sp2I, weightA: 0.85, boneB: sp1I, weightB: 0.15 },
      { center: new THREE.Vector3(0, spine3World.y, slSp3.cz), rx: Math.max(slSp3.rx, slSp2.rx) * 0.88, rz: slSp3.rz * 0.98, boneA: sp3I, weightA: 0.8, boneB: sp2I, weightB: 0.2 },
      { center: new THREE.Vector3(0, chestY, slChest.cz + 0.002 * sH), rx: Math.min(slChest.rx * 0.78, shoulderSpanHalf * 0.72), rz: slChest.rz * 0.98, boneA: sp3I, weightA: 0.9, boneB: neckI, weightB: 0.1 },
      { center: new THREE.Vector3(0, shoulderY + 0.006 * sH, slShoulder.cz + 0.004 * sH), rx: Math.min(0.095 * sH, shoulderSpanHalf * 0.56), rz: slShoulder.rz * 0.82, boneA: sp3I, weightA: 0.84, boneB: neckI, weightB: 0.16 },
      { center: new THREE.Vector3(0, collarBaseY, neckWorld.z + 0.01 * sH), rx: 0.068 * sH, rz: 0.064 * sH, boneA: neckI, weightA: 0.65, boneB: sp3I, weightB: 0.35 },
      { center: new THREE.Vector3(0, neckWorld.y + (isFemale ? 0.012 : 0.028) * sH, neckWorld.z + 0.012 * sH), rx: 0.065 * sH, rz: 0.062 * sH, boneA: neckI, weightA: 0.95, boneB: sp3I, weightB: 0.05 },
    ],
    22
  );
  // Crisp white shirt cuffs at left & right wrists
  for (const side of ["l", "r"] as const) {
    const laW = side === "l" ? lowerArmLW : lowerArmRW;
    const haW = side === "l" ? handLW : handRW;
    const laI = Math.max(0, boneIdx(`lowerarm_${side}`));
    const haI = Math.max(0, boneIdx(`hand_${side}`));
    const cStart = laW.clone().lerp(haW, 0.78);
    const cEnd = laW.clone().lerp(haW, 0.94);
    appendOrientedLoftedTube(
      shirtBuf,
      [
        { center: cStart, rx: 0.044 * sH, rz: 0.042 * sH, boneA: laI, weightA: 0.92, boneB: haI, weightB: 0.08 },
        { center: cEnd, rx: 0.041 * sH, rz: 0.039 * sH, boneA: laI, weightA: 0.78, boneB: haI, weightB: 0.22 },
      ],
      14
    );
  }
  const shirtCol = garmentPreset === "uniform" ? "#c8c4b8" : "#f0ebe1";
  const shirtMat = getSharedGarmentMat(opts.materials, shirtCol, "linen", { roughness: 0.76, side: THREE.DoubleSide });
  addPart("makehuman_shirt", shirtBuf, shirtMat);

  // 4b. Dark Silk Bow-Tie (for frock coat) or Knotted Silk Necktie (for male blazer/suit), seated cleanly at base of shirt collar
  if (hasLapels && (garmentPreset === "frock_coat" || !isFemale)) {
    const tieBuf = { pos: [] as number[], uv: [] as number[], si: [] as number[], sw: [] as number[] };
    const collarFrontY = collarBaseY - 0.012 * sH;
    const collarFrontZ = neckWorld.z + 0.08 * sH;
    if (garmentPreset === "frock_coat") {
      // Classic 19th-century Lincoln silk bow-tie resting neatly at base of white shirt collar
      appendSkinnedSpherePart(tieBuf, [0, collarFrontY, collarFrontZ], 0.014 * sH, 0.011 * sH, 0.01 * sH, sp3I, 10, 8);
      appendSkinnedSpherePart(tieBuf, [0.026 * sH, collarFrontY - 0.002 * sH, collarFrontZ - 0.005 * sH], 0.023 * sH, 0.013 * sH, 0.008 * sH, sp3I, 10, 8);
      appendSkinnedSpherePart(tieBuf, [-0.026 * sH, collarFrontY - 0.002 * sH, collarFrontZ - 0.005 * sH], 0.023 * sH, 0.013 * sH, 0.008 * sH, sp3I, 10, 8);
      // Tailored dark waistcoat under the frock coat open V
      appendOrientedLoftedTube(
        tieBuf,
        [
          { center: new THREE.Vector3(0, pelvisWorld.y + 0.02 * sH, slPelvis.cz + 0.004 * sH), rx: slSp1.rx * 0.9, rz: slSp1.rz * 0.94, boneA: sp1I, weightA: 0.7, boneB: pelI, weightB: 0.3 },
          { center: new THREE.Vector3(0, spine2World.y, slSp2.cz + 0.004 * sH), rx: slSp2.rx * 0.92, rz: slSp2.rz * 0.96, boneA: sp2I, weightA: 0.85, boneB: sp1I, weightB: 0.15 },
          { center: new THREE.Vector3(0, chestY - 0.02 * sH, slChest.cz + 0.004 * sH), rx: slChest.rx * 0.86, rz: slChest.rz * 1.01, boneA: sp3I, weightA: 0.9, boneB: sp2I, weightB: 0.1, frontGapRad: 0.32 },
        ],
        20
      );
    } else {
      // Sleek knotted silk necktie resting flat down the sternum
      const chestFrontZ = slChest.cz + slChest.rz * 1.01;
      const midFrontZ = slSp3.cz + slSp3.rz * 1.0;
      appendSkinnedSpherePart(tieBuf, [0, collarFrontY, collarFrontZ - 0.002 * sH], 0.014 * sH, 0.013 * sH, 0.009 * sH, sp3I, 10, 8);
      appendOrientedLoftedTube(
        tieBuf,
        [
          { center: new THREE.Vector3(0, spine2World.y + 0.02 * sH, slSp2.cz + slSp2.rz * 0.98), rx: 0.02 * sH, rz: 0.005 * sH, boneA: sp2I, weightA: 0.85, boneB: sp3I, weightB: 0.15 },
          { center: new THREE.Vector3(0, spine3World.y + 0.03 * sH, midFrontZ), rx: 0.022 * sH, rz: 0.006 * sH, boneA: sp3I, weightA: 0.9, boneB: sp2I, weightB: 0.1 },
          { center: new THREE.Vector3(0, chestY + 0.02 * sH, chestFrontZ), rx: 0.018 * sH, rz: 0.006 * sH, boneA: sp3I, weightA: 0.95, boneB: neckI, weightB: 0.05 },
          { center: new THREE.Vector3(0, collarFrontY - 0.006 * sH, collarFrontZ - 0.004 * sH), rx: 0.012 * sH, rz: 0.006 * sH, boneA: sp3I, weightA: 0.85, boneB: neckI, weightB: 0.15 },
        ],
        10
      );
    }
    const tieMat = getSharedGarmentMat(opts.materials, "#1a1920", "velvet", { roughness: 0.52 });
    addPart("makehuman_necktie", tieBuf, tieMat);
  }

  // 4c. Savile-Row Tailored Outer Coat / Frock Coat / Blazer + Natural Tailored Shoulders + Clean Tapered Sleeves
  const coatBuf = { pos: [] as number[], uv: [] as number[], si: [] as number[], sw: [] as number[] };
  const coatPad = 0.022 * sH;
  const hemY = isFrock ? calfLW.y + 0.22 * sH : pelvisWorld.y - 0.11 * sH;
  const thighCenterZ = (thighLW.z + thighRW.z) * 0.5;
  const thLI = Math.max(0, boneIdx("thigh_l"));
  const thRI = Math.max(0, boneIdx("thigh_r"));
  // Single watertight continuous coat/blazer loft from hem to collar with split-thigh skinning on rings below pelvis
  // (ZERO horizontal waist crack, ZERO Z-fighting, ZERO trouser poke-through mid-stride!).
  const hipEnvelopeRx = Math.max(slPelvis.rx + coatPad + 0.024 * sH, Math.abs(thighLW.x) + 0.11 * sH * girthFit);
  const hipEnvelopeRz = Math.max(slPelvis.rz + coatPad + 0.026 * sH, 0.124 * sH * girthFit);
  const coatRings: Parameters<typeof appendOrientedLoftedTube>[1] = [];

  if (isFrock) {
    coatRings.push(
      {
        center: new THREE.Vector3(0, hemY, thighCenterZ + 0.002 * sH),
        rx: hipEnvelopeRx + 0.042 * sH,
        rz: hipEnvelopeRz + 0.038 * sH,
        boneA: pelI,
        weightA: 1,
        boneB: sp1I,
        weightB: 0,
        frontGapRad: 0.42,
        thighSplit: { mix: 0.72, pelvisIdx: pelI, thighLIdx: thLI, thighRIdx: thRI },
      },
      {
        center: new THREE.Vector3(0, THREE.MathUtils.lerp(hemY, pelvisWorld.y, 0.52), slPelvis.cz - 0.002 * sH),
        rx: hipEnvelopeRx + 0.024 * sH,
        rz: hipEnvelopeRz + 0.022 * sH,
        boneA: pelI,
        weightA: 1,
        boneB: sp1I,
        weightB: 0,
        frontGapRad: 0.28,
        thighSplit: { mix: 0.46, pelvisIdx: pelI, thighLIdx: thLI, thighRIdx: thRI },
      }
    );
  } else {
    coatRings.push({
      center: new THREE.Vector3(0, hemY, slPelvis.cz - 0.005 * sH),
      rx: hipEnvelopeRx + 0.012 * sH,
      rz: hipEnvelopeRz + 0.014 * sH,
      boneA: pelI,
      weightA: 1,
      boneB: sp1I,
      weightB: 0,
      frontGapRad: 0.22,
      thighSplit: { mix: 0.34, pelvisIdx: pelI, thighLIdx: thLI, thighRIdx: thRI },
    });
  }

  const sp3CoatRx = Math.max(slSp3.rx, slSp2.rx) + coatPad * 1.12;
  const sp3CoatRz = slSp3.rz + coatPad * 1.2;
  const chestCoatRx = Math.max(slChest.rx, shoulderSpanHalf * 0.98) + coatPad * 0.9;
  const chestCoatRz = slChest.rz + coatPad * 1.28;
  const shCoatRx = shoulderSpanHalf + 0.014 * sH;
  const shCoatRz = slShoulder.rz + coatPad * 1.32;
  const colCoatRx = 0.084 * sH;
  const colCoatRz = 0.082 * sH;

  coatRings.push(
    { center: new THREE.Vector3(0, pelvisWorld.y, slPelvis.cz - 0.003 * sH), rx: hipEnvelopeRx, rz: hipEnvelopeRz, boneA: pelI, weightA: 0.72, boneB: sp1I, weightB: 0.28, frontGapRad: 0.12 },
    { center: new THREE.Vector3(0, spine1World.y, slSp1.cz), rx: slSp1.rx + coatPad * 1.08, rz: slSp1.rz + coatPad * 1.14, boneA: sp1I, weightA: 0.85, boneB: sp2I, weightB: 0.15, frontGapRad: 0.0 },
    { center: new THREE.Vector3(0, spine2World.y, slSp2.cz), rx: slSp2.rx + coatPad * 1.14, rz: slSp2.rz + coatPad * 1.22, boneA: sp2I, weightA: 0.82, boneB: sp3I, weightB: 0.18, frontGapRad: 0.0 },
    { center: new THREE.Vector3(0, spine3World.y, slSp3.cz), rx: sp3CoatRx, rz: sp3CoatRz, boneA: sp3I, weightA: 0.85, boneB: sp2I, weightB: 0.15, frontGapRad: hasLapels ? 0.14 : 0.0 },
    { center: new THREE.Vector3(0, chestY, slChest.cz), rx: chestCoatRx, rz: chestCoatRz, boneA: sp3I, weightA: 0.92, boneB: neckI, weightB: 0.08, frontGapRad: hasLapels ? 0.34 : 0.0 },
    { center: new THREE.Vector3(0, shoulderY + 0.028 * sH, slShoulder.cz - 0.002 * sH), rx: shCoatRx, rz: shCoatRz, boneA: sp3I, weightA: 0.88, boneB: neckI, weightB: 0.12, frontGapRad: hasLapels ? 0.44 : 0.0 },
    { center: new THREE.Vector3(0, collarBaseY + 0.022 * sH, neckWorld.z + 0.004 * sH), rx: colCoatRx, rz: colCoatRz, boneA: sp3I, weightA: 0.55, boneB: neckI, weightB: 0.45, frontGapRad: hasLapels ? 0.52 : 0.0 }
  );
  appendOrientedLoftedTube(coatBuf, coatRings, 28);

  // Natural tailored shoulders + smooth tapered sleeves following MakeHuman's EXACT 3D arm axis!
  for (const side of ["l", "r"] as const) {
    const clW = side === "l" ? clavLW : clavRW;
    const uaW = side === "l" ? upperArmLW : upperArmRW;
    const laW = side === "l" ? lowerArmLW : lowerArmRW;
    const haW = side === "l" ? handLW : handRW;
    const clI = Math.max(0, boneIdx(`clavicle_${side}`));
    const uaI = Math.max(0, boneIdx(`upperarm_${side}`));
    const laI = Math.max(0, boneIdx(`lowerarm_${side}`));
    const haI = Math.max(0, boneIdx(`hand_${side}`));

    // Smooth flush tailored shoulder cap tucked cleanly inside the shoulder seam (zero puffy dome, zero armpit gap!)
    const capPos = clW.clone().lerp(uaW, 0.80);
    appendSkinnedSpherePart(
      coatBuf,
      [capPos.x, capPos.y - 0.011 * sH, capPos.z],
      0.062 * sH * girthFit,
      0.053 * sH * girthFit,
      0.064 * sH * girthFit,
      uaI,
      14,
      10
    );

    const p0 = clW.clone().lerp(uaW, 0.50);
    const p1 = uaW.clone();
    const p2 = uaW.clone().lerp(laW, 0.5);
    const p3 = laW.clone();
    const p4 = laW.clone().lerp(haW, 0.45);
    const p5 = laW.clone().lerp(haW, 0.86); // Crisp straight cuff stopping neatly before white shirt cuff!

    appendOrientedLoftedTube(
      coatBuf,
      [
        { center: p0, rx: 0.072 * sH * girthFit, rz: 0.072 * sH * girthFit, boneA: sp3I, weightA: 0.45, boneB: clI, weightB: 0.55 },
        { center: p1, rx: 0.065 * sH * girthFit, rz: 0.065 * sH * girthFit, boneA: uaI, weightA: 0.72, boneB: clI, weightB: 0.28 },
        { center: p2, rx: 0.056 * sH * girthFit, rz: 0.056 * sH * girthFit, boneA: uaI, weightA: 1.0, boneB: laI, weightB: 0.0 },
        { center: p3, rx: 0.053 * sH * girthFit, rz: 0.053 * sH * girthFit, boneA: uaI, weightA: 0.45, boneB: laI, weightB: 0.55 },
        { center: p4, rx: 0.050 * sH * girthFit, rz: 0.050 * sH * girthFit, boneA: laI, weightA: 0.96, boneB: uaI, weightB: 0.04 },
        { center: p5, rx: 0.047 * sH, rz: 0.046 * sH, boneA: laI, weightA: 0.92, boneB: haI, weightB: 0.08 },
      ],
      16
    );
  }

  const coatMat = getSharedGarmentMat(opts.materials, opts.uniformColor ?? "#282a32", fabric, { side: THREE.DoubleSide });
  addPart("makehuman_coat", coatBuf, coatMat);

  // 4d. Tailored Pressed Wool/Cotton Trousers (tucked cleanly INSIDE coat/blazer waist — zero side poke-through!)
  const pantsBuf = { pos: [] as number[], uv: [] as number[], si: [] as number[], sw: [] as number[] };
  appendOrientedLoftedTube(
    pantsBuf,
    [
      { center: new THREE.Vector3(0, pelvisWorld.y - 0.1 * sH, slPelvis.cz), rx: slPelvis.rx * 0.93, rz: slPelvis.rz * 0.92, boneA: pelI, weightA: 1.0, boneB: sp1I, weightB: 0.0 },
      { center: new THREE.Vector3(0, pelvisWorld.y + 0.01 * sH, slPelvis.cz), rx: slPelvis.rx * 0.91, rz: slPelvis.rz * 0.90, boneA: pelI, weightA: 0.85, boneB: sp1I, weightB: 0.15 },
    ],
    20
  );
  for (const side of ["l", "r"] as const) {
    const thW = side === "l" ? thighLW : thighRW;
    const caW = side === "l" ? calfLW : calfRW;
    const foW = side === "l" ? footLW : footRW;
    const thI = Math.max(0, boneIdx(`thigh_${side}`));
    const caI = Math.max(0, boneIdx(`calf_${side}`));
    const foI = Math.max(0, boneIdx(`foot_${side}`));

    const hipTop = thW.clone().add(new THREE.Vector3(0, 0.042 * sH, 0.006 * sH));
    const midThigh = thW.clone().lerp(caW, 0.5);
    const knee = caW.clone();
    const midCalf = caW.clone().lerp(foW, 0.52);
    const ankleHem = foW.clone().add(new THREE.Vector3(0, 0.015 * sH, 0.006 * sH));

    appendOrientedLoftedTube(
      pantsBuf,
      [
        { center: hipTop, rx: 0.095 * sH * girthFit, rz: 0.098 * sH * girthFit, boneA: pelI, weightA: 0.55, boneB: thI, weightB: 0.45 },
        { center: midThigh, rx: 0.088 * sH * girthFit, rz: 0.094 * sH * girthFit, boneA: thI, weightA: 1.0, boneB: caI, weightB: 0.0 },
        { center: knee, rx: 0.076 * sH * girthFit, rz: 0.082 * sH * girthFit, boneA: thI, weightA: 0.45, boneB: caI, weightB: 0.55 },
        { center: midCalf, rx: 0.070 * sH * girthFit, rz: 0.076 * sH * girthFit, boneA: caI, weightA: 0.96, boneB: foI, weightB: 0.04 },
        { center: ankleHem, rx: 0.062 * sH, rz: 0.066 * sH, boneA: caI, weightA: 0.85, boneB: foI, weightB: 0.15 },
      ],
      18
    );
  }
  const pantsMat = getSharedGarmentMat(opts.materials, opts.pantsColor ?? "#20222a", fabric, { side: THREE.DoubleSide });
  addPart("makehuman_trousers", pantsBuf, pantsMat);

  // 4e. Sculpted Leather Oxford Dress Shoes / Boots (sleek rounded vamp + heel + flat sole at y=0 — ZERO five-toe socks!)
  const bootBuf = { pos: [] as number[], uv: [] as number[], si: [] as number[], sw: [] as number[] };
  for (const side of ["l", "r"] as const) {
    const foW = side === "l" ? footLW : footRW;
    const baW = side === "l" ? ballLW : ballRW;
    const foI = Math.max(0, boneIdx(`foot_${side}`));
    const baI = Math.max(0, boneIdx(`ball_${side}`));
    const shoeCenterZ = (foW.z + baW.z) * 0.5 + 0.025 * sH;
    // Heel & ankle quarter
    appendSkinnedSpherePart(bootBuf, [foW.x, 0.046 * sH, foW.z + 0.008 * sH], 0.048 * sH, 0.046 * sH, 0.068 * sH, foI, 14, 10);
    // Sleek Oxford leather vamp & rounded toe box
    appendSkinnedSpherePart(bootBuf, [baW.x, 0.038 * sH, shoeCenterZ + 0.04 * sH], 0.052 * sH, 0.038 * sH, 0.105 * sH, foI, 16, 10);
    // Flat grounded outsole extending forward to toe tip (clamped cleanly at y >= 0.001)
    appendOrientedLoftedTube(
      bootBuf,
      [
        { center: new THREE.Vector3(foW.x, 0.002 * sH, shoeCenterZ + 0.015 * sH), rx: 0.054 * sH, rz: 0.135 * sH, boneA: foI, weightA: 0.8, boneB: baI, weightB: 0.2 },
        { center: new THREE.Vector3(foW.x, 0.02 * sH, shoeCenterZ + 0.015 * sH), rx: 0.053 * sH, rz: 0.132 * sH, boneA: foI, weightA: 0.8, boneB: baI, weightB: 0.2 },
      ],
      16
    );
  }
  const bootMat = getSharedGarmentMat(opts.materials, opts.bootColor ?? "#1a1412", "leather");
  addPart("makehuman_boots", bootBuf, bootMat);

  // 5. Realistic glossy eyeballs, true-surface 3D eyebrows, sculpted volumetric hair, smooth sculpted beard & fitted headwear!
  const lEyeLocal = lEyeW.clone().sub(headWorld).add(new THREE.Vector3(0, 0, 0.0025 * sH));
  const rEyeLocal = rEyeW.clone().sub(headWorld).add(new THREE.Vector3(0, 0, 0.0025 * sH));
  const { leftEye, rightEye } = buildEyePair(
    lEyeLocal,
    rEyeLocal,
    opts.appearance?.eyeColor ?? "#4b3e34",
    sH * 1.06
  );

  const hairCol = opts.appearance?.hairColor ?? "#281e18";
  const hairStyle = resolveDefaultHairStyle(opts.appearance);
  const browSurfaceZ = probeFaceZ(0.033 * sH, lEyeLocal.y + 0.02 * sH) + 0.0025 * sH;
  headBone.add(leftEye, rightEye, buildEyebrowPair(lEyeLocal, rEyeLocal, hairCol, sH, browSurfaceZ));

  const foreheadSurfaceZ = probeFaceZ(0, 0.085 * sH);
  const hatWorn = Boolean(opts.headgear && opts.headgear !== "none");
  const sculptedHair = buildSculptedMakeHumanHair(
    hairStyle,
    hairCol,
    {
      minX: headMinX,
      maxX: headMaxX,
      minZ: headMinZ,
      foreheadZ: foreheadSurfaceZ,
      crownY: headCrownY,
      eyeY: lEyeLocal.y,
    },
    sH,
    opts.materials,
    hatWorn
  );
  if (sculptedHair) headBone.add(sculptedHair);

  // Smooth contoured chin beard / full beard / mustache with subtle jaw-tracking pivot during speech!
  let beardPivot: THREE.Group | null = null;
  const facialHair = opts.appearance?.facialHair ?? "none";
  if (facialHair !== "none" && facialHair !== "stubble") {
    const chinSurfaceZ = probeFaceZ(0, headChinY + 0.012 * sH);
    const jawCornerZ = probeFaceZ(0.056 * sH, headChinY + 0.032 * sH);
    const sculptedBeard = buildSculptedFacialHair(
      facialHair,
      hairCol,
      {
        chinY: headChinY,
        chinZ: chinSurfaceZ,
        jawCornerX: Math.max(0.058 * sH, headMaxX * 0.68),
        jawCornerY: headChinY + 0.034 * sH,
        jawCornerZ,
        mouthY: mouthCenterY - headWorld.y,
        mouthZ: mouthZ - headWorld.z,
        eyeY: lEyeLocal.y,
      },
      sH
    );
    if (sculptedBeard) {
      beardPivot = new THREE.Group();
      beardPivot.name = "makehuman_beard_pivot";
      beardPivot.add(sculptedBeard);
      headBone.add(beardPivot);
    }
  }

  const headTopOffset = Math.max(0.14 * sH, headCrownY);
  const skullCenterRelZ = (headMinZ + foreheadSurfaceZ) * 0.48;
  const hat = buildSculptedHeadgear(
    opts.headgear ?? "none",
    opts.headgearColor ?? opts.uniformColor ?? "#1b1b20",
    headTopOffset,
    opts.materials,
    skullCenterRelZ
  );
  if (hat) headBone.add(hat);

  const bindLocalRotations = new Map<string, THREE.Quaternion>();
  const naturalRestLocalRotations = new Map<string, THREE.Quaternion>();
  const bindLocalPositions = new Map<string, THREE.Vector3>();
  for (const [name, b] of boneMap.entries()) {
    bindLocalRotations.set(name, b.quaternion.clone());
    naturalRestLocalRotations.set(name, b.quaternion.clone());
    bindLocalPositions.set(name, b.position.clone());
  }

  // Compute MakeHuman's relaxed standing rest-pose rotations so arms hang naturally beside the coat
  // (clear of hips, gentle forward elbow flex) and legs sit cleanly hip-width apart without crossed heels,
  // while keeping `bindLocalRotations` untouched for exact CMU `.bvh` T-pose retargeting.
  const applyRestDelta = (boneName: string, rx: number, ry: number, rz: number) => {
    const baseQ = bindLocalRotations.get(boneName);
    if (!baseQ) return;
    const q = baseQ.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, "XYZ")));
    naturalRestLocalRotations.set(boneName, q);
  };
  // Note: MakeHuman's bind pose already bends forearms forward (+0.17m Z), so `lowerarm` rx=+0.44
  // gently relaxes elbows downward at standing idle while leaving procedural gestures (rx<0) crisp & natural.
  applyRestDelta("upperarm_l", 0.04, 0.0, -0.46);
  applyRestDelta("upperarm_r", 0.04, 0.0, 0.46);
  applyRestDelta("lowerarm_l", 0.44, 0.0, -0.04);
  applyRestDelta("lowerarm_r", 0.44, 0.0, 0.04);
  applyRestDelta("thigh_l", 0.0, 0.0, -0.065);
  applyRestDelta("thigh_r", 0.0, 0.0, 0.065);
  applyRestDelta("calf_l", 0.0, 0.0, 0.055);
  applyRestDelta("calf_r", 0.0, 0.0, -0.055);

  const dispose = () => {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    root.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.isMesh) {
        if (m.geometry) geos.add(m.geometry);
        if (Array.isArray(m.material)) m.material.forEach((mm) => mats.add(mm));
        else if (m.material) mats.add(m.material);
      }
    });
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => {
      if (!m.userData?.__tornusSharedMat) m.dispose();
    });
  };

  return {
    source: "makehuman-cc0",
    root,
    skeleton,
    bones: boneMap,
    bodyMesh,
    garmentMeshes,
    leftEye,
    rightEye,
    jawBone: null,
    morphIndices,
    morphMeshes,
    beardPivot,
    heightMeters: targetHeightMeters,
    bindLocalRotations,
    naturalRestLocalRotations,
    bindLocalPositions,
    dispose,
  };
}
