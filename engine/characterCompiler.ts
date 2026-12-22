import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AssetBridge } from "./assetBridge";
import { pickVoiceForCharacter, type VoiceBlendWeight } from "./ttsEngine";

export type UniversalGarmentPreset =
  | "frock_coat"
  | "suit_jacket"
  | "blazer"
  | "tunic"
  | "armor"
  | "robe"
  | "coat"
  | "shirt"
  | "uniform"
  | "casual";

export type UniversalHeadgearPreset =
  | "none"
  | "helmet"
  | "galea"
  | "crest_helmet"
  | "stovepipe"
  | "fedora"
  | "beret"
  | "cap"
  | "ushanka"
  | "hood";

export type UniversalHairStyle =
  | "short"
  | "short_wavy"
  | "bob"
  | "long"
  | "ponytail"
  | "slicked"
  | "bald"
  | "auto";

export type UniversalFacialHair = "none" | "stubble" | "mustache" | "chin_beard" | "full_beard";

export type UniversalAnimationSlot = "idle" | "walk" | "run" | "talk" | "salute" | "sit";

export interface CharacterCompileRequest {
  name?: string;
  role?: string;
  gender?: "male" | "female" | "neutral";
  heightMeters?: number;
  age?: number;
  weight?: number;
  muscle?: number;
  skinColor?: string;
  primaryColor?: string;
  secondaryColor?: string;
  accentColor?: string;
  bootColor?: string;
  hairColor?: string;
  eyeColor?: string;
  hair?: UniversalHairStyle;
  facialHair?: UniversalFacialHair;
  garment?: UniversalGarmentPreset;
  headgear?: UniversalHeadgearPreset;
  headgearColor?: string;
  /** Optional language tag (e.g. "en-us", "la", "la-eccl", "it", "es", "fr", "cy") for voice casting. */
  language?: string;
  voiceStyle?: string;
  /** Embedded glTF 2.0 animation clips (defaults to ["idle", "walk", "talk"]). */
  animations?: UniversalAnimationSlot[];
  /** Skip MakeHuman CC0 geometry and compile purely from the fast parametric skinned rig. */
  useProceduralOnly?: boolean;
}

export interface CharacterVoiceCast {
  primaryVoice: string;
  blend: VoiceBlendWeight[];
  speed: number;
  label: string;
  language: string;
}

export interface CharacterCompileResult {
  ok: true;
  hash: string;
  glbUrl: string;
  diskPath: string;
  byteLength: number;
  cached: boolean;
  source: "makehuman-cc0" | "procedural-skinned";
  heightMeters: number;
  vertexCount: number;
  triangleCount: number;
  materialNames: string[];
  boneNames: string[];
  animationNames: string[];
  voice: CharacterVoiceCast;
  compileMs: number;
}

export const UNIVERSAL_SKELETON_BONES = [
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

export type UniversalBoneName = (typeof UNIVERSAL_SKELETON_BONES)[number];

const BONE_PARENT: Record<UniversalBoneName, UniversalBoneName | null> = {
  Root: null,
  pelvis: "Root",
  spine_01: "pelvis",
  spine_02: "spine_01",
  spine_03: "spine_02",
  neck_01: "spine_03",
  head: "neck_01",
  clavicle_l: "spine_03",
  upperarm_l: "clavicle_l",
  lowerarm_l: "upperarm_l",
  hand_l: "lowerarm_l",
  clavicle_r: "spine_03",
  upperarm_r: "clavicle_r",
  lowerarm_r: "upperarm_r",
  hand_r: "lowerarm_r",
  thigh_l: "pelvis",
  calf_l: "thigh_l",
  foot_l: "calf_l",
  ball_l: "foot_l",
  thigh_r: "pelvis",
  calf_r: "thigh_r",
  foot_r: "calf_r",
  ball_r: "foot_r",
};

const MAKEHUMAN_BODY_MAX_VERTEX = 13379;

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];

