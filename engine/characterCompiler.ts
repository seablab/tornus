import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { AssetBridge, ResolvedMakeHumanCommunityAsset } from "./assetBridge";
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
  /** Optional MakeHuman Community CC0 asset IDs (`.mhclo`/`.obj` clothes, hair, boots, or skin) to fit onto the morphed body. */
  communityAssetIds?: string[];
  /** Disable automatic online Tier-2 MakeHuman Community CC0 skin/hair/garment downloads (offline/deterministic mode). */
  offlineOnly?: boolean;
  /** Optional language tag (e.g. "en-us", "la", "la-eccl", "it", "es", "fr", "cy") for voice casting. */
  language?: string;
  voiceStyle?: string;
  /** Embedded glTF 2.0 animation clips (defaults to ["idle", "walk", "talk"]). */
  animations?: UniversalAnimationSlot[];
  /** Skip MakeHuman CC0 geometry and compile purely from the fast procedural skinned rig. */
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
  embeddedTextures: number;
  fittedCommunityAssets: string[];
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
  alphaMode?: "OPAQUE" | "MASK" | "BLEND";
  alphaCutoff?: number;
  /** Optional embedded PNG/JPEG albedo texture bytes baked straight into the GLB BIN chunk! */
  baseColorPng?: Buffer;
  /** Optional embedded PNG normal map bytes baked straight into the GLB BIN chunk! */
  normalPng?: Buffer;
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

function hexToRgb255(input: string | undefined, fallbackHex: string): [number, number, number] {
  const raw = (input || fallbackHex).trim().replace(/^#/, "");
  let hex = raw;
  if (/^[0-9a-f]{3}$/i.test(hex)) {
    hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  }
  if (!/^[0-9a-f]{6}$/i.test(hex)) {
    hex = fallbackHex.replace(/^#/, "");
  }
  const n = parseInt(hex, 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function parseHexColor(input: string | undefined, fallbackHex: string): [number, number, number, number] {
  const [r8, g8, b8] = hexToRgb255(input, fallbackHex);
  const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return [
    Number(srgbToLinear(r8 / 255).toFixed(4)),
    Number(srgbToLinear(g8 / 255).toFixed(4)),
    Number(srgbToLinear(b8 / 255).toFixed(4)),
    1,
  ];
}

/* ============================================================================
 * Pure-Node Seamless PBR PNG Generator (woven cloth, brushed steel, leather)
 * Zero external image libraries — produces ~2–4 KB PNGs embedded in GLB BIN!
 * ============================================================================ */

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

export function encodeRgbaToPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function hash2d(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Generate a seamless 128×128 tactile PBR surface PNG (fabric twill, brushed lorica steel, grained leather). */
function generateSurfaceTexturePng(
  kind: "wool" | "linen" | "armor_steel" | "leather" | "brass",
  hexColor: string
): Buffer {
  const size = 128;
  const [br, bg, bb] = hexToRgb255(hexColor, "#606060");
  const rgba = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let mod = 1.0;
      if (kind === "wool" || kind === "linen") {
        // Twill diagonal weave + organic thread micro-variation
        const warp = Math.sin((x + y * (kind === "wool" ? 0.5 : 0)) * (Math.PI * 2 / 4)) * 0.055;
        const weft = Math.sin(y * (Math.PI * 2 / 4)) * 0.045;
        const fold = Math.sin((y / size) * Math.PI * 4) * 0.035 + Math.cos((x / size) * Math.PI * 2) * 0.025;
        const grain = (hash2d(x, y, 17) - 0.5) * 0.06;
        mod = 1.0 + warp + weft + fold + grain;
      } else if (kind === "armor_steel" || kind === "brass") {
        // Brushed hammered horizontal armor bands + subtle dark overlap seams!
        const bandPhase = (y % 26) / 26;
        const seamDark = bandPhase < 0.08 ? -0.26 : bandPhase > 0.92 ? 0.10 : 0;
        const brush = (hash2d(x >> 2, y, 41) - 0.5) * 0.09 + Math.sin(x * 0.14) * 0.03;
        const hammer = (hash2d(x >> 3, y >> 3, 99) - 0.5) * 0.07;
        mod = 1.0 + seamDark + brush + hammer;
      } else if (kind === "leather") {
        const pebble = (hash2d(x >> 1, y >> 1, 73) - 0.5) * 0.12;
        const crease = Math.sin((x * 0.08 + y * 0.05)) * 0.04;
        mod = 1.0 + pebble + crease;
      }
      const off = (y * size + x) * 4;
      rgba[off] = clamp(Math.round(br * mod), 0, 255);
      rgba[off + 1] = clamp(Math.round(bg * mod), 0, 255);
      rgba[off + 2] = clamp(Math.round(bb * mod), 0, 255);
      rgba[off + 3] = 255;
    }
  }
  return encodeRgbaToPng(size, size, rgba);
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
  doubleSided = false,
  baseColorPng?: Buffer
): PrimitiveBuilder {
  return {
    name,
    baseColor,
    metallic,
    roughness,
    doubleSided,
    ...(baseColorPng ? { baseColorPng } : {}),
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

/** Recompute welded smooth normals for any indexed PrimitiveBuilder cleanly. */
function recomputeSmoothNormals(pb: PrimitiveBuilder): void {
  const vCount = Math.floor(pb.pos.length / 3);
  const acc = new Float32Array(vCount * 3);
  for (let i = 0; i + 2 < pb.indices.length; i += 3) {
    const i0 = pb.indices[i];
    const i1 = pb.indices[i + 1];
    const i2 = pb.indices[i + 2];
    const ax = pb.pos[i1 * 3] - pb.pos[i0 * 3];
    const ay = pb.pos[i1 * 3 + 1] - pb.pos[i0 * 3 + 1];
    const az = pb.pos[i1 * 3 + 2] - pb.pos[i0 * 3 + 2];
    const bx = pb.pos[i2 * 3] - pb.pos[i0 * 3];
    const by = pb.pos[i2 * 3 + 1] - pb.pos[i0 * 3 + 1];
    const bz = pb.pos[i2 * 3 + 2] - pb.pos[i0 * 3 + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    for (const vi of [i0, i1, i2]) {
      acc[vi * 3] += nx;
      acc[vi * 3 + 1] += ny;
      acc[vi * 3 + 2] += nz;
    }
  }
  for (let v = 0; v < vCount; v++) {
    const l = Math.hypot(acc[v * 3], acc[v * 3 + 1], acc[v * 3 + 2]) || 1;
    pb.norm[v * 3] = acc[v * 3] / l;
    pb.norm[v * 3 + 1] = acc[v * 3 + 1] / l;
    pb.norm[v * 3 + 2] = acc[v * 3 + 2] / l;
  }
}

/** Append a smooth UV ellipsoid anchored to one or two bones (eyes, helmet domes, hair, procedural fallback). */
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
  thighSplit?: { mix: number; pelvisIdx: number; thighLIdx: number; thighRIdx: number };
}

/** Lofted tube helper (used for hats, belts, greaves, cloaks, and offline procedural fallback ONLY — never for MakeHuman torsos!). */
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

function appendBox(pb: PrimitiveBuilder, center: Vec3, sx: number, sy: number, sz: number, boneIdx: number): void {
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
 * Pure-Node MakeHuman CC0 1.0 Loader, Conformal Body Shell Extractor,
 * & Real Artist-Sculpted `.mhclo` + `.obj` Barycentric Garment Fitter!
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

interface TargetDelta {
  index: number;
  dx: number;
  dy: number;
  dz: number;
}

const parsedMakeHumanCache = new Map<string, ParsedMakeHumanBase>();
const parsedTargetCache = new Map<string, TargetDelta[]>();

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
            // Flip V for glTF 2.0 top-left image origin!
            outUvs.push(rawUvs[ti * 2], 1 - rawUvs[ti * 2 + 1]);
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

interface MorphedMakeHumanBody {
  base: ParsedMakeHumanBase;
  vertsMeters: Float32Array;
  smoothNorm: Float32Array;
  origJoints: Uint16Array;
  origWeights: Float32Array;
  vertBoneWeight: (v: number, boneIdx: number) => number;
  boneWorldPos: Record<UniversalBoneName, Vec3>;
  sH: number;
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

function buildMorphedMakeHumanBody(
  makehumanDir: string,
  req: CharacterCompileRequest,
  style: ReturnType<typeof resolveCharacterStyleDefaults>
): MorphedMakeHumanBody | null {
  const base = loadCachedMakeHumanBase(makehumanDir);
  if (!base) return null;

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
      const yShift = -minY * scale;
      resolved = [dp[0] * scale, dp[2] * scale + yShift, -dp[1] * scale];
    }
    if (resolved) boneWorldPos[bone] = resolved;
  }

  const boneNameToIdx = new Map<string, number>();
  UNIVERSAL_SKELETON_BONES.forEach((b, idx) => boneNameToIdx.set(b, idx));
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
      origJoints[v * 4 + k] = top4[k][0];
      origWeights[v * 4 + k] = top4[k][1] / sum;
    }
  }

  const vertBoneWeight = (v: number, boneIdx: number): number => {
    let w = 0;
    const off = v * 4;
    for (let k = 0; k < 4; k++) {
      if (origJoints[off + k] === boneIdx) w += origWeights[off + k];
    }
    return w;
  };

  // Welded smooth vertex normals across the entire anatomical MakeHuman body mesh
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

  const lEyeExact = meanMhVertexPos(vertsMeters, expandMhVertexRanges(base.vgroupsJson["helper-l-eye"]));
  const rEyeExact = meanMhVertexPos(vertsMeters, expandMhVertexRanges(base.vgroupsJson["helper-r-eye"]));
  const leftEye: Vec3 = lEyeExact ?? [0.032 * sH, headW[1] + 0.033 * sH, headW[2] + 0.112 * sH];
  const rightEye: Vec3 = rEyeExact ?? [-0.032 * sH, headW[1] + 0.033 * sH, headW[2] + 0.112 * sH];
  const eyeY = (leftEye[1] + rightEye[1]) * 0.5;

  return {
    base,
    vertsMeters,
    smoothNorm,
    origJoints,
    origWeights,
    vertBoneWeight,
    boneWorldPos,
    sH,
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

/**
 * Extract an anatomically fitted garment shell DIRECTLY from MakeHuman's 13.4k sculpted body mesh!
 * Displaces vertices along smooth anatomical normals and applies Laplacian cloth relaxation so
 * shoulders, collarbones, ribcage, waist, hips, sleeves, and trousers follow REAL human anatomy
 * — completely eliminating pinched math tubes and bolted-on shoulder spheres!
 */
function extractConformalBodyShell(
  body: MorphedMakeHumanBody,
  opts: {
    name: string;
    baseColor: [number, number, number, number];
    metallic: number;
    roughness: number;
    baseColorPng?: Buffer;
    doubleSided?: boolean;
    thicknessMeters: number;
    relaxPasses?: number;
    uvScale?: number;
    /** Optional skirt/coat hem flare factor below a given Y threshold (smooth anatomical drape!). */
    hemFlare?: { startY: number; strength: number };
    /** Snap bottom boundary vertices onto a crisp horizontal hem plane so edges never look sawtoothed! */
    snapBottomHemY?: number;
    /** Optional set to record covered body vertex indices so underlying skin can be culled cleanly! */
    coveredBodyVerts?: Set<number>;
    keepTriangle: (cx: number, cy: number, cz: number, v0: number, v1: number, v2: number) => boolean;
  }
): PrimitiveBuilder {
  const pb = makePrim(opts.name, opts.baseColor, opts.metallic, opts.roughness, opts.doubleSided ?? true, opts.baseColorPng);
  const { base, vertsMeters, smoothNorm, origJoints, origWeights } = body;
  const triCount = Math.floor(base.cornerCount / 3);
  const origToLocal = new Map<number, number>();
  const localToOrig: number[] = [];
  const uvScale = opts.uvScale ?? 3.5;

  const ensureVert = (origV: number, rawU: number, rawV: number): number => {
    const existing = origToLocal.get(origV);
    if (existing !== undefined) return existing;
    const x = vertsMeters[origV * 3];
    const y = vertsMeters[origV * 3 + 1];
    const z = vertsMeters[origV * 3 + 2];
    const nx = smoothNorm[origV * 3];
    const ny = smoothNorm[origV * 3 + 1];
    const nz = smoothNorm[origV * 3 + 2];

    let off = opts.thicknessMeters;
    if (opts.hemFlare && y < opts.hemFlare.startY) {
      const drop = clamp((opts.hemFlare.startY - y) / 0.35, 0, 1);
      off += drop * opts.hemFlare.strength;
    }
    const px = x + nx * off;
    const py = y + ny * off * 0.55; // keep vertical collar/hem lines crisp
    const pz = z + nz * off;

    // Seamless cylindrical/body UV for tiled cloth/armor textures
    const u = Number.isFinite(rawU) && uvScale === 1 ? rawU : (Math.atan2(x, z) / (Math.PI * 2) + 0.5) * uvScale;
    const v = Number.isFinite(rawV) && uvScale === 1 ? rawV : y * uvScale;

    const idx = pushVertex(
      pb,
      [px, py, pz],
      [nx, ny, nz],
      u,
      v,
      [origJoints[origV * 4], origJoints[origV * 4 + 1], origJoints[origV * 4 + 2], origJoints[origV * 4 + 3]],
      [origWeights[origV * 4], origWeights[origV * 4 + 1], origWeights[origV * 4 + 2], origWeights[origV * 4 + 3]]
    );
    origToLocal.set(origV, idx);
    localToOrig.push(origV);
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

    if (!opts.keepTriangle(cx, cy, cz, v0, v1, v2)) continue;
    const o0 = ensureVert(v0, base.uvs[i0 * 2], base.uvs[i0 * 2 + 1]);
    const o1 = ensureVert(v1, base.uvs[(i0 + 1) * 2], base.uvs[(i0 + 1) * 2 + 1]);
    const o2 = ensureVert(v2, base.uvs[(i0 + 2) * 2], base.uvs[(i0 + 2) * 2 + 1]);
    pb.indices.push(o0, o1, o2);
    if (opts.coveredBodyVerts) {
      opts.coveredBodyVerts.add(v0);
      opts.coveredBodyVerts.add(v1);
      opts.coveredBodyVerts.add(v2);
    }
  }

  // Laplacian fabric relaxation so tailored jackets/tunics/cuirasses bridge hollows cleanly without hugging ribs like spandex!
  const passes = opts.relaxPasses ?? 3;
  const vCount = localToOrig.length;
  if (passes > 0 && vCount > 12) {
    const neighbors: Array<Set<number>> = Array.from({ length: vCount }, () => new Set<number>());
    const edgeCount = new Map<string, number>();
    const addEdge = (a: number, b: number) => {
      neighbors[a].add(b);
      neighbors[b].add(a);
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      edgeCount.set(key, (edgeCount.get(key) ?? 0) + 1);
    };
    for (let i = 0; i + 2 < pb.indices.length; i += 3) {
      addEdge(pb.indices[i], pb.indices[i + 1]);
      addEdge(pb.indices[i + 1], pb.indices[i + 2]);
      addEdge(pb.indices[i + 2], pb.indices[i]);
    }
    const isBoundary = new Uint8Array(vCount);
    for (const [key, cnt] of edgeCount.entries()) {
      if (cnt === 1) {
        const [a, b] = key.split("_").map(Number);
        isBoundary[a] = 1;
        isBoundary[b] = 1;
      }
    }

    // Snap lower boundary vertices gently onto crisp horizontal hem plane (zero sawtooth hems!)
    if (opts.snapBottomHemY !== undefined) {
      const hemY = opts.snapBottomHemY;
      for (let v = 0; v < vCount; v++) {
        if (isBoundary[v] && Math.abs(pb.pos[v * 3 + 1] - hemY) < 0.045) {
          pb.pos[v * 3 + 1] = hemY;
        }
      }
    }

    const tmp = new Float32Array(pb.pos.length);
    for (let pass = 0; pass < passes; pass++) {
      tmp.set(pb.pos);
      for (let v = 0; v < vCount; v++) {
        const nb = neighbors[v];
        if (nb.size === 0) continue;
        if (isBoundary[v]) {
          // Smooth boundary vertices strictly along neighboring boundary vertices to remove jagged zigzag edges!
          let bx = 0, by = 0, bz = 0, bCnt = 0;
          for (const n of nb) {
            if (isBoundary[n]) {
              bx += pb.pos[n * 3];
              by += pb.pos[n * 3 + 1];
              bz += pb.pos[n * 3 + 2];
              bCnt++;
            }
          }
          if (bCnt > 0) {
            tmp[v * 3] = pb.pos[v * 3] + (bx / bCnt - pb.pos[v * 3]) * 0.45;
            if (opts.snapBottomHemY === undefined || Math.abs(pb.pos[v * 3 + 1] - opts.snapBottomHemY) >= 0.005) {
              tmp[v * 3 + 1] = pb.pos[v * 3 + 1] + (by / bCnt - pb.pos[v * 3 + 1]) * 0.45;
            }
            tmp[v * 3 + 2] = pb.pos[v * 3 + 2] + (bz / bCnt - pb.pos[v * 3 + 2]) * 0.45;
          }
          continue;
        }
        let ax = 0, ay = 0, az = 0;
        for (const n of nb) {
          ax += pb.pos[n * 3];
          ay += pb.pos[n * 3 + 1];
          az += pb.pos[n * 3 + 2];
        }
        const inv = 1 / nb.size;
        const lambda = 0.42;
        tmp[v * 3] = pb.pos[v * 3] + (ax * inv - pb.pos[v * 3]) * lambda;
        tmp[v * 3 + 1] = pb.pos[v * 3 + 1] + (ay * inv - pb.pos[v * 3 + 1]) * (lambda * 0.65);
        tmp[v * 3 + 2] = pb.pos[v * 3 + 2] + (az * inv - pb.pos[v * 3 + 2]) * lambda;
      }
      pb.pos = Array.from(tmp);
    }

    // Safety push-out: ensure no smoothed cloth vertex dips closer than 3.5 mm to the underlying skin!
    for (let v = 0; v < vCount; v++) {
      const ov = localToOrig[v];
      const bx = vertsMeters[ov * 3];
      const by = vertsMeters[ov * 3 + 1];
      const bz = vertsMeters[ov * 3 + 2];
      const nx = smoothNorm[ov * 3];
      const ny = smoothNorm[ov * 3 + 1];
      const nz = smoothNorm[ov * 3 + 2];
      const dx = pb.pos[v * 3] - bx;
      const dy = pb.pos[v * 3 + 1] - by;
      const dz = pb.pos[v * 3 + 2] - bz;
      const proj = dx * nx + dy * ny + dz * nz;
      const minClear = Math.max(0.004, opts.thicknessMeters * 0.52);
      if (proj < minClear) {
        const push = minClear - proj;
        pb.pos[v * 3] += nx * push;
        pb.pos[v * 3 + 1] += ny * push;
        pb.pos[v * 3 + 2] += nz * push;
      }
    }
    recomputeSmoothNormals(pb);
  }

  return pb;
}

/**
 * Pure-Node artist-sculpted MakeHuman `.mhclo` + `.obj` garment & hair fitter!
 * Implements MakeHuman's exact `x_scale`/`y_scale`/`z_scale` barycentric fitting equation
 * (`P = w1*V1 + w2*V2 + w3*V3 + (dx*sx, dy*sy, dz*sz)`), transfers top-4 body skinning weights,
 * collects `delete_verts` for clean hidden-body culling, and embeds real diffuse/normal PNG maps!
 */
export function fitMhcloCommunityAssetToBody(
  asset: ResolvedMakeHumanCommunityAsset,
  body: MorphedMakeHumanBody,
  opts?: { tintHex?: string; roughness?: number; metallic?: number; alphaMask?: boolean }
): { primitive: PrimitiveBuilder; deletedBodyVertices: Set<number> } | null {
  if (!asset.diskPaths.mhclo || !asset.diskPaths.obj) return null;
  if (!fs.existsSync(asset.diskPaths.mhclo) || !fs.existsSync(asset.diskPaths.obj)) return null;

  const mhcloText = fs.readFileSync(asset.diskPaths.mhclo, "utf-8");
  const objText = fs.readFileSync(asset.diskPaths.obj, "utf-8");
  const { vertsMeters, origJoints, origWeights } = body;
  const maxBodyVert = Math.floor(vertsMeters.length / 3) - 1;

  // 1. Parse x_scale / y_scale / z_scale + barycentric vertex bindings + delete_verts from .mhclo
  let scaleX = 0.1 * body.sH;
  let scaleY = 0.1 * body.sH;
  let scaleZ = 0.1 * body.sH;

  const bindings: Array<{
    v1: number;
    v2: number;
    v3: number;
    w1: number;
    w2: number;
    w3: number;
    dx: number;
    dy: number;
    dz: number;
  }> = [];
  const deletedBodyVertices = new Set<number>();
  let inVerts = false;
  let inDelete = false;

  for (const rawLine of mhcloText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line[0] === "#") continue;
    if (!inVerts && !inDelete) {
      const sp = line.split(/\s+/);
      if ((sp[0] === "x_scale" || sp[0] === "y_scale" || sp[0] === "z_scale") && sp.length >= 4) {
        const a = parseInt(sp[1], 10);
        const b = parseInt(sp[2], 10);
        const origDist = Math.abs(parseFloat(sp[3]));
        if (Number.isInteger(a) && Number.isInteger(b) && a <= maxBodyVert && b <= maxBodyVert && origDist > 1e-4) {
          const axis = sp[0] === "x_scale" ? 0 : sp[0] === "y_scale" ? 1 : 2;
          const liveDist = Math.abs(vertsMeters[a * 3 + axis] - vertsMeters[b * 3 + axis]);
          if (liveDist > 1e-4) {
            const sVal = liveDist / origDist;
            if (axis === 0) scaleX = sVal;
            else if (axis === 1) scaleY = sVal;
            else scaleZ = sVal;
          }
        }
        continue;
      }
    }
    if (line === "verts 0") {
      inVerts = true;
      inDelete = false;
      continue;
    }
    if (line === "delete_verts") {
      inVerts = false;
      inDelete = true;
      continue;
    }
    if (inDelete) {
      for (const tok of line.replace(/\s*-\s*/g, "-").split(/\s+/)) {
        if (tok.includes("-")) {
          const [aS, bS] = tok.split("-");
          const a = parseInt(aS, 10);
          const b = parseInt(bS, 10);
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

  if (bindings.length < 3) return null;

  // 2. Fit each garment vertex in meters + interpolate top-4 body skinning weights
  const fittedPos = new Float32Array(bindings.length * 3);
  const fittedJoints = new Uint16Array(bindings.length * 4);
  const fittedWeights = new Float32Array(bindings.length * 4);

  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i];
    const i1 = clamp(b.v1, 0, maxBodyVert);
    const i2 = clamp(b.v2, 0, maxBodyVert);
    const i3 = clamp(b.v3, 0, maxBodyVert);

    fittedPos[i * 3] =
      vertsMeters[i1 * 3] * b.w1 +
      vertsMeters[i2 * 3] * b.w2 +
      vertsMeters[i3 * 3] * b.w3 +
      b.dx * scaleX;
    fittedPos[i * 3 + 1] =
      vertsMeters[i1 * 3 + 1] * b.w1 +
      vertsMeters[i2 * 3 + 1] * b.w2 +
      vertsMeters[i3 * 3 + 1] * b.w3 +
      b.dy * scaleY;
    fittedPos[i * 3 + 2] =
      vertsMeters[i1 * 3 + 2] * b.w1 +
      vertsMeters[i2 * 3 + 2] * b.w2 +
      vertsMeters[i3 * 3 + 2] * b.w3 +
      b.dz * scaleZ;

    const accum = new Map<number, number>();
    for (const [vi, tw] of [
      [i1, b.w1],
      [i2, b.w2],
      [i3, b.w3],
    ] as Array<[number, number]>) {
      if (tw <= 0 || vi > MAKEHUMAN_BODY_MAX_VERTEX) continue;
      for (let k = 0; k < 4; k++) {
        const bw = origWeights[vi * 4 + k] * tw;
        if (bw <= 1e-6) continue;
        const bi = origJoints[vi * 4 + k];
        accum.set(bi, (accum.get(bi) ?? 0) + bw);
      }
    }
    const top4 = Array.from(accum.entries())
      .sort((a, b2) => b2[1] - a[1])
      .slice(0, 4);
    const wSum = top4.reduce((acc, [, w]) => acc + w, 0);
    if (wSum <= 1e-6) {
      fittedJoints[i * 4] = 1;
      fittedWeights[i * 4] = 1;
    } else {
      for (let k = 0; k < top4.length; k++) {
        fittedJoints[i * 4 + k] = top4[k][0];
        fittedWeights[i * 4 + k] = top4[k][1] / wSum;
      }
    }
  }

  // 3. Parse OBJ UVs + triangulated faces referencing fitted garment vertices
  const rawUvs: number[] = [];
  const faces: Array<[number, number, number, number, number, number]> = [];
  for (const rawLine of objText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line[0] === "#") continue;
    if (line.startsWith("vt ")) {
      const p = line.split(/\s+/);
      if (p.length >= 3) rawUvs.push(parseFloat(p[1]) || 0, parseFloat(p[2]) || 0);
    } else if (line.startsWith("f ")) {
      const toks = line.slice(2).trim().split(/\s+/);
      if (toks.length < 3) continue;
      const fv: number[] = [];
      const fvt: number[] = [];
      let ok = true;
      for (const tok of toks) {
        const p = tok.split("/");
        const vi = parseInt(p[0], 10) - 1;
        if (!Number.isInteger(vi) || vi < 0 || vi >= bindings.length) {
          ok = false;
          break;
        }
        fv.push(vi);
        fvt.push(p.length >= 2 && p[1] ? parseInt(p[1], 10) - 1 : -1);
      }
      if (!ok) continue;
      for (let i = 1; i + 1 < fv.length; i++) {
        faces.push([fv[0], fvt[0], fv[i], fvt[i], fv[i + 1], fvt[i + 1]]);
      }
    }
  }
  if (faces.length === 0) return null;

  // Load optional diffuse & normal PNGs straight from cached asset
  let diffusePng: Buffer | undefined;
  let normalPng: Buffer | undefined;
  if (asset.diskPaths.diffuse && fs.existsSync(asset.diskPaths.diffuse)) {
    const buf = fs.readFileSync(asset.diskPaths.diffuse);
    if (buf.byteLength > 32 && buf[0] === 0x89 && buf[1] === 0x50) diffusePng = buf;
  }
  if (asset.diskPaths.normals && fs.existsSync(asset.diskPaths.normals)) {
    const buf = fs.readFileSync(asset.diskPaths.normals);
    if (buf.byteLength > 32 && buf[0] === 0x89 && buf[1] === 0x50) normalPng = buf;
  }

  const baseColor: [number, number, number, number] = diffusePng
    ? opts?.tintHex
      ? parseHexColor(opts.tintHex, "#ffffff")
      : [1, 1, 1, 1]
    : parseHexColor(opts?.tintHex, "#58606e");

  const safeName = `mhclo_${asset.id}_${asset.title.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24)}`;
  const pb = makePrim(
    safeName,
    baseColor,
    opts?.metallic ?? 0.04,
    opts?.roughness ?? 0.84,
    true,
    diffusePng
  );
  if (normalPng) pb.normalPng = normalPng;
  if (opts?.alphaMask && diffusePng) {
    pb.alphaMode = "MASK";
    pb.alphaCutoff = 0.42;
  }

  // Build corner-indexed mesh (deduplicating identical (vi, vti) pairs) + smooth normals across shared vi!
  const pairToIdx = new Map<string, number>();
  const vertNormals = new Float32Array(bindings.length * 3);
  for (const [v0, , v1, , v2] of faces) {
    const ax = fittedPos[v1 * 3] - fittedPos[v0 * 3];
    const ay = fittedPos[v1 * 3 + 1] - fittedPos[v0 * 3 + 1];
    const az = fittedPos[v1 * 3 + 2] - fittedPos[v0 * 3 + 2];
    const bx = fittedPos[v2 * 3] - fittedPos[v0 * 3];
    const by = fittedPos[v2 * 3 + 1] - fittedPos[v0 * 3 + 1];
    const bz = fittedPos[v2 * 3 + 2] - fittedPos[v0 * 3 + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    for (const vi of [v0, v1, v2]) {
      vertNormals[vi * 3] += nx;
      vertNormals[vi * 3 + 1] += ny;
      vertNormals[vi * 3 + 2] += nz;
    }
  }
  for (let v = 0; v < bindings.length; v++) {
    const l = Math.hypot(vertNormals[v * 3], vertNormals[v * 3 + 1], vertNormals[v * 3 + 2]) || 1;
    vertNormals[v * 3] /= l;
    vertNormals[v * 3 + 1] /= l;
    vertNormals[v * 3 + 2] /= l;
  }

  const ensurePair = (vi: number, vti: number): number => {
    const key = `${vi}_${vti}`;
    const existing = pairToIdx.get(key);
    if (existing !== undefined) return existing;
    const u = vti >= 0 && vti * 2 + 1 < rawUvs.length ? rawUvs[vti * 2] : 0;
    const v = vti >= 0 && vti * 2 + 1 < rawUvs.length ? 1 - rawUvs[vti * 2 + 1] : 0;
    const idx = pushVertex(
      pb,
      [fittedPos[vi * 3], fittedPos[vi * 3 + 1], fittedPos[vi * 3 + 2]],
      [vertNormals[vi * 3], vertNormals[vi * 3 + 1], vertNormals[vi * 3 + 2]],
      u,
      v,
      [fittedJoints[vi * 4], fittedJoints[vi * 4 + 1], fittedJoints[vi * 4 + 2], fittedJoints[vi * 4 + 3]],
      [fittedWeights[vi * 4], fittedWeights[vi * 4 + 1], fittedWeights[vi * 4 + 2], fittedWeights[vi * 4 + 3]]
    );
    pairToIdx.set(key, idx);
    return idx;
  };

  for (const [v0, t0, v1, t1, v2, t2] of faces) {
    pb.indices.push(ensurePair(v0, t0), ensurePair(v1, t1), ensurePair(v2, t2));
  }

  return { primitive: pb, deletedBodyVertices };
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

  const facialHair: UniversalFacialHair = req.facialHair ?? (isLincoln ? "chin_beard" : "none");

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

/**
 * Build anatomically faithful character primitives from MakeHuman's real 13.4k sculpted body mesh +
 * artist-sculpted `.mhclo` garments/hair/boots + real UV-mapped CC0 human skin & tactile PBR PNG textures!
 * Zero pinched math tubes on torsos, shoulders, arms, or legs!
 */
function buildMakeHumanConformalCharacter(
  style: ReturnType<typeof resolveCharacterStyleDefaults>,
  body: MorphedMakeHumanBody,
  community: {
    skinPng?: Buffer;
    clothesAssets: ResolvedMakeHumanCommunityAsset[];
    hairAsset?: ResolvedMakeHumanCommunityAsset;
    bootsAsset?: ResolvedMakeHumanCommunityAsset;
  }
): { primitives: PrimitiveBuilder[]; fittedCommunityAssets: string[] } {
  const bIdx = (name: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(name);
  const { boneWorldPos: worldPos, sH } = body;
  const s = style.heightMeters / 1.78;
  const sb = body.skullBounds;

  const headRx = Math.max(0.075 * sH, (sb.maxX - sb.minX) * 0.5);
  const headTopY = sb.crownY;
  const headMinZ = sb.minZ;
  const foreheadZ = sb.foreheadZ;
  const headRz = Math.max(0.088 * sH, (foreheadZ - headMinZ) * 0.5);
  const headRy = Math.max(0.095 * sH, (sb.crownY - sb.chinY) * 0.52);
  const headCenter: Vec3 = [0, (sb.crownY + sb.chinY) * 0.5, (headMinZ + foreheadZ) * 0.5];
  const eyeY = sb.eyeY;

  const headIdx = bIdx("head");
  const neckIdx = bIdx("neck_01");
  const sp1Idx = bIdx("spine_01");
  const sp2Idx = bIdx("spine_02");
  const sp3Idx = bIdx("spine_03");
  const pelIdx = bIdx("pelvis");
  const clL = bIdx("clavicle_l");
  const clR = bIdx("clavicle_r");
  const uaL = bIdx("upperarm_l");
  const uaR = bIdx("upperarm_r");
  const laL = bIdx("lowerarm_l");
  const laR = bIdx("lowerarm_r");
  const haL = bIdx("hand_l");
  const haR = bIdx("hand_r");
  const thL = bIdx("thigh_l");
  const thR = bIdx("thigh_r");
  const caL = bIdx("calf_l");
  const caR = bIdx("calf_r");
  const foL = bIdx("foot_l");
  const foR = bIdx("foot_r");
  const baL = bIdx("ball_l");
  const baR = bIdx("ball_r");

  const sumW = (v: number, bones: number[]) => {
    let sum = 0;
    for (const bi of bones) sum += body.vertBoneWeight(v, bi);
    return sum;
  };
  const avgTriW = (v0: number, v1: number, v2: number, bones: number[]) =>
    (sumW(v0, bones) + sumW(v1, bones) + sumW(v2, bones)) / 3;

  const coveredBodyVerts = new Set<number>();
  const garmentPrims: PrimitiveBuilder[] = [];
  const fittedCommunityAssets: string[] = [];

  // 1. Fit any resolved artist-modeled MakeHuman Community `.mhclo` clothes, hair & boots first!
  let hasMhcloFullOutfit = false;
  let hasMhcloPants = false;
  let hasMhcloHair = false;
  let hasMhcloBoots = false;

  for (const asset of community.clothesAssets) {
    const fitted = fitMhcloCommunityAssetToBody(asset, body, { roughness: 0.84 });
    if (fitted) {
      garmentPrims.push(fitted.primitive);
      fittedCommunityAssets.push(`${asset.id}:${asset.title}`);
      for (const dv of fitted.deletedBodyVertices) coveredBodyVerts.add(dv);
      const low = `${asset.title} ${asset.category}`.toLowerCase();
      if (/suit|jacket|coat|tunic|armor|dress|gown/.test(low)) hasMhcloFullOutfit = true;
      if (/pant|trouser|suit/.test(low)) hasMhcloPants = true;
    }
  }
  if (community.hairAsset && style.headgear === "none" && style.hair !== "bald") {
    const fittedHair = fitMhcloCommunityAssetToBody(community.hairAsset, body, {
      tintHex: style.hairColor,
      roughness: 0.78,
      alphaMask: true,
    });
    if (fittedHair) {
      garmentPrims.push(fittedHair.primitive);
      fittedCommunityAssets.push(`${community.hairAsset.id}:${community.hairAsset.title}`);
      hasMhcloHair = true;
    }
  }
  if (community.bootsAsset) {
    const fittedBoots = fitMhcloCommunityAssetToBody(community.bootsAsset, body, {
      // Untextured or pale female ankle boots (`1738`) tint cleanly to dark leather (`style.bootColor`)
      tintHex:
        !community.bootsAsset.diskPaths.diffuse || community.bootsAsset.id === "1738"
          ? style.bootColor
          : undefined,
      roughness: 0.54,
      metallic: 0.08,
    });
    if (fittedBoots) {
      garmentPrims.push(fittedBoots.primitive);
      fittedCommunityAssets.push(`${community.bootsAsset.id}:${community.bootsAsset.title}`);
      for (const dv of fittedBoots.deletedBodyVertices) coveredBodyVerts.add(dv);
      hasMhcloBoots = true;
    }
  }

  // 2. Real MakeHuman Anatomical Body-Conformal Garments (ZERO math tubes — sculpted directly off real human torso/arms/legs!)
  const pelY = worldPos.pelvis[1];
  const neckY = worldPos.neck_01[1];
  const sp2Y = worldPos.spine_02[1];
  const sp3Y = worldPos.spine_03[1];
  const elbowX = Math.abs(worldPos.lowerarm_l[0]);
  const wristX = Math.abs(worldPos.hand_l[0]);

  const torsoArmBones = [pelIdx, sp1Idx, sp2Idx, sp3Idx, clL, clR, uaL, uaR, laL, laR];
  const legBones = [pelIdx, thL, thR, caL, caR, foL, foR];

  const primaryTex = generateSurfaceTexturePng(
    style.garment === "armor" ? "armor_steel" : style.garment === "tunic" || style.garment === "robe" ? "linen" : "wool",
    style.primaryColor
  );
  const secondaryTex = generateSurfaceTexturePng(
    style.garment === "armor" ? "linen" : "wool",
    style.secondaryColor
  );
  const leatherTex = generateSurfaceTexturePng("leather", style.bootColor);
  const brassTex = generateSurfaceTexturePng("brass", "#c8a04b");
  const accentTex = generateSurfaceTexturePng("linen", style.accentColor);

  if (!hasMhcloFullOutfit) {
    if (style.garment === "armor") {
      // A. Crimson Roman wool undertunic conformed directly to real human shoulders, torso, short sleeves & hips!
      const tunicShell = extractConformalBodyShell(body, {
        name: "roman_undertunic",
        baseColor: [1, 1, 1, 1],
        metallic: 0.02,
        roughness: 0.88,
        baseColorPng: secondaryTex,
        thicknessMeters: 0.009 * sH,
        relaxPasses: 4,
        uvScale: 3.8,
        hemFlare: { startY: pelY - 0.04 * sH, strength: 0.036 * sH },
        snapBottomHemY: pelY - 0.28 * sH,
        coveredBodyVerts,
        keepTriangle: (cx, cy, _cz, v0, v1, v2) => {
          const wTorso = avgTriW(v0, v1, v2, [pelIdx, sp1Idx, sp2Idx, sp3Idx, clL, clR, uaL, uaR, thL, thR]);
          if (wTorso < 0.35) return false;
          if (cy > neckY - 0.012 * sH) return false;
          if (cy < pelY - 0.28 * sH) return false;
          // Short tunic sleeves end cleanly mid-bicep
          if (Math.abs(cx) > elbowX - 0.035 * sH) return false;
          return true;
        },
      });
      garmentPrims.push(tunicShell);

      // B. Sculpted Roman Lorica Segmentata iron cuirass conformed to MakeHuman's REAL anatomical ribcage & shoulders!
      const cuirassShell = extractConformalBodyShell(body, {
        name: "lorica_segmentata_armor",
        baseColor: [1, 1, 1, 1],
        metallic: 0.78,
        roughness: 0.30,
        baseColorPng: primaryTex,
        thicknessMeters: 0.019 * sH,
        relaxPasses: 5,
        uvScale: 2.2,
        keepTriangle: (cx, cy, _cz, v0, v1, v2) => {
          const wChest = avgTriW(v0, v1, v2, [sp1Idx, sp2Idx, sp3Idx, clL, clR, uaL, uaR]);
          if (wChest < 0.45) return false;
          if (cy < pelY + 0.015 * sH || cy > neckY - 0.024 * sH) return false;
          // Covers chest + deltoid shoulder guards (humeralia) cleanly!
          const maxArmX = Math.abs(worldPos.upperarm_l[0]) + 0.085 * sH;
          if (Math.abs(cx) > maxArmX) return false;
          return true;
        },
      });
      garmentPrims.push(cuirassShell);

      // C. Military leather cingulum belt + brass buckle + leather pteruges strips conformed to real waist!
      const beltShell = extractConformalBodyShell(body, {
        name: "roman_cingulum_belt",
        baseColor: [1, 1, 1, 1],
        metallic: 0.10,
        roughness: 0.54,
        baseColorPng: leatherTex,
        thicknessMeters: 0.024 * sH,
        relaxPasses: 2,
        uvScale: 4.0,
        keepTriangle: (_cx, cy, _cz, v0, v1, v2) => {
          const wPel = avgTriW(v0, v1, v2, [pelIdx, sp1Idx]);
          return wPel > 0.45 && cy >= pelY - 0.012 * sH && cy <= pelY + 0.052 * sH;
        },
      });
      garmentPrims.push(beltShell);

      // Brass buckle + apron strips
      const trimPrim = makePrim("brass_fittings", [1, 1, 1, 1], 0.82, 0.28, false, brassTex);
      appendBox(trimPrim, [0, pelY + 0.02 * sH, body.torsoProfile.hipRz + 0.028 * sH], 0.056 * sH, 0.052 * sH, 0.02 * sH, pelIdx);
      const apronPrim = makePrim("leather_pteruges", [1, 1, 1, 1], 0.08, 0.56, true, leatherTex);
      for (let k = -2; k <= 2; k++) {
        appendBox(
          apronPrim,
          [k * 0.032 * sH, pelY - 0.11 * sH, body.torsoProfile.hipRz + 0.022 * sH],
          0.020 * sH,
          0.20 * sH,
          0.012 * sH,
          pelIdx
        );
      }
      garmentPrims.push(trimPrim, apronPrim);

      // Brass greaves conformed directly to real MakeHuman shins for crested centurions!
      if (style.headgear === "crest_helmet") {
        const greavesShell = extractConformalBodyShell(body, {
          name: "centurion_greaves",
          baseColor: [1, 1, 1, 1],
          metallic: 0.84,
          roughness: 0.26,
          baseColorPng: brassTex,
          thicknessMeters: 0.010 * sH,
          relaxPasses: 2,
          uvScale: 3.0,
          keepTriangle: (_cx, cy, _cz, v0, v1, v2) => {
            const wCalf = avgTriW(v0, v1, v2, [caL, caR]);
            return wCalf > 0.55 && cy > 0.11 * sH && cy < worldPos.calf_l[1] - 0.01 * sH;
          },
        });
        garmentPrims.push(greavesShell);

        // Officer scarlet sagum cloak draped behind shoulders
        const cloakPrim = makePrim("officer_cloak", [1, 1, 1, 1], 0.03, 0.88, true, accentTex);
        const shRx = body.torsoProfile.shldRx;
        appendLoftedTube(
          cloakPrim,
          [
            { center: [0, pelY - 0.34 * sH, -(body.torsoProfile.hipRz + 0.06 * sH)], rx: shRx * 1.05, rz: 0.032 * sH, boneA: pelIdx, weightA: 0.85, boneB: sp1Idx, weightB: 0.15 },
            { center: [0, worldPos.spine_01[1], -(body.torsoProfile.waistRz + 0.055 * sH)], rx: shRx * 1.02, rz: 0.028 * sH, boneA: sp1Idx, weightA: 0.70, boneB: sp2Idx, weightB: 0.30 },
            { center: [0, sp3Y + 0.02 * sH, -(body.torsoProfile.chestRz + 0.022 * sH)], rx: shRx * 0.96, rz: 0.024 * sH, boneA: sp3Idx, weightA: 0.95, boneB: neckIdx, weightB: 0.05 },
          ],
          14
        );
        garmentPrims.push(cloakPrim);
      }
    } else if (style.garment === "tunic" || style.garment === "robe") {
      const hemFloor = style.garment === "robe" ? 0.16 * sH : pelY - 0.28 * sH;
      const tunicShell = extractConformalBodyShell(body, {
        name: style.garment === "robe" ? "draped_robe" : "woven_tunic",
        baseColor: [1, 1, 1, 1],
        metallic: 0.02,
        roughness: 0.88,
        baseColorPng: primaryTex,
        thicknessMeters: 0.011 * sH,
        relaxPasses: 5,
        uvScale: 3.6,
        hemFlare: { startY: pelY, strength: style.garment === "robe" ? 0.07 * sH : 0.035 * sH },
        coveredBodyVerts,
        keepTriangle: (cx, cy, _cz, v0, v1, v2) => {
          const wBody = avgTriW(v0, v1, v2, [...torsoArmBones, thL, thR, caL, caR]);
          if (wBody < 0.35 || cy > neckY - 0.012 * sH || cy < hemFloor) return false;
          const sleeveLimit = style.garment === "robe" ? wristX - 0.02 * sH : elbowX - 0.03 * sH;
          if (Math.abs(cx) > sleeveLimit) return false;
          return true;
        },
      });
      garmentPrims.push(tunicShell);
      const sashShell = extractConformalBodyShell(body, {
        name: "waist_sash",
        baseColor: [1, 1, 1, 1],
        metallic: 0.04,
        roughness: 0.82,
        baseColorPng: accentTex,
        thicknessMeters: 0.018 * sH,
        relaxPasses: 2,
        uvScale: 4.0,
        keepTriangle: (_cx, cy, _cz, v0, v1, v2) =>
          avgTriW(v0, v1, v2, [pelIdx, sp1Idx]) > 0.45 && cy >= pelY && cy <= pelY + 0.055 * sH,
      });
      garmentPrims.push(sashShell);
    } else {
      // Tailored Blazer / Suit Jacket / Frock Coat / Uniform / Shirt conformed directly to MakeHuman's REAL shoulders, chest, waist & arms!
      const isOpenV = style.garment === "blazer" || style.garment === "suit_jacket" || style.garment === "frock_coat";
      const coatBottom = style.garment === "frock_coat" || style.garment === "coat" ? pelY - 0.28 * sH : pelY - 0.13 * sH;

      if (isOpenV) {
        const shirtTex = generateSurfaceTexturePng("linen", "#ebe9e4");
        const shirtShell = extractConformalBodyShell(body, {
          name: "tailored_shirt",
          baseColor: [1, 1, 1, 1],
          metallic: 0.0,
          roughness: 0.84,
          baseColorPng: shirtTex,
          thicknessMeters: 0.006 * sH,
          relaxPasses: 3,
          uvScale: 5.0,
          coveredBodyVerts,
          keepTriangle: (cx, cy, _cz, v0, v1, v2) => {
            const wChest = avgTriW(v0, v1, v2, [sp1Idx, sp2Idx, sp3Idx, clL, clR]);
            return wChest > 0.4 && cy >= pelY + 0.04 * sH && cy <= neckY - 0.006 * sH && Math.abs(cx) < 0.17 * sH;
          },
        });
        garmentPrims.push(shirtShell);
      }

      const jacketShell = extractConformalBodyShell(body, {
        name: `tailored_${style.garment}`,
        baseColor: [1, 1, 1, 1],
        metallic: 0.03,
        roughness: 0.85,
        baseColorPng: primaryTex,
        thicknessMeters: 0.013 * sH,
        relaxPasses: 5,
        uvScale: 4.2,
        hemFlare: { startY: pelY + 0.02 * sH, strength: 0.022 * sH },
        snapBottomHemY: coatBottom,
        coveredBodyVerts,
        keepTriangle: (cx, cy, cz, v0, v1, v2) => {
          const wTorsoArm = avgTriW(v0, v1, v2, [...torsoArmBones, thL, thR]);
          if (wTorsoArm < 0.35) return false;
          if (cy > neckY - 0.012 * sH || cy < coatBottom) return false;
          if (Math.abs(cx) > wristX - 0.018 * sH) return false;
          // Crisp open lapel V-neck on upper chest ONLY (exposes tailored shirt cleanly without jagged deep slit!)
          if (isOpenV && cz > worldPos.spine_02[2] + 0.04 * sH && cy > sp3Y - 0.04 * sH) {
            const vT = clamp((cy - (sp3Y - 0.04 * sH)) / Math.max(0.06, neckY - (sp3Y - 0.04 * sH)), 0, 1);
            const halfV = 0.014 * sH + vT * 0.056 * sH;
            if (Math.abs(cx) < halfV) return false;
          }
          return true;
        },
      });
      garmentPrims.push(jacketShell);
    }
  }

  // 3. Trousers conformed to real MakeHuman hips/thighs/calves (unless Roman armor/tunic or `.mhclo` pants already fitted!)
  const bareLowerLegs = style.garment === "armor" || style.garment === "tunic";
  if (!bareLowerLegs && !hasMhcloPants && style.garment !== "robe") {
    const trouserShell = extractConformalBodyShell(body, {
      name: "tailored_trousers",
      baseColor: [1, 1, 1, 1],
      metallic: 0.02,
      roughness: 0.86,
      baseColorPng: secondaryTex,
      thicknessMeters: 0.010 * sH,
      relaxPasses: 4,
      uvScale: 4.0,
      coveredBodyVerts,
      keepTriangle: (_cx, cy, _cz, v0, v1, v2) => {
        const wLeg = avgTriW(v0, v1, v2, legBones);
        return wLeg > 0.38 && cy >= 0.075 * sH && cy <= pelY + 0.06 * sH;
      },
    });
    garmentPrims.push(trouserShell);
  }

  // 4. Anatomical Boots / Roman Caligae conformed directly to MakeHuman feet (unless `.mhclo` boots fitted!)
  if (!hasMhcloBoots) {
    const bootShell = extractConformalBodyShell(body, {
      name: "leather_boots",
      baseColor: [1, 1, 1, 1],
      metallic: 0.08,
      roughness: 0.54,
      baseColorPng: leatherTex,
      thicknessMeters: 0.008 * sH,
      relaxPasses: 2,
      uvScale: 5.0,
      coveredBodyVerts,
      keepTriangle: (_cx, cy, _cz, v0, v1, v2) => {
        const wFoot = avgTriW(v0, v1, v2, [foL, foR, baL, baR, caL, caR]);
        return wFoot > 0.40 && cy <= 0.135 * sH;
      },
    });
    garmentPrims.push(bootShell);
  }

  // 5. Exposed MakeHuman Anatomical Skin (head, face, ears, tight neck, hands, plus bare arms/calves for Roman outfits)
  //    Uses REAL MakeHuman UV-mapped photographed CC0 skin diffuse PNG when available!
  const skinPrim = makePrim(
    "skin",
    community.skinPng ? [1, 1, 1, 1] : parseHexColor(style.skinColor, "#d6a887"),
    0.0,
    0.58,
    false,
    community.skinPng
  );
  const { base, vertsMeters, smoothNorm, origJoints, origWeights } = body;
  const origToSkin = new Map<number, number>();
  const ensureSkin = (origV: number, u: number, v: number): number => {
    const ex = origToSkin.get(origV);
    if (ex !== undefined) return ex;
    const idx = pushVertex(
      skinPrim,
      [vertsMeters[origV * 3], vertsMeters[origV * 3 + 1], vertsMeters[origV * 3 + 2]],
      [smoothNorm[origV * 3], smoothNorm[origV * 3 + 1], smoothNorm[origV * 3 + 2]],
      u,
      v,
      [origJoints[origV * 4], origJoints[origV * 4 + 1], origJoints[origV * 4 + 2], origJoints[origV * 4 + 3]],
      [origWeights[origV * 4], origWeights[origV * 4 + 1], origWeights[origV * 4 + 2], origWeights[origV * 4 + 3]]
    );
    origToSkin.set(origV, idx);
    return idx;
  };

  const triCount = Math.floor(base.cornerCount / 3);
  const neckW = worldPos.neck_01;
  const headW = worldPos.head;
  const bareForearms = style.garment === "armor" || style.garment === "tunic";

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const v0 = base.cornerToOrigVert[i0];
    const v1 = base.cornerToOrigVert[i0 + 1];
    const v2 = base.cornerToOrigVert[i0 + 2];
    if (coveredBodyVerts.has(v0) && coveredBodyVerts.has(v1) && coveredBodyVerts.has(v2)) continue;

    const cx = (vertsMeters[v0 * 3] + vertsMeters[v1 * 3] + vertsMeters[v2 * 3]) / 3;
    const cy = (vertsMeters[v0 * 3 + 1] + vertsMeters[v1 * 3 + 1] + vertsMeters[v2 * 3 + 1]) / 3;
    const cz = (vertsMeters[v0 * 3 + 2] + vertsMeters[v1 * 3 + 2] + vertsMeters[v2 * 3 + 2]) / 3;

    const wHead = avgTriW(v0, v1, v2, [headIdx, neckIdx]);
    const wHand = avgTriW(v0, v1, v2, [haL, haR]);
    const wFore = avgTriW(v0, v1, v2, [uaL, uaR, laL, laR]);
    const wLeg = avgTriW(v0, v1, v2, [thL, thR, caL, caR, foL, foR]);

    const inNeckColumn = Math.abs(cx) < 0.062 * sH;
    const neckFloorY = cz < neckW[2] + 0.008 * sH ? neckW[1] - 0.004 * sH : neckW[1] - 0.018 * sH;
    const keepHeadNeck =
      (cy > headW[1] - 0.055 * sH && Math.abs(cx) < 0.13 * sH) ||
      (inNeckColumn && cy > neckFloorY && (wHead > 0.22 || cy > neckW[1] - 0.002 * sH));
    const keepHand = wHand > 0.22;
    const keepForearm = bareForearms && wFore > 0.35 && Math.abs(cx) > elbowX - 0.065 * sH;
    const keepCalf = bareLowerLegs && wLeg > 0.35 && cy > 0.105 * sH && cy < pelY - 0.265 * sH;

    if (keepHeadNeck || keepHand || keepForearm || keepCalf) {
      skinPrim.indices.push(
        ensureSkin(v0, base.uvs[i0 * 2], base.uvs[i0 * 2 + 1]),
        ensureSkin(v1, base.uvs[(i0 + 1) * 2], base.uvs[(i0 + 1) * 2 + 1]),
        ensureSkin(v2, base.uvs[(i0 + 2) * 2], base.uvs[(i0 + 2) * 2 + 1])
      );
    }
  }

  // 6. Glossy Eyes + Sculpted Hair (only if artist `.mhclo` hair wasn't fitted) + Facial Hair + Headgear
  const eyeWhitePrim = makePrim("eye_sclera", [0.92, 0.91, 0.89, 1], 0.0, 0.10);
  const eyeIrisPrim = makePrim("eye_iris", parseHexColor(style.eyeColor, "#4c3c2f"), 0.05, 0.08);
  const hairPrim = makePrim("hair", parseHexColor(style.hairColor, "#2c2119"), 0.02, 0.86);
  const isMetalHat = style.headgear === "galea" || style.headgear === "crest_helmet" || style.headgear === "helmet";
  const hatTex = isMetalHat
    ? generateSurfaceTexturePng("armor_steel", style.headgearColor)
    : generateSurfaceTexturePng("wool", style.headgearColor);
  const hatPrim = makePrim(
    "headgear",
    [1, 1, 1, 1],
    isMetalHat ? 0.82 : 0.04,
    isMetalHat ? 0.28 : 0.84,
    true,
    hatTex
  );
  const crestBrassPrim = makePrim("helmet_brass", [1, 1, 1, 1], 0.84, 0.28, false, brassTex);
  const crestPlumePrim = makePrim("helmet_crest", [1, 1, 1, 1], 0.04, 0.84, true, accentTex);

  for (const eyeP of [sb.leftEye, sb.rightEye]) {
    appendEllipsoid(eyeWhitePrim, eyeP, 0.0122 * s, 0.0102 * s, 0.0102 * s, headIdx, headIdx, 1, 10, 8);
    appendEllipsoid(eyeIrisPrim, [eyeP[0], eyeP[1], eyeP[2] + 0.0058 * s], 0.0064 * s, 0.0064 * s, 0.006 * s, headIdx, headIdx, 1, 10, 8);
    // Only add 3D brow bars if no real UV-mapped skin texture (real MakeHuman skin already paints photoreal eyebrows!)
    if (!community.skinPng) {
      appendBox(hairPrim, [eyeP[0], eyeP[1] + 0.018 * s, eyeP[2] + 0.007 * s], 0.024 * s, 0.0045 * s, 0.006 * s, headIdx);
    }
  }

  // Fallback scalp-hugging sculpted hair ONLY when no real `.mhclo` hair mesh was fitted
  const hatWorn = style.headgear !== "none";
  if (!hasMhcloHair && style.hair !== "bald") {
    const hairRx = headRx * (hatWorn ? 1.01 : 1.05);
    const hairRz = headRz * (hatWorn ? 1.01 : 1.04);
    const domeY = headTopY - headRy * (hatWorn ? 0.54 : 0.48);
    appendEllipsoid(hairPrim, [0, domeY, headCenter[2] - 0.008 * s], hairRx, headRy * (hatWorn ? 0.66 : 0.80), hairRz, headIdx, headIdx, 1, 18, 12, -0.08, 0, 0, Math.PI * 0.64);
    appendEllipsoid(hairPrim, [0, eyeY + 0.006 * s, headMinZ + headRz * 0.48], hairRx * 0.96, headRy * 0.72, headRz * 0.60, headIdx, headIdx, 1, 14, 10);
    if (style.hair === "bob" || style.hair === "long") {
      const drop = style.hair === "long" ? 0.135 * s : 0.082 * s;
      appendEllipsoid(hairPrim, [0, eyeY - drop * 0.54, headMinZ + 0.036 * s], hairRx * 1.01, drop, 0.052 * s, headIdx, headIdx, 1, 16, 10);
      for (const sign of [-1, 1] as const) {
        appendEllipsoid(hairPrim, [sign * headRx * 0.91, eyeY - drop * 0.35, headCenter[2] - 0.006 * s], 0.022 * s, drop * 0.88, 0.036 * s, headIdx, headIdx, 1, 10, 8);
      }
    } else if (style.hair === "ponytail") {
      appendEllipsoid(hairPrim, [0, eyeY - 0.05 * s, headMinZ - 0.022 * s], 0.032 * s, 0.115 * s, 0.034 * s, headIdx, headIdx, 1, 10, 8, 0.34);
    }
  }

  if (style.facialHair === "chin_beard" || style.facialHair === "full_beard") {
    appendEllipsoid(hairPrim, [0, sb.chinY + 0.018 * s, sb.chinZ - 0.012 * s], headRx * 0.76, 0.046 * s, 0.060 * s, headIdx, headIdx, 1, 12, 8);
  }
  if (style.facialHair === "mustache" || style.facialHair === "full_beard") {
    appendBox(hairPrim, [0, eyeY - 0.046 * s, foreheadZ - 0.002 * s], 0.050 * s, 0.011 * s, 0.013 * s, headIdx);
  }

  // Headgear
  if (style.headgear === "galea" || style.headgear === "crest_helmet" || style.headgear === "helmet") {
    const bowlY = eyeY + 0.036 * s;
    const bowlRy = Math.max(0.084 * s, headTopY - bowlY + 0.013 * s);
    const bowlRx = headRx * 1.16;
    const bowlRz = headRz * 1.16;
    const bowlCenterZ = headCenter[2] - 0.004 * s;
    appendEllipsoid(hatPrim, [0, bowlY, bowlCenterZ], bowlRx, bowlRy, bowlRz, headIdx, headIdx, 1, 20, 12, 0, 0, 0, Math.PI * 0.58);
    const helmetCrownY = bowlY + bowlRy;
    appendBox(hatPrim, [0, eyeY - 0.018 * s, headMinZ - 0.018 * s], bowlRx * 2.02, 0.020 * s, 0.060 * s, headIdx);
    appendBox(crestBrassPrim, [0, eyeY + 0.034 * s, foreheadZ + 0.015 * s], bowlRx * 1.80, 0.015 * s, 0.034 * s, headIdx);
    if (style.headgear === "galea" || style.headgear === "crest_helmet") {
      for (const sign of [-1, 1] as const) {
        appendBox(hatPrim, [sign * headRx * 1.05, eyeY - 0.026 * s, headCenter[2] + 0.020 * s], 0.013 * s, 0.086 * s, 0.054 * s, headIdx);
      }
    }
    if (style.headgear === "crest_helmet") {
      // Solid curved brass crest-box seated flush onto the helmet crown + lower transverse horsehair crest (zero gap!)
      appendBox(crestBrassPrim, [0, helmetCrownY - 0.002 * s, bowlCenterZ], bowlRx * 1.18, 0.024 * s, 0.032 * s, headIdx);
      appendBox(crestBrassPrim, [0, helmetCrownY + 0.012 * s, bowlCenterZ], 0.044 * s, 0.026 * s, 0.030 * s, headIdx);
      appendEllipsoid(crestPlumePrim, [0, helmetCrownY + 0.032 * s, bowlCenterZ], bowlRx * 1.48, 0.048 * s, 0.028 * s, headIdx, headIdx, 1, 18, 10, 0, 0, 0, Math.PI * 0.72);
    }
  } else if (style.headgear === "stovepipe") {
    appendLoftedTube(hatPrim, [
      { center: [0, headTopY - 0.018 * s, headCenter[2]], rx: headRx * 1.65, rz: headRz * 1.55, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
      { center: [0, headTopY - 0.005 * s, headCenter[2]], rx: headRx * 1.65, rz: headRz * 1.55, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
    ], 20, [0, 0, 1], true, true);
    appendLoftedTube(hatPrim, [
      { center: [0, headTopY - 0.010 * s, headCenter[2]], rx: headRx * 1.08, rz: headRz * 1.04, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
      { center: [0, headTopY + 0.175 * s, headCenter[2]], rx: headRx * 1.15, rz: headRz * 1.10, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
    ], 20, [0, 0, 1], false, true);
  } else if (style.headgear !== "none") {
    appendEllipsoid(hatPrim, [0, headTopY - 0.012 * s, headCenter[2] - 0.008 * s], headRx * 1.22, 0.066 * s, headRz * 1.20, headIdx, headIdx, 1, 16, 10);
    if (style.headgear === "fedora" || style.headgear === "cap") {
      appendBox(hatPrim, [0, headTopY - 0.036 * s, headCenter[2] + (style.headgear === "cap" ? headRz * 0.72 : 0)], headRx * (style.headgear === "fedora" ? 2.8 : 2.0), 0.014 * s, headRz * (style.headgear === "fedora" ? 2.6 : 1.4), headIdx);
    }
  }

  return {
    primitives: [
      skinPrim,
      ...garmentPrims,
      eyeWhitePrim,
      eyeIrisPrim,
      hairPrim,
      hatPrim,
      crestBrassPrim,
      crestPlumePrim,
    ].filter((p) => p.indices.length > 0 && p.pos.length > 0),
    fittedCommunityAssets,
  };
}

/** Lightweight offline-only procedural fallback (used ONLY when `useProceduralOnly: true` or MakeHuman cache is absent). */
function buildProceduralFallbackPrimitives(
  req: CharacterCompileRequest,
  style: ReturnType<typeof resolveCharacterStyleDefaults>,
  worldPos: Record<UniversalBoneName, Vec3>
): PrimitiveBuilder[] {
  const bIdx = (name: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(name);
  const s = style.heightMeters / 1.78;
  const weight = clamp(req.weight ?? 0.48, 0.1, 0.95);
  const muscle = clamp(req.muscle ?? 0.52, 0.1, 0.95);
  const torsoScale = 1 + (weight - 0.5) * 0.20 + (muscle - 0.5) * 0.08;

  const skinPrim = makePrim("skin", parseHexColor(style.skinColor, "#d6a887"), 0.0, 0.60);
  const primaryPrim = makePrim(
    style.garment === "armor" ? "armor_metal" : "primary_garment",
    [1, 1, 1, 1],
    style.garment === "armor" ? 0.78 : 0.04,
    style.garment === "armor" ? 0.30 : 0.85,
    true,
    generateSurfaceTexturePng(style.garment === "armor" ? "armor_steel" : "wool", style.primaryColor)
  );
  const secondaryPrim = makePrim(
    "secondary_garment",
    [1, 1, 1, 1],
    0.03,
    0.86,
    true,
    generateSurfaceTexturePng("wool", style.secondaryColor)
  );
  const bootPrim = makePrim("leather_boots", [1, 1, 1, 1], 0.08, 0.56, false, generateSurfaceTexturePng("leather", style.bootColor));
  const hairPrim = makePrim("hair", parseHexColor(style.hairColor, "#2c2119"), 0.02, 0.88);
  const hatPrim = makePrim("headgear", parseHexColor(style.headgearColor, style.primaryColor), style.headgear === "galea" || style.headgear === "crest_helmet" ? 0.82 : 0.04, 0.34, true);

  const headP = worldPos.head;
  const neckP = worldPos.neck_01;
  const pelP = worldPos.pelvis;
  const sp1P = worldPos.spine_01;
  const sp2P = worldPos.spine_02;
  const sp3P = worldPos.spine_03;

  const headCenter: Vec3 = [headP[0], headP[1] + 0.092 * s, headP[2] + 0.006 * s];
  appendEllipsoid(skinPrim, headCenter, 0.084 * s, 0.110 * s, 0.095 * s, bIdx("head"), bIdx("head"), 1, 16, 10);
  appendLoftedTube(skinPrim, [
    { center: [neckP[0], neckP[1] - 0.03 * s, neckP[2]], rx: 0.056 * s, rz: 0.055 * s, boneA: bIdx("neck_01"), weightA: 0.65, boneB: bIdx("spine_03"), weightB: 0.35 },
    { center: [headP[0], headP[1] + 0.02 * s, headP[2]], rx: 0.054 * s, rz: 0.056 * s, boneA: bIdx("head"), weightA: 0.85, boneB: bIdx("neck_01"), weightB: 0.15 },
  ], 14);

  const hipRx = 0.158 * torsoScale * s;
  const waistRx = (style.gender === "female" ? 0.125 : 0.145) * torsoScale * s;
  const chestRx = (style.gender === "female" ? 0.155 : 0.175) * torsoScale * s;
  appendLoftedTube(primaryPrim, [
    { center: [pelP[0], pelP[1] - 0.16 * s, pelP[2]], rx: hipRx * 1.08, rz: 0.112 * s, boneA: bIdx("pelvis"), weightA: 0.9, boneB: bIdx("spine_01"), weightB: 0.1 },
    { center: sp1P, rx: waistRx, rz: 0.102 * s, boneA: bIdx("spine_01"), weightA: 0.85, boneB: bIdx("spine_02"), weightB: 0.15 },
    { center: sp2P, rx: chestRx, rz: 0.115 * s, boneA: bIdx("spine_02"), weightA: 0.8, boneB: bIdx("spine_03"), weightB: 0.2 },
    { center: [sp3P[0], sp3P[1] + 0.055 * s, sp3P[2]], rx: 0.078 * s, rz: 0.074 * s, boneA: bIdx("spine_03"), weightA: 0.85, boneB: bIdx("neck_01"), weightB: 0.15 },
  ], 18, [0, 0, 1], false, true);

  for (const side of ["l", "r"] as const) {
    const ua = worldPos[`upperarm_${side}`];
    const la = worldPos[`lowerarm_${side}`];
    const ha = worldPos[`hand_${side}`];
    const th = worldPos[`thigh_${side}`];
    const ca = worldPos[`calf_${side}`];
    const fo = worldPos[`foot_${side}`];
    appendLoftedTube(primaryPrim, [
      { center: ua, rx: 0.052 * s, rz: 0.052 * s, boneA: bIdx(`upperarm_${side}`), weightA: 0.75, boneB: bIdx(`clavicle_${side}`), weightB: 0.25 },
      { center: la, rx: 0.044 * s, rz: 0.044 * s, boneA: bIdx(`lowerarm_${side}`), weightA: 0.75, boneB: bIdx(`upperarm_${side}`), weightB: 0.25 },
      { center: ha, rx: 0.036 * s, rz: 0.036 * s, boneA: bIdx(`lowerarm_${side}`), weightA: 0.6, boneB: bIdx(`hand_${side}`), weightB: 0.4 },
    ], 12);
    appendEllipsoid(skinPrim, [ha[0], ha[1] - 0.04 * s, ha[2] + 0.01 * s], 0.025 * s, 0.05 * s, 0.032 * s, bIdx(`hand_${side}`), bIdx(`lowerarm_${side}`), 0.9, 8, 6);
    appendLoftedTube(secondaryPrim, [
      { center: [fo[0], 0.068 * s, fo[2]], rx: 0.050 * s, rz: 0.052 * s, boneA: bIdx(`calf_${side}`), weightA: 0.75, boneB: bIdx(`foot_${side}`), weightB: 0.25 },
      { center: ca, rx: 0.058 * s, rz: 0.058 * s, boneA: bIdx(`calf_${side}`), weightA: 0.7, boneB: bIdx(`thigh_${side}`), weightB: 0.3 },
      { center: th, rx: 0.082 * s, rz: 0.082 * s, boneA: bIdx(`thigh_${side}`), weightA: 0.75, boneB: bIdx("pelvis"), weightB: 0.25 },
    ], 14);
    appendEllipsoid(bootPrim, [fo[0], 0.046 * s, fo[2] + 0.046 * s], 0.048 * s, 0.046 * s, 0.125 * s, bIdx(`foot_${side}`), bIdx(`ball_${side}`), 0.75, 10, 8);
  }

  if (style.hair !== "bald") {
    appendEllipsoid(hairPrim, [0, headCenter[1] + 0.03 * s, headCenter[2] - 0.01 * s], 0.09 * s, 0.09 * s, 0.10 * s, bIdx("head"), bIdx("head"), 1, 14, 10, -0.1, 0, 0, Math.PI * 0.65);
  }
  if (style.headgear !== "none") {
    const topY = headCenter[1] + 0.11 * s;
    appendEllipsoid(hatPrim, [0, topY - 0.01 * s, headCenter[2]], 0.10 * s, 0.065 * s, 0.11 * s, bIdx("head"), bIdx("head"), 1, 14, 8);
  }

  return [skinPrim, primaryPrim, secondaryPrim, bootPrim, hairPrim, hatPrim].filter((p) => p.indices.length > 0);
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

function buildStandardAnimations(
  slots: UniversalAnimationSlot[],
  pelvisLocalPos: Vec3,
  isMakeHumanAPose: boolean
): BuiltAnimationClip[] {
  const unique = Array.from(new Set(slots));
  const out: BuiltAnimationClip[] = [];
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
        addRot("thigh_l", -s1 * 0.40 * amp, 0, -legAlign * 0.5);
        addRot("calf_l", Math.max(0, c1) * 0.56 * amp + 0.05, 0, 0);
        addRot("foot_l", -Math.max(0, c1) * 0.20 * amp, 0, 0);
        addRot("thigh_r", s1 * 0.40 * amp, 0, legAlign * 0.5);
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

    const tracks: BuiltAnimationTrack[] = [{ bone: "pelvis", path: "translation", times, values: pelvisTrans }];
    for (const [bone, values] of boneRotMap.entries()) {
      tracks.push({ bone, path: "rotation", times, values });
    }
    out.push({ name: slot, tracks });
  }
  return out;
}

/**
 * Spec-compliant pure-Node binary glTF 2.0 (`.glb`) serializer with embedded PBR PNG textures
 * (`images[]`, `samplers[]`, `textures[]`), 23-bone `skins[0]`, and `animations[]`.
 */
export function encodeGlb20(params: {
  name: string;
  primitives: PrimitiveBuilder[];
  boneWorldPos: Record<UniversalBoneName, Vec3>;
  animations: BuiltAnimationClip[];
}): { glb: Buffer; vertexCount: number; triangleCount: number; embeddedTextures: number } {
  const binParts: Buffer[] = [];
  let binByteOffset = 0;

  const bufferViews: Array<Record<string, unknown>> = [];
  const accessors: Array<Record<string, unknown>> = [];
  const images: Array<Record<string, unknown>> = [];
  const textures: Array<Record<string, unknown>> = [];
  const samplers: Array<Record<string, unknown>> = [];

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

  const addEmbeddedPngTexture = (pngBuf: Buffer): number => {
    if (samplers.length === 0) {
      samplers.push({
        magFilter: 9729, // LINEAR
        minFilter: 9987, // LINEAR_MIPMAP_LINEAR
        wrapS: 10497, // REPEAT
        wrapT: 10497, // REPEAT
      });
    }
    const bv = appendBufferView(pngBuf);
    const imgIdx = images.length;
    images.push({ bufferView: bv, mimeType: "image/png" });
    const texIdx = textures.length;
    textures.push({ sampler: 0, source: imgIdx });
    return texIdx;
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
    const acc: Record<string, unknown> = { bufferView: bv, componentType: 5126, count, type };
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
    accessors.push({ bufferView: bv, componentType: 5123, count: Math.floor(data.length / stride), type });
    return accessors.length - 1;
  };

  const addUint32IndicesAccessor = (data: Uint32Array): number => {
    const raw = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const bv = appendBufferView(raw, 34963);
    accessors.push({ bufferView: bv, componentType: 5125, count: data.length, type: "SCALAR" });
    return accessors.length - 1;
  };

  const materials: Array<Record<string, unknown>> = [];
  const gltfPrimitives: Array<Record<string, unknown>> = [];
  let totalVertices = 0;
  let totalTriangles = 0;

  for (const pb of params.primitives) {
    const matIdx = materials.length;
    const pbr: Record<string, unknown> = {
      baseColorFactor: pb.baseColor,
      metallicFactor: pb.metallic,
      roughnessFactor: pb.roughness,
    };
    if (pb.baseColorPng) {
      pbr.baseColorTexture = { index: addEmbeddedPngTexture(pb.baseColorPng) };
    }
    const matObj: Record<string, unknown> = {
      name: pb.name,
      pbrMetallicRoughness: pbr,
      ...(pb.doubleSided ? { doubleSided: true } : {}),
      ...(pb.alphaMode ? { alphaMode: pb.alphaMode } : {}),
      ...(pb.alphaCutoff !== undefined ? { alphaCutoff: pb.alphaCutoff } : {}),
    };
    if (pb.normalPng) {
      matObj.normalTexture = { index: addEmbeddedPngTexture(pb.normalPng) };
    }
    materials.push(matObj);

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
    const samplersAnim: Array<Record<string, unknown>> = [];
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
      const samplerIdx = samplersAnim.length;
      samplersAnim.push({ input: sharedInputAcc, interpolation: "LINEAR", output: outputAcc });
      channels.push({ sampler: samplerIdx, target: { node: nodeIdx, path: track.path } });
    }
    if (channels.length > 0) {
      gltfAnimations.push({ name: clip.name, samplers: samplersAnim, channels });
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
    ...(images.length > 0 ? { images, textures, samplers } : {}),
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

  return { glb, vertexCount: totalVertices, triangleCount: totalTriangles, embeddedTextures: textures.length };
}

/** Validate a binary glTF 2.0 buffer structurally (header, chunk lengths, JSON schema, skins, buffers). */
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
 * backed by real MakeHuman CC0 anatomy, real MakeHuman Community CC0 UV skin textures and `.mhclo`
 * artist-sculpted clothes/hair/boots (when online/cached), anatomical body-conformal garments with
 * embedded PBR PNG textures (ZERO pinched math tubes!), 23-bone skeleton, and embedded animations.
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

  /** Resolve optional Tier-2 MakeHuman Community CC0 skin texture + artist `.mhclo` hair/garments cleanly with timeout guard. */
  private async resolveCuratedCommunityAssets(
    req: CharacterCompileRequest,
    style: ReturnType<typeof resolveCharacterStyleDefaults>
  ): Promise<{
    skinPng?: Buffer;
    clothesAssets: ResolvedMakeHumanCommunityAsset[];
    hairAsset?: ResolvedMakeHumanCommunityAsset;
    bootsAsset?: ResolvedMakeHumanCommunityAsset;
  }> {
    const empty = { clothesAssets: [] as ResolvedMakeHumanCommunityAsset[] };
    if (!this.assets || req.offlineOnly || req.useProceduralOnly) return empty;

    const tryResolve = async (id: string): Promise<ResolvedMakeHumanCommunityAsset | null> => {
      try {
        return await Promise.race([
          this.assets!.resolveMakeHumanCommunityAsset(id),
          new Promise<null>((r) => setTimeout(() => r(null), 12_000)),
        ]);
      } catch {
        return null;
      }
    };

    // Curated verified SFW CC0 MakeHuman Community assets:
    // - Skin 1136 (Light Skin Male Bronze) / 1125 (Light Skin Female Natural)
    // - Hair 1669 (Blunt Bob CC0) for female bob hair when no headgear obscures it
    // - Boots 1738 (Ankle Boots Female) / 11 (Combat boots) so feet wear real sculpted footwear (zero bare-toe outlines!)
    // - Suit 1265 (Men's Suit Tie and Jacket CC0) for male suit_jacket, or 1194 (Wool Pants) for tailored trousers
    const skinId = style.gender === "female" ? "1125" : "1136";
    const hairId = style.hair === "bob" && style.headgear === "none" ? "1669" : null;
    const bootId = style.gender === "female" ? "1738" : "11";
    const explicitIds = Array.isArray(req.communityAssetIds)
      ? req.communityAssetIds.map((x) => String(x).trim()).filter((x) => /^[0-9]{1,8}$/.test(x)).slice(0, 5)
      : [];
    const autoClothesIds: string[] = [];
    if (explicitIds.length === 0) {
      if (style.garment === "suit_jacket" && style.gender !== "female") {
        autoClothesIds.push("1265");
      } else if (style.garment !== "armor" && style.garment !== "tunic" && style.garment !== "robe") {
        autoClothesIds.push("1194");
      }
    }

    const [skinRes, hairRes, bootRes, ...clothesRes] = await Promise.all([
      tryResolve(skinId),
      hairId ? tryResolve(hairId) : Promise.resolve(null),
      tryResolve(bootId),
      ...[...explicitIds, ...autoClothesIds].map(tryResolve),
    ]);

    let skinPng: Buffer | undefined;
    if (skinRes?.diskPaths.diffuse && fs.existsSync(skinRes.diskPaths.diffuse)) {
      const buf = fs.readFileSync(skinRes.diskPaths.diffuse);
      if (buf.byteLength > 32 && buf[0] === 0x89 && buf[1] === 0x50) skinPng = buf;
    }

    const clothesAssets: ResolvedMakeHumanCommunityAsset[] = [];
    let hairAsset: ResolvedMakeHumanCommunityAsset | undefined = hairRes ?? undefined;
    let bootsAsset: ResolvedMakeHumanCommunityAsset | undefined = bootRes ?? undefined;

    for (const item of clothesRes) {
      if (!item) continue;
      if (item.type === "skin" && item.diskPaths.diffuse && fs.existsSync(item.diskPaths.diffuse)) {
        const buf = fs.readFileSync(item.diskPaths.diffuse);
        if (buf.byteLength > 32 && buf[0] === 0x89 && buf[1] === 0x50) skinPng = buf;
      } else if (item.category.toLowerCase().includes("hair")) {
        hairAsset = item;
      } else if (/shoe|boot/i.test(item.category)) {
        bootsAsset = item;
      } else if (item.diskPaths.mhclo && item.diskPaths.obj) {
        clothesAssets.push(item);
      }
    }

    return { skinPng, clothesAssets, hairAsset, bootsAsset };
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
      v: 9,
      useMh: hasMakeHumanDisk,
      offlineOnly: Boolean(req.offlineOnly),
      communityAssetIds: req.communityAssetIds ?? [],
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
          embeddedTextures?: number;
          fittedCommunityAssets?: string[];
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
          embeddedTextures: meta.embeddedTextures ?? 0,
          fittedCommunityAssets: meta.fittedCommunityAssets ?? [],
          boneNames: [...UNIVERSAL_SKELETON_BONES],
          animationNames: meta.animationNames,
          voice: { ...cast, language: style.language },
          compileMs: Math.round(performance.now() - t0),
        };
      } catch {
        // Recompile cleanly if metadata file is stale/corrupt
      }
    }

    const mhBody = hasMakeHumanDisk ? buildMorphedMakeHumanBody(this.makehumanCacheDir, req, style) : null;
    const boneWorldPos = mhBody
      ? mhBody.boneWorldPos
      : computeSkeletonBindWorldPositions({
          heightMeters: style.heightMeters,
          gender: style.gender,
          weight: normalizedKey.weight,
          muscle: normalizedKey.muscle,
        });

    let primitives: PrimitiveBuilder[];
    let fittedCommunityAssets: string[] = [];

    if (mhBody) {
      const community = await this.resolveCuratedCommunityAssets(req, style);
      const built = buildMakeHumanConformalCharacter(style, mhBody, community);
      primitives = built.primitives;
      fittedCommunityAssets = built.fittedCommunityAssets;
    } else {
      primitives = buildProceduralFallbackPrimitives(req, style, boneWorldPos);
    }

    const pelvisLocalPos = v3Sub(boneWorldPos.pelvis, boneWorldPos.Root);
    const clips = buildStandardAnimations(animations, pelvisLocalPos, Boolean(mhBody));

    const { glb, vertexCount, triangleCount, embeddedTextures } = encodeGlb20({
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
    const source: "makehuman-cc0" | "procedural-skinned" = mhBody ? "makehuman-cc0" : "procedural-skinned";
    fs.writeFileSync(
      metaPath,
      JSON.stringify(
        { source, vertexCount, triangleCount, materialNames, embeddedTextures, fittedCommunityAssets, animationNames },
        null,
        2
      ),
      "utf-8"
    );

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
      embeddedTextures,
      fittedCommunityAssets,
      boneNames: [...UNIVERSAL_SKELETON_BONES],
      animationNames,
      voice: { ...cast, language: style.language },
      compileMs: Math.round(performance.now() - t0),
    };
  }
}