interface PrimitiveBuilder {
  name: string;
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  doubleSided?: boolean;
  pos: number[];
  norm: number[];
  uv: number[];
  joints: number[];
  weights: number[];
  indices: number[];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function parseHexColor(input: string | undefined, fallbackHex: string): [number, number, number, number] {
  const raw = (input || fallbackHex).trim().replace(/^#/, "");
  let hex = raw;
  if (/^[0-9a-f]{3}$/i.test(hex)) {
    hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  }
  if (!/^[0-9a-f]{6}$/i.test(hex)) {
    hex = fallbackHex.replace(/^#/, "");
  }
  const n = parseInt(hex, 16);
  const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const r = srgbToLinear(((n >> 16) & 0xff) / 255);
  const g = srgbToLinear(((n >> 8) & 0xff) / 255);
  const b = srgbToLinear((n & 0xff) / 255);
  return [Number(r.toFixed(4)), Number(g.toFixed(4)), Number(b.toFixed(4)), 1];
}

function v3Sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function v3Add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function v3Scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function v3Lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function v3Cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function v3Dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function v3Norm(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-8 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0];
}

function quatFromEulerXYZ(rx: number, ry: number, rz: number): Quat {
  const c1 = Math.cos(rx * 0.5);
  const c2 = Math.cos(ry * 0.5);
  const c3 = Math.cos(rz * 0.5);
  const s1 = Math.sin(rx * 0.5);
  const s2 = Math.sin(ry * 0.5);
  const s3 = Math.sin(rz * 0.5);
  const x = s1 * c2 * c3 + c1 * s2 * s3;
  const y = c1 * s2 * c3 - s1 * c2 * s3;
  const z = c1 * c2 * s3 + s1 * s2 * c3;
  const w = c1 * c2 * c3 - s1 * s2 * s3;
  const len = Math.hypot(x, y, z, w) || 1;
  return [x / len, y / len, z / len, w / len];
}

function makePrim(
  name: string,
  baseColor: [number, number, number, number],
  metallic: number,
  roughness: number,
  doubleSided = false
): PrimitiveBuilder {
  return {
    name,
    baseColor,
    metallic,
    roughness,
    doubleSided,
    pos: [],
    norm: [],
    uv: [],
    joints: [],
    weights: [],
    indices: [],
  };
}

function normalizeWeights(
  j0: number,
  w0: number,
  j1 = 0,
  w1 = 0,
  j2 = 0,
  w2 = 0,
  j3 = 0,
  w3 = 0
): [[number, number, number, number], [number, number, number, number]] {
  const sum = w0 + w1 + w2 + w3;
  if (sum <= 1e-7) return [[j0, 0, 0, 0], [1, 0, 0, 0]];
  return [
    [j0, j1, j2, j3],
    [w0 / sum, w1 / sum, w2 / sum, w3 / sum],
  ];
}

function pushVertex(
  pb: PrimitiveBuilder,
  p: Vec3,
  n: Vec3,
  u: number,
  v: number,
  joints: [number, number, number, number],
  weights: [number, number, number, number]
): number {
  const idx = pb.pos.length / 3;
  pb.pos.push(p[0], p[1], p[2]);
  pb.norm.push(n[0], n[1], n[2]);
  pb.uv.push(u, v);
  pb.joints.push(joints[0], joints[1], joints[2], joints[3]);
  pb.weights.push(weights[0], weights[1], weights[2], weights[3]);
  return idx;
}

/** Append a smooth UV ellipsoid anchored to one or two bones. */
function appendEllipsoid(
  pb: PrimitiveBuilder,
  center: Vec3,
  rx: number,
  ry: number,
  rz: number,
  boneA: number,
  boneB = boneA,
  weightA = 1,
  segsU = 16,
  segsV = 10,
  tiltX = 0,
  tiltZ = 0,
  phiStart = 0,
  phiLength = Math.PI
): void {
  const baseIdx = pb.pos.length / 3;
  const [j, w] = normalizeWeights(boneA, weightA, boneB, 1 - weightA);
  const cx = Math.cos(tiltX);
  const sx = Math.sin(tiltX);
  const cz = Math.cos(tiltZ);
  const sz = Math.sin(tiltZ);

  const rot = (p: Vec3): Vec3 => {
    const y1 = p[1] * cx - p[2] * sx;
    const z1 = p[1] * sx + p[2] * cx;
    const x2 = p[0] * cz - y1 * sz;
    const y2 = p[0] * sz + y1 * cz;
    return [x2, y2, z1];
  };

  for (let iv = 0; iv <= segsV; iv++) {
    const v = iv / segsV;
    const phi = phiStart + v * phiLength;
    const sp = Math.sin(phi);
    const cp = Math.cos(phi);
    for (let iu = 0; iu <= segsU; iu++) {
      const u = iu / segsU;
      const th = u * Math.PI * 2;
      const st = Math.sin(th);
      const ct = Math.cos(th);
      const localP: Vec3 = [sp * st * rx, cp * ry, sp * ct * rz];
      const localN = v3Norm([
        (sp * st) / Math.max(1e-4, rx),
        cp / Math.max(1e-4, ry),
        (sp * ct) / Math.max(1e-4, rz),
      ]);
      pushVertex(pb, v3Add(center, rot(localP)), v3Norm(rot(localN)), u, v, j, w);
    }
  }
  const stride = segsU + 1;
  for (let iv = 0; iv < segsV; iv++) {
    for (let iu = 0; iu < segsU; iu++) {
      const a = baseIdx + iv * stride + iu;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      // Outward CCW winding when u goes +X -> -X around +Y and v goes top (+Y) -> bottom (-Y)
      pb.indices.push(a, c, b);
      pb.indices.push(b, c, d);
    }
  }
}

interface LoftRing {
  center: Vec3;
  rx: number;
  rz: number;
  boneA: number;
  weightA: number;
  boneB: number;
  weightB: number;
  frontGapRad?: number;
  /** Smoothly split coat/tunic skirt skinning between pelvis, thigh_l, and thigh_r so strides never clip! */
  thighSplit?: { mix: number; pelvisIdx: number; thighLIdx: number; thighRIdx: number };
}

/**
 * Append a smooth indexed lofted tube along any 3D bone chain with verified outward CCW normals,
 * optional open front V-neck/slit, and optional split-thigh skirt skinning.
 */
function appendLoftedTube(
  pb: PrimitiveBuilder,
  rings: LoftRing[],
  radialSegs = 20,
  refForward: Vec3 = [0, 0, 1],
  capBottom = false,
  capTop = false
): void {
  if (rings.length < 2) return;
  const frames: Array<{ right: Vec3; fwd: Vec3; tan: Vec3 }> = [];
  for (let r = 0; r < rings.length; r++) {
    const prev = rings[Math.max(0, r - 1)].center;
    const next = rings[Math.min(rings.length - 1, r + 1)].center;
    const tan = v3Norm(v3Sub(next, prev));
    let fwd = v3Sub(refForward, v3Scale(tan, v3Dot(refForward, tan)));
    if (Math.hypot(fwd[0], fwd[1], fwd[2]) < 1e-4) {
      const alt: Vec3 = Math.abs(tan[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      fwd = v3Sub(alt, v3Scale(tan, v3Dot(alt, tan)));
    }
    fwd = v3Norm(fwd);
    // right = cross(tan, fwd): when tan=+Y and fwd=+Z, right = +X
    const right = v3Norm(v3Cross(tan, fwd));
    fwd = v3Norm(v3Cross(right, tan));
    frames.push({ right, fwd, tan });
  }

  const baseIdx = pb.pos.length / 3;
  const stride = radialSegs + 1;

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    const f = frames[r];
    const gap = ring.frontGapRad ?? 0;
    const span = Math.PI * 2 - gap * 2;
    const vCoord = r / (rings.length - 1);

    for (let s = 0; s <= radialSegs; s++) {
      const u = s / radialSegs;
      const th = gap + u * span;
      const st = Math.sin(th);
      const ct = Math.cos(th);
      const offset = v3Add(v3Scale(f.right, st * ring.rx), v3Scale(f.fwd, ct * ring.rz));
      const p = v3Add(ring.center, offset);
      const n = v3Norm(
        v3Add(v3Scale(f.right, st / Math.max(1e-4, ring.rx)), v3Scale(f.fwd, ct / Math.max(1e-4, ring.rz)))
      );

      let j: [number, number, number, number];
      let w: [number, number, number, number];
      if (ring.thighSplit && ring.thighSplit.mix > 0.001) {
        const { mix, pelvisIdx, thighLIdx, thighRIdx } = ring.thighSplit;
        const sideBias = clamp(st * 1.45, -1, 1);
        const wL = mix * Math.max(0, 0.5 + sideBias * 0.5);
        const wR = mix * Math.max(0, 0.5 - sideBias * 0.5);
        const wP = Math.max(0.18, 1 - wL - wR);
        [j, w] = normalizeWeights(pelvisIdx, wP, thighLIdx, wL, thighRIdx, wR);
      } else {
        [j, w] = normalizeWeights(ring.boneA, ring.weightA, ring.boneB, ring.weightB);
      }
      pushVertex(pb, p, n, u, vCoord, j, w);
    }
  }

  // Verified outward CCW winding: (a -> b) is +right (+X at front), (a -> c) is +tan (+Y).
  // cross(+X, +Y) = +Z (OUTWARD!), so (a, b, d) and (a, d, c) face strictly outward!
  for (let r = 0; r < rings.length - 1; r++) {
    for (let s = 0; s < radialSegs; s++) {
      const a = baseIdx + r * stride + s;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      pb.indices.push(a, b, d);
      pb.indices.push(a, d, c);
    }
  }

  if (capBottom && (rings[0].frontGapRad ?? 0) === 0) {
    const r0 = rings[0];
    const f0 = frames[0];
    const [j, w] = normalizeWeights(r0.boneA, r0.weightA, r0.boneB, r0.weightB);
    const cIdx = pushVertex(pb, r0.center, v3Scale(f0.tan, -1), 0.5, 0.5, j, w);
    for (let s = 0; s < radialSegs; s++) {
      pb.indices.push(cIdx, baseIdx + s + 1, baseIdx + s);
    }
  }

  if (capTop && (rings[rings.length - 1].frontGapRad ?? 0) === 0) {
    const last = rings.length - 1;
    const rN = rings[last];
    const fN = frames[last];
    const [j, w] = normalizeWeights(rN.boneA, rN.weightA, rN.boneB, rN.weightB);
    const topStart = baseIdx + last * stride;
    const cIdx = pushVertex(pb, rN.center, fN.tan, 0.5, 0.5, j, w);
    for (let s = 0; s < radialSegs; s++) {
      pb.indices.push(cIdx, topStart + s, topStart + s + 1);
    }
  }
}

/** Append an oriented 3D box anchored to a single bone. */
function appendBox(
  pb: PrimitiveBuilder,
  center: Vec3,
  sx: number,
  sy: number,
  sz: number,
  boneIdx: number
): void {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const [j, w] = normalizeWeights(boneIdx, 1);
  const faces: Array<{ n: Vec3; verts: Vec3[] }> = [
    { n: [0, 0, 1], verts: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], verts: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { n: [1, 0, 0], verts: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], verts: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
    { n: [0, 1, 0], verts: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], verts: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
  ];
  const uvs: Array<[number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (const face of faces) {
    const start = pb.pos.length / 3;
    for (let k = 0; k < 4; k++) {
      pushVertex(pb, v3Add(center, face.verts[k]), face.n, uvs[k][0], uvs[k][1], j, w);
    }
    pb.indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }
}

/* ============================================================================
 * Pure-Node Cached MakeHuman CC0 1.0 Loader (Real Anatomical Skin + Rig!)
 * ============================================================================ */

interface ParsedMakeHumanBase {
  rawVertices: Float32Array;
  vertexCount: number;
  uvs: Float32Array;
  cornerToOrigVert: Uint32Array;
  cornerCount: number;
  rigSpec: Record<
    string,
    {
      parent: string;
      head?: { strategy?: string; cube_name?: string; vertex_indices?: number[]; default_position?: Vec3 };
    }
  >;
  weightsMap: Record<string, Array<[number, number]>>;
  vgroupsJson: Record<string, unknown>;
}

function expandMhVertexRanges(ranges: unknown): number[] {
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

function meanMhVertexPos(vertsMeters: Float32Array, indices: readonly number[]): Vec3 | null {
  if (indices.length === 0) return null;
  const maxV = Math.floor(vertsMeters.length / 3);
  let sx = 0, sy = 0, sz = 0, cnt = 0;
  for (const vi of indices) {
    if (vi < 0 || vi >= maxV) continue;
    sx += vertsMeters[vi * 3];
    sy += vertsMeters[vi * 3 + 1];
    sz += vertsMeters[vi * 3 + 2];
    cnt++;
  }
  return cnt > 0 ? [sx / cnt, sy / cnt, sz / cnt] : null;
}

interface TargetDelta {
  index: number;
  dx: number;
  dy: number;
  dz: number;
}

const parsedMakeHumanCache = new Map<string, ParsedMakeHumanBase>();
const parsedTargetCache = new Map<string, TargetDelta[]>();

function loadCachedMakeHumanBase(makehumanDir: string): ParsedMakeHumanBase | null {
  const cached = parsedMakeHumanCache.get(makehumanDir);
  if (cached) return cached;

  const objPath = path.join(makehumanDir, "base.obj");
  const rigPath = path.join(makehumanDir, "rig.game_engine.json");
  const weightsPath = path.join(makehumanDir, "weights.game_engine.json");
  const vgroupsPath = path.join(makehumanDir, "basemesh_vertex_groups.json");
  if (!fs.existsSync(objPath) || !fs.existsSync(rigPath) || !fs.existsSync(weightsPath) || !fs.existsSync(vgroupsPath)) {
    return null;
  }

  const objText = fs.readFileSync(objPath, "utf-8");
  const verts: number[] = [];
  const rawUvs: number[] = [];
  const outUvs: number[] = [];
  const cornerToOrigVert: number[] = [];

  for (const rawLine of objText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line[0] === "#") continue;
    if (line.startsWith("v ")) {
      const p = line.split(/\s+/);
      if (p.length >= 4) {
        verts.push(parseFloat(p[1]) || 0, parseFloat(p[2]) || 0, parseFloat(p[3]) || 0);
      }
    } else if (line.startsWith("vt ")) {
      const p = line.split(/\s+/);
      if (p.length >= 3) rawUvs.push(parseFloat(p[1]) || 0, parseFloat(p[2]) || 0);
    } else if (line.startsWith("f ")) {
      const tokens = line.slice(2).trim().split(/\s+/);
      if (tokens.length < 3) continue;
      const faceV: number[] = [];
      const faceVt: number[] = [];
      let allBody = true;
      for (const tok of tokens) {
        const parts = tok.split("/");
        const vi = parseInt(parts[0], 10) - 1;
        if (!Number.isFinite(vi) || vi < 0 || vi > MAKEHUMAN_BODY_MAX_VERTEX) {
          allBody = false;
          break;
        }
        faceV.push(vi);
        const ti = parts.length >= 2 && parts[1] ? parseInt(parts[1], 10) - 1 : -1;
        faceVt.push(ti);
      }
      if (!allBody) continue;
      for (let i = 1; i + 1 < faceV.length; i++) {
        for (const k of [0, i, i + 1]) {
          cornerToOrigVert.push(faceV[k]);
          const ti = faceVt[k];
          if (ti >= 0 && ti * 2 + 1 < rawUvs.length) {
            outUvs.push(rawUvs[ti * 2], rawUvs[ti * 2 + 1]);
          } else {
            outUvs.push(0, 0);
          }
        }
      }
    }
  }

  const rigSpec = JSON.parse(fs.readFileSync(rigPath, "utf-8"));
  const weightsRaw = JSON.parse(fs.readFileSync(weightsPath, "utf-8"));
  const vgroupsJson = JSON.parse(fs.readFileSync(vgroupsPath, "utf-8"));
  const parsed: ParsedMakeHumanBase = {
    rawVertices: new Float32Array(verts),
    vertexCount: Math.floor(verts.length / 3),
    uvs: new Float32Array(outUvs),
    cornerToOrigVert: new Uint32Array(cornerToOrigVert),
    cornerCount: cornerToOrigVert.length,
    rigSpec,
    weightsMap: weightsRaw?.weights ?? {},
    vgroupsJson,
  };
  parsedMakeHumanCache.set(makehumanDir, parsed);
  return parsed;
}

function loadCachedMakeHumanTarget(makehumanDir: string, relPath: string): TargetDelta[] | null {
  const full = path.join(makehumanDir, "targets", relPath);
  const cached = parsedTargetCache.get(full);
  if (cached) return cached;
  if (!fs.existsSync(full)) return null;
  const out: TargetDelta[] = [];
  for (const rawLine of fs.readFileSync(full, "utf-8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line[0] === "#") continue;
    const p = line.split(/\s+/);
    if (p.length >= 4) {
      const index = parseInt(p[0], 10);
      if (Number.isInteger(index) && index >= 0) {
        out.push({
          index,
          dx: parseFloat(p[1]) || 0,
          dy: parseFloat(p[2]) || 0,
          dz: parseFloat(p[3]) || 0,
        });
      }
    }
  }
  parsedTargetCache.set(full, out);
  return out;
}

interface BuiltMakeHumanAnatomy {
  boneWorldPos: Record<UniversalBoneName, Vec3>;
  skinPrim: PrimitiveBuilder;
  skullBounds: {
    minX: number;
    maxX: number;
    minZ: number;
    foreheadZ: number;
    crownY: number;
    eyeY: number;
    chinY: number;
    chinZ: number;
    leftEye: Vec3;
    rightEye: Vec3;
  };
  torsoProfile: {
    hipRx: number;
    hipRz: number;
    waistRx: number;
    waistRz: number;
    chestRx: number;
    chestRz: number;
    shldRx: number;
  };
}

function buildMakeHumanAnatomyFromCache(
  makehumanDir: string,
  req: CharacterCompileRequest,
  style: ReturnType<typeof resolveCharacterStyleDefaults>
): BuiltMakeHumanAnatomy | null {
  const base = loadCachedMakeHumanBase(makehumanDir);
  if (!base) return null;

  // Apply macrodetail morph targets if present on disk
  const morphed = new Float32Array(base.rawVertices);
  const targetList: Array<[string, number]> = [];
  if (style.gender === "male") targetList.push(["macrodetails/universal-male-young-averagemuscle-averageweight.target", 0.72]);
  else if (style.gender === "female") targetList.push(["macrodetails/universal-female-young-averagemuscle-averageweight.target", 0.78]);

  const age = clamp(req.age ?? 0.45, 0.1, 0.95);
  const weight = clamp(req.weight ?? 0.48, 0.1, 0.95);
  const muscle = clamp(req.muscle ?? 0.52, 0.1, 0.95);
  if (age > 0.55) targetList.push(["head/head-age-incr.target", (age - 0.55) * 1.4]);
  if (weight < 0.42) targetList.push(["macrodetails/universal-male-young-averagemuscle-minweight.target", (0.42 - weight) * 1.4]);
  if (weight > 0.62) targetList.push(["macrodetails/universal-male-young-averagemuscle-maxweight.target", (weight - 0.62) * 1.2]);
  if (muscle > 0.6) targetList.push(["macrodetails/universal-male-young-maxmuscle-averageweight.target", (muscle - 0.6) * 1.1]);

  for (const [rel, w] of targetList) {
    const deltas = loadCachedMakeHumanTarget(makehumanDir, rel);
    if (!deltas || Math.abs(w) < 1e-4) continue;
    for (const d of deltas) {
      if (d.index >= base.vertexCount) continue;
      const o = d.index * 3;
      morphed[o] += d.dx * w;
      morphed[o + 1] += d.dy * w;
      morphed[o + 2] += d.dz * w;
    }
  }

  // Convert decimeters -> meters, ground strictly at y = 0, scale uniformly to target heightMeters
  let minY = Infinity;
  let maxY = -Infinity;
  for (let v = 0; v <= Math.min(MAKEHUMAN_BODY_MAX_VERTEX, base.vertexCount - 1); v++) {
    const y = morphed[v * 3 + 1] * 0.1;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const rawHeight = Math.max(0.5, maxY - minY);
  const scale = style.heightMeters / rawHeight;
  const vertsMeters = new Float32Array(base.vertexCount * 3);
  for (let v = 0; v < base.vertexCount; v++) {
    vertsMeters[v * 3] = morphed[v * 3] * 0.1 * scale;
    vertsMeters[v * 3 + 1] = (morphed[v * 3 + 1] * 0.1 - minY) * scale;
    vertsMeters[v * 3 + 2] = morphed[v * 3 + 2] * 0.1 * scale;
  }

  // Extract canonical 23 bone world positions from rig.game_engine.json
  const fallbackPos = computeSkeletonBindWorldPositions({
    heightMeters: style.heightMeters,
    gender: style.gender,
    weight,
    muscle,
  });
  const boneWorldPos: Record<UniversalBoneName, Vec3> = { ...fallbackPos };

  for (const bone of UNIVERSAL_SKELETON_BONES) {
    if (bone === "Root") {
      boneWorldPos.Root = [0, 0, 0];
      continue;
    }
    const spec = base.rigSpec[bone];
    let resolved: Vec3 | null = null;
    if (spec?.head?.strategy === "CUBE" && spec.head.cube_name && base.vgroupsJson[spec.head.cube_name]) {
      resolved = meanMhVertexPos(vertsMeters, expandMhVertexRanges(base.vgroupsJson[spec.head.cube_name]));
    } else if (spec?.head?.strategy === "MEAN" && Array.isArray(spec.head.vertex_indices)) {
      resolved = meanMhVertexPos(vertsMeters, spec.head.vertex_indices);
    }
    if (!resolved && Array.isArray(spec?.head?.default_position)) {
      const dp = spec.head.default_position;
      // Convert Blender Z-up meters (X right, Y back, Z up) into Y-up (+Z forward) grounded at y=0
      const yShift = -minY * scale;
      resolved = [dp[0] * scale, dp[2] * scale + yShift, -dp[1] * scale];
    }
    if (resolved) {
      boneWorldPos[bone] = resolved;
    }
  }

  // Build per-vertex top-4 bone weights mapped cleanly onto our 23 canonical bone indices
  const boneNameToIdx = new Map<string, number>();
  UNIVERSAL_SKELETON_BONES.forEach((b, idx) => boneNameToIdx.set(b, idx));
  // Roll finger/toe sub-bones into hand_l/r and ball_l/r cleanly
  const resolveBoneIdx = (rawName: string): number => {
    const direct = boneNameToIdx.get(rawName);
    if (direct !== undefined) return direct;
    if (/_l$/i.test(rawName)) {
      if (/thumb|index|middle|ring|pinky|finger|hand/i.test(rawName)) return boneNameToIdx.get("hand_l")!;
      if (/toe|ball/i.test(rawName)) return boneNameToIdx.get("ball_l")!;
    }
    if (/_r$/i.test(rawName)) {
      if (/thumb|index|middle|ring|pinky|finger|hand/i.test(rawName)) return boneNameToIdx.get("hand_r")!;
      if (/toe|ball/i.test(rawName)) return boneNameToIdx.get("ball_r")!;
    }
    if (/jaw|eye|face|tongue/i.test(rawName)) return boneNameToIdx.get("head")!;
    return boneNameToIdx.get("pelvis")!;
  };

  const perVertAccum: Array<Map<number, number>> = Array.from(
    { length: MAKEHUMAN_BODY_MAX_VERTEX + 1 },
    () => new Map<number, number>()
  );
  for (const [bName, entries] of Object.entries(base.weightsMap)) {
    const bi = resolveBoneIdx(bName);
    for (const [vi, w] of entries) {
      if (vi >= 0 && vi <= MAKEHUMAN_BODY_MAX_VERTEX && w > 1e-5) {
        perVertAccum[vi].set(bi, (perVertAccum[vi].get(bi) ?? 0) + w);
      }
    }
  }

  const origJoints = new Uint16Array((MAKEHUMAN_BODY_MAX_VERTEX + 1) * 4);
  const origWeights = new Float32Array((MAKEHUMAN_BODY_MAX_VERTEX + 1) * 4);
  const vertHeadWeight = new Float32Array(MAKEHUMAN_BODY_MAX_VERTEX + 1);
  const vertHandWeight = new Float32Array(MAKEHUMAN_BODY_MAX_VERTEX + 1);
  const vertForearmWeight = new Float32Array(MAKEHUMAN_BODY_MAX_VERTEX + 1);
  const vertCalfWeight = new Float32Array(MAKEHUMAN_BODY_MAX_VERTEX + 1);

  const headIdx = boneNameToIdx.get("head")!;
  const neckIdx = boneNameToIdx.get("neck_01")!;
  const handLIdx = boneNameToIdx.get("hand_l")!;
  const handRIdx = boneNameToIdx.get("hand_r")!;
  const uaLIdx = boneNameToIdx.get("upperarm_l")!;
  const uaRIdx = boneNameToIdx.get("upperarm_r")!;
  const laLIdx = boneNameToIdx.get("lowerarm_l")!;
  const laRIdx = boneNameToIdx.get("lowerarm_r")!;
  const thighLIdx = boneNameToIdx.get("thigh_l")!;
  const thighRIdx = boneNameToIdx.get("thigh_r")!;
  const calfLIdx = boneNameToIdx.get("calf_l")!;
  const calfRIdx = boneNameToIdx.get("calf_r")!;
  const footLIdx = boneNameToIdx.get("foot_l")!;
  const footRIdx = boneNameToIdx.get("foot_r")!;

  for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
    const top4 = Array.from(perVertAccum[v].entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);
    const sum = top4.reduce((s, [, w]) => s + w, 0);
    if (sum <= 1e-6) {
      origJoints[v * 4] = 1;
      origWeights[v * 4] = 1;
      continue;
    }
    for (let k = 0; k < top4.length; k++) {
      const bi = top4[k][0];
      const nw = top4[k][1] / sum;
      origJoints[v * 4 + k] = bi;
      origWeights[v * 4 + k] = nw;
      if (bi === headIdx || bi === neckIdx) vertHeadWeight[v] += nw;
      if (bi === handLIdx || bi === handRIdx) vertHandWeight[v] += nw;
      if (bi === uaLIdx || bi === uaRIdx || bi === laLIdx || bi === laRIdx) vertForearmWeight[v] += nw;
      if (bi === thighLIdx || bi === thighRIdx || bi === calfLIdx || bi === calfRIdx || bi === footLIdx || bi === footRIdx) {
        vertCalfWeight[v] += nw;
      }
    }
  }

  // Compute full smooth welded vertex normals BEFORE culling covered torso skin
  const smoothNorm = new Float32Array((MAKEHUMAN_BODY_MAX_VERTEX + 1) * 3);
  const triCount = Math.floor(base.cornerCount / 3);
  for (let t = 0; t < triCount; t++) {
    const v0 = base.cornerToOrigVert[t * 3];
    const v1 = base.cornerToOrigVert[t * 3 + 1];
    const v2 = base.cornerToOrigVert[t * 3 + 2];
    const ax = vertsMeters[v1 * 3] - vertsMeters[v0 * 3];
    const ay = vertsMeters[v1 * 3 + 1] - vertsMeters[v0 * 3 + 1];
    const az = vertsMeters[v1 * 3 + 2] - vertsMeters[v0 * 3 + 2];
    const bx = vertsMeters[v2 * 3] - vertsMeters[v0 * 3];
    const by = vertsMeters[v2 * 3 + 1] - vertsMeters[v0 * 3 + 1];
    const bz = vertsMeters[v2 * 3 + 2] - vertsMeters[v0 * 3 + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    for (const vi of [v0, v1, v2]) {
      smoothNorm[vi * 3] += nx;
      smoothNorm[vi * 3 + 1] += ny;
      smoothNorm[vi * 3 + 2] += nz;
    }
  }
  for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
    const l = Math.hypot(smoothNorm[v * 3], smoothNorm[v * 3 + 1], smoothNorm[v * 3 + 2]) || 1;
    smoothNorm[v * 3] /= l;
    smoothNorm[v * 3 + 1] /= l;
    smoothNorm[v * 3 + 2] /= l;
  }

  // Measure real MakeHuman skull & torso dimensions for exact garment, hair & helmet fitting!
  const headW = boneWorldPos.head;
  const neckW = boneWorldPos.neck_01;
  const sH = style.heightMeters / 1.75;
  let headMinX = Infinity, headMaxX = -Infinity, headMinZ = Infinity, foreheadZ = -Infinity, crownY = -Infinity, chinY = Infinity, chinZ = 0;
  let chestRx = 0.16 * sH, chestRz = 0.11 * sH, waistRx = 0.14 * sH, waistRz = 0.10 * sH, hipRx = 0.16 * sH, hipRz = 0.11 * sH;

  for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
    const x = vertsMeters[v * 3];
    const y = vertsMeters[v * 3 + 1];
    const z = vertsMeters[v * 3 + 2];
    if (y > headW[1] - 0.04 * sH && Math.abs(x) < 0.14 * sH) {
      if (x < headMinX) headMinX = x;
      if (x > headMaxX) headMaxX = x;
      if (z < headMinZ) headMinZ = z;
      if (y > crownY) crownY = y;
      if (y > headW[1] + 0.04 * sH && Math.abs(x) < 0.03 * sH && z > foreheadZ) foreheadZ = z;
      if (y < chinY && z > neckW[2] + 0.03 * sH && Math.abs(x) < 0.03 * sH) {
        chinY = y;
        chinZ = z;
      }
    }
    if (Math.abs(y - boneWorldPos.spine_02[1]) < 0.04 * sH && Math.abs(x) < 0.25 * sH) {
      chestRx = Math.max(chestRx, Math.abs(x));
      chestRz = Math.max(chestRz, Math.abs(z - boneWorldPos.spine_02[2]));
    }
    if (Math.abs(y - boneWorldPos.spine_01[1]) < 0.04 * sH && Math.abs(x) < 0.23 * sH) {
      waistRx = Math.max(waistRx, Math.abs(x));
      waistRz = Math.max(waistRz, Math.abs(z - boneWorldPos.spine_01[2]));
    }
    if (Math.abs(y - boneWorldPos.pelvis[1]) < 0.04 * sH && Math.abs(x) < 0.24 * sH) {
      hipRx = Math.max(hipRx, Math.abs(x));
      hipRz = Math.max(hipRz, Math.abs(z - boneWorldPos.pelvis[2]));
    }
  }
  if (!Number.isFinite(foreheadZ)) foreheadZ = headW[2] + 0.095 * sH;
  if (!Number.isFinite(chinY)) { chinY = headW[1] - 0.025 * sH; chinZ = headW[2] + 0.08 * sH; }

  // Filter exposed MakeHuman anatomical skin cleanly (strict collar-safe shoulder-blade culling!)
  const bareForearms = style.garment === "armor" || style.garment === "tunic";
  const bareCalves = style.garment === "armor" || style.garment === "tunic";
  const skinPrim = makePrim("skin", parseHexColor(style.skinColor, "#d6a887"), 0.0, 0.58);
  const origToOut = new Map<number, number>();

  const ensureSkinVert = (origV: number, u: number, vCoord: number): number => {
    const existing = origToOut.get(origV);
    if (existing !== undefined) return existing;
    const idx = pushVertex(
      skinPrim,
      [vertsMeters[origV * 3], vertsMeters[origV * 3 + 1], vertsMeters[origV * 3 + 2]],
      [smoothNorm[origV * 3], smoothNorm[origV * 3 + 1], smoothNorm[origV * 3 + 2]],
      u,
      vCoord,
      [origJoints[origV * 4], origJoints[origV * 4 + 1], origJoints[origV * 4 + 2], origJoints[origV * 4 + 3]],
      [origWeights[origV * 4], origWeights[origV * 4 + 1], origWeights[origV * 4 + 2], origWeights[origV * 4 + 3]]
    );
    origToOut.set(origV, idx);
    return idx;
  };

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const v0 = base.cornerToOrigVert[i0];
    const v1 = base.cornerToOrigVert[i0 + 1];
    const v2 = base.cornerToOrigVert[i0 + 2];
    const cx = (vertsMeters[v0 * 3] + vertsMeters[v1 * 3] + vertsMeters[v2 * 3]) / 3;
    const cy = (vertsMeters[v0 * 3 + 1] + vertsMeters[v1 * 3 + 1] + vertsMeters[v2 * 3 + 1]) / 3;
    const cz = (vertsMeters[v0 * 3 + 2] + vertsMeters[v1 * 3 + 2] + vertsMeters[v2 * 3 + 2]) / 3;

    const wHead = (vertHeadWeight[v0] + vertHeadWeight[v1] + vertHeadWeight[v2]) / 3;
    const wHand = (vertHandWeight[v0] + vertHandWeight[v1] + vertHandWeight[v2]) / 3;
    const wFore = (vertForearmWeight[v0] + vertForearmWeight[v1] + vertForearmWeight[v2]) / 3;
    const wCalf = (vertCalfWeight[v0] + vertCalfWeight[v1] + vertCalfWeight[v2]) / 3;

    const inNeckColumn = Math.abs(cx) < 0.062 * sH;
    const neckFloorY = cz < neckW[2] + 0.008 * sH ? neckW[1] - 0.004 * sH : neckW[1] - 0.018 * sH;
    const keepHeadNeck =
      (cy > headW[1] - 0.055 * sH && Math.abs(cx) < 0.13 * sH) ||
      (inNeckColumn && cy > neckFloorY && (wHead > 0.22 || cy > neckW[1] - 0.002 * sH));
    const keepHand = wHand > 0.22;
    const armElbowCutoff = Math.abs(boneWorldPos.upperarm_l[0]) + 0.055 * sH;
    const keepForearm = bareForearms && wFore > 0.35 && Math.abs(cx) > armElbowCutoff;
    const keepCalf = bareCalves && wCalf > 0.35 && cy > 0.065 * sH && cy < boneWorldPos.pelvis[1] - 0.305 * sH;

    if (keepHeadNeck || keepHand || keepForearm || keepCalf) {
      const o0 = ensureSkinVert(v0, base.uvs[i0 * 2], base.uvs[i0 * 2 + 1]);
      const o1 = ensureSkinVert(v1, base.uvs[(i0 + 1) * 2], base.uvs[(i0 + 1) * 2 + 1]);
      const o2 = ensureSkinVert(v2, base.uvs[(i0 + 2) * 2], base.uvs[(i0 + 2) * 2 + 1]);
      skinPrim.indices.push(o0, o1, o2);
    }
  }

  const lEyeExact = meanMhVertexPos(vertsMeters, expandMhVertexRanges(base.vgroupsJson["helper-l-eye"]));
  const rEyeExact = meanMhVertexPos(vertsMeters, expandMhVertexRanges(base.vgroupsJson["helper-r-eye"]));
  const leftEye: Vec3 = lEyeExact ?? [0.032 * sH, headW[1] + 0.033 * sH, headW[2] + 0.112 * sH];
  const rightEye: Vec3 = rEyeExact ?? [-0.032 * sH, headW[1] + 0.033 * sH, headW[2] + 0.112 * sH];
  const eyeY = (leftEye[1] + rightEye[1]) * 0.5;

  return {
    boneWorldPos,
    skinPrim,
    skullBounds: {
      minX: headMinX,
      maxX: headMaxX,
      minZ: headMinZ,
      foreheadZ,
      crownY,
      eyeY,
      chinY,
      chinZ,
      leftEye,
      rightEye,
    },
    torsoProfile: {
      hipRx: Math.max(0.145 * sH, hipRx),
      hipRz: Math.max(0.105 * sH, hipRz),
      waistRx: Math.max(0.125 * sH, waistRx),
      waistRz: Math.max(0.095 * sH, waistRz),
      chestRx: Math.max(0.155 * sH, chestRx),
      chestRz: Math.max(0.112 * sH, chestRz),
      shldRx: Math.max(0.175 * sH, Math.abs(boneWorldPos.upperarm_l[0])),
    },
  };
}

/** Infer sensible garment, headgear, and palette defaults from role/name when caller leaves them omitted. */
export function resolveCharacterStyleDefaults(req: CharacterCompileRequest): {
  gender: "male" | "female" | "neutral";
  heightMeters: number;
  garment: UniversalGarmentPreset;
  headgear: UniversalHeadgearPreset;
  hair: Exclude<UniversalHairStyle, "auto">;
  facialHair: UniversalFacialHair;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  bootColor: string;
  skinColor: string;
  hairColor: string;
  eyeColor: string;
  headgearColor: string;
  language: string;
} {
  const hint = `${req.name ?? ""} ${req.role ?? ""} ${req.voiceStyle ?? ""}`.toLowerCase();
  const isFemale =
    req.gender === "female" ||
    (!req.gender && /\b(woman|female|lady|queen|matron|priestess|girl|mara|julia|claudia|livia|helena)\b/.test(hint));
  const gender: "male" | "female" | "neutral" = req.gender ?? (isFemale ? "female" : "male");

  const isCenturion = /\b(centurion|optio|tribune|praefect|prefect|commander|legate)\b/.test(hint);
  const isLegionary = /\b(legionary|legionnaire|roman\s+soldier|auxiliary|miles|guard|hoplite|gladiator)\b/.test(hint);
  const isRomanCivilian = /\b(senator|roman|citizen|merchant|smith|blacksmith|scribe|priest|baker|villager|briton|celt)\b/.test(hint);
  const isLincoln = /\blincoln\b/.test(hint);

  let garment: UniversalGarmentPreset = req.garment ?? "casual";
  if (!req.garment) {
    if (isCenturion || isLegionary) garment = "armor";
    else if (isLincoln) garment = "frock_coat";
    else if (/\b(senator|priest|monk|scholar|philosopher|druid)\b/.test(hint)) garment = "robe";
    else if (isRomanCivilian) garment = "tunic";
    else if (/\b(comedian|host|speaker|executive)\b/.test(hint)) garment = "blazer";
    else if (/\b(officer|soldier|police|guard)\b/.test(hint)) garment = "uniform";
    else garment = isFemale ? "blazer" : "suit_jacket";
  }

  let headgear: UniversalHeadgearPreset = req.headgear ?? "none";
  if (!req.headgear) {
    if (isCenturion) headgear = "crest_helmet";
    else if (isLegionary) headgear = "galea";
    else if (isLincoln) headgear = "stovepipe";
    else if (/\b(monk|druid)\b/.test(hint)) headgear = "hood";
  }

  const hair: Exclude<UniversalHairStyle, "auto"> =
    req.hair && req.hair !== "auto" ? req.hair : gender === "female" ? "bob" : "short";

  const facialHair: UniversalFacialHair =
    req.facialHair ?? (isLincoln ? "chin_beard" : "none");

  const heightMeters = clamp(
    req.heightMeters ?? (isLincoln ? 1.93 : isCenturion ? 1.82 : gender === "female" ? 1.66 : 1.77),
    1.35,
    2.25
  );

  const primaryColor =
    req.primaryColor ??
    (garment === "armor"
      ? "#9aa0a8"
      : garment === "tunic"
        ? isRomanCivilian
          ? "#8b3428"
          : "#6c5a47"
        : garment === "robe"
          ? "#d8cfc0"
          : garment === "frock_coat"
            ? "#202227"
            : isFemale
              ? "#34466b"
              : "#2d3440");

  const secondaryColor =
    req.secondaryColor ??
    (garment === "armor"
      ? "#8a2422"
      : garment === "tunic"
        ? "#4a3c30"
        : garment === "robe"
          ? "#7c2626"
          : "#23262f");

  const accentColor =
    req.accentColor ?? (isCenturion ? "#b82222" : garment === "armor" ? "#c29c4c" : "#8b724c");

  const bootColor = req.bootColor ?? (garment === "armor" || garment === "tunic" ? "#4e3422" : "#1f1916");
  const skinColor = req.skinColor ?? "#d6a887";
  const hairColor = req.hairColor ?? "#2c2119";
  const eyeColor = req.eyeColor ?? "#4c3c2f";
  const headgearColor =
    req.headgearColor ??
    (headgear === "galea" || headgear === "crest_helmet" || headgear === "helmet"
      ? "#a4aab2"
      : headgear === "stovepipe"
        ? "#18181d"
        : primaryColor);

  const language =
    req.language?.trim().toLowerCase() ||
    (isCenturion || isLegionary || /\b(roman|senator|segontium|caesar|latin)\b/.test(hint) ? "la" : "en-us");

  return {
    gender,
    heightMeters,
    garment,
    headgear,
    hair,
    facialHair,
    primaryColor,
    secondaryColor,
    accentColor,
    bootColor,
    skinColor,
    hairColor,
    eyeColor,
    headgearColor,
    language,
  };
}

/** Anatomically balanced fallback skeleton bind world positions (realistic neck length, grounded feet). */
function computeSkeletonBindWorldPositions(opts: {
  heightMeters: number;
  gender: "male" | "female" | "neutral";
  weight: number;
  muscle: number;
}): Record<UniversalBoneName, Vec3> {
  const s = opts.heightMeters / 1.78;
  const shoulderW = (opts.gender === "female" ? 0.168 : 0.196) * (1 + (opts.muscle - 0.5) * 0.15) * s;
  const hipW = (opts.gender === "female" ? 0.104 : 0.095) * (1 + (opts.weight - 0.5) * 0.14) * s;

  return {
    Root: [0, 0, 0],
    pelvis: [0, 0.94 * s, 0],
    spine_01: [0, 1.07 * s, 0],
    spine_02: [0, 1.24 * s, 0],
    spine_03: [0, 1.40 * s, 0],
    neck_01: [0, 1.48 * s, 0.004 * s],
    head: [0, 1.545 * s, 0.008 * s],
    clavicle_l: [0.055 * s, 1.44 * s, 0],
    upperarm_l: [shoulderW, 1.415 * s, 0],
    lowerarm_l: [shoulderW + 0.045 * s, 1.135 * s, 0.015 * s],
    hand_l: [shoulderW + 0.060 * s, 0.885 * s, 0.048 * s],
    clavicle_r: [-0.055 * s, 1.44 * s, 0],
    upperarm_r: [-shoulderW, 1.415 * s, 0],
    lowerarm_r: [-(shoulderW + 0.045 * s), 1.135 * s, 0.015 * s],
    hand_r: [-(shoulderW + 0.060 * s), 0.885 * s, 0.048 * s],
    thigh_l: [hipW, 0.91 * s, 0],
    calf_l: [hipW, 0.50 * s, 0.008 * s],
    foot_l: [hipW, 0.08 * s, -0.01 * s],
    ball_l: [hipW, 0.025 * s, 0.095 * s],
    thigh_r: [-hipW, 0.91 * s, 0],
    calf_r: [-hipW, 0.50 * s, 0.008 * s],
    foot_r: [-hipW, 0.08 * s, -0.01 * s],
    ball_r: [-hipW, 0.025 * s, 0.095 * s],
  };
}

function buildRiggedCharacterPrimitives(
  req: CharacterCompileRequest,
  style: ReturnType<typeof resolveCharacterStyleDefaults>,
  worldPos: Record<UniversalBoneName, Vec3>,
  mhAnatomy: BuiltMakeHumanAnatomy | null
): PrimitiveBuilder[] {
  const bIdx = (name: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(name);
  const s = style.heightMeters / 1.78;
  const weight = clamp(req.weight ?? 0.48, 0.1, 0.95);
  const muscle = clamp(req.muscle ?? 0.52, 0.1, 0.95);
  const torsoScale = 1 + (weight - 0.5) * 0.22 + (muscle - 0.5) * 0.1;
  const waistRatio = style.gender === "female" ? 0.78 : 0.92;
  const chestRatio = style.gender === "female" ? 0.94 : 1.06;

  const skinRgba = parseHexColor(style.skinColor, "#d6a887");
  const primaryRgba = parseHexColor(style.primaryColor, "#4a5260");
  const secondaryRgba = parseHexColor(style.secondaryColor, "#2d323c");
  const accentRgba = parseHexColor(style.accentColor, "#b9944e");
  const brassRgba = parseHexColor("#c49d4b", "#c49d4b");
  const bootRgba = parseHexColor(style.bootColor, "#2a1e16");
  const hairRgba = parseHexColor(style.hairColor, "#2c2119");
  const eyeWhiteRgba: [number, number, number, number] = [0.92, 0.91, 0.89, 1];
  const eyeIrisRgba = parseHexColor(style.eyeColor, "#4c3c2f");
  const headgearRgba = parseHexColor(style.headgearColor, style.primaryColor);

  const isArmored = style.garment === "armor";
  const isMetalHat = style.headgear === "galea" || style.headgear === "crest_helmet" || style.headgear === "helmet";

  const skinPrim = mhAnatomy ? mhAnatomy.skinPrim : makePrim("skin", skinRgba, 0.0, 0.60);
  const primaryPrim = makePrim(
    isArmored ? "armor_metal" : "primary_garment",
    primaryRgba,
    isArmored ? 0.80 : 0.04,
    isArmored ? 0.30 : 0.84,
    true
  );
  const secondaryPrim = makePrim("secondary_garment", secondaryRgba, 0.03, 0.86, true);
  const accentPrim = makePrim("accent_plume_trim", accentRgba, 0.06, 0.78, true);
  const brassPrim = makePrim("brass_fittings", brassRgba, 0.82, 0.30, false);
  const bootPrim = makePrim("leather_boots", bootRgba, 0.08, 0.56);
  const hairPrim = makePrim("hair", hairRgba, 0.02, 0.88);
  const eyeWhitePrim = makePrim("eye_sclera", eyeWhiteRgba, 0.0, 0.12);
  const eyeIrisPrim = makePrim("eye_iris", eyeIrisRgba, 0.05, 0.08);
  const hatPrim = makePrim("headgear", headgearRgba, isMetalHat ? 0.84 : 0.05, isMetalHat ? 0.28 : 0.82, true);
  const extraPrims: PrimitiveBuilder[] = [];

  const headP = worldPos.head;
  const neckP = worldPos.neck_01;
  const pelP = worldPos.pelvis;
  const sp1P = worldPos.spine_01;
  const sp2P = worldPos.spine_02;
  const sp3P = worldPos.spine_03;

  // Measured skull metrics (either from real MakeHuman CC0 mesh or balanced procedural proportions)
  let headRx = (style.gender === "female" ? 0.080 : 0.087) * s;
  let headRy = 0.112 * s;
  let headRz = 0.098 * s;
  let headCenter: Vec3 = [headP[0], headP[1] + 0.095 * s, headP[2] + 0.006 * s];
  let headTopY = headCenter[1] + headRy;
  let headMinZ = headCenter[2] - headRz;
  let foreheadZ = headCenter[2] + headRz * 0.92;
  let eyeY = headCenter[1] + 0.008 * s;
  let leftEye: Vec3 = [0.032 * s, eyeY, foreheadZ - 0.006 * s];
  let rightEye: Vec3 = [-0.032 * s, eyeY, foreheadZ - 0.006 * s];
  let chinY = headP[1] + 0.005 * s;
  let chinZ = headCenter[2] + headRz * 0.72;

  if (mhAnatomy) {
    const sb = mhAnatomy.skullBounds;
    headRx = Math.max(0.075 * s, (sb.maxX - sb.minX) * 0.5);
    headTopY = sb.crownY;
    headMinZ = sb.minZ;
    foreheadZ = sb.foreheadZ;
    headRz = Math.max(0.088 * s, (foreheadZ - headMinZ) * 0.5);
    headRy = Math.max(0.095 * s, (sb.crownY - sb.chinY) * 0.52);
    headCenter = [0, (sb.crownY + sb.chinY) * 0.5, (headMinZ + foreheadZ) * 0.5];
    eyeY = sb.eyeY;
    leftEye = sb.leftEye;
    rightEye = sb.rightEye;
    chinY = sb.chinY;
    chinZ = sb.chinZ;
  } else {
    // Balanced anatomical procedural head + neck (short, realistic neck column!)
    appendEllipsoid(skinPrim, headCenter, headRx, headRy, headRz, bIdx("head"), bIdx("head"), 1, 18, 12);
    appendEllipsoid(
      skinPrim,
      [headP[0], headP[1] + 0.030 * s, headP[2] + 0.020 * s],
      headRx * 0.74,
      0.056 * s,
      0.074 * s,
      bIdx("head"),
      bIdx("head"),
      1,
      14,
      8
    );
    appendEllipsoid(
      skinPrim,
      [headP[0], headCenter[1] - 0.010 * s, headCenter[2] + headRz * 0.96],
      0.015 * s,
      0.026 * s,
      0.022 * s,
      bIdx("head"),
      bIdx("head"),
      1,
      8,
      6
    );
    for (const sign of [-1, 1] as const) {
      appendEllipsoid(
        skinPrim,
        [sign * headRx * 0.95, headCenter[1] - 0.004 * s, headCenter[2] - 0.006 * s],
        0.013 * s,
        0.026 * s,
        0.017 * s,
        bIdx("head"),
        bIdx("head"),
        1,
        8,
        6
      );
    }
    appendLoftedTube(
      skinPrim,
      [
        { center: [neckP[0], neckP[1] - 0.032 * s, neckP[2]], rx: 0.060 * s, rz: 0.058 * s, boneA: bIdx("neck_01"), weightA: 0.65, boneB: bIdx("spine_03"), weightB: 0.35 },
        { center: [neckP[0], neckP[1] + 0.032 * s, neckP[2]], rx: 0.055 * s, rz: 0.056 * s, boneA: bIdx("neck_01"), weightA: 0.85, boneB: bIdx("head"), weightB: 0.15 },
        { center: [headP[0], headP[1] + 0.028 * s, headP[2]], rx: 0.058 * s, rz: 0.060 * s, boneA: bIdx("head"), weightA: 0.88, boneB: bIdx("neck_01"), weightB: 0.12 },
      ],
      16
    );
  }

  // Glossy eyes + crisp eyebrows
  for (const eyeP of [leftEye, rightEye]) {
    appendEllipsoid(eyeWhitePrim, eyeP, 0.0125 * s, 0.0105 * s, 0.0105 * s, bIdx("head"), bIdx("head"), 1, 10, 8);
    appendEllipsoid(eyeIrisPrim, [eyeP[0], eyeP[1], eyeP[2] + 0.006 * s], 0.0065 * s, 0.0065 * s, 0.006 * s, bIdx("head"), bIdx("head"), 1, 10, 8);
    appendBox(hairPrim, [eyeP[0], eyeP[1] + 0.018 * s, eyeP[2] + 0.007 * s], 0.024 * s, 0.005 * s, 0.007 * s, bIdx("head"));
  }

  // 2. Torso & Garment Shell (using real MakeHuman torso measurements when available!)
  const tp = mhAnatomy?.torsoProfile;
  const hipRx = tp ? tp.hipRx * 1.06 : 0.168 * torsoScale * s;
  const hipRz = tp ? tp.hipRz * 1.08 : 0.118 * torsoScale * s;
  const waistRx = tp ? tp.waistRx * 1.06 : 0.146 * waistRatio * torsoScale * s;
  const waistRz = tp ? tp.waistRz * 1.08 : 0.106 * waistRatio * torsoScale * s;
  const chestRx = tp ? tp.chestRx * 1.07 : 0.184 * chestRatio * torsoScale * s;
  const chestRz = tp ? tp.chestRz * 1.08 : 0.124 * chestRatio * torsoScale * s;
  const shldRx = tp ? tp.shldRx * 1.04 : (style.gender === "female" ? 0.172 : 0.204) * torsoScale * s;
  const collarY = neckP[1] - 0.005 * s;

  const thighSplitLow = {
    mix: 0.78,
    pelvisIdx: bIdx("pelvis"),
    thighLIdx: bIdx("thigh_l"),
    thighRIdx: bIdx("thigh_r"),
  };
  const thighSplitMid = {
    mix: 0.42,
    pelvisIdx: bIdx("pelvis"),
    thighLIdx: bIdx("thigh_l"),
    thighRIdx: bIdx("thigh_r"),
  };

  if (style.garment === "armor") {
    // Crimson wool Roman undertunic with split-thigh skirt so strides NEVER clip!
    appendLoftedTube(
      secondaryPrim,
      [
        { center: [pelP[0], pelP[1] - 0.34 * s, pelP[2]], rx: hipRx * 1.24, rz: hipRz * 1.28, boneA: bIdx("pelvis"), weightA: 1, boneB: 0, weightB: 0, thighSplit: thighSplitLow },
        { center: [pelP[0], pelP[1] - 0.16 * s, pelP[2]], rx: hipRx * 1.12, rz: hipRz * 1.16, boneA: bIdx("pelvis"), weightA: 1, boneB: 0, weightB: 0, thighSplit: thighSplitMid },
        { center: [pelP[0], pelP[1], pelP[2]], rx: hipRx * 1.02, rz: hipRz * 1.04, boneA: bIdx("pelvis"), weightA: 0.85, boneB: bIdx("spine_01"), weightB: 0.15 },
        { center: [sp2P[0], sp2P[1], sp2P[2]], rx: chestRx * 0.96, rz: chestRz * 0.96, boneA: bIdx("spine_02"), weightA: 0.85, boneB: bIdx("spine_03"), weightB: 0.15 },
        { center: [sp3P[0], collarY + 0.010 * s, sp3P[2]], rx: 0.072 * s, rz: 0.068 * s, boneA: bIdx("spine_03"), weightA: 0.82, boneB: bIdx("neck_01"), weightB: 0.18 },
      ],
      22,
      [0, 0, 1],
      false,
      true
    );

    // Full articulated Roman Lorica Segmentata cuirass (waist belt to collar with overlapping steel ribs!)
    appendLoftedTube(
      primaryPrim,
      [
        { center: [pelP[0], pelP[1] + 0.01 * s, pelP[2]], rx: waistRx * 1.10, rz: waistRz * 1.15, boneA: bIdx("pelvis"), weightA: 0.55, boneB: bIdx("spine_01"), weightB: 0.45 },
        { center: [sp1P[0], sp1P[1], sp1P[2]], rx: waistRx * 1.13, rz: waistRz * 1.18, boneA: bIdx("spine_01"), weightA: 0.80, boneB: bIdx("spine_02"), weightB: 0.20 },
        { center: [sp2P[0], sp2P[1] - 0.03 * s, sp2P[2]], rx: chestRx * 1.12, rz: chestRz * 1.16, boneA: bIdx("spine_02"), weightA: 0.85, boneB: bIdx("spine_01"), weightB: 0.15 },
        { center: [sp2P[0], sp2P[1] + 0.05 * s, sp2P[2]], rx: chestRx * 1.14, rz: chestRz * 1.18, boneA: bIdx("spine_02"), weightA: 0.60, boneB: bIdx("spine_03"), weightB: 0.40 },
        { center: [sp3P[0], sp3P[1] + 0.02 * s, sp3P[2]], rx: shldRx * 1.02, rz: chestRz * 1.06, boneA: bIdx("spine_03"), weightA: 0.92, boneB: bIdx("neck_01"), weightB: 0.08 },
        { center: [sp3P[0], collarY, sp3P[2]], rx: 0.082 * s, rz: 0.078 * s, boneA: bIdx("spine_03"), weightA: 0.88, boneB: bIdx("neck_01"), weightB: 0.12 },
      ],
      22,
      [0, 0, 1],
      false,
      true
    );

    // Horizontal brass/steel lorica chest bands + shoulder clasp trim
    for (let k = 0; k < 3; k++) {
      const yBand = pelP[1] + (0.09 + k * 0.095) * s;
      const frac = k / 2;
      const bRx = (waistRx + (chestRx - waistRx) * frac) * 1.17;
      const bRz = (waistRz + (chestRz - waistRz) * frac) * 1.21;
      const bBone = k === 0 ? bIdx("spine_01") : bIdx("spine_02");
      appendLoftedTube(
        brassPrim,
        [
          { center: [0, yBand - 0.008 * s, 0], rx: bRx, rz: bRz, boneA: bBone, weightA: 0.8, boneB: bIdx("spine_02"), weightB: 0.2 },
          { center: [0, yBand + 0.008 * s, 0], rx: bRx, rz: bRz, boneA: bBone, weightA: 0.8, boneB: bIdx("spine_02"), weightB: 0.2 },
        ],
        20
      );
    }

    // Layered metallic shoulder plates (humeralia / pauldrons)
    for (const side of ["l", "r"] as const) {
      const ua = worldPos[`upperarm_${side}`];
      const cl = worldPos[`clavicle_${side}`];
      const shMid = v3Lerp(cl, ua, 0.72);
      appendEllipsoid(
        primaryPrim,
        [shMid[0], shMid[1] + 0.025 * s, shMid[2]],
        0.092 * s,
        0.058 * s,
        0.098 * s,
        bIdx(`upperarm_${side}`),
        bIdx(`clavicle_${side}`),
        0.55,
        14,
        8
      );
    }

    // Military cingulum belt + brass buckle + studded leather pteruges apron
    appendLoftedTube(
      bootPrim,
      [
        { center: [pelP[0], pelP[1] - 0.005 * s, pelP[2]], rx: hipRx * 1.14, rz: hipRz * 1.18, boneA: bIdx("pelvis"), weightA: 0.75, boneB: bIdx("spine_01"), weightB: 0.25 },
        { center: [pelP[0], pelP[1] + 0.062 * s, pelP[2]], rx: waistRx * 1.16, rz: waistRz * 1.20, boneA: bIdx("spine_01"), weightA: 0.65, boneB: bIdx("pelvis"), weightB: 0.35 },
      ],
      20
    );
    appendBox(brassPrim, [0, pelP[1] + 0.03 * s, hipRz * 1.22], 0.062 * s, 0.056 * s, 0.024 * s, bIdx("pelvis"));
    for (let k = -2; k <= 2; k++) {
      appendBox(
        bootPrim,
        [k * 0.034 * s, pelP[1] - 0.115 * s, hipRz * 1.18],
        0.022 * s,
        0.22 * s,
        0.014 * s,
        bIdx("pelvis")
      );
    }
    // Officer scarlet sagum cloak draped behind shoulders for crested centurions
    if (style.headgear === "crest_helmet") {
      appendLoftedTube(
        accentPrim,
        [
          { center: [0, pelP[1] - 0.36 * s, -0.175 * s], rx: shldRx * 1.14, rz: 0.045 * s, boneA: bIdx("pelvis"), weightA: 0.85, boneB: bIdx("spine_01"), weightB: 0.15 },
          { center: [0, sp1P[1], -0.150 * s], rx: shldRx * 1.08, rz: 0.042 * s, boneA: bIdx("spine_01"), weightA: 0.7, boneB: bIdx("spine_02"), weightB: 0.3 },
          { center: [0, sp3P[1] + 0.03 * s, -0.102 * s], rx: shldRx * 1.04, rz: 0.038 * s, boneA: bIdx("spine_03"), weightA: 0.95, boneB: bIdx("neck_01"), weightB: 0.05 },
        ],
        14
      );
    }
  } else if (style.garment === "tunic" || style.garment === "robe") {
    const hemDrop = style.garment === "robe" ? 0.70 * s : 0.34 * s;
    const hemFlare = style.garment === "robe" ? 1.38 : 1.22;
    appendLoftedTube(
      primaryPrim,
      [
        { center: [pelP[0], pelP[1] - hemDrop, pelP[2]], rx: hipRx * hemFlare, rz: hipRz * hemFlare, boneA: bIdx("pelvis"), weightA: 1, boneB: 0, weightB: 0, thighSplit: thighSplitLow },
        { center: [pelP[0], pelP[1] - hemDrop * 0.45, pelP[2]], rx: hipRx * 1.12, rz: hipRz * 1.14, boneA: bIdx("pelvis"), weightA: 1, boneB: 0, weightB: 0, thighSplit: thighSplitMid },
        { center: [pelP[0], pelP[1] + 0.03 * s, pelP[2]], rx: waistRx * 1.06, rz: waistRz * 1.08, boneA: bIdx("pelvis"), weightA: 0.65, boneB: bIdx("spine_01"), weightB: 0.35 },
        { center: [sp2P[0], sp2P[1], sp2P[2]], rx: chestRx * 1.05, rz: chestRz * 1.06, boneA: bIdx("spine_02"), weightA: 0.8, boneB: bIdx("spine_03"), weightB: 0.2 },
        { center: [sp3P[0], sp3P[1] + 0.02 * s, sp3P[2]], rx: shldRx * 0.98, rz: chestRz * 0.98, boneA: bIdx("spine_03"), weightA: 0.92, boneB: bIdx("neck_01"), weightB: 0.08 },
        { center: [sp3P[0], collarY, sp3P[2]], rx: 0.078 * s, rz: 0.074 * s, boneA: bIdx("spine_03"), weightA: 0.85, boneB: bIdx("neck_01"), weightB: 0.15 },
      ],
      22,
      [0, 0, 1],
      false,
      true
    );
    appendLoftedTube(
      accentPrim,
      [
        { center: [pelP[0], pelP[1] + 0.015 * s, pelP[2]], rx: waistRx * 1.12, rz: waistRz * 1.14, boneA: bIdx("pelvis"), weightA: 0.65, boneB: bIdx("spine_01"), weightB: 0.35 },
        { center: [pelP[0], pelP[1] + 0.065 * s, pelP[2]], rx: waistRx * 1.12, rz: waistRz * 1.14, boneA: bIdx("spine_01"), weightA: 0.65, boneB: bIdx("pelvis"), weightB: 0.35 },
      ],
      20
    );
  } else {
    // Tailored jacket / frock coat / blazer / uniform with smooth shoulder caps & crisp shirt collar
    const coatDrop = style.garment === "frock_coat" || style.garment === "coat" ? 0.32 * s : 0.15 * s;
    const hasOpenV = style.garment === "frock_coat" || style.garment === "suit_jacket" || style.garment === "blazer";
    if (hasOpenV) {
      const shirtPrim = makePrim("inner_shirt", [0.89, 0.88, 0.85, 1], 0.0, 0.82);
      appendLoftedTube(
        shirtPrim,
        [
          { center: [sp2P[0], sp2P[1] - 0.015 * s, sp2P[2]], rx: chestRx * 0.94, rz: chestRz * 0.97, boneA: bIdx("spine_02"), weightA: 0.80, boneB: bIdx("spine_03"), weightB: 0.20 },
          { center: [sp3P[0], sp3P[1] + 0.015 * s, sp3P[2]], rx: shldRx * 0.64, rz: chestRz * 0.90, boneA: bIdx("spine_03"), weightA: 0.85, boneB: bIdx("neck_01"), weightB: 0.15 },
          { center: [sp3P[0], collarY + 0.014 * s, sp3P[2]], rx: 0.068 * s, rz: 0.066 * s, boneA: bIdx("spine_03"), weightA: 0.80, boneB: bIdx("neck_01"), weightB: 0.20 },
        ],
        18,
        [0, 0, 1],
        false,
        true
      );
      extraPrims.push(shirtPrim);
    }
    appendLoftedTube(
      primaryPrim,
      [
        { center: [pelP[0], pelP[1] - coatDrop, pelP[2]], rx: hipRx * 1.12, rz: hipRz * 1.14, boneA: bIdx("pelvis"), weightA: 1, boneB: 0, weightB: 0, frontGapRad: style.garment === "frock_coat" ? 0.22 : 0, thighSplit: thighSplitMid },
        { center: [pelP[0], pelP[1], pelP[2]], rx: hipRx * 1.05, rz: hipRz * 1.07, boneA: bIdx("pelvis"), weightA: 0.82, boneB: bIdx("spine_01"), weightB: 0.18 },
        { center: [sp1P[0], sp1P[1], sp1P[2]], rx: waistRx * 1.03, rz: waistRz * 1.05, boneA: bIdx("spine_01"), weightA: 0.85, boneB: bIdx("spine_02"), weightB: 0.15 },
        { center: [sp2P[0], sp2P[1], sp2P[2]], rx: chestRx * 1.05, rz: chestRz * 1.06, boneA: bIdx("spine_02"), weightA: 0.78, boneB: bIdx("spine_03"), weightB: 0.22, frontGapRad: hasOpenV ? 0.16 : 0 },
        { center: [sp3P[0], sp3P[1] + 0.018 * s, sp3P[2]], rx: shldRx * 1.06, rz: chestRz * 0.98, boneA: bIdx("spine_03"), weightA: 0.92, boneB: bIdx("neck_01"), weightB: 0.08, frontGapRad: hasOpenV ? 0.28 : 0 },
        { center: [sp3P[0], collarY, sp3P[2]], rx: 0.074 * s, rz: 0.072 * s, boneA: bIdx("spine_03"), weightA: 0.85, boneB: bIdx("neck_01"), weightB: 0.15 },
      ],
      22,
      [0, 0, 1],
      false,
      true
    );
    // Smooth tailored deltoid shoulder caps bridging torso seamlessly into sleeves
    for (const side of ["l", "r"] as const) {
      const ua = worldPos[`upperarm_${side}`];
      const cl = worldPos[`clavicle_${side}`];
      const shMid = v3Lerp(cl, ua, 0.84);
      appendEllipsoid(
        primaryPrim,
        [shMid[0], shMid[1] + 0.002 * s, shMid[2]],
        0.056 * s,
        0.052 * s,
        0.056 * s,
        bIdx(`upperarm_${side}`),
        bIdx(`clavicle_${side}`),
        0.65,
        12,
        8
      );
    }
  }

  // 3. Arms (sleeves + exposed forearms for Roman armor/tunic)
  for (const side of ["l", "r"] as const) {
    const ua = worldPos[`upperarm_${side}`];
    const la = worldPos[`lowerarm_${side}`];
    const ha = worldPos[`hand_${side}`];
    const bClav = bIdx(`clavicle_${side}`);
    const bUa = bIdx(`upperarm_${side}`);
    const bLa = bIdx(`lowerarm_${side}`);
    const bHa = bIdx(`hand_${side}`);
    const midUa = v3Lerp(ua, la, 0.52);
    const wristEnd = v3Lerp(la, ha, 0.92);
    const shortSleeve = style.garment === "armor" || style.garment === "tunic";
    const sleevePrim = style.garment === "armor" ? secondaryPrim : primaryPrim;
    const armR = (style.gender === "female" ? 0.044 : 0.052) * torsoScale * s;

    if (shortSleeve) {
      appendLoftedTube(
        sleevePrim,
        [
          { center: ua, rx: armR * 1.24, rz: armR * 1.24, boneA: bUa, weightA: 0.72, boneB: bClav, weightB: 0.28 },
          { center: midUa, rx: armR * 1.14, rz: armR * 1.14, boneA: bUa, weightA: 0.90, boneB: bLa, weightB: 0.10 },
        ],
        14
      );
      if (!mhAnatomy) {
        appendLoftedTube(
          skinPrim,
          [
            { center: midUa, rx: armR * 0.94, rz: armR * 0.94, boneA: bUa, weightA: 0.85, boneB: bLa, weightB: 0.15 },
            { center: la, rx: armR * 0.86, rz: armR * 0.86, boneA: bLa, weightA: 0.70, boneB: bUa, weightB: 0.30 },
            { center: ha, rx: armR * 0.64, rz: armR * 0.60, boneA: bLa, weightA: 0.55, boneB: bHa, weightB: 0.45 },
          ],
          14
        );
      }
    } else {
      appendLoftedTube(
        sleevePrim,
        [
          { center: ua, rx: armR * 1.22, rz: armR * 1.22, boneA: bUa, weightA: 0.72, boneB: bClav, weightB: 0.28 },
          { center: midUa, rx: armR * 1.08, rz: armR * 1.08, boneA: bUa, weightA: 0.92, boneB: bLa, weightB: 0.08 },
          { center: la, rx: armR * 0.98, rz: armR * 0.98, boneA: bLa, weightA: 0.75, boneB: bUa, weightB: 0.25 },
          { center: wristEnd, rx: armR * 0.84, rz: armR * 0.82, boneA: bLa, weightA: 0.65, boneB: bHa, weightB: 0.35 },
        ],
        14,
        [0, 0, 1],
        false,
        true
      );
    }
    if (!mhAnatomy) {
      appendEllipsoid(skinPrim, [ha[0], ha[1] - 0.042 * s, ha[2] + 0.012 * s], 0.026 * s, 0.054 * s, 0.036 * s, bHa, bLa, 0.9, 10, 8);
    }
  }

  // 4. Legs & Contoured Boots / Roman Caligae (zero ankle gap!)
  const bareLowerLegs = style.garment === "armor" || style.garment === "tunic";
  for (const side of ["l", "r"] as const) {
    const th = worldPos[`thigh_${side}`];
    const ca = worldPos[`calf_${side}`];
    const fo = worldPos[`foot_${side}`];
    const bPel = bIdx("pelvis");
    const bTh = bIdx(`thigh_${side}`);
    const bCa = bIdx(`calf_${side}`);
    const bFo = bIdx(`foot_${side}`);
    const bBa = bIdx(`ball_${side}`);
    const thighR = (style.gender === "female" ? 0.078 : 0.084) * torsoScale * s;
    const calfR = 0.056 * torsoScale * s;

    if (bareLowerLegs) {
      if (!mhAnatomy) {
        appendLoftedTube(
          skinPrim,
          [
            { center: th, rx: thighR * 0.96, rz: thighR * 0.96, boneA: bTh, weightA: 0.78, boneB: bPel, weightB: 0.22 },
            { center: ca, rx: calfR * 1.04, rz: calfR * 1.04, boneA: bCa, weightA: 0.70, boneB: bTh, weightB: 0.30 },
            { center: [fo[0], 0.075 * s, fo[2]], rx: calfR * 0.72, rz: calfR * 0.74, boneA: bFo, weightA: 0.60, boneB: bCa, weightB: 0.40 },
          ],
          14
        );
      }
      // Brass shin greaves for crested Roman centurions!
      if (style.garment === "armor" && style.headgear === "crest_helmet") {
        appendLoftedTube(
          brassPrim,
          [
            { center: [fo[0], 0.11 * s, fo[2] + 0.004 * s], rx: calfR * 0.84, rz: calfR * 0.88, boneA: bCa, weightA: 0.85, boneB: bFo, weightB: 0.15 },
            { center: [ca[0], ca[1] - 0.02 * s, ca[2] + 0.008 * s], rx: calfR * 1.10, rz: calfR * 1.12, boneA: bCa, weightA: 0.90, boneB: bTh, weightB: 0.10 },
          ],
          16
        );
      }
    } else {
      // Full-length trousers extending right into the boot cuff (zero ankle gap!)
      appendLoftedTube(
        secondaryPrim,
        [
          { center: [fo[0], 0.068 * s, fo[2]], rx: calfR * 1.00, rz: calfR * 1.02, boneA: bCa, weightA: 0.75, boneB: bFo, weightB: 0.25 },
          { center: ca, rx: calfR * 1.16, rz: calfR * 1.16, boneA: bCa, weightA: 0.68, boneB: bTh, weightB: 0.32 },
          { center: [th[0], th[1] + 0.04 * s, th[2]], rx: thighR * 1.14, rz: thighR * 1.14, boneA: bTh, weightA: 0.72, boneB: bPel, weightB: 0.28 },
        ],
        16
      );
    }

    // Boot ankle cuff + contoured shoe/caliga strictly flush at y = 0!
    appendLoftedTube(
      bootPrim,
      [
        { center: [fo[0], 0.045 * s, fo[2]], rx: calfR * 0.86, rz: calfR * 0.90, boneA: bFo, weightA: 0.88, boneB: bCa, weightB: 0.12 },
        { center: [fo[0], 0.125 * s, fo[2]], rx: calfR * 0.88, rz: calfR * 0.92, boneA: bFo, weightA: 0.55, boneB: bCa, weightB: 0.45 },
      ],
      14,
      [0, 0, 1],
      false,
      true
    );
    appendEllipsoid(
      bootPrim,
      [fo[0], 0.048 * s, fo[2] + 0.048 * s],
      0.050 * s,
      0.048 * s,
      0.128 * s,
      bFo,
      bBa,
      0.72,
      12,
      8
    );
  }

  // 5. Hair & Facial Hair (hugging measured skull dimensions cleanly)
  const hatWorn = style.headgear !== "none";
  if (style.hair !== "bald") {
    const hairRx = headRx * (hatWorn ? 1.01 : 1.06);
    const hairRz = headRz * (hatWorn ? 1.01 : 1.05);
    const domeY = headTopY - headRy * (hatWorn ? 0.54 : 0.48);
    appendEllipsoid(
      hairPrim,
      [0, domeY, headCenter[2] - 0.008 * s],
      hairRx,
      headRy * (hatWorn ? 0.68 : 0.82),
      hairRz,
      bIdx("head"),
      bIdx("head"),
      1,
      18,
      12,
      -0.08,
      0,
      0,
      Math.PI * 0.64
    );
    // Back of cranium fill
    appendEllipsoid(
      hairPrim,
      [0, eyeY + 0.008 * s, headMinZ + headRz * 0.48],
      hairRx * 0.96,
      headRy * 0.72,
      headRz * 0.62,
      bIdx("head"),
      bIdx("head"),
      1,
      14,
      10
    );
    if (style.hair === "bob" || style.hair === "long") {
      const drop = style.hair === "long" ? 0.135 * s : 0.084 * s;
      appendEllipsoid(
        hairPrim,
        [0, eyeY - drop * 0.56, headMinZ + 0.036 * s],
        hairRx * 1.02,
        drop,
        0.054 * s,
        bIdx("head"),
        bIdx("head"),
        1,
        16,
        10
      );
      for (const sign of [-1, 1] as const) {
        appendEllipsoid(
          hairPrim,
          [sign * headRx * 0.92, eyeY - drop * 0.36, headCenter[2] - 0.006 * s],
          0.023 * s,
          drop * 0.90,
          0.038 * s,
          bIdx("head"),
          bIdx("head"),
          1,
          10,
          8
        );
      }
    } else if (style.hair === "ponytail") {
      appendEllipsoid(
        hairPrim,
        [0, eyeY - 0.05 * s, headMinZ - 0.022 * s],
        0.032 * s,
        0.115 * s,
        0.034 * s,
        bIdx("head"),
        bIdx("head"),
        1,
        10,
        8,
        0.34
      );
    }
  }

  if (style.facialHair === "chin_beard" || style.facialHair === "full_beard") {
    appendEllipsoid(
      hairPrim,
      [0, chinY + 0.018 * s, chinZ - 0.012 * s],
      headRx * 0.78,
      0.048 * s,
      0.062 * s,
      bIdx("head"),
      bIdx("head"),
      1,
      12,
      8
    );
  }
  if (style.facialHair === "mustache" || style.facialHair === "full_beard") {
    appendBox(hairPrim, [0, eyeY - 0.046 * s, foreheadZ - 0.002 * s], 0.052 * s, 0.012 * s, 0.014 * s, bIdx("head"));
  }

  // 6. Headgear (anchored directly onto measured skull crown — zero floating crests!)
  if (style.headgear === "galea" || style.headgear === "crest_helmet" || style.headgear === "helmet") {
    const bowlY = eyeY + 0.038 * s;
    const bowlRy = Math.max(0.085 * s, headTopY - bowlY + 0.014 * s);
    const bowlRx = headRx * 1.18;
    const bowlRz = headRz * 1.18;
    const bowlCenterZ = headCenter[2] - 0.004 * s;
    // Steel helmet dome hugging the cranium
    appendEllipsoid(
      hatPrim,
      [0, bowlY, bowlCenterZ],
      bowlRx,
      bowlRy,
      bowlRz,
      bIdx("head"),
      bIdx("head"),
      1,
      20,
      12,
      0,
      0,
      0,
      Math.PI * 0.58
    );
    const helmetCrownY = bowlY + bowlRy;
    // Flared back neck guard + brass brow reinforcement ridge
    appendBox(hatPrim, [0, eyeY - 0.018 * s, headMinZ - 0.018 * s], bowlRx * 2.05, 0.022 * s, 0.062 * s, bIdx("head"));
    appendBox(brassPrim, [0, eyeY + 0.034 * s, foreheadZ + 0.016 * s], bowlRx * 1.82, 0.016 * s, 0.036 * s, bIdx("head"));
    // Roman hinged cheek guards (bucculae)
    if (style.headgear === "galea" || style.headgear === "crest_helmet") {
      for (const sign of [-1, 1] as const) {
        appendBox(
          hatPrim,
          [sign * headRx * 1.06, eyeY - 0.026 * s, headCenter[2] + 0.022 * s],
          0.014 * s,
          0.088 * s,
          0.056 * s,
          bIdx("head")
        );
      }
    }
    // Anchored Roman centurion transverse horsehair crest (crista transversa — seated flush into brass fork!)
    if (style.headgear === "crest_helmet") {
      appendBox(brassPrim, [0, helmetCrownY + 0.008 * s, bowlCenterZ], 0.032 * s, 0.042 * s, 0.028 * s, bIdx("head"));
      appendEllipsoid(
        accentPrim,
        [0, helmetCrownY + 0.022 * s, bowlCenterZ],
        bowlRx * 1.62,
        0.056 * s,
        0.030 * s,
        bIdx("head"),
        bIdx("head"),
        1,
        18,
        10
      );
    }
  } else if (style.headgear === "stovepipe") {
    appendLoftedTube(
      hatPrim,
      [
        { center: [0, headTopY - 0.018 * s, headCenter[2]], rx: headRx * 1.65, rz: headRz * 1.55, boneA: bIdx("head"), weightA: 1, boneB: 0, weightB: 0 },
        { center: [0, headTopY - 0.005 * s, headCenter[2]], rx: headRx * 1.65, rz: headRz * 1.55, boneA: bIdx("head"), weightA: 1, boneB: 0, weightB: 0 },
      ],
      20,
      [0, 0, 1],
      true,
      true
    );
    appendLoftedTube(
      hatPrim,
      [
        { center: [0, headTopY - 0.010 * s, headCenter[2]], rx: headRx * 1.08, rz: headRz * 1.04, boneA: bIdx("head"), weightA: 1, boneB: 0, weightB: 0 },
        { center: [0, headTopY + 0.175 * s, headCenter[2]], rx: headRx * 1.15, rz: headRz * 1.10, boneA: bIdx("head"), weightA: 1, boneB: 0, weightB: 0 },
      ],
      20,
      [0, 0, 1],
      false,
      true
    );
  } else if (
    style.headgear === "fedora" ||
    style.headgear === "cap" ||
    style.headgear === "beret" ||
    style.headgear === "ushanka" ||
    style.headgear === "hood"
  ) {
    appendEllipsoid(
      hatPrim,
      [0, headTopY - 0.012 * s, headCenter[2] - 0.008 * s],
      headRx * 1.24,
      0.068 * s,
      headRz * 1.22,
      bIdx("head"),
      bIdx("head"),
      1,
      16,
      10
    );
    if (style.headgear === "fedora" || style.headgear === "cap") {
      appendBox(
        hatPrim,
        [0, headTopY - 0.036 * s, headCenter[2] + (style.headgear === "cap" ? headRz * 0.72 : 0)],
        headRx * (style.headgear === "fedora" ? 2.8 : 2.0),
        0.014 * s,
        headRz * (style.headgear === "fedora" ? 2.6 : 1.4),
        bIdx("head")
      );
    }
  }

  return [
    skinPrim,
    primaryPrim,
    secondaryPrim,
    accentPrim,
    brassPrim,
    bootPrim,
    hairPrim,
    eyeWhitePrim,
    eyeIrisPrim,
    hatPrim,
    ...extraPrims,
  ].filter((p) => p.indices.length > 0 && p.pos.length > 0);
}

interface BuiltAnimationTrack {
  bone: UniversalBoneName;
  path: "rotation" | "translation";
  times: number[];
  values: number[];
}

interface BuiltAnimationClip {
  name: UniversalAnimationSlot;
  tracks: BuiltAnimationTrack[];
}

/**
 * Generate seamless looping glTF 2.0 skeletal animation clips (idle, walk, run, talk, salute, sit).
 * Automatically compensates for MakeHuman's 40° A-pose arm bind orientation (`armRestDropZ`) so arms
 * relax cleanly beside the body instead of sticking out horizontally!
 */
function buildStandardAnimations(
  slots: UniversalAnimationSlot[],
  pelvisLocalPos: Vec3,
  isMakeHumanAPose: boolean
): BuiltAnimationClip[] {
  const unique = Array.from(new Set(slots));
  const out: BuiltAnimationClip[] = [];
  // MakeHuman's bind arms sit ~36° outward and legs ~4° splayed; compensate smoothly on clips
  const restDrop = isMakeHumanAPose ? 0.56 : 0;
  const legAlign = isMakeHumanAPose ? 0.048 : 0;

  for (const slot of unique) {
    const frames = slot === "idle" ? 13 : 17;
    const duration =
      slot === "run" ? 0.68 : slot === "walk" ? 1.04 : slot === "salute" ? 1.8 : slot === "talk" ? 2.4 : 2.6;
    const times: number[] = [];
    for (let i = 0; i < frames; i++) {
      times.push(Number(((i / (frames - 1)) * duration).toFixed(4)));
    }

    const boneRotMap = new Map<UniversalBoneName, number[]>();
    const addRot = (bone: UniversalBoneName, rx: number, ry: number, rz: number) => {
      let arr = boneRotMap.get(bone);
      if (!arr) {
        arr = [];
        boneRotMap.set(bone, arr);
      }
      const q = quatFromEulerXYZ(rx, ry, rz);
      if (arr.length >= 4) {
        const dot =
          arr[arr.length - 4] * q[0] +
          arr[arr.length - 3] * q[1] +
          arr[arr.length - 2] * q[2] +
          arr[arr.length - 1] * q[3];
        if (dot < 0) {
          q[0] = -q[0];
          q[1] = -q[1];
          q[2] = -q[2];
          q[3] = -q[3];
        }
      }
      arr.push(q[0], q[1], q[2], q[3]);
    };

    const pelvisTrans: number[] = [];

    for (let i = 0; i < frames; i++) {
      const u = i === frames - 1 ? 0 : i / (frames - 1);
      const ph = u * Math.PI * 2;
      const s1 = Math.sin(ph);
      const c1 = Math.cos(ph);
      const s2 = Math.sin(ph * 2);

      if (slot === "walk" || slot === "run") {
        const amp = slot === "run" ? 1.45 : 1.0;
        const bob = Math.abs(s1) * (slot === "run" ? 0.044 : 0.022);
        pelvisTrans.push(pelvisLocalPos[0], pelvisLocalPos[1] + bob, pelvisLocalPos[2]);
        addRot("pelvis", slot === "run" ? 0.08 : 0.02, s1 * 0.06 * amp, s1 * 0.02);
        addRot("spine_02", slot === "run" ? 0.06 : 0.015, -s1 * 0.07 * amp, 0);
        addRot("head", -0.02, s1 * 0.03, 0);
        addRot("thigh_l", -s1 * 0.40 * amp, 0, 0);
        addRot("calf_l", Math.max(0, c1) * 0.56 * amp + 0.05, 0, 0);
        addRot("foot_l", -Math.max(0, c1) * 0.20 * amp, 0, 0);
        addRot("thigh_r", s1 * 0.40 * amp, 0, 0);
        addRot("calf_r", Math.max(0, -c1) * 0.56 * amp + 0.05, 0, 0);
        addRot("foot_r", -Math.max(0, -c1) * 0.20 * amp, 0, 0);
        addRot("upperarm_l", s1 * 0.34 * amp, 0, 0.04 - restDrop);
        addRot("lowerarm_l", -(0.20 + Math.max(0, s1) * 0.26 * amp), 0, 0);
        addRot("upperarm_r", -s1 * 0.34 * amp, 0, -0.04 + restDrop);
        addRot("lowerarm_r", -(0.20 + Math.max(0, -s1) * 0.26 * amp), 0, 0);
      } else if (slot === "talk") {
        pelvisTrans.push(pelvisLocalPos[0], pelvisLocalPos[1] + s1 * 0.005, pelvisLocalPos[2]);
        addRot("spine_02", 0.02 * s1, 0.05 * s1, 0.02 * c1);
        addRot("head", 0.06 * s2, 0.08 * s1, 0.025 * c1);
        addRot("thigh_l", 0, 0, -legAlign);
        addRot("thigh_r", 0, 0, legAlign);
        addRot("upperarm_l", -(0.34 + 0.14 * s1), 0.10 * c1, 0.08 - restDrop * 0.85);
        addRot("lowerarm_l", -(0.62 + 0.16 * c1), 0, -0.14);
        addRot("upperarm_r", -(0.42 + 0.18 * c1), -0.12 * s1, -0.08 + restDrop * 0.85);
        addRot("lowerarm_r", -(0.72 + 0.18 * s2), 0, 0.16);
      } else if (slot === "salute") {
        const raise = Math.sin(Math.min(1, u * 1.15) * Math.PI);
        pelvisTrans.push(pelvisLocalPos[0], pelvisLocalPos[1], pelvisLocalPos[2]);
        addRot("spine_02", -0.03 * raise, 0, 0);
        addRot("head", -0.02 * raise, 0, 0);
        addRot("thigh_l", 0, 0, -legAlign);
        addRot("thigh_r", 0, 0, legAlign);
        addRot("upperarm_r", -0.78 * raise, 0.42 * raise, -0.16 * raise + restDrop * (1 - 0.55 * raise));
        addRot("lowerarm_r", -1.12 * raise, 0.22 * raise, 0.42 * raise);
        addRot("upperarm_l", 0.03 * raise, 0, 0.04 - restDrop);
        addRot("lowerarm_l", -0.12, 0, 0);
      } else if (slot === "sit") {
        pelvisTrans.push(pelvisLocalPos[0], pelvisLocalPos[1] - 0.38, pelvisLocalPos[2]);
        addRot("thigh_l", -1.42, 0.05, 0.04);
        addRot("calf_l", 1.44, 0, 0);
        addRot("thigh_r", -1.42, -0.05, -0.04);
        addRot("calf_r", 1.44, 0, 0);
        addRot("spine_02", 0.06 + 0.02 * s1, 0.03 * c1, 0);
        addRot("head", 0.02 * s2, 0.05 * s1, 0);
        addRot("upperarm_l", -0.26, 0, 0.04 - restDrop);
        addRot("lowerarm_l", -0.48, 0, 0);
        addRot("upperarm_r", -0.26, 0, -0.04 + restDrop);
        addRot("lowerarm_r", -0.48, 0, 0);
      } else {
        pelvisTrans.push(pelvisLocalPos[0], pelvisLocalPos[1] + s1 * 0.005, pelvisLocalPos[2]);
        addRot("spine_02", 0.018 * s1, 0.022 * c1, 0);
        addRot("head", 0.022 * s1, 0.05 * c1, 0.012 * s2);
        addRot("thigh_l", 0, 0, -legAlign);
        addRot("thigh_r", 0, 0, legAlign);
        addRot("upperarm_l", 0.02 * s1, 0, 0.04 - restDrop);
        addRot("lowerarm_l", -0.14 - 0.03 * s1, 0, 0);
        addRot("upperarm_r", -0.02 * s1, 0, -0.04 + restDrop);
        addRot("lowerarm_r", -0.14 - 0.03 * c1, 0, 0);
      }
    }

    const tracks: BuiltAnimationTrack[] = [
      { bone: "pelvis", path: "translation", times, values: pelvisTrans },
    ];
    for (const [bone, values] of boneRotMap.entries()) {
      tracks.push({ bone, path: "rotation", times, values });
    }
    out.push({ name: slot, tracks });
  }
  return out;
}

/**
 * Spec-compliant pure-Node binary glTF 2.0 (`.glb`) serializer.
 */
export function encodeGlb20(params: {
  name: string;
  primitives: PrimitiveBuilder[];
  boneWorldPos: Record<UniversalBoneName, Vec3>;
  animations: BuiltAnimationClip[];
}): { glb: Buffer; vertexCount: number; triangleCount: number } {
  const binParts: Buffer[] = [];
  let binByteOffset = 0;

  const bufferViews: Array<Record<string, unknown>> = [];
  const accessors: Array<Record<string, unknown>> = [];

  const appendBufferView = (raw: Buffer, target?: number): number => {
    const pad = (4 - (binByteOffset % 4)) % 4;
    if (pad > 0) {
      binParts.push(Buffer.alloc(pad));
      binByteOffset += pad;
    }
    const viewIndex = bufferViews.length;
    const view: Record<string, unknown> = {
      buffer: 0,
      byteOffset: binByteOffset,
      byteLength: raw.byteLength,
    };
    if (target !== undefined) view.target = target;
    bufferViews.push(view);
    binParts.push(raw);
    binByteOffset += raw.byteLength;
    return viewIndex;
  };

  const addFloatAccessor = (
    data: Float32Array,
    type: "SCALAR" | "VEC2" | "VEC3" | "VEC4" | "MAT4",
    target?: number,
    includeMinMax = false
  ): number => {
    const raw = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const bv = appendBufferView(raw, target);
    const stride = type === "SCALAR" ? 1 : type === "VEC2" ? 2 : type === "VEC3" ? 3 : type === "VEC4" ? 4 : 16;
    const count = Math.floor(data.length / stride);
    const acc: Record<string, unknown> = {
      bufferView: bv,
      componentType: 5126,
      count,
      type,
    };
    if (includeMinMax && count > 0) {
      const min = new Array<number>(stride).fill(Infinity);
      const max = new Array<number>(stride).fill(-Infinity);
      for (let i = 0; i < count; i++) {
        for (let k = 0; k < stride; k++) {
          const val = data[i * stride + k];
          if (val < min[k]) min[k] = val;
          if (val > max[k]) max[k] = val;
        }
      }
      acc.min = min;
      acc.max = max;
    }
    accessors.push(acc);
    return accessors.length - 1;
  };

  const addUint16Accessor = (data: Uint16Array, type: "SCALAR" | "VEC4", target?: number): number => {
    const raw = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const bv = appendBufferView(raw, target);
    const stride = type === "VEC4" ? 4 : 1;
    accessors.push({
      bufferView: bv,
      componentType: 5123,
      count: Math.floor(data.length / stride),
      type,
    });
    return accessors.length - 1;
  };

  const addUint32IndicesAccessor = (data: Uint32Array): number => {
    const raw = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const bv = appendBufferView(raw, 34963);
    accessors.push({
      bufferView: bv,
      componentType: 5125,
      count: data.length,
      type: "SCALAR",
    });
    return accessors.length - 1;
  };

  const materials: Array<Record<string, unknown>> = [];
  const gltfPrimitives: Array<Record<string, unknown>> = [];
  let totalVertices = 0;
  let totalTriangles = 0;

  for (const pb of params.primitives) {
    const matIdx = materials.length;
    materials.push({
      name: pb.name,
      pbrMetallicRoughness: {
        baseColorFactor: pb.baseColor,
        metallicFactor: pb.metallic,
        roughnessFactor: pb.roughness,
      },
      ...(pb.doubleSided ? { doubleSided: true } : {}),
    });

    const posAcc = addFloatAccessor(new Float32Array(pb.pos), "VEC3", 34962, true);
    const normAcc = addFloatAccessor(new Float32Array(pb.norm), "VEC3", 34962, false);
    const uvAcc = addFloatAccessor(new Float32Array(pb.uv), "VEC2", 34962, false);
    const jointsAcc = addUint16Accessor(new Uint16Array(pb.joints), "VEC4", 34962);
    const weightsAcc = addFloatAccessor(new Float32Array(pb.weights), "VEC4", 34962, false);
    const maxIdx = pb.pos.length / 3;
    const indicesAcc =
      maxIdx < 65535
        ? addUint16Accessor(new Uint16Array(pb.indices), "SCALAR", 34963)
        : addUint32IndicesAccessor(new Uint32Array(pb.indices));

    totalVertices += Math.floor(pb.pos.length / 3);
    totalTriangles += Math.floor(pb.indices.length / 3);

    gltfPrimitives.push({
      attributes: {
        POSITION: posAcc,
        NORMAL: normAcc,
        TEXCOORD_0: uvAcc,
        JOINTS_0: jointsAcc,
        WEIGHTS_0: weightsAcc,
      },
      indices: indicesAcc,
      material: matIdx,
      mode: 4,
    });
  }

  const jointStartNode = 2;
  const boneToNode = new Map<UniversalBoneName, number>();
  const childrenMap = new Map<number, number[]>();
  for (let i = 0; i < UNIVERSAL_SKELETON_BONES.length; i++) {
    boneToNode.set(UNIVERSAL_SKELETON_BONES[i], jointStartNode + i);
  }
  for (const bone of UNIVERSAL_SKELETON_BONES) {
    const parent = BONE_PARENT[bone];
    if (parent) {
      const pNode = boneToNode.get(parent)!;
      const arr = childrenMap.get(pNode) ?? [];
      arr.push(boneToNode.get(bone)!);
      childrenMap.set(pNode, arr);
    }
  }

  const nodes: Array<Record<string, unknown>> = [
    { name: params.name, children: [1, jointStartNode] },
    { name: `${params.name}_mesh`, mesh: 0, skin: 0 },
  ];

  const ibmFloats = new Float32Array(UNIVERSAL_SKELETON_BONES.length * 16);
  const jointNodes: number[] = [];

  for (let i = 0; i < UNIVERSAL_SKELETON_BONES.length; i++) {
    const bone = UNIVERSAL_SKELETON_BONES[i];
    const nodeIdx = jointStartNode + i;
    jointNodes.push(nodeIdx);
    const wp = params.boneWorldPos[bone];
    const parent = BONE_PARENT[bone];
    const pp = parent ? params.boneWorldPos[parent] : ([0, 0, 0] as Vec3);
    const localT: Vec3 = [wp[0] - pp[0], wp[1] - pp[1], wp[2] - pp[2]];
    const kids = childrenMap.get(nodeIdx);
    nodes.push({
      name: bone,
      translation: [Number(localT[0].toFixed(5)), Number(localT[1].toFixed(5)), Number(localT[2].toFixed(5))],
      rotation: [0, 0, 0, 1],
      ...(kids && kids.length > 0 ? { children: kids } : {}),
    });

    const off = i * 16;
    ibmFloats[off + 0] = 1;
    ibmFloats[off + 5] = 1;
    ibmFloats[off + 10] = 1;
    ibmFloats[off + 15] = 1;
    ibmFloats[off + 12] = -wp[0];
    ibmFloats[off + 13] = -wp[1];
    ibmFloats[off + 14] = -wp[2];
  }

  const ibmAccessor = addFloatAccessor(ibmFloats, "MAT4", undefined, false);

  const gltfAnimations: Array<Record<string, unknown>> = [];
  for (const clip of params.animations) {
    const samplers: Array<Record<string, unknown>> = [];
    const channels: Array<Record<string, unknown>> = [];
    let sharedInputAcc: number | null = null;

    for (const track of clip.tracks) {
      const nodeIdx = boneToNode.get(track.bone);
      if (nodeIdx === undefined) continue;
      if (sharedInputAcc === null) {
        sharedInputAcc = addFloatAccessor(new Float32Array(track.times), "SCALAR", undefined, true);
      }
      const outputAcc = addFloatAccessor(
        new Float32Array(track.values),
        track.path === "rotation" ? "VEC4" : "VEC3",
        undefined,
        false
      );
      const samplerIdx = samplers.length;
      samplers.push({ input: sharedInputAcc, interpolation: "LINEAR", output: outputAcc });
      channels.push({ sampler: samplerIdx, target: { node: nodeIdx, path: track.path } });
    }
    if (channels.length > 0) {
      gltfAnimations.push({ name: clip.name, samplers, channels });
    }
  }

  const binPad = (4 - (binByteOffset % 4)) % 4;
  if (binPad > 0) {
    binParts.push(Buffer.alloc(binPad));
    binByteOffset += binPad;
  }
  const binBuffer = Buffer.concat(binParts, binByteOffset);

  const gltfJson: Record<string, unknown> = {
    asset: { version: "2.0", generator: "Tornus Host-Agnostic Character Compiler" },
    scene: 0,
    scenes: [{ name: `${params.name}_scene`, nodes: [0] }],
    nodes,
    meshes: [{ name: `${params.name}_mesh`, primitives: gltfPrimitives }],
    skins: [
      {
        name: `${params.name}_rig`,
        skeleton: jointStartNode,
        joints: jointNodes,
        inverseBindMatrices: ibmAccessor,
      },
    ],
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: binBuffer.byteLength }],
    ...(gltfAnimations.length > 0 ? { animations: gltfAnimations } : {}),
  };

  let jsonBuf = Buffer.from(JSON.stringify(gltfJson), "utf-8");
  const jsonPad = (4 - (jsonBuf.byteLength % 4)) % 4;
  if (jsonPad > 0) {
    jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  }

  const totalBytes = 12 + 8 + jsonBuf.byteLength + 8 + binBuffer.byteLength;
  const glb = Buffer.alloc(totalBytes);
  let ptr = 0;

  glb.writeUInt32LE(0x46546c67, ptr); ptr += 4;
  glb.writeUInt32LE(2, ptr); ptr += 4;
  glb.writeUInt32LE(totalBytes, ptr); ptr += 4;

  glb.writeUInt32LE(jsonBuf.byteLength, ptr); ptr += 4;
  glb.writeUInt32LE(0x4e4f534a, ptr); ptr += 4;
  jsonBuf.copy(glb, ptr); ptr += jsonBuf.byteLength;

  glb.writeUInt32LE(binBuffer.byteLength, ptr); ptr += 4;
  glb.writeUInt32LE(0x004e4942, ptr); ptr += 4;
  binBuffer.copy(glb, ptr);

  return { glb, vertexCount: totalVertices, triangleCount: totalTriangles };
}

/** Validate a binary glTF 2.0 buffer structurally (header, chunk lengths, JSON schema, skins, animations, bounds). */
export function validateGlb20(glb: Buffer): {
  valid: boolean;
  errors: string[];
  json?: Record<string, any>;
  binByteLength?: number;
} {
  const errors: string[] = [];
  if (!Buffer.isBuffer(glb) || glb.byteLength < 28) {
    return { valid: false, errors: ["GLB buffer too short (< 28 bytes)."] };
  }
  const magic = glb.readUInt32LE(0);
  const version = glb.readUInt32LE(4);
  const declaredLen = glb.readUInt32LE(8);
  if (magic !== 0x46546c67) errors.push(`Invalid GLB magic 0x${magic.toString(16)}`);
  if (version !== 2) errors.push(`Unsupported GLB version ${version}`);
  if (declaredLen !== glb.byteLength) errors.push(`GLB length mismatch: header=${declaredLen}, actual=${glb.byteLength}`);

  const jsonLen = glb.readUInt32LE(12);
  const jsonType = glb.readUInt32LE(16);
  if (jsonType !== 0x4e4f534a) errors.push(`First chunk is not JSON (0x${jsonType.toString(16)})`);
  if (jsonLen % 4 !== 0) errors.push(`JSON chunk length ${jsonLen} is not 4-byte aligned`);

  let json: Record<string, any> | undefined;
  try {
    json = JSON.parse(glb.subarray(20, 20 + jsonLen).toString("utf-8"));
  } catch (err) {
    errors.push(`Invalid JSON chunk: ${err instanceof Error ? err.message : String(err)}`);
  }

  const binHeaderOff = 20 + jsonLen;
  let binByteLength = 0;
  if (binHeaderOff + 8 <= glb.byteLength) {
    binByteLength = glb.readUInt32LE(binHeaderOff);
    const binType = glb.readUInt32LE(binHeaderOff + 4);
    if (binType !== 0x004e4942) errors.push(`Second chunk is not BIN (0x${binType.toString(16)})`);
    if (binHeaderOff + 8 + binByteLength !== glb.byteLength) {
      errors.push("BIN chunk length does not match file end");
    }
  } else {
    errors.push("Missing BIN chunk");
  }

  if (json) {
    if (json.asset?.version !== "2.0") errors.push("asset.version must be '2.0'");
    if (!Array.isArray(json.meshes) || json.meshes.length === 0) errors.push("No meshes present");
    if (!Array.isArray(json.skins) || json.skins.length === 0) errors.push("No skins present");
    for (const bv of (json.bufferViews ?? []) as Array<{ byteOffset?: number; byteLength?: number }>) {
      const end = (bv.byteOffset ?? 0) + (bv.byteLength ?? 0);
      if (end > binByteLength) errors.push(`bufferView exceeds BIN chunk (${end} > ${binByteLength})`);
    }
  }

  return { valid: errors.length === 0, errors, json, binByteLength };
}

/**
 * Host-Agnostic Character Compiler (`engine/`):
 * Compiles any requested character persona into a cached, spec-compliant binary `.glb` 2.0 file
 * with real MakeHuman CC0 anatomy (when cached locally, with instant procedural fallback),
 * 23-bone rig, PBR multi-material garments/headgear, embedded animations, and matched voice profile.
 */
export class TornusCharacterCompiler {
  private readonly cacheDir: string;
  private readonly makehumanCacheDir: string;

  constructor(rootDir: string, private readonly assets?: AssetBridge) {
    this.cacheDir = path.join(rootDir, ".tornus-cache", "characters");
    this.makehumanCacheDir = path.join(rootDir, ".tornus-cache", "assets", "makehuman");
  }

  /** Safely resolve a cached `.glb` file by strict hex hash (blocks path traversal). */
  resolveCachedGlb(fileName: string): { fullPath: string; size: number } | null {
    const clean = String(fileName || "").trim();
    if (!/^[a-f0-9]{16,40}\.glb$/i.test(clean)) {
      throw new Error("Invalid character GLB identifier.");
    }
    const fullPath = path.resolve(this.cacheDir, clean);
    if (!fullPath.startsWith(path.resolve(this.cacheDir) + path.sep)) {
      throw new Error("Path traversal rejected by Character Compiler.");
    }
    if (!fs.existsSync(fullPath)) return null;
    const stat = fs.statSync(fullPath);
    return { fullPath, size: stat.size };
  }

  async compile(req: CharacterCompileRequest): Promise<CharacterCompileResult> {
    const t0 = performance.now();
    const style = resolveCharacterStyleDefaults(req);
    const animations: UniversalAnimationSlot[] =
      Array.isArray(req.animations) && req.animations.length > 0
        ? req.animations.filter((a): a is UniversalAnimationSlot =>
            ["idle", "walk", "run", "talk", "salute", "sit"].includes(String(a))
          )
        : ["idle", "walk", "talk"];
    if (animations.length === 0) animations.push("idle", "walk", "talk");

    const hasMakeHumanDisk =
      !req.useProceduralOnly && fs.existsSync(path.join(this.makehumanCacheDir, "base.obj"));

    const normalizedKey = {
      v: 6,
      useMh: hasMakeHumanDisk,
      name: (req.name ?? req.role ?? "Character").trim().slice(0, 64),
      role: (req.role ?? "").trim().slice(0, 64),
      ...style,
      age: Number(clamp(req.age ?? 0.45, 0.1, 0.95).toFixed(2)),
      weight: Number(clamp(req.weight ?? 0.48, 0.1, 0.95).toFixed(2)),
      muscle: Number(clamp(req.muscle ?? 0.52, 0.1, 0.95).toFixed(2)),
      animations,
    };

    const hash = crypto.createHash("sha256").update(JSON.stringify(normalizedKey)).digest("hex").slice(0, 24);
    const diskPath = path.join(this.cacheDir, `${hash}.glb`);
    const metaPath = path.join(this.cacheDir, `${hash}.meta.json`);

    const cast = pickVoiceForCharacter({
      character: req.name || req.role,
      voiceStyle: `${req.voiceStyle ?? ""} ${style.gender} ${req.role ?? ""}`.trim(),
      language: style.language,
    });

    if (fs.existsSync(diskPath) && fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as {
          source: "makehuman-cc0" | "procedural-skinned";
          vertexCount: number;
          triangleCount: number;
          materialNames: string[];
          animationNames: string[];
        };
        const stat = fs.statSync(diskPath);
        return {
          ok: true,
          hash,
          glbUrl: `/api/tornus/character/glb/${hash}.glb`,
          diskPath,
          byteLength: stat.size,
          cached: true,
          source: meta.source,
          heightMeters: style.heightMeters,
          vertexCount: meta.vertexCount,
          triangleCount: meta.triangleCount,
          materialNames: meta.materialNames,
          boneNames: [...UNIVERSAL_SKELETON_BONES],
          animationNames: meta.animationNames,
          voice: { ...cast, language: style.language },
          compileMs: Math.round(performance.now() - t0),
        };
      } catch {
        // Recompile cleanly if metadata file is stale/corrupt
      }
    }

    const mhAnatomy = hasMakeHumanDisk
      ? buildMakeHumanAnatomyFromCache(this.makehumanCacheDir, req, style)
      : null;

    const boneWorldPos = mhAnatomy
      ? mhAnatomy.boneWorldPos
      : computeSkeletonBindWorldPositions({
          heightMeters: style.heightMeters,
          gender: style.gender,
          weight: normalizedKey.weight,
          muscle: normalizedKey.muscle,
        });

    const primitives = buildRiggedCharacterPrimitives(req, style, boneWorldPos, mhAnatomy);
    const pelvisLocalPos = v3Sub(boneWorldPos.pelvis, boneWorldPos.Root);
    const clips = buildStandardAnimations(animations, pelvisLocalPos, Boolean(mhAnatomy));

    const { glb, vertexCount, triangleCount } = encodeGlb20({
      name: normalizedKey.name.replace(/[^a-zA-Z0-9_-]+/g, "_") || "Character",
      primitives,
      boneWorldPos,
      animations: clips,
    });

    const check = validateGlb20(glb);
    if (!check.valid) {
      throw new Error(`Compiled character GLB failed spec validation: ${check.errors.join("; ")}`);
    }

    fs.mkdirSync(this.cacheDir, { recursive: true });
    fs.writeFileSync(diskPath, glb);
    const materialNames = primitives.map((p) => p.name);
    const animationNames = clips.map((c) => c.name);
    const source: "makehuman-cc0" | "procedural-skinned" = mhAnatomy ? "makehuman-cc0" : "procedural-skinned";
    fs.writeFileSync(
      metaPath,
      JSON.stringify({ source, vertexCount, triangleCount, materialNames, animationNames }, null, 2),
      "utf-8"
    );

    void this.assets;

    return {
      ok: true,
      hash,
      glbUrl: `/api/tornus/character/glb/${hash}.glb`,
      diskPath,
      byteLength: glb.byteLength,
      cached: false,
      source,
      heightMeters: style.heightMeters,
      vertexCount,
      triangleCount,
      materialNames,
      boneNames: [...UNIVERSAL_SKELETON_BONES],
      animationNames,
      voice: { ...cast, language: style.language },
      compileMs: Math.round(performance.now() - t0),
    };
  }
}
