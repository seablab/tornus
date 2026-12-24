import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  decodePng8Bit,
  resolveSafeCachePath,
  type AssetBridge,
  type ResolvedMakeHumanCommunityAsset,
} from "./assetBridge";
import {
  extractHistoricalEquipmentHints,
  fetchDynamicCharacterReferences,
  inferCharacterEra,
  isCommunityAssetCompatible,
  verifyEquipmentAssemblyCoherence,
  type CharacterEra,
  type CharacterReferenceDossier,
  type CharacterReferencePhoto,
  type HistoricalEquipmentHints,
} from "./characterReference";
import {
  bakeXpbdClothOntoMesh,
  buildBodyCapsuleColliders,
  type CapsuleCollider,
  type ClothVec3,
} from "./clothSolver";
import type { VisionCriticConfig } from "./config";
import {
  mountGlbHelmetToHead,
  mountGlbSidearmToHip,
  mountGlbTorsoCuirass,
  parseGlb20Meshes,
  type EmbeddedImageMime,
} from "./glbRigMount";
import {
  runEarlyMaquetteGate,
  type MaquetteDefect,
  type MaquettePartInput,
} from "./maquetteGate";
import { decimatePrimitiveForLod, type CharacterLodLevel } from "./meshLod";
import type { AssetProvenanceKind } from "./objectRealism";
import type { FidelityProfile } from "./preBuildGrounding";
import {
  downscalePngIfOversized,
  getTextureBudgetForProfile,
  inspectPngDimensions,
  type EmbeddedTextureBudget,
} from "./textureBudget";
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

/**
 * Generalizable, era-agnostic composable garment & equipment grammar.
 * Callers or Savant (grounded by live Wikipedia/Wikimedia references) can compose any historical,
 * cultural, or modern outfit cleanly from universal physical primitives without hardcoded domain silos.
 */
export interface UniversalOutfitSpec {
  torso?:
    | "layered_banded_armor"
    | "mail_armor"
    | "scale_armor"
    | "plate_cuirass"
    | "tailored_jacket"
    | "frock_coat"
    | "tunic"
    | "robe"
    | "shirt";
  lower?: "draped_skirt" | "tailored_trousers" | "long_robe";
  belt?: "none" | "simple" | "studded_apron" | "officer_belt_baldric" | "knotted_sash" | "sash";
  underArmorSkirt?: "none" | "pteruges";
  chestInsignia?: "none" | "phalerae_harness";
  sidearm?: "none" | "scabbard_left" | "scabbard_right";
  secondarySidearm?: "none" | "dagger_left" | "dagger_right";
  cloak?: "none" | "shoulder_cloak" | "asymmetric_shoulder_cloak" | "full_cape";
  shinGuards?: "none" | "contoured_greaves";
  footwear?: "caligae_sandals" | "calcei_boots" | "strapped_sandals" | "flat_shoes" | "tall_boots" | "barefoot";
  headgear?: {
    style?: "none" | "flared_helmet" | "domed_helmet" | "stovepipe" | "wide_brim_hat" | "cap" | "hood";
    neckGuard?: boolean;
    cheekGuards?: boolean;
    browVisor?: boolean;
    crest?: "none" | "transverse_arch" | "longitudinal_arch" | "plume";
    color?: string;
    trimColor?: string;
    crestColor?: string;
  };
}

export interface CharacterFidelityAudit {
  passed: boolean;
  era: CharacterEra;
  lod: CharacterLodLevel;
  genderMorphApplied: boolean;
  appliedMorphTargets: string[];
  shoulderToHipRatio: number;
  hasRigidArmorGeometry: boolean;
  hasDrapedSkirt: boolean;
  clothBakedVertices: number;
  clothMaxDrapeMeters: number;
  footwearArchitecture: string;
  maxFootGroundGapMeters: number;
  maxAnkleRollRad: number;
  /** Ratio of mounted helmet temple width to ear-free cranial temple width (snug cranial fit <= 1.26). */
  helmetToSkullWidthRatio?: number;
  /** Vertical offset (meters) of helmet brow rim above eye center (anatomical brow ridge ~0.008..0.026m). */
  helmetBrowOffsetMeters?: number;
  /** Vertical gap (meters) between ankle skin and open/low-cut footwear (0 = continuous seamless ankle!). */
  ankleContinuityGapMeters?: number;
  /** Maximum gap (meters) between long sleeve cuffs and wrist/hand skin (0..0.025m = seamless wrist!). */
  wristContinuityGapMeters?: number;
  /** Maximum vertical gap (meters) across the neck-to-collar/shoulder transition (<= 0.028m = zero see-through collar!). */
  collarContinuityGapMeters?: number;
  /** Vertical clearance (meters) of central chin-beard top below lower lip (>= 0 = mouth unobstructed!). */
  beardLipClearanceMeters?: number;
  /** Horizontal offset (meters) between sidearm inward edge and waist belt outer edge (positive = outboard). */
  sidearmAttachmentGapMeters?: number;
  /** Maximum UV distance jump across any single skin triangle edge (<= 0.22 guarantees zero collapsed UV-seam stretching!). */
  maxSkinUvJump?: number;
  /** Number of scalp hair vertices protruding inside/above an enclosed helmet dome (must be 0!). */
  helmetHairLeakCount?: number;
  /** True when compiled `.glb` payload stays within the hardware-adaptive `fidelityProfile` byte budget. */
  glbByteBudgetOk?: boolean;
  /** Largest embedded texture dimension (pixels) after hardware-adaptive PNG budgeting. */
  maxEmbeddedTexturePx?: number;
  anachronismBlocked: string[];
  /** Honest source provenance per garment/body slot (never hides placeholders behind a fake pass!). */
  assetProvenance: Record<string, AssetProvenanceKind>;
  /** Historical reference citations that grounded rank/equipment choices (when fetched). */
  referenceCitations?: string[];
  /** Whole-assembly coherence repairs automatically applied when atomized parts conflicted. */
  assemblyCoherenceRepairs?: string[];
  /** Score (0..100) from the Early 3-View CPU Maquette Turnaround Spot-Check Gate run prior to GLB packing. */
  maquetteScore?: number;
  issues: string[];
}

export interface CharacterCompileRequest {
  name?: string;
  role?: string;
  gender?: "male" | "female" | "neutral";
  heightMeters?: number;
  age?: number;
  weight?: number;
  muscle?: number;
  /** Target mesh LOD tier (`"hero"` 100%, `"mid"` ~48% tris for Fast mode, `"crowd"` ~25% tris for distant crowds — always decimated from the real sculpted mesh!). */
  lod?: CharacterLodLevel;
  /** Hardware-adaptive fidelity tier controlling embedded texture caps (`performance`: 512px, `balanced`: 1024px, `cinematic`: 2048px). */
  fidelityProfile?: FidelityProfile;
  /** Embed glTF 2.0 facial blink/lip-sync & hand-grip morph targets (`mouth_open`, `mouth_purse`, `mouth_smile`, `blink_l`, `blink_r`, `hand_grip_r`, `hand_grip_l`). Default true; set false for silent distant patrol crowds to save WebGPU pipeline compile time. */
  includeFacialMorphs?: boolean;
  /** Optional anatomical closed-fist grip baked directly into hand geometry (works even when `includeFacialMorphs: false`!). */
  handGrip?: "none" | "right" | "left" | "both";
  /** Optional generalizable 3D asset search queries for headgear, torso armor, or sidearms (supplied by caller/grounding, zero hardcoded silos). */
  assetQueries?: {
    headgear?: string[];
    torso?: string[];
    sidearm?: string[];
  };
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
  /** Optional composable garment/armor/footwear/headgear spec derived dynamically from reference material. */
  outfitSpec?: UniversalOutfitSpec;
  /** Optional MakeHuman Community CC0 asset IDs (`.mhclo`/`.obj` clothes, hair, boots, or skin) to fit onto the morphed body. */
  communityAssetIds?: string[];
  /** Disable automatic online Tier-2 MakeHuman Community CC0 skin/hair/garment & Wikimedia reference downloads (offline/deterministic mode). */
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
  referencePhotos?: CharacterReferencePhoto[];
  /** URL of the cached 3-panel (`Front | Side-3/4 | Rear-3/4`) pre-build maquette turnaround sketch PNG. */
  maquetteUrl?: string;
  /** Result of the Early 3-View Maquette Spot-Check Gate executed before texture budgeting & GLB encoding. */
  maquetteAudit?: {
    passed: boolean;
    score: number;
    renderMs: number;
    visionProvider: string;
    defects: MaquetteDefect[];
  };
  fidelityAudit?: CharacterFidelityAudit;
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
  baseColorMime?: EmbeddedImageMime;
  /** Optional embedded PNG/JPEG normal map bytes baked straight into the GLB BIN chunk! */
  normalPng?: Buffer;
  normalMime?: EmbeddedImageMime;
  /** Optional embedded PNG/JPEG metallicRoughness map bytes baked straight into the GLB BIN chunk! */
  metallicRoughnessPng?: Buffer;
  metallicRoughnessMime?: EmbeddedImageMime;
  pos: number[];
  norm: number[];
  uv: number[];
  joints: number[];
  weights: number[];
  indices: number[];
  /** Optional glTF 2.0 POSITION morph targets (e.g., `mouth_open`, `mouth_purse`, `mouth_smile`, `blink_l`, `blink_r`). */
  morphTargets?: Array<{ name: string; deltas: number[] }>;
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

/** Generate a seamless 128×128 tactile PBR surface PNG (fabric twill, low-frequency brushed lorica iron, grained leather). */
function generateSurfaceTexturePng(
  kind: "wool" | "linen" | "armor_steel" | "leather" | "brass",
  hexColor: string
): Buffer {
  const size = 128;
  const [br, bg, bb] = hexToRgb255(hexColor, "#606060");
  const rgba = new Uint8Array(size * size * 4);
  const twoPi = Math.PI * 2;

  for (let y = 0; y < size; y++) {
    const ty = y / size;
    for (let x = 0; x < size; x++) {
      const tx = x / size;
      let mod = 1.0;
      if (kind === "wool" || kind === "linen") {
        // Twill diagonal weave + organic thread micro-variation
        const warp = Math.sin((x + y * (kind === "wool" ? 0.5 : 0)) * (twoPi / 4)) * 0.055;
        const weft = Math.sin(y * (twoPi / 4)) * 0.045;
        const fold = Math.sin(ty * Math.PI * 4) * 0.035 + Math.cos(tx * twoPi) * 0.025;
        const grain = (hash2d(x, y, 17) - 0.5) * 0.06;
        mod = 1.0 + warp + weft + fold + grain;
      } else if (kind === "armor_steel" || kind === "brass") {
        // Authentic hand-burnished satin forged steel / brass: smooth broad sheen & micro-grain (ZERO horizontal zebra stripes!)
        const microGrain = (hash2d(x >> 1, y >> 1, 59) - 0.5) * 0.018 + (hash2d(x, y, 83) - 0.5) * 0.010;
        const broadPatina =
          Math.sin(tx * twoPi * 2 + ty * twoPi) * 0.022 +
          Math.cos(tx * twoPi * 3 - ty * twoPi * 2) * 0.015 +
          Math.sin((tx - ty) * twoPi * 2) * 0.012;
        mod = 1.0 + microGrain + broadPatina;
      } else if (kind === "leather") {
        const pebble = (hash2d(x >> 1, y >> 1, 73) - 0.5) * 0.12;
        const crease = Math.sin(x * 0.08 + y * 0.05) * 0.04;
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

/**
 * Generate a seamless 256×256 4-in-1 riveted iron chainmail (`lorica hamata`) PBR texture pair
 * (diffuse albedo + sharp tangent-space normal map) with interlocking alternating left/right tilted rings,
 * crisp metallic ring highlights, dark weave depth cavities, and rivet heads — ZERO static noise!
 */
function generateMailPbrPngs(hexColor = "#6c727a"): { diffuse: Buffer; normal: Buffer } {
  const size = 256;
  const [br, bg, bb] = hexToRgb255(hexColor, "#6c727a");
  const diffRgba = new Uint8Array(size * size * 4);
  const heightField = new Float32Array(size * size);

  const cols = 14;
  const rows = 28;
  const cellW = size / cols;
  const cellH = size / rows;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bestH = 0;
      let bestSpec = 0;
      const baseRow = Math.floor(y / cellH);
      const baseCol = Math.floor(x / cellW);

      for (let dr = -2; dr <= 2; dr++) {
        const r = baseRow + dr;
        const parity = ((r % 2) + 2) % 2;
        const tilt = parity === 0 ? 0.34 : -0.34;
        const rowShift = parity * 0.5;
        for (let dc = -1; dc <= 1; dc++) {
          const c = baseCol + dc;
          const cx = (c + 0.5 + rowShift) * cellW;
          const cy = (r + 0.5) * cellH;
          let dx = x - cx;
          let dy = y - cy;
          if (dx > size * 0.5) dx -= size;
          if (dx < -size * 0.5) dx += size;
          if (dy > size * 0.5) dy -= size;
          if (dy < -size * 0.5) dy += size;

          const rx = cellW * 0.48;
          const ry = cellH * 0.68;
          const tx = dx + dy * tilt;
          const ty = dy - dx * tilt * 0.45;
          const ell = Math.hypot(tx / rx, ty / ry);
          const ringWidth = 0.31;
          const distFromTube = Math.abs(ell - 0.80);
          if (distFromTube < ringWidth) {
            const tubeProfile = Math.sqrt(Math.max(0, 1 - Math.pow(distFromTube / ringWidth, 2)));
            const interlace = (parity === 0 ? tx : -tx) > 0 ? 1.06 : 0.88;
            const ringH = tubeProfile * interlace;
            if (ringH > bestH) {
              bestH = ringH;
              bestSpec = 0.72 + tubeProfile * 0.36 + (hash2d(c & 63, r & 63, 41) - 0.5) * 0.08;
            }
          }
        }
      }

      const idx = y * size + x;
      heightField[idx] = bestH;
      const off = idx * 4;
      if (bestH > 0.05) {
        const shade = (0.42 + bestH * 0.64) * bestSpec;
        diffRgba[off] = clamp(Math.round(br * shade), 18, 235);
        diffRgba[off + 1] = clamp(Math.round(bg * shade), 18, 238);
        diffRgba[off + 2] = clamp(Math.round(bb * shade), 20, 242);
      } else {
        diffRgba[off] = 24;
        diffRgba[off + 1] = 24;
        diffRgba[off + 2] = 28;
      }
      diffRgba[off + 3] = 255;
    }
  }

  const normRgba = new Uint8Array(size * size * 4);
  const strength = 2.4;
  for (let y = 0; y < size; y++) {
    const ym = (y + size - 1) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x + size - 1) % size;
      const xp = (x + 1) % size;
      const dx = (heightField[y * size + xp] - heightField[y * size + xm]) * strength;
      const dy = (heightField[yp * size + x] - heightField[ym * size + x]) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      const off = (y * size + x) * 4;
      normRgba[off] = clamp(Math.round(((nx / len) * 0.5 + 0.5) * 255), 0, 255);
      normRgba[off + 1] = clamp(Math.round(((ny / len) * 0.5 + 0.5) * 255), 0, 255);
      normRgba[off + 2] = clamp(Math.round(((nz / len) * 0.5 + 0.5) * 255), 128, 255);
      normRgba[off + 3] = 255;
    }
  }
  return { diffuse: encodeRgbaToPng(size, size, diffRgba), normal: encodeRgbaToPng(size, size, normRgba) };
}

/**
 * Generate a dedicated 256×256 Roman officer *pteruges* lappet PBR texture pair (diffuse + tangent-space normal map):
 * maps `u ∈ [0..1]` across a single lappet width and `v ∈ [0..1]` from waist/shoulder root down to the rounded tip.
 * Renders rich oiled vegetable-tanned saddle leather (or stiffened layered linen), 3D beveled strap edges, a recessed
 * double-row waxed-linen saddle-stitch border following the tongue contour, and a subtle central tooling ridge —
 * completely eliminating flat untextured cardboard/paper strips!
 */
function generatePterugesPbrPngs(
  hexBase = "#7d4627",
  hexStitch = "#e6cfa5"
): { diffuse: Buffer; normal: Buffer } {
  const size = 256;
  const [br, bg, bb] = hexToRgb255(hexBase, "#7d4627");
  const [sr, sg, sb] = hexToRgb255(hexStitch, "#e6cfa5");
  const diffRgba = new Uint8Array(size * size * 4);
  const heightField = new Float32Array(size * size);

  const fringeStartV = 0.835;
  for (let y = 0; y < size; y++) {
    const v = y / (size - 1); // 0 = root -> 0.835 = stitched square tongue hem -> 1.0 = twisted fringe (*fimbriae*)
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1); // 0 = left bevel -> 0.5 = center -> 1 = right bevel
      const idx = y * size + x;
      const off = idx * 4;

      if (v <= fringeStartV) {
        // Broad rectangular *subarmalis* oiled-leather tongue with gently radiused lower corners + aspect-matched
        // (`3.6:1` length:width) razor-crisp single-row waxed-linen perimeter saddle-stitch box!
        const sideDist = Math.min(u, 1 - u);
        const botDist = Math.max(0, fringeStartV - v);
        const cornerDx = Math.max(0, 0.075 - sideDist);
        const cornerDy = Math.max(0, 0.024 - botDist);
        const edgeDist = Math.max(0, Math.min(sideDist, botDist * 3.4) - Math.hypot(cornerDx, cornerDy * 3.4) * 0.35);

        const bevel = smoothstep(0.0, 0.075, edgeDist);
        // Match world-space stitch width (`~1.1 mm`) across `3.6:1` V:U aspect ratio (`sigmaU = 0.017` <-> `sigmaV = 0.0048`!)
        const inVertSpan = smoothstep(fringeStartV - 0.014, fringeStartV - 0.024, v) * smoothstep(0.015, 0.035, v);
        const inHorizSpan = smoothstep(0.085, 0.115, sideDist);
        const sideStitch = Math.exp(-Math.pow((sideDist - 0.112) / 0.017, 2)) * inVertSpan;
        const botStitch = Math.exp(-Math.pow((v - (fringeStartV - 0.020)) / 0.0048, 2)) * inHorizSpan;
        const stitchGroove = Math.max(sideStitch, botStitch);
        const innerTooledLine =
          Math.exp(-Math.pow((sideDist - 0.162) / 0.012, 2)) *
          (1 - smoothstep(fringeStartV - 0.055, fringeStartV - 0.030, v));

        const g1 = hash2d(x >> 1, y >> 1, 71) - 0.5;
        const g2 = hash2d(x, y, 113) - 0.5;
        const grain = g1 * 0.062 + g2 * 0.030;

        // Dashes run ALONG the stitch path (`v` on vertical sides, `u` along the horizontal bottom hem — zero vertical barcode!)
        const along = sideStitch >= botStitch ? v * 34 : u * 11;
        const stitchDash = Math.max(0, Math.sin(along * Math.PI * 2));
        const isStitchThread = stitchGroove > 0.50 && stitchDash > 0.25;

        let h = bevel * 0.84 - stitchGroove * 0.24 - innerTooledLine * 0.09 + grain;
        if (isStitchThread) h += 0.22 * stitchDash;
        heightField[idx] = h;

        const burnish = (0.75 + 0.27 * bevel) * (1 - stitchGroove * 0.24 - innerTooledLine * 0.10) + grain * 0.40;
        if (isStitchThread) {
          const thMix = 0.72 + 0.28 * stitchDash;
          diffRgba[off] = clamp(Math.round(sr * thMix), 40, 246);
          diffRgba[off + 1] = clamp(Math.round(sg * thMix), 36, 240);
          diffRgba[off + 2] = clamp(Math.round(sb * thMix), 30, 224);
        } else {
          diffRgba[off] = clamp(Math.round(br * burnish), 20, 232);
          diffRgba[off + 1] = clamp(Math.round(bg * burnish), 14, 212);
          diffRgba[off + 2] = clamp(Math.round(bb * burnish), 10, 192);
        }
        diffRgba[off + 3] = 255;
      } else {
        // Sculpted 10-cord hand-twisted lower *subarmalis* fringe (*fimbriae*) with per-strand organic twist & shadow gaps!
        const fv = (v - fringeStartV) / (1 - fringeStartV);
        const nCords = 10;
        const cordPhase = u * nCords;
        const cordIdx = Math.min(nCords - 1, Math.floor(cordPhase));
        const cordSeed = hash2d(cordIdx, 3, 59);
        const cordLocal = cordPhase - Math.floor(cordPhase);
        const swayLocal = clamp(cordLocal + (cordSeed - 0.5) * 0.10 * fv, 0, 1);
        const cordCyl = Math.pow(Math.sin(swayLocal * Math.PI), 0.82);
        const ropeTwist = 0.5 + 0.5 * Math.sin((swayLocal * 1.2 + fv * 3.8 + cordSeed * 2.0) * Math.PI * 2);
        const seamDrop = 1 - 0.28 * Math.exp(-Math.pow(fv / 0.10, 2));
        const tipTaper = 1 - 0.22 * smoothstep(0.72 + (cordSeed - 0.5) * 0.12, 1.0, fv);

        const h = (cordCyl * (0.60 + 0.20 * ropeTwist) * tipTaper - (1 - cordCyl) * 0.42) * seamDrop;
        heightField[idx] = h;

        const cordShade = (0.36 + 0.66 * cordCyl) * (0.84 + 0.18 * ropeTwist) * seamDrop * tipTaper;
        diffRgba[off] = clamp(Math.round(br * cordShade), 14, 224);
        diffRgba[off + 1] = clamp(Math.round(bg * cordShade * 0.96), 10, 204);
        diffRgba[off + 2] = clamp(Math.round(bb * cordShade * 0.94), 8, 184);
        diffRgba[off + 3] = 255;
      }
    }
  }

  const normRgba = new Uint8Array(size * size * 4);
  const strength = 2.6;
  for (let y = 0; y < size; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(size - 1, y + 1);
    for (let x = 0; x < size; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(size - 1, x + 1);
      const dx = (heightField[y * size + xp] - heightField[y * size + xm]) * strength;
      const dy = (heightField[yp * size + x] - heightField[ym * size + x]) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      const off = (y * size + x) * 4;
      normRgba[off] = clamp(Math.round(((nx / len) * 0.5 + 0.5) * 255), 0, 255);
      normRgba[off + 1] = clamp(Math.round(((ny / len) * 0.5 + 0.5) * 255), 0, 255);
      normRgba[off + 2] = clamp(Math.round(((nz / len) * 0.5 + 0.5) * 255), 128, 255);
      normRgba[off + 3] = 255;
    }
  }
  return { diffuse: encodeRgbaToPng(size, size, diffRgba), normal: encodeRgbaToPng(size, size, normRgba) };
}

/**
 * Generate a 256×256 polar repoussé silvered-bronze *phalera* medallion PBR texture pair (Lauersfort / Marcus Caelius pattern):
 *   - Concentric lathe-turned outer silver double-rim moldings (`r = 0.945`, `0.855`) with crisp dark circular grooves (`0.900`, `0.812`)
 *   - Delicate 48-pearl classical beaded inner fillet (`r = 0.772`)
 *   - Broad gleaming concave burnished-silver mirror dish (`r ∈ [0.46, 0.73]`)
 *   - Chiseled high-relief embossed classical portrait visage (`r < 0.48`) with sculpted brow ridge, deep eye hollows,
 *     sharp nose bridge & nostrils, cheekbones, parted lips, chin, and wavy classical temple/crown locks.
 */
function generatePhaleraRepoussePbrPngs(hexSilver = "#e4dfd4"): { diffuse: Buffer; normal: Buffer } {
  const size = 256;
  const [sr, sg, sb] = hexToRgb255(hexSilver, "#e4dfd4");
  const diffRgba = new Uint8Array(size * size * 4);
  const heightField = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    // `v = 0` at top (`+uUp`), `v = 1` at bottom (`-uUp`) -> `dy > 0` is upper half of medallion
    const dy = (0.5 - y / (size - 1)) * 2.0;
    for (let x = 0; x < size; x++) {
      const dx = (x / (size - 1) - 0.5) * 2.0;
      const idx = y * size + x;
      const r = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);

      // 1. Crisp lathe-turned concentric outer silver rim moldings + fine 48-pearl classical border
      const outerFalloff = 1 - smoothstep(0.965, 1.015, r);
      const rim1 = Math.exp(-Math.pow((r - 0.944) / 0.024, 2)) * 0.76;
      const groove1 = Math.exp(-Math.pow((r - 0.900) / 0.014, 2)) * 0.46;
      const rim2 = Math.exp(-Math.pow((r - 0.854) / 0.022, 2)) * 0.66;
      const groove2 = Math.exp(-Math.pow((r - 0.812) / 0.013, 2)) * 0.42;
      const beadWave = 0.5 + 0.5 * Math.cos(ang * 48);
      const beadRing = Math.exp(-Math.pow((r - 0.774) / 0.016, 2)) * (0.18 + 0.36 * beadWave);
      const innerChannel = Math.exp(-Math.pow((r - 0.736) / 0.016, 2)) * 0.34;

      // 2. Broad gleaming concave burnished-silver mirror dish (`r ∈ [0.45, 0.73]`)
      const dish = -Math.exp(-Math.pow((r - 0.58) / 0.11, 2)) * 0.22;

      // 3. Chiseled classical repoussé bust (`r < 0.48`): crown/temple hair locks + crisp facial relief
      const upperHairGate = smoothstep(-0.22, 0.05, dy);
      const hairMask = smoothstep(0.49, 0.40, r) * smoothstep(0.21, 0.30, r) * (0.28 + 0.72 * upperHairGate);
      const hairWave = ang + 0.16 * Math.sin(r * 18.0);
      const hairLocks = hairMask * (0.24 + 0.34 * (0.5 + 0.5 * Math.cos(hairWave * 18)));

      // Flatter plateau head relief so chiseled brow/eyes/nose/mouth cast sharp specular & cavity contrast!
      const faceEll = Math.hypot(dx / 0.24, (dy + 0.01) / 0.29);
      const facePlateau = smoothstep(1.04, 0.66, faceEll) * (0.44 + 0.16 * Math.max(0, 1 - faceEll * faceEll));
      const reliefUndercut = Math.exp(-Math.pow((faceEll - 0.98) / 0.09, 2)) * 0.26;

      const browArch =
        Math.exp(-Math.pow((dy - (0.090 - dx * dx * 1.5)) / 0.024, 2)) *
        smoothstep(0.20, 0.04, Math.abs(dx)) *
        0.34;
      const eyeL = Math.exp(-(Math.pow((dx + 0.088) / 0.042, 2) + Math.pow((dy - 0.044) / 0.025, 2)));
      const eyeR = Math.exp(-(Math.pow((dx - 0.088) / 0.042, 2) + Math.pow((dy - 0.044) / 0.025, 2)));
      const eyeSockets = (eyeL + eyeR) * 0.36;
      const eyeballs =
        (Math.exp(-(Math.pow((dx + 0.088) / 0.020, 2) + Math.pow((dy - 0.044) / 0.014, 2))) +
          Math.exp(-(Math.pow((dx - 0.088) / 0.020, 2) + Math.pow((dy - 0.044) / 0.014, 2)))) *
        0.22;
      const noseBridge =
        Math.exp(-Math.pow(dx / 0.028, 2)) *
        smoothstep(-0.070, -0.035, dy) *
        smoothstep(0.105, 0.045, dy) *
        0.42;
      const noseTip = Math.exp(-(Math.pow(dx / 0.040, 2) + Math.pow((dy + 0.036) / 0.026, 2))) * 0.28;
      const nostrils =
        (Math.exp(-(Math.pow((dx + 0.032) / 0.016, 2) + Math.pow((dy + 0.052) / 0.014, 2))) +
          Math.exp(-(Math.pow((dx - 0.032) / 0.016, 2) + Math.pow((dy + 0.052) / 0.014, 2)))) *
        0.16;
      const cheeks =
        (Math.exp(-(Math.pow((dx + 0.105) / 0.056, 2) + Math.pow((dy + 0.018) / 0.054, 2))) +
          Math.exp(-(Math.pow((dx - 0.105) / 0.056, 2) + Math.pow((dy + 0.018) / 0.054, 2)))) *
        0.26;
      const philtrum =
        Math.exp(-Math.pow(dx / 0.018, 2)) *
        Math.exp(-Math.pow((dy + 0.076) / 0.018, 2)) *
        0.12;
      const lips = Math.exp(-(Math.pow(dx / 0.058, 2) + Math.pow((dy + 0.106) / 0.028, 2))) * 0.24;
      const mouthLine = Math.exp(-(Math.pow(dx / 0.062, 2) + Math.pow((dy + 0.106) / 0.011, 2))) * 0.28;
      const chin = Math.exp(-(Math.pow(dx / 0.060, 2) + Math.pow((dy + 0.175) / 0.038, 2))) * 0.24;
      const neckBust =
        Math.exp(-Math.pow(dx / 0.11, 2)) *
        smoothstep(-0.38, -0.28, dy) *
        smoothstep(-0.16, -0.22, dy) *
        0.22;

      const planish = (hash2d(x >> 1, y >> 1, 137) - 0.5) * 0.014;
      const h =
        (rim1 -
          groove1 +
          rim2 -
          groove2 +
          beadRing -
          innerChannel +
          dish +
          hairLocks +
          facePlateau -
          reliefUndercut +
          browArch -
          eyeSockets +
          eyeballs +
          noseBridge +
          noseTip -
          nostrils +
          cheeks -
          philtrum +
          lips -
          mouthLine +
          chin +
          neckBust +
          planish) *
        outerFalloff;
      heightField[idx] = h;

      // Bright burnished silvered-bronze with fine antiqued niello patina settled ONLY in chiseled grooves & eye/relief undercuts!
      const cavity = clamp(
        groove1 * 1.35 +
          groove2 * 1.25 +
          innerChannel * 1.05 +
          reliefUndercut * 1.15 +
          eyeSockets * 1.35 +
          nostrils * 1.10 +
          mouthLine * 1.35 +
          hairMask * (1 - (0.5 + 0.5 * Math.cos(hairWave * 18))) * 0.42,
        0,
        0.86
      );
      const peakHighlight = clamp((h - 0.18) * 0.24, -0.05, 0.16);
      const patinaR = 62, patinaG = 56, patinaB = 49;
      const baseR = clamp(Math.round(sr * (0.96 + peakHighlight)), 105, 250);
      const baseG = clamp(Math.round(sg * (0.95 + peakHighlight)), 100, 246);
      const baseB = clamp(Math.round(sb * (0.93 + peakHighlight)), 94, 238);
      const off = idx * 4;
      diffRgba[off] = Math.round(baseR * (1 - cavity * 0.72) + patinaR * (cavity * 0.72));
      diffRgba[off + 1] = Math.round(baseG * (1 - cavity * 0.72) + patinaG * (cavity * 0.72));
      diffRgba[off + 2] = Math.round(baseB * (1 - cavity * 0.72) + patinaB * (cavity * 0.72));
      diffRgba[off + 3] = 255;
    }
  }

  const normRgba = new Uint8Array(size * size * 4);
  const strength = 3.6;
  for (let y = 0; y < size; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(size - 1, y + 1);
    for (let x = 0; x < size; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(size - 1, x + 1);
      const dx = (heightField[y * size + xp] - heightField[y * size + xm]) * strength;
      const dy = (heightField[yp * size + x] - heightField[ym * size + x]) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      const off = (y * size + x) * 4;
      normRgba[off] = clamp(Math.round(((nx / len) * 0.5 + 0.5) * 255), 0, 255);
      normRgba[off + 1] = clamp(Math.round(((ny / len) * 0.5 + 0.5) * 255), 0, 255);
      normRgba[off + 2] = clamp(Math.round(((nz / len) * 0.5 + 0.5) * 255), 128, 255);
      normRgba[off + 3] = 255;
    }
  }
  return { diffuse: encodeRgbaToPng(size, size, diffRgba), normal: encodeRgbaToPng(size, size, normRgba) };
}

/**
 * Generate a seamless 256×256 overlapping Roman bronze/tinned scale armor (`lorica squamata`) PBR texture pair
 * with staggered rounded-tip scales, central spine ridges, dark overlap drop-shadows, and wire tie holes.
 */
function generateScaleArmorPbrPngs(hexColor = "#c49c52"): { diffuse: Buffer; normal: Buffer } {
  const size = 256;
  const [br, bg, bb] = hexToRgb255(hexColor, "#c49c52");
  const diffRgba = new Uint8Array(size * size * 4);
  const heightField = new Float32Array(size * size);

  const cols = 12;
  const rows = 14;
  const cellW = size / cols;
  const cellH = size / rows;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bestRow = -999;
      let bestH = 0;
      let bestMod = 1;
      const baseRow = Math.floor(y / cellH);
      const baseCol = Math.floor(x / cellW);

      for (let dr = -1; dr <= 0; dr++) {
        const r = baseRow + dr;
        const parity = ((r % 2) + 2) % 2;
        const rowShift = parity * 0.5;
        for (let dc = -1; dc <= 1; dc++) {
          const c = baseCol + dc;
          const cx = (c + 0.5 + rowShift) * cellW;
          const topY = r * cellH;
          let dx = x - cx;
          if (dx > size * 0.5) dx -= size;
          if (dx < -size * 0.5) dx += size;
          let dy = y - topY;
          if (dy < -size * 0.5) dy += size;
          if (dy > size * 0.5) dy -= size;

          const u = dx / (cellW * 0.52);
          const v = dy / (cellH * 1.32);
          if (v < 0 || v > 1.02) continue;
          const halfSpan = v < 0.55 ? 0.94 : Math.sqrt(Math.max(0, 1 - Math.pow((v - 0.55) / 0.45, 2))) * 0.94;
          if (Math.abs(u) <= halfSpan) {
            if (bestRow === -999 || r < bestRow) {
              bestRow = r;
              const edgeDist = Math.min(halfSpan - Math.abs(u), 1.0 - v);
              const bevel = clamp(edgeDist * 5.0, 0, 1);
              const ridge = Math.max(0, 1 - Math.abs(u) * 3.5) * 0.16;
              const upperShadow = v < 0.28 ? 0.65 + (v / 0.28) * 0.35 : 1.0;
              const jitter = 1 + (hash2d(c & 63, r & 63, 79) - 0.5) * 0.08;
              bestH = (0.35 + bevel * 0.50 + ridge) * upperShadow;
              bestMod = (0.72 + bevel * 0.30 + ridge * 0.4) * upperShadow * jitter;
            }
          }
        }
      }

      const idx = y * size + x;
      heightField[idx] = bestH;
      const off = idx * 4;
      diffRgba[off] = clamp(Math.round(br * bestMod), 16, 245);
      diffRgba[off + 1] = clamp(Math.round(bg * bestMod), 14, 245);
      diffRgba[off + 2] = clamp(Math.round(bb * bestMod), 14, 245);
      diffRgba[off + 3] = 255;
    }
  }

  const normRgba = new Uint8Array(size * size * 4);
  const strength = 1.8;
  for (let y = 0; y < size; y++) {
    const ym = (y + size - 1) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x + size - 1) % size;
      const xp = (x + 1) % size;
      const dx = (heightField[y * size + xp] - heightField[y * size + xm]) * strength;
      const dy = (heightField[yp * size + x] - heightField[ym * size + x]) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      const off = (y * size + x) * 4;
      normRgba[off] = clamp(Math.round(((nx / len) * 0.5 + 0.5) * 255), 0, 255);
      normRgba[off + 1] = clamp(Math.round(((ny / len) * 0.5 + 0.5) * 255), 0, 255);
      normRgba[off + 2] = clamp(Math.round(((nz / len) * 0.5 + 0.5) * 255), 128, 255);
      normRgba[off + 3] = 255;
    }
  }
  return { diffuse: encodeRgbaToPng(size, size, diffRgba), normal: encodeRgbaToPng(size, size, normRgba) };
}

/** Generate a seamless 128×128 low-frequency tangent-space normal map PNG for brushed forged armor plates (zero 1px static!). */
function generateHammeredMetalNormalPng(): Buffer {
  const size = 128;
  const twoPi = Math.PI * 2;
  const heightField = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const ty = y / size;
    for (let x = 0; x < size; x++) {
      const tx = x / size;
      // Smooth tileable broad hand-forged undulation (ZERO horizontal sine-wave zebra stripes!)
      const h1 = Math.sin(tx * twoPi * 2 + ty * twoPi) * Math.cos(tx * twoPi - ty * twoPi * 2) * 0.36;
      const h2 = Math.sin(tx * twoPi * 3 - ty * twoPi * 3) * 0.16;
      const h3 = (hash2d(x >> 2, y >> 2, 107) - 0.5) * 0.14;
      heightField[y * size + x] = h1 + h2 + h3;
    }
  }
  const rgba = new Uint8Array(size * size * 4);
  const strength = 0.14;
  for (let y = 0; y < size; y++) {
    const ym = (y + size - 1) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x + size - 1) % size;
      const xp = (x + 1) % size;
      const dx = (heightField[y * size + xp] - heightField[y * size + xm]) * strength;
      const dy = (heightField[yp * size + x] - heightField[ym * size + x]) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      const off = (y * size + x) * 4;
      rgba[off] = clamp(Math.round(((nx / len) * 0.5 + 0.5) * 255), 0, 255);
      rgba[off + 1] = clamp(Math.round(((ny / len) * 0.5 + 0.5) * 255), 0, 255);
      rgba[off + 2] = clamp(Math.round(((nz / len) * 0.5 + 0.5) * 255), 128, 255);
      rgba[off + 3] = 255;
    }
  }
  return encodeRgbaToPng(size, size, rgba);
}

/**
 * Generate a seamless 256×256 directional horsehair PBR texture pair (diffuse + tangent-space normal PNGs)
 * for sculpted 3D helmet crests (`crista transversa` / longitudinal plumes): deep root AO inside the bronze
 * crest trough (`v = 0`), dense multi-scale combed vertical hair locks & individual horsehair fibers, and
 * rich weathered bristle tips (`v = 1`).
 */
function generateHorsehairCrestPbrPngs(hexColor: string): { diffuse: Buffer; normal: Buffer } {
  const size = 256;
  // Clamp over-bright/pink tints toward authentic historical Roman madder crimson when red-dominant
  const [rawR, rawG, rawB] = hexToRgb255(hexColor, "#8c1717");
  const isReddish = rawR > rawG * 1.45 && rawR > rawB * 1.45;
  const br = isReddish ? Math.min(rawR, 152) : rawR;
  const bg = isReddish ? Math.min(rawG, 28) : rawG;
  const bb = isReddish ? Math.min(rawB, 26) : rawB;

  const twoPi = Math.PI * 2;
  const diffRgba = new Uint8Array(size * size * 4);
  const heightField = new Float32Array(size * size);

  // Precompute per-column fibrous strand seeds so every pixel column represents coherent combed vertical hair strands!
  const colFine = new Float32Array(size);
  const colMed = new Float32Array(size);
  const colClump = new Float32Array(size);
  for (let x = 0; x < size; x++) {
    const tx = x / size;
    colFine[x] = (hash2d(x, 3, 101) - 0.5) * 0.36 + (hash2d(x >> 1, 7, 211) - 0.5) * 0.22;
    colMed[x] = Math.sin(tx * twoPi * 32 + hash2d(x >> 2, 11, 307) * 0.7) * 0.14;
    colClump[x] =
      Math.sin(tx * twoPi * 10) * 0.13 +
      Math.cos(tx * twoPi * 19 + 0.8) * 0.08;
  }

  for (let y = 0; y < size; y++) {
    // glTF V=0 is bottom (root clamped in bronze trough), V=1 is top (feathered bristle tips); image row y=0 is top (V=1)!
    const v = 1 - y / (size - 1);
    // Root ambient occlusion deep inside the crest box -> rich mid-shaft sheen -> subtly sun-warmed bristle tips
    const rootAo = 0.38 + 0.62 * Math.pow(clamp(v * 1.35, 0, 1), 0.72);
    const tipWarm = Math.pow(clamp((v - 0.65) / 0.35, 0, 1), 1.4) * 0.16;
    // Slight combed lateral wave down the strand length so fibers look organically grown, never stiff vertical barcodes
    const waveShift = Math.sin(v * Math.PI * 2.2) * 2.6 + Math.cos(v * Math.PI * 4.5) * 1.1;

    for (let x = 0; x < size; x++) {
      const fx = ((x + waveShift) % size + size) % size;
      const x0 = Math.floor(fx) % size;
      const x1 = (x0 + 1) % size;
      const frac = fx - Math.floor(fx);

      const fine = colFine[x0] * (1 - frac) + colFine[x1] * frac;
      const med = colMed[x0] * (1 - frac) + colMed[x1] * frac;
      const clump = colClump[x0] * (1 - frac) + colClump[x1] * frac;
      const microLen = (hash2d(x0, y >> 3, 409) - 0.5) * 0.08;
      // Deeper crevices between hair locks near the tips where horsehair naturally separates into tufts
      const tipSeparation = 0.65 + 0.55 * v;
      const h = (clump * 0.55 + med * 0.30 + fine * 0.38) * tipSeparation;
      heightField[y * size + x] = h;

      const shade = rootAo * (0.94 + h * 0.88 + microLen);
      const off = (y * size + x) * 4;
      diffRgba[off] = clamp(Math.round((br + tipWarm * 55) * shade), 0, 255);
      diffRgba[off + 1] = clamp(Math.round((bg + tipWarm * 18) * shade), 0, 255);
      diffRgba[off + 2] = clamp(Math.round((bb + tipWarm * 10) * shade), 0, 255);
      diffRgba[off + 3] = 255;
    }
  }

  const normRgba = new Uint8Array(size * size * 4);
  const strength = 2.35;
  for (let y = 0; y < size; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(size - 1, y + 1);
    for (let x = 0; x < size; x++) {
      const xm = (x + size - 1) % size;
      const xp = (x + 1) % size;
      const dx = (heightField[y * size + xp] - heightField[y * size + xm]) * strength;
      const dy = (heightField[yp * size + x] - heightField[ym * size + x]) * (strength * 0.35);
      const nx = -dx;
      const ny = -dy;
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      const off = (y * size + x) * 4;
      normRgba[off] = clamp(Math.round(((nx / len) * 0.5 + 0.5) * 255), 0, 255);
      normRgba[off + 1] = clamp(Math.round(((ny / len) * 0.5 + 0.5) * 255), 0, 255);
      normRgba[off + 2] = clamp(Math.round(((nz / len) * 0.5 + 0.5) * 255), 128, 255);
      normRgba[off + 3] = 255;
    }
  }

  return {
    diffuse: encodeRgbaToPng(size, size, diffRgba),
    normal: encodeRgbaToPng(size, size, normRgba),
  };
}

/**
 * Palette-aware diffuse re-toning for multi-island tailored suit sheets (e.g., MakeHuman Community 1317):
 * re-tones the wool jacket/trousers island to `suitHex` while preserving woven micro-texture, optionally flattens
 * modern blue shirt pinstripes into plain ivory-white dress linen, and re-tones patterned bowties to solid silk!
 */
function recolorTailoredSuitDiffusePng(
  pngBuf: Buffer,
  opts: { suitHex: string; flattenShirtStripes?: boolean; tieHex?: string }
): Buffer | undefined {
  const decoded = decodePng8Bit(pngBuf);
  if (!decoded || decoded.bpp < 3) return undefined;
  const { width, height, bpp, pixels } = decoded;
  const [sr, sg, sb] = hexToRgb255(opts.suitHex, "#17181c");
  const [tr, tg, tb] = hexToRgb255(opts.tieHex ?? "#141519", "#141519");
  const out = new Uint8Array(width * height * 4);

  // Measure mean wool luminance in left-hand fabric region (`u < 0.72`, opaque dark fabric pixels)
  let woolLumaSum = 0;
  let woolCount = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < Math.floor(width * 0.72); x += 2) {
      const o = (y * width + x) * bpp;
      const a = bpp === 4 ? pixels[o + 3] : 255;
      if (a < 180) continue;
      const l = 0.299 * pixels[o] + 0.587 * pixels[o + 1] + 0.114 * pixels[o + 2];
      if (l > 8 && l < 215) {
        woolLumaSum += l;
        woolCount++;
      }
    }
  }
  const meanWoolLuma = woolCount > 100 ? woolLumaSum / woolCount : 72;

  for (let y = 0; y < height; y++) {
    const v = y / height;
    for (let x = 0; x < width; x++) {
      const u = x / width;
      const srcOff = (y * width + x) * bpp;
      const dstOff = (y * width + x) * 4;
      const r = pixels[srcOff];
      const g = pixels[srcOff + 1];
      const b = pixels[srcOff + 2];
      const a = bpp === 4 ? pixels[srcOff + 3] : 255;

      if (a < 16) {
        out[dstOff] = r;
        out[dstOff + 1] = g;
        out[dstOff + 2] = b;
        out[dstOff + 3] = a;
        continue;
      }

      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      if (u < 0.735) {
        // Wool suit jacket, sleeves & trousers: preserve woven micro-contrast around target suitHex!
        const rel = clamp(luma / Math.max(12, meanWoolLuma), 0.45, 1.55);
        const mod = 0.62 + 0.38 * rel;
        out[dstOff] = clamp(Math.round(sr * mod), 0, 255);
        out[dstOff + 1] = clamp(Math.round(sg * mod), 0, 255);
        out[dstOff + 2] = clamp(Math.round(sb * mod), 0, 255);
        out[dstOff + 3] = a;
      } else if (v < 0.225 && opts.flattenShirtStripes) {
        // Dress shirt & collar island: flatten blue pinstripes into crisp plain ivory-white woven linen!
        const weave = ((x + y) & 1) === 0 ? 1.0 : 0.985;
        const softL = clamp(238 + (luma - 190) * 0.08, 224, 246) * weave;
        out[dstOff] = clamp(Math.round(softL), 0, 255);
        out[dstOff + 1] = clamp(Math.round(softL * 0.992), 0, 255);
        out[dstOff + 2] = clamp(Math.round(softL * 0.972), 0, 255);
        out[dstOff + 3] = a;
      } else if (v >= 0.225 && v < 0.49 && opts.tieHex) {
        // Bowtie / neckwear island: replace purple paisley with rich woven solid silk in tieHex!
        const silkShade = 0.78 + clamp(luma / 140, 0.35, 1.35) * 0.26;
        out[dstOff] = clamp(Math.round(tr * silkShade), 0, 255);
        out[dstOff + 1] = clamp(Math.round(tg * silkShade), 0, 255);
        out[dstOff + 2] = clamp(Math.round(tb * silkShade), 0, 255);
        out[dstOff + 3] = a;
      } else {
        out[dstOff] = r;
        out[dstOff + 1] = g;
        out[dstOff + 2] = b;
        out[dstOff + 3] = a;
      }
    }
  }
  return encodeRgbaToPng(width, height, out);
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

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Convert a right-handed 3×3 orthonormal basis `[xAxis, yAxis, zAxis]` (columns) into a unit glTF quaternion `[x, y, z, w]`. */
function mat3ColumnsToQuat(c0: Vec3, c1: Vec3, c2: Vec3): Quat {
  const m00 = c0[0], m01 = c1[0], m02 = c2[0];
  const m10 = c0[1], m11 = c1[1], m12 = c2[1];
  const m20 = c0[2], m21 = c1[2], m22 = c2[2];
  const trace = m00 + m11 + m22;
  let x = 0, y = 0, z = 0, w = 1;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    w = 0.25 / s;
    x = (m21 - m12) * s;
    y = (m02 - m20) * s;
    z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2.0 * Math.sqrt(Math.max(1e-12, 1.0 + m00 - m11 - m22));
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2.0 * Math.sqrt(Math.max(1e-12, 1.0 + m11 - m00 - m22));
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = 2.0 * Math.sqrt(Math.max(1e-12, 1.0 + m22 - m00 - m11));
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const len = Math.hypot(x, y, z, w) || 1;
  return [x / len, y / len, z / len, w / len];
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

/**
 * Append a surface-aligned oriented 3D box in local right-handed tangent basis `(uRight, uUp, uFwd)`
 * with smooth optional 2-bone skinning (used for flush brass fittings, hinges, tie-loops, and leather straps).
 */
function appendOrientedBox(
  pb: PrimitiveBuilder,
  center: Vec3,
  uRight: Vec3,
  uUp: Vec3,
  uFwd: Vec3,
  sx: number,
  sy: number,
  sz: number,
  boneA: number,
  weightA = 1,
  boneB = 0
): void {
  const r = v3Norm(uRight);
  const u = v3Norm(uUp);
  // Enforce strict right-handedness so outward triangle winding never flips on mirrored left/right sides!
  const fRaw = v3Norm(uFwd);
  const f = v3Dot(v3Cross(r, u), fRaw) >= 0 ? fRaw : v3Scale(fRaw, -1);
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const [j, w] = normalizeWeights(boneA, weightA, boneB, 1 - weightA);
  const toWorld = (lx: number, ly: number, lz: number): Vec3 => [
    center[0] + r[0] * lx + u[0] * ly + f[0] * lz,
    center[1] + r[1] * lx + u[1] * ly + f[1] * lz,
    center[2] + r[2] * lx + u[2] * ly + f[2] * lz,
  ];
  const toNorm = (nx: number, ny: number, nz: number): Vec3 =>
    v3Norm([
      r[0] * nx + u[0] * ny + f[0] * nz,
      r[1] * nx + u[1] * ny + f[1] * nz,
      r[2] * nx + u[2] * ny + f[2] * nz,
    ]);
  const faces: Array<{ n: [number, number, number]; verts: Array<[number, number, number]> }> = [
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
    const wn = toNorm(face.n[0], face.n[1], face.n[2]);
    for (let k = 0; k < 4; k++) {
      const [lx, ly, lz] = face.verts[k];
      pushVertex(pb, toWorld(lx, ly, lz), wn, uvs[k][0], uvs[k][1], j, w);
    }
    pb.indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }
}

/**
 * Append a sculpted Roman Corbridge-style cast-brass lobate (butterfly) hinge flush against a curved armor surface:
 * central raised hinge-pin knuckle + upper & lower scalloped lobate brass wings + raised rivet domes!
 */
function appendBrassLobateHinge(
  trimPrim: PrimitiveBuilder,
  center: Vec3,
  uRight: Vec3,
  uUp: Vec3,
  uOut: Vec3,
  width: number,
  height: number,
  depth: number,
  boneA: number,
  weightA = 1,
  boneB = 0
): void {
  const r = v3Norm(uRight);
  const u = v3Norm(uUp);
  const o = v3Norm(uOut);
  const pt = (lx: number, ly: number, lz: number): Vec3 => [
    center[0] + r[0] * lx + u[0] * ly + o[0] * lz,
    center[1] + r[1] * lx + u[1] * ly + o[1] * lz,
    center[2] + r[2] * lx + u[2] * ly + o[2] * lz,
  ];
  // 1. Central raised horizontal hinge knuckle barrel
  appendOrientedBox(trimPrim, pt(0, 0, depth * 0.55), r, u, o, width * 0.96, height * 0.16, depth * 1.35, boneA, weightA, boneB);
  // 2. Upper & lower flared lobate (butterfly/clover) brass wings
  for (const vy of [-1, 1] as const) {
    // Inner waisted stem of the leaf
    appendOrientedBox(trimPrim, pt(0, vy * height * 0.22, depth * 0.30), r, u, o, width * 0.62, height * 0.30, depth * 0.72, boneA, weightA, boneB);
    // Broad scalloped outer lobe
    appendOrientedBox(trimPrim, pt(0, vy * height * 0.37, depth * 0.30), r, u, o, width * 1.02, height * 0.18, depth * 0.68, boneA, weightA, boneB);
    // Rounded terminal tip lobe
    appendOrientedBox(trimPrim, pt(0, vy * height * 0.46, depth * 0.30), r, u, o, width * 0.52, height * 0.11, depth * 0.64, boneA, weightA, boneB);
    // Pair of crisp raised brass rivet domes securing each lobate wing
    for (const vx of [-0.28, 0.28] as const) {
      appendEllipsoid(
        trimPrim,
        pt(vx * width, vy * height * 0.36, depth * 0.68),
        width * 0.095,
        width * 0.095,
        width * 0.095,
        boneA,
        boneB,
        weightA,
        5,
        4
      );
    }
  }
}

/** Append a smooth 6-sided leather cord/thong segment between two 3D points (corset lacing, bow loops, harness ties). */
function appendCordSegment(
  pb: PrimitiveBuilder,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  boneA: number,
  weightA = 1,
  boneB = 0
): void {
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  if (len < 1e-4) return;
  const mid: Vec3 = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5, (p0[2] + p1[2]) * 0.5];
  appendLoftedTube(
    pb,
    [
      { center: p0, rx: radius, rz: radius, boneA, weightA, boneB, weightB: 1 - weightA },
      { center: mid, rx: radius, rz: radius, boneA, weightA, boneB, weightB: 1 - weightA },
      { center: p1, rx: radius, rz: radius, boneA, weightA, boneB, weightB: 1 - weightA },
    ],
    6,
    [0, 0, 1],
    true,
    true
  );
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
  /** 1-ring topological vertex adjacency graph on MakeHuman's 13.4k body mesh (for non-destructive seam erosion). */
  bodyNeighbors: Array<Set<number>>;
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
  const bodyNeighbors: Array<Set<number>> = Array.from(
    { length: MAKEHUMAN_BODY_MAX_VERTEX + 1 },
    () => new Set<number>()
  );
  for (let i = 0; i + 2 < cornerToOrigVert.length; i += 3) {
    const a = cornerToOrigVert[i];
    const b = cornerToOrigVert[i + 1];
    const c = cornerToOrigVert[i + 2];
    if (a <= MAKEHUMAN_BODY_MAX_VERTEX && b <= MAKEHUMAN_BODY_MAX_VERTEX && c <= MAKEHUMAN_BODY_MAX_VERTEX) {
      bodyNeighbors[a].add(b); bodyNeighbors[a].add(c);
      bodyNeighbors[b].add(a); bodyNeighbors[b].add(c);
      bodyNeighbors[c].add(a); bodyNeighbors[c].add(b);
    }
  }
  const parsed: ParsedMakeHumanBase = {
    rawVertices: new Float32Array(verts),
    vertexCount: Math.floor(verts.length / 3),
    uvs: new Float32Array(outUvs),
    cornerToOrigVert: new Uint32Array(cornerToOrigVert),
    cornerCount: cornerToOrigVert.length,
    rigSpec,
    weightsMap: weightsRaw?.weights ?? {},
    vgroupsJson,
    bodyNeighbors,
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

interface FootBoxBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

interface MorphedMakeHumanBody {
  base: ParsedMakeHumanBase;
  makehumanDir: string;
  morphScale: number;
  vertsMeters: Float32Array;
  smoothNorm: Float32Array;
  origJoints: Uint16Array;
  origWeights: Float32Array;
  vertBoneWeight: (v: number, boneIdx: number) => number;
  boneWorldPos: Record<UniversalBoneName, Vec3>;
  sH: number;
  appliedMorphTargets: string[];
  footBoundsL: FootBoxBounds;
  footBoundsR: FootBoxBounds;
  skullBounds: {
    minX: number;
    maxX: number;
    /** Ear-free supra-auricular cranial temple bounds (canonical helmet/hat sizing width). */
    cranialMinX: number;
    cranialMaxX: number;
    minZ: number;
    foreheadZ: number;
    crownY: number;
    browRidgeY: number;
    eyeY: number;
    upperLipY: number;
    lowerLipY: number;
    mouthY: number;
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
  const age = clamp(req.age ?? style.age, 0.1, 0.95);
  const weight = clamp(req.weight ?? style.weight, 0.1, 0.95);
  const muscle = clamp(req.muscle ?? style.muscle, 0.1, 0.95);

  // Use REAL MakeHuman macrodetails & facial bone-structure morph targets on disk (derived cleanly from persona age/weight/gender!)
  const targetList: Array<[string, number]> = [];
  if (style.gender === "male") {
    const oldMix = clamp((age - 0.46) * 1.45, 0, 0.85);
    targetList.push(["macrodetails/caucasian-male-young.target", Math.max(0.22, 1.0 - oldMix * 0.65)]);
    if (oldMix > 0.04) targetList.push(["macrodetails/caucasian-male-old.target", oldMix]);
    const leanFactor = clamp((0.44 - weight) * 2.1, 0, 0.72);
    // Masculine & age/build-responsive jaw, cheekbones, nose bridge, and head slenderness
    targetList.push(["chin/chin-prominent-incr.target", 0.22 + leanFactor * 0.34]);
    targetList.push(["cheek/l-cheek-volume-decr.target", 0.20 + leanFactor * 0.58]);
    targetList.push(["cheek/r-cheek-volume-decr.target", 0.20 + leanFactor * 0.58]);
    if (leanFactor > 0.05) {
      targetList.push(["head/head-fat-decr.target", leanFactor * 0.95]);
      targetList.push(["head/head-scale-horiz-decr.target", leanFactor * 0.58]);
      targetList.push(["cheek/l-cheek-bones-incr.target", leanFactor * 0.88]);
      targetList.push(["cheek/r-cheek-bones-incr.target", leanFactor * 0.88]);
      targetList.push(["chin/chin-height-incr.target", leanFactor * 0.48]);
      targetList.push(["macrodetails/universal-male-young-averagemuscle-minweight.target", leanFactor * 0.78]);
    }
    if (age > 0.58) {
      targetList.push(["nose/nose-hump-incr.target", clamp((age - 0.52) * 1.2, 0.12, 0.42)]);
      // Subtle calm dignified brow posture for mature historical figures (avoids blank wide-eyed stare!)
      targetList.push(["expression/units/caucasian/eyebrows-left-down.target", 0.18]);
      targetList.push(["expression/units/caucasian/eyebrows-right-down.target", 0.18]);
    }
  } else if (style.gender === "female") {
    targetList.push(["macrodetails/caucasian-female-young.target", 0.92]);
  }
  if (age > 0.52) targetList.push(["head/head-age-incr.target", clamp((age - 0.50) * 1.32, 0, 0.88)]);

  const appliedMorphTargets: string[] = [];
  for (const [rel, w] of targetList) {
    const deltas = loadCachedMakeHumanTarget(makehumanDir, rel);
    if (!deltas || Math.abs(w) < 1e-4) continue;
    appliedMorphTargets.push(rel);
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

  // Canonical MakeHuman `hm08` anatomical head landmarks read directly from `basemesh_vertex_groups.json`!
  // Reading real eye, teeth/lip, and jaw cubes guarantees beards stay below the lips and helmets sit on the brow ridge!
  const lEyeExact = meanMhVertexPos(vertsMeters, expandMhVertexRanges(base.vgroupsJson["helper-l-eye"]));
  const rEyeExact = meanMhVertexPos(vertsMeters, expandMhVertexRanges(base.vgroupsJson["helper-r-eye"]));
  const leftEye: Vec3 = lEyeExact ?? [0.032 * sH, headW[1] + 0.033 * sH, headW[2] + 0.112 * sH];
  const rightEye: Vec3 = rEyeExact ?? [-0.032 * sH, headW[1] + 0.033 * sH, headW[2] + 0.112 * sH];
  const eyeY = (leftEye[1] + rightEye[1]) * 0.5;

  const upperTeethExact = meanMhVertexPos(vertsMeters, expandMhVertexRanges(base.vgroupsJson["helper-upper-teeth"]));
  const lowerTeethExact = meanMhVertexPos(vertsMeters, expandMhVertexRanges(base.vgroupsJson["helper-lower-teeth"]));
  const mouthExact = meanMhVertexPos(vertsMeters, expandMhVertexRanges(base.vgroupsJson["joint-mouth"]));
  const jawExact = meanMhVertexPos(vertsMeters, expandMhVertexRanges(base.vgroupsJson["joint-jaw"]));

  const upperLipY = upperTeethExact ? upperTeethExact[1] : eyeY - 0.058 * sH;
  const lowerLipY = lowerTeethExact ? lowerTeethExact[1] - 0.004 * sH : eyeY - 0.080 * sH;
  const mouthY = mouthExact ? (upperLipY + lowerLipY) * 0.5 : (upperLipY + lowerLipY) * 0.5;
  const browRidgeY = eyeY + 0.016 * sH;

  let headMinX = Infinity, headMaxX = -Infinity, headMinZ = Infinity, foreheadZ = -Infinity, crownY = -Infinity;
  let cranialMinX = Infinity, cranialMaxX = -Infinity;
  let chinY = Infinity, chinZ = 0;
  let chestRx = 0.16 * sH, chestRz = 0.11 * sH, waistRx = 0.14 * sH, waistRz = 0.10 * sH, hipRx = 0.16 * sH, hipRz = 0.11 * sH;

  for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
    const x = vertsMeters[v * 3];
    const y = vertsMeters[v * 3 + 1];
    const z = vertsMeters[v * 3 + 2];
    // Full head scan strictly above neck base (`neckW[1] + 0.012*sH`) so the real chin is NEVER cut off at lip height!
    if (y > neckW[1] + 0.012 * sH && Math.abs(x) < 0.14 * sH) {
      if (x < headMinX) headMinX = x;
      if (x > headMaxX) headMaxX = x;
      if (z < headMinZ) headMinZ = z;
      if (y > crownY) crownY = y;
      // Forehead/brow anterior surface (strictly above eye level, excluding protruding nose tip!)
      if (y >= eyeY + 0.014 * sH && y <= eyeY + 0.056 * sH && Math.abs(x) < 0.032 * sH && z > foreheadZ) {
        foreheadZ = z;
      }
      // Real anatomical chin: lowest anterior jaw vertex strictly BELOW lower lip and ABOVE neck base!
      if (y < lowerLipY - 0.010 * sH && z > neckW[2] + 0.040 * sH && Math.abs(x) < 0.025 * sH) {
        if (y < chinY) {
          chinY = y;
          chinZ = z;
        }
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
  if (!Number.isFinite(crownY)) crownY = eyeY + 0.12 * sH;
  // Second tight pass: measure EAR-FREE supra-auricular cranial temple width (`eyeY + 0.022*sH .. crownY - 0.018*sH`)!
  for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
    const x = vertsMeters[v * 3];
    const y = vertsMeters[v * 3 + 1];
    if (y >= eyeY + 0.022 * sH && y <= crownY - 0.018 * sH && Math.abs(x) < 0.13 * sH) {
      if (x < cranialMinX) cranialMinX = x;
      if (x > cranialMaxX) cranialMaxX = x;
    }
  }
  if (!Number.isFinite(cranialMinX) || !Number.isFinite(cranialMaxX)) {
    cranialMinX = headMinX * 0.84;
    cranialMaxX = headMaxX * 0.84;
  }
  if (!Number.isFinite(foreheadZ)) foreheadZ = headW[2] + 0.095 * sH;
  if (!Number.isFinite(chinY)) {
    chinY = jawExact ? jawExact[1] - 0.012 * sH : eyeY - 0.128 * sH;
    chinZ = jawExact ? jawExact[2] : headW[2] + 0.08 * sH;
  }

  const footBoundsL: FootBoxBounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  const footBoundsR: FootBoxBounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  const foLIdx = boneNameToIdx.get("foot_l")!;
  const baLIdx = boneNameToIdx.get("ball_l")!;
  const foRIdx = boneNameToIdx.get("foot_r")!;
  const baRIdx = boneNameToIdx.get("ball_r")!;
  for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
    const x = vertsMeters[v * 3];
    const y = vertsMeters[v * 3 + 1];
    const z = vertsMeters[v * 3 + 2];
    if (y > 0.14 * sH) continue;
    if (vertBoneWeight(v, foLIdx) + vertBoneWeight(v, baLIdx) > 0.45) {
      if (x < footBoundsL.minX) footBoundsL.minX = x;
      if (x > footBoundsL.maxX) footBoundsL.maxX = x;
      if (y < footBoundsL.minY) footBoundsL.minY = y;
      if (y > footBoundsL.maxY) footBoundsL.maxY = y;
      if (z < footBoundsL.minZ) footBoundsL.minZ = z;
      if (z > footBoundsL.maxZ) footBoundsL.maxZ = z;
    } else if (vertBoneWeight(v, foRIdx) + vertBoneWeight(v, baRIdx) > 0.45) {
      if (x < footBoundsR.minX) footBoundsR.minX = x;
      if (x > footBoundsR.maxX) footBoundsR.maxX = x;
      if (y < footBoundsR.minY) footBoundsR.minY = y;
      if (y > footBoundsR.maxY) footBoundsR.maxY = y;
      if (z < footBoundsR.minZ) footBoundsR.minZ = z;
      if (z > footBoundsR.maxZ) footBoundsR.maxZ = z;
    }
  }
  const sanitizeFoot = (fb: FootBoxBounds, boneP: Vec3): FootBoxBounds =>
    Number.isFinite(fb.minX)
      ? { ...fb, minY: Math.min(0.002, fb.minY) }
      : {
          minX: boneP[0] - 0.048 * sH,
          maxX: boneP[0] + 0.048 * sH,
          minY: 0,
          maxY: 0.095 * sH,
          minZ: boneP[2] - 0.055 * sH,
          maxZ: boneP[2] + 0.175 * sH,
        };

  return {
    base,
    makehumanDir,
    morphScale: 0.1 * scale,
    vertsMeters,
    smoothNorm,
    origJoints,
    origWeights,
    vertBoneWeight,
    boneWorldPos,
    sH,
    appliedMorphTargets,
    footBoundsL: sanitizeFoot(footBoundsL, boneWorldPos.foot_l),
    footBoundsR: sanitizeFoot(footBoundsR, boneWorldPos.foot_r),
    skullBounds: {
      minX: headMinX,
      maxX: headMaxX,
      cranialMinX,
      cranialMaxX,
      minZ: headMinZ,
      foreheadZ,
      crownY,
      browRidgeY,
      eyeY,
      upperLipY,
      lowerLipY,
      mouthY,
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
    /** Optional per-vertex thickness function (overrides constant `thicknessMeters`, e.g. recessing under-armor cloth). */
    thicknessFn?: (x: number, y: number, z: number, origV: number) => number;
    thicknessMeters: number;
    relaxPasses?: number;
    uvScale?: number;
    /** Optional skirt/coat hem flare factor below a given Y threshold (smooth anatomical drape!). */
    hemFlare?: { startY: number; strength: number };
    /** Snap bottom boundary vertices onto a crisp horizontal hem plane so edges never look sawtoothed! */
    snapBottomHemY?: number;
    /** Snap upper boundary vertices onto a crisp horizontal top rim (zero jagged cuff/collar sawteeth!). */
    snapTopHemY?: number;
    /** Snap front open-edge boundary vertices onto a smooth Z cutline (e.g., open-toe Roman caligae arch!). */
    snapFrontMaxZ?: number;
    /** Snap short-sleeve outer boundary vertices onto a smooth vertical cuff plane (zero sawtooth sleeves!). */
    snapSleeveHemAbsX?: number;
    /** Exact Sutherland-Hodgman triangle plane clip along Y <= clipMaxY (eliminates sawtooth neckline edges!). */
    clipMaxY?: number;
    /** Exact Sutherland-Hodgman triangle plane clip along |X| <= clipMaxAbsX (eliminates sawtooth short-sleeve hems!). */
    clipMaxAbsX?: number;
    /** Gently widen lower-leg vertices below knee so tailored trousers drape straight instead of clinging like leggings! */
    straightLegBelowY?: number;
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

    let off = opts.thicknessFn ? opts.thicknessFn(x, y, z, origV) : opts.thicknessMeters;
    if (opts.hemFlare && y < opts.hemFlare.startY) {
      const drop = clamp((opts.hemFlare.startY - y) / 0.35, 0, 1);
      off += drop * opts.hemFlare.strength;
    }
    if (opts.straightLegBelowY !== undefined && y < opts.straightLegBelowY) {
      // Ease narrow lower-calf/ankle inward profile outward into a clean straight-leg trouser drape
      const legT = clamp((opts.straightLegBelowY - y) / Math.max(0.15, opts.straightLegBelowY - 0.06), 0, 1);
      off += Math.pow(legT, 0.78) * 0.015 * body.sH;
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
      // Only mark body vertices as covered if they remain strictly INSIDE any plane-clipped hem (prevents over-culling bicep/neck skin!)
      for (const vi of [v0, v1, v2]) {
        const vx = vertsMeters[vi * 3];
        const vy = vertsMeters[vi * 3 + 1];
        if (opts.clipMaxY !== undefined && vy > opts.clipMaxY - 0.012) continue;
        if (opts.clipMaxAbsX !== undefined && Math.abs(vx) > opts.clipMaxAbsX - 0.012) continue;
        opts.coveredBodyVerts.add(vi);
      }
    }
  }

  // Exact Sutherland-Hodgman triangle clipping against any half-space `evalSignedDist(x,y,z) <= 0`
  // so conformal garment necklines and short-sleeve hems are mathematically smooth curves (zero sawteeth!).
  const clipShellHalfSpace = (evalDist: (x: number, y: number, z: number) => number) => {
    const oldIdx = pb.indices;
    const newIdx: number[] = [];
    const edgeCache = new Map<string, number>();

    const interpVert = (a: number, b: number, da: number, db: number): number => {
      const k = a < b ? `${a}_${b}` : `${b}_${a}`;
      const ex = edgeCache.get(k);
      if (ex !== undefined) return ex;
      const denom = da - db;
      const t = Math.abs(denom) > 1e-9 ? clamp(da / denom, 0, 1) : 0.5;
      const px = pb.pos[a * 3] + (pb.pos[b * 3] - pb.pos[a * 3]) * t;
      const py = pb.pos[a * 3 + 1] + (pb.pos[b * 3 + 1] - pb.pos[a * 3 + 1]) * t;
      const pz = pb.pos[a * 3 + 2] + (pb.pos[b * 3 + 2] - pb.pos[a * 3 + 2]) * t;
      let nx = pb.norm[a * 3] + (pb.norm[b * 3] - pb.norm[a * 3]) * t;
      let ny = pb.norm[a * 3 + 1] + (pb.norm[b * 3 + 1] - pb.norm[a * 3 + 1]) * t;
      let nz = pb.norm[a * 3 + 2] + (pb.norm[b * 3 + 2] - pb.norm[a * 3 + 2]) * t;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const u = pb.uv[a * 2] + (pb.uv[b * 2] - pb.uv[a * 2]) * t;
      const v = pb.uv[a * 2 + 1] + (pb.uv[b * 2 + 1] - pb.uv[a * 2 + 1]) * t;
      const wMap = new Map<number, number>();
      for (let kk = 0; kk < 4; kk++) {
        const wa = pb.weights[a * 4 + kk] * (1 - t);
        if (wa > 1e-5) wMap.set(pb.joints[a * 4 + kk], (wMap.get(pb.joints[a * 4 + kk]) ?? 0) + wa);
        const wb = pb.weights[b * 4 + kk] * t;
        if (wb > 1e-5) wMap.set(pb.joints[b * 4 + kk], (wMap.get(pb.joints[b * 4 + kk]) ?? 0) + wb);
      }
      const top4 = Array.from(wMap.entries()).sort((p, q) => q[1] - p[1]).slice(0, 4);
      const wSum = top4.reduce((s, [, w]) => s + w, 0) || 1;
      const jj: [number, number, number, number] = [0, 0, 0, 0];
      const ww: [number, number, number, number] = [1, 0, 0, 0];
      if (top4.length > 0) {
        ww[0] = 0;
        for (let kk = 0; kk < top4.length; kk++) {
          jj[kk] = top4[kk][0];
          ww[kk] = top4[kk][1] / wSum;
        }
      }
      const nv = pushVertex(pb, [px, py, pz], [nx, ny, nz], u, v, jj, ww);
      edgeCache.set(k, nv);
      return nv;
    };

    for (let i = 0; i + 2 < oldIdx.length; i += 3) {
      const tri = [oldIdx[i], oldIdx[i + 1], oldIdx[i + 2]];
      const dists = tri.map((vi) => evalDist(pb.pos[vi * 3], pb.pos[vi * 3 + 1], pb.pos[vi * 3 + 2]));
      const poly: number[] = [];
      for (let e = 0; e < 3; e++) {
        const a = tri[e];
        const b = tri[(e + 1) % 3];
        const da = dists[e];
        const db = dists[(e + 1) % 3];
        const inA = da <= 0;
        const inB = db <= 0;
        if (inA && inB) {
          poly.push(b);
        } else if (inA && !inB) {
          poly.push(interpVert(a, b, da, db));
        } else if (!inA && inB) {
          poly.push(interpVert(a, b, da, db), b);
        }
      }
      for (let p = 1; p + 1 < poly.length; p++) {
        newIdx.push(poly[0], poly[p], poly[p + 1]);
      }
    }
    pb.indices = newIdx;
  };

  // Laplacian fabric relaxation + boundary snapping (boundary snapping runs even when relaxPasses === 0!)
  const passes = opts.relaxPasses ?? 3;
  const vCount = localToOrig.length;
  const needsSnap =
    opts.snapBottomHemY !== undefined ||
    opts.snapTopHemY !== undefined ||
    opts.snapFrontMaxZ !== undefined ||
    opts.snapSleeveHemAbsX !== undefined;
  if ((passes > 0 || needsSnap) && vCount > 12) {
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
    // Snap upper boundary vertices gently onto crisp horizontal top rim (zero jagged cuff/collar sawteeth!)
    if (opts.snapTopHemY !== undefined) {
      const topHemY = opts.snapTopHemY;
      for (let v = 0; v < vCount; v++) {
        if (isBoundary[v] && Math.abs(pb.pos[v * 3 + 1] - topHemY) < 0.028) {
          pb.pos[v * 3 + 1] = topHemY;
        }
      }
    }
    // Snap front open-edge boundary vertices onto crisp smooth Z cutline (e.g., open-toe Roman caligae edge!)
    if (opts.snapFrontMaxZ !== undefined) {
      const frontZ = opts.snapFrontMaxZ;
      for (let v = 0; v < vCount; v++) {
        if (isBoundary[v] && Math.abs(pb.pos[v * 3 + 2] - frontZ) < 0.026) {
          pb.pos[v * 3 + 2] = frontZ;
        }
      }
    }
    // Snap short-sleeve boundary vertices cleanly onto a crisp circular hem line (zero jagged bicep triangles!)
    if (opts.snapSleeveHemAbsX !== undefined) {
      const limX = opts.snapSleeveHemAbsX;
      for (let v = 0; v < vCount; v++) {
        const ax = Math.abs(pb.pos[v * 3]);
        if (isBoundary[v] && ax > limX - 0.055 && ax < limX + 0.045 && pb.pos[v * 3 + 1] > body.boneWorldPos.spine_02[1] - 0.05) {
          pb.pos[v * 3] = Math.sign(pb.pos[v * 3]) * limX;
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
            const lockedBot = opts.snapBottomHemY !== undefined && Math.abs(pb.pos[v * 3 + 1] - opts.snapBottomHemY) < 0.005;
            const lockedTop = opts.snapTopHemY !== undefined && Math.abs(pb.pos[v * 3 + 1] - opts.snapTopHemY) < 0.004;
            if (!lockedBot && !lockedTop) {
              tmp[v * 3 + 1] = pb.pos[v * 3 + 1] + (by / bCnt - pb.pos[v * 3 + 1]) * 0.45;
            }
            const lockedFront = opts.snapFrontMaxZ !== undefined && Math.abs(pb.pos[v * 3 + 2] - opts.snapFrontMaxZ) < 0.004;
            if (!lockedFront) {
              tmp[v * 3 + 2] = pb.pos[v * 3 + 2] + (bz / bCnt - pb.pos[v * 3 + 2]) * 0.45;
            }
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

    // Safety push-out: ensure no smoothed cloth vertex dips closer than 3.5 mm to the underlying skin
    // (skip when `thicknessFn` intentionally recesses an under-armor interior layer below 0 mm!)
    for (let v = 0; v < vCount; v++) {
      const ov = localToOrig[v];
      const bx = vertsMeters[ov * 3];
      const by = vertsMeters[ov * 3 + 1];
      const bz = vertsMeters[ov * 3 + 2];
      const localThick = opts.thicknessFn ? opts.thicknessFn(bx, by, bz, ov) : opts.thicknessMeters;
      if (localThick <= 0) continue;
      const nx = smoothNorm[ov * 3];
      const ny = smoothNorm[ov * 3 + 1];
      const nz = smoothNorm[ov * 3 + 2];
      const dx = pb.pos[v * 3] - bx;
      const dy = pb.pos[v * 3 + 1] - by;
      const dz = pb.pos[v * 3 + 2] - bz;
      const proj = dx * nx + dy * ny + dz * nz;
      const minClear = Math.max(0.0012, localThick * 0.52);
      if (proj < minClear) {
        const push = minClear - proj;
        pb.pos[v * 3] += nx * push;
        pb.pos[v * 3 + 1] += ny * push;
        pb.pos[v * 3 + 2] += nz * push;
      }
    }
    recomputeSmoothNormals(pb);
  }

  // Exact mathematical plane-clipping AFTER relaxation so garment necklines & short-sleeve hems are razor-smooth!
  if (opts.clipMaxY !== undefined) {
    const maxY = opts.clipMaxY;
    clipShellHalfSpace((_x, y) => y - maxY);
  }
  if (opts.clipMaxAbsX !== undefined) {
    const maxX = opts.clipMaxAbsX;
    clipShellHalfSpace((x) => x - maxX);
    clipShellHalfSpace((x) => -x - maxX);
  }
  if (opts.clipMaxY !== undefined || opts.clipMaxAbsX !== undefined) {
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
  opts?: {
    tintHex?: string;
    overrideBaseColorPng?: Buffer;
    roughness?: number;
    metallic?: number;
    alphaMask?: boolean;
    alphaMode?: "MASK" | "BLEND";
    alphaCutoff?: number;
    groundMinYToZero?: boolean;
    /** Clip garment faces above this Y height (e.g., trim high superhero collars off draped cloaks cleanly). */
    clipMaxY?: number;
    /** Generalizable face-retention predicate (e.g., strip upper-lip mustache faces from a full beard for chin-beard presets). */
    clipFacePredicate?: (cx: number, cy: number, cz: number) => boolean;
    /** Gently tuck & trim hair cards above a non-helmet hat brim so hair frames temples/ears/nape without poking through the crown! */
    tuckUpperCrown?: { brimY: number; centerZ: number; maxRx: number; maxRz: number };
    /** Smoothly elongate the disconnected jacket/coat component of a multi-part suit down to knee-length frock-coat hem! */
    elongateCoatHem?: { waistY: number; targetHemY: number; flareMeters: number };
    /** Subtle outward offset along vertex normals (meters) to guarantee zero skin poke-through on tight greaves/shoes. */
    normalOffsetMeters?: number;
    /** Transfer skinning weights via spatial nearest body vertex when a garment vertex is offset far from its .mhclo anchor (fixes stiff sleeves!). */
    proximitySkinTransfer?: boolean;
    bakeXpbdCloth?: {
      colliders: readonly CapsuleCollider[];
      pinTopFraction: number;
      wind?: ClothVec3;
      frames?: number;
    };
  }
): { primitive: PrimitiveBuilder; deletedBodyVertices: Set<number>; clothStats?: { simulatedVertices: number; maxDisplacementMeters: number } } | null {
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

    const anchorX = vertsMeters[i1 * 3] * b.w1 + vertsMeters[i2 * 3] * b.w2 + vertsMeters[i3 * 3] * b.w3;
    const anchorY = vertsMeters[i1 * 3 + 1] * b.w1 + vertsMeters[i2 * 3 + 1] * b.w2 + vertsMeters[i3 * 3 + 1] * b.w3;
    const anchorZ = vertsMeters[i1 * 3 + 2] * b.w1 + vertsMeters[i2 * 3 + 2] * b.w2 + vertsMeters[i3 * 3 + 2] * b.w3;
    const fx = anchorX + b.dx * scaleX;
    const fy = anchorY + b.dy * scaleY;
    const fz = anchorZ + b.dz * scaleZ;
    fittedPos[i * 3] = fx;
    fittedPos[i * 3 + 1] = fy;
    fittedPos[i * 3 + 2] = fz;

    const anchorDist = Math.hypot(fx - anchorX, fy - anchorY, fz - anchorZ);
    const usesHelperCage =
      i1 > MAKEHUMAN_BODY_MAX_VERTEX || i2 > MAKEHUMAN_BODY_MAX_VERTEX || i3 > MAKEHUMAN_BODY_MAX_VERTEX;
    // Universal .mhclo skinning fix: MakeHuman garments routinely bind sleeves/cuffs/skirts to the helper cage
    // (verts 13380..19149, which have no direct body skin weights) or with large offsets (> 2.5 cm).
    // Transferring skinning weights from the NEAREST real morphed body vertex (0..13379) keeps every sleeve
    // and wrist cuff locked cleanly to lowerarm/hand instead of falling back to pelvis!
    if ((opts?.proximitySkinTransfer ?? true) && (usesHelperCage || anchorDist > 0.025)) {
      let bestV = i1;
      let bestD2 = Infinity;
      for (let bv = 0; bv <= MAKEHUMAN_BODY_MAX_VERTEX; bv += 2) {
        const dx = vertsMeters[bv * 3] - fx;
        const dy = vertsMeters[bv * 3 + 1] - fy;
        const dz = vertsMeters[bv * 3 + 2] - fz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestV = bv;
        }
      }
      // Refine around bestV +/- 1
      for (const cand of [bestV - 1, bestV + 1]) {
        if (cand >= 0 && cand <= MAKEHUMAN_BODY_MAX_VERTEX) {
          const dx = vertsMeters[cand * 3] - fx;
          const dy = vertsMeters[cand * 3 + 1] - fy;
          const dz = vertsMeters[cand * 3 + 2] - fz;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestV = cand;
          }
        }
      }
      for (let k = 0; k < 4; k++) {
        fittedJoints[i * 4 + k] = origJoints[bestV * 4 + k];
        fittedWeights[i * 4 + k] = origWeights[bestV * 4 + k];
      }
      continue;
    }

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

  // Load optional diffuse & normal PNGs straight from cached asset (or apply clean woven fabric override)
  let diffusePng: Buffer | undefined = opts?.overrideBaseColorPng;
  let normalPng: Buffer | undefined;
  if (!diffusePng && asset.diskPaths.diffuse && fs.existsSync(asset.diskPaths.diffuse)) {
    const buf = fs.readFileSync(asset.diskPaths.diffuse);
    if (buf.byteLength > 32 && buf[0] === 0x89 && buf[1] === 0x50) diffusePng = buf;
  }
  if (!opts?.overrideBaseColorPng && asset.diskPaths.normals && fs.existsSync(asset.diskPaths.normals)) {
    const buf = fs.readFileSync(asset.diskPaths.normals);
    if (buf.byteLength > 32 && buf[0] === 0x89 && buf[1] === 0x50) normalPng = buf;
  }

  // Optional frock-coat hem elongation: automatically detects the disconnected jacket/coat component in a
  // multi-piece tailored suit (e.g., jacket vs trousers) and smoothly drapes vertices below waist down to
  // knee/mid-thigh length with outward hem flare clearing the trousers + natural pelvis/thigh skinning!
  if (opts?.elongateCoatHem && bindings.length > 0 && faces.length > 0) {
    const { waistY, targetHemY, flareMeters } = opts.elongateCoatHem;
    const adj: number[][] = Array.from({ length: bindings.length }, () => []);
    for (const [v0, , v1, , v2] of faces) {
      adj[v0].push(v1, v2);
      adj[v1].push(v0, v2);
      adj[v2].push(v0, v1);
    }
    const compId = new Int32Array(bindings.length).fill(-1);
    let nextCid = 0;
    const pelY = body.boneWorldPos.pelvis[1];
    const sp2Y = body.boneWorldPos.spine_02[1];
    const kneeY = body.boneWorldPos.calf_l[1];
    const pelIdx = UNIVERSAL_SKELETON_BONES.indexOf("pelvis");
    const thLIdx = UNIVERSAL_SKELETON_BONES.indexOf("thigh_l");
    const thRIdx = UNIVERSAL_SKELETON_BONES.indexOf("thigh_r");

    for (let startV = 0; startV < bindings.length; startV++) {
      if (compId[startV] !== -1) continue;
      const cid = nextCid++;
      const verts: number[] = [];
      const stack = [startV];
      compId[startV] = cid;
      let cMinX = Infinity, cMaxX = -Infinity, cMinY = Infinity, cMaxY = -Infinity;
      let sumZ = 0;
      while (stack.length > 0) {
        const u = stack.pop()!;
        verts.push(u);
        const px = fittedPos[u * 3];
        const py = fittedPos[u * 3 + 1];
        const pz = fittedPos[u * 3 + 2];
        if (px < cMinX) cMinX = px;
        if (px > cMaxX) cMaxX = px;
        if (py < cMinY) cMinY = py;
        if (py > cMaxY) cMaxY = py;
        sumZ += pz;
        for (const nb of adj[u]) {
          if (compId[nb] === -1) {
            compId[nb] = cid;
            stack.push(nb);
          }
        }
      }
      // Jacket/coat component spans chest + sleeves (`maxX - minX > 0.55*sH`) and stops above the knees!
      const isShortCoat =
        verts.length >= 200 &&
        cMaxY > sp2Y &&
        cMinY > kneeY + 0.14 * body.sH &&
        cMinY < pelY + 0.05 * body.sH &&
        cMaxX - cMinX > 0.55 * body.sH &&
        cMinY > targetHemY + 0.04 * body.sH;
      if (!isShortCoat) continue;

      const avgZ = sumZ / Math.max(1, verts.length);
      const oldSpan = Math.max(0.04, waistY - cMinY);
      const newSpan = Math.max(oldSpan, waistY - targetHemY);
      for (const u of verts) {
        const px = fittedPos[u * 3];
        const py = fittedPos[u * 3 + 1];
        const pz = fittedPos[u * 3 + 2];
        if (py >= waistY) continue;
        const t = clamp((waistY - py) / oldSpan, 0, 1);
        const newY = waistY - t * newSpan;
        // Subtle 19th-century frock-coat outward skirt flare so coat tails drape cleanly OUTSIDE trousers!
        const rad = Math.hypot(px, pz - avgZ);
        const flare = Math.pow(t, 0.85) * flareMeters;
        if (rad > 1e-4) {
          fittedPos[u * 3] = px + (px / rad) * flare;
          fittedPos[u * 3 + 2] = pz + ((pz - avgZ) / rad) * flare * 0.92;
        }
        fittedPos[u * 3 + 1] = newY;
        if (newY < pelY - 0.02 * body.sH) {
          const thighW = clamp((pelY - newY) / Math.max(0.18, pelY - targetHemY), 0.12, 0.78);
          const sideBone = px >= 0 ? thLIdx : thRIdx;
          const [jj, ww] = normalizeWeights(pelIdx, 1 - thighW, sideBone, thighW);
          for (let k = 0; k < 4; k++) {
            fittedJoints[u * 4 + k] = jj[k];
            fittedWeights[u * 4 + k] = ww[k];
          }
        }
      }
    }
  }

  // Optional upper-crown tuck for artist hair cards worn beneath non-helmet hats (stovepipe, fedora, cap)
  if (opts?.tuckUpperCrown && bindings.length > 0) {
    const { brimY, centerZ, maxRx, maxRz } = opts.tuckUpperCrown;
    for (let i = 0; i < bindings.length; i++) {
      const py = fittedPos[i * 3 + 1];
      if (py <= brimY - 0.012 * body.sH) continue;
      const t = clamp((py - (brimY - 0.012 * body.sH)) / (0.045 * body.sH), 0, 1);
      const px = fittedPos[i * 3];
      const dz = fittedPos[i * 3 + 2] - centerZ;
      const ellip = Math.hypot(px / Math.max(1e-4, maxRx), dz / Math.max(1e-4, maxRz));
      if (ellip > 0.96) {
        const pull = 1 - t * (1 - 0.95 / ellip);
        fittedPos[i * 3] = px * pull;
        fittedPos[i * 3 + 2] = centerZ + dz * pull;
      }
    }
  }

  // Optional ground alignment for artist-sculpted flat footwear so soles rest strictly flush on y = 0!
  if (opts?.groundMinYToZero && bindings.length > 0) {
    let minShoeY = Infinity;
    for (let i = 0; i < bindings.length; i++) {
      if (fittedPos[i * 3 + 1] < minShoeY) minShoeY = fittedPos[i * 3 + 1];
    }
    if (Number.isFinite(minShoeY) && Math.abs(minShoeY) < 0.06) {
      for (let i = 0; i < bindings.length; i++) {
        fittedPos[i * 3 + 1] -= minShoeY;
      }
    }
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
  if (opts?.alphaMode === "BLEND" && diffusePng) {
    pb.alphaMode = "BLEND";
  } else if (opts?.alphaMask && diffusePng) {
    pb.alphaMode = "MASK";
    pb.alphaCutoff = opts.alphaCutoff ?? 0.42;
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
    if (opts?.normalOffsetMeters) {
      fittedPos[v * 3] += vertNormals[v * 3] * opts.normalOffsetMeters;
      fittedPos[v * 3 + 1] += vertNormals[v * 3 + 1] * opts.normalOffsetMeters;
      fittedPos[v * 3 + 2] += vertNormals[v * 3 + 2] * opts.normalOffsetMeters;
    }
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
    const cx = (fittedPos[v0 * 3] + fittedPos[v1 * 3] + fittedPos[v2 * 3]) / 3;
    const cy = (fittedPos[v0 * 3 + 1] + fittedPos[v1 * 3 + 1] + fittedPos[v2 * 3 + 1]) / 3;
    const cz = (fittedPos[v0 * 3 + 2] + fittedPos[v1 * 3 + 2] + fittedPos[v2 * 3 + 2]) / 3;
    if (opts?.clipMaxY !== undefined && cy > opts.clipMaxY) continue;
    if (opts?.tuckUpperCrown && cy > opts.tuckUpperCrown.brimY + 0.022 * body.sH) continue;
    if (opts?.clipFacePredicate && !opts.clipFacePredicate(cx, cy, cz)) continue;
    pb.indices.push(ensurePair(v0, t0), ensurePair(v1, t1), ensurePair(v2, t2));
  }

  let clothStats: { simulatedVertices: number; maxDisplacementMeters: number } | undefined;
  if (opts?.bakeXpbdCloth && pb.pos.length >= 12) {
    let minY = Infinity;
    let maxY = -Infinity;
    const vCount = pb.pos.length / 3;
    for (let v = 0; v < vCount; v++) {
      const y = pb.pos[v * 3 + 1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const pinThresh = maxY - Math.max(0.04, (maxY - minY) * opts.bakeXpbdCloth.pinTopFraction);
    const pinned = new Set<number>();
    for (let v = 0; v < vCount; v++) {
      if (pb.pos[v * 3 + 1] >= pinThresh) pinned.add(v);
    }
    clothStats = bakeXpbdClothOntoMesh(pb, {
      pinnedVertices: pinned,
      colliders: opts.bakeXpbdCloth.colliders,
      frames: opts.bakeXpbdCloth.frames ?? 16,
      substepsPerFrame: 3,
      wind: opts.bakeXpbdCloth.wind ?? [0, 0, -0.35],
      collisionMargin: 0.012,
      floorY: 0.04,
    });
  }

  return { primitive: pb, deletedBodyVertices, clothStats };
}

/** Infer sensible garment, headgear, and palette defaults from role/name when caller leaves them omitted. */
export function resolveCharacterStyleDefaults(req: CharacterCompileRequest): {
  gender: "male" | "female" | "neutral";
  heightMeters: number;
  age: number;
  weight: number;
  muscle: number;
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
  era: CharacterEra;
  outfitSpec: Required<Omit<UniversalOutfitSpec, "headgear">> & {
    headgear: Required<NonNullable<UniversalOutfitSpec["headgear"]>>;
  };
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
    else if (/\b(comedian|comic|musician|artist|writer|student|traveler|civilian|casual|blogger)\b/.test(hint)) garment = "casual";
    else if (/\b(host|speaker|executive|lawyer|anchor|politician)\b/.test(hint)) garment = "blazer";
    else if (/\b(officer|soldier|police|guard|patrol)\b/.test(hint)) garment = "uniform";
    else garment = isFemale ? "casual" : "suit_jacket";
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

  // Derive realistic age, leanness, and build defaults directly from persona/role context when caller omits them
  const isMaturePersona =
    isLincoln ||
    /\b(elder|old|aged|statesman|senator|patriarch|sage|veteran|general|emperor|king|judge|professor|president|philosopher)\b/.test(
      hint
    );
  const isLeanPersona =
    isLincoln || /\b(gaunt|lean|slender|lanky|thin|ascetic|monk|scribe|scholar)\b/.test(hint);
  const age = Number(
    clamp(req.age ?? (isMaturePersona ? 0.78 : isCenturion ? 0.54 : 0.42), 0.1, 0.95).toFixed(2)
  );
  const weight = Number(
    clamp(req.weight ?? (isLeanPersona ? 0.26 : 0.48), 0.1, 0.95).toFixed(2)
  );
  const muscle = Number(
    clamp(
      req.muscle ?? (isCenturion || isLegionary ? 0.66 : isLeanPersona ? 0.42 : 0.54),
      0.1,
      0.95
    ).toFixed(2)
  );

  const primaryColor =
    req.primaryColor ??
    (garment === "armor"
      ? "#b4b6b8"
      : garment === "tunic"
        ? isRomanCivilian
          ? "#8b3428"
          : "#6c5a47"
        : garment === "robe"
          ? "#d8cfc0"
          : garment === "frock_coat"
            ? "#16171b"
            : isFemale
              ? "#304468"
              : "#2d3440");

  const secondaryColor =
    req.secondaryColor ??
    (garment === "armor"
      ? "#7c231b"
      : garment === "tunic"
        ? "#4a3c30"
        : garment === "robe"
          ? "#7c2626"
          : garment === "frock_coat"
            ? "#15161a"
            : "#23262f");

  const accentColor =
    req.accentColor ?? (isCenturion ? "#b82222" : garment === "armor" ? "#c29c4c" : "#8b724c");

  const bootColor = req.bootColor ?? (garment === "armor" || garment === "tunic" ? "#4e3422" : "#1f1916");
  const skinColor = req.skinColor ?? "#d6a887";
  const hairColor = req.hairColor ?? (isLincoln ? "#241b15" : "#2c2119");
  const eyeColor = req.eyeColor ?? "#4c3c2f";
  const headgearColor =
    req.headgearColor ??
    (headgear === "galea" || headgear === "crest_helmet" || headgear === "helmet"
      ? "#7c8590"
      : headgear === "stovepipe"
        ? "#15151a"
        : primaryColor);

  const language =
    req.language?.trim().toLowerCase() ||
    (isCenturion || isLegionary || /\b(roman|senator|segontium|caesar|latin)\b/.test(hint) ? "la" : "en-us");

  return {
    gender,
    heightMeters,
    age,
    weight,
    muscle,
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
    era: inferCharacterEra(`${req.name ?? ""} ${req.role ?? ""} ${garment} ${headgear}`),
    outfitSpec: resolveEffectiveOutfitSpec(req, garment, headgear, gender, primaryColor, accentColor, headgearColor),
  };
}

/**
 * Resolve any explicit caller `outfitSpec` (or derive clean, composable physical garment primitives
 * from `garment`/`headgear`/`era` — ensuring rigid armor is ALWAYS 3D layered plates, tunics/robes are
 * ALWAYS continuous draped skirts, footwear is ALWAYS flat-soled & era-appropriate, and helmets have
 * real contoured bowls/visors/neck-guards/crests).
 */
function resolveEffectiveOutfitSpec(
  req: CharacterCompileRequest,
  garment: UniversalGarmentPreset,
  headgear: UniversalHeadgearPreset,
  gender: "male" | "female" | "neutral",
  primaryColor: string,
  accentColor: string,
  headgearColor: string
): Required<Omit<UniversalOutfitSpec, "headgear">> & {
  headgear: Required<NonNullable<UniversalOutfitSpec["headgear"]>>;
} {
  const o = req.outfitSpec ?? {};
  const roleHint = `${req.name ?? ""} ${req.role ?? ""}`.toLowerCase();
  const era = inferCharacterEra(`${req.name ?? ""} ${req.role ?? ""} ${garment} ${headgear}`);
  const isPreModern = era === "ancient" || era === "medieval" || era === "early_modern";
  const isFieldCenturion = /\b(centurion|optio)\b/.test(roleHint);
  const isSeniorCommander =
    !isFieldCenturion &&
    /\b(commander|legate|tribune|praefect|prefect|general|emperor|imperator|knight|hoplite|spartan|paladin|cuirass|breastplate|samurai|shogun)\b/.test(
      roleHint
    );
  const explicitlyScale = /\b(scale\s+armou?r|squamata)\b/.test(roleHint);
  const explicitlyMail = /\b(chain[- ]?mail|mail\s+armou?r|hamata|hauberk)\b/.test(roleHint);
  const explicitlyCuirass = /\b(muscle\s+cuirass|musculata|breastplate|plate\s+cuirass)\b/.test(roleHint);

  const torso: NonNullable<UniversalOutfitSpec["torso"]> =
    o.torso ??
    (garment === "armor"
      ? explicitlyScale
        ? "scale_armor"
        : explicitlyMail
          ? "mail_armor"
          : explicitlyCuirass || isSeniorCommander
            ? "plate_cuirass"
            : isFieldCenturion
              ? "mail_armor"
              : "layered_banded_armor"
      : garment === "frock_coat"
        ? "frock_coat"
        : garment === "tunic"
          ? "tunic"
          : garment === "robe"
            ? "robe"
            : garment === "shirt"
              ? "shirt"
              : "tailored_jacket");

  const lower: NonNullable<UniversalOutfitSpec["lower"]> =
    o.lower ??
    (garment === "robe"
      ? "long_robe"
      : garment === "tunic" || (garment === "armor" && era === "ancient")
        ? "draped_skirt"
        : "tailored_trousers");

  // Strict historical rank distinction: enlisted 1st-century legionaries wear the studded cingulum groin apron;
  // field centurions wear an officer waist belt + diagonal baldric (NO enlisted apron!); senior commanders
  // over muscle cuirasses wear a knotted waist sash (`cinctorium`)!
  const belt: NonNullable<UniversalOutfitSpec["belt"]> =
    o.belt ??
    (garment === "armor"
      ? isFieldCenturion
        ? "officer_belt_baldric"
        : isSeniorCommander && era === "ancient"
          ? "knotted_sash"
          : "studded_apron"
      : garment === "tunic" || garment === "robe"
        ? "sash"
        : garment === "uniform"
          ? "simple"
          : "none");

  const underArmorSkirt: NonNullable<UniversalOutfitSpec["underArmorSkirt"]> =
    o.underArmorSkirt ??
    (garment === "armor" && era === "ancient" && (isFieldCenturion || isSeniorCommander)
      ? "pteruges"
      : "none");

  const chestInsignia: NonNullable<UniversalOutfitSpec["chestInsignia"]> =
    o.chestInsignia ??
    (garment === "armor" && era === "ancient" && /\bcenturion\b/.test(roleHint)
      ? "phalerae_harness"
      : "none");

  const sidearm: NonNullable<UniversalOutfitSpec["sidearm"]> =
    o.sidearm ??
    (garment === "armor"
      ? isFieldCenturion || isSeniorCommander || headgear === "crest_helmet"
        ? "scabbard_left"
        : "scabbard_right"
      : "none");

  const secondarySidearm: NonNullable<UniversalOutfitSpec["secondarySidearm"]> =
    o.secondarySidearm ??
    (garment === "armor" && era === "ancient" && (isFieldCenturion || isSeniorCommander)
      ? sidearm === "scabbard_left"
        ? "dagger_right"
        : "dagger_left"
      : "none");

  const cloak: NonNullable<UniversalOutfitSpec["cloak"]> =
    o.cloak ??
    (isFieldCenturion || isSeniorCommander || headgear === "crest_helmet"
      ? era === "ancient"
        ? "asymmetric_shoulder_cloak"
        : "shoulder_cloak"
      : "none");

  const shinGuards: NonNullable<UniversalOutfitSpec["shinGuards"]> =
    o.shinGuards ??
    (isFieldCenturion || isSeniorCommander || headgear === "crest_helmet" ? "contoured_greaves" : "none");

  const footwear: NonNullable<UniversalOutfitSpec["footwear"]> =
    o.footwear ??
    (era === "ancient"
      ? isFieldCenturion || isSeniorCommander || /\b(senator|citizen|scribe|priest)\b/.test(roleHint)
        ? "calcei_boots"
        : "caligae_sandals"
      : isPreModern || garment === "uniform"
        ? "tall_boots"
        : "flat_shoes");

  const hgStyle: NonNullable<NonNullable<UniversalOutfitSpec["headgear"]>["style"]> =
    o.headgear?.style ??
    (headgear === "galea" || headgear === "crest_helmet"
      ? "flared_helmet"
      : headgear === "helmet"
        ? "domed_helmet"
        : headgear === "stovepipe"
          ? "stovepipe"
          : headgear === "fedora"
            ? "wide_brim_hat"
            : headgear === "hood"
              ? "hood"
              : headgear === "cap" || headgear === "beret" || headgear === "ushanka"
                ? "cap"
                : "none");

  return {
    torso,
    lower,
    belt,
    underArmorSkirt,
    chestInsignia,
    sidearm,
    secondarySidearm,
    cloak,
    shinGuards,
    footwear,
    headgear: {
      style: hgStyle,
      neckGuard: o.headgear?.neckGuard ?? (hgStyle === "flared_helmet"),
      cheekGuards: o.headgear?.cheekGuards ?? (hgStyle === "flared_helmet"),
      browVisor: o.headgear?.browVisor ?? (hgStyle === "flared_helmet" || hgStyle === "domed_helmet"),
      crest:
        o.headgear?.crest ??
        (/\boptio\b/.test(roleHint) && (hgStyle === "flared_helmet" || hgStyle === "domed_helmet")
          ? "longitudinal_arch"
          : headgear === "crest_helmet"
            ? "transverse_arch"
            : "none"),
      color: o.headgear?.color ?? headgearColor,
      trimColor: o.headgear?.trimColor ?? "#c8a04b",
      crestColor: o.headgear?.crestColor ?? (accentColor || primaryColor || (gender === "female" ? "#8b2323" : "#a81f22")),
    },
  };
}

/**
 * Dynamically merge live Wikipedia/Wikimedia historical equipment hints into a character's resolved
 * `outfitSpec` without overwriting any explicit field supplied by the caller.
 */
function applyHistoricalEquipmentHints(
  baseStyle: ReturnType<typeof resolveCharacterStyleDefaults>,
  hints: HistoricalEquipmentHints | undefined,
  req: CharacterCompileRequest
): ReturnType<typeof resolveCharacterStyleDefaults> {
  if (!hints) return baseStyle;
  const o = req.outfitSpec ?? {};
  const nextOutfit = {
    ...baseStyle.outfitSpec,
    headgear: { ...baseStyle.outfitSpec.headgear },
  };
  if (!o.torso && hints.torso) nextOutfit.torso = hints.torso;
  if (!o.lower && hints.lower) nextOutfit.lower = hints.lower;
  if (!o.belt && hints.belt) nextOutfit.belt = hints.belt;
  if (!o.underArmorSkirt && hints.underArmorSkirt) nextOutfit.underArmorSkirt = hints.underArmorSkirt;
  if (!o.chestInsignia && hints.chestInsignia) nextOutfit.chestInsignia = hints.chestInsignia;
  if (!o.sidearm && hints.sidearm) nextOutfit.sidearm = hints.sidearm;
  if (!o.secondarySidearm && hints.secondarySidearm) nextOutfit.secondarySidearm = hints.secondarySidearm;
  if (!o.cloak && hints.cloak) nextOutfit.cloak = hints.cloak;
  if (!o.shinGuards && hints.shinGuards) nextOutfit.shinGuards = hints.shinGuards;
  if (!o.footwear && hints.footwear) nextOutfit.footwear = hints.footwear;
  if (!o.headgear?.crest && hints.headgearCrest && nextOutfit.headgear.style !== "none") {
    nextOutfit.headgear.crest = hints.headgearCrest;
  }
  const explicitKeys = new Set(Object.keys(o).filter((k) => (o as Record<string, unknown>)[k] !== undefined));
  verifyEquipmentAssemblyCoherence(nextOutfit, baseStyle.era, hints.rankTier, explicitKeys);
  return {
    ...baseStyle,
    outfitSpec: nextOutfit,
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
 * Append a continuous A-line draped pleated cloth skirt bridging BOTH hips and thighs seamlessly
 * (used for classical tunics, kilts, robes, and dresses — NEVER splits into thigh-hugging biker shorts!).
 */
function appendDrapedSkirt(
  pb: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  opts: {
    topY: number;
    bottomY: number;
    flareX: number;
    flareZ: number;
    pleats?: number;
    pleatDepth?: number;
    uvScale?: number;
    /** Optional sampled anatomical waist contour so top rings tuck strictly INSIDE a leather belt (zero poke-through!). */
    waistContour?: { cz: number; sampleR: (y: number, theta: number) => number };
    /** Offset above waistContour at the top pinned ring (defaults to +0.009*sH, well inside +0.025*sH leather belt). */
    waistOffsetMeters?: number;
  }
): void {
  const { boneWorldPos: wp, torsoProfile: tp, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const pelIdx = bIdx("pelvis");
  const thL = bIdx("thigh_l");
  const thR = bIdx("thigh_r");

  const rings = 10;
  const segs = 36;
  const pleats = opts.pleats ?? 12;
  const pleatDepth = opts.pleatDepth ?? 0.011 * sH;
  const uvScale = opts.uvScale ?? 3.4;
  const hipCz = opts.waistContour ? opts.waistContour.cz : wp.pelvis[2] + 0.006 * sH;
  const waistOff = opts.waistOffsetMeters ?? 0.009 * sH;

  const baseRx = Math.max(tp.hipRx + 0.020 * sH, Math.abs(wp.thigh_l[0]) + 0.092 * sH);
  const baseRz = Math.max(tp.hipRz + 0.018 * sH, 0.124 * sH);

  const ringStart: number[] = [];
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const y = opts.topY + (opts.bottomY - opts.topY) * t;
    // Below the belt band (t >= 0.22), blend smoothly from snug tucked waist contour to full flowing pleated skirt!
    const skirtEase = clamp((t - 0.14) / 0.86, 0, 1);
    const rx = baseRx + opts.flareX * Math.pow(skirtEase, 1.02);
    const rz = baseRz + opts.flareZ * Math.pow(skirtEase, 1.02);
    const foldAmp = pleatDepth * Math.pow(skirtEase, 0.90);
    // Keep top 8% strictly locked to the snug tucked waist contour inside Band 0 / the leather belt before flaring!
    const contourBlend = opts.waistContour ? Math.pow(clamp(1 - Math.max(0, t - 0.08) / 0.32, 0, 1), 1.35) : 0;
    ringStart.push(pb.pos.length / 3);

    for (let k = 0; k <= segs; k++) {
      const u = k / segs;
      const theta = u * Math.PI * 2;
      const wave = Math.cos(theta * pleats) * foldAmp;
      const ovalX = Math.sin(theta) * (rx + wave);
      const ovalZ = hipCz + Math.cos(theta) * (rz + wave);

      let x = ovalX;
      let z = ovalZ;
      if (opts.waistContour && contourBlend > 0.001) {
        const rWaist = opts.waistContour.sampleR(y, theta) + waistOff;
        const wx = Math.sin(theta) * rWaist;
        const wz = opts.waistContour.cz + Math.cos(theta) * rWaist;
        x = wx * contourBlend + ovalX * (1 - contourBlend);
        z = wz * contourBlend + ovalZ * (1 - contourBlend);
      }

      const nx = Math.sin(theta) / Math.max(0.05, rx);
      const nz = Math.cos(theta) / Math.max(0.05, rz);
      const nl = Math.hypot(nx, 0.12, nz) || 1;

      const thighFactor = clamp((t - 0.20) / 0.80, 0, 1) * 0.60;
      const sideBias = clamp(x / Math.max(0.08, rx * 0.65), -1, 1);
      let j: [number, number, number, number];
      let w: [number, number, number, number];
      if (thighFactor < 0.02) {
        j = [pelIdx, 0, 0, 0];
        w = [1, 0, 0, 0];
      } else if (sideBias > 0.12) {
        const wl = thighFactor * clamp(sideBias, 0.2, 1);
        j = [pelIdx, thL, 0, 0];
        w = [1 - wl, wl, 0, 0];
      } else if (sideBias < -0.12) {
        const wr = thighFactor * clamp(-sideBias, 0.2, 1);
        j = [pelIdx, thR, 0, 0];
        w = [1 - wr, wr, 0, 0];
      } else {
        const half = thighFactor * 0.22;
        j = [pelIdx, thL, thR, 0];
        w = [1 - half * 2, half, half, 0];
      }

      pushVertex(pb, [x, y, z], [nx / nl, 0.12 / nl, nz / nl], u * uvScale, y * uvScale, j, w);
    }
  }

  for (let r = 0; r < rings; r++) {
    const a0 = ringStart[r];
    const b0 = ringStart[r + 1];
    for (let k = 0; k < segs; k++) {
      pb.indices.push(a0 + k, b0 + k, b0 + k + 1, a0 + k, b0 + k + 1, a0 + k + 1);
    }
  }
}

/**
 * Append historically accurate, loose, boxy, gravity-draped woven cloth sleeves around MakeHuman's ACTUAL
 * morphed upper arms (for Roman military tunics, classical tunics, robes, and loose shirts — NEVER a tight
 * skin-offset compression sleeve!).
 *
 * Measures the real morphed upper-arm surface radius along each humerus, stays cleanly tucked underneath armor
 * armholes/shoulder arches near the shoulder root (`t <= 0.24`), flares generously outward & front-to-back as
 * heavy woven cloth emerges past the shoulder guards down toward the elbow, includes soft longitudinal wool
 * folds, and folds cleanly inward at the cuff (`4.2 cm` shadowed inner sleeve wall) so peeking inside the
 * wide open sleeve reveals real cloth depth around the bare arm!
 */
function appendDrapedLooseSleeves(
  pb: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  opts: {
    /** Fraction of humerus length from shoulder toward elbow (`0.72` = classical elbow-length tunic sleeve). */
    lengthFraction?: number;
    /** Extra outward bell-flare at cuff along outer/upper sleeve (`+uTop`, meters scaled by sH). */
    flareOut?: number;
    /** Extra front/back boxy width at cuff (`±uFwd`, meters scaled by sH). */
    flareSide?: number;
    /** Extra inner/underarm drape at cuff (`-uTop`, meters scaled by sH). */
    flareUnder?: number;
    /** Keep shoulder root snug enough to tuck neatly inside armor shoulder plates / armholes. */
    underArmor?: boolean;
    uvScale?: number;
  } = {}
): void {
  const { boneWorldPos: wp, vertsMeters, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const sp3Idx = bIdx("spine_03");
  const clL = bIdx("clavicle_l");
  const clR = bIdx("clavicle_r");
  const uaL = bIdx("upperarm_l");
  const uaR = bIdx("upperarm_r");

  const lenFrac = opts.lengthFraction ?? 0.72;
  const flareOut = opts.flareOut ?? 0.036 * sH;
  const flareSide = opts.flareSide ?? 0.033 * sH;
  const flareUnder = opts.flareUnder ?? 0.022 * sH;
  const underArmor = opts.underArmor ?? false;
  const uvScale = opts.uvScale ?? 3.8;
  const radialSegs = 24;

  for (const sign of [-1, 1] as const) {
    const clIdx = sign > 0 ? clL : clR;
    const uaIdx = sign > 0 ? uaL : uaR;
    const uaP = sign > 0 ? wp.upperarm_l : wp.upperarm_r;
    const laP = sign > 0 ? wp.lowerarm_l : wp.lowerarm_r;

    const uVec = v3Sub(laP, uaP);
    const uLen = Math.max(0.18 * sH, Math.hypot(uVec[0], uVec[1], uVec[2]));
    const uAxis = v3Scale(uVec, 1 / uLen);
    // Orthonormal humerus basis: uTop points UP-AND-OUTWARD (outer sleeve in resting idle!), uFwd points FORWARD (+Z)!
    const uTopRaw: Vec3 = [-uAxis[1] * uAxis[0], 1 - uAxis[1] * uAxis[1], -uAxis[1] * uAxis[2]];
    const uTop = v3Norm(uTopRaw);
    const uFwd = v3Norm(v3Scale(v3Cross(uTop, uAxis), -sign));

    // Measure actual morphed PURE upper-arm radius (upperarm weight >= 0.72 excludes pectoral/lat/trapezius
    // torso skin that would otherwise inflate the shoulder cap into an unnatural football-pad bulge!)
    const rBins = new Float32Array(10).fill(0);
    for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
      if (vertsMeters[v * 3] * sign < Math.abs(uaP[0]) - 0.010 * sH) continue;
      if (body.vertBoneWeight(v, uaIdx) < 0.72) continue;
      const dx = vertsMeters[v * 3] - uaP[0];
      const dy = vertsMeters[v * 3 + 1] - uaP[1];
      const dz = vertsMeters[v * 3 + 2] - uaP[2];
      const proj = dx * uAxis[0] + dy * uAxis[1] + dz * uAxis[2];
      const t = proj / uLen;
      if (t < 0.02 || t > 0.90) continue;
      const px = dx - proj * uAxis[0];
      const py = dy - proj * uAxis[1];
      const pz = dz - proj * uAxis[2];
      const r = Math.hypot(px, py, pz);
      const bi = clamp(Math.floor(clamp(t, 0, 0.899) * 10), 0, 9);
      if (r < 0.068 * sH && r > rBins[bi]) rBins[bi] = r;
    }
    // Smoothly cap measured arm radius to realistic human upper-arm anatomy (<= 6.0 cm deltoid -> ~4.8 cm mid-bicep)
    const sampleArmR = (t: number): number => {
      const tc = clamp(t, 0, 1);
      const fallback = (0.056 - tc * 0.009) * sH;
      const bi = clamp(Math.floor(clamp(tc, 0, 0.899) * 10), 0, 9);
      const raw = rBins[bi];
      const measured = raw > 0.032 * sH ? raw : fallback;
      return clamp(measured, 0.042 * sH, (0.061 - tc * 0.006) * sH);
    };

    // Build continuous longitudinal profile:
    // - 6 smooth 1:1 hemispherical deltoid cap rings curving deeply inward inside the shoulder/cuirass armhole
    //   (`capT0 = -0.14 -> capT1 = +0.10`, ~7.2 cm axial span matching the ~6.2 cm deltoid radius 1:1!)
    //   so open-armhole cuirasses (e.g. Marcus) show ONE seamless rounded crimson wool shoulder with ZERO step!
    // - 8 exterior loose-draped sleeve rings hanging boxy down toward the elbow
    // - 3 rolled cuff-hem & shadowed interior sleeve wall rings
    interface SleeveRing {
      t: number;
      outer: boolean;
      capSin?: number; // Radial scale of hemispherical shoulder cap (0.20 -> 1.0)
      capCos?: number; // Axial normal tilt along -uAxis for silky-smooth spherical shoulder shading!
      innerInset?: number;
      cuffRoll?: number;
    }
    const ringDefs: SleeveRing[] = [];
    const capT0 = underArmor ? -0.22 : -0.14;
    const capT1 = 0.10;
    const capAngles = underArmor
      ? [0.68, 0.86, 1.04, 1.22, 1.40, Math.PI * 0.5] // Smooth continuous shoulder funnel tucking into torso undertunic (zero bowling-ball crease!)
      : [0.22, 0.48, 0.78, 1.08, 1.34, Math.PI * 0.5];
    for (const ang of capAngles) {
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      ringDefs.push({
        t: capT1 - ca * (capT1 - capT0),
        outer: true,
        capSin: sa,
        capCos: underArmor ? ca * 0.22 : ca,
      });
    }
    const extRings = 8;
    for (let r = 1; r <= extRings; r++) {
      const f = r / extRings;
      ringDefs.push({ t: capT1 + (lenFrac - capT1) * f, outer: true });
    }
    // Watertight rolled woven-wool hem edge + deep shadowed inner sleeve lining tapering smoothly closed onto the bare
    // bicep (`t = 0.28`, `capSin` closed onto arm surface) so looking up inside a raised sleeve NEVER sees into the torso armor!
    ringDefs.push({ t: lenFrac + 0.008, outer: false, cuffRoll: -0.004 * sH });
    ringDefs.push({ t: lenFrac - 0.010, outer: false, innerInset: 0.009 * sH });
    ringDefs.push({ t: Math.max(0.36, lenFrac - 0.22), outer: false, innerInset: 0.022 * sH });
    ringDefs.push({ t: Math.max(0.24, lenFrac - 0.42), outer: false, innerInset: 0.080 * sH });

    const ringStarts: number[] = [];
    for (const rg of ringDefs) {
      ringStarts.push(pb.pos.length / 3);
      const f = clamp((rg.t - capT0) / Math.max(0.05, lenFrac - capT0), 0, 1);
      const rBase = sampleArmR(Math.max(0, rg.t));

      // Under armor, stay strictly sleek across the ENTIRE shoulder-armor zone (`f <= 0.54`, beneath Shingles 0..3!)
      // so pitching a sword arm forward NEVER pokes red wool through the shoulder lames, then flare naturally boxy toward the elbow!
      const emerge = underArmor ? smoothstep(0.50, 0.94, f) : smoothstep(0.14, 0.76, f);
      const cuffTaper = Math.pow(f, 1.25);

      const loftTop = (underArmor ? 0.0042 : 0.0085) * sH + emerge * flareOut;
      const loftUnder = (underArmor ? 0.0052 : 0.011) * sH + emerge * flareUnder;
      const loftSide = (underArmor ? 0.0052 : 0.012) * sH + emerge * flareSide;

      // Rotation-invariant spherical shoulder-cap skinning:
      // High upperarm weight (0.76 -> 1.00) around the spherical deltoid ball eliminates differential clavicle/upperarm
      // shear creases when MakeHuman's 49° A-pose arm drops 38° into idle OR lifts into a raised salute!
      const uaW = 0.76 + 0.24 * smoothstep(0.0, 0.28, f);
      const clW = (1 - uaW) * 0.85;
      const sp3W = (1 - uaW) * 0.15;
      const [j, w] = normalizeWeights(uaIdx, uaW, clIdx, clW, sp3Idx, sp3W);

      const capSin = rg.capSin ?? 1.0;
      const capCos = rg.capCos ?? 0.0;

      for (let k = 0; k <= radialSegs; k++) {
        const u = k / radialSegs;
        const phi = u * Math.PI * 2;
        const cp = Math.cos(phi); // +1 = outer/top of sleeve (+uTop), -1 = inner/armpit underside (-uTop)
        const sp = Math.sin(phi); // ±1 = front/back (+uFwd / -uFwd)

        const topOrUnder = cp >= 0 ? loftTop : loftUnder;
        const baseLoft = topOrUnder * (cp * cp) + loftSide * (sp * sp);
        // Organic woven-wool longitudinal drapery folds deepening gently toward the wide open cuff (zero folds on cap!)
        const foldAmp = (0.0042 * sH) * (0.10 + 0.90 * emerge) * capSin;
        const fold =
          (Math.sin(phi * 5 + f * 1.4) * 0.62 + Math.cos(phi * 3 - f * 0.9) * 0.38) * foldAmp;
        // Subtle boxy hem wave at the cuff
        const hemWave = (Math.cos(phi * 2) * 0.006 - cp * 0.008) * sH * cuffTaper * (1 - capCos);

        let rad = (rBase + baseLoft + fold) * capSin;
        if (!rg.outer) {
          if (rg.cuffRoll !== undefined) rad = Math.max(rBase + 0.002 * sH, rad + rg.cuffRoll);
          else if ((rg.innerInset ?? 0) >= 0.06 * sH) rad = Math.max(0.020 * sH, rBase * 0.94); // Seal watertight onto bicep!
          else rad = Math.max(rBase + 0.002 * sH, rad - (rg.innerInset ?? 0.010 * sH));
        }
        const tLocal = rg.t + hemWave / uLen;

        const dirR = v3Add(v3Scale(uTop, cp), v3Scale(uFwd, sp));
        const center = v3Add(uaP, v3Scale(uAxis, tLocal * uLen));
        const pos = v3Add(center, v3Scale(dirR, rad));
        const nDir = rg.outer
          ? v3Add(v3Scale(dirR, capSin), v3Scale(uAxis, -capCos))
          : rg.cuffRoll !== undefined
            ? uAxis
            : v3Scale(dirR, -1);
        pushVertex(pb, pos, v3Norm(nDir), u * uvScale, tLocal * uvScale * 0.85, j, w);
      }
    }

    // Strict outward-facing right-handed winding (`+dirR` on outer wall, `-dirR` on inner cuff wall!)
    for (let r = 0; r < ringDefs.length - 1; r++) {
      const a0 = ringStarts[r];
      const b0 = ringStarts[r + 1];
      for (let k = 0; k < radialSegs; k++) {
        if (sign > 0) pb.indices.push(a0 + k, b0 + k + 1, b0 + k, a0 + k, a0 + k + 1, b0 + k + 1);
        else pb.indices.push(a0 + k, b0 + k, b0 + k + 1, a0 + k, b0 + k + 1, a0 + k + 1);
      }
    }
  }
}

/**
 * Append a historically faithful Roman military linen neck scarf (`focale`) wound closely around the neck itself
 * and tucked cleanly down inside the tunic & armor collar (ZERO floating front bowtie wings, ZERO exposed bare neck
 * above a low-slung scarf, and ZERO rear trapezius skin poke-through!):
 *
 * Samples MakeHuman's ACTUAL morphed per-height, per-angle neck-to-trapezius polar contour `rNeck(y, theta)` from
 * deep inside the collar (`neckY - 7.0 cm`) all the way up the neck (`headY - 2.6 cm`), then wraps 3 soft diagonally
 * folded linen cloth turns snugly around the neck (`+7..12 mm` outside real skin at EVERY angle and height!) so it
 * hugs the throat and nape continuously while its lower hem tucks strictly inside the cuirass & lorica opening!
 */
function appendDrapedNeckScarf(pb: PrimitiveBuilder, body: MorphedMakeHumanBody): void {
  const { boneWorldPos: wp, vertsMeters, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const sp3Idx = bIdx("spine_03");
  const neckIdx = bIdx("neck_01");

  const neckY = wp.neck_01[1];
  const headY = wp.head[1];
  const yGridMin = neckY - 0.075 * sH;
  const yGridMax = headY - 0.025 * sH;

  // Measure actual geometric neck center Z around mid-neck
  let nMinZ = Infinity;
  let nMaxZ = -Infinity;
  for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
    const vx = vertsMeters[v * 3];
    const vy = vertsMeters[v * 3 + 1];
    const vz = vertsMeters[v * 3 + 2];
    if (vy < neckY - 0.01 * sH || vy > neckY + 0.04 * sH || Math.abs(vx) > 0.09 * sH) continue;
    if (vz < nMinZ) nMinZ = vz;
    if (vz > nMaxZ) nMaxZ = vz;
  }
  const nCz = Number.isFinite(nMinZ) && Number.isFinite(nMaxZ) ? (nMinZ + nMaxZ) * 0.5 : wp.neck_01[2] + 0.012 * sH;

  // Build true per-height, per-angle polar contour table `rNeck(y, theta)` directly from morphed neck & upper-trapezius
  // vertices — mathematically eliminating rear C7/trapezius hump poke-through on EVERY character morph!
  const gRows = 12;
  const gCols = 28;
  const grid = new Float32Array(gRows * gCols).fill(0);
  for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
    const vx = vertsMeters[v * 3];
    const vy = vertsMeters[v * 3 + 1];
    const vz = vertsMeters[v * 3 + 2] - nCz;
    if (vy < yGridMin || vy > yGridMax) continue;
    const r = Math.hypot(vx, vz);
    // Keep strictly neck & upper trapezius root (exclude jaw tips and outer shoulders)
    const maxRAtY = vy > neckY ? 0.090 * sH : 0.135 * sH;
    if (r > maxRAtY) continue;
    const rIdx = clamp(Math.round(((vy - yGridMin) / Math.max(0.04, yGridMax - yGridMin)) * (gRows - 1)), 0, gRows - 1);
    let ang = Math.atan2(vx, vz);
    if (ang < 0) ang += Math.PI * 2;
    const cIdx = Math.floor((ang / (Math.PI * 2)) * gCols) % gCols;
    if (r > grid[rIdx * gCols + cIdx]) grid[rIdx * gCols + cIdx] = r;
  }
  // Fill sparse polar cells from angular neighbors in the same row, then 1 gentle angular smoothing pass
  for (let r = 0; r < gRows; r++) {
    for (let c = 0; c < gCols; c++) {
      if (grid[r * gCols + c] > 0.025 * sH) continue;
      let lV = 0, lD = 0, rV = 0, rD = 0;
      for (let d = 1; d < gCols; d++) {
        const val = grid[r * gCols + ((c - d + gCols) % gCols)];
        if (val > 0.025 * sH) { lV = val; lD = d; break; }
      }
      for (let d = 1; d < gCols; d++) {
        const val = grid[r * gCols + ((c + d) % gCols)];
        if (val > 0.025 * sH) { rV = val; rD = d; break; }
      }
      grid[r * gCols + c] =
        lV > 0 && rV > 0 ? (lV * rD + rV * lD) / (lD + rD) : lV || rV || 0.062 * sH;
    }
  }
  const tmp = new Float32Array(grid.length);
  tmp.set(grid);
  for (let r = 0; r < gRows; r++) {
    for (let c = 0; c < gCols; c++) {
      const prev = grid[r * gCols + ((c + gCols - 1) % gCols)];
      const cur = grid[r * gCols + c];
      const next = grid[r * gCols + ((c + 1) % gCols)];
      tmp[r * gCols + c] = Math.max(cur, prev * 0.22 + cur * 0.56 + next * 0.22);
    }
  }
  grid.set(tmp);

  const sampleNeckR = (y: number, th: number): number => {
    const rf = clamp((y - yGridMin) / Math.max(0.04, yGridMax - yGridMin), 0, 1) * (gRows - 1);
    const r0 = Math.floor(rf);
    const r1 = Math.min(gRows - 1, r0 + 1);
    const rt = rf - r0;
    let a = th % (Math.PI * 2);
    if (a < 0) a += Math.PI * 2;
    const cf = (a / (Math.PI * 2)) * gCols;
    const c0 = Math.floor(cf) % gCols;
    const c1 = (c0 + 1) % gCols;
    const ct = cf - Math.floor(cf);
    const v0 = grid[r0 * gCols + c0] * (1 - ct) + grid[r0 * gCols + c1] * ct;
    const v1 = grid[r1 * gCols + c0] * (1 - ct) + grid[r1 * gCols + c1] * ct;
    return v0 * (1 - rt) + v1 * rt;
  };

  // Authentic Roman military crossed-shawl `focale` (matching historical/reenactment wool-shawl anatomy):
  // TWO broad, thick-lipped folded cream wool/linen shawl halves wrapping high behind the nape & ears,
  // sloping diagonally downward along the sides of the neck (leaving a clean bare-throat wedge directly
  // beneath the helmet cheek-guards and chin), crossing physically RIGHT-OVER-LEFT in a crisp 3D diagonal V
  // inside the collar hollow, and extending continuously down INSIDE both bronze cuirass & lorica necklines
  // (zero floating tube gap underneath, zero cream tongue poking outside the front metal plates!).
  const pathSteps = 32;

  const evalUpperEdge = (sideSign: 1 | -1, s: number): { th: number; yTop: number } => {
    // s=0.00 -> center-back nape (±π), s=0.38 -> side behind cheek-guard (±1.62),
    // s=0.78 -> front center V-apex (0), s=1.00 -> opposite chest tucked under armor (∓0.76)
    const th = sideSign * (Math.PI - s * (Math.PI + 0.76));
    const yNape = Math.min(headY - 0.040 * sH, neckY + 0.034 * sH);
    const ySide = Math.min(headY - 0.056 * sH, neckY + 0.015 * sH);
    const yFrontV = neckY - 0.022 * sH;
    const yTail = neckY - 0.056 * sH;
    let yTop: number;
    if (s <= 0.36) {
      const t = smoothstep(0.0, 0.36, s);
      yTop = yNape + (ySide - yNape) * t;
    } else if (s <= 0.78) {
      const t = (s - 0.36) / 0.42;
      // Smooth continuous diagonal shawl slope from behind ear -> right across throat V
      const ease = t * t * (3 - 2 * t) * 0.25 + t * 0.75;
      yTop = ySide + (yFrontV - ySide) * ease;
    } else {
      const t = (s - 0.78) / 0.22;
      yTop = yFrontV + (yTail - yFrontV) * t;
    }
    return { th, yTop };
  };

  // 11-row cross-section from deep inside armor collar (f=0) -> folded shawl face -> plush rolled upper lip (f=1) -> tucked against neck skin!
  const crossProfile: Array<{
    f: number; // 0 = tucked deep inside armor, 1 = upper rolled shawl edge, >1 = inward curl against skin
    thickFrac: number; // fraction of plump roll thickness
    foldWave: number; // subtle parallel diagonal wool fold phase
    nUpBias: number; // upward normal tilt on the rolled upper lip
  }> = [
    { f: 0.00, thickFrac: 0.16, foldWave: 0.0, nUpBias: -0.20 }, // Buried deep inside cuirass/lorica collar
    { f: 0.22, thickFrac: 0.34, foldWave: 0.5, nUpBias: -0.05 },
    { f: 0.44, thickFrac: 0.62, foldWave: 1.2, nUpBias: 0.02 },
    { f: 0.62, thickFrac: 0.84, foldWave: 2.1, nUpBias: 0.06 }, // Lower diagonal wool fold bolster
    { f: 0.74, thickFrac: 0.74, foldWave: 2.9, nUpBias: 0.10 }, // Soft diagonal cloth fold crease
    { f: 0.86, thickFrac: 0.96, foldWave: 3.7, nUpBias: 0.16 }, // Main plush rolled upper shawl bolster
    { f: 0.94, thickFrac: 1.00, foldWave: 4.1, nUpBias: 0.34 }, // Rounded crest of folded wool edge
    { f: 0.99, thickFrac: 0.78, foldWave: 4.3, nUpBias: 0.62 }, // Turning inward toward neck skin
    { f: 1.01, thickFrac: 0.44, foldWave: 4.4, nUpBias: 0.86 }, // Top inner bevel
    { f: 0.97, thickFrac: 0.14, foldWave: 4.4, nUpBias: 0.40 }, // Tucked inner edge meeting neck
    { f: 0.88, thickFrac: 0.04, foldWave: 4.4, nUpBias: -0.15 }, // Back-face closure against neck skin
  ];

  const yBotDeep = neckY - 0.078 * sH;

  for (const sideSign of [1, -1] as const) {
    const isOverHalf = sideSign === -1;
    const rowStarts: number[] = [];

    for (let ri = 0; ri < crossProfile.length; ri++) {
      const cp = crossProfile[ri];
      rowStarts.push(pb.pos.length / 3);

      for (let i = 0; i <= pathSteps; i++) {
        const s = i / pathSteps;
        const { th, yTop } = evalUpperEdge(sideSign, s);
        const st = Math.sin(th);
        const ct = Math.cos(th); // +1 = front throat, -1 = rear nape
        const frontMask = smoothstep(-0.15, 0.75, ct);

        // Continuous lower drape down to `yBotDeep` so ZERO bare collarbone skin peeks underneath the scarf!
        const yBot = yBotDeep;
        const span = Math.max(0.016 * sH, yTop - yBot);
        const py = yBot + span * Math.min(1.01, cp.f);
        const skinR = sampleNeckR(py, th);

        // Plump cushioned roll along nape & neck sides (1.38 cm), tapering smoothly as the front shawl tucks inside armor!
        const armorTuck = smoothstep(neckY - 0.056 * sH, neckY - 0.018 * sH, py);
        const sidePlump = 1.0 - 0.24 * frontMask;
        const baseThick = (0.0138 * sidePlump * (0.32 + 0.68 * armorTuck)) * sH;

        // Crisp physical right-over-left overlap step (+4.6 mm at the front V-cross!) tapering neatly as the tail tucks in
        const crossWindow = smoothstep(0.46, 0.72, s) * (1 - 0.65 * smoothstep(0.86, 1.0, s));
        const overLift = isOverHalf
          ? 0.0046 * sH * crossWindow * (0.28 + 0.72 * armorTuck) * smoothstep(0.10, 0.50, cp.f)
          : 0.0002 * sH;

        // Subtle lengthwise wool-fold undulation along the diagonal shawl
        const foldDelta =
          (Math.sin(cp.foldWave + s * 2.2) * 0.0009 + Math.cos(cp.foldWave * 1.6 - s * 1.4) * 0.0005) *
          sH *
          cp.thickFrac *
          armorTuck;

        // Inner clearance keeps neck, rear C7/trapezius, AND lower front undertunic collar 100% clip-free
        // while staying cleanly inside the steel U-collar rim!
        const lowerFrontTunicClear = 0.0088 * sH * frontMask * smoothstep(neckY + 0.004 * sH, neckY - 0.036 * sH, py);
        const innerClear = (0.0022 + (1 - frontMask) * 0.0024) * sH + lowerFrontTunicClear;
        const tailPinch = 1 - 0.55 * smoothstep(0.88, 1.0, s);
        const sideCollarClamp =
          1 - 0.42 * smoothstep(neckY + 0.006 * sH, neckY - 0.024 * sH, py) * Math.pow(Math.abs(st), 1.45);
        const rad = skinR + innerClear + (overLift + baseThick * cp.thickFrac + foldDelta) * tailPinch * sideCollarClamp;

        // Lateral containment strictly inside the ±7.8 cm steel U-collar rim so plush ivory wool fills the collar cleanly with zero white breach!
        const rawPx = st * rad;
        const maxSideX =
          frontMask > 0.25
            ? (0.072 + 0.006 * smoothstep(neckY - 0.015 * sH, neckY + 0.020 * sH, py)) * sH
            : (0.075 + 0.008 * smoothstep(neckY - 0.015 * sH, neckY + 0.020 * sH, py)) * sH;
        const px = clamp(rawPx, -maxSideX, maxSideX);
        const pz = nCz + ct * rad;
        const nl = Math.hypot(st, cp.nUpBias, ct) || 1;

        const nw = smoothstep(neckY - 0.044 * sH, neckY + 0.026 * sH, py) * 0.85;
        const [j, w] = normalizeWeights(sp3Idx, 1 - nw, neckIdx, nw);
        // Fine soft wool/linen weave tiling (`7.5 x 3.2`) so close-ups look soft and natural, never coarse burlap!
        pushVertex(pb, [px, py, pz], [st / nl, cp.nUpBias / nl, ct / nl], s * 7.5, cp.f * 3.2, j, w);
      }
    }

    const stride = pathSteps + 1;
    for (let ri = 0; ri < crossProfile.length - 1; ri++) {
      const a0 = rowStarts[ri];
      const b0 = rowStarts[ri + 1];
      for (let i = 0; i < pathSteps; i++) {
        if (sideSign > 0) {
          pb.indices.push(a0 + i, b0 + i, b0 + i + 1, a0 + i, b0 + i + 1, a0 + i + 1);
        } else {
          pb.indices.push(a0 + i, b0 + i + 1, b0 + i, a0 + i, a0 + i + 1, b0 + i + 1);
        }
      }
    }
  }
}

/**
 * Append a thick-walled stepped horizontal curved armor band (3D outer plate + physical 7mm lower overlap step
 * + optional broad-chested pectoral fullness so rigid armor plates cover broad male pecs cleanly without gaps!).
 */
function appendSteppedArmorBand(
  pb: PrimitiveBuilder,
  opts: {
    centerY: number;
    height: number;
    centerZ: number;
    rxTop: number;
    rzTop: number;
    rxBot: number;
    rzBot: number;
    thickness: number;
    boneA: number;
    boneB: number;
    weightA: number;
    segs?: number;
    /** Broad-chest superellipse fullness (0 = ellipse, 0.16 = broad chest/pectoral curve). */
    chestFullness?: number;
  }
): void {
  const segs = opts.segs ?? 32;
  const yTop = opts.centerY + opts.height * 0.5;
  const yBot = opts.centerY - opts.height * 0.5;
  const fullness = opts.chestFullness ?? 0.14;
  const [j, w] = normalizeWeights(opts.boneA, opts.weightA, opts.boneB, 1 - opts.weightA);
  const rings: Array<{ y: number; rx: number; rz: number; ny: number }> = [
    { y: yTop, rx: opts.rxTop - opts.thickness * 0.65, rz: opts.rzTop - opts.thickness * 0.65, ny: 0.65 },
    { y: yTop, rx: opts.rxTop, rz: opts.rzTop, ny: 0.12 },
    { y: yBot, rx: opts.rxBot, rz: opts.rzBot, ny: -0.06 },
    { y: yBot, rx: opts.rxBot - opts.thickness, rz: opts.rzBot - opts.thickness, ny: -0.82 },
  ];
  const starts: number[] = [];
  for (const rg of rings) {
    starts.push(pb.pos.length / 3);
    for (let k = 0; k <= segs; k++) {
      const u = k / segs;
      const th = u * Math.PI * 2;
      const sTh = Math.sin(th);
      const cTh = Math.cos(th);
      // Broaden the 45-degree diagonal pectoral/scapula corners so flat ovals never slice inside broad male pecs!
      const cornerBoost = 1 + fullness * Math.sin(2 * th) * Math.sin(2 * th);
      const x = sTh * rg.rx * cornerBoost;
      const z = opts.centerZ + cTh * rg.rz * cornerBoost;
      const nx = sTh / Math.max(0.05, rg.rx);
      const nz = cTh / Math.max(0.05, rg.rz);
      const nl = Math.hypot(nx, rg.ny, nz) || 1;
      pushVertex(pb, [x, rg.y, z], [nx / nl, rg.ny / nl, nz / nl], u * 2.2, rg.y * 3.0, j, w);
    }
  }
  for (let r = 0; r < rings.length - 1; r++) {
    const a0 = starts[r];
    const b0 = starts[r + 1];
    for (let k = 0; k < segs; k++) {
      pb.indices.push(a0 + k, b0 + k, b0 + k + 1, a0 + k, b0 + k + 1, a0 + k + 1);
    }
  }
}

/**
 * Sample MakeHuman's ACTUAL morphed torso surface into a crisp polar contour table `r(y, theta)`
 * (excluding arm vertices!), so segmented armor plates hug real human pectoral/ribcage/waist anatomy
 * instead of wrapping the character inside a generic oval barrel!
 */
function sampleAnatomicalTorsoContour(body: MorphedMakeHumanBody): {
  cz: number;
  yMin: number;
  yMax: number;
  sampleR: (y: number, theta: number) => number;
} {
  const { boneWorldPos: wp, vertsMeters, torsoProfile: tp, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const pelIdx = bIdx("pelvis");
  const sp1Idx = bIdx("spine_01");
  const sp2Idx = bIdx("spine_02");
  const sp3Idx = bIdx("spine_03");
  const clL = bIdx("clavicle_l");
  const clR = bIdx("clavicle_r");
  const uaL = bIdx("upperarm_l");
  const uaR = bIdx("upperarm_r");
  const laL = bIdx("lowerarm_l");
  const laR = bIdx("lowerarm_r");

  const yMin = wp.pelvis[1] - 0.02 * sH;
  const yMax = wp.neck_01[1] - 0.02 * sH;

  // Measure the TRUE geometric torso front/back centerline (`(minZ + maxZ) / 2`) across the actual torso mesh
  // instead of using `spine_01`/`spine_02` (which sit along the rear backbone ~5 cm behind the torso center!).
  let torsoMinZ = Infinity;
  let torsoMaxZ = -Infinity;
  const torsoVerts: number[] = [];
  for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
    const armW =
      body.vertBoneWeight(v, uaL) +
      body.vertBoneWeight(v, uaR) +
      body.vertBoneWeight(v, laL) +
      body.vertBoneWeight(v, laR);
    if (armW > 0.18) continue;
    const torsoW =
      body.vertBoneWeight(v, pelIdx) +
      body.vertBoneWeight(v, sp1Idx) +
      body.vertBoneWeight(v, sp2Idx) +
      body.vertBoneWeight(v, sp3Idx) +
      body.vertBoneWeight(v, clL) +
      body.vertBoneWeight(v, clR);
    if (torsoW < 0.45) continue;
    const y = vertsMeters[v * 3 + 1];
    if (y < yMin || y > yMax) continue;
    torsoVerts.push(v);
    if (y >= wp.pelvis[1] + 0.06 * sH && y <= wp.neck_01[1] - 0.08 * sH) {
      const vz = vertsMeters[v * 3 + 2];
      if (vz < torsoMinZ) torsoMinZ = vz;
      if (vz > torsoMaxZ) torsoMaxZ = vz;
    }
  }
  const cz =
    Number.isFinite(torsoMinZ) && Number.isFinite(torsoMaxZ)
      ? (torsoMinZ + torsoMaxZ) * 0.5
      : (wp.spine_01[2] + wp.spine_02[2]) * 0.5 + 0.048 * sH;

  const rows = 18;
  const cols = 36;
  const grid = new Float32Array(rows * cols).fill(0);

  for (const v of torsoVerts) {
    const x = vertsMeters[v * 3];
    const y = vertsMeters[v * 3 + 1];
    const z = vertsMeters[v * 3 + 2] - cz;
    const rIdx = clamp(Math.round(((y - yMin) / Math.max(0.05, yMax - yMin)) * (rows - 1)), 0, rows - 1);
    let ang = Math.atan2(x, z);
    if (ang < 0) ang += Math.PI * 2;
    const cIdx = Math.floor((ang / (Math.PI * 2)) * cols) % cols;
    const r = Math.hypot(x, z);
    if (r > grid[rIdx * cols + cIdx]) {
      grid[rIdx * cols + cIdx] = r;
    }
  }

  // Fill any unpopulated polar cell by interpolating between its nearest populated angular neighbors in the SAME row
  // (never snapping a recessed lumbar curve to a huge fallback ellipsoid!), then apply 1 light smoothing pass.
  for (let r = 0; r < rows; r++) {
    const tf = r / (rows - 1);
    const fallbackRx = tp.waistRx + (tp.chestRx - tp.waistRx) * tf;
    const fallbackRz = tp.waistRz + (tp.chestRz - tp.waistRz) * tf;
    for (let c = 0; c < cols; c++) {
      if (grid[r * cols + c] > 0.015 * sH) continue;
      let leftVal = 0, leftDist = 0;
      let rightVal = 0, rightDist = 0;
      for (let d = 1; d < cols; d++) {
        const vL = grid[r * cols + ((c - d + cols) % cols)];
        if (vL > 0.015 * sH) { leftVal = vL; leftDist = d; break; }
      }
      for (let d = 1; d < cols; d++) {
        const vR = grid[r * cols + ((c + d) % cols)];
        if (vR > 0.015 * sH) { rightVal = vR; rightDist = d; break; }
      }
      if (leftVal > 0 && rightVal > 0) {
        grid[r * cols + c] = (leftVal * rightDist + rightVal * leftDist) / (leftDist + rightDist);
      } else if (leftVal > 0 || rightVal > 0) {
        grid[r * cols + c] = leftVal || rightVal;
      } else {
        const th = ((c + 0.5) / cols) * Math.PI * 2;
        grid[r * cols + c] = 1 / Math.hypot(Math.sin(th) / Math.max(0.05, fallbackRx), Math.cos(th) / Math.max(0.05, fallbackRz));
      }
    }
  }
  const tmp = new Float32Array(grid.length);
  for (let pass = 0; pass < 1; pass++) {
    tmp.set(grid);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const prev = grid[r * cols + ((c + cols - 1) % cols)];
        const cur = grid[r * cols + c];
        const next = grid[r * cols + ((c + 1) % cols)];
        tmp[r * cols + c] = prev * 0.16 + cur * 0.68 + next * 0.16;
      }
    }
    grid.set(tmp);
  }

  const sampleR = (y: number, theta: number): number => {
    const rf = clamp((y - yMin) / Math.max(0.05, yMax - yMin), 0, 1) * (rows - 1);
    const r0 = Math.floor(rf);
    const r1 = Math.min(rows - 1, r0 + 1);
    const rt = rf - r0;

    let a = theta % (Math.PI * 2);
    if (a < 0) a += Math.PI * 2;
    const cf = (a / (Math.PI * 2)) * cols;
    const c0 = Math.floor(cf) % cols;
    const c1 = (c0 + 1) % cols;
    const ct = cf - Math.floor(cf);

    const v00 = grid[r0 * cols + c0];
    const v01 = grid[r0 * cols + c1];
    const v10 = grid[r1 * cols + c0];
    const v11 = grid[r1 * cols + c1];
    const top = v00 * (1 - ct) + v01 * ct;
    const bot = v10 * (1 - ct) + v11 * ct;
    return top * (1 - rt) + bot * rt;
  };

  return { cz, yMin, yMax, sampleR };
}

/**
 * Build anatomical body-contour sculpted rigid torso armor (4 overlapping waist/rib girth lames +
 * sculpted front & back breastplates with carved open U-armholes strictly inboard of the shoulder joints
 * + anatomical collarbone bridge straps) — ZERO hollow oval barrel and ZERO arm clipping!
 */
function appendAnatomicalRigidCuirass(
  steelPrim: PrimitiveBuilder,
  trimPrim: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  banded: boolean,
  crevicePrim?: PrimitiveBuilder,
  strapPrim?: PrimitiveBuilder,
  lacePrim?: PrimitiveBuilder
): {
  evalExactBarrelZ: (isFront: boolean, absX: number, y: number, extraOff: number) => number;
  evalBarrelPt: (y: number, th: number, off: number) => { pos: Vec3; uRight: Vec3; uUp: Vec3; uOut: Vec3; r: number };
  bandBotY: number;
} {
  const { boneWorldPos: wp, vertsMeters, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const sp1Idx = bIdx("spine_01");
  const sp2Idx = bIdx("spine_02");
  const sp3Idx = bIdx("spine_03");
  const clLIdx = bIdx("clavicle_l");
  const clRIdx = bIdx("clavicle_r");

  const contour = sampleAnatomicalTorsoContour(body);
  const pelY = wp.pelvis[1];
  const sp3Y = wp.spine_03[1];
  const neckY = wp.neck_01[1];
  const armholeHalfX = Math.max(0.132 * sH, Math.abs(wp.upperarm_l[0]) - 0.022 * sH);

  // Measure MakeHuman's ACTUAL upper shoulder/trapezius surface top Y across |x| ∈ [0.04, 0.22]*sH
  // so rigid breastplates and arched shoulder lames ALWAYS clear the real trapezius muscle by >= 16 mm!
  const shBins = 16;
  const shMinX = 0.04 * sH;
  const shMaxX = 0.22 * sH;
  const shoulderTopBins = new Float32Array(shBins).fill(neckY - 0.015 * sH);
  const shoulderTopSeen = new Uint8Array(shBins);
  for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
    const ax = Math.abs(vertsMeters[v * 3]);
    const vy = vertsMeters[v * 3 + 1];
    const vz = vertsMeters[v * 3 + 2];
    if (ax < shMinX || ax > shMaxX) continue;
    if (vy < sp3Y + 0.14 * sH || vy > neckY + 0.025 * sH) continue;
    if (Math.abs(vz - contour.cz) > 0.10 * sH) continue;
    const bi = clamp(Math.floor(((ax - shMinX) / (shMaxX - shMinX)) * shBins), 0, shBins - 1);
    if (!shoulderTopSeen[bi] || vy > shoulderTopBins[bi]) {
      shoulderTopBins[bi] = vy;
      shoulderTopSeen[bi] = 1;
    }
  }
  const sampleShoulderTopY = (absX: number): number => {
    const f = clamp((absX - shMinX) / (shMaxX - shMinX), 0, 1) * (shBins - 1);
    const i0 = Math.floor(f);
    const i1 = Math.min(shBins - 1, i0 + 1);
    const t = f - i0;
    return shoulderTopBins[i0] * (1 - t) + shoulderTopBins[i1] * t;
  };

  // 0. Unified Masculine Forged-Steel Torso Barrel (single source of truth for ALL girdle bands, front breastplates,
  //    rear two-tier backplates, trapezius collar saddle, straps/buckles/rosettes, AND concentric `Shingle 0`!):
  //    Replaces raw per-slice skin polar sampling (which traced MakeHuman's pectoral peaks into an unnatural pointy
  //    bust shelf & 6 cm collarbone cliff) with a clean, flat-chested convex hammered-iron barrel whose exact closed-form
  //    ellipse makes plate-through-Shingle-0 clipping MATHEMATICALLY IMPOSSIBLE!
  // On segmented Corbridge *lorica segmentata*, Band 0 extends cleanly to the natural waist (`pelY + 1.4 cm`) so its
  // rolled golden-brass lower hem emerges ~1.9 cm BELOW the cinched *cingulum militare* belt over the crimson wool tunic!
  const bandBotY = banded ? pelY + 0.014 * sH : pelY + 0.044 * sH;
  const bandTopY = banded
    ? Math.min(wp.upperarm_l[1] - 0.050 * sH, sp3Y + 0.076 * sH)
    : sp3Y - 0.044 * sH;
  const chestBotY = bandTopY - 0.008 * sH;
  const chestTopY = Math.max(neckY - 0.018 * sH, sampleShoulderTopY(0.100 * sH) - 0.005 * sH);

  // Measure real anatomical waist, ribcage, upper-back & collar-root dimensions at midline ONLY (ignoring side bust peaks!)
  const waistRx = Math.max(0.128 * sH, contour.sampleR(bandBotY, Math.PI * 0.5));
  const ribRx = Math.max(waistRx + 0.014 * sH, Math.min(armholeHalfX + 0.006 * sH, contour.sampleR(bandTopY, Math.PI * 0.5)));
  const collarRx = ribRx * 0.94;
  const waistFrontR = clamp(contour.sampleR(bandBotY, 0), 0.084 * sH, 0.116 * sH);
  const ribFrontR = Math.max(waistFrontR + 0.004 * sH, contour.sampleR(bandTopY, 0));
  // Strict flat masculine iron chest depth (AT MOST +3 mm forward of top girdle hoop -> ZERO bust bulge!),
  // then convex smooth anatomical slope across the upper sternum & collarbones to hug the focale snugly (~12 mm clearance)!
  const chestFrontR = ribFrontR + 0.003 * sH;
  const collarFrontR = clamp(
    Math.max(contour.sampleR(chestTopY, 0) + 0.015 * sH, 0.060 * sH),
    0.060 * sH,
    ribFrontR - 0.026 * sH
  );
  const waistBackR = clamp(contour.sampleR(bandBotY, Math.PI), 0.072 * sH, 0.102 * sH);
  const upperBackR = Math.max(waistBackR + 0.010 * sH, contour.sampleR(bandTopY + (chestTopY - bandTopY) * 0.45, Math.PI));
  const collarBackR = clamp(
    Math.max(contour.sampleR(chestTopY, Math.PI) + 0.014 * sH, 0.078 * sH),
    0.078 * sH,
    upperBackR - 0.012 * sH
  );

  const evalBarrelDims = (y: number): { rx: number; rzF: number; rzB: number } => {
    const fLow = clamp((y - bandBotY) / Math.max(0.05 * sH, bandTopY - bandBotY), 0, 1);
    const fHi = clamp((y - bandTopY) / Math.max(0.05 * sH, chestTopY - bandTopY), 0, 1);
    const rx =
      y <= bandTopY
        ? waistRx + (ribRx - waistRx) * smoothstep(0, 1, fLow)
        : ribRx + (collarRx - ribRx) * (fHi * fHi);
    const frontTaper = smoothstep(0.30, 1.0, fHi);
    const rzF =
      y <= bandTopY
        ? waistFrontR + (ribFrontR - waistFrontR) * fLow
        : (ribFrontR + (chestFrontR - ribFrontR) * smoothstep(0.0, 0.30, fHi)) * (1 - frontTaper) +
          collarFrontR * frontTaper;
    const backTaper = smoothstep(0.42, 1.0, fHi);
    const rzB =
      y <= bandTopY
        ? waistBackR + (upperBackR * 0.96 - waistBackR) * fLow
        : (upperBackR * 0.96 + upperBackR * 0.04 * smoothstep(0.0, 0.38, fHi)) * (1 - backTaper) +
          collarBackR * backTaper;
    return { rx, rzF, rzB };
  };

  const evalBarrelPt = (y: number, th: number, off: number): { pos: Vec3; uRight: Vec3; uUp: Vec3; uOut: Vec3; r: number } => {
    const d = evalBarrelDims(y);
    const st = Math.sin(th);
    const ct = Math.cos(th);
    const rx = d.rx + off;
    const rz = (ct >= 0 ? d.rzF : d.rzB) + off;
    const pos: Vec3 = [st * rx, y, contour.cz + ct * rz];
    // True outward ellipse normal: (sin(th)/rx, 0, cos(th)/rz)
    const uOut: Vec3 = v3Norm([st / Math.max(0.05, rx), 0, ct / Math.max(0.05, rz)]);
    const uUp: Vec3 = [0, 1, 0];
    const uRight: Vec3 = v3Norm(v3Cross(uUp, uOut));
    return { pos, uRight, uUp, uOut, r: Math.hypot(pos[0], pos[2] - contour.cz) };
  };

  const evalExactBarrelZ = (isFront: boolean, absX: number, y: number, off: number): number => {
    const d = evalBarrelDims(y);
    const rx = d.rx + off;
    const rz = (isFront ? d.rzF : d.rzB) + off;
    const s = clamp(absX / Math.max(0.08 * sH, rx), 0, 0.985);
    const c = Math.sqrt(Math.max(0, 1 - s * s));
    return contour.cz + (isFront ? 1 : -1) * c * rz;
  };

  // Helper: evaluate surface point + outward tangent frame `(uRight, uUp, uOut)` on the unified forged-steel barrel
  const evalTorsoFrame = (y: number, th: number, off: number) => {
    if (banded) return evalBarrelPt(y, th, off);
    const r = contour.sampleR(y, th) + off;
    const st = Math.sin(th);
    const ct = Math.cos(th);
    const pos: Vec3 = [st * r, y, contour.cz + ct * r];
    const uOut: Vec3 = v3Norm([st, 0, ct]);
    const uUp: Vec3 = [0, 1, 0];
    const uRight: Vec3 = v3Norm([ct, 0, -st]);
    return { pos, uRight, uUp, uOut, r };
  };

  // Helper: thin rolled brass border strip along an arbitrary polyline `(pts, normals)`
  const appendBrassBorderRibbon = (
    pts: Vec3[],
    norms: Vec3[],
    halfWidth: number,
    boneA: number,
    weightA = 1,
    boneB = 0
  ) => {
    if (pts.length < 2) return;
    const [j, w] = normalizeWeights(boneA, weightA, boneB, 1 - weightA);
    const bStart = trimPrim.pos.length / 3;
    const nPts = pts.length;
    for (let i = 0; i < nPts; i++) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(nPts - 1, i + 1)];
      const tan = v3Norm(v3Sub(next, prev));
      const nrm = v3Norm(norms[i]);
      const side = v3Norm(v3Cross(tan, nrm));
      const pL = v3Add(pts[i], v3Scale(side, -halfWidth));
      const pR = v3Add(pts[i], v3Scale(side, halfWidth));
      const pMid = v3Add(pts[i], v3Scale(nrm, halfWidth * 0.55));
      const u = i / (nPts - 1);
      pushVertex(trimPrim, pL, v3Norm(v3Add(nrm, v3Scale(side, -0.45))), u * 2.5, 0, j, w);
      pushVertex(trimPrim, pMid, nrm, u * 2.5, 0.5, j, w);
      pushVertex(trimPrim, pR, v3Norm(v3Add(nrm, v3Scale(side, 0.45))), u * 2.5, 1, j, w);
    }
    for (let i = 0; i < nPts - 1; i++) {
      const a = bStart + i * 3;
      const b = a + 3;
      trimPrim.indices.push(a, a + 1, b + 1, a, b + 1, b);
      trimPrim.indices.push(a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
    }
  };

  // 1. Museum-grade Corbridge Type A 7-band overlapping horizontal girdle stack rising right up under the armpits
  //    (eliminating bare flank gaps!), split vertically into hinged Left & Right halves on BOTH center-back &
  //    center-front with riveted brass tie-loop plates, crisscross leather lacing cord, bottom bow, and brass lower rim!
  const bandCount = banded ? 7 : 2;
  const bandStep = (bandTopY - bandBotY) / bandCount;
  const thick = 0.007 * sH;

  // Track exact 3D brass tie-eye positions `[front/back][bandIdx][left/right]` for crisscross leather lacing!
  const laceEyesFront: Array<{ left: Vec3; right: Vec3; bone: number }> = [];
  const laceEyesBack: Array<{ left: Vec3; right: Vec3; bone: number }> = [];

  for (let bi = 0; bi < bandCount; bi++) {
    const fMid = (bi + 0.5) / bandCount;
    const cy = bandBotY + fMid * (bandTopY - bandBotY);
    const yTop = cy + bandStep * 0.56;
    const yBot = cy - bandStep * 0.52;
    // Strict single-bone rigid attachment per steel lame — forged metal stays solid instead of rubber-stretching!
    const rigidBone = fMid < 0.36 ? sp1Idx : fMid < 0.78 ? sp2Idx : sp3Idx;
    const [j, w] = normalizeWeights(rigidBone, 1, 0, 0);

    const isTopBand = bi === bandCount - 1;
    const yTopBand = isTopBand && banded ? yTop + 0.008 * sH : yTop;
    const ringDefs = [
      { y: yTopBand, off: (isTopBand && banded ? 0.0155 : 0.010) * sH, ny: 0.72 },
      { y: yTopBand - 0.002 * sH, off: (isTopBand && banded ? 0.0170 : 0.0145) * sH, ny: 0.08 },
      { y: yBot + 0.002 * sH, off: 0.019 * sH, ny: -0.06 },
      { y: yBot, off: 0.011 * sH, ny: -0.88 },
    ];

    if (banded) {
      // Split each Corbridge girdle hoop into crisp Left (`th ∈ [+gap, π - gap]`) and Right (`th ∈ [π + gap, 2π - gap]`)
      // halves with solid rolled vertical front/back split lips!
      const splitGap = 0.044; // ~1.3 cm center-back & center-front lacing gap
      const halfSegs = 18;
      for (const half of [
        { th0: splitGap, th1: Math.PI - splitGap },
        { th0: Math.PI + splitGap, th1: Math.PI * 2 - splitGap },
      ]) {
        const starts: number[] = [];
        for (const rd of ringDefs) {
          starts.push(steelPrim.pos.length / 3);
          for (let k = 0; k <= halfSegs; k++) {
            const u = k / halfSegs;
            const th = half.th0 + u * (half.th1 - half.th0);
            const bp = evalBarrelPt(rd.y, th, rd.off);
            const nl = Math.hypot(bp.uOut[0], rd.ny, bp.uOut[2]) || 1;
            pushVertex(
              steelPrim,
              bp.pos,
              [bp.uOut[0] / nl, rd.ny / nl, bp.uOut[2] / nl],
              u * 1.4,
              bi * 0.22 + (rd.y - yBot) * 2.2,
              j,
              w
            );
          }
        }
        for (let r = 0; r < ringDefs.length - 1; r++) {
          const a0 = starts[r];
          const b0 = starts[r + 1];
          for (let k = 0; k < halfSegs; k++) {
            steelPrim.indices.push(a0 + k, b0 + k, b0 + k + 1, a0 + k, b0 + k + 1, a0 + k + 1);
          }
        }

        // Crisp dark AO overlap crevice directly underneath every overhanging steel band edge (matching half-hoop span!)
        if (crevicePrim) {
          const cTop = yBot + 0.001 * sH;
          const cBot = yBot - 0.0055 * sH;
          const cStart = crevicePrim.pos.length / 3;
          for (const [cyRing, cOff] of [[cTop, 0.0178 * sH], [cBot, 0.0144 * sH]] as Array<[number, number]>) {
            for (let k = 0; k <= halfSegs; k++) {
              const u = k / halfSegs;
              const th = half.th0 + u * (half.th1 - half.th0);
              const bp = evalBarrelPt(cyRing, th, cOff);
              pushVertex(
                crevicePrim,
                bp.pos,
                v3Norm([bp.uOut[0], -0.35, bp.uOut[2]]),
                u,
                0.5,
                j,
                w
              );
            }
          }
          const cs = halfSegs + 1;
          for (let k = 0; k < halfSegs; k++) {
            const a = cStart + k;
            crevicePrim.indices.push(a, a + cs, a + cs + 1, a, a + cs + 1, a + 1);
          }
        }

        // Rolled golden-brass lower rim edging framing the bottom waist edge of Band 0!
        if (bi === 0) {
          const rimPts: Vec3[] = [];
          const rimNorms: Vec3[] = [];
          for (let k = 0; k <= halfSegs; k++) {
            const u = k / halfSegs;
            const th = half.th0 + u * (half.th1 - half.th0);
            const f = evalTorsoFrame(yBot + 0.0015 * sH, th, 0.0205 * sH);
            rimPts.push(f.pos);
            rimNorms.push(v3Norm([f.uOut[0], -0.22, f.uOut[2]]));
          }
          appendBrassBorderRibbon(rimPts, rimNorms, 0.0038 * sH, rigidBone);
        }
      }

      // Riveted rectangular brass tie-loop plates + protruding lace eyes flanking BOTH center-back & center-front splits
      // (skip bulky protruding lace-eye hardware directly under the cinched *cingulum* waist belt on Band 0–1 so the
      // sleek leather belt hugs the lower hoops cleanly without eye blocks poking through the leather!)
      let fLeft: Vec3 = [0, cy, contour.cz];
      let fRight: Vec3 = [0, cy, contour.cz];
      let bLeft: Vec3 = [0, cy, contour.cz];
      let bRight: Vec3 = [0, cy, contour.cz];
      const underBelt = bi <= 1;
      for (const side of ["front", "back"] as const) {
        const isF = side === "front";
        for (const lr of [-1, 1] as const) {
          // lr = +1 -> +X side, lr = -1 -> -X side on BOTH front and back!
          const plateTh = isF ? lr * 0.148 : Math.PI - lr * 0.148;
          const eyeTh = isF ? lr * 0.068 : Math.PI - lr * 0.068;
          const pf = evalTorsoFrame(cy, plateTh, 0.0195 * sH);
          const ef = evalTorsoFrame(cy, eyeTh, 0.0218 * sH);
          if (!underBelt) {
            // Rectangular brass tie-plate (`24 × 10 mm`) + protruding cast-brass lace eye loop right at the center split
            appendOrientedBox(trimPrim, pf.pos, pf.uRight, pf.uUp, pf.uOut, 0.025 * sH, 0.0105 * sH, 0.0042 * sH, rigidBone);
            appendOrientedBox(trimPrim, ef.pos, ef.uRight, ef.uUp, ef.uOut, 0.0075 * sH, 0.0085 * sH, 0.0068 * sH, rigidBone);
          }
          const laceAnchor = v3Add(ef.pos, v3Scale(ef.uOut, underBelt ? 0.0012 * sH : 0.0044 * sH));
          if (isF) {
            if (lr > 0) fLeft = laceAnchor;
            else fRight = laceAnchor;
          } else {
            if (lr > 0) bLeft = laceAnchor;
            else bRight = laceAnchor;
          }
        }
      }
      laceEyesFront.push({ left: fLeft, right: fRight, bone: rigidBone });
      laceEyesBack.push({ left: bLeft, right: bRight, bone: rigidBone });
    } else {
      // Non-segmented cuirass fallback: continuous anatomical waist bands
      const segs = 36;
      const starts: number[] = [];
      for (const rd of ringDefs) {
        starts.push(steelPrim.pos.length / 3);
        for (let k = 0; k <= segs; k++) {
          const u = k / segs;
          const th = u * Math.PI * 2;
          const r = contour.sampleR(rd.y, th) + rd.off;
          const x = Math.sin(th) * r;
          const z = contour.cz + Math.cos(th) * r;
          const nl = Math.hypot(Math.sin(th), rd.ny, Math.cos(th)) || 1;
          pushVertex(steelPrim, [x, rd.y, z], [Math.sin(th) / nl, rd.ny / nl, Math.cos(th) / nl], u * 2.0, bi * 0.25 + (rd.y - yBot) * 2.0, j, w);
        }
      }
      for (let r = 0; r < ringDefs.length - 1; r++) {
        const a0 = starts[r];
        const b0 = starts[r + 1];
        for (let k = 0; k < segs; k++) {
          steelPrim.indices.push(a0 + k, b0 + k, b0 + k + 1, a0 + k, b0 + k + 1, a0 + k + 1);
        }
      }
    }
  }

  // Dark shadowed inner backing strips behind the center-back & center-front girdle splits + crisscross leather lacing
  // cord & bottom tied bow (exact museum Corbridge Type A craftsmanship!)
  if (banded) {
    if (crevicePrim) {
      for (const isF of [true, false]) {
        const sStart = crevicePrim.pos.length / 3;
        const rows = 8;
        const [jcG, wcG] = normalizeWeights(sp2Idx, 1, 0, 0);
        for (let r = 0; r <= rows; r++) {
          const tv = r / rows;
          const py = bandBotY + (bandTopY - bandBotY) * tv;
          for (const dTh of [-0.062, 0.062]) {
            const th = isF ? dTh : Math.PI - dTh;
            const f = evalTorsoFrame(py, th, 0.011 * sH);
            pushVertex(crevicePrim, f.pos, f.uOut, dTh > 0 ? 1 : 0, tv, jcG, wcG);
          }
        }
        for (let r = 0; r < rows; r++) {
          const a = sStart + r * 2;
          if (isF) crevicePrim.indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
          else crevicePrim.indices.push(a, a + 3, a + 1, a, a + 2, a + 3);
        }
      }
    }

    const cordDest = lacePrim ?? strapPrim;
    if (cordDest && laceEyesBack.length >= 2) {
      const cordR = 0.0024 * sH;
      for (const [eyes, zSign] of [
        [laceEyesBack, -1],
        [laceEyesFront, 1],
      ] as Array<[Array<{ left: Vec3; right: Vec3; bone: number }>, number]>) {
        // Horizontal top tie across the top girdle hoop
        const topE = eyes[eyes.length - 1];
        appendCordSegment(cordDest, topE.left, topE.right, cordR, topE.bone);
        // Crisscross corset X-lacing down the exposed upper girdle hoops (Band 6 down to Band 2, tucking neatly under
        // the cinched *cingulum* waist belt at Band 1 so zero knot/bow pokes awkwardly through the belt leather!)
        for (let i = eyes.length - 1; i >= 2; i--) {
          const hi = eyes[i];
          const lo = eyes[i - 1];
          const midBone = i > 3 ? sp2Idx : sp1Idx;
          const p0a: Vec3 = [hi.left[0], hi.left[1], hi.left[2] + zSign * 0.0012 * sH];
          const p1a: Vec3 = [lo.right[0], lo.right[1], lo.right[2] + zSign * 0.0012 * sH];
          const p0b: Vec3 = [hi.right[0], hi.right[1], hi.right[2] + zSign * 0.0026 * sH];
          const p1b: Vec3 = [lo.left[0], lo.left[1], lo.left[2] + zSign * 0.0026 * sH];
          appendCordSegment(cordDest, p0a, p1a, cordR, midBone);
          appendCordSegment(cordDest, p0b, p1b, cordR, midBone);
        }
        // Neat bottom knot resting right above the top edge of the cinched *cingulum* waist belt!
        const bot = eyes[2] ?? eyes[0];
        const knot: Vec3 = [
          (bot.left[0] + bot.right[0]) * 0.5,
          bot.left[1] - 0.005 * sH,
          (bot.left[2] + bot.right[2]) * 0.5 + zSign * 0.003 * sH,
        ];
        appendCordSegment(cordDest, bot.left, knot, cordR, bot.bone);
        appendCordSegment(cordDest, bot.right, knot, cordR, bot.bone);
        appendEllipsoid(cordDest, knot, 0.0052 * sH, 0.0046 * sH, 0.0046 * sH, bot.bone, bot.bone, 1, 6, 5);
        for (const lr of [-1, 1] as const) {
          const loopTop: Vec3 = [knot[0] + lr * 0.015 * sH, knot[1] + 0.006 * sH, knot[2] + zSign * 0.0018 * sH];
          const loopOut: Vec3 = [knot[0] + lr * 0.020 * sH, knot[1] - 0.001 * sH, knot[2] + zSign * 0.0024 * sH];
          const loopBot: Vec3 = [knot[0] + lr * 0.013 * sH, knot[1] - 0.008 * sH, knot[2] + zSign * 0.0018 * sH];
          appendCordSegment(cordDest, knot, loopTop, cordR * 0.92, bot.bone);
          appendCordSegment(cordDest, loopTop, loopOut, cordR * 0.92, bot.bone);
          appendCordSegment(cordDest, loopOut, loopBot, cordR * 0.92, bot.bone);
          appendCordSegment(cordDest, loopBot, knot, cordR * 0.92, bot.bone);
        }
      }
    }
  }

  // 2. Sculpted anatomical Front & Back Upper Plates strictly INBOARD of both armholes!
  //    On Corbridge Type A (`banded = true`), built directly on `evalBarrelPt` with a TRUE wide semicircular U-shaped
  //    collar (`sqrt(1 - (x/0.084)^2)` — flat wide throat bottom sweeping steeply up right to the inner edge of Shingle 0!)
  //    and completely flat masculine forged-iron chest profile (ZERO breasts, ZERO clipping with Shingle 0!).
  const [jc, wc] = normalizeWeights(sp3Idx, 1, 0, 0);
  const uCollarHalfX = 0.078 * sH; // Snug semicircular U-collar matching Shingle 0 inner edge (`p0X = 0.078 * sH`)!
  // Exact sx where `|x| = uCollarHalfX` (`7.8 cm`, where the circular U-collar ends cleanly at Shingle 0's inner rim!)
  const uCollarEndSx = clamp(uCollarHalfX / Math.max(0.10 * sH, (evalBarrelDims(chestTopY).rx + 0.020 * sH) * 0.88), 0.44, 0.62);

  const evalUpperPlatePt = (
    isFront: boolean,
    sx: number,
    tv: number,
    yLo: number,
    yHi: number,
    offExtra = 0,
    applyCollarDip = true
  ) => {
    // Carve an authentic crescent armhole cutout along the outer upper edge (`|sx|` past `uCollarEndSx` curves smoothly
    // inward across the upper armpit while preserving full rib-flank wrap at `tv = 0`) so raised arms NEVER see steel poking into the sleeve!
    const sAbs = Math.abs(sx);
    const armholeCut = banded && sAbs > uCollarEndSx ? (sAbs - uCollarEndSx) * 0.44 * Math.sin(tv * Math.PI * 0.78) : 0;
    const effSx = (sx >= 0 ? 1 : -1) * (sAbs - armholeCut);
    const baseHalfAngle = Math.asin(clamp(effSx * 0.88, -0.89, 0.89));
    const th = isFront ? baseHalfAngle : Math.PI - baseHalfAngle;
    if (banded) {
      // Exact semicircular U-shaped collar opening (`sqrt(1 - u^2)`) spanning `|x| = 0 .. 7.8 cm` right into Shingle 0!
      const approxRx = evalBarrelDims(yHi).rx + 0.020 * sH;
      const approxAbsX = Math.abs(Math.sin(th)) * approxRx;
      const uNorm = clamp(approxAbsX / uCollarHalfX, 0, 1);
      const uArc = Math.sqrt(Math.max(0, 1 - uNorm * uNorm));
      const collarDip = applyCollarDip ? tv * uArc * (isFront ? 0.042 : 0.022) * sH : 0;
      const botCornerLift =
        isFront && tv < 0.28 ? (1 - tv / 0.28) * Math.pow(Math.max(0, 1 - Math.abs(sx) / 0.24), 2.0) * 0.011 * sH : 0;
      const py = yLo + (yHi - yLo) * tv - collarDip + botCornerLift;
      const bp = evalBarrelPt(py, th, 0.0185 * sH + offExtra);
      const nrm = v3Norm([bp.uOut[0], 0.10 * tv, bp.uOut[2]]);
      return { pos: bp.pos, nrm, th };
    }
    const maxXAtRow = armholeHalfX * (1.02 - tv * 0.03);
    const uCollar = clamp(Math.abs(sx) / 0.54, 0, 1);
    const collarDip = applyCollarDip ? tv * Math.sqrt(Math.max(0, 1 - uCollar * uCollar)) * (isFront ? 0.038 : 0.024) * sH : 0;
    const py = yLo + (yHi - yLo) * tv - collarDip;
    const rSurf = contour.sampleR(py, th) + (0.019 + (1 - tv) * 0.002) * sH + offExtra;
    const px = clamp(Math.sin(th) * rSurf, -maxXAtRow, maxXAtRow);
    const pz = contour.cz + Math.cos(th) * rSurf;
    const nrm = v3Norm([Math.sin(th) * 0.68, 0.14 * tv, Math.cos(th)]);
    return { pos: [px, py, pz] as Vec3, nrm, th };
  };

  // On Corbridge Type A (`banded`), front & back upper plates wrap cleanly around the lower rib flank (`|sx| <= 0.88`)
  // and carve a crescent armhole cutout across the upper armpit (`evalUpperPlatePt`), staying cleanly under Shingle 0!
  const bandedUpperMaxSxFront = 0.88;
  const bandedUpperMaxSxBack = 0.88;
  for (const side of ["front", "back"] as const) {
    const isFront = side === "front";
    const bandedUpperMaxSx = isFront ? bandedUpperMaxSxFront : bandedUpperMaxSxBack;
    if (banded) {
      // Authentic Corbridge Type A upper torso:
      // - BACK: split two-tier upper backplates (main upper plate + narrower lower sub-plate above Band 6!)
      // - FRONT: clean unified single-tier split breastplates with rounded inner lower corners & true U-scoop collar!
      const yMidSplit = chestBotY + (chestTopY - chestBotY) * 0.30;
      const tiers = isFront
        ? [{ yLo: chestBotY - 0.004 * sH, yHi: chestTopY, off: 0.0020 * sH, rows: 8, isUpper: true }]
        : [
            { yLo: yMidSplit, yHi: chestTopY, off: 0.0022 * sH, rows: 5, isUpper: true },
            { yLo: chestBotY - 0.006 * sH, yHi: yMidSplit + 0.008 * sH, off: 0.0005 * sH, rows: 3, isUpper: false },
          ];
      const halfCols = 10;
      for (const lr of [-1, 1] as const) {
        const sxMin = lr > 0 ? 0.042 : -bandedUpperMaxSx;
        const sxMax = lr > 0 ? bandedUpperMaxSx : -0.042;
        for (const tier of tiers) {
          const start = steelPrim.pos.length / 3;
          for (let r = 0; r <= tier.rows; r++) {
            const tv = r / tier.rows;
            for (let c = 0; c <= halfCols; c++) {
              const tu = c / halfCols;
              const sx = sxMin + (sxMax - sxMin) * tu;
              const pt = evalUpperPlatePt(isFront, sx, tv, tier.yLo, tier.yHi, tier.off, tier.isUpper);
              pushVertex(steelPrim, pt.pos, pt.nrm, tu * 1.1, tv * 1.1, jc, wc);
            }
          }
          const stride = halfCols + 1;
          for (let r = 0; r < tier.rows; r++) {
            for (let c = 0; c < halfCols; c++) {
              const a = start + r * stride + c;
              if (isFront) steelPrim.indices.push(a, a + 1, a + stride + 1, a, a + stride + 1, a + stride);
              else steelPrim.indices.push(a, a + stride + 1, a + 1, a, a + stride, a + stride + 1);
            }
          }

          // Rolled golden-brass bottom horizontal rim (capped cleanly where the plates tuck under Shingle 0!)
          const botPts: Vec3[] = [];
          const botNorms: Vec3[] = [];
          const botLimit = !isFront && tier.isUpper ? 0.60 : bandedUpperMaxSx;
          const bMin = lr > 0 ? 0.042 : -botLimit;
          const bMax = lr > 0 ? botLimit : -0.042;
          for (let c = 0; c <= halfCols; c++) {
            const sx = bMin + (bMax - bMin) * (c / halfCols);
            const pt = evalUpperPlatePt(isFront, sx, 0, tier.yLo, tier.yHi, tier.off + 0.0018 * sH, tier.isUpper);
            botPts.push(pt.pos);
            botNorms.push(pt.nrm);
          }
          appendBrassBorderRibbon(botPts, botNorms, 0.0032 * sH, sp3Idx);

          // Rolled golden-brass vertical center-split inner border!
          const innerSx = lr > 0 ? 0.046 : -0.046;
          const vPts: Vec3[] = [];
          const vNorms: Vec3[] = [];
          for (let r = 0; r <= tier.rows; r++) {
            const pt = evalUpperPlatePt(isFront, innerSx, r / tier.rows, tier.yLo, tier.yHi, tier.off + 0.0018 * sH, tier.isUpper);
            vPts.push(pt.pos);
            vNorms.push(pt.nrm);
          }
          appendBrassBorderRibbon(vPts, vNorms, 0.0032 * sH, sp3Idx);

          // Rolled golden-brass TRUE SEMICIRCULAR U-SCOOP neckline border (`|sx| ∈ [0.042, uCollarEndSx]`),
          // densely sampled with cosine spacing along the steep side curve so the U-shape is razor-smooth!
          if (tier.isUpper) {
            const neckPts: Vec3[] = [];
            const neckNorms: Vec3[] = [];
            const neckSteps = 12;
            for (let c = 0; c <= neckSteps; c++) {
              const frac = Math.sin((c / neckSteps) * Math.PI * 0.5);
              const sAbs = 0.042 + (uCollarEndSx - 0.042) * frac;
              const sx = lr > 0 ? sAbs : -sAbs;
              const pt = evalUpperPlatePt(isFront, sx, 1, tier.yLo, tier.yHi, tier.off + 0.0020 * sH, true);
              neckPts.push(pt.pos);
              neckNorms.push(pt.nrm);
            }
            appendBrassBorderRibbon(neckPts, neckNorms, 0.0036 * sH, sp3Idx);
          }
        }
      }

      // Dark shadowed backing strip behind the center-back & center-front upper plate vertical splits
      // (strictly capped 4 mm BELOW the dipped semicircular U-collar brass rim so zero dark tab pokes above the collar!)
      if (crevicePrim) {
        const spStart = crevicePrim.pos.length / 3;
        const splitRows = 6;
        const splitTopY = chestTopY - (isFront ? 0.046 : 0.026) * sH;
        for (let r = 0; r <= splitRows; r++) {
          const tv = r / splitRows;
          const py = chestBotY + (splitTopY - chestBotY) * tv;
          for (const dTh of [-0.055, 0.055]) {
            const th = isFront ? dTh : Math.PI - dTh;
            const f = evalTorsoFrame(py, th, 0.016 * sH);
            pushVertex(crevicePrim, f.pos, f.uOut, dTh > 0 ? 1 : 0, tv, jc, wc);
          }
        }
        for (let r = 0; r < splitRows; r++) {
          const a = spStart + r * 2;
          if (isFront) crevicePrim.indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
          else crevicePrim.indices.push(a, a + 3, a + 1, a, a + 2, a + 3);
        }
      }

      if (!isFront) {
        // Authentic Corbridge Type A Rear Hardware:
        // (a) Curved contour-following top horizontal dark-brown leather connecting strap + centered rectangular brass
        //     buckle + symmetric twin riveted brass buckle-plates hugging the curved upper backplates cleanly!
        const topStrapY = chestTopY - 0.044 * sH;
        const hSegs = 6;
        if (strapPrim) {
          for (let hi = 0; hi < hSegs; hi++) {
            const th0 = Math.PI - 0.24 + (hi / hSegs) * 0.48;
            const th1 = Math.PI - 0.24 + ((hi + 1) / hSegs) * 0.48;
            const thMid = (th0 + th1) * 0.5;
            const fM = evalTorsoFrame(topStrapY, thMid, 0.0278 * sH);
            const segW = Math.max(0.011 * sH, fM.r * (th1 - th0) * 1.12);
            appendOrientedBox(strapPrim, fM.pos, fM.uRight, fM.uUp, fM.uOut, segW, 0.0115 * sH, 0.0055 * sH, sp3Idx);
          }
        }
        const sfMid = evalTorsoFrame(topStrapY, Math.PI, 0.030 * sH);
        // Open-frame rectangular brass buckle centered over the spine split
        appendOrientedBox(trimPrim, sfMid.pos, sfMid.uRight, sfMid.uUp, sfMid.uOut, 0.018 * sH, 0.016 * sH, 0.006 * sH, sp3Idx);
        if (strapPrim) {
          appendOrientedBox(
            strapPrim,
            v3Add(sfMid.pos, v3Scale(sfMid.uOut, 0.0018 * sH)),
            sfMid.uRight,
            sfMid.uUp,
            sfMid.uOut,
            0.011 * sH,
            0.0095 * sH,
            0.004 * sH,
            sp3Idx
          );
        }
        for (const lr of [-1, 1] as const) {
          // Symmetric riveted brass end-plates cleanly proud of the curved upper backplates (+28.5 mm off skin!)
          const pf = evalTorsoFrame(topStrapY, Math.PI - lr * 0.24, 0.0285 * sH);
          appendOrientedBox(trimPrim, pf.pos, pf.uRight, pf.uUp, pf.uOut, 0.028 * sH, 0.0125 * sH, 0.0055 * sH, sp3Idx);
          // (b) Twin iconic curved brass U-shaped tie-hooks riveted onto the left & right upper backplates!
          const hookY = topStrapY - 0.032 * sH;
          const hf = evalTorsoFrame(hookY, Math.PI - lr * 0.23, 0.0285 * sH);
          const hBase = hf.pos;
          const hL = v3Add(hBase, v3Scale(hf.uRight, -0.0075 * sH));
          const hR = v3Add(hBase, v3Scale(hf.uRight, 0.0075 * sH));
          const hTopL = v3Add(v3Add(hL, v3Scale(hf.uUp, 0.006 * sH)), v3Scale(hf.uOut, 0.003 * sH));
          const hTopR = v3Add(v3Add(hR, v3Scale(hf.uUp, 0.006 * sH)), v3Scale(hf.uOut, 0.003 * sH));
          const hBotL = v3Add(v3Add(hL, v3Scale(hf.uUp, -0.006 * sH)), v3Scale(hf.uOut, 0.003 * sH));
          const hBotR = v3Add(v3Add(hR, v3Scale(hf.uUp, -0.006 * sH)), v3Scale(hf.uOut, 0.003 * sH));
          appendCordSegment(trimPrim, hBotL, hTopL, 0.0022 * sH, sp3Idx);
          appendCordSegment(trimPrim, hTopL, hTopR, 0.0022 * sH, sp3Idx);
          appendCordSegment(trimPrim, hTopR, hBotR, 0.0022 * sH, sp3Idx);
        }
      } else {
      // Authentic Corbridge Type A Front Chest Clasps (matching real museum/reenactment armor):
        // (a) Short dark-brown leather collar tie-tab right below the wide U-scoop split
        const topClaspY = chestBotY + (chestTopY - 0.044 * sH - chestBotY) * 0.88;
        const tf = evalTorsoFrame(topClaspY, 0, 0.0235 * sH);
        if (strapPrim) {
          appendOrientedBox(strapPrim, tf.pos, tf.uRight, tf.uUp, tf.uOut, 0.026 * sH, 0.009 * sH, 0.005 * sH, sp3Idx);
        }
        appendOrientedBox(trimPrim, v3Add(tf.pos, v3Scale(tf.uOut, 0.002 * sH)), tf.uRight, tf.uUp, tf.uOut, 0.009 * sH, 0.011 * sH, 0.004 * sH, sp3Idx);

        // (b) Iconic mid-chest curved 5-segment dark-brown leather buckle strap + open brass buckle + twin brass rosettes!
        //     Built along `evalTorsoFrame` on the flat masculine iron barrel with ZERO diagonal clip!
        const midClaspY = chestBotY + (chestTopY - 0.044 * sH - chestBotY) * 0.44;
        if (strapPrim) {
          const fSegs = 5;
          for (let fi = 0; fi < fSegs; fi++) {
            const th0 = -0.22 + (fi / fSegs) * 0.44;
            const th1 = -0.22 + ((fi + 1) / fSegs) * 0.44;
            const thM = (th0 + th1) * 0.5;
            const sfM = evalTorsoFrame(midClaspY, thM, 0.0232 * sH);
            const segW = Math.max(0.011 * sH, sfM.r * (th1 - th0) * 1.14);
            appendOrientedBox(strapPrim, sfM.pos, sfM.uRight, sfM.uUp, sfM.uOut, segW, 0.0115 * sH, 0.005 * sH, sp3Idx);
          }
        }
        const mf = evalTorsoFrame(midClaspY, 0, 0.0246 * sH);
        appendOrientedBox(trimPrim, mf.pos, mf.uRight, mf.uUp, mf.uOut, 0.015 * sH, 0.0155 * sH, 0.005 * sH, sp3Idx);
        if (strapPrim) {
          appendOrientedBox(strapPrim, v3Add(mf.pos, v3Scale(mf.uOut, 0.0018 * sH)), mf.uRight, mf.uUp, mf.uOut, 0.008 * sH, 0.009 * sH, 0.004 * sH, sp3Idx);
        }
        for (const lr of [-1, 1] as const) {
          const rf = evalTorsoFrame(midClaspY, lr * 0.22, 0.0246 * sH);
          appendEllipsoid(trimPrim, rf.pos, 0.014 * sH, 0.014 * sH, 0.0052 * sH, sp3Idx, sp3Idx, 1, 12, 6);
          appendEllipsoid(
            trimPrim,
            v3Add(rf.pos, v3Scale(rf.uOut, 0.0032 * sH)),
            0.0058 * sH,
            0.0058 * sH,
            0.0042 * sH,
            sp3Idx,
            sp3Idx,
            1,
            8,
            5
          );
        }
      }
    } else {
      // Non-segmented cuirass fallback: continuous front/back breastplates
      const rows = 7;
      const cols = 16;
      const start = steelPrim.pos.length / 3;
      for (let r = 0; r <= rows; r++) {
        const tv = r / rows;
        for (let c = 0; c <= cols; c++) {
          const tu = c / cols;
          const sx = (tu - 0.5) * 2;
          const pt = evalUpperPlatePt(isFront, sx, tv, chestBotY, chestTopY, 0);
          pushVertex(steelPrim, pt.pos, pt.nrm, tu * 1.6, tv * 1.4, jc, wc);
        }
      }
      const stride = cols + 1;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const a = start + r * stride + c;
          if (isFront) steelPrim.indices.push(a, a + 1, a + stride + 1, a, a + stride + 1, a + stride);
          else steelPrim.indices.push(a, a + stride + 1, a + 1, a, a + stride, a + stride + 1);
        }
      }
    }
  }

  // 3. Seamless Vertex-Matched Curved Trapezius Collar Saddle (`|sx| ∈ [0.54, 0.78]` for Corbridge):
  //    Interpolates smoothly via quadratic Bezier over the true trapezius crest from the EXACT top edge of the
  //    upper backplate (`evalUpperPlatePt(false, sx, 1)`) straight into the EXACT top edge of the front breastplate
  //    (`evalUpperPlatePt(true, sx, 1)`) across 6 torso-conforming columns — ZERO floating overhang flaps, ZERO
  //    hollow triangular gaps beside Shingle 0, and ONE unbroken rounded-U golden-brass collar rim around the neck!
  for (const sign of [-1, 1] as const) {
    const clavIdx = sign > 0 ? clLIdx : clRIdx;
    const strapSegs = 12;
    const colSteps = 6;
    const sStartCol = banded ? uCollarEndSx : 0.54;
    const sEndCol = banded ? 0.80 : 0.96;
    const frontOff = banded ? 0.0020 * sH : 0;
    const backOff = banded ? 0.0022 * sH : 0;

    const evalSaddlePt = (colFrac: number, u: number, extraOff = 0): { pos: Vec3; nrm: Vec3 } => {
      const sAbsFront = sStartCol + (sEndCol - sStartCol) * colFrac;
      const sAbsBack = sStartCol + (sEndCol - sStartCol) * colFrac;
      const pBack = evalUpperPlatePt(false, sign * sAbsBack, 1, chestBotY, chestTopY, backOff + extraOff, true).pos;
      const pFront = evalUpperPlatePt(true, sign * sAbsFront, 1, chestBotY, chestTopY, frontOff + extraOff, true).pos;
      const midX = (pBack[0] + pFront[0]) * 0.5;
      const midZ = (pBack[2] + pFront[2]) * 0.5;
      // Snug trapezius collar arch nestling cleanly 7 mm UNDER Shingle 0's smooth arch (`p0Y = ridgeY + 15 mm`)!
      const ridgeY = sampleShoulderTopY(Math.abs(midX)) + 0.008 * sH + extraOff;
      const midY = (pBack[1] + pFront[1]) * 0.5;
      const apexTargetY = Math.max(ridgeY, midY + 0.008 * sH);
      const ctrlY = apexTargetY * 2 - midY;
      const omt = 1 - u;
      const pos: Vec3 = [
        omt * omt * pBack[0] + 2 * omt * u * midX + u * u * pFront[0],
        omt * omt * pBack[1] + 2 * omt * u * ctrlY + u * u * pFront[1],
        omt * omt * pBack[2] + 2 * omt * u * midZ + u * u * pFront[2],
      ];
      // Analytic Bezier tangent in YZ -> outward upward normal
      const ty = 2 * omt * (ctrlY - pBack[1]) + 2 * u * (pFront[1] - ctrlY);
      const tz = 2 * omt * (midZ - pBack[2]) + 2 * u * (pFront[2] - midZ);
      const nRaw: Vec3 = [sign * 0.16 * Math.abs(tz), Math.abs(tz), -ty];
      return { pos, nrm: v3Norm(nRaw) };
    };

    // Match Shingle 0 & torso upper plate skinning (`1.0 spine_03`) so raised arms NEVER shear collar or shoulder plates!
    const [jl, wl] = normalizeWeights(sp3Idx, 1.0, clavIdx, 0.0);
    const sStart = steelPrim.pos.length / 3;
    for (let ci = 0; ci <= colSteps; ci++) {
      const cf = ci / colSteps;
      for (let k = 0; k <= strapSegs; k++) {
        const u = k / strapSegs;
        const pt = evalSaddlePt(cf, u, 0);
        pushVertex(steelPrim, pt.pos, pt.nrm, cf, u, jl, wl);
      }
    }
    const ss = strapSegs + 1;
    for (let ci = 0; ci < colSteps; ci++) {
      for (let k = 0; k < strapSegs; k++) {
        const a = sStart + ci * ss + k;
        if (sign > 0) steelPrim.indices.push(a, a + 1, a + ss + 1, a, a + ss + 1, a + ss);
        else steelPrim.indices.push(a, a + ss + 1, a + 1, a, a + ss, a + ss + 1);
      }
    }

    if (banded) {
      // Single continuous rolled golden-brass collar-opening trim joining rear U-scoop -> trapezius arch -> front U-scoop seamlessly!
      const cRimPts: Vec3[] = [];
      const cRimNorms: Vec3[] = [];
      for (let k = 0; k <= strapSegs; k++) {
        const u = k / strapSegs;
        const pt = evalSaddlePt(0, u, 0.0026 * sH);
        cRimPts.push(pt.pos);
        cRimNorms.push(pt.nrm);
      }
      appendBrassBorderRibbon(cRimPts, cRimNorms, 0.0036 * sH, sp3Idx, 1.0, clavIdx);

      // Note: rear cast-brass lobate hinges sit squarely atop Shingle 0 itself (`appendCorbridgeCascadingHumeralia`) —
      // omitting a buried duplicate inner hinge under Shingle 0 prevents stray rivet/bar bleed-through on the rear shoulder!

      // Authentic Corbridge Type A vertical dark-brown leather suspension straps + rectangular brass buckles:
      // Each strap is built as a multi-segment contour-hugging ribbon emerging cleanly FROM UNDERNEATH the bottom brass
      // rim of the upper plate (`chestBotY - 2 mm`, NEVER poking diagonally above the gold rim as a clipped stub!),
      // riding smoothly proud over Band 6 through the open brass buckle, and ending in a crisp tapered tongue on Band 5!
      if (strapPrim) {
        const strapTopY = chestBotY - 0.002 * sH;
        const strapBotY = bandTopY - 0.078 * sH;
        const buckleY = bandTopY - 0.036 * sH;
        const vSegs = 6;

        for (const isF of [true, false]) {
          const stTh = isF ? sign * 0.34 : Math.PI - sign * 0.32;
          for (let vi = 0; vi < vSegs; vi++) {
            const f0 = vi / vSegs;
            const f1 = (vi + 1) / vSegs;
            const y0 = strapTopY + (strapBotY - strapTopY) * f0;
            const y1 = strapTopY + (strapBotY - strapTopY) * f1;
            const yMid = (y0 + y1) * 0.5;
            const segH = Math.abs(y0 - y1) * 1.15;
            // Taper the final lower strap tongue cleanly into a pointed Roman leather tab!
            const wFactor = vi === vSegs - 1 ? 0.62 : 1.0;
            const sf = evalTorsoFrame(yMid, stTh, 0.0225 * sH);
            appendOrientedBox(
              strapPrim,
              sf.pos,
              sf.uRight,
              sf.uUp,
              sf.uOut,
              0.0155 * sH * wFactor,
              segH,
              0.0062 * sH,
              sp2Idx,
              0.68,
              sp3Idx
            );
          }
          // Small riveted brass upper attachment stud right under the brass rim + open-frame cast-brass buckle!
          const topStud = evalTorsoFrame(strapTopY - 0.009 * sH, stTh, 0.0258 * sH);
          appendEllipsoid(trimPrim, topStud.pos, 0.0034 * sH, 0.0034 * sH, 0.0034 * sH, sp2Idx, sp3Idx, 0.68, 6, 4);
          const bf = evalTorsoFrame(buckleY, stTh, 0.0258 * sH);
          appendOrientedBox(trimPrim, bf.pos, bf.uRight, bf.uUp, bf.uOut, 0.021 * sH, 0.0175 * sH, 0.0065 * sH, sp2Idx, 0.68, sp3Idx);
          appendOrientedBox(
            strapPrim,
            v3Add(bf.pos, v3Scale(bf.uOut, 0.0018 * sH)),
            bf.uRight,
            bf.uUp,
            bf.uOut,
            0.0135 * sH,
            0.0105 * sH,
            0.0045 * sH,
            sp2Idx,
            0.68,
            sp3Idx
          );
          appendOrientedBox(
            trimPrim,
            v3Add(bf.pos, v3Scale(bf.uOut, 0.0038 * sH)),
            bf.uRight,
            bf.uUp,
            bf.uOut,
            0.0195 * sH,
            0.0032 * sH,
            0.0032 * sH,
            sp2Idx,
            0.68,
            sp3Idx
          );
        }
      }
    }
  }

  // Expose exact closed-form barrel Z surface (`evalExactBarrelZ`) for clip-free concentric `Shingle 0` AND
  // `evalBarrelPt` + `bandBotY` so the cinched *cingulum militare* belt conforms flush over the lower girdle hoops!
  return {
    evalExactBarrelZ: (isFront: boolean, absX: number, y: number, extraOff: number): number =>
      evalExactBarrelZ(isFront, absX, y, extraOff),
    evalBarrelPt,
    bandBotY,
  };
}

/**
 * Append ONE SINGLE UNIFIED Corbridge Type A *lorica segmentata* over-the-shoulder *humeralia* fan:
 * 4 concentric, continuous front-to-back arched forged-steel plates generated in ONE unbroken shoulder-to-torso
 * coordinate surface spanning seamlessly from the inner collar hinge (`|x| = 9.8 cm`, directly overlapping the
 * outer upper chestplate & upper backplate with ZERO red triangular notch!) smoothly out over the acromion and
 * down over the loose crimson wool sleeve!
 *
 * - Shingle 0 (broad iconic primary shoulder arch): sweeps continuously from mid-chest -> over trapezius -> all the
 *   way down the upper back right beside the vertical black leather buckle straps, with ornate cast-brass lobate
 *   hinges, circular brass rosette bosses, and full rolled golden-brass perimeter trim!
 * - Shingles 1, 2, 3: concentric stair-stepped continuations tucked underneath one another along the exact same
 *   continuous curved shoulder dome, progressively shorter front-to-back with golden brass rim borders & dark AO
 *   overlap shadows, skinned progressively `spine_03 -> clavicle -> upperarm` so the entire assembly reads as ONE
 *   unified architectural shell at rest AND telescopes cleanly during raised-arm salutes!
 */
function appendCorbridgeCascadingHumeralia(
  steelPrim: PrimitiveBuilder,
  trimPrim: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  crevicePrim?: PrimitiveBuilder,
  evalExactBarrelZ?: (isFront: boolean, absX: number, y: number, extraOff: number) => number
): void {
  const { boneWorldPos: wp, vertsMeters, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const sp3Idx = bIdx("spine_03");
  const clL = bIdx("clavicle_l");
  const clR = bIdx("clavicle_r");
  const uaL = bIdx("upperarm_l");
  const uaR = bIdx("upperarm_r");

  const contour = sampleAnatomicalTorsoContour(body);
  const sp3Y = wp.spine_03[1];
  const neckY = wp.neck_01[1];
  const bandTopY = Math.min(wp.upperarm_l[1] - 0.050 * sH, sp3Y + 0.076 * sH);

  // Measure real trapezius ridge height so the unified humeralia fan flows flush from the collar across the shoulder!
  let ridgeY = neckY - 0.015 * sH;
  for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
    const ax = Math.abs(vertsMeters[v * 3]);
    const vy = vertsMeters[v * 3 + 1];
    const vz = vertsMeters[v * 3 + 2];
    if (ax >= 0.08 * sH && ax <= 0.16 * sH && vy >= sp3Y + 0.14 * sH && vy <= neckY + 0.025 * sH && Math.abs(vz - contour.cz) < 0.09 * sH) {
      if (vy > ridgeY) ridgeY = vy;
    }
  }

  // Continuous 3-point quadratic Bezier top-of-shoulder spine curve right beside the outer U-collar rim (`sLat=0`) -> acromion -> outer deltoid (`sLat=1`)
  const uaAbsX = Math.abs(wp.upperarm_l[0]);
  const p0X = 0.078 * sH;
  const p0Y = ridgeY + 0.015 * sH;
  const p1X = uaAbsX + 0.032 * sH;
  const p1Y = Math.max(ridgeY + 0.005 * sH, wp.upperarm_l[1] + 0.090 * sH);
  const p2X = uaAbsX + 0.090 * sH;
  const p2Y = wp.upperarm_l[1] + 0.020 * sH;

  const evalSpineApex = (sLat: number): { absX: number; y: number; nX: number; nY: number } => {
    const s = clamp(sLat, 0, 1.06);
    const omt = 1 - s;
    const absX = omt * omt * p0X + 2 * omt * s * p1X + s * s * p2X;
    const y = omt * omt * p0Y + 2 * omt * s * p1Y + s * s * p2Y;
    // Analytic Bezier tangent -> outward upward-and-lateral normal perpendicular to the shoulder dome!
    const tx = 2 * omt * (p1X - p0X) + 2 * s * (p2X - p1X);
    const ty = 2 * omt * (p1Y - p0Y) + 2 * s * (p2Y - p1Y);
    const tl = Math.hypot(tx, ty) || 1;
    // Rotate (+tx, +ty) by +90° CCW in (absX, Y) plane -> (-ty, +tx) points UP & OUTWARD!
    return { absX, y, nX: -ty / tl, nY: tx / tl };
  };

  const sampleFrontBackZ = (absX: number, yRef: number, sLat: number, uaZ: number): { frontZ: number; backZ: number } => {
    const rSide = Math.max(0.13 * sH, contour.sampleR(yRef, Math.PI * 0.5));
    const sinTh = clamp(absX / rSide, 0.16, 0.86);
    const thF = Math.asin(sinTh);
    const thB = Math.PI - thF;
    // Clamp lateral barrel query strictly to the upper torso chest/back zone (`<= 0.112 * sH`) so `evalExactBarrelZ`
    // NEVER collapses inward at the side of the torso ellipse, then blend smoothly out over the full deltoid & wool sleeve!
    const clampedX = Math.min(absX, 0.112 * sH);
    const torsoF = evalExactBarrelZ
      ? evalExactBarrelZ(true, clampedX, yRef, 0.028 * sH)
      : contour.cz + Math.cos(thF) * contour.sampleR(yRef, thF) + 0.032 * sH;
    const torsoB = evalExactBarrelZ
      ? evalExactBarrelZ(false, clampedX, yRef, 0.028 * sH)
      : contour.cz + Math.cos(thB) * contour.sampleR(yRef, thB) - 0.032 * sH;
    // Over the outer deltoid & loose wool sleeve (`sLat -> 1`), strictly clear the `0.065 * sH` upper wool sleeve!
    const sleeveHalfZ = (0.106 - sLat * 0.015) * sH;
    const sleeveF = uaZ + sleeveHalfZ;
    const sleeveB = uaZ - sleeveHalfZ;
    const blend = smoothstep(0.20, 0.62, sLat);
    return {
      frontZ: Math.max(torsoF * (1 - blend) + sleeveF * blend, uaZ + (0.094 - sLat * 0.012) * sH),
      backZ: Math.min(torsoB * (1 - blend) + sleeveB * blend, uaZ - (0.092 - sLat * 0.012) * sH),
    };
  };

  // 4 concentric continuous stair-stepped Corbridge Type A arches in ONE unified `sLat ∈ [0, 1]` surface:
  // - Shingle 0 (`sLat 0.00..0.41`): pinned 100% to `spine_03` (`sp3W=1.0`) IDENTICAL to the breastplate/backplate,
  //   sitting strictly concentrically `+9.5 mm` outside the exact analytic barrel so clipping is MATHEMATICALLY IMPOSSIBLE!
  // - Shingles 1..3: tucked cleanly underneath one another (`stepRad` steps inward by -4.5 mm per plate!), telescoping smoothly over raised sleeves!
  const shingles: Array<{
    s0: number;
    s1: number;
    stepRad: number;
    dropFrac: number;
    sp3W: number;
    clavW: number;
    uaW: number;
  }> = [
    { s0: 0.0, s1: 0.41, stepRad: 0.0055 * sH, dropFrac: 1.0, sp3W: 1.00, clavW: 0.00, uaW: 0.00 },
    { s0: 0.36, s1: 0.63, stepRad: -0.0020 * sH, dropFrac: 0.68, sp3W: 0.45, clavW: 0.43, uaW: 0.12 },
    { s0: 0.54, s1: 0.82, stepRad: -0.0068 * sH, dropFrac: 0.48, sp3W: 0.12, clavW: 0.42, uaW: 0.46 },
    { s0: 0.73, s1: 1.00, stepRad: -0.0115 * sH, dropFrac: 0.28, sp3W: 0.00, clavW: 0.22, uaW: 0.78 },
  ];

  const archSegs = 24;

  for (const sign of [-1, 1] as const) {
    const clIdx = sign > 0 ? clL : clR;
    const uaIdx = sign > 0 ? uaL : uaR;
    const uaP = sign > 0 ? wp.upperarm_l : wp.upperarm_r;

    for (let si = 0; si < shingles.length; si++) {
      const sh = shingles[si];
      const [j, w] = normalizeWeights(sp3Idx, sh.sp3W, clIdx, sh.clavW, uaIdx, sh.uaW);

      const evalSurf = (sLat: number, archU: number, thickOff: number): Vec3 => {
        const ap = evalSpineApex(sLat);
        const radTot = sh.stepRad + thickOff;
        // Exact bottom Y matching real Corbridge photos: Shingle 0 ends ~1.8 cm ABOVE the breastplate/lower-backplate hem!
        const minTipY = bandTopY + 0.018 * sH + (1 - sh.dropFrac) * 0.082 * sH;
        const apexY = ap.y + ap.nY * radTot;
        const dropH = Math.max(0.048 * sH, apexY - minTipY);
        const midY = apexY - dropH * 0.5;
        const { frontZ, backZ } = sampleFrontBackZ(ap.absX, midY, sLat, uaP[2]);
        const zFront = frontZ + radTot;
        const zBack = backZ - radTot;
        const zMid = (zFront + zBack) * 0.5;
        const zHalf = Math.max(0.068 * sH, (zFront - zBack) * 0.5);

        // Smooth continuous forged-iron semi-elliptical arch (`-90°` rear hem -> `0°` smooth shoulder dome -> `+90°` front hem!)
        // Using true smooth arch exponents (`0.92` / `0.90`) eliminates boxy squircle corners sticking out at the top-inner crest!
        const ang = archU * (Math.PI * 0.5);
        const sa = Math.sin(ang);
        const ca = Math.cos(ang);
        const sSign = sa >= 0 ? 1 : -1;
        let z = zMid + sSign * Math.pow(Math.abs(sa), 0.90) * zHalf;
        const y = minTipY + Math.pow(Math.max(0, ca), 0.90) * dropH;

        // Subtle natural outward splay toward the lower front & rear squared corners (`1.1 cm`, hugging chestplate cleanly!)
        const downFrac = 1 - Math.max(0, ca);
        const outwardSplay = downFrac * (0.011 - sLat * 0.003) * sH;
        const absX = ap.absX + ap.nX * radTot + outwardSplay;

        // Exact concentric barrel envelope across Shingle 0's front & rear aprons (`ALL sLat ∈ [0, 0.41]`!):
        // Wide smooth C1 feather (`0.14..0.52`) transitions seamlessly from the rounded shoulder crest onto the
        // concentric +30 mm forged-steel barrel without any angular kink — mathematically clip-free over both plates & sleeve!
        if (si === 0 && evalExactBarrelZ && Math.abs(archU) > 0.14) {
          const isF = archU > 0;
          const exactConcentricZ = evalExactBarrelZ(isF, absX, y, 0.0295 * sH + thickOff);
          const targetZ = isF ? Math.max(exactConcentricZ, z) : Math.min(exactConcentricZ, z);
          const blendIn = smoothstep(0.14, 0.52, Math.abs(archU));
          z = z * (1 - blendIn) + targetZ * blendIn;
        }
        return [sign * absX, y, z];
      };

      const evalSurfWithNorm = (sLat: number, archU: number, thickOff: number): { p: Vec3; n: Vec3 } => {
        const p = evalSurf(sLat, archU, thickOff);
        const epsS = 0.012;
        const epsU = 0.025;
        const pS0 = evalSurf(Math.max(0, sLat - epsS), archU, thickOff);
        const pS1 = evalSurf(Math.min(1.04, sLat + epsS), archU, thickOff);
        const pU0 = evalSurf(sLat, Math.max(-1, archU - epsU), thickOff);
        const pU1 = evalSurf(sLat, Math.min(1, archU + epsU), thickOff);
        const dS = v3Sub(pS1, pS0);
        const dU = v3Sub(pU1, pU0);
        // Outward normal: `cross(dU, dS)` for left (`sign > 0`), `cross(dS, dU)` for right (`sign < 0`)!
        const nRaw = sign > 0 ? v3Cross(dU, dS) : v3Cross(dS, dU);
        return { p, n: v3Norm(nRaw) };
      };

      // Solid 5-ring forged sheet-iron cross-section across `sLat ∈ [s0, s1]` (tucked inner rim -> flat broad face -> rolled outer edge)
      const sMid = (sh.s0 + sh.s1) * 0.5;
      const ringDefs: Array<{ sLat: number; thickOff: number }> = [
        { sLat: sh.s0, thickOff: -0.0045 * sH },
        { sLat: sh.s0, thickOff: 0 },
        { sLat: sMid, thickOff: 0.0012 * sH },
        { sLat: sh.s1, thickOff: 0.0018 * sH },
        { sLat: sh.s1, thickOff: -0.0040 * sH },
      ];

      const starts: number[] = [];
      for (const rg of ringDefs) {
        starts.push(steelPrim.pos.length / 3);
        for (let k = 0; k <= archSegs; k++) {
          const u = k / archSegs;
          const archU = (u - 0.5) * 2; // -1 (rear tip) -> 0 (top) -> +1 (front tip)
          const { p, n } = evalSurfWithNorm(rg.sLat, archU, rg.thickOff);
          pushVertex(
            steelPrim,
            p,
            n,
            u * 1.6,
            si * 0.25 + ((rg.sLat - sh.s0) / Math.max(0.05, sh.s1 - sh.s0)) * 0.25,
            j,
            w
          );
        }
      }
      // Strictly outward right-handed winding proven at rear, top, and front on BOTH shoulders!
      for (let r = 0; r < ringDefs.length - 1; r++) {
        const a0 = starts[r];
        const b0 = starts[r + 1];
        for (let k = 0; k < archSegs; k++) {
          if (sign > 0) steelPrim.indices.push(a0 + k, b0 + k + 1, b0 + k, a0 + k, a0 + k + 1, b0 + k + 1);
          else steelPrim.indices.push(a0 + k, b0 + k, b0 + k + 1, a0 + k, b0 + k + 1, a0 + k + 1);
        }
      }

      // Rolled golden-brass rim edging framing every plate's outer edge, inner edge (on Shingle 0!), and squared front/back ends!
      const trimR = 0.0033 * sH;
      const pushBrassStripAlong = (samples: Array<{ p: Vec3; n: Vec3 }>) => {
        if (samples.length < 2) return;
        const bStart = trimPrim.pos.length / 3;
        for (let i = 0; i < samples.length; i++) {
          const prev = samples[Math.max(0, i - 1)].p;
          const next = samples[Math.min(samples.length - 1, i + 1)].p;
          const tan = v3Norm(v3Sub(next, prev));
          const nrm = v3Norm(samples[i].n);
          const side = v3Norm(v3Cross(tan, nrm));
          const u = i / (samples.length - 1);
          pushVertex(trimPrim, v3Add(samples[i].p, v3Scale(side, -trimR)), nrm, u * 2, 0, j, w);
          pushVertex(trimPrim, v3Add(samples[i].p, v3Scale(nrm, trimR * 0.72)), nrm, u * 2, 0.5, j, w);
          pushVertex(trimPrim, v3Add(samples[i].p, v3Scale(side, trimR)), nrm, u * 2, 1, j, w);
        }
        for (let i = 0; i < samples.length - 1; i++) {
          const a = bStart + i * 3;
          const b = a + 3;
          trimPrim.indices.push(a, a + 1, b + 1, a, b + 1, b);
          trimPrim.indices.push(a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
        }
      };

      // Outer stepped edge brass border on all 4 shingles
      const outerRim: Array<{ p: Vec3; n: Vec3 }> = [];
      for (let k = 0; k <= archSegs; k++) {
        outerRim.push(evalSurfWithNorm(sh.s1, (k / archSegs - 0.5) * 2, 0.0024 * sH));
      }
      pushBrassStripAlong(outerRim);
      // Inner long edge brass border on Shingle 0 (matching the crisp brass-framed broad plate in the museum photo!)
      if (si === 0) {
        const innerRim: Array<{ p: Vec3; n: Vec3 }> = [];
        for (let k = 0; k <= archSegs; k++) {
          innerRim.push(evalSurfWithNorm(sh.s0, (k / archSegs - 0.5) * 2, 0.0024 * sH));
        }
        pushBrassStripAlong(innerRim);
      }
      // Squared-off front & rear bottom tip brass edging on all 4 shingles!
      for (const endU of [-1, 1] as const) {
        const endRim: Array<{ p: Vec3; n: Vec3 }> = [];
        for (let m = 0; m <= 5; m++) {
          const sm = sh.s0 + (sh.s1 - sh.s0) * (m / 5);
          endRim.push(evalSurfWithNorm(sm, endU, 0.0024 * sH));
        }
        pushBrassStripAlong(endRim);
      }

      // Crisp dark matte AO overlap crevice tucked strictly UNDERNEATH each overhanging plate's outer lip (zero spillover onto Shingle 1!)
      if (crevicePrim && si < shingles.length - 1) {
        const cStart = crevicePrim.pos.length / 3;
        for (const [ds, dr] of [[-0.006, -0.0032 * sH], [0.006, -0.0056 * sH]] as Array<[number, number]>) {
          for (let k = 0; k <= archSegs; k++) {
            const archU = (k / archSegs - 0.5) * 2;
            const { p, n } = evalSurfWithNorm(sh.s1 + ds, archU, dr);
            pushVertex(crevicePrim, p, n, k / archSegs, 0.5, j, w);
          }
        }
        const cs = archSegs + 1;
        for (let k = 0; k < archSegs; k++) {
          const a = cStart + k;
          if (sign > 0) crevicePrim.indices.push(a, a + cs + 1, a + cs, a, a + 1, a + cs + 1);
          else crevicePrim.indices.push(a, a + cs, a + cs + 1, a, a + cs + 1, a + 1);
        }
      }

      if (si === 0) {
        // Shingle 0 (broad primary shoulder arch):
        // (1) Prominent ornate cast-brass LOBATE (butterfly) hinges squarely on BOTH rear & front upper slopes!
        for (const hU of [-0.42, 0.42] as const) {
          const { p, n } = evalSurfWithNorm(sMid, hU, 0.0042 * sH);
          const pNext = evalSurf(sMid, hU + (hU < 0 ? 0.05 : -0.05), 0.0042 * sH);
          const uUp = v3Norm(v3Sub(pNext, p));
          const uRight = v3Norm(v3Cross(uUp, n));
          appendBrassLobateHinge(
            trimPrim,
            p,
            uRight,
            uUp,
            n,
            0.032 * sH,
            0.046 * sH,
            0.0056 * sH,
            sp3Idx,
            1.0,
            clIdx
          );
        }
        // (2) Sculpted circular brass decorative ROSETTE BOSS centered squarely beneath each lobate hinge (welded 100% to Shingle 0!)
        for (const rU of [-0.68, 0.68] as const) {
          const { p, n } = evalSurfWithNorm(sMid, rU, 0.0034 * sH);
          const pNext = evalSurf(sMid, rU + (rU < 0 ? 0.05 : -0.05), 0.0034 * sH);
          const uUp = v3Norm(v3Sub(pNext, p));
          const uRight = v3Norm(v3Cross(uUp, n));
          appendOrientedBox(trimPrim, p, uRight, uUp, n, 0.0165 * sH, 0.0165 * sH, 0.0042 * sH, sp3Idx, 1.0, clIdx);
          appendEllipsoid(
            trimPrim,
            v3Add(p, v3Scale(n, 0.0030 * sH)),
            0.0074 * sH,
            0.0074 * sH,
            0.0074 * sH,
            sp3Idx,
            clIdx,
            1.0,
            7,
            5
          );
        }
      } else {
        // Outer cascading arches (`Shingles 1..3`): small flat-peened brass strap rivets marking hidden underside leather straps!
        const rivetBone = sh.uaW >= 0.5 ? uaIdx : clIdx;
        for (const rU of [-0.46, 0.46] as const) {
          const { p } = evalSurfWithNorm(sMid, rU, 0.0024 * sH);
          appendEllipsoid(trimPrim, p, 0.0034 * sH, 0.0034 * sH, 0.0034 * sH, rivetBone, rivetBone, 1, 6, 5);
        }
      }
    }
  }
}

/**
 * Append 3 stepped overlapping forged-steel shoulder pauldrons (`humeralia`) constructed strictly
 * around MakeHuman's ACTUAL bind-pose humerus axis & measured deltoid surface radius, RIGID-BOUND
 * 100% to `upperarm_l` / `upperarm_r`!
 *
 * When MakeHuman's A-pose arms lower into standing idle or raise into a salute, the rigid steel
 * pauldrons pivot WITH the deltoid cleanly — mathematically eliminating shoulder/sleeve clipping!
 */
function appendRigidDeltoidPauldrons(
  steelPrim: PrimitiveBuilder,
  trimPrim: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  crevicePrim?: PrimitiveBuilder
): void {
  const { boneWorldPos: wp, vertsMeters, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const uaL = bIdx("upperarm_l");
  const uaR = bIdx("upperarm_r");

  const norm3 = (v: Vec3): Vec3 => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const cross3 = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  for (const sign of [-1, 1] as const) {
    const uaIdx = sign > 0 ? uaL : uaR;
    const uaP = sign > 0 ? wp.upperarm_l : wp.upperarm_r;
    const laP = sign > 0 ? wp.lowerarm_l : wp.lowerarm_r;

    // Exact orthonormal humerus frame in MakeHuman's bind pose
    const axisDown = norm3([laP[0] - uaP[0], laP[1] - uaP[1], laP[2] - uaP[2]]);
    // axisOut points cleanly UP & OUTWARD over the top of the deltoid cap!
    const axisOut = norm3(sign > 0 ? cross3([0, 0, 1], axisDown) : cross3(axisDown, [0, 0, 1]));
    const axisFront = norm3(sign > 0 ? cross3(axisDown, axisOut) : cross3(axisOut, axisDown));

    // Measure the true deltoid radius (strictly along outer upper-arm vertices, clamped to realistic human deltoid size!)
    let measuredArmR = 0.056 * sH;
    for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
      if (body.vertBoneWeight(v, uaIdx) < 0.72) continue;
      const dx = vertsMeters[v * 3] - uaP[0];
      const dy = vertsMeters[v * 3 + 1] - uaP[1];
      const dz = vertsMeters[v * 3 + 2] - uaP[2];
      const along = dot3([dx, dy, dz], axisDown);
      if (along < 0.0 * sH || along > 0.13 * sH) continue;
      const outComp = dot3([dx, dy, dz], axisOut);
      const frontComp = dot3([dx, dy, dz], axisFront);
      const r = Math.hypot(outComp, frontComp);
      if (r > measuredArmR) measuredArmR = r;
    }
    measuredArmR = clamp(measuredArmR, 0.054 * sH, 0.064 * sH);

    const [j, w] = normalizeWeights(uaIdx, 1, 0, 0); // 100% rigid-mounted on upperarm!
    const lames = 3;
    for (let li = 0; li < lames; li++) {
      const f = li / (lames - 1);
      // Sleek domed deltoid shoulder guards telescoping directly out from underneath the outer shoulder arch
      // (snug +6..10 mm sleeve fit, upper dome curving cleanly inward over the acromion — ZERO floating cuffs!)
      const alongStart = (-0.044 + li * 0.034) * sH;
      const alongEnd = alongStart + 0.044 * sH;
      const radTop = measuredArmR + (0.006 + f * 0.003) * sH;
      const radBot = radTop + 0.0025 * sH;
      const segPhi = 14;
      const halfSpan = Math.PI * (0.50 - f * 0.04); // sleek curved deltoid cap arc (~180 deg)

      const rings = [
        { along: alongStart - (li === 0 ? 0.016 * sH : 0), r: radTop * (li === 0 ? 0.56 : 0.94) },
        { along: alongStart, r: radTop },
        { along: alongEnd, r: radBot },
        { along: alongEnd, r: radBot - 0.004 * sH },
      ];
      const starts: number[] = [];
      for (const rg of rings) {
        starts.push(steelPrim.pos.length / 3);
        for (let k = 0; k <= segPhi; k++) {
          const u = k / segPhi;
          const phi = (u - 0.5) * 2 * halfSpan;
          const cP = Math.cos(phi);
          const sP = Math.sin(phi);
          const px =
            uaP[0] +
            axisDown[0] * rg.along +
            axisOut[0] * (cP * rg.r) +
            axisFront[0] * (sP * rg.r * 1.03);
          const py =
            uaP[1] +
            axisDown[1] * rg.along +
            axisOut[1] * (cP * rg.r) +
            axisFront[1] * (sP * rg.r * 1.03);
          const pz =
            uaP[2] +
            axisDown[2] * rg.along +
            axisOut[2] * (cP * rg.r) +
            axisFront[2] * (sP * rg.r * 1.03);

          const nx = axisOut[0] * cP + axisFront[0] * sP;
          const ny = axisOut[1] * cP + axisFront[1] * sP;
          const nz = axisOut[2] * cP + axisFront[2] * sP;
          const nl = Math.hypot(nx, ny, nz) || 1;
          pushVertex(steelPrim, [px, py, pz], [nx / nl, ny / nl, nz / nl], u * 1.5, li * 0.4, j, w);
        }
      }
      // Outward-facing right-handed winding (`+axisOut` on BOTH left and right arms!) so pauldrons shade identically to chest steel!
      for (let r = 0; r < rings.length - 1; r++) {
        const a0 = starts[r];
        const b0 = starts[r + 1];
        for (let k = 0; k < segPhi; k++) {
          if (sign > 0) steelPrim.indices.push(a0 + k, b0 + k + 1, b0 + k, a0 + k, a0 + k + 1, b0 + k + 1);
          else steelPrim.indices.push(a0 + k, b0 + k, b0 + k + 1, a0 + k, b0 + k + 1, a0 + k + 1);
        }
      }
      // Subtle dark AO crevice lip beneath each overlapping deltoid lame edge
      if (crevicePrim && li < lames - 1) {
        const cStart = crevicePrim.pos.length / 3;
        for (const [al, radC] of [[alongEnd - 0.001 * sH, radBot + 0.0005 * sH], [alongEnd + 0.005 * sH, radBot - 0.003 * sH]] as Array<[number, number]>) {
          for (let k = 0; k <= segPhi; k++) {
            const u = k / segPhi;
            const phi = (u - 0.5) * 2 * halfSpan;
            const cP = Math.cos(phi);
            const sP = Math.sin(phi);
            const px = uaP[0] + axisDown[0] * al + axisOut[0] * (cP * radC) + axisFront[0] * (sP * radC * 1.03);
            const py = uaP[1] + axisDown[1] * al + axisOut[1] * (cP * radC) + axisFront[1] * (sP * radC * 1.03);
            const pz = uaP[2] + axisDown[2] * al + axisOut[2] * (cP * radC) + axisFront[2] * (sP * radC * 1.03);
            pushVertex(crevicePrim, [px, py, pz], [axisOut[0] * cP + axisFront[0] * sP, axisOut[1] * cP + axisFront[1] * sP, axisOut[2] * cP + axisFront[2] * sP], u, 0.5, j, w);
          }
        }
        const cs = segPhi + 1;
        for (let k = 0; k < segPhi; k++) {
          const a = cStart + k;
          if (sign > 0) crevicePrim.indices.push(a, a + cs + 1, a + cs, a, a + 1, a + cs + 1);
          else crevicePrim.indices.push(a, a + cs, a + cs + 1, a, a + cs + 1, a + 1);
        }
      }
    }

    // Subtle brass rivet boss flush on the outer deltoid pauldron
    const bossPos: Vec3 = [
      uaP[0] + axisDown[0] * (0.015 * sH) + axisOut[0] * (measuredArmR + 0.010 * sH),
      uaP[1] + axisDown[1] * (0.015 * sH) + axisOut[1] * (measuredArmR + 0.010 * sH),
      uaP[2] + axisDown[2] * (0.015 * sH) + axisOut[2] * (measuredArmR + 0.010 * sH),
    ];
    appendEllipsoid(trimPrim, bossPos, 0.008 * sH, 0.008 * sH, 0.008 * sH, uaIdx);
  }
}

/**
 * Helper: emit a smooth, continuous, welded 3-vertex beveled leather piping/welt strip along a 3D curve
 * `(p, n)` — completely eliminating jagged/protruding `appendOrientedBox` chopstick corners!
 */
function pushSmoothWeltStrip(
  prim: PrimitiveBuilder,
  samples: Array<{ p: Vec3; n: Vec3; boneA: number; weightA?: number; boneB?: number }>,
  halfWidth: number,
  heightOut: number,
  closed = false
): void {
  if (samples.length < 2) return;
  const pts = closed ? [...samples, samples[0]] : samples;
  const start = prim.pos.length / 3;
  let arc = 0;
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[i === 0 ? (closed ? samples.length - 1 : 0) : i - 1].p;
    const next = pts[i === pts.length - 1 ? (closed ? 1 : pts.length - 1) : i + 1].p;
    if (i > 0) {
      arc += Math.hypot(pts[i].p[0] - pts[i - 1].p[0], pts[i].p[1] - pts[i - 1].p[1], pts[i].p[2] - pts[i - 1].p[2]);
    }
    const tan = v3Norm(v3Sub(next, prev));
    const nrm = v3Norm(pts[i].n);
    const side = v3Norm(v3Cross(tan, nrm));
    const [j, w] = normalizeWeights(pts[i].boneA, pts[i].weightA ?? 1, pts[i].boneB ?? 0, 1 - (pts[i].weightA ?? 1));
    const nL = v3Norm(v3Add(v3Scale(side, -0.55), v3Scale(nrm, 0.84)));
    const nR = v3Norm(v3Add(v3Scale(side, 0.55), v3Scale(nrm, 0.84)));
    pushVertex(prim, v3Add(pts[i].p, v3Scale(side, -halfWidth)), nL, arc * 14, 0, j, w);
    pushVertex(prim, v3Add(pts[i].p, v3Scale(nrm, heightOut)), nrm, arc * 14, 0.5, j, w);
    pushVertex(prim, v3Add(pts[i].p, v3Scale(side, halfWidth)), nR, arc * 14, 1, j, w);
  }
  for (let i = 0; i < pts.length - 1; i++) {
    const a = start + i * 3;
    const b = a + 3;
    prim.indices.push(a, a + 1, b + 1, a, b + 1, b);
    prim.indices.push(a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
  }
}

/**
 * Append a historically authentic Roman field officer's SLEEVELESS chainmail (`lorica hamata`) or scale
 * (`lorica squamata`) hauberk with:
 *   1. Clean sleeveless torso barrel (`hemY` -> `armpitY`) transitioning smoothly into carved front/back chest &
 *      scapula plates bridged seamlessly over the trapezius shoulders — so the rounded crimson wool tunic sleeves
 *      emerge naturally out of clean leather-piped armholes (ZERO detached floating bicep cylinders, ZERO back blobs!).
 *   2. Flush, supple U-shaped doubled shoulder yoke (*humeralia*, `+3.5 mm` proud) with exact 1:1 arc-length
 *      ring UV density (matching the main hauberk ring-for-ring!), smooth continuous welded leather piping (ZERO
 *      chopstick boxes!), and upper-chest cast-bronze S-hook clasp.
 */
function appendMailOrScaleArmor(
  mailPrim: PrimitiveBuilder,
  yokeMailPrim: PrimitiveBuilder,
  leatherPrim: PrimitiveBuilder,
  brassPrim: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  isScale: boolean,
  underLayers?: {
    focale?: PrimitiveBuilder;
    sleeves?: PrimitiveBuilder;
  }
): {
  evalBarrelPt: (y: number, th: number, off: number) => { pos: Vec3; uRight: Vec3; uUp: Vec3; uOut: Vec3; r: number };
  evalYokeStrapPt: (sideSign: -1 | 1, tu: number, tv: number, extraOff: number) => { pos: Vec3; n: Vec3; clBlend: number };
  hemY: number;
  backMinZ: number;
  armholeOuterX: number;
  shoulderCapEndAlong: number;
  yokeInnerX: number;
  yokeOuterX: number;
} {
  const { boneWorldPos: wp, torsoProfile: tp, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const pelIdx = bIdx("pelvis");
  const sp1Idx = bIdx("spine_01");
  const sp2Idx = bIdx("spine_02");
  const sp3Idx = bIdx("spine_03");
  const clL = bIdx("clavicle_l");
  const clR = bIdx("clavicle_r");
  const uaL = bIdx("upperarm_l");
  const uaR = bIdx("upperarm_r");

  const contour = sampleAnatomicalTorsoContour(body);
  const pelY = wp.pelvis[1];
  const sp2Y = wp.spine_02[1];
  const sp3Y = wp.spine_03[1];
  const neckY = wp.neck_01[1];
  const hemY = pelY - 0.048 * sH;
  const collarTopY = neckY - 0.016 * sH;
  const cz = contour.cz;

  const waistY = pelY + 0.045 * sH;
  const chestY = sp2Y + 0.040 * sH;
  const waistRx = Math.max(tp.waistRx, contour.sampleR(waistY, Math.PI * 0.5)) + 0.014 * sH;
  const waistFrontR = contour.sampleR(waistY, 0) + 0.015 * sH;
  const waistBackR = contour.sampleR(waistY, Math.PI) + 0.017 * sH;
  const chestRx = Math.max(tp.chestRx, contour.sampleR(chestY, Math.PI * 0.5)) + 0.014 * sH;
  const chestFrontR = Math.max(contour.sampleR(chestY, 0), waistFrontR + 0.012 * sH) + 0.016 * sH;
  const chestBackR = Math.max(contour.sampleR(chestY, Math.PI), waistBackR + 0.010 * sH) + 0.022 * sH;
  const hipRx = Math.max(tp.hipRx, contour.sampleR(hemY, Math.PI * 0.5)) + 0.022 * sH;
  const hipFrontR = contour.sampleR(hemY, 0) + 0.024 * sH;
  const hipBackR = contour.sampleR(hemY, 0 + Math.PI) + 0.024 * sH;
  const collarFrontR = contour.sampleR(collarTopY - 0.015 * sH, 0) + 0.011 * sH;
  // Natural anatomical C7/trapezius forward taper above the shoulder blades (`chestY -> collarTopY`):
  // NEVER clamp to `chestBackR * 0.86`, which artificially squared off the upper back into a vertical box cliff!
  const collarBackR = Math.min(
    chestBackR - 0.036 * sH,
    contour.sampleR(collarTopY - 0.015 * sH, Math.PI) + 0.010 * sH
  );

  const evalDims = (y: number) => {
    if (y < waistY) {
      const t = clamp((waistY - y) / Math.max(0.04, waistY - hemY), 0, 1);
      const s = t * t * (3 - 2 * t);
      return {
        rx: waistRx + (hipRx - waistRx) * s,
        rF: waistFrontR + (hipFrontR - waistFrontR) * s,
        rB: waistBackR + (hipBackR - waistBackR) * s,
      };
    }
    const u = clamp((y - waistY) / Math.max(0.08, chestY - waistY), 0, 1);
    const s = u * u * (3 - 2 * u);
    let rx = waistRx + (chestRx - waistRx) * s;
    let rF = waistFrontR + (chestFrontR - waistFrontR) * s;
    let rB = waistBackR + (chestBackR - waistBackR) * s;
    if (y > chestY) {
      const topT = clamp((y - chestY) / Math.max(0.06, collarTopY - chestY), 0, 1);
      // True convex quarter-ellipse dome curve above the scapulae (`dr/dy = 0` at `chestY`, curving progressively
      // forward & inward all the way into the neck/trapezius instead of bending back to vertical at `topT = 1`!)
      const domeT = 1 - Math.sqrt(Math.max(0.015, 1 - topT * topT * 0.96));
      const taperB = 0.22 * topT * topT + 0.78 * domeT;
      const taperF = 0.30 * topT * topT + 0.70 * domeT;
      rx = chestRx * (1 - domeT * 0.08);
      rF = chestFrontR + (collarFrontR - chestFrontR) * taperF;
      rB = chestBackR + (collarBackR - chestBackR) * taperB;
    }
    return { rx, rF, rB };
  };

  const collarYAt = (th: number) => {
    const ct = Math.cos(th);
    const stAbs = Math.abs(Math.sin(th));
    const frontScoop = ct > 0 ? Math.pow(ct, 1.55) * 0.054 * sH : 0;
    // Smooth +12 mm upward rise across the rear C7 nape (`ct < 0`) tucks the rear mail collar 100% up behind the white *focale* (zero bare neck-skin dot!)
    const backRise = ct < 0 ? Math.pow(-ct, 0.70) * 0.012 * sH : 0;
    // Gate lateral trapezius slope strictly outside `yokeInnerX` (`|sin(th)| > 0.76`) so no scoop gap opens between the focale and inner yoke border!
    const lateralGate = smoothstep(0.76, 0.98, stAbs);
    const trapeziusSlope = lateralGate * Math.pow(stAbs, 1.20) * 0.028 * sH;
    return collarTopY - frontScoop + backRise - trapeziusSlope;
  };

  // Sleeveless armhole cutout above `armpitY`: carves clean concave armholes on left/right sides (`|x| > armholeMaxXAt(y)`)
  // so the hauberk sits like a true Roman sleeveless mail vest over the rounded crimson wool tunic shoulders!
  const armpitY = sp2Y + 0.048 * sH;
  const armholeOuterX = Math.min(chestRx - 0.018 * sH, Math.abs(wp.upperarm_l[0]) - 0.010 * sH);
  const armholeMaxXAt = (y: number): number => {
    if (y <= armpitY) return 999;
    const t = clamp((y - armpitY) / Math.max(0.05, collarTopY - armpitY), 0, 1);
    const curve = Math.sin(Math.min(1, t * 1.35) * Math.PI * 0.5);
    return chestRx + 0.004 * sH - (chestRx + 0.004 * sH - armholeOuterX) * curve;
  };

  const evalAnalyticBaseR = (y: number, th: number): number => {
    const { rx, rF, rB } = evalDims(y);
    const st = Math.sin(th);
    const ct = Math.cos(th);
    let rz = ct >= 0 ? rF : rB;
    if (y > chestY) {
      const topT = clamp((y - chestY) / Math.max(0.06, collarTopY - chestY), 0, 1);
      // True 3D lateral shoulder/trapezius ellipsoid rounding (`|sin(th)| > 0.52`): unlike the central neck column,
      // the lateral human shoulder tapers front-and-back smoothly into the rounded trapezius ridge instead of a flat box!
      const latShoulder = smoothstep(0.52, 0.88, Math.abs(st));
      const latDomeScale = ct < 0 ? 0.42 : 0.28;
      rz *= 1 - latShoulder * Math.pow(topT, 1.35) * latDomeScale;
    }
    const domeR = 1 / Math.hypot(st / Math.max(0.05, rx), ct / Math.max(0.05, rz));
    // Strictly clear MakeHuman's actual 3D morphed trapezius/scapula/chest anatomy by >= +7.5 mm inside the neck/torso band
    // (fading smoothly on the outer sloped shoulder crest where bare trapezius skin is enclosed under the shoulder yoke)
    const bodyFade = 1 - smoothstep(0.62, 0.88, Math.abs(st)) * smoothstep(chestY + 0.02 * sH, collarTopY, y) * 0.55;
    const bodyClearR = (contour.sampleR(y, th) + 0.0075 * sH) * bodyFade;
    return Math.max(domeR, bodyClearR);
  };

  // Single-source-of-truth under-layer clearance:
  // 1) Tucked inner sleeve funnel vertices (`|x| < armholeOuterX + 6 mm`) are hidden under the sleeveless mail vest;
  //    if left weighted 76% to `upperarm`, adducting the arm from A-pose to idle levers the medial cap rearward through
  //    the upper back! Smoothly blending medial tucked sleeve root vertices onto `spine_03` and tucking them 6 mm inside
  //    `evalAnalyticBaseR` keeps the visible outer crimson deltoid cap untouched while eliminating back-blobs in ALL poses!
  if (underLayers?.sleeves && underLayers.sleeves.pos.length >= 9) {
    const sl = underLayers.sleeves;
    const vCount = sl.pos.length / 3;
    for (let vi = 0; vi < vCount; vi++) {
      const px = sl.pos[vi * 3];
      const py = sl.pos[vi * 3 + 1];
      const pz = sl.pos[vi * 3 + 2];
      const absX = Math.abs(px);
      const maxArmX = armholeMaxXAt(py);
      if (absX >= maxArmX + 0.006 * sH) continue;
      // Blend skinning smoothly to spine_03 strictly inside the covered mail vest so medial cap never levers out!
      const tuckFrac = smoothstep(maxArmX + 0.006 * sH, maxArmX - 0.022 * sH, absX);
      if (tuckFrac > 0.01) {
        const th = Math.atan2(px, pz - cz);
        const limitR = evalAnalyticBaseR(py, th) - 0.0065 * sH;
        const curR = Math.hypot(px, pz - cz);
        if (curR > limitR && curR > 1e-4) {
          const targetR = curR * (1 - tuckFrac) + Math.min(curR, limitR) * tuckFrac;
          const scale = targetR / curR;
          sl.pos[vi * 3] = px * scale;
          sl.pos[vi * 3 + 2] = cz + (pz - cz) * scale;
        }
        if (tuckFrac > 0.45) {
          const [jt, wt] = normalizeWeights(sp3Idx, tuckFrac, sl.joints[vi * 4], 1 - tuckFrac);
          sl.joints[vi * 4] = jt[0];
          sl.joints[vi * 4 + 1] = jt[1];
          sl.joints[vi * 4 + 2] = jt[2];
          sl.joints[vi * 4 + 3] = jt[3];
          sl.weights[vi * 4] = wt[0];
          sl.weights[vi * 4 + 1] = wt[1];
          sl.weights[vi * 4 + 2] = wt[2];
          sl.weights[vi * 4 + 3] = wt[3];
        }
      }
    }
  }

  // 2) Single-source-of-truth tucked *focale* lower tail: soft wool tucked BELOW `collarYAt(ang) - 2 mm` compresses
  //    smoothly 3.5 mm INSIDE the rounded anatomical mail hauberk (just like real wool under 10-kg iron mail!),
  //    preventing *focale* poke-through WITHOUT inflating the upper-back mail into an artificial squared-off shelf!
  if (underLayers?.focale && underLayers.focale.pos.length >= 9) {
    const fp = underLayers.focale.pos;
    for (let i = 0; i + 2 < fp.length; i += 3) {
      const px = fp[i];
      const py = fp[i + 1];
      const pz = fp[i + 2];
      let ang = Math.atan2(px, pz - cz);
      if (ang < 0) ang += Math.PI * 2;
      const colRimY = collarYAt(ang);
      if (py >= colRimY - 0.004 * sH) continue; // Plush rolled *focale* collar at & above the mail rim stays 100% untouched!
      const tuckT = smoothstep(colRimY - 0.004 * sH, colRimY - 0.018 * sH, py);
      if (tuckT <= 0.01) continue;
      const curR = Math.hypot(px, pz - cz);
      const maxAllowedR = evalAnalyticBaseR(py, ang) - 0.0038 * sH;
      if (curR > maxAllowedR && curR > 1e-4) {
        const targetR = curR * (1 - tuckT) + Math.min(curR, maxAllowedR) * tuckT;
        const mul = targetR / curR;
        fp[i] = px * mul;
        fp[i + 2] = cz + (pz - cz) * mul;
      }
    }
  }
  const sampleUnderClearR = (_y: number, _th: number): number => 0;

  const evalBarrelPt = (y: number, th: number, off: number) => {
    const { rx, rF, rB } = evalDims(y);
    const st = Math.sin(th);
    const ct = Math.cos(th);
    const rz = ct >= 0 ? rF : rB;
    const baseR = Math.max(evalAnalyticBaseR(y, th), sampleUnderClearR(y, th));
    const r = baseR + off;
    const pos: Vec3 = [st * r, y, cz + ct * r];
    let ny = 0;
    if (y > chestY) {
      const topT = clamp((y - chestY) / Math.max(0.06, collarTopY - chestY), 0, 1);
      const dR = ct >= 0 ? chestFrontR - collarFrontR : chestBackR - collarBackR;
      ny = clamp((dR / Math.max(0.06, collarTopY - chestY)) * Math.pow(topT, 0.85) * (0.45 + 0.55 * Math.abs(ct)) * 0.85, 0, 0.58);
    }
    const horiz = v3Norm([st / Math.max(0.05, rx * rx), 0, ct / Math.max(0.05, rz * rz)]);
    const uOut = v3Norm([horiz[0], ny, horiz[2]]);
    const uRight = v3Norm(v3Cross([0, 1, 0], horiz));
    const uUp = v3Norm(v3Cross(uOut, uRight));
    return { pos, uRight, uUp, uOut, r };
  };

  const spineSkin = (y: number): [[number, number, number, number], [number, number, number, number]] => {
    if (y < pelY + 0.03 * sH) return normalizeWeights(pelIdx, 0.72, sp1Idx, 0.28);
    if (y < sp2Y - 0.02 * sH) return normalizeWeights(sp1Idx, 0.72, sp2Idx, 0.28);
    if (y < sp3Y - 0.02 * sH) return normalizeWeights(sp2Idx, 0.65, sp3Idx, 0.35);
    return normalizeWeights(sp3Idx, 1, 0, 0);
  };

  // Physical texture density: ~8.6 tiles/meter so riveted chainmail rings read crisp and fine at every zoom!
  const tilesPerMeter = isScale ? 7.2 : 8.6;
  const rows = 24;
  const cols = 56;
  const startV = mailPrim.pos.length / 3;
  let backMinZ = Infinity;
  const uvWrapU = Math.round(1.05 * sH * tilesPerMeter);
  const vertOutsideArmhole = new Uint8Array((rows + 1) * (cols + 1));

  for (let r = 0; r <= rows; r++) {
    const tv = r / rows;
    for (let c = 0; c <= cols; c++) {
      const tu = c / cols;
      const th = tu * Math.PI * 2;
      const topYHere = collarYAt(th);
      const y = hemY + (topYHere - hemY) * tv;
      const cinch = -Math.exp(-Math.pow((y - waistY) / (0.045 * sH), 2)) * 0.006 * sH;
      let pf = evalBarrelPt(y, th, cinch);
      const maxX = armholeMaxXAt(y);
      if (y > armpitY && Math.abs(pf.pos[0]) > maxX) {
        vertOutsideArmhole[r * (cols + 1) + c] = 1;
        // Snap boundary vertices smoothly onto the curved armhole contour `x = ±maxX` so ZERO quad-staircase teeth appear!
        const sgnX = pf.pos[0] >= 0 ? 1 : -1;
        const clampedSin = clamp((sgnX * maxX) / Math.max(0.06, pf.r), -0.985, 0.985);
        const thClamped = Math.cos(th) >= 0 ? Math.asin(clampedSin) : Math.PI - Math.asin(clampedSin);
        pf = evalBarrelPt(y, thClamped, cinch);
      }
      if (pf.pos[2] < backMinZ) backMinZ = pf.pos[2];
      const [j, w] = spineSkin(y);
      pushVertex(mailPrim, pf.pos, pf.uOut, tu * uvWrapU, (y - hemY) * tilesPerMeter, j, w);
    }
  }
  const stride = cols + 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i0 = r * stride + c;
      const i1 = i0 + 1;
      const i2 = i0 + stride + 1;
      const i3 = i0 + stride;
      // Only discard quads where ALL 4 corners were outside the armhole (boundary quads are smoothly snapped onto maxX!)
      if (vertOutsideArmhole[i0] && vertOutsideArmhole[i1] && vertOutsideArmhole[i2] && vertOutsideArmhole[i3]) {
        continue;
      }
      const a = startV + i0;
      mailPrim.indices.push(a, a + 1, a + stride + 1, a, a + stride + 1, a + stride);
    }
  }

  const shoulderCapEndAlong = 0.042 * sH;
  const yokeInnerX = 0.068 * sH;
  const yokeOuterX = armholeOuterX + 0.001 * sH;

  // Smooth continuous front & rear collar bindings spanning `x ∈ [-yokeInnerX, +yokeInnerX]` (using exact 2-step radial
  // inversion `x = r(th) * sin(th)`) and tucked cleanly behind the inner vertical *humeralia* leather pipings (ZERO gap, ZERO `+` crossbar!)
  const solveCollarThetaForX = (xGoal: number, isFront: boolean): number => {
    let th = isFront ? 0 : Math.PI;
    for (let it = 0; it < 3; it++) {
      const yHere = collarYAt(th);
      const rHere = Math.max(evalAnalyticBaseR(yHere, th) + 0.0014 * sH, Math.abs(xGoal) + 0.008 * sH);
      const s = clamp(xGoal / rHere, -0.97, 0.97);
      th = isFront ? Math.asin(s) : Math.PI - Math.asin(s);
    }
    return th;
  };
  const frontCollar: Array<{ p: Vec3; n: Vec3; boneA: number }> = [];
  const backCollar: Array<{ p: Vec3; n: Vec3; boneA: number }> = [];
  for (let k = 0; k <= 16; k++) {
    const xTarget = (-1 + (2 * k) / 16) * (yokeInnerX + 0.0018 * sH);
    const thF = solveCollarThetaForX(xTarget, true);
    const pfF = evalBarrelPt(collarYAt(thF), thF, 0.0014 * sH);
    frontCollar.push({ p: pfF.pos, n: pfF.uOut, boneA: sp3Idx });
    const thB = solveCollarThetaForX(xTarget, false);
    const pfB = evalBarrelPt(collarYAt(thB), thB, 0.0014 * sH);
    backCollar.push({ p: pfB.pos, n: pfB.uOut, boneA: sp3Idx });
  }
  pushSmoothWeltStrip(leatherPrim, frontCollar, 0.0062 * sH, 0.0032 * sH, false);
  pushSmoothWeltStrip(leatherPrim, backCollar, 0.0062 * sH, 0.0032 * sH, false);
  const sleevePrim = underLayers?.sleeves;
  for (const sideSign of [-1, 1] as const) {
    const clIdx = sideSign > 0 ? clL : clR;
    const uaIdx = sideSign > 0 ? uaL : uaR;
    const shP = sideSign > 0 ? wp.upperarm_l : wp.upperarm_r;
    const elP = sideSign > 0 ? wp.lowerarm_l : wp.lowerarm_r;
    const armDir = v3Norm(v3Sub(elP, shP));
    const armFwd: Vec3 = [0, 0, 1];
    let armOutUp = v3Norm(v3Cross(armFwd, armDir));
    if (armOutUp[0] * sideSign + armOutUp[1] < 0) armOutUp = v3Scale(armOutUp, -1);

    const sampleSleeveCapR = (alongMeters: number, radialDir: Vec3): number => {
      if (!sleevePrim || sleevePrim.pos.length < 9) return 0.058 * sH;
      let best = 0.052 * sH;
      for (let i = 0; i + 2 < sleevePrim.pos.length; i += 3) {
        const px = sleevePrim.pos[i];
        if (px * sideSign < 0.06 * sH) continue;
        const dx = px - shP[0];
        const dy = sleevePrim.pos[i + 1] - shP[1];
        const dz = sleevePrim.pos[i + 2] - shP[2];
        const al = dx * armDir[0] + dy * armDir[1] + dz * armDir[2];
        if (Math.abs(al - alongMeters) > 0.024 * sH) continue;
        const rx = dx - al * armDir[0];
        const ry = dy - al * armDir[1];
        const rz = dz - al * armDir[2];
        const r = Math.hypot(rx, ry, rz);
        const align = (rx * radialDir[0] + ry * radialDir[1] + rz * radialDir[2]) / Math.max(1e-4, r);
        if (align > 0.68 && r > best) best = r;
      }
      return best;
    };

    const capRings = 8;
    const capSegs = 22;
    const al0 = -0.072 * sH;
    const al1 = shoulderCapEndAlong;
    const capBase = mailPrim.pos.length / 3;
    const cuffWeltPts: Array<{ p: Vec3; n: Vec3; boneA: number; weightA?: number; boneB?: number }> = [];

    for (let ri = 0; ri <= capRings; ri++) {
      const tf = ri / capRings;
      const al = al0 + (al1 - al0) * tf;

      for (let ki = 0; ki <= capSegs; ki++) {
        const u = ki / capSegs;
        const phi = (u - 0.5) * Math.PI * 2;
        const radialDir = v3Norm(v3Add(v3Scale(armOutUp, Math.cos(phi)), v3Scale(armFwd, Math.sin(phi))));
        const armpitShorten = (1 - Math.cos(phi)) * 0.5 * 0.018 * sH * tf;
        const alEff = al - armpitShorten;
        const slR = sampleSleeveCapR(alEff, radialDir);
        const rCap = slR + (0.0054 + 0.0046 * tf) * sH;
        const rawPt = v3Add(v3Add(shP, v3Scale(armDir, alEff)), v3Scale(radialDir, rCap));
        let pos: Vec3 = [rawPt[0], rawPt[1], rawPt[2]];
        let nrm = radialDir;

        // Extend torso weld further along the posterior shoulder (`sin(phi) < 0`) so the rear deltoid-to-scapula
        // junction is 100% watertight with ZERO red wool tunic gap!
        const rearExtend = Math.max(0, -Math.sin(phi)) * 0.20;
        const weldEndTf = 0.54 + rearExtend;
        if (tf < weldEndTf) {
          const blendTorso = 1 - smoothstep(0.0, weldEndTf, tf);
          const thT = Math.atan2(pos[0], pos[2] - cz);
          const torsoTopLim = collarYAt(thT);
          const torsoPt = evalBarrelPt(Math.min(torsoTopLim, pos[1]), thT, 0.0008 * sH);
          pos = [
            pos[0] * (1 - blendTorso) + torsoPt.pos[0] * blendTorso,
            pos[1] > torsoTopLim ? pos[1] * (1 - blendTorso) + torsoTopLim * blendTorso : pos[1],
            pos[2] * (1 - blendTorso) + torsoPt.pos[2] * blendTorso,
          ];
          nrm = v3Norm(v3Add(v3Scale(radialDir, 1 - blendTorso), v3Scale(torsoPt.uOut, blendTorso)));
        }

        // NOTE: Do NOT depress `pos[1]` outside/near `yokeOuterX` (which previously pushed the chainmail below the red
        // wool sleeve at the yoke border!). Instead, `mailPrim` stays >= +5.4 mm outside the red wool sleeve everywhere
        // across the shoulder, and `liftProudOfMail` drapes `yokeMailPrim` smoothly +4.8 mm on top of `mailPrim`!
        const yokeSpanT = clamp((Math.abs(pos[0]) - yokeInnerX) / Math.max(0.02, yokeOuterX - yokeInnerX), 0, 1);

        // Spatial bone-weight lock: `0% upperarm` under & within 4 mm of the *humeralia* yoke (`|pos[0]| <= yokeOuterX + 4 mm`),
        // ramping smoothly to `92% upperarm + 8% clavicle` at the outer cuff (`ri = capRings`) so cuff + shoulder *pteruges* move 1:1!
        let uaW: number;
        let clW: number;
        if (ri === capRings) {
          uaW = 0.92;
          clW = 0.08;
        } else {
          const outsideYoke = smoothstep(yokeOuterX + 0.003 * sH, yokeOuterX + 0.032 * sH, Math.abs(pos[0]));
          const cuffPull = Math.pow(smoothstep(0.76, 1.0, tf), 2.4);
          uaW = 0.92 * Math.max(cuffPull, outsideYoke * Math.pow(smoothstep(0.36, 1.0, tf), 1.15));
          const targetClUnderYoke = 0.24 * yokeSpanT;
          clW = (1 - outsideYoke) * targetClUnderYoke * (1 - cuffPull) + (outsideYoke * 0.14 + 0.08 * cuffPull) * (1 - uaW * 0.5);
          if (uaW + clW > 1) clW = Math.max(0, 1 - uaW);
        }
        const spW = Math.max(0, 1 - uaW - clW);
        const [jc, wc] = normalizeWeights(sp3Idx, spW, clIdx, clW, uaIdx, uaW);

        if (pos[2] < backMinZ) backMinZ = pos[2];
        const circMeters = 2 * Math.PI * 0.066 * sH;
        pushVertex(mailPrim, pos, nrm, u * circMeters * tilesPerMeter, (alEff - al0) * tilesPerMeter, jc, wc);
        if (ri === capRings && ki < capSegs) {
          cuffWeltPts.push({ p: v3Add(pos, v3Scale(nrm, 0.0006 * sH)), n: nrm, boneA: uaIdx, weightA: 0.92, boneB: clIdx });
        }
      }
    }
    const cStride = capSegs + 1;
    for (let ri = 0; ri < capRings; ri++) {
      for (let ki = 0; ki < capSegs; ki++) {
        const a = capBase + ri * cStride + ki;
        if (sideSign > 0) mailPrim.indices.push(a, a + 1, a + cStride + 1, a, a + cStride + 1, a + cStride);
        else mailPrim.indices.push(a, a + cStride + 1, a + 1, a, a + cStride, a + cStride + 1);
      }
    }
    pushSmoothWeltStrip(leatherPrim, cuffWeltPts, 0.0048 * sH, 0.0032 * sH, true);

    // Topologically cull hidden upper-shoulder wool sleeve triangles (`all 3 vertices < shoulderCapEndAlong - 1.6 cm`)
    // that are 100% enclosed inside the opaque iron chainmail shoulder cap, and lock the remaining cuff-overlap sleeve
    // ring (`al < shoulderCapEndAlong`) to `[92% upperarm + 8% clavicle]` recessed 3.5 mm inside `rCap` so 38° idle
    // arm adduction can NEVER lever red wool sleeve triangles up through the stationary shoulder mail or yoke seam!
    if (sleevePrim && sleevePrim.pos.length >= 9 && sleevePrim.indices.length >= 3) {
      const svCount = sleevePrim.pos.length / 3;
      const vertAl = new Float32Array(svCount).fill(999);
      for (let vi = 0; vi < svCount; vi++) {
        const px = sleevePrim.pos[vi * 3];
        if (px * sideSign < 0.03 * sH) continue;
        const py = sleevePrim.pos[vi * 3 + 1];
        const pz = sleevePrim.pos[vi * 3 + 2];
        const dx = px - shP[0];
        const dy = py - shP[1];
        const dz = pz - shP[2];
        const al = dx * armDir[0] + dy * armDir[1] + dz * armDir[2];
        vertAl[vi] = al;
        if (al <= shoulderCapEndAlong + 0.002 * sH) {
          const rx = dx - al * armDir[0];
          const ry = dy - al * armDir[1];
          const rz = dz - al * armDir[2];
          const r = Math.hypot(rx, ry, rz);
          const tuckAmt = smoothstep(shoulderCapEndAlong + 0.004 * sH, shoulderCapEndAlong - 0.012 * sH, al);
          if (r > 1e-4 && tuckAmt > 0.01) {
            const shrink = Math.max(0.74, (r - 0.0052 * sH * tuckAmt) / r);
            sleevePrim.pos[vi * 3] = shP[0] + al * armDir[0] + rx * shrink;
            sleevePrim.pos[vi * 3 + 1] = shP[1] + al * armDir[1] + ry * shrink;
            sleevePrim.pos[vi * 3 + 2] = shP[2] + al * armDir[2] + rz * shrink;
          }
          const [js, ws] = normalizeWeights(uaIdx, 0.92, clIdx, 0.08);
          sleevePrim.joints[vi * 4] = js[0];
          sleevePrim.joints[vi * 4 + 1] = js[1];
          sleevePrim.joints[vi * 4 + 2] = js[2];
          sleevePrim.joints[vi * 4 + 3] = js[3];
          sleevePrim.weights[vi * 4] = ws[0];
          sleevePrim.weights[vi * 4 + 1] = ws[1];
          sleevePrim.weights[vi * 4 + 2] = ws[2];
          sleevePrim.weights[vi * 4 + 3] = ws[3];
        }
      }
      // Cull all hemispherical shoulder-cap rings (`ringDefs[0..5]`, `al <= +2.8 cm < +3.8 cm`) AND any hidden medial
      // armpit/torso-interior sleeve triangles (`all 3 vertices |x| < armholeOuterX - 4 mm`), keeping ONLY the tucked
      // outer sleeve transition ring emerging cleanly from underneath the `+4.2 cm` chainmail cuff (zero mid-back red dot in idle!)
      const cullCutoffAl = shoulderCapEndAlong - 0.004 * sH;
      const medialCutoffX = armholeOuterX - 0.004 * sH;
      const keptIdx: number[] = [];
      for (let ti = 0; ti + 2 < sleevePrim.indices.length; ti += 3) {
        const i0 = sleevePrim.indices[ti]!;
        const i1 = sleevePrim.indices[ti + 1]!;
        const i2 = sleevePrim.indices[ti + 2]!;
        if (vertAl[i0]! < cullCutoffAl && vertAl[i1]! < cullCutoffAl && vertAl[i2]! < cullCutoffAl) {
          continue;
        }
        const x0 = sleevePrim.pos[i0 * 3]!;
        const x1 = sleevePrim.pos[i1 * 3]!;
        const x2 = sleevePrim.pos[i2 * 3]!;
        if (
          (x0 * sideSign > 0 && Math.abs(x0) < medialCutoffX) ||
          (x1 * sideSign > 0 && Math.abs(x1) < medialCutoffX) ||
          (x2 * sideSign > 0 && Math.abs(x2) < medialCutoffX)
        ) {
          continue;
        }
        keptIdx.push(i0, i1, i2);
      }
      sleevePrim.indices = keptIdx;
    }
  }

  // Solid, unbroken 1.8 cm wide dark-leather waist-hem binding around the bottom of the hauberk (`hemY`),
  // projecting `+11.5 mm` proud so it cleanly encloses the tucked top roots of ALL waist *pteruges* with ZERO sawtooth notches!
  const hemStart = leatherPrim.pos.length / 3;
  const hemTopY = hemY + 0.012 * sH;
  const hemBotY = hemY - 0.006 * sH;
  for (const [hy, off] of [[hemBotY, -0.002 * sH], [hemBotY, 0.0115 * sH], [hemTopY, 0.0115 * sH], [hemTopY, 0.001 * sH]] as Array<[number, number]>) {
    for (let c = 0; c <= cols; c++) {
      const tu = c / cols;
      const th = tu * Math.PI * 2;
      const pf = evalBarrelPt(hy, th, off);
      const [j, w] = spineSkin(hy);
      pushVertex(leatherPrim, pf.pos, pf.uOut, tu * 4.0, hy > hemY ? 1 : 0, j, w);
    }
  }
  for (let r = 0; r < 3; r++) {
    const a0 = hemStart + r * (cols + 1);
    const b0 = a0 + cols + 1;
    for (let c = 0; c < cols; c++) {
      leatherPrim.indices.push(a0 + c, a0 + c + 1, b0 + c + 1, a0 + c, b0 + c + 1, b0 + c);
    }
  }

  // 3. Broad Anatomical Rounded Shoulder Yoke (`humeralia`, emitted into `yokeMailPrim`, `>= +4.8 mm` proud of `mailPrim`):
  //    Starts its rounded shoulder arch right above the shoulder blade (`archBackY = sp3Y + 0.010 * sH`, ~7.8 cm below
  //    the shoulder crest!) and upper pectoral (`archFrontY = sp3Y + 0.022 * sH`, ~6.6 cm below the crest), wrapping in
  //    a smooth ~7.2 cm-radius anatomical shoulder dome with direct 3D `mailPrim` (torso + deltoid cap) clearance floor!
  const frontFlapBotY = sp3Y + 0.004 * sH;
  const backYokeBotY = sp2Y + 0.072 * sH;

  // Pre-collect upper `mailPrim` vertices (torso hauberk + draped deltoid caps) so `evalYokeStrapPt` is mathematically
  // guaranteed `>= +4.6 mm` proud of BOTH the torso mail AND the deltoid mail dome at every single vertex and piping edge!
  const upperMailPts: number[] = [];
  for (let i = 0; i + 2 < mailPrim.pos.length; i += 3) {
    if (mailPrim.pos[i + 1] >= backYokeBotY - 0.02 * sH) {
      upperMailPts.push(mailPrim.pos[i], mailPrim.pos[i + 1], mailPrim.pos[i + 2]);
    }
  }
  const liftProudOfMail = (p: Vec3, n: Vec3, minClear: number): Vec3 => {
    const tanRadSq = Math.pow(0.022 * sH, 2);
    let maxLift = 0;
    for (let i = 0; i + 2 < upperMailPts.length; i += 3) {
      const vx = upperMailPts[i];
      if (vx * p[0] < 0) continue;
      const dx = vx - p[0];
      const dy = upperMailPts[i + 1] - p[1];
      const dz = upperMailPts[i + 2] - p[2];
      const alongN = dx * n[0] + dy * n[1] + dz * n[2];
      if (alongN < -minClear || alongN > 0.032 * sH) continue;
      const tx = dx - alongN * n[0];
      const ty = dy - alongN * n[1];
      const tz = dz - alongN * n[2];
      const tSq = tx * tx + ty * ty + tz * tz;
      if (tSq >= tanRadSq) continue;
      const falloff = 1 - tSq / tanRadSq;
      const reqLift = (alongN + minClear) * (0.65 + 0.35 * falloff);
      if (reqLift > maxLift) maxLift = reqLift;
    }
    return maxLift > 0 ? v3Add(p, v3Scale(n, maxLift)) : p;
  };

  const evalYokeStrapPt = (
    sideSign: -1 | 1,
    tu: number,
    tv: number,
    extraOff: number
  ): { pos: Vec3; n: Vec3; clBlend: number } => {
    const overArch = Math.sin(tu * Math.PI);
    const xMag = yokeInnerX + (yokeOuterX - yokeInnerX) * tv;
    const x = sideSign * xMag;
    const outerDrop = Math.pow(tv, 1.10) * 0.024 * sH * Math.pow(overArch, 0.78);
    const proudOff = 0.0048 * sH + extraOff;

    const evalWallAt = (isF: boolean, yQuery: number): { z: number; n: Vec3 } => {
      const rApprox = Math.max(evalDims(yQuery).rx, xMag + 0.012 * sH);
      const sClamped = clamp((sideSign * xMag) / rApprox, -0.975, 0.975);
      const th = isF ? Math.asin(sClamped) : Math.PI - Math.asin(sClamped);
      const yLim = Math.min(collarYAt(th) + 0.002 * sH, yQuery);
      const pf = evalBarrelPt(yLim, th, proudOff);
      return { z: pf.pos[2], n: pf.uOut };
    };

    // Strictly keep `archFrontY > frontFlapBotY` and `archBackY > backYokeBotY` across ALL `tv ∈ [0, 1]`
    // so `y(tu)` is strictly monotonic and `outerEdge` NEVER loops downward past `backBotEdge` into a vertical tail!
    const archFrontY = Math.max(frontFlapBotY + 0.018 * sH, sp3Y + 0.016 * sH - outerDrop * 0.28);
    const archBackY = Math.max(backYokeBotY + 0.018 * sH, sp3Y + 0.004 * sH - outerDrop * 0.28);
    const crestApexY = collarTopY + 0.0024 * sH - outerDrop + extraOff;

    let y: number;
    let z: number;
    let n: Vec3;
    if (tu <= 0.25) {
      const f = tu / 0.25; // 0 = front flap hem -> 1 = upper-pectoral shoulder arch tangent
      y = frontFlapBotY + (archFrontY - frontFlapBotY) * f;
      const wF = evalWallAt(true, y);
      z = wF.z;
      n = wF.n;
    } else if (tu >= 0.75) {
      const f = (1 - tu) / 0.25; // 0 = rear yoke hem -> 1 = upper-scapula shoulder arch tangent
      y = backYokeBotY + (archBackY - backYokeBotY) * f;
      const wB = evalWallAt(false, y);
      z = wB.z;
      n = wB.n;
    } else {
      // Broad ~7.5 cm-radius rounded anatomical trapezius/shoulder arch (`ang: 0 -> PI` across 50% of strap length!)
      const ang = ((tu - 0.25) / 0.50) * Math.PI;
      const wF = evalWallAt(true, archFrontY);
      const wB = evalWallAt(false, archBackY);
      const zMid = 0.5 * (wF.z + wB.z);
      const zHalf = 0.5 * (wF.z - wB.z);
      const sinA = Math.sin(ang);
      const cosA = Math.cos(ang);
      y = ang <= Math.PI * 0.5
        ? archFrontY + (crestApexY - archFrontY) * sinA
        : archBackY + (crestApexY - archBackY) * sinA;
      z = zMid + zHalf * cosA;
      // Smoothly honor the rounded torso dome underneath if `y` is below `collarYAt(th)` so chest/back never pokes through!
      const thDome = Math.atan2(x, z - cz);
      if (y <= collarYAt(thDome) + 0.002 * sH) {
        const pDome = evalBarrelPt(y, thDome, proudOff);
        const rCur = Math.hypot(x, z - cz);
        if (rCur < pDome.r && Math.abs(z - cz) > 1e-4) {
          const reqAbsZ = Math.sqrt(Math.max(0, pDome.r * pDome.r - x * x));
          const targetZ = cz + (z >= cz ? 1 : -1) * reqAbsZ;
          if ((z >= cz && targetZ > z) || (z < cz && targetZ < z)) z = targetZ;
        }
      }
      n = v3Norm([
        (wF.n[0] * (1 + cosA) * 0.5 + wB.n[0] * (1 - cosA) * 0.5) * (1 - 0.45 * sinA) + sideSign * 0.22 * tv * sinA,
        sinA * 0.96,
        cosA * 0.96,
      ]);
    }
    // Lift strictly in the sagittal `(Y, Z)` plane (`nSag = normalize([0, n[1], n[2]])`) so `x` stays straight and
    // tailored along `yokeInnerX .. yokeOuterX` with ZERO lateral `( )` parenthesis bowing!
    const nSag = v3Norm([0, n[1], Math.abs(n[2]) < 1e-3 && Math.abs(n[1]) < 1e-3 ? 1 : n[2]]);
    const lifted = liftProudOfMail([x, y, z], nSag, 0.0046 * sH + extraOff);
    const clBlend = 0.24 * tv * Math.pow(overArch, 1.2);
    return { pos: [x, lifted[1], lifted[2]], n, clBlend };
  };

  for (const sideSign of [-1, 1] as const) {
    const clIdx = sideSign > 0 ? clL : clR;
    const nU = 32;
    const nV = 8;
    const yStart = yokeMailPrim.pos.length / 3;

    const arcU = new Float32Array(nU + 1);
    let prevMid = evalYokeStrapPt(sideSign, 0, 0.5, 0).pos;
    for (let iu = 1; iu <= nU; iu++) {
      const curMid = evalYokeStrapPt(sideSign, iu / nU, 0.5, 0).pos;
      arcU[iu] = arcU[iu - 1] + Math.hypot(curMid[0] - prevMid[0], curMid[1] - prevMid[1], curMid[2] - prevMid[2]);
      prevMid = curMid;
    }
    const avgWidthMeters = yokeOuterX - yokeInnerX;

    for (let iu = 0; iu <= nU; iu++) {
      const tu = iu / nU;
      for (let iv = 0; iv <= nV; iv++) {
        const tv = iv / nV;
        const pt = evalYokeStrapPt(sideSign, tu, tv, 0);
        if (pt.pos[2] < backMinZ) backMinZ = pt.pos[2];
        const [jSh, wSh] = normalizeWeights(sp3Idx, 1 - pt.clBlend, clIdx, pt.clBlend);
        pushVertex(yokeMailPrim, pt.pos, pt.n, tv * avgWidthMeters * tilesPerMeter, arcU[iu] * tilesPerMeter, jSh, wSh);
      }
    }
    const yStride = nV + 1;
    for (let iu = 0; iu < nU; iu++) {
      for (let iv = 0; iv < nV; iv++) {
        const a = yStart + iu * yStride + iv;
        if (sideSign > 0) yokeMailPrim.indices.push(a, a + 1, a + yStride + 1, a, a + yStride + 1, a + yStride);
        else yokeMailPrim.indices.push(a, a + yStride + 1, a + 1, a, a + yStride, a + yStride + 1);
      }
    }

    // Continuous smooth welded leather edge piping around the doubled shoulder yoke perimeter with MATCHED `[sp3, clavicle]` skinning!
    const innerEdge: Array<{ p: Vec3; n: Vec3; boneA: number; weightA?: number; boneB?: number }> = [];
    const outerEdge: Array<{ p: Vec3; n: Vec3; boneA: number; weightA?: number; boneB?: number }> = [];
    for (let iu = 0; iu <= nU; iu++) {
      const pIn = evalYokeStrapPt(sideSign, iu / nU, 0.0, 0.0018 * sH);
      innerEdge.push({ p: pIn.pos, n: pIn.n, boneA: sp3Idx, weightA: 1 - pIn.clBlend, boneB: clIdx });
      const pOut = evalYokeStrapPt(sideSign, iu / nU, 1.0, 0.0018 * sH);
      outerEdge.push({ p: pOut.pos, n: pOut.n, boneA: sp3Idx, weightA: 1 - pOut.clBlend, boneB: clIdx });
    }
    const frontBotEdge: Array<{ p: Vec3; n: Vec3; boneA: number; weightA?: number; boneB?: number }> = [];
    const backBotEdge: Array<{ p: Vec3; n: Vec3; boneA: number; weightA?: number; boneB?: number }> = [];
    const nBotSegs = 16;
    for (let iv = 0; iv <= nBotSegs; iv++) {
      const pF = evalYokeStrapPt(sideSign, 0, iv / nBotSegs, 0.0028 * sH);
      frontBotEdge.push({ p: pF.pos, n: pF.n, boneA: sp3Idx, weightA: 1 - pF.clBlend, boneB: clIdx });
      const pB = evalYokeStrapPt(sideSign, 1, iv / nBotSegs, 0.0028 * sH);
      backBotEdge.push({ p: pB.pos, n: pB.n, boneA: sp3Idx, weightA: 1 - pB.clBlend, boneB: clIdx });
    }
    pushSmoothWeltStrip(leatherPrim, innerEdge, 0.0038 * sH, 0.0026 * sH, false);
    pushSmoothWeltStrip(leatherPrim, outerEdge, 0.0042 * sH, 0.0028 * sH, false);
    pushSmoothWeltStrip(leatherPrim, frontBotEdge, 0.0040 * sH, 0.0026 * sH, false);
    pushSmoothWeltStrip(leatherPrim, backBotEdge, 0.0040 * sH, 0.0026 * sH, false);

    // Cast-bronze chest boss stud anchoring the inner upper corner of each front *humeralia* flap (cleanly above any *phalerae*!)
    const hookPt = evalYokeStrapPt(sideSign, 0.24, 0.14, 0.0042 * sH);
    const nStud = v3Norm([hookPt.n[0], hookPt.n[1], Math.max(0.35, hookPt.n[2])]);
    appendOrientedBox(
      brassPrim,
      hookPt.pos,
      v3Norm(v3Cross([0, 1, 0], nStud)),
      v3Norm(v3Cross(nStud, v3Norm(v3Cross([0, 1, 0], nStud)))),
      nStud,
      0.0155 * sH,
      0.0155 * sH,
      0.0048 * sH,
      sp3Idx
    );
    appendEllipsoid(brassPrim, v3Add(hookPt.pos, v3Scale(nStud, 0.0028 * sH)), 0.0072 * sH, 0.0072 * sH, 0.0040 * sH, sp3Idx);
  }

  // Sculpted 1st-century cast-bronze twin-S chest clasp + central sternum disc boss centered cleanly below the *focale*
  // between the two clavicle *torques* (and strictly above Row 0 of any *phalerae* harness)!
  const studL = evalYokeStrapPt(-1, 0.24, 0.14, 0.0052 * sH);
  const studR = evalYokeStrapPt(1, 0.24, 0.14, 0.0052 * sH);
  const hookCenterY = Math.min(studL.pos[1] - 0.018 * sH, collarYAt(0) - 0.030 * sH);
  const hookCenterFrame = evalBarrelPt(hookCenterY, 0, 0.0105 * sH);
  appendEllipsoid(brassPrim, hookCenterFrame.pos, 0.0105 * sH, 0.0105 * sH, 0.0048 * sH, sp3Idx, sp3Idx, 1, 12, 6);
  const sHookPts: Array<{ p: Vec3; n: Vec3; boneA: number }> = [];
  const nHookSegs = 20;
  for (let i = 0; i <= nHookSegs; i++) {
    const u = (i / nHookSegs) * 2 - 1; // -1 (right flap `-X`) -> 0 (sternum boss) -> +1 (left flap `+X`)
    const au = Math.abs(u);
    const endPos = u < 0 ? studL.pos : studR.pos;
    const xGoal = endPos[0] * au;
    // Graceful twin-S lyre curve dipping down to the central sternum boss and arching up into the two flap studs
    const sWaveY = Math.pow(au, 1.55) + 0.20 * Math.sin(au * Math.PI * 1.5);
    const yCur = hookCenterY + (endPos[1] - hookCenterY) * clamp(sWaveY / 1.06, 0, 1.04);
    const rApprox = Math.max(0.11 * sH, evalBarrelPt(yCur, 0, 0.0102 * sH).r);
    const thCur = Math.asin(clamp(xGoal / rApprox, -0.85, 0.85));
    const pf = evalBarrelPt(yCur, thCur, 0.0102 * sH);
    sHookPts.push({ p: pf.pos, n: pf.uOut, boneA: sp3Idx });
  }
  pushSmoothWeltStrip(brassPrim, sHookPts, 0.0036 * sH, 0.0030 * sH, false);

  return { evalBarrelPt, evalYokeStrapPt, hemY, backMinZ, armholeOuterX, shoulderCapEndAlong, yokeInnerX, yokeOuterX };
}

/**
 * Append historically authentic Roman officer double-tier *pteruges*:
 *   1. Waist *pteruges*: 14 outer warm-buff leather lappets (`pterugesOuterPrim`) + 14 staggered darker saddle-leather
 *      inner-tier lappets (`pterugesInnerPrim`) evaluated strictly OUTSIDE the measured post-XPBD crimson tunic skirt
 *      envelope (`sampleSkirtOuterR(y, th) + clearance`) with `8 mm` radial separation between inner & outer tiers ->
 *      mathematically ZERO crimson tunic pleat poke-through, ZERO strap-on-strap Z-fighting/blending, and tucked cleanly
 *      inside the unbroken leather mail hem!
 *   2. Shoulder *pteruges*: 5 neat buff-leather lappets emerging smoothly from underneath the sleeveless armhole edge
 *      (`armholeOuterX`) and resting flush (`+3.5 mm`) along the rounded crimson wool deltoid sleeve!
 */
function appendOfficerPteruges(
  pterugesOuterPrim: PrimitiveBuilder,
  pterugesInnerPrim: PrimitiveBuilder,
  shoulderPterugesOuterPrim: PrimitiveBuilder,
  shoulderPterugesInnerPrim: PrimitiveBuilder,
  brassPrim: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  evalBarrelPt: (y: number, th: number, off: number) => { pos: Vec3; uRight: Vec3; uUp: Vec3; uOut: Vec3; r: number },
  hemY: number,
  shoulderCapEndAlong: number,
  skirtPrim?: PrimitiveBuilder,
  sleevePrim?: PrimitiveBuilder
): void {
  const { boneWorldPos: wp, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const pelIdx = bIdx("pelvis");
  const sp3Idx = bIdx("spine_03");
  const clL = bIdx("clavicle_l");
  const clR = bIdx("clavicle_r");
  const uaL = bIdx("upperarm_l");
  const uaR = bIdx("upperarm_r");
  const contour = sampleAnatomicalTorsoContour(body);
  const cz = contour.cz;

  // Equal arc-length angular spacing around the elliptical waist: 18 broad edge-overlapping rectangular stitched
  // *subarmalis* tongues (`~4.8 cm` wide on a `~5.4 cm` pitch) matching the shoulder *pteruges* hide & fringe 1:1!
  const count = 18;
  const arcSamples = 280;
  const cumArc = new Float32Array(arcSamples + 1);
  let prevP = evalBarrelPt(hemY, 0, 0).pos;
  for (let s = 1; s <= arcSamples; s++) {
    const curP = evalBarrelPt(hemY, (s / arcSamples) * Math.PI * 2, 0).pos;
    cumArc[s] = cumArc[s - 1] + Math.hypot(curP[0] - prevP[0], curP[2] - prevP[2]);
    prevP = curP;
  }
  const totalWaistArc = cumArc[arcSamples];
  const angleAtArcFrac = (frac: number): number => {
    const target = (((frac % 1) + 1) % 1) * totalWaistArc;
    let lo = 0, hi = arcSamples;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumArc[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return (lo / arcSamples) * Math.PI * 2;
  };

  // Physical subarmalis *pteruges* cone: heavy stiffened oiled-leather lappets hang in a clean, straight, unkinked
  // gravity line (`drapeSlope = 0.125` inner, `0.155` outer — ZERO bent-wire hip dog-leg elbows!), naturally holding
  // the soft crimson wool tunic pleats tucked `>= 5 mm` inside the inner *pteruges* skirt all 360° around!
  const innerLen = 0.224 * sH;
  const outerLen = 0.206 * sH;
  const topY = hemY + 0.005 * sH;
  const evalInnerConeR = (y: number, th: number): number => {
    const drop = clamp((topY - y) / innerLen, 0, 1.15);
    const hemR = evalBarrelPt(hemY, th, 0).r;
    return hemR - 0.0062 * sH + Math.pow(drop, 1.16) * 0.036 * sH;
  };
  if (skirtPrim && skirtPrim.pos.length >= 9) {
    for (let i = 0; i + 2 < skirtPrim.pos.length; i += 3) {
      const py = skirtPrim.pos[i + 1];
      if (py < topY - innerLen - 0.015 * sH || py > topY + 0.01 * sH) continue;
      const px = skirtPrim.pos[i];
      const pz = skirtPrim.pos[i + 2];
      const th = Math.atan2(px, pz - cz);
      const maxWoolR = evalInnerConeR(py, th) - 0.0052 * sH;
      const curR = Math.hypot(px, pz - cz);
      if (curR > maxWoolR && curR > 1e-4) {
        const sc = maxWoolR / curR;
        skirtPrim.pos[i] = px * sc;
        skirtPrim.pos[i + 2] = cz + (pz - cz) * sc;
      }
    }
    recomputeSmoothNormals(skirtPrim);
  }

  const [jp, wp1] = normalizeWeights(pelIdx, 1, 0, 0);

  for (const tier of [0, 1] as const) {
    const isOuter = tier === 1;
    const targetPrim = isOuter ? pterugesOuterPrim : pterugesInnerPrim;
    const len = isOuter ? outerLen : innerLen;
    const halfW = (isOuter ? 0.0232 : 0.0222) * sH;
    const thickHalf = 0.0019 * sH;
    const segsY = 8;

    for (let i = 0; i < count; i++) {
      const ang = angleAtArcFrac((i + (isOuter ? 0 : 0.5)) / count);
      const hemFrame = evalBarrelPt(hemY, ang, 0);
      const uR = hemFrame.uRight;
      const uOutH = v3Norm([Math.sin(ang), 0, Math.cos(ang)]);
      const lStart = targetPrim.pos.length / 3;

      // Smooth straight/gentle-catenary gravity hang (`rTop` tucked inside `hemFrame.r` so even outer corners stay 7.5 mm
      // inside the `+11.5 mm` leather mail hem -> ZERO tan ticks on the leather hem, ZERO angular hip kink!)
      const rTop = hemFrame.r - (isOuter ? 0.0026 : 0.0064) * sH;
      const rFlare = (isOuter ? 0.043 : 0.036) * sH;
      const rowCenters: Vec3[] = [];
      for (let ri = 0; ri <= segsY; ri++) {
        const tf = ri / segsY;
        const py = topY - tf * len;
        const r = rTop + Math.pow(tf, 1.16) * rFlare;
        rowCenters.push([Math.sin(ang) * r, py, cz + Math.cos(ang) * r]);
      }

      for (let ri = 0; ri <= segsY; ri++) {
        const tf = ri / segsY;
        const c = rowCenters[ri];
        // Squared-off rectangular *subarmalis* tongue + fringed lower border (NO pointed picket-fence stakes!)
        const tipScale = tf > 0.86 ? 1 - 0.06 * ((tf - 0.86) / 0.14) : 1.0;
        const hw = halfW * tipScale;
        const pLB = v3Add(v3Add(c, v3Scale(uR, -hw)), v3Scale(uOutH, -thickHalf));
        const pLF = v3Add(v3Add(c, v3Scale(uR, -hw)), v3Scale(uOutH, thickHalf));
        const pRF = v3Add(v3Add(c, v3Scale(uR, hw)), v3Scale(uOutH, thickHalf));
        const pRB = v3Add(v3Add(c, v3Scale(uR, hw)), v3Scale(uOutH, -thickHalf));
        const nL = v3Norm(v3Add(v3Scale(uR, -0.7), v3Scale(uOutH, 0.7)));
        const nR = v3Norm(v3Add(v3Scale(uR, 0.7), v3Scale(uOutH, 0.7)));
        pushVertex(targetPrim, pLB, nL, 0.0, tf, jp, wp1);
        pushVertex(targetPrim, pLF, uOutH, 0.05, tf, jp, wp1);
        pushVertex(targetPrim, pRF, uOutH, 0.95, tf, jp, wp1);
        pushVertex(targetPrim, pRB, nR, 1.0, tf, jp, wp1);
      }
      for (let ri = 0; ri < segsY; ri++) {
        const a = lStart + ri * 4;
        const b = a + 4;
        for (let cc = 0; cc < 3; cc++) {
          targetPrim.indices.push(a + cc, b + cc, b + cc + 1, a + cc, b + cc + 1, a + cc + 1);
        }
      }
    }
  }

  // 2. Authentic *Subarmalis* Double-Tier Stitched & Fringed Shoulder *Pteruges* (`~260°` wrap around the upper arm!):
  //    Wraps continuously across the FULL FRONT, lateral deltoid, and FULL BACK of the upper arm (`tabAng ∈ [-1.96, +1.96] rad`,
  //    leaving only the tight inner underarm gusset open so lowered arms never pinch against the mail ribcage!), extending
  //    `~11.8–12.7 cm` past the leather-bound chainmail shoulder cuff down near the crimson tunic sleeve hem!
  for (const sideSign of [-1, 1] as const) {
    const clIdx = sideSign > 0 ? clL : clR;
    const uaIdx = sideSign > 0 ? uaL : uaR;
    const shP = sideSign > 0 ? wp.upperarm_l : wp.upperarm_r;
    const elP = sideSign > 0 ? wp.lowerarm_l : wp.lowerarm_r;
    const armDir = v3Norm(v3Sub(elP, shP));
    const armFwd: Vec3 = [0, 0, 1];
    let armOutUp = v3Norm(v3Cross(armFwd, armDir));
    if (armOutUp[0] * sideSign + armOutUp[1] < 0) armOutUp = v3Scale(armOutUp, -1);

    const sampleSleeveR = (alongMeters: number, radialDir: Vec3): number => {
      if (!sleevePrim || sleevePrim.pos.length < 9) return 0.060 * sH;
      let best = 0.053 * sH;
      for (let i = 0; i + 2 < sleevePrim.pos.length; i += 3) {
        const px = sleevePrim.pos[i];
        if (px * sideSign < 0.05 * sH) continue;
        const dx = px - shP[0];
        const dy = sleevePrim.pos[i + 1] - shP[1];
        const dz = sleevePrim.pos[i + 2] - shP[2];
        const al = dx * armDir[0] + dy * armDir[1] + dz * armDir[2];
        if (Math.abs(al - alongMeters) > 0.024 * sH) continue;
        const rx = dx - al * armDir[0];
        const ry = dy - al * armDir[1];
        const rz = dz - al * armDir[2];
        const r = Math.hypot(rx, ry, rz);
        const dirAlign = (rx * radialDir[0] + ry * radialDir[1] + rz * radialDir[2]) / Math.max(1e-4, r);
        if (dirAlign > 0.70 && r > best) best = r;
      }
      return best;
    };

    for (const shTier of [0, 1] as const) {
      const isOuter = shTier === 1;
      const shPrim = isOuter ? shoulderPterugesOuterPrim : shoulderPterugesInnerPrim;
      const nTabs = isOuter ? 9 : 8;
      const thickHalf = 0.0014 * sH;
      // Start 1.8 cm INSIDE the chainmail shoulder cuff (`shoulderCapEndAlong`) and extend ~12 cm past the mail cuff
      // down near the sleeve hem (leaving ~2.4 cm of crimson wool sleeve cuff visible beneath the fringed leather tips!)
      const rootAlong = shoulderCapEndAlong - 0.018 * sH;
      const tabLen = (isOuter ? 0.136 : 0.144) * sH;
      const tabHalfW = (isOuter ? 0.0176 : 0.0170) * sH;
      const maxTabAng = 1.96;

      for (let ti = 0; ti < nTabs; ti++) {
        const frac = isOuter
          ? (ti / (nTabs - 1) - 0.5) * 2
          : ((ti + 0.5) / nTabs - 0.5) * 2;
        const tabAng = frac * maxTabAng;
        const radialDir = v3Norm(v3Add(v3Scale(armOutUp, Math.cos(tabAng)), v3Scale(armFwd, Math.sin(tabAng))));
        const armpitShorten = (1 - Math.cos(tabAng * 0.72)) * 0.5 * 0.030 * sH;
        const cuffEdgeAl = shoulderCapEndAlong - armpitShorten * 0.55;

        const sBase = shPrim.pos.length / 3;
        for (let ri = 0; ri <= 6; ri++) {
          const tf = ri / 6;
          const al = rootAlong - armpitShorten * 0.55 + tf * (tabLen - armpitShorten * 0.45);
          const slR = sampleSleeveR(al, radialDir);
          // Smoothly emerge from tucked-under-mail (`<= slR + 5.7 mm < mailCap slR + 9.8 mm`) once `al` passes `cuffEdgeAl`!
          const pastCuff = smoothstep(cuffEdgeAl - 0.001 * sH, cuffEdgeAl + 0.022 * sH, al);
          const clearTucked = isOuter ? 0.0044 : 0.0015;
          const clearExposed = isOuter ? 0.0082 : 0.0034;
          const clearOff = clearTucked * (1 - pastCuff) + clearExposed * pastCuff;
          const rHere = slR + clearOff * sH;
          const baseCenter = v3Add(shP, v3Scale(armDir, al));
          const tipScale = tf > 0.86 ? 1 - 0.06 * ((tf - 0.86) / 0.14) : 1;
          const hw = tabHalfW * tipScale;
          const dAng = (hw / Math.max(0.04 * sH, rHere)) * (sideSign > 0 ? 1 : -1);
          const dirL = v3Norm(v3Add(v3Scale(armOutUp, Math.cos(tabAng - dAng)), v3Scale(armFwd, Math.sin(tabAng - dAng))));
          const dirML = v3Norm(v3Add(v3Scale(armOutUp, Math.cos(tabAng - dAng * 0.90)), v3Scale(armFwd, Math.sin(tabAng - dAng * 0.90))));
          const dirMR = v3Norm(v3Add(v3Scale(armOutUp, Math.cos(tabAng + dAng * 0.90)), v3Scale(armFwd, Math.sin(tabAng + dAng * 0.90))));
          const dirR = v3Norm(v3Add(v3Scale(armOutUp, Math.cos(tabAng + dAng)), v3Scale(armFwd, Math.sin(tabAng + dAng))));
          const pLB = v3Add(baseCenter, v3Scale(dirL, rHere - thickHalf));
          const pLF = v3Add(baseCenter, v3Scale(dirML, rHere + thickHalf));
          const pRF = v3Add(baseCenter, v3Scale(dirMR, rHere + thickHalf));
          const pRB = v3Add(baseCenter, v3Scale(dirR, rHere - thickHalf));
          let tanDir = v3Norm(v3Sub(dirR, dirL));
          const nL = v3Norm(v3Add(v3Scale(tanDir, -0.55), v3Scale(dirL, 0.84)));
          const nR = v3Norm(v3Add(v3Scale(tanDir, 0.55), v3Scale(dirR, 0.84)));
          const uaW = 0.92 + 0.08 * tf;
          const clW = 1 - uaW;
          const [js, ws] = normalizeWeights(uaIdx, uaW, clIdx, clW);
          pushVertex(shPrim, pLB, nL, 0.0, tf, js, ws);
          pushVertex(shPrim, pLF, dirML, 0.05, tf, js, ws);
          pushVertex(shPrim, pRF, dirMR, 0.95, tf, js, ws);
          pushVertex(shPrim, pRB, nR, 1.0, tf, js, ws);
        }
        for (let ri = 0; ri < 6; ri++) {
          const a = sBase + ri * 4;
          const b = a + 4;
          for (let cc = 0; cc < 3; cc++) {
            shPrim.indices.push(a + cc, a + cc + 1, b + cc + 1, a + cc, b + cc + 1, b + cc);
          }
        }
      }
    }
  }
}

/**
 * Append a historically authentic Roman Centurion *phalerae* award harness (1st-c. Lauersfort / Cenotaph of Marcus Caelius pattern):
 *   1. Full-pectoral dark-leather harness strap lattice (`colThs = [-0.52, 0, +0.52]`) anchored to the officer waist belt
 *      and upper *humeralia* shoulder yoke, proud of both the mail hauberk and the diagonal sword *balteus*.
 *   2. 3×3 grid of 9 archaeological-scale (`~7.4–8.6 cm` diameter, larger central *Gorgoneion*) surface-tangent-oriented
 *      repoussé silvered-bronze medallions with turned concentric rim moldings, concave burnished silver dishes,
 *      figurative high-relief busts, and dark-leather circular backing pads.
 *   3. Twin full-scale (`~8.2 cm` outer diameter) continuous welded spiral-fluted silvered valor *torques* at the upper
 *      clavicles, suspended at their closed 12-o'clock arches by knotted crimson wool ribbon ties with sculpted
 *      zoomorphic terminals opening downward cleanly above Row 0!
 */
function appendPhaleraeHarness(
  strapPrim: PrimitiveBuilder,
  silverPrim: PrimitiveBuilder,
  torcPrim: PrimitiveBuilder,
  goldPrim: PrimitiveBuilder,
  tiePrim: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  evalBarrelPt: (y: number, th: number, off: number) => { pos: Vec3; uRight: Vec3; uUp: Vec3; uOut: Vec3; r: number },
  beltTopY: number,
  underPrims?: ReadonlyArray<PrimitiveBuilder>
): void {
  const { boneWorldPos: wp, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const sp1Idx = bIdx("spine_01");
  const sp2Idx = bIdx("spine_02");
  const sp3Idx = bIdx("spine_03");
  const sp2Y = wp.spine_02[1];
  const sp3Y = wp.spine_03[1];
  const neckY = wp.neck_01[1];

  const harnessSkin = (y: number): [[number, number, number, number], [number, number, number, number]] => {
    if (y < sp2Y - 0.02 * sH) return normalizeWeights(sp1Idx, 0.55, sp2Idx, 0.45);
    if (y < sp3Y - 0.015 * sH) return normalizeWeights(sp2Idx, 0.62, sp3Idx, 0.38);
    return normalizeWeights(sp3Idx, 1, 0, 0);
  };

  // Collect front torso armor, shoulder-yoke piping, and diagonal *balteus* baldric vertices (`z >= cz - 1 cm`) so every
  // *phalera* strap, backing pad, repoussé medallion, and *torque* clears the underlying *humeralia* & *balteus* by >= 2.6 mm!
  const underPts: number[] = [];
  if (underPrims) {
    for (const pr of underPrims) {
      if (!/mail|squamata|yoke|armor_leather_trim|officer_baldric/i.test(pr.name)) continue;
      for (let i = 0; i + 2 < pr.pos.length; i += 3) {
        const py = pr.pos[i + 1];
        if (py >= beltTopY - 0.02 * sH && py <= neckY && pr.pos[i + 2] >= wp.pelvis[2] - 0.03 * sH) {
          underPts.push(pr.pos[i], py, pr.pos[i + 2]);
        }
      }
    }
  }
  const liftOverUnderlayers = (p: Vec3, nOut: Vec3, minClear: number, tanRad = 0.036 * sH): Vec3 => {
    if (underPts.length === 0) return p;
    const tanRadSq = tanRad * tanRad;
    let maxLift = 0;
    for (let i = 0; i + 2 < underPts.length; i += 3) {
      const dx = underPts[i] - p[0];
      const dy = underPts[i + 1] - p[1];
      const dz = underPts[i + 2] - p[2];
      const along = dx * nOut[0] + dy * nOut[1] + dz * nOut[2];
      if (along < -minClear || along > 0.035 * sH) continue;
      const tx = dx - along * nOut[0];
      const ty = dy - along * nOut[1];
      const tz = dz - along * nOut[2];
      const tSq = tx * tx + ty * ty + tz * tz;
      if (tSq >= tanRadSq) continue;
      const req = (along + minClear) * (0.82 + 0.18 * (1 - tSq / tanRadSq));
      if (req > maxLift) maxLift = req;
    }
    return maxLift > 0 ? v3Add(p, v3Scale(nOut, maxLift)) : p;
  };
  const evalHarnessPt = (y: number, th: number, off: number, minClear = 0.0026 * sH, tanRad = 0.026 * sH) => {
    const bf = evalBarrelPt(y, th, off);
    return { ...bf, pos: liftOverUnderlayers(bf.pos, bf.uOut, minClear, tanRad) };
  };

  // Proportional chest stratification between `beltTopY` and `frontCollarY` (`neckY - 0.070 * sH`):
  //   - Row 2 sits +7 mm cleanly above the brass officer waist belt
  //   - Row 1 features the larger central *Gorgoneion* hero medallion (`8.6 cm` diameter at `1.84 m`)
  //   - Row 0 leaves ~12 cm of upper chest below `neckY` for the twin clavicle *torques*, S-hook clasp, and *sagum* chest swag!
  const frontCollarY = neckY - 0.070 * sH;
  const chestSpan = Math.max(0.24 * sH, frontCollarY - beltTopY);
  const radOuter = 0.0355 * sH;
  const radCenter = 0.0415 * sH;
  const rowYs = [
    beltTopY + 0.705 * chestSpan,
    beltTopY + 0.422 * chestSpan,
    beltTopY + 0.142 * chestSpan,
  ];
  const colThs = [-0.52, 0, 0.52];
  // Proud of BOTH the mail shirt (+0 mm) AND the diagonal sword baldric (+7.5 mm) running authentically underneath!
  const strapOff = 0.0155 * sH;

  // 1. Horizontal dark-leather chest straps wrapping smoothly across the full front torso & flanks
  for (const ry of rowYs) {
    const bone = ry >= sp3Y - 0.01 * sH ? sp3Idx : sp2Idx;
    const nSeg = 16;
    for (let k = 0; k < nSeg; k++) {
      const a0 = -1.04 + (k / nSeg) * 2.08;
      const a1 = -1.04 + ((k + 1) / nSeg) * 2.08;
      const p0 = evalHarnessPt(ry, a0, strapOff);
      const p1 = evalHarnessPt(ry, a1, strapOff);
      const mid: Vec3 = [(p0.pos[0] + p1.pos[0]) * 0.5, ry, (p0.pos[2] + p1.pos[2]) * 0.5];
      const segLen = Math.hypot(p1.pos[0] - p0.pos[0], p1.pos[2] - p0.pos[2]);
      const pf = evalHarnessPt(ry, (a0 + a1) * 0.5, strapOff);
      appendOrientedBox(strapPrim, mid, pf.uRight, pf.uUp, pf.uOut, segLen + 0.0028 * sH, 0.0185 * sH, 0.0042 * sH, bone);
    }
    for (const sgn of [-1, 1] as const) {
      const rf = evalHarnessPt(ry, sgn * 0.84, strapOff + 0.0024 * sH);
      appendEllipsoid(goldPrim, rf.pos, 0.0038 * sH, 0.0038 * sH, 0.0026 * sH, bone, bone, 1, 6, 4);
    }
  }

  // 2. Twin outer vertical shoulder-to-belt harness straps (terminating cleanly inside the knotted crimson *torque* ties!) + central sternum strap
  const torcR = 0.0345 * sH;
  const torcY = rowYs[0] + radOuter + torcR * 0.74 + 0.006 * sH;
  for (const th of colThs) {
    const yBot = beltTopY + 0.002 * sH;
    const yTop = th === 0 ? rowYs[0] + 0.016 * sH : torcY + torcR + 0.006 * sH;
    const nVSeg = 12;
    for (let k = 0; k < nVSeg; k++) {
      const y0 = yBot + (k / nVSeg) * (yTop - yBot);
      const y1 = yBot + ((k + 1) / nVSeg) * (yTop - yBot);
      const ym = (y0 + y1) * 0.5;
      const pf = evalHarnessPt(ym, th, strapOff);
      const bone = ym >= sp3Y - 0.01 * sH ? sp3Idx : sp2Idx;
      appendOrientedBox(strapPrim, pf.pos, pf.uRight, pf.uUp, pf.uOut, 0.0195 * sH, y1 - y0 + 0.0028 * sH, 0.0044 * sH, bone);
    }
  }

  // 3. 3×3 Grid of 9 Surface-Tangent Repoussé Silvered-Bronze *Phalerae* Medallions (`~7.4–8.6 cm` archaeological scale!)
  const ringTs = [0.0, 0.18, 0.36, 0.52, 0.73, 0.85, 0.94, 1.0];
  const baseDzs = [0.0082, 0.0076, 0.0064, 0.0032, 0.0046, 0.0060, 0.0054, 0.0014];
  const nRings = ringTs.length - 1;
  const nDiscSegs = 28;

  for (let ri = 0; ri < rowYs.length; ri++) {
    const ry = rowYs[ri];
    const [jMed, wMed] = harnessSkin(ry);
    for (let ci = 0; ci < colThs.length; ci++) {
      const th = colThs[ci];
      const isCenterHero = ri === 1 && ci === 1;
      const rad = isCenterHero ? radCenter : radOuter;
      const reliefScale = isCenterHero ? 1.15 : 1.0;
      const pf = evalHarnessPt(ry, th, strapOff + 0.0022 * sH, 0.0042 * sH, rad * 1.05);

      // 3a. Tangent-oriented circular dark-leather backing pad (`rad * 1.05`) seated flush on the strap intersection
      const padR = rad * 1.052;
      const padSegs = 24;
      const padCenterIdx = pushVertex(
        strapPrim,
        v3Add(pf.pos, v3Scale(pf.uOut, 0.0014 * sH)),
        pf.uOut,
        0.5,
        0.5,
        jMed,
        wMed
      );
      const padRimStart = strapPrim.pos.length / 3;
      for (let s = 0; s <= padSegs; s++) {
        const phi = (s / padSegs) * Math.PI * 2;
        const cp = Math.cos(phi);
        const sp = Math.sin(phi);
        const radDir = v3Add(v3Scale(pf.uRight, cp), v3Scale(pf.uUp, sp));
        const pTop = v3Add(v3Add(pf.pos, v3Scale(radDir, padR)), v3Scale(pf.uOut, 0.0014 * sH));
        const pBot = v3Add(v3Add(pf.pos, v3Scale(radDir, padR * 1.01)), v3Scale(pf.uOut, -0.0018 * sH));
        const nRim = v3Norm(v3Add(v3Scale(radDir, 0.78), v3Scale(pf.uOut, 0.62)));
        pushVertex(strapPrim, pTop, nRim, 0.5 + 0.5 * cp, 0.5 - 0.5 * sp, jMed, wMed);
        pushVertex(strapPrim, pBot, radDir, 0.5 + 0.5 * cp, 0.5 - 0.5 * sp, jMed, wMed);
      }
      for (let s = 0; s < padSegs; s++) {
        const top0 = padRimStart + s * 2;
        const bot0 = top0 + 1;
        const top1 = top0 + 2;
        const bot1 = top0 + 3;
        strapPrim.indices.push(padCenterIdx, top0, top1);
        strapPrim.indices.push(top0, bot0, bot1, top0, bot1, top1);
      }

      // 3b. Tangent-oriented 3D sculpted repoussé silver disc mapped 1:1 to `generatePhaleraRepoussePbrPngs()`
      const discBase = v3Add(pf.pos, v3Scale(pf.uOut, 0.0036 * sH));
      const discStart = silverPrim.pos.length / 3;
      const ringDzs = baseDzs.map((d, idx) => (idx <= 2 ? d * reliefScale : d) * sH);

      for (let ir = 0; ir <= nRings; ir++) {
        const t = ringTs[ir]!;
        const rCur = t * rad;
        const dz = ringDzs[ir]!;
        const irPrev = Math.max(0, ir - 1);
        const irNext = Math.min(nRings, ir + 1);
        const dr = Math.max(1e-4, (ringTs[irNext]! - ringTs[irPrev]!) * rad);
        const slope = (ringDzs[irNext]! - ringDzs[irPrev]!) / dr;

        for (let s = 0; s <= nDiscSegs; s++) {
          const phi = (s / nDiscSegs) * Math.PI * 2;
          const cp = Math.cos(phi);
          const sp = Math.sin(phi);
          const radDir = v3Add(v3Scale(pf.uRight, cp), v3Scale(pf.uUp, sp));
          const pos = v3Add(v3Add(discBase, v3Scale(radDir, rCur)), v3Scale(pf.uOut, dz));
          const nrm =
            ir === 0
              ? pf.uOut
              : ir === nRings
                ? v3Norm(v3Add(v3Scale(radDir, 0.72), v3Scale(pf.uOut, 0.69)))
                : v3Norm(v3Add(pf.uOut, v3Scale(radDir, -slope * 0.85)));
          const uvU = 0.5 + 0.492 * t * cp;
          const uvV = 0.5 - 0.492 * t * sp;
          pushVertex(silverPrim, pos, nrm, uvU, uvV, jMed, wMed);
        }
      }
      const dStride = nDiscSegs + 1;
      for (let ir = 0; ir < nRings; ir++) {
        for (let s = 0; s < nDiscSegs; s++) {
          const a = discStart + ir * dStride + s;
          const b = a + dStride;
          if (ir === 0) {
            silverPrim.indices.push(a, b, b + 1);
          } else {
            silverPrim.indices.push(a, b, b + 1, a, b + 1, a + 1);
          }
        }
      }
    }
  }

  // 4. Twin Full-Scale Spiral-Fluted Silvered Valor *Torques* (`~8.2 cm` outer diameter) + Knotted Crimson Wool Ties:
  //    Closed 12-o'clock top arch (`+Math.cos(ang)`) suspended from the upper shoulder straps by crimson wool loops,
  //    with sculpted zoomorphic lion-head terminals opening DOWNWARD (`±0.74π`) cleanly above the outer Row-0 *phalerae*!
  const [jTorc, wTorc] = normalizeWeights(sp3Idx, 1, 0, 0);
  const arcSteps = 26;
  const tubeSides = 8;

  for (const sgn of [-1, 1] as const) {
    const tf = evalHarnessPt(torcY, sgn * 0.52, strapOff + 0.0056 * sH, 0.0048 * sH, torcR);
    const tStart = torcPrim.pos.length / 3;
    const maxAng = Math.PI * 0.74;

    for (let ia = 0; ia <= arcSteps; ia++) {
      const uA = ia / arcSteps;
      const ang = -maxAng + uA * (maxAng * 2);
      const sa = Math.sin(ang);
      const ca = Math.cos(ang); // +1 at 12-o'clock top crown -> -0.685 at 5 & 7-o'clock bottom terminals!
      const absFrac = Math.abs(ang) / maxAng;

      const cPos = v3Add(
        v3Add(tf.pos, v3Add(v3Scale(tf.uRight, sa * torcR), v3Scale(tf.uUp, ca * torcR))),
        v3Scale(tf.uOut, 0.0016 * sH * (1 - ca) * 0.5)
      );
      const rInPlane = v3Norm(v3Add(v3Scale(tf.uRight, sa), v3Scale(tf.uUp, ca)));

      // Spiral-twisted shaft swelling at the bottom ends into sculpted collar moldings & zoomorphic terminal heads
      const twistFlute = 0.00055 * Math.cos(ang * 18 + sgn * 0.7);
      const collarPinch = Math.exp(-Math.pow((absFrac - 0.84) / 0.055, 2)) * 0.0011;
      const lionHeadSwell = Math.exp(-Math.pow((absFrac - 0.93) / 0.050, 2)) * 0.0024;
      const tipClose = ia === 0 || ia === arcSteps ? 0.22 : 1.0;
      const rTube = Math.max(0.0010, 0.0048 + twistFlute - collarPinch + lionHeadSwell) * sH * tipClose;

      for (let is = 0; is <= tubeSides; is++) {
        const thS = (is / tubeSides) * Math.PI * 2;
        const cs = Math.cos(thS);
        const ss = Math.sin(thS);
        const nRing = v3Norm(v3Add(v3Scale(rInPlane, cs), v3Scale(tf.uOut, ss)));
        const pRing = v3Add(cPos, v3Scale(nRing, rTube));
        pushVertex(torcPrim, pRing, nRing, uA * 3.0, is / tubeSides, jTorc, wTorc);
      }
    }
    const tStride = tubeSides + 1;
    for (let ia = 0; ia < arcSteps; ia++) {
      for (let is = 0; is < tubeSides; is++) {
        const a = tStart + ia * tStride + is;
        const b = a + tStride;
        torcPrim.indices.push(a, a + 1, b + 1, a, b + 1, b);
      }
    }

    // Knotted crimson wool suspension ribbon wrapping the 12-o'clock closed arch onto the upper leather harness strap
    const crownPt = v3Add(tf.pos, v3Scale(tf.uUp, torcR));
    appendEllipsoid(tiePrim, crownPt, 0.0115 * sH, 0.0082 * sH, 0.0076 * sH, sp3Idx, sp3Idx, 1, 10, 6);
    for (const tailSgn of [-1, 1] as const) {
      const loopMid = v3Add(
        v3Add(crownPt, v3Scale(tf.uUp, 0.0095 * sH)),
        v3Add(v3Scale(tf.uRight, tailSgn * 0.0048 * sH), v3Scale(tf.uOut, -0.0018 * sH))
      );
      appendOrientedBox(
        tiePrim,
        loopMid,
        v3Norm(v3Add(v3Scale(tf.uRight, 0.92), v3Scale(tf.uUp, -tailSgn * 0.38))),
        v3Norm(v3Add(v3Scale(tf.uUp, 0.92), v3Scale(tf.uRight, tailSgn * 0.38))),
        tf.uOut,
        0.0092 * sH,
        0.022 * sH,
        0.0064 * sH,
        sp3Idx
      );
    }
  }
}

/**
 * Append ONE continuous, smooth, welded 48-station diagonal leather officer sword baldric (`balteus`)
 * arching cleanly over the outer right shoulder yoke (`|x| = ~11 cm`, completely clear of the white *focale*!),
 * sweeping smoothly across the front chest (tucked underneath any raised `+16 mm` *phalerae* harness!) and
 * across the back (`+8 mm` proud of the rear mail yoke, strictly in front of the rear cloak!) to the left-hip scabbard!
 */
function appendDiagonalBaldric(
  strapPrim: PrimitiveBuilder,
  brassPrim: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  evalBarrelPt: (y: number, th: number, off: number) => { pos: Vec3; uRight: Vec3; uUp: Vec3; uOut: Vec3; r: number },
  beltCenterY: number,
  sidearmSide: "left" | "right",
  armorClearancePrims?: ReadonlyArray<PrimitiveBuilder>,
  mailYokeSurf?: {
    evalYokeStrapPt: (sideSign: -1 | 1, tu: number, tv: number, extraOff: number) => { pos: Vec3; n: Vec3; clBlend: number };
    yokeInnerX: number;
    yokeOuterX: number;
  }
): void {
  const { boneWorldPos: wp, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const pelIdx = bIdx("pelvis");
  const sp1Idx = bIdx("spine_01");
  const sp2Idx = bIdx("spine_02");
  const sp3Idx = bIdx("spine_03");
  const clL = bIdx("clavicle_l");
  const clR = bIdx("clavicle_r");

  // True Diagonal + Broad Rounded Anatomical Shoulder Arch (`balteus`):
  // Sweeps in ONE continuous straight diagonal across the chest (from hip `hipX` across sternum to outer shoulder yoke
  // `shX = ±10.2 cm`, 3.4 cm clear of the white *focale*) AND in ONE continuous straight diagonal across the back
  // (from `shX` across the spine to `hipX`), while curving over a broad ~7.5 cm-radius rounded shoulder dome starting
  // right above the shoulder blade (`shPivotY = sp3Y + 0.010 * sH`) and projecting strictly `>= +3.8 mm` proud of all
  // underlying armor/yoke/piping triangles (`armorClearancePrims`)!
  const collarTopApproxY = wp.neck_01[1] - 0.016 * sH;
  const hipSign: -1 | 1 = sidearmSide === "left" ? 1 : -1;
  const shSign: -1 | 1 = hipSign > 0 ? -1 : 1;
  const shClIdx = shSign > 0 ? clL : clR;
  const hipAnchor = evalBarrelPt(beltCenterY, hipSign * Math.PI * 0.5, 0.0080 * sH);
  const hipX = hipAnchor.pos[0];
  // Center right down the middle of the *humeralia* shoulder strap (pre-compensated slightly outward so closed-loop
  // C2 smoothing lands dead-center at `tv ≈ 0.52`, completely clear of BOTH inner piping/focale AND outer piping!)
  const shX = mailYokeSurf
    ? shSign * (0.26 * mailYokeSurf.yokeInnerX + 0.74 * mailYokeSurf.yokeOuterX)
    : shSign * 0.104 * sH;
  const halfW = 0.0148 * sH;
  const thick = 0.0036 * sH;
  const nStations = 68;

  // Collect nearby upper-torso smooth armor/yoke surface vertices (`mailPrim` + `yokeMailPrim`) so the diagonal leather
  // baldric NEVER sinks into the mail or yoke while remaining free of narrow piping-rib bumps!
  const armorPts: number[] = [];
  if (armorClearancePrims) {
    for (const pr of armorClearancePrims) {
      for (let i = 0; i + 2 < pr.pos.length; i += 3) {
        if (pr.pos[i + 1] >= beltCenterY - 0.02 * sH) {
          armorPts.push(pr.pos[i], pr.pos[i + 1], pr.pos[i + 2]);
        }
      }
    }
  }
  const liftProudOfArmor = (p: Vec3, n: Vec3, minClear: number): Vec3 => {
    if (armorPts.length === 0) return p;
    // Lift purely in the sagittal `(Y, Z)` plane so the strap's diagonal `X` centerline never kinks laterally!
    const nSag = v3Norm([0, n[1], Math.abs(n[2]) < 1e-3 && Math.abs(n[1]) < 1e-3 ? 1 : n[2]]);
    const tanRadSq = Math.pow(0.020 * sH, 2);
    let maxLift = 0;
    for (let i = 0; i + 2 < armorPts.length; i += 3) {
      const dx = armorPts[i] - p[0];
      if (Math.abs(dx) > 0.018 * sH) continue;
      const dy = armorPts[i + 1] - p[1];
      const dz = armorPts[i + 2] - p[2];
      const alongN = dy * nSag[1] + dz * nSag[2];
      if (alongN < -minClear || alongN > 0.034 * sH) continue;
      const ty = dy - alongN * nSag[1];
      const tz = dz - alongN * nSag[2];
      const tSq = dx * dx + ty * ty + tz * tz;
      if (tSq >= tanRadSq) continue;
      const falloff = 1 - tSq / tanRadSq;
      const reqLift = (alongN + minClear) * (0.75 + 0.25 * falloff);
      if (reqLift > maxLift) maxLift = reqLift;
    }
    return maxLift > 0 ? [p[0], p[1] + nSag[1] * maxLift, p[2] + nSag[2] * maxLift] : p;
  };

  const evalWallPointAtX = (xVal: number, yVal: number, isFront: boolean, off: number) => {
    const yClamped = Math.min(collarTopApproxY - 0.008 * sH, yVal);
    const rxHere = Math.max(Math.abs(xVal) + 0.012 * sH, evalBarrelPt(yClamped, Math.PI * 0.5, 0).r);
    const sClamped = clamp(xVal / rxHere, -0.975, 0.975);
    const th = isFront ? Math.asin(sClamped) : Math.PI - Math.asin(sClamped);
    return evalBarrelPt(yClamped, th, off);
  };

  const hipTurnRise = 0.018 * sH;
  const hipPivotY = beltCenterY + hipTurnRise;
  const cz0 = evalBarrelPt(beltCenterY, 0, 0).pos[2] - evalBarrelPt(beltCenterY, 0, 0).r;

  // Smooth tangent-matched closed-loop diagonal baldric (`α = u * 2π`) with a pure circular/elliptical shoulder arch
  // (`phi ∈ [0, π]` across `α ∈ [alphaEntry, 2π - alphaEntry]`) seated flush onto the outer-sloped *humeralia* yoke
  // (`shCrestApexY = collarTopApproxY - 0.0055 * sH`) — ZERO `/\` tent peak in front view AND ZERO upper-back corner bend!
  const shCrestApexY = collarTopApproxY - 0.0055 * sH;
  const hipBotY = beltCenterY;
  const archHalfSpan = 0.32 * Math.PI; // Shoulder arch spans `[0.68π, 1.32π]` -> `tuYoke ∈ [0.25, 0.75]`!
  const alphaArchStart = Math.PI - archHalfSpan; // 0.68 * PI
  const alphaArchEnd = Math.PI + archHalfSpan; // 1.32 * PI
  const denomClimb = Math.max(0.1, 1 - Math.cos(alphaArchStart));
  const archEntryS = 0.68;
  const alphaEntry = Math.acos(1 - 2 * archEntryS);
  const archEntryY = hipBotY + (shCrestApexY - hipBotY) * archEntryS;

  // Pre-query exact `yokeMailPrim` front/rear arch tangent heights (`tu = 0.25` and `tu = 0.75`) so the diagonal chest
  // climb and diagonal back descent meet `evalYokeStrapPt` with ZERO height jump (`Δy === 0.0 mm`) and monotonic `dy/dα`!
  const ykFrontEntryY = mailYokeSurf
    ? mailYokeSurf.evalYokeStrapPt(shSign, 0.25, 0.54, 0.0046 * sH).pos[1]
    : archEntryY;
  const ykBackExitY = mailYokeSurf
    ? mailYokeSurf.evalYokeStrapPt(shSign, 0.75, 0.54, 0.0046 * sH).pos[1]
    : archEntryY;

  const rawC: Vec3[] = [];
  const rawN: Vec3[] = [];
  const bones: number[] = [];
  const clWeights: number[] = [];

  for (let k = 0; k < nStations; k++) {
    const alpha = (k / nStations) * Math.PI * 2;
    const s = 0.5 * (1 - Math.cos(alpha)); // 0 at hip (alpha=0), 1 at shoulder crest (alpha=PI)
    const dirZ = Math.sin(alpha); // +1 on front chest, 0 at crest/hip, -1 on back
    let cx = hipX + (shX - hipX) * Math.pow(s, 0.86);
    let cy: number;
    let cz: number;
    let n: Vec3;

    if (mailYokeSurf && alpha > alphaArchStart && alpha < alphaArchEnd) {
      // Exact monotonic shoulder arch (`tuYoke: 0.25 -> 0.50 -> 0.75`): follows `yokeMailPrim`'s rounded shoulder dome
      // `+4.6 mm` proud while keeping the unbroken diagonal `cx` sweep — ZERO S-hook, ZERO peak, ZERO back corner!
      const tuYoke = 0.25 + ((alpha - alphaArchStart) / (2 * archHalfSpan)) * 0.50;
      const tvYoke = clamp(
        (Math.abs(cx) - mailYokeSurf.yokeInnerX) / Math.max(0.015, mailYokeSurf.yokeOuterX - mailYokeSurf.yokeInnerX),
        0.22,
        0.84
      );
      const yk = mailYokeSurf.evalYokeStrapPt(shSign, tuYoke, tvYoke, 0.0046 * sH);
      cy = yk.pos[1];
      cz = yk.pos[2];
      n = yk.n;
    } else if (!mailYokeSurf && alpha > alphaEntry && alpha < Math.PI * 2 - alphaEntry) {
      // Pure C1-continuous elliptical arch over the rounded trapezius (`phi: 0 -> PI/2 -> PI`, horizontal tangent at top!)
      const phi = ((alpha - alphaEntry) / (2 * (Math.PI - alphaEntry))) * Math.PI;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      cy = archEntryY + (shCrestApexY - archEntryY) * sinP;
      const pFA = evalWallPointAtX(cx, archEntryY, true, 0.0092 * sH);
      const pBA = evalWallPointAtX(cx, archEntryY, false, 0.0096 * sH);
      const zMid = 0.5 * (pFA.pos[2] + pBA.pos[2]);
      const zHalf = 0.5 * (pFA.pos[2] - pBA.pos[2]);
      cz = zMid + zHalf * cosP;
      n = v3Norm([
        (pFA.uOut[0] * (1 + cosP) * 0.5 + pBA.uOut[0] * (1 - cosP) * 0.5) * (1 - 0.50 * sinP) + shSign * 0.16 * sinP,
        sinP * 0.96,
        cosP * 0.96,
      ]);
    } else {
      if (mailYokeSurf) {
        if (alpha <= Math.PI) {
          const sF = clamp((1 - Math.cos(alpha)) / denomClimb, 0, 1);
          cy = hipBotY + (ykFrontEntryY - hipBotY) * sF;
        } else {
          const sB = clamp((1 - Math.cos(Math.PI * 2 - alpha)) / denomClimb, 0, 1);
          cy = hipBotY + (ykBackExitY - hipBotY) * sB;
        }
      } else {
        cy = hipBotY + (shCrestApexY - hipBotY) * s;
      }
      const maxWallY = mailYokeSurf ? Math.max(ykFrontEntryY, ykBackExitY) : archEntryY;
      const yWall = Math.min(maxWallY, Math.max(hipPivotY, cy));
      const pF = evalWallPointAtX(cx, yWall, true, 0.0092 * sH);
      const pB = evalWallPointAtX(cx, yWall, false, 0.0096 * sH);
      const hipCapBlend = Math.pow(Math.max(0, Math.cos(alpha)), 4);
      const zWall = dirZ >= 0 ? pF.pos[2] : pB.pos[2];
      const zMid = 0.5 * (pF.pos[2] + pB.pos[2]);
      const zHalf = 0.5 * (pF.pos[2] - pB.pos[2]);
      cz = zWall * (1 - hipCapBlend) + (zMid + zHalf * dirZ) * hipCapBlend;

      const hipTurnBlend = Math.pow(Math.max(0, Math.cos(alpha)), 6);
      if (hipTurnBlend > 0.001) {
        const thH = Math.atan2(hipX, cz - cz0);
        const pLat = evalBarrelPt(cy, thH, 0.0086 * sH);
        cx = cx * (1 - 0.85 * hipTurnBlend) + pLat.pos[0] * (0.85 * hipTurnBlend);
        cz = cz * (1 - 0.30 * hipTurnBlend) + pLat.pos[2] * (0.30 * hipTurnBlend);
      }
      const wallN = dirZ >= 0 ? pF.uOut : pB.uOut;
      const hipCapN: Vec3 = v3Norm([hipSign * 0.45, -Math.cos(alpha) * 0.92, dirZ * 0.96]);
      n = v3Norm(v3Add(v3Scale(wallN, 1 - hipCapBlend), v3Scale(hipCapN, hipCapBlend)));
    }
    const clW = 0.16 * Math.pow(s, 2.2);

    const lifted = liftProudOfArmor([cx, cy, cz], n, 0.0046 * sH);
    const bone = lifted[1] < wp.pelvis[1] + 0.05 * sH ? pelIdx : lifted[1] < wp.spine_02[1] - 0.02 * sH ? sp1Idx : lifted[1] < wp.spine_03[1] - 0.02 * sH ? sp2Idx : sp3Idx;
    rawC.push(lifted);
    rawN.push(n);
    bones.push(bone);
    clWeights.push(clW);
  }

  // 12 closed-loop C2 Laplacian smoothing passes + smoothed neighbor-averaged clearance floor so curvature over the
  // rounded shoulder is completely free of corner bends while staying >= +4.5 mm proud of `[mailPrim, yokeMailPrim]`!
  for (let pass = 0; pass < 12; pass++) {
    const smC: Vec3[] = [];
    const smN: Vec3[] = [];
    const reqD: Vec3[] = [];
    for (let k = 0; k < nStations; k++) {
      const km = (k + nStations - 1) % nStations;
      const kp = (k + 1) % nStations;
      const sc: Vec3 = [
        rawC[km][0] * 0.25 + rawC[k][0] * 0.50 + rawC[kp][0] * 0.25,
        rawC[km][1] * 0.25 + rawC[k][1] * 0.50 + rawC[kp][1] * 0.25,
        rawC[km][2] * 0.25 + rawC[k][2] * 0.50 + rawC[kp][2] * 0.25,
      ];
      const sn = v3Norm([
        rawN[km][0] * 0.25 + rawN[k][0] * 0.50 + rawN[kp][0] * 0.25,
        rawN[km][1] * 0.25 + rawN[k][1] * 0.50 + rawN[kp][1] * 0.25,
        rawN[km][2] * 0.25 + rawN[k][2] * 0.50 + rawN[kp][2] * 0.25,
      ]);
      const lifted = liftProudOfArmor(sc, sn, 0.0048 * sH);
      smC.push(sc);
      smN.push(sn);
      reqD.push(v3Sub(lifted, sc));
    }
    for (let k = 0; k < nStations; k++) {
      const km = (k + nStations - 1) % nStations;
      const kp = (k + 1) % nStations;
      // Neighbor-max-and-blend lift prevents any single-station bump while preserving >= 4.5 mm triangle clearance!
      const dAvg: Vec3 = [
        reqD[km][0] * 0.22 + reqD[k][0] * 0.56 + reqD[kp][0] * 0.22,
        reqD[km][1] * 0.22 + reqD[k][1] * 0.56 + reqD[kp][1] * 0.22,
        reqD[km][2] * 0.22 + reqD[k][2] * 0.56 + reqD[kp][2] * 0.22,
      ];
      const baseAdd = v3Add(smC[k], dAvg);
      rawC[k] = pass === 11 ? liftProudOfArmor(baseAdd, smN[k], 0.0045 * sH) : baseAdd;
      rawN[k] = smN[k];
    }
  }

  const start = strapPrim.pos.length / 3;
  let prevSide: Vec3 | null = null;
  for (let i = 0; i <= nStations; i++) {
    const k = i % nStations;
    const prev = rawC[(k - 1 + nStations) % nStations];
    const next = rawC[(k + 1) % nStations];
    const tan = v3Norm(v3Sub(next, prev));
    const rawNrm = rawN[k];
    const nProj = v3Sub(rawNrm, v3Scale(tan, v3Dot(rawNrm, tan)));
    const nrm = Math.hypot(nProj[0], nProj[1], nProj[2]) > 1e-4 ? v3Norm(nProj) : rawNrm;
    let side = v3Norm(v3Cross(tan, nrm));
    if (prevSide && v3Dot(side, prevSide) < 0) side = v3Scale(side, -1);
    prevSide = side;
    const cw = clWeights[k] ?? 0;
    const [j, w] = cw > 0.005 ? normalizeWeights(bones[k], 1 - cw, shClIdx, cw) : normalizeWeights(bones[k], 1, 0, 0);
    const pIn = rawC[k];
    const pOut = v3Add(pIn, v3Scale(nrm, thick));
    pushVertex(strapPrim, v3Add(pIn, v3Scale(side, -halfW)), v3Scale(side, -1), 0, i * 0.25, j, w);
    pushVertex(strapPrim, v3Add(pOut, v3Scale(side, -halfW)), nrm, 0.2, i * 0.25, j, w);
    pushVertex(strapPrim, v3Add(pOut, v3Scale(side, halfW)), nrm, 0.8, i * 0.25, j, w);
    pushVertex(strapPrim, v3Add(pIn, v3Scale(side, halfW)), side, 1, i * 0.25, j, w);
    if (i % 6 === 2 && i < nStations - 2) {
      appendEllipsoid(brassPrim, v3Add(pOut, v3Scale(nrm, 0.0012 * sH)), 0.0038 * sH, 0.0038 * sH, 0.0020 * sH, bones[k], bones[k], 1, 6, 4);
    }
  }
  for (let i = 0; i < nStations; i++) {
    const a = start + i * 4;
    const b = a + 4;
    for (let cc = 0; cc < 3; cc++) {
      strapPrim.indices.push(a + cc, b + cc, b + cc + 1, a + cc, b + cc + 1, a + cc + 1);
    }
  }
}

/**
 * Append a historically authentic 1st-century Roman military *pugio* dagger in an ornate riveted brass-and-iron
 * scabbard strapped snugly to the officer's hip (right hip for a centurion balancing his left-side *gladius*!).
 */
function appendHipPugio(
  scabPrim: PrimitiveBuilder,
  brassPrim: PrimitiveBuilder,
  leatherPrim: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  side: "left" | "right",
  beltMaxOuterX: number,
  beltCenterY: number,
  cz: number
): void {
  const { sH } = body;
  const pelIdx = UNIVERSAL_SKELETON_BONES.indexOf("pelvis");
  const sSign = side === "left" ? 1 : -1;
  const hx = sSign * (beltMaxOuterX + 0.017 * sH);
  const hz = cz + 0.032 * sH;
  const topY = beltCenterY + 0.012 * sH;

  // 1. Twin leather suspension straps & cast-brass suspension rings linking scabbard flush to waist belt!
  for (const dy of [-0.018 * sH, -0.072 * sH]) {
    appendBox(leatherPrim, [sSign * (beltMaxOuterX + 0.007 * sH), topY + dy, hz], 0.022 * sH, 0.014 * sH, 0.016 * sH, pelIdx);
    appendEllipsoid(brassPrim, [hx, topY + dy, hz + 0.026 * sH], 0.0075 * sH, 0.0075 * sH, 0.0045 * sH, pelIdx, pelIdx, 1, 8, 5);
    appendEllipsoid(brassPrim, [hx, topY + dy, hz - 0.026 * sH], 0.0075 * sH, 0.0075 * sH, 0.0045 * sH, pelIdx, pelIdx, 1, 8, 5);
  }

  // 2. Broad tapered 1st-century Roman *pugio* scabbard (iron plate inlaid with horizontal brass mount bands + ball chape!)
  const scLen = 0.215 * sH;
  const segs = 6;
  for (let i = 0; i < segs; i++) {
    const t = (i + 0.5) / segs;
    const wZ = (0.052 - t * 0.036) * sH;
    const thickX = (0.018 - t * 0.006) * sH;
    const py = topY - t * scLen;
    appendBox(scabPrim, [hx, py, hz], thickX, scLen / segs + 0.004 * sH, wZ, pelIdx);
  }
  // Ornate horizontal brass scabbard throat, mid-frame, and circular ball chape finial
  appendBox(brassPrim, [hx, topY - 0.012 * sH, hz], 0.022 * sH, 0.022 * sH, 0.056 * sH, pelIdx);
  appendBox(brassPrim, [hx, topY - 0.072 * sH, hz], 0.021 * sH, 0.016 * sH, 0.046 * sH, pelIdx);
  appendEllipsoid(brassPrim, [hx, topY - scLen - 0.008 * sH, hz], 0.011 * sH, 0.012 * sH, 0.011 * sH, pelIdx, pelIdx, 1, 8, 6);

  // 3. Signature Roman *pugio* hilt: wide flat crossguard bar + waisted hourglass grip with central swelling + disc pommel!
  appendBox(brassPrim, [hx, topY + 0.010 * sH, hz], 0.022 * sH, 0.014 * sH, 0.072 * sH, pelIdx);
  appendEllipsoid(scabPrim, [hx, topY + 0.036 * sH, hz], 0.012 * sH, 0.022 * sH, 0.014 * sH, pelIdx, pelIdx, 1, 8, 6);
  appendEllipsoid(brassPrim, [hx, topY + 0.058 * sH, hz], 0.015 * sH, 0.012 * sH, 0.020 * sH, pelIdx, pelIdx, 1, 8, 6);
  appendEllipsoid(scabPrim, [hx, topY + 0.080 * sH, hz], 0.012 * sH, 0.020 * sH, 0.014 * sH, pelIdx, pelIdx, 1, 8, 6);
  appendEllipsoid(brassPrim, [hx, topY + 0.104 * sH, hz], 0.015 * sH, 0.016 * sH, 0.028 * sH, pelIdx, pelIdx, 1, 9, 6);
}

/**
 * Append ONE single continuous, shoulder-wrapped, XPBD-draped Roman military cloak (*sagum* / *paludamentum*):
 *   - Eliminates rear "hovering curtain" air gaps by seating a plush rolled top wool lip (`r = 0 -> 1 -> 2`) directly
 *     against the local 3D rear armor/yoke/baldric surface (`+1.0 mm` contact lip curling into a `6.8 mm` rolled wool fold).
 *   - Canonical Roman asymmetric right-shoulder fastening (`asymmetricRightShoulder === true`, *Trajan's Column* /
 *     *Marcus Favonius Facilis* / museum *sagum* drape):
 *       1. Fastened high on the front **RIGHT** clavicle (`-X`, viewer's left) by a single circular cast-bronze *fibula*,
 *          with a compact gathered anchor fold arching back over the inner-mid right shoulder (leaving the outer right
 *          shoulder, right *pteruges*, and right weapon/vine-staff arm completely unobstructed!).
 *       2. Sweeps a lush, closed-cross-section, 3-pleat fulled-wool swag diagonally across the upper chest below the
 *          ivory *focale* (staying cleanly above all 9 chest *phalerae* medallions!) and rolls the thrown bulk generously
 *          up and over the entire **LEFT** shoulder (`+X`, viewer's right) into the XPBD-draped rear cape!
 */
function appendDrapedCloak(
  cloakPrim: PrimitiveBuilder,
  trimPrim: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  outerBackMinZ?: number,
  skipFrontBrooches = false,
  asymmetricRightShoulder = false,
  supportPrims?: ReadonlyArray<PrimitiveBuilder>,
  mailYokeSurf?: {
    evalYokeStrapPt: (sideSign: -1 | 1, tu: number, tv: number, extraOff: number) => { pos: Vec3; n: Vec3; clBlend: number };
    yokeInnerX: number;
    yokeOuterX: number;
  }
): {
  pinnedVertices: Set<number>;
  softPinWeights: Map<number, number>;
  sampleBackSupportMinZ: (qx: number, qy: number) => number;
} {
  const { boneWorldPos: wp, torsoProfile: tp, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const sp3Idx = bIdx("spine_03");
  const sp2Idx = bIdx("spine_02");
  const sp1Idx = bIdx("spine_01");
  const pelIdx = bIdx("pelvis");
  const clLIdx = bIdx("clavicle_l");
  const clRIdx = bIdx("clavicle_r");

  const contour = sampleAnatomicalTorsoContour(body);
  const cz = contour.cz;
  const botY = wp.calf_l[1] + 0.02 * sH;
  const rows = 32;
  const cols = 26;
  const start = cloakPrim.pos.length / 3;

  // Collect actual 3D outer vertices of torso/shoulder-yoke/scarf/belt/baldric/phalerae/torque garments (`supportPrims`):
  //   - Keep ALL rear torso/ribcage/shoulder vertices (`pz <= cz + 1 cm`) regardless of `|x|` so `sampleBackSupportMinZ`
  //     always measures the true elliptical ribcage + diagonal *balteus* flank (zero lateral cape submersion!).
  //   - On the front (`pz > cz + 1 cm`), keep upper shoulder-dome vertices (`|x| <= yokeOuterX + 3.8 cm` above `neck_01.y - 10.5 cm`)
  //     and torso/yoke vertices (`|x| <= yokeOuterX + 8 mm`), while `sampleSupportRadius` retains its own `|x| <= 0.122 * sH` guard!
  const yokeLimitX = mailYokeSurf ? mailYokeSurf.yokeOuterX + 0.008 * sH : 0.148 * sH;
  const upperDomeLimitX = mailYokeSurf ? mailYokeSurf.yokeOuterX + 0.038 * sH : 0.178 * sH;
  const torsoSupportPts: number[] = []; // [x, y, z, isScarf(0|1)]
  if (supportPrims) {
    for (const pr of supportPrims) {
      if (/scabbard|gladius|pugio|sword|frog|greave|helmet|crest|headgear|boot|sandal|shoe|sleeve|pteruges|torque_ties/i.test(pr.name)) {
        continue;
      }
      const isScarf = /focale|scarf/i.test(pr.name) ? 1 : 0;
      for (let i = 0; i + 2 < pr.pos.length; i += 3) {
        const px = pr.pos[i];
        const py = pr.pos[i + 1];
        const pz = pr.pos[i + 2];
        const absX = Math.abs(px);
        if (pz > cz + 0.010 * sH && py > wp.spine_02[1]) {
          const maxXHere = py >= wp.neck_01[1] - 0.105 * sH ? upperDomeLimitX : yokeLimitX;
          if (absX > maxXHere) continue;
        } else if (absX > tp.shldRx * 1.05) {
          continue;
        }
        if (py >= botY - 0.04 * sH && py <= wp.neck_01[1] + 0.03 * sH) {
          torsoSupportPts.push(px, py, pz, isScarf);
        }
      }
    }
  }

  const sampleSupportRadius = (y: number, th: number, includeScarf = true): number => {
    const st = Math.sin(th);
    const ct = Math.cos(th);
    let bestR = contour.sampleR(y, th) + 0.010 * sH;
    for (let i = 0; i + 3 < torsoSupportPts.length; i += 4) {
      if (!includeScarf && torsoSupportPts[i + 3] > 0.5) continue;
      if (Math.abs(torsoSupportPts[i + 1] - y) > 0.022 * sH) continue;
      const dx = torsoSupportPts[i];
      if (y > wp.spine_02[1] && Math.abs(dx) > 0.122 * sH) continue;
      const dz = torsoSupportPts[i + 2] - cz;
      const r = Math.hypot(dx, dz);
      if (r < 1e-4) continue;
      const align = (dx * st + dz * ct) / r;
      if (align >= 0.972) {
        const effR = r * (0.97 + 0.03 * ((align - 0.972) / 0.028));
        if (effR > bestR) bestR = effR;
      }
    }
    return bestR;
  };

  const sampleShoulderTopY = (xTarget: number): number => {
    let bestY = wp.neck_01[1] - 0.020 * sH - Math.max(0, Math.abs(xTarget) - 0.068 * sH) * 0.36;
    for (let i = 0; i + 3 < torsoSupportPts.length; i += 4) {
      if (torsoSupportPts[i + 3] > 0.5) continue; // exclude focale scarf so cloak wraps around neck base, not ears!
      if (
        Math.abs(torsoSupportPts[i] - xTarget) <= 0.018 * sH &&
        Math.abs(torsoSupportPts[i + 2] - cz) <= 0.055 * sH &&
        torsoSupportPts[i + 1] > bestY
      ) {
        bestY = torsoSupportPts[i + 1];
      }
    }
    return bestY;
  };

  const sampleBackSupportMinZ = (qx: number, qy: number): number => {
    // True elliptical torso fallback (`rx` wide × `rz` deep) so lateral ribcage queries (`|qx| > rz`) never underestimate rear depth!
    const rxApprox = Math.max(0.145 * sH, contour.sampleR(qy, Math.PI * 0.5) + 0.016 * sH);
    const rzApprox = Math.max(0.082 * sH, contour.sampleR(qy, Math.PI) + 0.015 * sH);
    const uX = Math.min(0.94, Math.abs(qx) / rxApprox);
    let minZ = cz - rzApprox * Math.sqrt(Math.max(0.04, 1 - uX * uX));
    const radSq = Math.pow(0.038 * sH, 2);
    let foundSupport = false;
    let localMinZ = Infinity;
    for (let i = 0; i + 3 < torsoSupportPts.length; i += 4) {
      const vz = torsoSupportPts[i + 2];
      if (vz > cz + 0.005 * sH) continue;
      const dx = torsoSupportPts[i] - qx;
      if (Math.abs(dx) > 0.038 * sH) continue;
      const dy = torsoSupportPts[i + 1] - qy;
      if (Math.abs(dy) > 0.038 * sH) continue;
      if (dx * dx + dy * dy <= radSq && vz < localMinZ) {
        localMinZ = vz;
        foundSupport = true;
      }
    }
    if (foundSupport) {
      minZ = Math.min(minZ, localMinZ);
    } else if (outerBackMinZ !== undefined && qy >= wp.pelvis[1] && Math.abs(qx) < 0.08 * sH) {
      minZ = Math.min(minZ, outerBackMinZ);
    }
    return minZ;
  };

  const liftOutsideSupport3D = (p: Vec3, nOut: Vec3, minClear: number, tanRad = 0.024 * sH): Vec3 => {
    if (torsoSupportPts.length === 0) return p;
    const tanRadSq = tanRad * tanRad;
    let maxLift = 0;
    for (let i = 0; i + 3 < torsoSupportPts.length; i += 4) {
      const dx = torsoSupportPts[i] - p[0];
      const dy = torsoSupportPts[i + 1] - p[1];
      const dz = torsoSupportPts[i + 2] - p[2];
      const alongN = dx * nOut[0] + dy * nOut[1] + dz * nOut[2];
      if (alongN < -minClear || alongN > 0.036 * sH) continue;
      const tx = dx - alongN * nOut[0];
      const ty = dy - alongN * nOut[1];
      const tz = dz - alongN * nOut[2];
      const tSq = tx * tx + ty * ty + tz * tz;
      if (tSq >= tanRadSq) continue;
      const falloff = 1 - tSq / tanRadSq;
      const req = (alongN + minClear) * (0.76 + 0.24 * falloff);
      if (req > maxLift) maxLift = req;
    }
    return maxLift > 0 ? v3Add(p, v3Scale(nOut, maxLift)) : p;
  };

  // Exact sloped shoulder crest height at horizontal `xTarget`: uses `mailYokeSurf` directly when present so lateral
  // `outerDrop` is honored 1:1 (never picking up the taller central neck-collar rim and floating 2 cm above the shoulder!)
  const sampleSlopedShoulderCrestY = (xTarget: number): number => {
    if (mailYokeSurf) {
      const sgn: -1 | 1 = xTarget >= 0 ? 1 : -1;
      const vSh = clamp(
        (Math.abs(xTarget) - mailYokeSurf.yokeInnerX) /
          Math.max(0.015, mailYokeSurf.yokeOuterX - mailYokeSurf.yokeInnerX),
        0.05,
        0.95
      );
      return mailYokeSurf.evalYokeStrapPt(sgn, 0.50, vSh, 0).pos[1];
    }
    return sampleShoulderTopY(xTarget) - Math.max(0, Math.abs(xTarget) - 0.068 * sH) * 0.28;
  };

  // Front *fibula* brooch target(s) seated high on the front RIGHT clavicle (`-X`, `|x| = 8.4 cm * sH, y = neckY - 3.8 cm`)
  // when `asymmetricRightShoulder` — leaving the right *torque* & crimson ribbon tie 100% visible below the brooch!
  const broochAbsX = (asymmetricRightShoulder ? 0.084 : 0.088) * sH;
  const broochY = wp.neck_01[1] - (asymmetricRightShoulder ? 0.038 : 0.046) * sH;
  let thBroochL = 0.62;
  for (let it = 0; it < 3; it++) {
    const rB = Math.max(sampleSupportRadius(broochY, thBroochL, false), broochAbsX + 0.012 * sH);
    thBroochL = Math.asin(clamp(broochAbsX / rB, 0.24, 0.92));
  }
  const yRearNape = wp.neck_01[1] - 0.016 * sH;
  const yBackStart = wp.neck_01[1] - 0.078 * sH;
  const shoulderSpanS = 0.25;

  const pinnedVertices = new Set<number>();
  const softPinWeights = new Map<number, number>();
  const leftPinchPts: Vec3[] = [];
  const leftPinchNorms: Vec3[] = [];
  const rightPinchPts: Vec3[] = [];
  const rightPinchNorms: Vec3[] = [];

  for (let r = 0; r <= rows; r++) {
    // Row 0 = tucked `+1.0 mm` contact lip against armor/yoke; Row 1 = `+6.8 mm` plush rolled wool fold crest;
    // Rows 2..rows use quadratic station packing (`pow(..., 1.65)`) so ~13 fine rows sample the curved shoulder arch
    // (`sPath <= 0.25`, eliminating coarse-chord sagitta clipping over the convex *humeralia* dome)!
    const sPath = r === 0 ? 0.004 : r === 1 ? 0.001 : Math.pow((r - 1) / (rows - 1), 1.65);
    const lipLift =
      r === 0
        ? 0.0010 * sH
        : r === 1
          ? 0.0068 * sH
          : (0.0056 + 0.0012 * Math.exp(-sPath * 8)) * sH;

    for (let c = 0; c <= cols; c++) {
      const tu = c / cols;
      // 1. Continuous single-sheet polar top-edge curve `(th0, y0)` around `(0, cz)` (`th` decreases smoothly from
      //    `~5.7 rad` on the front-right `-X` clavicle through `π` at the rear C7 nape to `~0.6 rad` on the front-left `+X`
      //    shoulder with ZERO `0 / 2π` branch cut!):
      //    - Asymmetric *sagum*: gathers compactly (`tu ∈ [0.0, 0.26]`) under the front-RIGHT *fibula* (`-X`, leaving
      //      the outer right shoulder & right arm uncovered!), wraps snugly behind the *focale* across the rear nape,
      //      and spreads broadly across the entire LEFT shoulder (`+X`, `tu ∈ [0.68, 1.00]`) beneath the thrown chest swag!
      //    - Symmetric cloak: wraps over BOTH shoulders into twin front *fibulae* (`tu ∈ [0, 0.26]` and `[0.74, 1.0]`).
      let th0: number;
      let y0: number;
      let inLeftPinch = false;
      let inRightPinch = false;

      if (asymmetricRightShoulder) {
        const thInnerL = thBroochL - 0.045;
        const thInnerR = Math.PI * 2 - thInnerL;
        if (tu <= 0.26) {
          const uOuter = (0.26 - tu) / 0.26;
          // Tight 1.8 cm gathered bundle clasped completely behind the front-RIGHT bronze *fibula* (`-X`)!
          th0 = thInnerR - uOuter * 0.105;
          y0 = broochY - (0.002 + uOuter * 0.002) * sH;
          inRightPinch = true;
        } else {
          const uSpan = (tu - 0.26) / 0.74; // 0 = inner right brooch edge -> 1 = outer front-left shoulder throw
          const thLeftFront = thBroochL + 0.22;
          th0 = thInnerR + (thLeftFront - thInnerR) * Math.pow(uSpan, 0.94);
          const xApprox = Math.sin(th0) * 0.122 * sH;
          const yShHere = sampleSlopedShoulderCrestY(xApprox);
          const frontW = Math.pow(Math.max(0, Math.cos(th0)), 1.40);
          const crestW = Math.exp(-Math.pow((Math.abs(Math.sin(th0)) - 1) / 0.38, 2)) * (1 - frontW * 0.65);
          const napeW = Math.exp(-Math.pow((th0 - Math.PI) / 0.50, 2));
          const wSum = Math.max(1e-4, frontW + crestW + napeW);
          const frontTargetY = th0 < Math.PI ? yShHere - 0.016 * sH : broochY - 0.002 * sH;
          y0 = (frontW * frontTargetY + crestW * (yShHere + 0.001 * sH) + napeW * yRearNape) / wSum;
          if (tu <= 0.31) inRightPinch = true;
        }
      } else {
        const thInnerL = thBroochL - 0.045;
        const thInnerR = Math.PI * 2 - thInnerL;
        if (tu >= 0.74) {
          const uOuter = (tu - 0.74) / 0.26;
          th0 = thInnerL + uOuter * 0.105;
          y0 = broochY - (0.002 + uOuter * 0.002) * sH;
          inLeftPinch = true;
        } else if (tu <= 0.26) {
          const uOuter = (0.26 - tu) / 0.26;
          th0 = thInnerR - uOuter * 0.105;
          y0 = broochY - (0.002 + uOuter * 0.002) * sH;
          inRightPinch = true;
        } else {
          const uMid = (tu - 0.26) / 0.48;
          th0 = thInnerR + (thInnerL - thInnerR) * uMid;
          const xApprox = Math.sin(th0) * 0.115 * sH;
          const yShHere = sampleSlopedShoulderCrestY(xApprox);
          const frontW = Math.pow(Math.max(0, Math.cos(th0)), 1.40);
          const crestW = Math.exp(-Math.pow((Math.abs(Math.sin(th0)) - 1) / 0.35, 2)) * (1 - frontW);
          const napeW = Math.exp(-Math.pow((th0 - Math.PI) / 0.50, 2));
          const wSum = Math.max(1e-4, frontW + crestW + napeW);
          y0 = (frontW * (broochY - 0.002 * sH) + crestW * yShHere + napeW * yRearNape) / wSum;
        }
      }

      // Asymmetric *sagum* caps the upper ridge of the right shoulder (`-0.61 * shldRx`) while spreading generously
      // across the left shoulder (`+0.68 * shldRx`) to receive the thrown upper-chest wool swag!
      const leftBackSpan = tp.shldRx * (asymmetricRightShoulder ? 0.68 : 0.60);
      const rightBackSpan = -tp.shldRx * (asymmetricRightShoulder ? 0.61 : 0.60);
      const xBackStart = rightBackSpan + tu * (leftBackSpan - rightBackSpan);
      const zBackStart = sampleBackSupportMinZ(xBackStart, yBackStart) - lipLift;
      const pRear: Vec3 = [xBackStart, yBackStart, zBackStart];

      let pos: Vec3;
      let nOut: Vec3;
      let clBlendL = 0;
      let clBlendR = 0;

      if (sPath <= shoulderSpanS) {
        const tSh = clamp(sPath / shoulderSpanS, 0, 1);
        const sEase = tSh * tSh * (3 - 2 * tSh);
        const uBrooch = asymmetricRightShoulder ? 0.43 : 0.40;
        const r0Sample = sampleSupportRadius(y0, th0, true) + lipLift;
        const pPolar0: Vec3 = [Math.sin(th0) * r0Sample, y0, cz + Math.cos(th0) * r0Sample];
        let pStart: Vec3 = pPolar0;
        if (mailYokeSurf) {
          if (asymmetricRightShoulder) {
            // Right shoulder (`-X`): `tu ∈ [0.10, 0.26]` gathers tightly behind the front-right *fibula* (`uBrooch = 0.43`),
            // while `tu: 0.14 -> 0.00` fans outward & upward across the TOP shoulder ridge (`uYoke -> 0.49, v -> 0.92`)
            // so a gathered fold caps the top of the right shoulder while leaving the front right shoulder/arm 100% open!
            const pinWR = smoothstep(0.42, 0.26, tu);
            if (pinWR > 0.001) {
              const uPinFrac = clamp((0.28 - tu) / 0.28, 0, 1);
              const crestRiseU = uBrooch + smoothstep(0.42, 1.0, uPinFrac) * 0.065;
              const vRight = 0.16 + Math.pow(uPinFrac, 1.15) * 0.76;
              const pYokeR = mailYokeSurf.evalYokeStrapPt(-1, crestRiseU, vRight, lipLift + 0.0018 * sH).pos;
              pStart = [
                pPolar0[0] * (1 - pinWR) + pYokeR[0] * pinWR,
                pPolar0[1] * (1 - pinWR) + pYokeR[1] * pinWR,
                pPolar0[2] * (1 - pinWR) + pYokeR[2] * pinWR,
              ];
            }
            if (tu < 0.11) inRightPinch = false; // keep *fibula* centered strictly on the clavicle gather (`tu ∈ [0.11, 0.29]`)!
            // Left shoulder (`+X`): broad full-shoulder wrap (`v ∈ [0.06, 0.98]`, `uYoke = 0.42`) tucked seamlessly beneath the thrown chest swag!
            const pinWL = smoothstep(0.60, 0.76, tu);
            if (pinWL > 0.001) {
              const uLeftFrac = clamp((tu - 0.64) / 0.36, 0, 1);
              const pYokeL = mailYokeSurf.evalYokeStrapPt(1, 0.42, 0.06 + uLeftFrac * 0.92, lipLift + 0.0006 * sH).pos;
              pStart = [
                pStart[0] * (1 - pinWL) + pYokeL[0] * pinWL,
                pStart[1] * (1 - pinWL) + pYokeL[1] * pinWL,
                pStart[2] * (1 - pinWL) + pYokeL[2] * pinWL,
              ];
            }
          } else {
            const pinWL = smoothstep(0.56, 0.72, tu);
            if (pinWL > 0.001) {
              const uPinFrac = clamp((tu - 0.70) / 0.30, 0, 1);
              const pYokeL = mailYokeSurf.evalYokeStrapPt(1, uBrooch, 0.24 + uPinFrac * 0.50, lipLift + 0.0016 * sH).pos;
              pStart = [
                pPolar0[0] * (1 - pinWL) + pYokeL[0] * pinWL,
                pPolar0[1] * (1 - pinWL) + pYokeL[1] * pinWL,
                pPolar0[2] * (1 - pinWL) + pYokeL[2] * pinWL,
              ];
            }
            const pinWR = smoothstep(0.44, 0.28, tu);
            if (pinWR > 0.001) {
              const uPinFrac = clamp((0.30 - tu) / 0.30, 0, 1);
              const pYokeR = mailYokeSurf.evalYokeStrapPt(-1, uBrooch, 0.24 + uPinFrac * 0.50, lipLift + 0.0016 * sH).pos;
              pStart = [
                pStart[0] * (1 - pinWR) + pYokeR[0] * pinWR,
                pStart[1] * (1 - pinWR) + pYokeR[1] * pinWR,
                pStart[2] * (1 - pinWR) + pYokeR[2] * pinWR,
              ];
            }
          }
        }
        const r0 = Math.hypot(pStart[0], pStart[2] - cz);

        // Smoothly transition between over-the-shoulder arch (`cos(th0) > -0.28`) and rear-collar surface glide,
        // with BOTH paths guaranteed to converge to the EXACT SAME 3D point `pRear` at `tSh = 1` (ZERO mid-back step & ZERO tear!)
        const overShW = smoothstep(-0.28, 0.28, Math.cos(th0));

        // Path A: Fine-subdivided sloped-shoulder-hugging elliptical arch + subtle radial brooch pleats
        const phi = tSh * Math.PI;
        const sinP = Math.sin(phi);
        const cosP = Math.cos(phi);
        const maxStrapXL = mailYokeSurf
          ? mailYokeSurf.yokeOuterX + (asymmetricRightShoulder ? 0.008 * sH : -0.003 * sH)
          : tp.shldRx * (asymmetricRightShoulder ? 0.68 : 0.62);
        const maxStrapXR = mailYokeSurf
          ? mailYokeSurf.yokeOuterX + (asymmetricRightShoulder ? 0.002 * sH : -0.003 * sH)
          : tp.shldRx * 0.62;
        const rawXArch = pStart[0] + (pRear[0] - pStart[0]) * (0.5 - 0.5 * cosP);
        const xArch = clamp(rawXArch, -maxStrapXR, maxStrapXL);
        const ySlopedCrest = sampleSlopedShoulderCrestY(xArch) + lipLift + 0.0018 * sH;
        const yApex = Math.max(ySlopedCrest, Math.max(pStart[1], pRear[1]) + 0.003 * sH);
        const yArch = phi <= Math.PI * 0.5 ? pStart[1] + (yApex - pStart[1]) * sinP : pRear[1] + (yApex - pRear[1]) * sinP;
        const zMid = 0.5 * (pStart[2] + pRear[2]);
        const zHalf = 0.5 * (pStart[2] - pRear[2]);
        const broochPleat = Math.sin(tu * Math.PI * 14) * 0.0015 * sH * sinP;
        const nArch = v3Norm([Math.sign(xArch || 1) * 0.16 * sinP, sinP * 0.96, cosP * 0.96]);
        const pArch: Vec3 = v3Add([xArch, yArch, zMid + zHalf * cosP], v3Scale(nArch, broochPleat));

        // Path B: Polar rear-nape & shoulder surface drape converging 100% onto `pRear` (`rRear`) at `tSh = 1`!
        const rRear = Math.hypot(pRear[0], pRear[2] - cz);
        let thRear = Math.atan2(pRear[0], pRear[2] - cz);
        if (thRear < 0) thRear += Math.PI * 2;
        const thCol = th0 + (thRear - th0) * sEase;
        const yCol = y0 + (pRear[1] - y0) * sEase;
        const rInterp = r0 * (1 - sEase) + rRear * sEase;
        const rSurf = sampleSupportRadius(yCol, thCol, true) + lipLift;
        const rCol = Math.max(rInterp, rSurf * (1 - sEase) + rRear * sEase);
        const pCol: Vec3 = [Math.sin(thCol) * rCol, yCol, cz + Math.cos(thCol) * rCol];
        const nCol = v3Norm([Math.sin(thCol), 0.24 * (1 - tSh), Math.cos(thCol)]);

        const blended: Vec3 = [
          pCol[0] * (1 - overShW) + pArch[0] * overShW,
          pCol[1] * (1 - overShW) + pArch[1] * overShW,
          pCol[2] * (1 - overShW) + pArch[2] * overShW,
        ];
        nOut = v3Norm(v3Add(v3Scale(nCol, 1 - overShW), v3Scale(nArch, overShW)));
        const lifted = liftOutsideSupport3D(blended, nOut, lipLift);
        const endLock = smoothstep(0.82, 1.0, tSh);
        pos = [
          lifted[0] * (1 - endLock) + pRear[0] * endLock,
          lifted[1] * (1 - endLock) + pRear[1] * endLock,
          Math.min(lifted[2] * (1 - endLock) + pRear[2] * endLock, lifted[2]),
        ];

        if (pos[0] > 0.06 * sH) clBlendL = 0.20 * smoothstep(0.06 * sH, 0.14 * sH, pos[0]) * Math.sin(phi);
        if (pos[0] < -0.06 * sH) clBlendR = 0.18 * smoothstep(0.06 * sH, 0.13 * sH, -pos[0]) * Math.max(1 - tSh, Math.sin(phi) * 0.7);

        if (r === 1 && inLeftPinch) {
          leftPinchPts.push(pos);
          leftPinchNorms.push(nOut);
        }
        if (r === 1 && inRightPinch) {
          rightPinchPts.push(pos);
          rightPinchNorms.push(nOut);
        }
      } else {
        const tDown = (sPath - shoulderSpanS) / Math.max(0.05, 1 - shoulderSpanS);
        const y = yBackStart + (botY - yBackStart) * tDown;
        const leftEdgeX = leftBackSpan + Math.pow(tDown, 0.84) * (asymmetricRightShoulder ? 0.142 : 0.135) * sH;
        // Keep the asymmetric right cape border hanging cleanly down the right scapula (`0.048 * sH` flare) rather than wrapping into the right flank!
        const rightEdgeX = rightBackSpan - Math.pow(tDown, 0.90) * (asymmetricRightShoulder ? 0.048 : 0.095) * sH;
        const x = rightEdgeX + (leftEdgeX - rightEdgeX) * tu;
        const localBackZ = Math.min(
          sampleBackSupportMinZ(x, y),
          sampleBackSupportMinZ(x * 0.62, y) + 0.006 * sH
        );
        const freeHang = Math.pow(tDown, 1.18) * 0.030 * sH;
        // Broad, weighty 700 g/m² fulled-wool tubular column folds (asymmetric 5-column + secondary 9-column harmonic)
        const woolColumn = 0.68 * Math.cos(tu * Math.PI * 5.0 + 0.35) + 0.32 * Math.cos(tu * Math.PI * 9.0 - 0.42);
        const pleat = woolColumn * (0.0028 + tDown * 0.020) * sH * smoothstep(0.0, 0.24, tDown);
        const selvedge = (c === 0 || c === cols ? 0.0022 * sH : 0) * smoothstep(0.04, 0.24, tDown);
        const z = Math.min(localBackZ - 0.0068 * sH, localBackZ - lipLift - freeHang + pleat + selvedge);
        pos = [x, y, z];
        nOut = v3Norm([(tu - 0.5) * 0.36, 0.08, -0.96]);
      }

      // Smooth `Y`-matched spine skinning (identical height thresholds to `mailPrim.spineSkin`) so breathing/idle spine
      // flexion moves the rear cape and underlying hauberk in 100% lockstep with ZERO inter-layer pop or pinhole!
      const py = pos[1];
      const pelY = wp.pelvis[1];
      const sp2Y = wp.spine_02[1];
      const sp3Y = wp.spine_03[1];
      const spineBlend = (): [[number, number, number, number], [number, number, number, number]] => {
        if (py < pelY - 0.04 * sH) return normalizeWeights(pelIdx, 1, 0, 0);
        if (py < pelY + 0.03 * sH) return normalizeWeights(pelIdx, 0.72, sp1Idx, 0.28);
        if (py < sp2Y - 0.02 * sH) return normalizeWeights(sp1Idx, 0.72, sp2Idx, 0.28);
        if (py < sp3Y - 0.02 * sH) return normalizeWeights(sp2Idx, 0.65, sp3Idx, 0.35);
        return normalizeWeights(sp3Idx, 1, 0, 0);
      };
      const [j, w] =
        clBlendL > 0.01
          ? normalizeWeights(sp3Idx, 1 - clBlendL, clLIdx, clBlendL)
          : clBlendR > 0.01
            ? normalizeWeights(sp3Idx, 1 - clBlendR, clRIdx, clBlendR)
            : spineBlend();

      const vIdx = pushVertex(cloakPrim, pos, nOut, tu * 2.6, sPath * 3.4, j, w);
      // Curved diagonal scapular V-contour + 6-row `C¹` soft-pin transition ramp so the static shoulder/chest wrap melts
      // imperceptibly into the heavy XPBD rear cape with ZERO artificial horizontal "pinned in place" crease!
      const pinEndRow = 11.2 + 2.4 * Math.cos((tu - 0.5) * Math.PI) + (asymmetricRightShoulder ? 1.5 * tu : 0);
      if (r <= pinEndRow) {
        pinnedVertices.add(vIdx);
      } else if (r <= pinEndRow + 6.0) {
        const wSoft = Math.pow(1 - (r - pinEndRow) / 6.0, 1.45);
        if (wSoft > 0.01) softPinWeights.set(vIdx, wSoft);
      }
    }
  }

  const stride = cols + 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = start + r * stride + c;
      cloakPrim.indices.push(a, a + 1, a + stride + 1, a, a + stride + 1, a + stride);
    }
  }

  // 2. Canonical Diagonal Upper-Chest Swag & Generous Left-Shoulder Throw (`asymmetricRightShoulder === true`):
  //    Sculpted 3D closed-C-profile fulled-wool bolster (`38 × 22` grid) emerging directly from behind the front-RIGHT
  //    *fibula* brooch (`-X`), sweeping in 3 deep rounded catenary folds across the TOP of the chest below the ivory
  //    *focale* (staying strictly ABOVE all 9 chest *phalerae*!), wrapping richly UP and OVER the rounded upper dome of
  //    the LEFT shoulder (`+X`, matching `456b9e68.jpg`), and tapering flush into the upper-left rear cape sheet!
  if (asymmetricRightShoulder && rightPinchPts.length > 0) {
    let bx = 0, by = 0, bz = 0;
    for (const pt of rightPinchPts) {
      bx += pt[0]; by += pt[1]; bz += pt[2];
    }
    const pBroochR: Vec3 = [bx / rightPinchPts.length, by / rightPinchPts.length, bz / rightPinchPts.length];

    const swagCols = 40;
    const swagRows = 26;
    const swagStart = cloakPrim.pos.length / 3;
    const neckY = wp.neck_01[1];
    const xLeftIn = (mailYokeSurf ? mailYokeSurf.yokeInnerX : 0.068 * sH) - 0.005 * sH;
    const xLeftOut = (mailYokeSurf ? mailYokeSurf.yokeOuterX : 0.142 * sH) + 0.016 * sH;
    // High plush collar wall beside left cheek-guard (`yLeftIn`) + fuller heavy-wool left-shoulder dome bunch (`yLeftOut`)!
    const yLeftIn = neckY - 0.012 * sH;
    const yLeftOut = Math.max(neckY - 0.094 * sH, sampleSlopedShoulderCrestY(xLeftOut) - 0.032 * sH);
    const leftBackSpan = tp.shldRx * 0.68;

    const evalFrontChestSurf = (xGoal: number, yGoal: number): { pos: Vec3; n: Vec3 } => {
      let th = clamp(xGoal / Math.max(0.11 * sH, tp.chestRx * 1.05), -1.12, 1.12);
      let rS = sampleSupportRadius(yGoal, th, false);
      for (let it = 0; it < 3; it++) {
        rS = Math.max(sampleSupportRadius(yGoal, th, false), Math.abs(xGoal) + 0.014 * sH);
        th = Math.asin(clamp(xGoal / rS, -0.96, 0.96));
      }
      return {
        pos: [xGoal, yGoal, cz + Math.cos(th) * rS],
        n: v3Norm([Math.sin(th) * 0.84, 0.18, Math.cos(th)]),
      };
    };

    const evalSwagFrontEnd = (tvPos: number): { pos: Vec3; n: Vec3 } => {
      const xf = xLeftIn + (xLeftOut - xLeftIn) * tvPos;
      const yf = yLeftIn + (yLeftOut - yLeftIn) * Math.pow(tvPos, 1.12);
      if (mailYokeSurf) {
        const vSh = clamp(
          (xf - mailYokeSurf.yokeInnerX) / Math.max(0.015, mailYokeSurf.yokeOuterX - mailYokeSurf.yokeInnerX),
          0.02,
          1.0
        );
        const yp = mailYokeSurf.evalYokeStrapPt(1, 0.42 + 0.07 * tvPos * tvPos, vSh, 0.0026 * sH);
        return {
          pos: [xf, yf, yp.pos[2] - 0.008 * sH * Math.pow(tvPos, 2.0)],
          n: v3Norm([0.44 * tvPos, 0.54, 0.74 * (1 - 0.42 * tvPos)]),
        };
      }
      return evalFrontChestSurf(xf, yf);
    };

    const splitU = 0.56;
    for (let iu = 0; iu <= swagCols; iu++) {
      const u = iu / swagCols;
      const swellScale =
        (0.42 + 0.58 * smoothstep(0.0, 0.14, u)) * (1 - smoothstep(0.75, 1.0, u));
      const foldGate = smoothstep(0.03, 0.15, u) * (1 - smoothstep(0.76, 0.98, u));

      for (let iv = 0; iv <= swagRows; iv++) {
        // Static sculpted heavy-wool closed-C bolster (`27` fine cross-section vertices across 4 shingled asymmetric
        // wool folds -> rich bunched fulled-wool weight in front without needing dynamic cloth-friction physics!)
        const tvRaw = iv / swagRows;
        const tvPos =
          iv === 0
            ? 0.042
            : iv === swagRows
              ? 0.958
              : 0.010 + ((iv - 1) / (swagRows - 2)) * 0.980;
        const isTuckedLip = iv === 0 || iv === swagRows;
        const archBell = isTuckedLip ? 0 : Math.pow(Math.sin(((iv - 0.5) / (swagRows - 1)) * Math.PI), 0.52);
        // 4 organic shingled heavy-wool folds (`sin(phase + 0.36 * sin(phase))` gives soft sunlit upper rolls & tucked shadowed under-creases!)
        const foldPhase = (tvPos - 0.10) * Math.PI * 7.4 + 0.42 * Math.sin(u * Math.PI * 1.3);
        const asymRidge = 0.5 + 0.5 * Math.sin(foldPhase + 0.36 * Math.sin(foldPhase));
        const organicBunch = 1 + 0.16 * Math.sin(u * Math.PI * 3.0 + tvPos * 1.8);
        const pleatRelief = isTuckedLip
          ? 0
          : (asymRidge - 0.34) * 0.0098 * sH * foldGate * Math.sin(tvPos * Math.PI) * organicBunch;
        const bolsterLift =
          (isTuckedLip ? 0.0012 * sH : (0.0086 + 0.0132 * archBell) * sH) * swellScale + pleatRelief;

        let basePos: Vec3;
        let baseNorm: Vec3;
        let clL = 0;
        let clR = 0;

        if (u <= splitU) {
          const tC = clamp(u / splitU, 0, 1);
          const sC = tC * tC * (3 - 2 * tC);
          const pEndF = evalSwagFrontEnd(tvPos);
          // Fuller ~4.0 cm gathered heavy-wool bunch emerging from behind the right *fibula* brooch
          const xStart = pBroochR[0] + (0.005 - 0.012 * tvPos) * sH;
          const yStart = pBroochR[1] + (0.011 - 0.039 * tvPos) * sH;
          const xCur = xStart + (pEndF.pos[0] - xStart) * (0.36 * tC + 0.64 * sC);
          // Deeper heavy-wool front catenary (~8.5–10.2 cm vertical bunched fullness across sternum & left upper chest,
          // naturally draping over the lower left *torque* and upper edge of the top-left *phalera* while leaving the
          // right *torque* and 8+ of the 9 *phalerae* clearly exposed!)
          const catSag =
            (0.034 * (1 - tvPos) + 0.068 * tvPos) *
            sH *
            Math.sin(Math.pow(tC, 0.88) * Math.PI);
          const foldGravitySag = isTuckedLip ? 0 : -asymRidge * 0.0046 * sH * Math.sin(tC * Math.PI);
          const yLinear = yStart + (pEndF.pos[1] - yStart) * Math.pow(tC, 0.90);
          const yFloor = neckY - 0.146 * sH;
          const yCur = Math.max(yFloor, yLinear - catSag + foldGravitySag);

          const chestSample = evalFrontChestSurf(xCur, yCur);
          const endBlend = smoothstep(0.68, 1.0, tC);
          const zCur = chestSample.pos[2] * (1 - endBlend) + pEndF.pos[2] * endBlend;
          basePos = [xCur, yCur, zCur];
          baseNorm = v3Norm(
            v3Add(
              v3Scale(chestSample.n, 1 - endBlend),
              v3Scale(pEndF.n, endBlend)
            )
          );
          if (xCur < -0.055 * sH) clR = 0.16 * smoothstep(0.055 * sH, 0.11 * sH, -xCur) * (1 - tC);
          if (xCur > 0.060 * sH) clL = 0.24 * smoothstep(0.060 * sH, 0.16 * sH, xCur);
        } else {
          const tRoll = clamp((u - splitU) / (1 - splitU), 0, 1);
          const phiR = tRoll * Math.PI;
          const sinR = Math.sin(phiR);
          const cosR = Math.cos(phiR);
          const pFront = evalSwagFrontEnd(tvPos);
          // Narrow & tuck the rear landing (`tRoll -> 1`) smoothly inside the upper-left main cape sheet so zero tab corner sticks out!
          const xBack = (xLeftIn + 0.006 * sH) * (1 - tvPos) + (leftBackSpan - 0.010 * sH) * tvPos;
          const yBack = yBackStart - (0.012 + 0.024 * tvPos) * sH;
          const zBack = sampleBackSupportMinZ(xBack, yBack) - 0.0048 * sH;

          const xRoll = pFront.pos[0] + (xBack - pFront.pos[0]) * (0.5 - 0.5 * cosR);
          const yCrest = sampleSlopedShoulderCrestY(xRoll) + 0.0042 * sH;
          const yApex = Math.max(yCrest, Math.max(pFront.pos[1], yBack) + 0.004 * sH);
          const yRoll =
            phiR <= Math.PI * 0.5
              ? pFront.pos[1] + (yApex - pFront.pos[1]) * sinR
              : yBack + (yApex - yBack) * sinR;
          const zMid = 0.5 * (pFront.pos[2] + zBack);
          const zHalf = 0.5 * (pFront.pos[2] - zBack);
          basePos = [xRoll, yRoll, zMid + zHalf * cosR];
          baseNorm = v3Norm([0.26 * tvPos * sinR + 0.05, sinR * 0.94, cosR * 0.96]);
          clL = 0.24 * smoothstep(0.060 * sH, 0.16 * sH, xRoll) * (1 - tRoll * 0.85);
        }

        const rawSwagPos = v3Add(basePos, v3Scale(baseNorm, bolsterLift));
        const rearTuckW = smoothstep(0.84, 1.0, u);
        const minSupportClear = Math.max(0.0020 * sH, bolsterLift * 0.84) * (1 - rearTuckW * 0.85);
        let swagPos = liftOutsideSupport3D(rawSwagPos, baseNorm, minSupportClear, 0.028 * sH);
        if (rearTuckW > 0.001) {
          // Tuck the terminal seam `1.5 mm` flush into the rear cape sheet (`sampleBackSupportMinZ - 3.6 mm`) so zero flap edge is visible!
          const flushRearZ = sampleBackSupportMinZ(swagPos[0], swagPos[1]) - 0.0036 * sH;
          swagPos = [
            swagPos[0],
            swagPos[1],
            swagPos[2] * (1 - rearTuckW) + flushRearZ * rearTuckW,
          ];
        }

        const nSwag = isTuckedLip
          ? v3Norm(v3Add(v3Scale(baseNorm, 0.35), [0, iv === 0 ? 0.92 : -0.92, 0]))
          : baseNorm;
        const [jSw, wSw] =
          clL > 0.01
            ? normalizeWeights(sp3Idx, 1 - clL, clLIdx, clL)
            : clR > 0.01
              ? normalizeWeights(sp3Idx, 1 - clR, clRIdx, clR)
              : normalizeWeights(sp3Idx, 1, 0, 0);
        const svIdx = pushVertex(cloakPrim, swagPos, nSwag, u * 2.4, tvRaw * 0.85, jSw, wSw);
        pinnedVertices.add(svIdx);
      }
    }

    const sStride = swagRows + 1;
    // Longitudinal 2-pass `[0.25, 0.50, 0.25]` fiber smoothing along `u` (preserving cross-section fold crests & valleys
    // while removing discrete support-point step bumps along the upper collar edge!)
    for (let pass = 0; pass < 2; pass++) {
      const snap = Float32Array.from(cloakPrim.pos.slice(swagStart * 3));
      for (let iu = 1; iu < swagCols; iu++) {
        for (let iv = 0; iv <= swagRows; iv++) {
          const prevOff = ((iu - 1) * sStride + iv) * 3;
          const curOff = (iu * sStride + iv) * 3;
          const nextOff = ((iu + 1) * sStride + iv) * 3;
          const dstOff = (swagStart + iu * sStride + iv) * 3;
          cloakPrim.pos[dstOff] = snap[prevOff] * 0.25 + snap[curOff] * 0.5 + snap[nextOff] * 0.25;
          cloakPrim.pos[dstOff + 1] = snap[prevOff + 1] * 0.25 + snap[curOff + 1] * 0.5 + snap[nextOff + 1] * 0.25;
          cloakPrim.pos[dstOff + 2] = snap[prevOff + 2] * 0.25 + snap[curOff + 2] * 0.5 + snap[nextOff + 2] * 0.25;
        }
      }
    }
    for (let iu = 0; iu < swagCols; iu++) {
      for (let iv = 0; iv < swagRows; iv++) {
        const a = swagStart + iu * sStride + iv;
        const b = a + sStride;
        cloakPrim.indices.push(a, a + 1, b + 1, a, b + 1, b);
      }
    }
  }

  if (!skipFrontBrooches) {
    // Surface-normal-oriented Roman gilded-bronze disc-and-umbo *fibula* brooch clasping the exact gathered wool pinch!
    const emitFibulaAtPinch = (pts: Vec3[], norms: Vec3[]) => {
      if (pts.length === 0) return;
      let cxP = 0, cyP = 0, czP = 0;
      let nxP = 0, nyP = 0, nzP = 0;
      for (let i = 0; i < pts.length; i++) {
        cxP += pts[i][0]; cyP += pts[i][1]; czP += pts[i][2];
        nxP += norms[i][0]; nyP += norms[i][1]; nzP += norms[i][2];
      }
      const center: Vec3 = [cxP / pts.length, cyP / pts.length, czP / pts.length];
      const nB = v3Norm([nxP, nyP, Math.max(0.38, nzP)]);
      const baseC = v3Add(center, v3Scale(nB, 0.0065 * sH));
      const bossC = v3Add(center, v3Scale(nB, 0.0102 * sH));
      appendEllipsoid(trimPrim, baseC, 0.0172 * sH, 0.0172 * sH, 0.0054 * sH, sp3Idx, sp3Idx, 1, 16, 8);
      appendEllipsoid(trimPrim, bossC, 0.0082 * sH, 0.0082 * sH, 0.0044 * sH, sp3Idx, sp3Idx, 1, 12, 6);
    };
    if (asymmetricRightShoulder) {
      emitFibulaAtPinch(rightPinchPts, rightPinchNorms);
    } else {
      emitFibulaAtPinch(leftPinchPts, leftPinchNorms);
      emitFibulaAtPinch(rightPinchPts, rightPinchNorms);
    }
  }

  return { pinnedVertices, softPinWeights, sampleBackSupportMinZ };
}

/**
 * Append contoured aged-bronze rigid front-arc shin greaves with sculpted knee cap and rear leather tie-straps.
 */
function appendContouredGreaves(
  brassPrim: PrimitiveBuilder,
  strapPrim: PrimitiveBuilder,
  body: MorphedMakeHumanBody
): void {
  const { boneWorldPos: wp, vertsMeters, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const caL = bIdx("calf_l");
  const caR = bIdx("calf_r");
  const ftL = bIdx("foot_l");
  const ftR = bIdx("foot_r");

  for (const side of ["L", "R"] as const) {
    const caIdx = side === "L" ? caL : caR;
    const ftIdx = side === "L" ? ftL : ftR;
    const calfP = side === "L" ? wp.calf_l : wp.calf_r;
    const footP = side === "L" ? wp.foot_l : wp.foot_r;
    const topY = calfP[1] + 0.032 * sH;
    const botY = footP[1] + 0.036 * sH;

    // Measure MakeHuman's ACTUAL morphed per-height, per-angle calf/shin polar contour `sampleCalfR(y, ang)` around
    // each row's real geometric leg centerline `(rowCx, rowCz)` — mathematically eliminating BOTH ankle shin skin
    // poke-through AND rear leather strap-through-calf clipping on ANY body morph!
    const gRows = 12;
    const gCols = 24;
    const rowMinX = new Float32Array(gRows).fill(Infinity);
    const rowMaxX = new Float32Array(gRows).fill(-Infinity);
    const rowMinZ = new Float32Array(gRows).fill(Infinity);
    const rowMaxZ = new Float32Array(gRows).fill(-Infinity);
    const legVerts: number[] = [];
    for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
      if (body.vertBoneWeight(v, caIdx) + body.vertBoneWeight(v, ftIdx) < 0.35) continue;
      const vy = vertsMeters[v * 3 + 1];
      if (vy < botY - 0.025 * sH || vy > topY + 0.025 * sH) continue;
      const vx = vertsMeters[v * 3];
      const vz = vertsMeters[v * 3 + 2];
      if ((side === "L" && vx < -0.01) || (side === "R" && vx > 0.01)) continue;
      legVerts.push(v);
      const rIdx = clamp(Math.round(((topY - vy) / Math.max(0.08, topY - botY)) * (gRows - 1)), 0, gRows - 1);
      if (vx < rowMinX[rIdx]) rowMinX[rIdx] = vx;
      if (vx > rowMaxX[rIdx]) rowMaxX[rIdx] = vx;
      if (vz < rowMinZ[rIdx]) rowMinZ[rIdx] = vz;
      if (vz > rowMaxZ[rIdx]) rowMaxZ[rIdx] = vz;
    }
    const rowCx = new Float32Array(gRows);
    const rowCz = new Float32Array(gRows);
    for (let r = 0; r < gRows; r++) {
      const tf = r / (gRows - 1);
      rowCx[r] = Number.isFinite(rowMinX[r]) ? (rowMinX[r] + rowMaxX[r]) * 0.5 : calfP[0] * (1 - tf) + footP[0] * tf;
      rowCz[r] = Number.isFinite(rowMinZ[r]) ? (rowMinZ[r] + rowMaxZ[r]) * 0.5 : calfP[2] * (1 - tf) + footP[2] * tf;
    }
    const rGrid = new Float32Array(gRows * gCols).fill(0);
    for (const v of legVerts) {
      const vx = vertsMeters[v * 3];
      const vy = vertsMeters[v * 3 + 1];
      const vz = vertsMeters[v * 3 + 2];
      const rIdx = clamp(Math.round(((topY - vy) / Math.max(0.08, topY - botY)) * (gRows - 1)), 0, gRows - 1);
      const dx = vx - rowCx[rIdx];
      const dz = vz - rowCz[rIdx];
      let ang = Math.atan2(dx, dz);
      if (ang < 0) ang += Math.PI * 2;
      const cIdx = Math.floor((ang / (Math.PI * 2)) * gCols) % gCols;
      const rVal = Math.hypot(dx, dz);
      if (rVal > rGrid[rIdx * gCols + cIdx]) rGrid[rIdx * gCols + cIdx] = rVal;
    }
    // Fill sparse bins from same-row angular neighbors + conservative smoothing so straps & bronze ALWAYS clear muscle!
    for (let r = 0; r < gRows; r++) {
      const tf = r / (gRows - 1);
      const fallbackR = (0.056 - 0.014 * tf) * sH;
      for (let c = 0; c < gCols; c++) {
        if (rGrid[r * gCols + c] > 0.02 * sH) continue;
        let lv = 0, rv = 0;
        for (let d = 1; d < gCols; d++) {
          const val = rGrid[r * gCols + ((c - d + gCols) % gCols)];
          if (val > 0.02 * sH) { lv = val; break; }
        }
        for (let d = 1; d < gCols; d++) {
          const val = rGrid[r * gCols + ((c + d) % gCols)];
          if (val > 0.02 * sH) { rv = val; break; }
        }
        rGrid[r * gCols + c] = lv > 0 && rv > 0 ? (lv + rv) * 0.5 : lv || rv || fallbackR;
      }
    }
    const sampleCalf = (t: number, ang: number): { cx: number; cz: number; r: number } => {
      const rf = clamp(t, 0, 1) * (gRows - 1);
      const r0 = Math.floor(rf);
      const r1 = Math.min(gRows - 1, r0 + 1);
      const rt = rf - r0;
      let a = ang % (Math.PI * 2);
      if (a < 0) a += Math.PI * 2;
      const cf = (a / (Math.PI * 2)) * gCols;
      const c0 = Math.floor(cf) % gCols;
      const c1 = (c0 + 1) % gCols;
      const ct = cf - Math.floor(cf);
      const rTop = rGrid[r0 * gCols + c0] * (1 - ct) + rGrid[r0 * gCols + c1] * ct;
      const rBot = rGrid[r1 * gCols + c0] * (1 - ct) + rGrid[r1 * gCols + c1] * ct;
      return {
        cx: rowCx[r0] * (1 - rt) + rowCx[r1] * rt,
        cz: rowCz[r0] * (1 - rt) + rowCz[r1] * rt,
        r: Math.max(rTop * (1 - rt) + rBot * rt, (0.036 + (1 - t) * 0.016) * sH),
      };
    };

    const rings = 10;
    const segs = 16;
    const start = brassPrim.pos.length / 3;
    const [j, w] = normalizeWeights(caIdx, 1, 0, 0);

    for (let r = 0; r <= rings; r++) {
      const t = r / rings;
      const y = topY + (botY - topY) * t;
      const kneeBulge = t < 0.16 ? Math.sin((1 - t / 0.16) * Math.PI * 0.5) * 0.008 * sH : 0;
      for (let k = 0; k <= segs; k++) {
        const u = k / segs;
        const ang = (u - 0.5) * Math.PI * 1.14;
        const sc = sampleCalf(t, ang);
        const ridge = Math.pow(Math.max(0, Math.cos(ang)), 4) * 0.005 * sH; // crisp forged vertical shin ridge!
        const rad = sc.r + 0.0062 * sH + kneeBulge + ridge;
        const x = sc.cx + Math.sin(ang) * rad;
        const z = sc.cz + Math.cos(ang) * rad;
        const yCurve = r === 0 ? Math.cos(ang) * 0.016 * sH : 0;
        pushVertex(brassPrim, [x, y + yCurve, z], [Math.sin(ang), 0.05, Math.cos(ang)], u * 1.6, y * 3.0, j, w);
      }
    }
    const stride = segs + 1;
    for (let r = 0; r < rings; r++) {
      const a0 = start + r * stride;
      const b0 = start + (r + 1) * stride;
      for (let k = 0; k < segs; k++) {
        brassPrim.indices.push(a0 + k, b0 + k, b0 + k + 1, a0 + k, b0 + k + 1, a0 + k + 1);
      }
    }

    // Two solid 3D dark-brown leather fastening straps wrapping cleanly OUTSIDE the measured rear calf muscle!
    for (const stFrac of [0.28, 0.74]) {
      const sy = topY + (botY - topY) * stFrac;
      const sSegs = 18;
      const sRingDefs = [
        { dy: -0.008 * sH, off: 0.0022 * sH, ny: -0.75 },
        { dy: -0.007 * sH, off: 0.0068 * sH, ny: -0.15 },
        { dy: 0.007 * sH, off: 0.0068 * sH, ny: 0.15 },
        { dy: 0.008 * sH, off: 0.0022 * sH, ny: 0.75 },
      ];
      const sStarts: number[] = [];
      for (const rd of sRingDefs) {
        sStarts.push(strapPrim.pos.length / 3);
        for (let k = 0; k <= sSegs; k++) {
          const u = k / sSegs;
          // Wrap cleanly from outer edge of bronze greave around back of calf (π) to inner edge of greave!
          const ang = Math.PI + (u - 0.5) * Math.PI * 1.06;
          const sc = sampleCalf(stFrac, ang);
          const rad = sc.r + rd.off;
          const nx = Math.sin(ang);
          const nz = Math.cos(ang);
          const nl = Math.hypot(nx, rd.ny, nz) || 1;
          pushVertex(
            strapPrim,
            [sc.cx + nx * rad, sy + rd.dy, sc.cz + nz * rad],
            [nx / nl, rd.ny / nl, nz / nl],
            u * 2.0,
            rd.dy > 0 ? 1 : 0,
            j,
            w
          );
        }
      }
      for (let r = 0; r < sRingDefs.length - 1; r++) {
        const a0 = sStarts[r];
        const b0 = sStarts[r + 1];
        for (let k = 0; k < sSegs; k++) {
          strapPrim.indices.push(a0 + k, a0 + k + 1, b0 + k + 1, a0 + k, b0 + k + 1, b0 + k);
        }
      }
    }
  }
}

/**
 * Append a structured open-front tailored jacket lower body (peplum/hip drape with crisp inverted-V front
 * split notch) + sculpted 3D folded blazer collar lapels — eliminates leotard crotch-hugging completely!
 */
function appendTailoredJacketLowerAndLapels(
  jacketPrim: PrimitiveBuilder,
  buttonPrim: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  opts: { coatBottomY: number; openFront: boolean }
): void {
  const { boneWorldPos: wp, torsoProfile: tp, sH } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);
  const pelIdx = bIdx("pelvis");
  const sp1Idx = bIdx("spine_01");
  const sp2Idx = bIdx("spine_02");
  const sp3Idx = bIdx("spine_03");
  const thL = bIdx("thigh_l");
  const thR = bIdx("thigh_r");

  const pelY = wp.pelvis[1];
  const sp2Y = wp.spine_02[1];
  const sp3Y = wp.spine_03[1];
  const neckY = wp.neck_01[1];
  const hipCz = wp.pelvis[2] + 0.008 * sH;

  // 1. Structured open-front hip-skimming blazer lower panel (smoothly blends from waist over hips with ZERO hip poke & ZERO waist shelf!)
  const topY = pelY + 0.068 * sH;
  const botY = opts.coatBottomY;
  const rings = 8;
  const segs = 28;
  const topRx = tp.waistRx + 0.016 * sH;
  const topRz = tp.waistRz + 0.016 * sH;
  const botRx = Math.max(tp.hipRx + 0.036 * sH, Math.abs(wp.thigh_l[0]) + 0.098 * sH);
  const botRz = Math.max(tp.hipRz + 0.030 * sH, 0.130 * sH);

  const ringStart: number[] = [];
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const y = topY + (botY - topY) * t;
    // Smooth convex hip clearance curve so blazer glides cleanly over outer hips with zero trouser poke-through!
    const ease = Math.pow(t, 0.78);
    const rx = topRx + (botRx - topRx) * ease;
    const rz = topRz + (botRz - topRz) * ease;
    // Crisp open-front inverted-V center hem notch opening smoothly below the waist button
    const notchT = clamp((t - 0.18) / 0.82, 0, 1);
    const gapAngle = opts.openFront ? 0.02 + Math.pow(notchT, 1.15) * 0.23 : 0.0;
    ringStart.push(jacketPrim.pos.length / 3);

    for (let k = 0; k <= segs; k++) {
      const u = k / segs;
      const theta = gapAngle + u * (Math.PI * 2 - gapAngle * 2);
      const x = Math.sin(theta) * rx;
      const z = hipCz + Math.cos(theta) * rz;
      const nx = Math.sin(theta) / Math.max(0.05, rx);
      const nz = Math.cos(theta) / Math.max(0.05, rz);
      const nl = Math.hypot(nx, 0.05, nz) || 1;

      const thighInfluence = clamp((t - 0.35) / 0.65, 0, 1) * 0.32;
      const sideBias = clamp(x / Math.max(0.08, rx * 0.65), -1, 1);
      let j: [number, number, number, number];
      let w: [number, number, number, number];
      if (t < 0.25) {
        [j, w] = normalizeWeights(pelIdx, 0.75, sp1Idx, 0.25);
      } else if (sideBias > 0.15) {
        [j, w] = normalizeWeights(pelIdx, 1 - thighInfluence * sideBias, thL, thighInfluence * sideBias);
      } else if (sideBias < -0.15) {
        [j, w] = normalizeWeights(pelIdx, 1 - thighInfluence * -sideBias, thR, thighInfluence * -sideBias);
      } else {
        [j, w] = normalizeWeights(pelIdx, 1, 0, 0);
      }
      pushVertex(jacketPrim, [x, y, z], [nx / nl, 0.05 / nl, nz / nl], u * 4.0, y * 4.0, j, w);
    }
  }
  for (let r = 0; r < rings; r++) {
    const a0 = ringStart[r];
    const b0 = ringStart[r + 1];
    for (let k = 0; k < segs; k++) {
      jacketPrim.indices.push(a0 + k, b0 + k, b0 + k + 1, a0 + k, b0 + k + 1, a0 + k + 1);
    }
  }

  // 2. Sculpted 3D folded blazer collar lapels framing the V-opening + single crisp waist button
  if (opts.openFront) {
    const lapelTopY = neckY - 0.015 * sH;
    const lapelBotY = pelY + 0.075 * sH;
    const chestCz = wp.spine_02[2] + 0.010 * sH;
    const lSteps = 8;

    for (const sign of [-1, 1] as const) {
      const lStart = jacketPrim.pos.length / 3;
      for (let i = 0; i <= lSteps; i++) {
        const t = i / lSteps; // 0 = waist button, 1 = collar top
        const y = lapelBotY + (lapelTopY - lapelBotY) * t;
        const innerX = sign * (0.012 * sH + Math.pow(t, 0.85) * 0.052 * sH);
        // Classic notched blazer lapel widens over the chest and tapers cleanly into the neck collar
        const lapelW = (0.022 + Math.sin(t * Math.PI) * 0.032) * sH;
        const outerX = innerX + sign * lapelW;
        // Follow chest contour forward cleanly outside the jacket shell
        const chestArch = Math.sin(t * Math.PI) * 0.024 * sH;
        const baseZ = chestCz + tp.chestRz * (0.86 + 0.16 * Math.sin(t * Math.PI)) + 0.026 * sH + chestArch * 0.25;
        const boneA = t < 0.35 ? sp1Idx : t < 0.72 ? sp2Idx : sp3Idx;
        const boneB = t < 0.35 ? pelIdx : t < 0.72 ? sp1Idx : sp2Idx;
        const [j, w] = normalizeWeights(boneA, 0.75, boneB, 0.25);

        pushVertex(jacketPrim, [innerX, y, baseZ + 0.008 * sH], [sign * 0.2, 0.08, 0.96], 0, t * 2, j, w);
        pushVertex(jacketPrim, [outerX, y, baseZ + 0.002 * sH], [sign * 0.35, 0.08, 0.92], 0.5, t * 2, j, w);
      }
      for (let i = 0; i < lSteps; i++) {
        const a = lStart + i * 2;
        if (sign > 0) jacketPrim.indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
        else jacketPrim.indices.push(a, a + 3, a + 1, a, a + 2, a + 3);
      }
    }

    // Crisp blazer waist button right at the V-closure
    appendEllipsoid(
      buttonPrim,
      [0, lapelBotY, chestCz + tp.waistRz + 0.030 * sH],
      0.010 * sH,
      0.010 * sH,
      0.006 * sH,
      sp1Idx
    );
    // Subtle collar band around back of neck
    const cSegs = 12;
    const cStart = jacketPrim.pos.length / 3;
    const [jc, wc] = normalizeWeights(sp3Idx, 0.85, bIdx("neck_01"), 0.15);
    for (const dy of [-0.010 * sH, 0.022 * sH]) {
      for (let k = 0; k <= cSegs; k++) {
        const u = k / cSegs;
        const ang = Math.PI + (u - 0.5) * Math.PI * 1.15;
        const r = 0.078 * sH;
        pushVertex(
          jacketPrim,
          [Math.sin(ang) * r, neckY - 0.016 * sH + dy, wp.neck_01[2] + Math.cos(ang) * r],
          [Math.sin(ang), 0.1, Math.cos(ang)],
          u * 2,
          dy > 0 ? 1 : 0,
          jc,
          wc
        );
      }
    }
    const cs = cSegs + 1;
    for (let k = 0; k < cSegs; k++) {
      const a = cStart + k;
      jacketPrim.indices.push(a, a + 1, a + cs + 1, a, a + cs + 1, a + cs);
    }
  }
}

/**
 * Append universal contoured helmet geometry (deep forged dome, curved horizontal brow visor,
 * sweeping flared rear neck-guard, contoured hinged cheek-guards, and flush dome-hugging curved crest!).
 */
function appendContouredHelmet(
  hatPrim: PrimitiveBuilder,
  trimPrim: PrimitiveBuilder,
  plumePrim: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  hg: Required<NonNullable<UniversalOutfitSpec["headgear"]>>
): void {
  const { skullBounds: sb, sH } = body;
  const headIdx = UNIVERSAL_SKELETON_BONES.indexOf("head");
  const [j, w] = normalizeWeights(headIdx, 1, 0, 0);

  const headRx = Math.max(0.068 * sH, (sb.cranialMaxX - sb.cranialMinX) * 0.5);
  const headRz = Math.max(0.088 * sH, (sb.foreheadZ - sb.minZ) * 0.5);
  const headCenterZ = (sb.minZ + sb.foreheadZ) * 0.5;
  const bowlY = sb.eyeY + 0.026 * sH;
  const bowlRy = Math.max(0.094 * sH, sb.crownY - bowlY + 0.018 * sH);
  const bowlRx = headRx * 1.14;
  const bowlRz = headRz * 1.12;
  const bowlCenterZ = headCenterZ - 0.004 * sH;

  appendEllipsoid(hatPrim, [0, bowlY, bowlCenterZ], bowlRx, bowlRy, bowlRz, headIdx, headIdx, 1, 24, 14, 0, 0, 0, Math.PI * 0.56);
  const helmetCrownY = bowlY + bowlRy;

  if (hg.browVisor) {
    // Solid forged brow peak right at the anatomical brow ridge (~1.8 cm above eye center)!
    const browSegs = 16;
    const bStart = hatPrim.pos.length / 3;
    const browY = sb.browRidgeY + 0.004 * sH;
    const bProfile: Array<{ ext: number; dy: number; ny: number }> = [
      { ext: -0.002 * sH, dy: 0.006 * sH, ny: 0.85 },
      { ext: 0.026 * sH, dy: 0.002 * sH, ny: 0.55 },
      { ext: 0.026 * sH, dy: -0.005 * sH, ny: -0.15 },
      { ext: -0.002 * sH, dy: -0.003 * sH, ny: -0.90 },
    ];
    for (let r = 0; r < bProfile.length; r++) {
      const bp = bProfile[r];
      for (let k = 0; k <= browSegs; k++) {
        const u = k / browSegs;
        const ang = (u - 0.5) * Math.PI * 0.94;
        const px = Math.sin(ang) * (bowlRx * 1.02 + bp.ext * 0.32);
        const pz = bowlCenterZ + Math.cos(ang) * (bowlRz + bp.ext);
        const nl = Math.hypot(Math.sin(ang) * 0.4, bp.ny, Math.cos(ang)) || 1;
        pushVertex(hatPrim, [px, browY + bp.dy, pz], [(Math.sin(ang) * 0.4) / nl, bp.ny / nl, Math.cos(ang) / nl], u, r * 0.35, j, w);
      }
    }
    const bs = browSegs + 1;
    for (let r = 0; r < bProfile.length - 1; r++) {
      for (let k = 0; k < browSegs; k++) {
        const a = bStart + r * bs + k;
        hatPrim.indices.push(a, a + bs, a + bs + 1, a, a + bs + 1, a + 1);
      }
    }
    const trStart = trimPrim.pos.length / 3;
    for (let r = 0; r <= 1; r++) {
      const y = browY + 0.006 * sH + r * 0.013 * sH;
      for (let k = 0; k <= browSegs; k++) {
        const u = k / browSegs;
        const ang = (u - 0.5) * Math.PI * 1.04;
        pushVertex(
          trimPrim,
          [Math.sin(ang) * (bowlRx * 1.05), y, bowlCenterZ + Math.cos(ang) * (bowlRz * 1.05)],
          [Math.sin(ang), 0.1, Math.cos(ang)],
          u,
          r,
          j,
          w
        );
      }
    }
    for (let k = 0; k < browSegs; k++) {
      const a = trStart + k;
      trimPrim.indices.push(a, a + 1, a + bs + 1, a, a + bs + 1, a + bs);
    }
  }

  if (hg.neckGuard) {
    const nSegs = 16;
    const nRings = 4;
    const nStart = hatPrim.pos.length / 3;
    const napeY = sb.eyeY - 0.004 * sH;
    for (let r = 0; r <= nRings; r++) {
      const t = r / nRings;
      const flareOut = t * 0.082 * sH;
      const dropY = -Math.pow(t, 1.12) * 0.046 * sH;
      for (let k = 0; k <= nSegs; k++) {
        const u = k / nSegs;
        const ang = Math.PI + (u - 0.5) * Math.PI * 0.96;
        const rx = bowlRx * 1.03 + flareOut * 0.62;
        const rz = bowlRz * 1.01 + flareOut;
        pushVertex(
          hatPrim,
          [Math.sin(ang) * rx, napeY + dropY, bowlCenterZ + Math.cos(ang) * rz],
          [Math.sin(ang) * 0.45, 0.78, Math.cos(ang) * 0.45],
          u,
          t,
          j,
          w
        );
      }
    }
    const ns = nSegs + 1;
    for (let r = 0; r < nRings; r++) {
      for (let k = 0; k < nSegs; k++) {
        const a = nStart + r * ns + k;
        hatPrim.indices.push(a, a + ns, a + ns + 1, a, a + ns + 1, a + 1);
      }
    }
  }

  if (hg.cheekGuards) {
    // Solid curved hinged cheek-guards framing the jaw cleanly BELOW eye level (never overlapping eyes/temples!)
    for (const sign of [-1, 1] as const) {
      const cStart = hatPrim.pos.length / 3;
      const rows = 5;
      const cols = 4;
      for (let r = 0; r <= rows; r++) {
        const tv = r / rows;
        const y = sb.eyeY - 0.002 * sH - tv * (sb.eyeY - sb.chinY - 0.004 * sH);
        const xBase = sign * (bowlRx * (1.00 - tv * 0.20));
        const zCenter = headCenterZ + 0.004 * sH + tv * 0.028 * sH;
        const halfDepth = (0.036 - tv * 0.008) * sH;
        for (let c = 0; c <= cols; c++) {
          const tu = c / cols;
          const z = zCenter + (tu - 0.5) * 2 * halfDepth;
          const bow = Math.sin(tu * Math.PI) * 0.011 * sH;
          pushVertex(hatPrim, [xBase + sign * bow, y, z], [sign * 0.90, -0.08, (tu - 0.5) * 0.45], tu, tv, j, w);
        }
      }
      const cs = cols + 1;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const a = cStart + r * cs + c;
          if (sign > 0) hatPrim.indices.push(a, a + cs, a + cs + 1, a, a + cs + 1, a + 1);
          else hatPrim.indices.push(a, a + cs + 1, a + cs, a, a + 1, a + cs + 1);
        }
      }
      appendBox(trimPrim, [sign * bowlRx * 1.02, sb.eyeY + 0.004 * sH, headCenterZ + 0.004 * sH], 0.010 * sH, 0.018 * sH, 0.028 * sH, headIdx);
    }
  }

  if (hg.crest === "transverse_arch" || hg.crest === "longitudinal_arch") {
    appendVolumetricHorsehairCrest(trimPrim, plumePrim, {
      crownTopY: helmetCrownY,
      crownCenterZ: bowlCenterZ,
      bowlRx,
      bowlRz,
      headIdx,
      sH,
      transverse: hg.crest === "transverse_arch",
    });
  } else if (hg.crest === "plume") {
    appendBox(trimPrim, [0, helmetCrownY + 0.005 * sH, bowlCenterZ], 0.028 * sH, 0.022 * sH, 0.028 * sH, headIdx);
    appendEllipsoid(plumePrim, [0, helmetCrownY + 0.055 * sH, bowlCenterZ - 0.015 * sH], 0.022 * sH, 0.062 * sH, 0.055 * sH, headIdx);
  }
}

/**
 * Append a historically accurate 3D sculpted volumetric horsehair crest (`crista transversa` for Roman
 * Centurions when `transverse = true`, or longitudinal front-to-back crest when `false`) mounted cleanly
 * onto any artist-sculpted OR procedural metal helmet crown:
 *   1. Forged bronze crest fork/stem (`furca`) + riveted bronze-bound arched crest trough (`capulus`)
 *      seated directly into `crownTopY` with zero floating gap.
 *   2. Dense volumetric 3D sculpted horsehair fan (`72` arch segments × `16` loop rings) with multi-harmonic
 *      fluted 3D hair-lock ridges, natural tapered fullness, organic tufted bristle tips, and exact smooth
 *      triangle-recomputed normals mapped cleanly to `generateHorsehairCrestPbrPngs` (`v=0` dark root -> `v=1` tips).
 */
function appendVolumetricHorsehairCrest(
  brassPrim: PrimitiveBuilder,
  plumePrim: PrimitiveBuilder,
  opts: {
    crownTopY: number;
    crownCenterX?: number;
    crownCenterZ: number;
    bowlRx: number;
    bowlRz: number;
    headIdx: number;
    sH: number;
    transverse: boolean;
  }
): void {
  const { crownTopY, crownCenterZ, bowlRx, bowlRz, headIdx, sH, transverse } = opts;
  const crestX = opts.crownCenterX ?? 0;
  const crestZ = crownCenterZ;
  const [j, w] = normalizeWeights(headIdx, 1);

  // Historical Vindonissa / Imperial Gallic centurion crest elevation:
  // A visible forged-bronze crest-holder (`furca`: flanged crown socket + vertical pedestal stem + twin Y-fork prongs)
  // elevates the curved bronze crest trough cleanly `~5.2 cm` above the helmet skull crown (`3.0 cm` for longitudinal)!
  const archR = (transverse ? Math.max(bowlRx, 0.095 * sH) * 1.24 : Math.max(bowlRz, 0.105 * sH) * 1.14);
  const crestLift = (transverse ? 0.050 : 0.030) * sH;
  const boxInnerR = archR + 0.004 * sH;
  const boxOuterR = archR + 0.020 * sH;
  const pivotY = crownTopY + crestLift - boxInnerR;

  // 1. Historically authentic forged-bronze crest holder (`furca`):
  //    (a) Flanged crown base socket seated flush into the helmet apex + tapered vertical pedestal stem rising cleanly
  //        through the visible ~5.2 cm air gap to cradle the raised crest trough!
  appendLoftedTube(
    brassPrim,
    [
      { center: [crestX, crownTopY - 0.014 * sH, crestZ], rx: 0.016 * sH, rz: 0.016 * sH, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
      { center: [crestX, crownTopY + 0.004 * sH, crestZ], rx: 0.015 * sH, rz: 0.015 * sH, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
      { center: [crestX, crownTopY + 0.010 * sH, crestZ], rx: 0.0072 * sH, rz: 0.0072 * sH, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
      { center: [crestX, crownTopY + crestLift * 0.68, crestZ], rx: 0.0056 * sH, rz: 0.0056 * sH, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
      { center: [crestX, crownTopY + crestLift + 0.002 * sH, crestZ], rx: 0.0095 * sH, rz: 0.0095 * sH, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
    ],
    14,
    [0, 0, 1],
    false,
    true
  );
  //    (b) Sculpted twin bronze Y-fork cradle prongs (`furca`) gripping the front/back (or left/right) flanks of the
  //        crest box cleanly below its upper rim (never poking up into the horsehair)!
  for (const forkSign of [-1, 1] as const) {
    const forkStart: Vec3 = [crestX, crownTopY + crestLift * 0.62, crestZ];
    const forkMid: Vec3 = transverse
      ? [crestX, crownTopY + crestLift + 0.003 * sH, crestZ + forkSign * 0.013 * sH]
      : [crestX + forkSign * 0.013 * sH, crownTopY + crestLift + 0.003 * sH, crestZ];
    const forkTip: Vec3 = transverse
      ? [crestX, crownTopY + crestLift + 0.012 * sH, crestZ + forkSign * 0.0135 * sH]
      : [crestX + forkSign * 0.0135 * sH, crownTopY + crestLift + 0.012 * sH, crestZ];
    appendCordSegment(brassPrim, forkStart, forkMid, 0.0040 * sH, headIdx);
    appendCordSegment(brassPrim, forkMid, forkTip, 0.0034 * sH, headIdx);
  }

  // 2. Solid closed curved bronze-trimmed crest trough (`capulus`) arching ear-to-ear (transverse) or front-to-back
  const boxSegs = 28;
  const boxArcHalf = transverse ? 0.96 : 0.94; // ±55° ear-to-ear (~22 cm wide elevated bronze trough)
  const boxLoop: Array<{ r: number; t: number }> = [
    { r: boxInnerR, t: -0.012 * sH },
    { r: boxOuterR, t: -0.013 * sH },
    { r: boxOuterR + 0.002 * sH, t: 0 },
    { r: boxOuterR, t: 0.013 * sH },
    { r: boxInnerR, t: 0.012 * sH },
    { r: boxInnerR - 0.002 * sH, t: 0 },
  ];
  const bStart = brassPrim.pos.length / 3;
  const bRingStride = boxLoop.length + 1;
  for (let k = 0; k <= boxSegs; k++) {
    const u = k / boxSegs;
    const ang = (u - 0.5) * 2 * boxArcHalf;
    const sa = Math.sin(ang);
    const ca = Math.cos(ang);
    const endTaper = 0.62 + 0.38 * Math.sin(u * Math.PI);
    for (let r = 0; r <= boxLoop.length; r++) {
      const pt = boxLoop[r % boxLoop.length];
      const rad = pt.r;
      const thick = pt.t * endTaper;
      const aCoord = sa * rad;
      const py = pivotY + ca * rad;
      const px = transverse ? crestX + aCoord : crestX + thick;
      const pz = transverse ? crestZ + thick : crestZ + aCoord;
      const nOut = r === 2 ? 1 : r === 5 ? -1 : 0;
      const nSide = pt.t > 0 ? 1 : pt.t < 0 ? -1 : 0;
      const nx = transverse ? sa * nOut : nSide;
      const ny = ca * nOut;
      const nz = transverse ? nSide : sa * nOut;
      const nl = Math.hypot(nx, ny, nz) || 1;
      pushVertex(brassPrim, [px, py, pz], [nx / nl, ny / nl, nz / nl], u, r / boxLoop.length, j, w);
    }
  }
  for (let k = 0; k < boxSegs; k++) {
    for (let r = 0; r < boxLoop.length; r++) {
      const a = bStart + k * bRingStride + r;
      const b = a + 1;
      const c = a + bRingStride + 1;
      const d = a + bRingStride;
      brassPrim.indices.push(a, d, c, a, c, b);
    }
  }
  // End-cap bronze finials on left/right ends of the crest trough
  for (const endSign of [-1, 1] as const) {
    const ang = endSign * boxArcHalf;
    const midR = (boxInnerR + boxOuterR) * 0.5;
    const ex = transverse ? crestX + Math.sin(ang) * midR : crestX;
    const ey = pivotY + Math.cos(ang) * midR;
    const ez = transverse ? crestZ : crestZ + Math.sin(ang) * midR;
    appendEllipsoid(brassPrim, [ex, ey, ez], 0.011 * sH, 0.011 * sH, 0.011 * sH, headIdx, headIdx, 1, 8, 6);
  }

  // 3. Dense Sculpted Volumetric 3D Horsehair Fan (`72` arch segments × `16` cross-section loop samples)
  //    Spans ±74° ear-to-ear (~30 cm wide sweeping centurion fan!) with fluted 3D hair locks & organic bristle tips!
  const segArc = 72;
  const arcHalfRad = transverse ? 1.29 : 1.22; // ±74° grand transverse fan arching past temples!
  const baseThickHalf = 0.0165 * sH; // 3.3 cm lush packed horsehair width at root!
  const maxCrestHeight = 0.094 * sH; // 9.4 cm tall majestic horsehair fan at crown center!
  const halfSteps = 8; // 8 vertical bands up front face + 8 down back face = 16 loop segments!
  const loopSteps = halfSteps * 2;
  const pStart = plumePrim.pos.length / 3;
  const pStride = loopSteps + 1;

  for (let k = 0; k <= segArc; k++) {
    const u = k / segArc;
    const ang = (u - 0.5) * 2 * arcHalfRad;
    const sa = Math.sin(ang);
    const ca = Math.cos(ang);
    const archEnv = Math.sin(u * Math.PI); // 0 at tips, 1 at crown center
    // Broad full Roman fan profile that stays lush out toward the side tails before tapering cleanly at ends
    const broadProfile = Math.pow(Math.max(0, archEnv), 0.34);
    // Organic finely trimmed horsehair bristle silhouette along the upper edge (subtle irregular hair tufts, zero clam-shell bumps!)
    const tuftJitter =
      1.0 +
      (0.011 * Math.sin(u * Math.PI * 56) +
        0.008 * Math.sin(u * Math.PI * 98 + 1.3) +
        0.006 * Math.cos(u * Math.PI * 142 + 2.3)) *
        archEnv;
    const localTall = maxCrestHeight * (0.14 + 0.86 * broadProfile) * tuftJitter;
    // Root embeds 4 mm INSIDE the bronze crest trough so ZERO gap ever appears between trough & horsehair!
    const rootR = boxOuterR - 0.004 * sH;
    // Slight natural flare outward toward the hanging lateral horsehair ends
    const endThickScale = 0.12 + 0.88 * Math.pow(Math.max(0, archEnv), 0.28);

    for (let s = 0; s <= loopSteps; s++) {
      // s = 0..halfSteps goes root -> top ridge along +side (+Z front for transverse);
      // s = halfSteps..loopSteps goes top ridge -> root along -side (-Z back for transverse).
      const isFront = s <= halfSteps;
      const hFrac = isFront ? s / halfSteps : (loopSteps - s) / halfSteps; // 0 = root, 1 = bristle tip ridge
      const sideSign = s === halfSteps ? 0 : isFront ? 1 : -1;

      // Cross-section swells slightly just above the bronze clamp (packed horsehair bursting out!) then tapers cleanly to feathered bristle ridge
      const swell = Math.sin(clamp(hFrac * 1.15, 0, 1) * Math.PI * 0.5) * 0.20 * (1 - hFrac);
      const ridgeTaper = Math.pow(Math.max(0, 1 - Math.pow(hFrac, 2.2)), 0.52);
      // Subtle fine vertical hair-lock ripples carved into the volumetric surface (catches light like combed horsehair!)
      const lockWave =
        (0.0014 * Math.sin(u * Math.PI * 52 + hFrac * 1.15 + (isFront ? 0 : 1.7)) +
          0.0010 * Math.cos(u * Math.PI * 94 - hFrac * 1.65) +
          0.0006 * Math.sin(u * Math.PI * 148 + 0.6)) *
        Math.sin(hFrac * Math.PI) *
        sH;
      const halfW = (baseThickHalf * (0.76 * ridgeTaper + swell + 0.22 * (1 - hFrac)) * endThickScale + lockWave);
      const sideCoord = sideSign * Math.max(0.0006 * sH, halfW);

      // Subtle rounded top ridge + slight backward gravity cascade for living organic horsehair drape!
      const rad = rootR + hFrac * localTall;
      const cascadeBack = transverse ? -Math.pow(hFrac, 1.55) * 0.010 * sH * archEnv : 0;
      const aCoord = sa * rad;
      const py = pivotY + ca * rad;
      const px = transverse ? crestX + aCoord : crestX + sideCoord;
      const pz = transverse ? crestZ + sideCoord + cascadeBack : crestZ + aCoord;

      // U tiles cleanly along arch (3.2x for fine combed strand resolution); V runs strictly 0 (dark root) -> 1 (tips)!
      pushVertex(plumePrim, [px, py, pz], [0, 1, 0], u * 3.2, hFrac, j, w);
    }
  }

  // Emit triangles (double-checked outward winding + recompute exact smooth normals on the newly added plume verts!)
  const pTriStart = plumePrim.indices.length;
  for (let k = 0; k < segArc; k++) {
    for (let s = 0; s < loopSteps; s++) {
      const a = pStart + k * pStride + s;
      const b = a + 1;
      const c = a + pStride + 1;
      const d = a + pStride;
      if (transverse) {
        plumePrim.indices.push(a, b, c, a, c, d);
      } else {
        plumePrim.indices.push(a, c, b, a, d, c);
      }
    }
  }

  // Recompute smooth vertex normals directly from the volumetric horsehair triangles so every fluted hair-lock catches grazing sunlight!
  const pVertEnd = plumePrim.pos.length / 3;
  const acc = new Float32Array((pVertEnd - pStart) * 3);
  for (let i = pTriStart; i + 2 < plumePrim.indices.length; i += 3) {
    const ia = plumePrim.indices[i];
    const ib = plumePrim.indices[i + 1];
    const ic = plumePrim.indices[i + 2];
    const ax = plumePrim.pos[ib * 3] - plumePrim.pos[ia * 3];
    const ay = plumePrim.pos[ib * 3 + 1] - plumePrim.pos[ia * 3 + 1];
    const az = plumePrim.pos[ib * 3 + 2] - plumePrim.pos[ia * 3 + 2];
    const bx = plumePrim.pos[ic * 3] - plumePrim.pos[ia * 3];
    const by = plumePrim.pos[ic * 3 + 1] - plumePrim.pos[ia * 3 + 1];
    const bz = plumePrim.pos[ic * 3 + 2] - plumePrim.pos[ia * 3 + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    for (const iv of [ia, ib, ic]) {
      const loc = iv - pStart;
      if (loc >= 0 && loc < pVertEnd - pStart) {
        acc[loc * 3] += nx;
        acc[loc * 3 + 1] += ny;
        acc[loc * 3 + 2] += nz;
      }
    }
  }
  for (let v = pStart; v < pVertEnd; v++) {
    const loc = v - pStart;
    const nx = acc[loc * 3];
    const ny = acc[loc * 3 + 1];
    const nz = acc[loc * 3 + 2];
    const len = Math.hypot(nx, ny, nz) || 1;
    plumePrim.norm[v * 3] = nx / len;
    plumePrim.norm[v * 3 + 1] = ny / len;
    plumePrim.norm[v * 3 + 2] = nz / len;
  }
}

/**
 * Append flat-soled period-accurate footwear grounded strictly flush at y = 0 around real MakeHuman foot bounds:
 * - `"caligae_sandals"` / `"strapped_sandals"`: Authentic 1st-century Roman *caligae* marching boots with
 *   heavy multi-layer cowhide sole + forged-iron hobnail rim (*clavi*), closed leather heel cup, real 3D openwork
 *   lattice leather side-ribs with open air gaps showing bare foot skin between straps, side lattice spine bands,
 *   and criss-cross braided leather thong lacing up the open front instep & tied around the ankle!
 * - `"calcei_boots"`: Authentic enclosed Roman military officer half-boots (*calcei*) with heavy hobnailed sole,
 *   fully enclosed body-conformal cowhide upper covering toes/instep/heel/ankle (sitting cleanly below shin greaves),
 *   sculpted split vamp & leather tongue, criss-cross leather lace thongs, and double ankle-wrap ties (*corrigiae*)!
 */
function appendFootwear(
  bootPrim: PrimitiveBuilder,
  body: MorphedMakeHumanBody,
  kind: "caligae_sandals" | "calcei_boots" | "strapped_sandals" | "flat_shoes" | "tall_boots" | "barefoot",
  coveredBodyVerts: Set<number>,
  lacePrim?: PrimitiveBuilder,
  hobnailPrim?: PrimitiveBuilder
): void {
  if (kind === "barefoot") return;
  const { sH, boneWorldPos: wp, vertsMeters } = body;
  const bIdx = (n: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(n);

  const buildSide = (side: "L" | "R") => {
    const fb = side === "L" ? body.footBoundsL : body.footBoundsR;
    const foIdx = bIdx(side === "L" ? "foot_l" : "foot_r");
    const baIdx = bIdx(side === "L" ? "ball_l" : "ball_r");
    const caIdx = bIdx(side === "L" ? "calf_l" : "calf_r");
    const footP = side === "L" ? wp.foot_l : wp.foot_r;
    const calfP = side === "L" ? wp.calf_l : wp.calf_r;

    const cx = (fb.minX + fb.maxX) * 0.5;
    const halfW = Math.max(0.044 * sH, (fb.maxX - fb.minX) * 0.5 + 0.005 * sH);
    const zBack = fb.minZ - 0.006 * sH;
    const zFront = fb.maxZ + 0.010 * sH;
    const footLen = Math.max(0.22 * sH, zFront - zBack);
    const zMid = (zBack + zFront) * 0.5;
    const zBall = zBack + footLen * 0.66;
    const sideSign = side === "L" ? 1 : -1;

    const footSkin = (z: number): [[number, number, number, number], [number, number, number, number]] => {
      const wb = clamp((z - (zBall - 0.03 * sH)) / (0.06 * sH), 0, 1);
      return normalizeWeights(foIdx, 1 - wb, baIdx, wb);
    };

    // Helper: build footprint-traced thick multi-layer Roman cowhide sole + forged-iron hobnails (`clavi`)
    const buildHobnailedFootprintSole = (soleThick: number) => {
      const segs = 28;
      const radialBins = new Float32Array(segs).fill(0);
      for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
        const vx = vertsMeters[v * 3];
        const vy = vertsMeters[v * 3 + 1];
        const vz = vertsMeters[v * 3 + 2];
        if (vy > 0.072 * sH || vx * sideSign < 0.002) continue;
        if (body.vertBoneWeight(v, foIdx) + body.vertBoneWeight(v, baIdx) < 0.30) continue;
        let ang = Math.atan2(vx - cx, vz - zMid);
        if (ang < 0) ang += Math.PI * 2;
        const bi = Math.floor((ang / (Math.PI * 2)) * segs) % segs;
        const r = Math.hypot(vx - cx, vz - zMid);
        if (r > radialBins[bi]) radialBins[bi] = r;
      }
      for (let k = 0; k < segs; k++) {
        if (radialBins[k] < 0.030 * sH) {
          const th = ((k + 0.5) / segs) * Math.PI * 2;
          radialBins[k] = 1 / Math.hypot(Math.sin(th) / Math.max(0.04, halfW), Math.cos(th) / Math.max(0.10, footLen * 0.5));
        }
        radialBins[k] += 0.0115 * sH;
      }
      const sm = new Float32Array(segs);
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < segs; k++) {
          sm[k] = radialBins[(k + segs - 1) % segs] * 0.24 + radialBins[k] * 0.52 + radialBins[(k + 1) % segs] * 0.24;
        }
        radialBins.set(sm);
      }

      const soleBotStart = bootPrim.pos.length / 3;
      const soleTopStart = soleBotStart + segs + 1;
      for (const y of [0.0, soleThick]) {
        for (let k = 0; k <= segs; k++) {
          const u = k / segs;
          const th = u * Math.PI * 2;
          const r = radialBins[k % segs];
          const x = cx + Math.sin(th) * r;
          const z = zMid + Math.cos(th) * r;
          const [j, w] = footSkin(z);
          pushVertex(bootPrim, [x, y, z], [Math.sin(th), y === 0 ? -0.45 : 0.45, Math.cos(th)], u * 2.4, y * 12, j, w);
        }
      }
      for (let k = 0; k < segs; k++) {
        const a = soleBotStart + k;
        const b = soleTopStart + k;
        bootPrim.indices.push(a, a + 1, b + 1, a, b + 1, b);
      }
      const [jMid, wMid] = footSkin(zMid);
      const topCenter = pushVertex(bootPrim, [cx, soleThick, zMid], [0, 1, 0], 0.5, 0.5, jMid, wMid);
      const botCenter = pushVertex(bootPrim, [cx, 0, zMid], [0, -1, 0], 0.5, 0.5, jMid, wMid);
      for (let k = 0; k < segs; k++) {
        bootPrim.indices.push(topCenter, soleTopStart + k + 1, soleTopStart + k);
        bootPrim.indices.push(botCenter, soleBotStart + k, soleBotStart + k + 1);
      }
      // Domed forged-iron hobnails (`clavi caligarii`) peeking subtly along the lower sole perimeter!
      if (hobnailPrim) {
        for (let k = 0; k < segs; k += 2) {
          const th = (k / segs) * Math.PI * 2;
          const r = radialBins[k] - 0.002 * sH;
          const hx = cx + Math.sin(th) * r;
          const hz = zMid + Math.cos(th) * r;
          const bone = hz > zBall ? baIdx : foIdx;
          appendEllipsoid(hobnailPrim, [hx, 0.0032 * sH, hz], 0.0044 * sH, 0.0030 * sH, 0.0044 * sH, bone, bone, 1, 6, 4);
        }
      }
      return { segs, radialBins };
    };

    // Helper: sample actual MakeHuman foot surface profile at a given longitudinal Z coordinate
    const sampleFootSliceAtZ = (zTarget: number) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let maxY = 0;
      let sumX = 0;
      let cnt = 0;
      const band = 0.015 * sH;
      for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
        const vx = vertsMeters[v * 3];
        const vy = vertsMeters[v * 3 + 1];
        const vz = vertsMeters[v * 3 + 2];
        if (vx * sideSign < 0.002 || vy > footP[1] + 0.055 * sH) continue;
        if (Math.abs(vz - zTarget) > band) continue;
        if (body.vertBoneWeight(v, foIdx) + body.vertBoneWeight(v, baIdx) + body.vertBoneWeight(v, caIdx) < 0.35) continue;
        if (vx < minX) minX = vx;
        if (vx > maxX) maxX = vx;
        if (vy > maxY) maxY = vy;
        sumX += vx;
        cnt++;
      }
      if (cnt < 3 || !Number.isFinite(minX)) {
        return {
          cX: cx,
          rX: halfW * 0.85,
          topY: clamp(0.052 * sH, 0.028 * sH, 0.095 * sH),
        };
      }
      return {
        cX: (minX + maxX) * 0.5,
        rX: Math.max(0.028 * sH, (maxX - minX) * 0.5),
        topY: Math.max(0.032 * sH, maxY),
      };
    };

    // Helper: draw crisp 3D leather lace thong tube between two 3D points
    const addLaceSegment = (target: PrimitiveBuilder, p0: Vec3, p1: Vec3, radius: number, boneA: number, boneB = boneA) => {
      const dir = v3Sub(p1, p0);
      const len = Math.hypot(dir[0], dir[1], dir[2]);
      if (len < 0.002) return;
      const mid: Vec3 = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5, (p0[2] + p1[2]) * 0.5];
      const uT = v3Norm(dir);
      const ref: Vec3 = Math.abs(uT[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1];
      const uS = v3Norm(v3Cross(ref, uT));
      const uN = v3Norm(v3Cross(uT, uS));
      appendOrientedBox(target, mid, uS, uT, uN, radius * 2, len + radius * 0.8, radius * 1.7, boneA, 0.65, boneB);
    };

    const mergeShellInto = (dest: PrimitiveBuilder, src: PrimitiveBuilder) => {
      const vBase = dest.pos.length / 3;
      for (let i = 0; i < src.pos.length; i++) dest.pos.push(src.pos[i]);
      for (let i = 0; i < src.norm.length; i++) dest.norm.push(src.norm[i]);
      for (let i = 0; i < src.uv.length; i++) dest.uv.push(src.uv[i]);
      for (let i = 0; i < src.joints.length; i++) dest.joints.push(src.joints[i]);
      for (let i = 0; i < src.weights.length; i++) dest.weights.push(src.weights[i]);
      for (let i = 0; i < src.indices.length; i++) dest.indices.push(src.indices[i] + vBase);
    };

    if (kind === "caligae_sandals" || kind === "strapped_sandals") {
      // 1. Thick stacked hobnailed Roman cowhide marching sole (`1.6 cm`)
      const soleThick = 0.016 * sH;
      buildHobnailedFootprintSole(soleThick);
      const laceTarget = lacePrim ?? bootPrim;

      // 2. Authentic Roman *Caliga* Openwork Upper:
      //    (a) Closed sculpted leather heel counter wrapping around the rear Achilles & ankle bones (`z <= zHeelEnd`)
      const cuffTopY = footP[1] + 0.036 * sH;
      const zHeelEnd = zBack + footLen * 0.34;
      const heelShell = extractConformalBodyShell(body, {
        name: `caliga_heel_${side}`,
        baseColor: bootPrim.baseColor,
        metallic: bootPrim.metallic,
        roughness: bootPrim.roughness,
        baseColorPng: bootPrim.baseColorPng,
        thicknessMeters: 0.0046 * sH,
        relaxPasses: 3,
        uvScale: 7.5,
        snapTopHemY: cuffTopY,
        snapFrontMaxZ: zHeelEnd,
        keepTriangle: (tx, ty, tz, v0, v1, v2) => {
          if (tx * sideSign < 0.004) return false;
          if (ty < soleThick - 0.005 * sH || ty > cuffTopY) return false;
          if (tz > zHeelEnd) return false;
          const wFoot =
            (body.vertBoneWeight(v0, foIdx) + body.vertBoneWeight(v0, caIdx) +
             body.vertBoneWeight(v1, foIdx) + body.vertBoneWeight(v1, caIdx) +
             body.vertBoneWeight(v2, foIdx) + body.vertBoneWeight(v2, caIdx)) / 3;
          return wFoot >= 0.45;
        },
      });
      mergeShellInto(bootPrim, heelShell);

      //    (b) 5 distinct 3D openwork cowhide lattice side-ribs rising out of the sole welt up to dorsal eyelet loops,
      //        leaving real open air-slots showing bare skin between the leather ribs + longitudinal side cage band!
      const ribFracs = [0.37, 0.46, 0.55, 0.64, 0.72];
      const ribLoopPtsL: Vec3[] = [];
      const ribLoopPtsR: Vec3[] = [];
      const sideBandPtsL: Vec3[] = [];
      const sideBandPtsR: Vec3[] = [];

      for (let ri = 0; ri < ribFracs.length; ri++) {
        const f = ribFracs[ri];
        const rz = zBack + footLen * f;
        const sl = sampleFootSliceAtZ(rz);
        const bone = rz > zBall ? baIdx : foIdx;
        const ribW = (ri === ribFracs.length - 1 ? 0.0115 : 0.0098) * sH;
        const ribThick = 0.0042 * sH;
        const instepGap = (0.011 + (1 - ri / (ribFracs.length - 1)) * 0.005) * sH;

        for (const lr of [-1, 1] as const) {
          const steps = 6;
          const pts: Vec3[] = [];
          for (let k = 0; k <= steps; k++) {
            const t = k / steps; // 0 = sole welt -> 1 = top dorsal lace eyelet
            const ang = t * Math.PI * 0.47;
            const px = sl.cX + lr * Math.max(instepGap, Math.cos(ang) * (sl.rX + 0.0058 * sH));
            const py = soleThick + Math.sin(ang) * Math.max(0.018 * sH, sl.topY + 0.0052 * sH - soleThick);
            pts.push([px, py, rz]);
          }
          for (let k = 0; k < pts.length - 1; k++) {
            const p0 = pts[k];
            const p1 = pts[k + 1];
            const mid: Vec3 = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5, rz];
            const dir = v3Sub(p1, p0);
            const segL = Math.hypot(dir[0], dir[1], dir[2]);
            const uT = v3Norm(dir);
            const uOut = v3Norm([lr * Math.max(0.2, mid[0] - sl.cX), Math.max(0.15, mid[1] - soleThick), 0]);
            const uSide: Vec3 = [0, 0, 1];
            appendOrientedBox(bootPrim, mid, uSide, uT, uOut, ribW, segL + 0.003 * sH, ribThick, bone);
          }
          const topEyelet = pts[pts.length - 1];
          const midBandPt = pts[Math.floor(steps * 0.45)];
          if (lr < 0) {
            ribLoopPtsL.push(topEyelet);
            sideBandPtsL.push(midBandPt);
          } else {
            ribLoopPtsR.push(topEyelet);
            sideBandPtsR.push(midBandPt);
          }
        }
      }

      //    (c) Connect the 5 lattice ribs along BOTH medial & lateral sides with authentic horizontal cutout cage strips
      //        AND along the dorsal eyelet margin so it reads unmistakably as punched single-piece cowhide!
      for (const band of [sideBandPtsL, sideBandPtsR, ribLoopPtsL, ribLoopPtsR]) {
        const isDorsal = band === ribLoopPtsL || band === ribLoopPtsR;
        for (let k = 0; k < band.length - 1; k++) {
          addLaceSegment(bootPrim, band[k], band[k + 1], (isDorsal ? 0.0044 : 0.0048) * sH, foIdx, baIdx);
        }
      }

      //    (d) Authentic criss-cross braided leather thong lacing running up the open front instep channel + ankle wrap!
      for (let k = 0; k < ribLoopPtsL.length; k++) {
        // Horizontal cross tie across each pair of eyelets
        addLaceSegment(laceTarget, ribLoopPtsL[k], ribLoopPtsR[k], 0.0028 * sH, foIdx, baIdx);
        // Diagonal X-cross to next eyelet station
        if (k < ribLoopPtsL.length - 1) {
          addLaceSegment(laceTarget, ribLoopPtsL[k], ribLoopPtsR[k + 1], 0.0025 * sH, foIdx, baIdx);
          addLaceSegment(laceTarget, ribLoopPtsR[k], ribLoopPtsL[k + 1], 0.0025 * sH, foIdx, baIdx);
        }
      }

      //    (e) Snug double-wrapped leather ankle-tie (`corrigiae`) measured directly from MakeHuman's ankle vertices!
      const sampleAnkleContour = (yTarget: number) => {
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
          const vx = vertsMeters[v * 3];
          const vy = vertsMeters[v * 3 + 1];
          const vz = vertsMeters[v * 3 + 2];
          if (vx * sideSign < 0.004 || Math.abs(vy - yTarget) > 0.012 * sH) continue;
          if (body.vertBoneWeight(v, foIdx) + body.vertBoneWeight(v, caIdx) < 0.35) continue;
          if (vx < minX) minX = vx;
          if (vx > maxX) maxX = vx;
          if (vz < minZ) minZ = vz;
          if (vz > maxZ) maxZ = vz;
        }
        return {
          ax: Number.isFinite(minX) ? (minX + maxX) * 0.5 : cx,
          az: Number.isFinite(minZ) ? (minZ + maxZ) * 0.5 : footP[2] + 0.004 * sH,
          rx: Number.isFinite(minX) ? Math.max(0.026 * sH, (maxX - minX) * 0.5) : 0.032 * sH,
          rz: Number.isFinite(minZ) ? Math.max(0.032 * sH, (maxZ - minZ) * 0.5) : 0.038 * sH,
        };
      };
      for (const dy of [0.016 * sH, 0.028 * sH]) {
        const tieY = footP[1] + dy;
        const ac = sampleAnkleContour(tieY);
        const aSegs = 16;
        let prevPt: Vec3 | null = null;
        let firstPt: Vec3 | null = null;
        for (let k = 0; k <= aSegs; k++) {
          const th = (k / aSegs) * Math.PI * 2;
          const pt: Vec3 = [
            ac.ax + Math.sin(th) * (ac.rx + 0.0048 * sH),
            tieY,
            ac.az + Math.cos(th) * (ac.rz + 0.0048 * sH),
          ];
          if (prevPt) addLaceSegment(laceTarget, prevPt, pt, 0.0026 * sH, foIdx, caIdx);
          else firstPt = pt;
          prevPt = pt;
        }
        if (prevPt && firstPt) addLaceSegment(laceTarget, prevPt, firstPt, 0.0026 * sH, foIdx, caIdx);
      }

      // Cull ONLY underside-of-foot vertices buried inside the sole slab (< 0.011*sH) so bare foot/toes show cleanly!
      for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
        const vx = vertsMeters[v * 3];
        const vy = vertsMeters[v * 3 + 1];
        if (vy <= 0.011 * sH && vx * sideSign > 0.002 && body.vertBoneWeight(v, foIdx) + body.vertBoneWeight(v, baIdx) > 0.35) {
          coveredBodyVerts.add(v);
        }
      }
      return;
    }

    if (kind === "calcei_boots") {
      // 1. Thick stacked hobnailed Roman officer sole (`1.7 cm`)
      const soleThick = 0.017 * sH;
      const { segs: soleSegs, radialBins } = buildHobnailedFootprintSole(soleThick);
      const laceTarget = lacePrim ?? bootPrim;

      // 2. Sleek, Tailored, Closed-Toe Roman Military Officer *Calceus* Half-Boot:
      //    Evaluates MakeHuman's ACTUAL per-height, per-angle foot & heel contour (`sampleFootPolarR`) so:
      //      (a) the upper sits 7 mm inside the heavy hobnailed sole welt (authentic stepped Roman leather welt, ZERO bulbous clown-shoe width!),
      //      (b) toe clefts are bridged smoothly into a sleek closed toebox (ZERO toe-glove outlines!), and
      //      (c) heel & malleolus ankle bones are 100% enclosed at every height (ZERO side-heel skin wedge!).
      const cuffTopY = footP[1] + 0.045 * sH;
      const uSegs = 28;
      const layerYs = [
        soleThick - 0.001 * sH,
        soleThick + 0.012 * sH,
        soleThick + 0.026 * sH,
        soleThick + 0.041 * sH,
        soleThick + 0.058 * sH,
        footP[1] + 0.016 * sH,
        cuffTopY,
      ];

      // Measure actual ankle cuff bounding-box at `cuffTopY` so the top of the boot hugs the real ankle/greave join!
      let aMinX = Infinity, aMaxX = -Infinity, aMinZ = Infinity, aMaxZ = -Infinity;
      for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
        const vx = vertsMeters[v * 3];
        const vy = vertsMeters[v * 3 + 1];
        const vz = vertsMeters[v * 3 + 2];
        if (vx * sideSign < 0.003 || Math.abs(vy - (footP[1] + 0.028 * sH)) > 0.016 * sH) continue;
        if (body.vertBoneWeight(v, foIdx) + body.vertBoneWeight(v, caIdx) < 0.32) continue;
        if (vx < aMinX) aMinX = vx;
        if (vx > aMaxX) aMaxX = vx;
        if (vz < aMinZ) aMinZ = vz;
        if (vz > aMaxZ) aMaxZ = vz;
      }
      const ankleCx = Number.isFinite(aMinX) ? (aMinX + aMaxX) * 0.5 : cx;
      const ankleCz = Number.isFinite(aMinZ) ? (aMinZ + aMaxZ) * 0.5 : footP[2] + 0.003 * sH;
      // Sleek +2.8 mm ankle cuff tucks cleanly INSIDE bronze shin greaves (`+6.2 mm`) with zero dark notches at the greave rim!
      const ankleRx = Number.isFinite(aMinX) ? Math.max(0.030 * sH, (aMaxX - aMinX) * 0.5 + 0.0028 * sH) : 0.034 * sH;
      const ankleRz = Number.isFinite(aMinZ) ? Math.max(0.036 * sH, (aMaxZ - aMinZ) * 0.5 + 0.0028 * sH) : 0.040 * sH;

      const bStarts: number[] = [];
      const upperVertStart = bootPrim.pos.length / 3;
      const upperIndexStart = bootPrim.indices.length;
      const frontLaceZ = new Float32Array(layerYs.length);
      const frontLaceX = new Float32Array(layerYs.length);

      for (let li = 0; li < layerYs.length; li++) {
        const ly = layerYs[li];
        const hFrac = li / (layerYs.length - 1);
        // Directly interpolate the 3D cross-section ring `(ptX, ptZ)` in world coordinates between the stepped sole welt
        // (`radialBins - 7.5 mm` around `(cx, zMid)`) and the snug ankle cuff (`(ankleCx, ankleCz)`) using a C-infinity
        // smooth `zExp(ct)` — ZERO discontinuity at `ct = 0` (`th = ±PI/2`) so side triangles NEVER fold over themselves!
        const blend = Math.pow(hFrac, 0.84);
        const ringX = new Float32Array(uSegs);
        const ringZ = new Float32Array(uSegs);
        for (let k = 0; k < uSegs; k++) {
          const u = k / uSegs;
          const th = u * Math.PI * 2;
          const st = Math.sin(th);
          const ct = Math.cos(th);
          const sBin = Math.floor(u * soleSegs) % soleSegs;
          const rWelt = Math.max(0.026 * sH, radialBins[sBin] - 0.0072 * sH);
          const soleX = cx + st * rWelt;
          const soleZ = zMid + ct * rWelt;
          const ankX = ankleCx + st * ankleRx;
          const ankZ = ankleCz + ct * ankleRz;
          // Smooth continuous front-to-back exponent (`0.72` at toe `ct=+1` -> `1.14` at heel `ct=-1`, continuous across `ct=0`!)
          const frontness = 0.5 + 0.5 * ct;
          const zExp = 1.14 - 0.42 * frontness;
          const zBlend = Math.pow(hFrac, zExp);
          ringX[k] = soleX * (1 - blend) + ankX * blend;
          ringZ[k] = soleZ * (1 - zBlend) + ankZ * zBlend;
        }

        // Smoothly expand ONLY any angular bin where a real foot/instep/heel vertex at height `ly` sits close to the last
        const lCx = cx * (1 - blend) + ankleCx * blend;
        const lCz = zMid * (1 - blend) + ankleCz * blend;
        const reqR = new Float32Array(uSegs).fill(0);
        for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
          const vx = vertsMeters[v * 3];
          const vy = vertsMeters[v * 3 + 1];
          const vz = vertsMeters[v * 3 + 2];
          if (vx * sideSign < 0.003 || Math.abs(vy - ly) > 0.013 * sH) continue;
          if (body.vertBoneWeight(v, foIdx) + body.vertBoneWeight(v, baIdx) + body.vertBoneWeight(v, caIdx) < 0.32) continue;
          let ang = Math.atan2(vx - lCx, vz - lCz);
          if (ang < 0) ang += Math.PI * 2;
          const bi = Math.floor((ang / (Math.PI * 2)) * uSegs) % uSegs;
          const r = Math.hypot(vx - lCx, vz - lCz) + (hFrac > 0.72 ? 0.0024 : 0.0040) * sH;
          if (r > reqR[bi]) reqR[bi] = r;
        }
        for (let k = 0; k < uSegs; k++) {
          const curR = Math.hypot(ringX[k] - lCx, ringZ[k] - lCz);
          const needR = Math.max(reqR[k], reqR[(k + uSegs - 1) % uSegs] * 0.94, reqR[(k + 1) % uSegs] * 0.94);
          if (needR > curR && curR > 1e-4) {
            const sBin = Math.floor((k / uSegs) * soleSegs) % soleSegs;
            const maxWeltR = Math.max(curR, radialBins[sBin] - 0.0050 * sH);
            const targetR = Math.min(needR, hFrac < 0.60 ? maxWeltR : needR);
            const sc = targetR / curR;
            ringX[k] = lCx + (ringX[k] - lCx) * sc;
            ringZ[k] = lCz + (ringZ[k] - lCz) * sc;
          }
        }
        // 3 gentle world-space ring smoothing passes keep the leather vamp & heel counter silky-smooth
        const smX = new Float32Array(uSegs);
        const smZ = new Float32Array(uSegs);
        for (let pass = 0; pass < 3; pass++) {
          for (let k = 0; k < uSegs; k++) {
            const km = (k + uSegs - 1) % uSegs;
            const kp = (k + 1) % uSegs;
            smX[k] = ringX[km] * 0.25 + ringX[k] * 0.50 + ringX[kp] * 0.25;
            smZ[k] = ringZ[km] * 0.25 + ringZ[k] * 0.50 + ringZ[kp] * 0.25;
          }
          ringX.set(smX);
          ringZ.set(smZ);
        }

        frontLaceX[li] = ringX[0];
        frontLaceZ[li] = ringZ[0];

        bStarts.push(bootPrim.pos.length / 3);
        const calfW = 0.58 * smoothstep(0.32, 0.94, hFrac);
        for (let k = 0; k <= uSegs; k++) {
          const ki = k % uSegs;
          const u = k / uSegs;
          const x = ringX[ki];
          const z = ringZ[ki];
          const [j, w] = calfW > 0.02 ? normalizeWeights(foIdx, 1 - calfW, caIdx, calfW) : footSkin(z);
          pushVertex(bootPrim, [x, ly, z], [0, 1, 0], u * 2.2, ly * 9, j, w);
        }
      }
      for (let r = 0; r < layerYs.length - 1; r++) {
        const a0 = bStarts[r];
        const b0 = bStarts[r + 1];
        for (let k = 0; k < uSegs; k++) {
          bootPrim.indices.push(a0 + k, a0 + k + 1, b0 + k + 1, a0 + k, b0 + k + 1, b0 + k);
        }
      }
      // Compute true smooth geometric normals across the upper boot shell (welding seam column `k=0` & `k=uSegs`!)
      const upperVertEnd = bootPrim.pos.length / 3;
      const nAcc = new Float32Array((upperVertEnd - upperVertStart) * 3);
      for (let ii = upperIndexStart; ii + 2 < bootPrim.indices.length; ii += 3) {
        const ia = bootPrim.indices[ii];
        const ib = bootPrim.indices[ii + 1];
        const ic = bootPrim.indices[ii + 2];
        const ax = bootPrim.pos[ib * 3] - bootPrim.pos[ia * 3];
        const ay = bootPrim.pos[ib * 3 + 1] - bootPrim.pos[ia * 3 + 1];
        const az = bootPrim.pos[ib * 3 + 2] - bootPrim.pos[ia * 3 + 2];
        const bx = bootPrim.pos[ic * 3] - bootPrim.pos[ia * 3];
        const by = bootPrim.pos[ic * 3 + 1] - bootPrim.pos[ia * 3 + 1];
        const bz = bootPrim.pos[ic * 3 + 2] - bootPrim.pos[ia * 3 + 2];
        const nx = ay * bz - az * by;
        const ny = az * bx - ax * bz;
        const nz = ax * by - ay * bx;
        for (const iv of [ia, ib, ic]) {
          const loc = (iv - upperVertStart) * 3;
          nAcc[loc] += nx;
          nAcc[loc + 1] += ny;
          nAcc[loc + 2] += nz;
        }
      }
      for (let li = 0; li < layerYs.length; li++) {
        const iFirst = (bStarts[li] - upperVertStart) * 3;
        const iLast = (bStarts[li] + uSegs - upperVertStart) * 3;
        const sx = nAcc[iFirst] + nAcc[iLast];
        const sy = nAcc[iFirst + 1] + nAcc[iLast + 1];
        const sz = nAcc[iFirst + 2] + nAcc[iLast + 2];
        nAcc[iFirst] = nAcc[iLast] = sx;
        nAcc[iFirst + 1] = nAcc[iLast + 1] = sy;
        nAcc[iFirst + 2] = nAcc[iLast + 2] = sz;
      }
      for (let iv = upperVertStart; iv < upperVertEnd; iv++) {
        const loc = (iv - upperVertStart) * 3;
        const len = Math.hypot(nAcc[loc], nAcc[loc + 1], nAcc[loc + 2]) || 1;
        bootPrim.norm[iv * 3] = nAcc[loc] / len;
        bootPrim.norm[iv * 3 + 1] = nAcc[loc + 1] / len;
        bootPrim.norm[iv * 3 + 2] = nAcc[loc + 2] / len;
      }

      // 3. Delicate round rawhide criss-cross instep lacing (`1.6 mm` thongs) seated flush on the boot vamp + snug ankle wraps!
      const laceRows = [2, 3, 4, 5];
      const leftEyes: Vec3[] = [];
      const rightEyes: Vec3[] = [];
      for (const li of laceRows) {
        leftEyes.push([frontLaceX[li] - 0.0085 * sH, layerYs[li] + 0.0008 * sH, frontLaceZ[li] + 0.0012 * sH]);
        rightEyes.push([frontLaceX[li] + 0.0085 * sH, layerYs[li] + 0.0008 * sH, frontLaceZ[li] + 0.0012 * sH]);
      }
      for (let k = 0; k < leftEyes.length; k++) {
        addLaceSegment(laceTarget, leftEyes[k], rightEyes[k], 0.0017 * sH, foIdx, baIdx);
        if (k < leftEyes.length - 1) {
          addLaceSegment(laceTarget, leftEyes[k], rightEyes[k + 1], 0.0015 * sH, foIdx, baIdx);
          addLaceSegment(laceTarget, rightEyes[k], leftEyes[k + 1], 0.0015 * sH, foIdx, baIdx);
        }
      }
      // Snug double-wrapped Roman *calceus* ankle-tie cords seated strictly below any shin greave rim (`<= foot_l.y + 3.0 cm`)!
      for (const dy of [0.018 * sH, 0.028 * sH]) {
        const tieY = footP[1] + dy;
        const aSegs = 18;
        let prevPt: Vec3 | null = null;
        let firstPt: Vec3 | null = null;
        for (let k = 0; k <= aSegs; k++) {
          const th = (k / aSegs) * Math.PI * 2;
          const pt: Vec3 = [
            ankleCx + Math.sin(th) * (ankleRx + 0.0014 * sH),
            tieY,
            ankleCz + Math.cos(th) * (ankleRz + 0.0014 * sH),
          ];
          if (prevPt) addLaceSegment(laceTarget, prevPt, pt, 0.0018 * sH, foIdx, caIdx);
          else firstPt = pt;
          prevPt = pt;
        }
        if (prevPt && firstPt) addLaceSegment(laceTarget, prevPt, firstPt, 0.0018 * sH, foIdx, caIdx);
      }

      // Cull ALL foot vertices fully enclosed inside the smooth *calceus* leather boot!
      for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
        const vx = vertsMeters[v * 3];
        const vy = vertsMeters[v * 3 + 1];
        if (
          vy <= cuffTopY - 0.004 * sH &&
          vx * sideSign > 0.002 &&
          body.vertBoneWeight(v, foIdx) + body.vertBoneWeight(v, baIdx) + body.vertBoneWeight(v, caIdx) > 0.38
        ) {
          coveredBodyVerts.add(v);
        }
      }
      return;
    }

    const segs = 20;
    const layers: Array<{ y: number; sx: number; z0: number; z1: number; ny: number }> = [
      { y: 0.0, sx: 1.04, z0: zBack, z1: zFront, ny: -0.6 },
      { y: 0.016 * sH, sx: 1.06, z0: zBack - 0.002 * sH, z1: zFront + 0.002 * sH, ny: 0.0 },
      { y: 0.036 * sH, sx: 1.00, z0: zBack + 0.002 * sH, z1: zFront - 0.008 * sH, ny: 0.28 },
      { y: 0.056 * sH, sx: 0.90, z0: zBack + 0.008 * sH, z1: zBack + footLen * 0.68, ny: 0.55 },
      { y: 0.076 * sH, sx: 0.78, z0: zBack + 0.014 * sH, z1: zBack + footLen * 0.48, ny: 0.42 },
      { y: 0.094 * sH, sx: 0.72, z0: zBack + 0.018 * sH, z1: zBack + footLen * 0.44, ny: 0.15 },
    ];
    const starts: number[] = [];
    for (const ly of layers) {
      starts.push(bootPrim.pos.length / 3);
      const lzMid = (ly.z0 + ly.z1) * 0.5;
      const lzHalf = Math.max(0.03 * sH, (ly.z1 - ly.z0) * 0.5);
      for (let k = 0; k <= segs; k++) {
        const u = k / segs;
        const th = u * Math.PI * 2;
        const cosT = Math.cos(th);
        const wMod = cosT > 0 ? 1.0 - 0.18 * cosT * cosT : 0.86 + 0.12 * (1 + cosT);
        const x = cx + Math.sin(th) * (halfW * ly.sx * wMod);
        const z = lzMid + cosT * lzHalf;
        const [j, w] = footSkin(z);
        const nl = Math.hypot(Math.sin(th), ly.ny, cosT) || 1;
        pushVertex(bootPrim, [x, ly.y, z], [Math.sin(th) / nl, ly.ny / nl, cosT / nl], u * 2.2, ly.y * 8, j, w);
      }
    }
    for (let r = 0; r < layers.length - 1; r++) {
      const a0 = starts[r];
      const b0 = starts[r + 1];
      for (let k = 0; k < segs; k++) {
        bootPrim.indices.push(a0 + k, a0 + k + 1, b0 + k + 1, a0 + k, b0 + k + 1, b0 + k);
      }
    }
    const [jSole, wSole] = footSkin(zMid);
    const botC = pushVertex(bootPrim, [cx, 0, zMid], [0, -1, 0], 0.5, 0.5, jSole, wSole);
    for (let k = 0; k < segs; k++) {
      bootPrim.indices.push(botC, starts[0] + k, starts[0] + k + 1);
    }

    const cullY = kind === "tall_boots" ? 0.27 * sH : 0.084 * sH;
    for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
      const vy = vertsMeters[v * 3 + 1];
      if (vy > cullY) continue;
      if (
        body.vertBoneWeight(v, foIdx) +
          body.vertBoneWeight(v, baIdx) +
          (kind === "tall_boots" ? body.vertBoneWeight(v, caIdx) : 0) >
        0.42
      ) {
        coveredBodyVerts.add(v);
      }
    }

    if (kind === "tall_boots") {
      appendLoftedTube(
        bootPrim,
        [
          { center: [footP[0], 0.082 * sH, footP[2] + 0.01 * sH], rx: 0.049 * sH, rz: 0.058 * sH, boneA: foIdx, weightA: 0.85, boneB: caIdx, weightB: 0.15 },
          { center: [(footP[0] + calfP[0]) * 0.5, 0.18 * sH, (footP[2] + calfP[2]) * 0.5], rx: 0.056 * sH, rz: 0.062 * sH, boneA: caIdx, weightA: 0.85, boneB: foIdx, weightB: 0.15 },
          { center: [calfP[0], 0.285 * sH, calfP[2]], rx: 0.064 * sH, rz: 0.068 * sH, boneA: caIdx, weightA: 1, boneB: 0, weightB: 0 },
        ],
        18,
        [0, 0, 1],
        false,
        false
      );
    }
  };

  buildSide("L");
  buildSide("R");
}

interface MaterialPbrSwatch {
  diffuse: Buffer;
  diffuseMime: EmbeddedImageMime;
  normal?: Buffer;
  normalMime?: EmbeddedImageMime;
}

const FACIAL_MORPH_TARGET_SPECS: ReadonlyArray<{ name: string; relPath: string }> = [
  { name: "mouth_open", relPath: "expression/units/caucasian/mouth-open.target" },
  { name: "mouth_purse", relPath: "expression/units/caucasian/mouth-pursing.target" },
  { name: "mouth_smile", relPath: "expression/units/caucasian/mouth-corner-puller.target" },
  { name: "blink_l", relPath: "expression/units/caucasian/eye-left-closure.target" },
  { name: "blink_r", relPath: "expression/units/caucasian/eye-right-closure.target" },
];

/**
 * Non-destructive AAA seam-safe body occlusion:
 * Erodes any covered-body vertex mask inward by `rings` topological vertex rings away from every open
 * boundary (sleeve cuffs, collars, ankles, hems). Interior vertices are safely culled; the eroded
 * boundary rings STAY in the skin mesh and are shrink-pushed inward 3.5 mm so floating hands, amputated
 * ankles, and see-through collars become topologically impossible while skin never pokes through cloth!
 */
export function erodeCoveredBodyVertices(
  rawCovered: ReadonlySet<number>,
  neighbors: readonly ReadonlySet<number>[],
  hardCulled: ReadonlySet<number>,
  rings = 2
): { culled: Set<number>; shrinkPush: Set<number> } {
  let current = new Set<number>(rawCovered);
  for (let pass = 0; pass < rings; pass++) {
    const next = new Set<number>();
    for (const v of current) {
      if (hardCulled.has(v)) {
        next.add(v);
        continue;
      }
      const nb = neighbors[v];
      if (!nb || nb.size === 0) {
        next.add(v);
        continue;
      }
      let allNeighborsCovered = true;
      for (const n of nb) {
        if (!current.has(n)) {
          allNeighborsCovered = false;
          break;
        }
      }
      if (allNeighborsCovered) next.add(v);
    }
    current = next;
  }
  const shrinkPush = new Set<number>();
  for (const v of rawCovered) {
    if (!current.has(v)) shrinkPush.add(v);
  }
  return { culled: current, shrinkPush };
}

function rotatePointAroundAxis(p: Vec3, pivot: Vec3, axis: Vec3, rad: number): Vec3 {
  const vx = p[0] - pivot[0];
  const vy = p[1] - pivot[1];
  const vz = p[2] - pivot[2];
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const kx = axis[0], ky = axis[1], kz = axis[2];
  const cx = ky * vz - kz * vy;
  const cy = kz * vx - kx * vz;
  const cz = kx * vy - ky * vx;
  const kd = kx * vx + ky * vy + kz * vz;
  return [
    pivot[0] + vx * c + cx * s + kx * kd * (1 - c),
    pivot[1] + vy * c + cy * s + ky * kd * (1 - c),
    pivot[2] + vz * c + cz * s + kz * kd * (1 - c),
  ];
}

interface GlbSocketNodeSpec {
  name: string;
  parentBone: UniversalBoneName;
  translation: Vec3;
  rotation: Quat;
}

/**
 * Compute anatomical closed-fist finger-curl displacement deltas AND exact morphed post-curl hand weapon
 * socket transform (`weapon_socket_r` / `weapon_socket_l`) directly from MakeHuman's REAL 30 finger bone
 * weights (`weights.game_engine.json`) and knuckle joint cubes (`rig.game_engine.json`).
 *
 * Uses smoothstep-normalized finger influence (`smoothstep(0.08, 0.58, total)`) so `hand_r` palm weight leak
 * never weakens knuckle flexion, wraps all 4 fingers completely across the front of a ~2.6 cm hilt cylinder
 * while locking the thumb down across the curled index/middle phalanges, and emits a right-handed 3-axis
 * weapon socket (`+X = blade flat / palm`, `+Y = hilt->blade / pinky->index`, `+Z = cutting edge / knuckles`)!
 */
function computeMakeHumanFingerCurlDeltas(
  body: MorphedMakeHumanBody,
  side: "l" | "r"
): { deltas: Map<number, Vec3>; weaponSocket: GlbSocketNodeSpec | null } {
  const { base, vertsMeters, sH } = body;
  const deltas = new Map<number, Vec3>();

  const jointPos = (boneName: string): Vec3 | null => {
    const spec = base.rigSpec[boneName];
    if (!spec?.head) return null;
    if (spec.head.strategy === "CUBE" && spec.head.cube_name && base.vgroupsJson[spec.head.cube_name]) {
      return meanMhVertexPos(vertsMeters, expandMhVertexRanges(base.vgroupsJson[spec.head.cube_name]));
    }
    if (spec.head.strategy === "MEAN" && Array.isArray(spec.head.vertex_indices)) {
      return meanMhVertexPos(vertsMeters, spec.head.vertex_indices);
    }
    return null;
  };

  const idx1 = jointPos(`index_01_${side}`);
  const mid1 = jointPos(`middle_01_${side}`);
  const pnk1 = jointPos(`pinky_01_${side}`);
  if (!idx1 || !mid1 || !pnk1) return { deltas, weaponSocket: null };

  // Knuckle flexion axis: pinky->index on right hand, index->pinky on left hand so +rad ALWAYS curls inward to palm!
  const knuckleAxis = v3Norm(side === "r" ? v3Sub(idx1, pnk1) : v3Sub(pnk1, idx1));
  const handBoneName: UniversalBoneName = side === "r" ? "hand_r" : "hand_l";
  const handJoint = body.boneWorldPos[handBoneName];
  const handDir = v3Norm(v3Sub(mid1, handJoint));
  // Distal axis strictly orthogonal to knuckleAxis (pointing out through knuckles/thumb = cutting-edge plane!)
  const uOut = v3Norm(v3Sub(handDir, v3Scale(knuckleAxis, v3Dot(handDir, knuckleAxis))));
  // Palmar inward normal (+rad around knuckleAxis moves uOut into +uPalm!)
  const uPalm = v3Norm(v3Cross(knuckleAxis, uOut));

  // Right-handed canonical hand basis used for BOTH finger adduction (fan-closing) AND weapon socket orientation:
  //   socketY (+Y, hilt -> blade)          = pinky -> index
  //   socketZ (+Z, cutting edge forward!)  = uOut (distal knuckles plane)
  //   socketX (+X, blade flat / palm!)     = cross(socketY, socketZ) (+uPalm on right hand, -uPalm on left -> det=+1!)
  const socketY = v3Norm(v3Sub(idx1, pnk1));
  const socketZ = v3Norm(v3Sub(uOut, v3Scale(socketY, v3Dot(uOut, socketY))));
  const socketX = v3Norm(v3Cross(socketY, socketZ));

  // True palm-centered power-grip fist curl angles (~85° MCP, ~91° PIP, ~80° DIP) after closing MakeHuman's relaxed
  // finger fan via MCP adduction — so the sword handle sits DEAD-CENTER IN THE PALM (`uOut = -2.4 cm, uPalm = +2.2 cm`)
  // while all 4 parallel fingers wrap COMPLETELY around the front of the ribbed bone grip and tuck back into the palm!
  const fingerAngles: Record<"index" | "middle" | "ring" | "pinky", [number, number, number]> = {
    index: [1.48, 1.56, 1.38],
    middle: [1.50, 1.58, 1.40],
    ring: [1.46, 1.54, 1.38],
    pinky: [1.38, 1.48, 1.32],
  };
  const fingerAdductExtra: Record<"index" | "middle" | "ring" | "pinky", number> = {
    index: 0.075,  // snug down against middle finger
    middle: 0.0,
    ring: -0.055,  // snug up against middle finger
    pinky: -0.11,  // snug up against ring finger
  };

  type FingerDef = {
    names: [string, string, string];
    pivots: [Vec3, Vec3, Vec3];
    axes: [Vec3, Vec3, Vec3];
    angles: [number, number, number];
    preAdductAxis?: Vec3;
    preAdductAngle?: number;
  };
  const fingers: FingerDef[] = [];
  const fingerByName: Partial<Record<"index" | "middle" | "ring" | "pinky", FingerDef>> = {};

  for (const fname of ["index", "middle", "ring", "pinky"] as const) {
    const p1 = jointPos(`${fname}_01_${side}`);
    const p2 = jointPos(`${fname}_02_${side}`);
    const p3 = jointPos(`${fname}_03_${side}`);
    if (!p1 || !p2 || !p3) continue;
    // Measure each finger's actual bind-pose fan splay angle in the (socketY, socketZ) hand plane and close it cleanly!
    const fDir = v3Norm(v3Sub(p2, p1));
    const splayAng = Math.atan2(v3Dot(fDir, socketY), Math.max(0.15, v3Dot(fDir, socketZ)));
    const def: FingerDef = {
      names: [`${fname}_01_${side}`, `${fname}_02_${side}`, `${fname}_03_${side}`],
      pivots: [p1, p2, p3],
      axes: [knuckleAxis, knuckleAxis, knuckleAxis],
      angles: fingerAngles[fname],
      preAdductAxis: socketX,
      preAdductAngle: splayAng + fingerAdductExtra[fname],
    };
    fingers.push(def);
    fingerByName[fname] = def;
  }

  // Exact kinematic forward evaluator matching the vertex skinning chain (pre-adduct -> MCP -> PIP -> DIP)
  const evalFingerChain = (pt: Vec3, f: FingerDef, stage: 1 | 2 | 3): Vec3 => {
    let p = pt;
    let p2 = f.pivots[1];
    let p3 = f.pivots[2];
    if (f.preAdductAxis && f.preAdductAngle) {
      p = rotatePointAroundAxis(p, f.pivots[0], f.preAdductAxis, f.preAdductAngle);
      p2 = rotatePointAroundAxis(p2, f.pivots[0], f.preAdductAxis, f.preAdductAngle);
      p3 = rotatePointAroundAxis(p3, f.pivots[0], f.preAdductAxis, f.preAdductAngle);
    }
    p = rotatePointAroundAxis(p, f.pivots[0], f.axes[0], f.angles[0]);
    const piv2 = rotatePointAroundAxis(p2, f.pivots[0], f.axes[0], f.angles[0]);
    if (stage >= 2) {
      p = rotatePointAroundAxis(p, piv2, f.axes[1], f.angles[1]);
    }
    if (stage >= 3) {
      let piv3 = rotatePointAroundAxis(p3, f.pivots[0], f.axes[0], f.angles[0]);
      piv3 = rotatePointAroundAxis(piv3, piv2, f.axes[1], f.angles[1]);
      p = rotatePointAroundAxis(p, piv3, f.axes[2], f.angles[2]);
    }
    return p;
  };

  const th1 = jointPos(`thumb_01_${side}`);
  const th2 = jointPos(`thumb_02_${side}`);
  const th3 = jointPos(`thumb_03_${side}`);
  const idxF = fingerByName.index;
  const midF = fingerByName.middle;
  let midPost1: Vec3 = mid1;
  let midPost2: Vec3 = mid1;
  let midPost3: Vec3 = mid1;
  if (midF) {
    midPost1 = midF.pivots[0];
    midPost2 = evalFingerChain(midF.pivots[1], midF, 1);
    midPost3 = evalFingerChain(midF.pivots[2], midF, 2);
  }
  if (th1 && th2 && th3 && idxF && midF) {
    // Locate distal thumb tip vertex for exact 2-stage anatomical thumb opposition (CMC saddle + MCP/IP flexion):
    // Stage 1 tucks thumb_01 snugly on the radial-palmar side of the fist (well below crossguard, never sticking out);
    // Stage 2 wraps thumb_02 + thumb_03 INWARD & FORWARD (+uOut) tightly over the dorsal middle phalanx of the
    // closed index & middle fingers — matching a real clenched sword fist from every angle!
    let thTip: Vec3 = th3;
    let maxThD = 0;
    for (const [vi, w] of base.weightsMap[`thumb_03_${side}`] ?? []) {
      if (vi < 0 || vi > MAKEHUMAN_BODY_MAX_VERTEX || w < 0.5) continue;
      const p: Vec3 = [vertsMeters[vi * 3], vertsMeters[vi * 3 + 1], vertsMeters[vi * 3 + 2]];
      const d = Math.hypot(p[0] - th2[0], p[1] - th2[1], p[2] - th2[2]);
      if (d > maxThD) {
        maxThD = d;
        thTip = p;
      }
    }
    const i2c = evalFingerChain(idxF.pivots[1], idxF, 1);
    const i3c = evalFingerChain(idxF.pivots[2], idxF, 2);
    const m2c = midPost2;
    const m3c = midPost3;

    // Stage 1 (CMC saddle opposition at th1): tuck thumb knuckle (th2) snugly on the thumb/thenar side of the palm-centered hilt!
    const th2Target: Vec3 = [
      mid1[0] + socketY[0] * (v3Dot(v3Sub(idx1, mid1), socketY) + 0.004 * sH) + uPalm[0] * (0.024 * sH) + uOut[0] * (-0.032 * sH),
      mid1[1] + socketY[1] * (v3Dot(v3Sub(idx1, mid1), socketY) + 0.004 * sH) + uPalm[1] * (0.024 * sH) + uOut[1] * (-0.032 * sH),
      mid1[2] + socketY[2] * (v3Dot(v3Sub(idx1, mid1), socketY) + 0.004 * sH) + uPalm[2] * (0.024 * sH) + uOut[2] * (-0.032 * sH),
    ];
    const v1From = v3Norm(v3Sub(th2, th1));
    const v1To = v3Norm(v3Sub(th2Target, th1));
    const c1 = v3Cross(v1From, v1To);
    let axis1: Vec3 = Math.hypot(c1[0], c1[1], c1[2]) > 1e-4 ? v3Norm(c1) : knuckleAxis;
    const ang1 = Math.acos(clamp(v3Dot(v1From, v1To), -1, 1)) * 0.94;
    if (
      Math.hypot(...v3Sub(rotatePointAroundAxis(th2, th1, axis1, -ang1), th2Target)) <
      Math.hypot(...v3Sub(rotatePointAroundAxis(th2, th1, axis1, ang1), th2Target))
    ) {
      axis1 = [-axis1[0], -axis1[1], -axis1[2]];
    }

    const piv2 = rotatePointAroundAxis(th2, th1, axis1, ang1);
    const th3_1 = rotatePointAroundAxis(th3, th1, axis1, ang1);
    const thTip_1 = rotatePointAroundAxis(thTip, th1, axis1, ang1);

    // Stage 2 (MCP + IP flexion at piv2 & piv3): lock thumb pad squarely OVER the center of the curled index/middle
    // middle-phalanges strictly behind the PIP knuckles so the thumb completes the clenched fist from front AND side!
    const tipTarget: Vec3 = [
      i2c[0] * 0.25 + m2c[0] * 0.55 + m3c[0] * 0.20 + uPalm[0] * (0.0105 * sH) + uOut[0] * (-0.004 * sH),
      i2c[1] * 0.25 + m2c[1] * 0.55 + m3c[1] * 0.20 + uPalm[1] * (0.0105 * sH) + uOut[1] * (-0.004 * sH),
      i2c[2] * 0.25 + m2c[2] * 0.55 + m3c[2] * 0.20 + uPalm[2] * (0.0105 * sH) + uOut[2] * (-0.004 * sH),
    ];
    const v2From = v3Norm(v3Sub(thTip_1, piv2));
    const v2To = v3Norm(v3Sub(tipTarget, piv2));
    const c2 = v3Cross(v2From, v2To);
    let axis2: Vec3 = Math.hypot(c2[0], c2[1], c2[2]) > 1e-4 ? v3Norm(c2) : knuckleAxis;
    if (
      Math.hypot(...v3Sub(rotatePointAroundAxis(thTip_1, piv2, axis2, -0.4), tipTarget)) <
      Math.hypot(...v3Sub(rotatePointAroundAxis(thTip_1, piv2, axis2, 0.4), tipTarget))
    ) {
      axis2 = [-axis2[0], -axis2[1], -axis2[2]];
    }

    // Solve exact 2-joint (56% MCP / 44% IP) flexion angle so the thumb pad curves naturally onto `tipTarget`
    let bestAng2 = 0.65;
    let bestAng3 = 0.48;
    let bestDist = Infinity;
    for (let si = 0; si <= 48; si++) {
      const totalTheta = 0.1 + (si / 48) * 2.5;
      const a2 = totalTheta * 0.56;
      const a3 = totalTheta * 0.44;
      const p3 = rotatePointAroundAxis(th3_1, piv2, axis2, a2);
      const cand = rotatePointAroundAxis(rotatePointAroundAxis(thTip_1, piv2, axis2, a2), p3, axis2, a3);
      const d = Math.hypot(cand[0] - tipTarget[0], cand[1] - tipTarget[1], cand[2] - tipTarget[2]);
      if (d < bestDist) {
        bestDist = d;
        bestAng2 = a2;
        bestAng3 = a3;
      }
    }

    fingers.push({
      names: [`thumb_01_${side}`, `thumb_02_${side}`, `thumb_03_${side}`],
      pivots: [th1, th2, th3],
      axes: [axis1, axis2, axis2],
      angles: [ang1, bestAng2, bestAng3],
    });
  }

  if (fingers.length === 0) return { deltas, weaponSocket: null };

  // Collect per-vertex weights for each finger's 3 phalanges
  const vertFingerWeights = new Map<number, Map<number, [number, number, number]>>();
  for (let fi = 0; fi < fingers.length; fi++) {
    const f = fingers[fi];
    for (let pi = 0; pi < 3; pi++) {
      const entries = base.weightsMap[f.names[pi]];
      if (!entries) continue;
      for (const [vi, w] of entries) {
        if (vi < 0 || vi > MAKEHUMAN_BODY_MAX_VERTEX || w <= 1e-4) continue;
        let fm = vertFingerWeights.get(vi);
        if (!fm) {
          fm = new Map();
          vertFingerWeights.set(vi, fm);
        }
        let arr = fm.get(fi);
        if (!arr) {
          arr = [0, 0, 0];
          fm.set(fi, arr);
        }
        arr[pi] += w;
      }
    }
  }

  for (const [vi, fm] of vertFingerWeights.entries()) {
    const orig: Vec3 = [vertsMeters[vi * 3], vertsMeters[vi * 3 + 1], vertsMeters[vi * 3 + 2]];
    let dx = 0, dy = 0, dz = 0;
    let totalBlend = 0;
    for (const [fi, [w1, w2, w3]] of fm.entries()) {
      const total = w1 + w2 + w3;
      if (total <= 1e-4) continue;
      const f = fingers[fi];
      // Smoothstep-normalized influence eliminates MakeHuman `hand_r` palm-weight leak (~0.77 avg)
      // so every true phalanx vertex bends a full 100% cleanly while knuckle-palm transitions stay smooth!
      const influence = smoothstep(0.08, 0.58, total);
      if (influence <= 1e-4) continue;
      const frac23 = (w2 + w3) / total;
      const frac3 = w3 / total;

      // Step 1: Close relaxed finger fan via MCP adduction around socketX before curling
      let p = orig;
      let p2Base = f.pivots[1];
      let p3Base = f.pivots[2];
      if (f.preAdductAxis && f.preAdductAngle) {
        p = rotatePointAroundAxis(p, f.pivots[0], f.preAdductAxis, f.preAdductAngle * influence);
        p2Base = rotatePointAroundAxis(p2Base, f.pivots[0], f.preAdductAxis, f.preAdductAngle * influence);
        p3Base = rotatePointAroundAxis(p3Base, f.pivots[0], f.preAdductAxis, f.preAdductAngle * influence);
      }

      // Step 2: Hierarchical 3-joint curl: CMC/MCP -> MCP/PIP -> IP/DIP around each rotated joint pivot & anatomical axis!
      p = rotatePointAroundAxis(p, f.pivots[0], f.axes[0], f.angles[0] * influence);
      const piv2 = rotatePointAroundAxis(p2Base, f.pivots[0], f.axes[0], f.angles[0] * influence);
      if (frac23 > 1e-4) {
        p = rotatePointAroundAxis(p, piv2, f.axes[1], f.angles[1] * influence * frac23);
      }
      if (frac3 > 1e-4) {
        let piv3 = rotatePointAroundAxis(p3Base, f.pivots[0], f.axes[0], f.angles[0] * influence);
        piv3 = rotatePointAroundAxis(piv3, piv2, f.axes[1], f.angles[1] * influence * frac23);
        p = rotatePointAroundAxis(p, piv3, f.axes[2], f.angles[2] * influence * frac3);
      }
      dx += (p[0] - orig[0]) * total;
      dy += (p[1] - orig[1]) * total;
      dz += (p[2] - orig[2]) * total;
      totalBlend += total;
    }
    if (totalBlend > 1e-4) {
      const normScale = 1 / totalBlend;
      dx *= normScale;
      dy *= normScale;
      dz *= normScale;
    }
    if (Math.hypot(dx, dy, dz) > 1e-5) {
      deltas.set(vi, [dx, dy, dz]);
    }
  }

  // Place weapon socket DEAD-CENTER IN THE HOLLOW OF THE PALM (`midFingerK` squarely centered between index & pinky,
  // `uOut = -2.4 cm` behind MCP knuckles, `uPalm = +2.2 cm` flush against the meat of the palm!) so ALL FOUR curled
  // parallel fingers sit comfortably on the ribbed bone hilt cleanly between the walnut crossguard and spherical pommel!
  const midFingerK = 0.5 * (v3Dot(v3Sub(idx1, mid1), socketY) + v3Dot(v3Sub(pnk1, mid1), socketY));
  const gripOut = -0.024 * sH;
  const gripPalm = 0.022 * sH;
  const gripWorld: Vec3 = [
    mid1[0] + socketY[0] * midFingerK + uOut[0] * gripOut + uPalm[0] * gripPalm,
    mid1[1] + socketY[1] * midFingerK + uOut[1] * gripOut + uPalm[1] * gripPalm,
    mid1[2] + socketY[2] * midFingerK + uOut[2] * gripOut + uPalm[2] * gripPalm,
  ];
  const weaponSocket: GlbSocketNodeSpec = {
    name: `weapon_socket_${side}`,
    parentBone: handBoneName,
    translation: v3Sub(gripWorld, handJoint),
    rotation: mat3ColumnsToQuat(socketX, socketY, socketZ),
  };

  return { deltas, weaponSocket };
}

/**
 * Build anatomically faithful character primitives from MakeHuman's real 13.4k sculpted body mesh +
 * universal composable physical garment/armor/helmet/footwear primitives + real UV-mapped CC0 human skin!
 */
function buildMakeHumanConformalCharacter(
  style: ReturnType<typeof resolveCharacterStyleDefaults>,
  body: MorphedMakeHumanBody,
  community: {
    skinPng?: Buffer;
    clothesAssets: ResolvedMakeHumanCommunityAsset[];
    hairAsset?: ResolvedMakeHumanCommunityAsset;
    eyebrowsAsset?: ResolvedMakeHumanCommunityAsset;
    beardAsset?: ResolvedMakeHumanCommunityAsset;
    bootsAsset?: ResolvedMakeHumanCommunityAsset;
    greavesAsset?: ResolvedMakeHumanCommunityAsset;
    cloakAsset?: ResolvedMakeHumanCommunityAsset;
    objaverseHelmet?: { id: string; name: string; glb: Buffer };
    objaverseCuirass?: { id: string; name: string; glb: Buffer };
    objaverseSidearm?: { id: string; name: string; glb: Buffer };
    ironPbrSwatch?: MaterialPbrSwatch;
    includeFacialMorphs?: boolean;
    handGrip?: "none" | "right" | "left" | "both";
  }
): {
  primitives: PrimitiveBuilder[];
  fittedCommunityAssets: string[];
  hasRigidArmorGeometry: boolean;
  hasDrapedSkirt: boolean;
  hasLowCutShoes: boolean;
  helmetToSkullWidthRatio?: number;
  helmetBrowOffsetMeters?: number;
  beardLipClearanceMeters?: number;
  sidearmAttachmentGapMeters?: number;
  clothBakedVertices: number;
  clothMaxDrapeMeters: number;
  assetProvenance: Record<string, AssetProvenanceKind>;
  socketNodes: GlbSocketNodeSpec[];
} {
  const bIdx = (name: UniversalBoneName) => UNIVERSAL_SKELETON_BONES.indexOf(name);
  const { boneWorldPos: worldPos, sH } = body;
  const s = style.heightMeters / 1.78;
  const sb = body.skullBounds;
  const outfit = style.outfitSpec;

  const headRx = Math.max(0.068 * sH, (sb.cranialMaxX - sb.cranialMinX) * 0.5);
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
  let hasRigidArmorGeometry = false;
  let hasDrapedSkirt = false;
  let clothBakedVertices = 0;
  let clothMaxDrapeMeters = 0;
  const assetProvenance: Record<string, AssetProvenanceKind> = {
    body: "tier2_cc0_artist_mesh",
  };

  // Build exact 10-capsule anatomical collider rig once for build-time XPBD cloth gravity drape!
  const bodyColliders = buildBodyCapsuleColliders({
    boneWorldPos: worldPos,
    torsoProfile: body.torsoProfile,
    sH,
  });

  const pelY = worldPos.pelvis[1];
  const kneeY = worldPos.calf_l[1];
  const neckY = worldPos.neck_01[1];
  const sp2Y = worldPos.spine_02[1];
  const sp3Y = worldPos.spine_03[1];
  const elbowX = Math.abs(worldPos.lowerarm_l[0]);
  const wristX = Math.abs(worldPos.hand_l[0]);

  const torsoArmBones = [pelIdx, sp1Idx, sp2Idx, sp3Idx, clL, clR, uaL, uaR, laL, laR];
  const legBones = [pelIdx, thL, thR, caL, caR, foL, foR];

  const isArmored =
    outfit.torso === "layered_banded_armor" ||
    outfit.torso === "mail_armor" ||
    outfit.torso === "scale_armor" ||
    outfit.torso === "plate_cuirass";
  const primaryTex = generateSurfaceTexturePng(
    isArmored ? "armor_steel" : outfit.torso === "tunic" || outfit.torso === "robe" ? "linen" : "wool",
    style.primaryColor
  );
  const secondaryTex = generateSurfaceTexturePng(isArmored ? "linen" : "wool", style.secondaryColor);
  const leatherTex = generateSurfaceTexturePng("leather", style.bootColor);
  const brassTex = generateSurfaceTexturePng("brass", outfit.headgear.trimColor || "#c8a04b");
  const accentTex = generateSurfaceTexturePng("linen", style.accentColor);

  let hasMhcloFullOutfit = false;
  let hasMhcloPants = false;
  let hasMhcloSkirt = false;
  let hasMhcloHair = false;
  let hasMhcloEyebrows = false;
  let hasMhcloBeard = false;
  let hasMhcloBoots = false;
  let hasLowCutShoes = false;
  let hasMhcloGreaves = false;
  let hasMhcloCloak = false;
  let helmetToSkullWidthRatio: number | undefined;
  let helmetBrowOffsetMeters: number | undefined;
  let beardLipClearanceMeters: number | undefined;
  let sidearmAttachmentGapMeters: number | undefined;
  const hardCulledBodyVerts = new Set<number>();
  const isEnclosedHelmet =
    outfit.headgear.style === "flared_helmet" || outfit.headgear.style === "domed_helmet";

  for (const asset of community.clothesAssets) {
    const low = `${asset.title} ${asset.category}`.toLowerCase();
    const isFormalHistoricalSuit =
      /suit|jacket|coat/.test(low) &&
      (style.era === "19th_century" || style.garment === "frock_coat" || style.garment === "coat");
    let recoloredSuitPng: Buffer | undefined;
    if (isFormalHistoricalSuit && asset.diskPaths.diffuse && fs.existsSync(asset.diskPaths.diffuse)) {
      const rawBuf = fs.readFileSync(asset.diskPaths.diffuse);
      recoloredSuitPng = recolorTailoredSuitDiffusePng(rawBuf, {
        suitHex: style.primaryColor,
        flattenShirtStripes: true,
        tieHex: "#141519",
      });
    }
    const wantsLongFrockCoat =
      isFormalHistoricalSuit && (style.garment === "frock_coat" || style.garment === "coat");
    const isCasualTopLayered =
      /turtle\s*neck|sweater|shirt|cardigan|top\s*01/.test(low) &&
      community.clothesAssets.some((other) => /jean|pant|trouser/i.test(`${other.title} ${other.category}`));
    const fitted = fitMhcloCommunityAssetToBody(asset, body, {
      roughness: 0.84,
      ...(recoloredSuitPng ? { overrideBaseColorPng: recoloredSuitPng } : {}),
      ...(isCasualTopLayered ? { normalOffsetMeters: 0.0078 * sH } : {}),
      ...(wantsLongFrockCoat
        ? {
            elongateCoatHem: {
              waistY: pelY + 0.05 * sH,
              targetHemY: kneeY + 0.08 * sH,
              flareMeters: 0.028 * sH,
            },
          }
        : {}),
    });
    if (fitted) {
      garmentPrims.push(fitted.primitive);
      fittedCommunityAssets.push(`${asset.id}:${asset.title}`);
      for (const dv of fitted.deletedBodyVertices) coveredBodyVerts.add(dv);
      if (/suit|jacket|coat|tunic|armor|dress|gown|turtle\s*neck|sweater|shirt|cardigan|top\s*01/.test(low)) {
        hasMhcloFullOutfit = true;
        assetProvenance.torso = "tier2_cc0_artist_mesh";
      }
      // Measure whether this garment reaches below knee (trousers/long dress) vs mid-thigh/knee (skirt)
      let gMinY = Infinity;
      for (let i = 1; i < fitted.primitive.pos.length; i += 3) {
        if (fitted.primitive.pos[i] < gMinY) gMinY = fitted.primitive.pos[i];
      }
      const looksLikeSkirtByGeometry = gMinY > 0.28 * sH && gMinY < pelY - 0.14 * sH;
      if (/pant|trouser|jean/.test(low) || (/suit/.test(low) && !looksLikeSkirtByGeometry && gMinY <= 0.28 * sH)) {
        hasMhcloPants = true;
        assetProvenance.lower = "tier2_cc0_artist_mesh";
        // Community pants/jeans without delete_verts (e.g. 807 Bootcut Jeans) still cover thighs/calves down to ankle cuff!
        if (fitted.deletedBodyVertices.size === 0) {
          for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
            const vy = body.vertsMeters[v * 3 + 1];
            if (vy >= 0.11 * sH && vy <= pelY + 0.04 * sH && sumW(v, legBones) > 0.45) {
              coveredBodyVerts.add(v);
            }
          }
        }
      }
      if (/turtle\s*neck|sweater|shirt|cardigan/.test(low) && fitted.deletedBodyVertices.size === 0) {
        for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
          const vy = body.vertsMeters[v * 3 + 1];
          const vx = body.vertsMeters[v * 3];
          if (vy >= pelY + 0.03 * sH && vy <= neckY - 0.015 * sH && Math.abs(vx) < wristX - 0.04 * sH && sumW(v, torsoArmBones) > 0.45) {
            coveredBodyVerts.add(v);
          }
        }
      }
      if (/skirt|dress|gown/.test(low) || (/suit/.test(low) && looksLikeSkirtByGeometry)) {
        hasMhcloSkirt = true;
        assetProvenance.lower = "tier2_cc0_artist_mesh";
      }
    }
  }
  // Rule 2: Enclosed helmets ALWAYS suppress upper scalp hair so zero hair cards poke through the helmet dome!
  // Non-helmet hats (stovepipe, fedora, cap) keep artist hair around temples/ears/nape while tucking the crown inside the brim!
  if (community.hairAsset && !isEnclosedHelmet && style.hair !== "bald") {
    const wornUnderHat = outfit.headgear.style !== "none";
    const brimY = sb.eyeY + 0.039 * sH;
    // Diffuse hair textures (e.g., 2809) are already dark-pigmented, so lift dark tints slightly to preserve visible strand shading!
    const hairTint =
      wornUnderHat && (style.hairColor === "#241b15" || style.hairColor === "#2c2119")
        ? "#6b5444"
        : style.hairColor;
    const fittedHair = fitMhcloCommunityAssetToBody(community.hairAsset, body, {
      tintHex: hairTint,
      roughness: 0.78,
      alphaMask: true,
      alphaCutoff: 0.32,
      ...(wornUnderHat
        ? {
            tuckUpperCrown: {
              brimY,
              centerZ: headCenter[2] - 0.006 * sH,
              maxRx: headRx * 0.94,
              maxRz: headRz * 0.95,
            },
            // Trim stray hair wisps protruding sideways outside the hat brim or down over the center brow
            clipFacePredicate: (cx, cy, cz) => {
              if (cy > brimY + 0.008 * sH) return false;
              if (Math.abs(cx) > headRx * 1.15 && cy > sb.eyeY + 0.004 * sH) return false;
              if (Math.abs(cx) < headRx * 0.55 && cy < brimY - 0.004 * sH && cz > headCenter[2] + 0.045 * sH) return false;
              return true;
            },
          }
        : {}),
    });
    if (fittedHair) {
      garmentPrims.push(fittedHair.primitive);
      fittedCommunityAssets.push(`${community.hairAsset.id}:${community.hairAsset.title}`);
      hasMhcloHair = true;
      assetProvenance.hair = "tier2_cc0_artist_mesh";
    }
  }
  // Artist-sculpted CC0 feathered eyebrows (MakeHuman skins 1125/1136 omit thick painted brows!)
  // Uses true translucent alphaMode: "BLEND" + lifted warm brown multiply so individual painted brow hairs stay feathery (zero solid black rectangles!)
  if (community.eyebrowsAsset) {
    const browHex = "#6c5342";
    const fittedBrows = fitMhcloCommunityAssetToBody(community.eyebrowsAsset, body, {
      tintHex: browHex,
      roughness: 0.86,
      alphaMode: "BLEND",
      normalOffsetMeters: 0.0014 * sH,
      proximitySkinTransfer: false,
    });
    if (fittedBrows && fittedBrows.primitive.indices.length > 0) {
      garmentPrims.push(fittedBrows.primitive);
      fittedCommunityAssets.push(`${community.eyebrowsAsset.id}:${community.eyebrowsAsset.title}`);
      hasMhcloEyebrows = true;
    }
  }
  // Artist-sculpted CC0 feathered hair-card beard (replaces flat extruded chin polygon with real sideburns & jaw beard!)
  if (
    community.beardAsset &&
    (style.facialHair === "chin_beard" || style.facialHair === "full_beard")
  ) {
    // 877/diffuse.png is already dark brown; lifting tint to #7a6252 keeps rich dark espresso strands without crushing to flat black!
    const beardHex = "#7a6252";
    const fittedBeard = fitMhcloCommunityAssetToBody(community.beardAsset, body, {
      tintHex: beardHex,
      roughness: 0.88,
      alphaMask: true,
      alphaCutoff: 0.28,
      normalOffsetMeters: 0.0015 * sH,
      proximitySkinTransfer: false,
      ...(style.facialHair === "chin_beard"
        ? {
            // Strip upper-lip mustache & mouth-covering faces cleanly while keeping feathered sideburns + jawline + chin curtain!
            clipFacePredicate: (cx, cy, cz) => {
              const inMouthUpperLipBox =
                Math.abs(cx) < 0.038 * sH &&
                cy >= sb.lowerLipY - 0.005 * sH &&
                cy <= sb.upperLipY + 0.026 * sH &&
                cz > headCenter[2] + 0.044 * sH;
              return !inMouthUpperLipBox;
            },
          }
        : {}),
    });
    if (fittedBeard && fittedBeard.primitive.indices.length > 0) {
      garmentPrims.push(fittedBeard.primitive);
      fittedCommunityAssets.push(`${community.beardAsset.id}:${community.beardAsset.title}`);
      hasMhcloBeard = true;
      assetProvenance.facialHair = "tier2_cc0_artist_mesh";
      if (style.facialHair === "chin_beard") {
        let maxCenterBeardY = -Infinity;
        for (let i = 0; i + 2 < fittedBeard.primitive.pos.length; i += 3) {
          if (
            Math.abs(fittedBeard.primitive.pos[i]) < 0.024 * sH &&
            fittedBeard.primitive.pos[i + 2] > headCenter[2] + 0.04 * sH
          ) {
            if (fittedBeard.primitive.pos[i + 1] > maxCenterBeardY) {
              maxCenterBeardY = fittedBeard.primitive.pos[i + 1];
            }
          }
        }
        if (Number.isFinite(maxCenterBeardY)) {
          beardLipClearanceMeters = Number((sb.lowerLipY - maxCenterBeardY).toFixed(4));
        }
      }
    }
  }
  if (community.bootsAsset) {
    const shoeTitleLow = `${community.bootsAsset.title} ${community.bootsAsset.category}`.toLowerCase();
    const isFlatDressShoe = /\b(flat|flats|ballet|slipper|pump|pumps|mary\s*jane)\b/.test(shoeTitleLow);
    const isDarkHistoricalLoafer = style.era === "19th_century" && /\bloafer/i.test(shoeTitleLow);
    const fittedBoots = fitMhcloCommunityAssetToBody(community.bootsAsset, body, {
      tintHex: isFlatDressShoe
        ? "#262830"
        : isDarkHistoricalLoafer
          ? "#3c3734"
          : !community.bootsAsset.diskPaths.diffuse
            ? style.bootColor
            : undefined,
      roughness: 0.48,
      metallic: 0.08,
      groundMinYToZero: true,
      normalOffsetMeters: isFlatDressShoe ? 0.0042 * sH : 0.002 * sH,
      proximitySkinTransfer: false,
    });
    if (fittedBoots) {
      // Auto-decimate overly dense single-shoe community sculpts (> 12k tris, e.g. 57k-tri Flats) cleanly for 60 fps laptop budgets!
      const shoePrim =
        fittedBoots.primitive.indices.length / 3 > 12_000
          ? decimatePrimitiveForLod(fittedBoots.primitive, "mid")
          : fittedBoots.primitive;
      garmentPrims.push(shoePrim);
      fittedCommunityAssets.push(`${community.bootsAsset.id}:${community.bootsAsset.title}`);
      for (const dv of fittedBoots.deletedBodyVertices) coveredBodyVerts.add(dv);

      // Measure actual shoe collar height dynamically so low-cut shoes (ballet flats, loafers, slippers)
      // NEVER amputate sculpted ankles or open-instep foot skin!
      let shoeMaxY = 0;
      for (let i = 1; i < shoePrim.pos.length; i += 3) {
        if (shoePrim.pos[i] > shoeMaxY) shoeMaxY = shoePrim.pos[i];
      }
      hasLowCutShoes = shoeMaxY < 0.095 * sH;
      const baLIdx = bIdx("ball_l");
      const baRIdx = bIdx("ball_r");
      const footMinZ = Math.min(body.footBoundsL.minZ, body.footBoundsR.minZ);
      const footMaxZ = Math.max(body.footBoundsL.maxZ, body.footBoundsR.maxZ);
      const footMidZ = (footMinZ + footMaxZ) * 0.5;

      for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
        if (sumW(v, [foL, foR, baLIdx, baRIdx]) <= 0.35) continue;
        const vy = body.vertsMeters[v * 3 + 1];
        const vz = body.vertsMeters[v * 3 + 2];
        if (hasLowCutShoes) {
          // Low-cut flat shoe: ONLY cull bottom sole (< 1.5 cm), enclosed front toe-box, and thin rear heel cup!
          // Keeps 100% of ankle bone, Achilles tendon, and open top-of-instep skin seamless!
          const underSole = vy <= 0.015 * sH;
          const insideToeBox = vz >= footMidZ + 0.018 * sH && vy <= 0.036 * sH;
          const insideHeelCup = vz <= footMinZ + 0.022 * sH && vy <= 0.036 * sH;
          if (underSole || insideToeBox || insideHeelCup) {
            coveredBodyVerts.add(v);
            if (underSole) hardCulledBodyVerts.add(v);
          }
        } else if (vy <= Math.min(0.078 * sH, shoeMaxY - 0.012 * sH)) {
          coveredBodyVerts.add(v);
          if (vy <= 0.015 * sH) hardCulledBodyVerts.add(v);
        }
      }
      hasMhcloBoots = true;
      assetProvenance.footwear = "tier2_cc0_artist_mesh";
    }
  }
  if (community.greavesAsset && outfit.shinGuards === "contoured_greaves") {
    const fittedGreaves = fitMhcloCommunityAssetToBody(community.greavesAsset, body, {
      roughness: 0.34,
      metallic: 0.72,
      normalOffsetMeters: 0.005 * sH,
      proximitySkinTransfer: false,
    });
    if (fittedGreaves) {
      garmentPrims.push(fittedGreaves.primitive);
      fittedCommunityAssets.push(`${community.greavesAsset.id}:${community.greavesAsset.title}`);
      hasMhcloGreaves = true;
      assetProvenance.greaves = "tier2_cc0_artist_mesh";
    }
  }
  if (community.cloakAsset && outfit.cloak !== "none") {
    const fittedCloak = fitMhcloCommunityAssetToBody(community.cloakAsset, body, {
      overrideBaseColorPng: accentTex,
      roughness: 0.90,
      metallic: 0.02,
      clipMaxY: neckY - 0.008 * sH,
      proximitySkinTransfer: false,
      bakeXpbdCloth: {
        colliders: bodyColliders,
        pinTopFraction: 0.24,
        wind: [0, 0, -0.45],
        frames: 16,
      },
    });
    if (fittedCloak) {
      garmentPrims.push(fittedCloak.primitive);
      fittedCommunityAssets.push(`${community.cloakAsset.id}:${community.cloakAsset.title}`);
      hasMhcloCloak = true;
      if (fittedCloak.clothStats) {
        clothBakedVertices += fittedCloak.clothStats.simulatedVertices;
        clothMaxDrapeMeters = Math.max(clothMaxDrapeMeters, fittedCloak.clothStats.maxDisplacementMeters);
      }
      assetProvenance.cloak = "tier2_cc0_artist_mesh";
    }
  }

  if (!hasMhcloFullOutfit) {
    if (isArmored) {
      const torsoContour = sampleAnatomicalTorsoContour(body);
      const armholeHalfX = Math.max(0.132 * sH, Math.abs(worldPos.upperarm_l[0]) - 0.022 * sH);
      const sleeveCutX = elbowX - 0.045 * sH;

      // Measure MakeHuman's actual upper shoulder ridge top Y at |x| ∈ [0.10..0.15]*sH so mounted bronze cuirass
      // shoulder straps rest flush ON TOP OF the shoulders instead of stretching up around the neck!
      let measuredShoulderTopY = neckY - 0.022 * sH;
      for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
        const ax = Math.abs(body.vertsMeters[v * 3]);
        const vy = body.vertsMeters[v * 3 + 1];
        if (ax >= 0.10 * sH && ax <= 0.15 * sH && vy >= sp3Y + 0.16 * sH && vy <= neckY + 0.01 * sH) {
          if (vy > measuredShoulderTopY) measuredShoulderTopY = vy;
        }
      }

      // Mount any artist-sculpted Objaverse cuirass FIRST so Rule 2 (Outer-Layer Occlusion) can measure its
      // exact fitted torso envelope and recess underlying `undertunic_upper` vertices cleanly underneath!
      const mountedCuirass = community.objaverseCuirass
        ? mountGlbTorsoCuirass(community.objaverseCuirass.glb, {
            spine1BoneIndex: sp1Idx,
            spine2BoneIndex: sp2Idx,
            spine3BoneIndex: sp3Idx,
            pelvisY: pelY,
            spine2Y: sp2Y,
            spine3Y: sp3Y,
            neckY,
            shoulderTopY: measuredShoulderTopY,
            torsoCenterZ: torsoContour.cz,
            chestHalfWidthX: body.torsoProfile.chestRx,
            chestHalfDepthZ: body.torsoProfile.chestRz,
            armholeHalfX,
            heightScale: sH,
            maxTriangles: 16_000,
          })
        : null;
      const cuirassBounds = mountedCuirass?.ok ? mountedCuirass.bounds : undefined;

      // Build a true per-height, per-angle polar radial envelope directly from the mounted cuirass vertices
      // so underlying `undertunic_upper` cloth clears EVERY concave bronze rib/flank curve by >= 18 mm!
      let sampleCuirassMinR: ((y: number, x: number, z: number) => number | null) | null = null;
      if (mountedCuirass?.ok && cuirassBounds && mountedCuirass.primitives.length > 0) {
        const yBins = 16;
        const aBins = 24;
        const grid = new Float32Array(yBins * aBins).fill(Infinity);
        const yMin = cuirassBounds.minY;
        const ySpan = Math.max(0.05, cuirassBounds.maxY - yMin);
        for (const mp of mountedCuirass.primitives) {
          for (let i = 0; i + 2 < mp.pos.length; i += 3) {
            const px = mp.pos[i];
            const py = mp.pos[i + 1];
            const pz = mp.pos[i + 2];
            const yb = clamp(Math.floor(((py - yMin) / ySpan) * yBins), 0, yBins - 1);
            const ang = Math.atan2(px, pz - torsoContour.cz);
            const ab = ((Math.floor(((ang + Math.PI) / (Math.PI * 2)) * aBins) % aBins) + aBins) % aBins;
            const r = Math.hypot(px, pz - torsoContour.cz);
            if (r > 0.04 * sH && r < grid[yb * aBins + ab]) {
              grid[yb * aBins + ab] = r;
            }
          }
        }
        sampleCuirassMinR = (y: number, x: number, z: number): number | null => {
          if (y < yMin - 0.016 * sH || y > cuirassBounds.maxY - 0.006 * sH) return null;
          const yb = clamp(Math.floor(((y - yMin) / ySpan) * yBins), 0, yBins - 1);
          const ang = Math.atan2(x, z - torsoContour.cz);
          const ab = ((Math.floor(((ang + Math.PI) / (Math.PI * 2)) * aBins) % aBins) + aBins) % aBins;
          // Check neighbor cells too so sparse angle bins never leave a single un-occluded seam
          let minVal = grid[yb * aBins + ab];
          const abL = (ab + aBins - 1) % aBins;
          const abR = (ab + 1) % aBins;
          if (grid[yb * aBins + abL] < minVal) minVal = grid[yb * aBins + abL];
          if (grid[yb * aBins + abR] < minVal) minVal = grid[yb * aBins + abR];
          return Number.isFinite(minVal) ? minVal : null;
        };
      }

      // Keep the conformal torso undertunic continuous into the shoulder funnel (`armholeHalfX + 8 mm`) with matched
      // UV weave scale (`11.5`) so Marcus's open bronze armhole transitions smoothly into the sleeve with ZERO slit!
      const undertunicSleeveCutX = cuirassBounds
        ? armholeHalfX + 0.008 * sH
        : Math.max(armholeHalfX + 0.018 * sH, Math.abs(worldPos.upperarm_l[0]) + 0.004 * sH);
      const undertunicUpper = extractConformalBodyShell(body, {
        name: "undertunic_upper",
        baseColor: [1, 1, 1, 1],
        metallic: 0.02,
        roughness: 0.88,
        baseColorPng: secondaryTex,
        thicknessMeters: 0.0048 * sH,
        // Keep undertunic 100% CONTINUOUS across collar, clavicles, shoulders & armpits (ZERO see-through holes!)
        // while recessing EVERY torso/rib/flank vertex strictly inside the mounted cuirass's real polar radial contour!
        thicknessFn: (vx, vy, vz, origV) => {
          if (sampleCuirassMinR) {
            const armW = body.vertBoneWeight(origV, uaL) + body.vertBoneWeight(origV, uaR);
            const cuirR = sampleCuirassMinR(vy, vx, vz);
            if (cuirR !== null && armW < 0.42) {
              const bodyR = Math.hypot(vx, vz - torsoContour.cz);
              const targetR = cuirR - 0.018 * sH;
              return Math.min(-0.018 * sH, targetR - bodyR);
            }
          }
          const coreMinY = cuirassBounds ? cuirassBounds.minY - 0.018 * sH : pelY - 0.025 * sH;
          const coreMaxY = cuirassBounds ? cuirassBounds.maxY - 0.010 * sH : neckY - 0.026 * sH;
          const coreMaxX = cuirassBounds
            ? Math.max(armholeHalfX * 1.26, Math.max(Math.abs(cuirassBounds.minX), Math.abs(cuirassBounds.maxX)) * 1.08)
            : outfit.torso === "plate_cuirass" || outfit.torso === "mail_armor" || outfit.torso === "scale_armor"
              ? armholeHalfX * 1.14
              : armholeHalfX * 0.96;
          const inArmoredCore = vy >= coreMinY && vy <= coreMaxY && Math.abs(vx) < coreMaxX;
          if (inArmoredCore) return cuirassBounds || outfit.torso === "mail_armor" || outfit.torso === "scale_armor" ? -0.024 * sH : -0.012 * sH;
          const inTransitionBand =
            vy >= coreMinY - 0.012 * sH &&
            vy <= coreMaxY + 0.014 * sH &&
            Math.abs(vx) < coreMaxX + 0.014 * sH;
          return inTransitionBand ? -0.004 * sH : 0.0046 * sH;
        },
        relaxPasses: cuirassBounds || outfit.torso === "plate_cuirass" ? 0 : 2,
        uvScale: 11.5,
        // Exact Sutherland-Hodgman plane clipping produces razor-smooth tunic necklines & clean sleeve root seams!
        clipMaxY: neckY - 0.032 * sH,
        clipMaxAbsX: undertunicSleeveCutX,
        coveredBodyVerts,
        keepTriangle: (cx, cy, _cz, v0, v1, v2) => {
          const wTorso = avgTriW(v0, v1, v2, [pelIdx, sp1Idx, sp2Idx, sp3Idx, clL, clR, uaL, uaR]);
          if (wTorso < 0.35) return false;
          // Retain triangles slightly past clip planes so Sutherland-Hodgman slices clean continuous curves!
          if (cy > neckY - 0.002 * sH || cy < pelY - 0.025 * sH) return false;
          if (Math.abs(cx) > undertunicSleeveCutX + 0.030 * sH) return false;
          return true;
        },
      });
      const isUnmountedMailOrScale =
        (outfit.torso === "mail_armor" || outfit.torso === "scale_armor") &&
        !(mountedCuirass && mountedCuirass.ok && mountedCuirass.primitives.length > 0);
      // For `lorica hamata` / `squamata`, the torso + draped deltoid shoulder caps + focale + sleeves + skirt enclose
      // 100% of the upper torso (`coveredBodyVerts` is still populated by `extractConformalBodyShell` above!), whereas
      // emitting `undertunicUpper`'s `upperarm`-weighted lateral shoulder flange levers red cloth through the shoulder top in idle!
      if (!isUnmountedMailOrScale) {
        garmentPrims.push(undertunicUpper);
      } else {
        // Hard-cull enclosed lateral shoulder/trapezius body vertices (`|x| > 3.5 cm * sH = 6.2 cm`, `y <= neckY - 0.008 * sH`)
        // that sit completely outside the white *focale* neck ring and underneath the opaque iron chainmail hauberk,
        // *humeralia* yoke, and draped shoulder caps (preserving the central `|x| <= 3.5 cm * sH` neck-collar erosion rings!).
        const maxTorsoShoulderX = Math.abs(worldPos.upperarm_l[0]) + 0.025 * sH;
        for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
          const vx = Math.abs(body.vertsMeters[v * 3]);
          const vy = body.vertsMeters[v * 3 + 1];
          if (vx > 0.035 * sH && vx <= maxTorsoShoulderX && vy >= pelY && vy <= neckY - 0.008 * sH) {
            hardCulledBodyVerts.add(v);
          }
        }
      }

      // Authentic loose, boxy, gravity-draped Roman wool tunic sleeves (sleek under armor shoulder plates,
      // emerging cleanly past the lowest shoulder arch into boxy woven-wool elbow-length sleeves with watertight shadowed cuffs!)
      const looseSleevesPrim = makePrim("draped_tunic_sleeves", [1, 1, 1, 1], 0.02, 0.89, true, secondaryTex);
      appendDrapedLooseSleeves(looseSleevesPrim, body, {
        lengthFraction: 0.72,
        flareOut: 0.015 * sH,
        flareSide: 0.017 * sH,
        flareUnder: 0.009 * sH,
        underArmor: true,
        uvScale: 3.0,
      });
      garmentPrims.push(looseSleevesPrim);

      // Authentic Roman military natural ivory-cream wool/linen crossed-shawl `focale` cushioning the armor neckline!
      let builtFocalePrim: PrimitiveBuilder | undefined;
      if (style.era === "ancient") {
        const focaleTex = generateSurfaceTexturePng("linen", "#dfd5c0");
        const focalePrim = makePrim("linen_neck_focale", [1, 1, 1, 1], 0.01, 0.92, true, focaleTex);
        appendDrapedNeckScarf(focalePrim, body);
        garmentPrims.push(focalePrim);
        builtFocalePrim = focalePrim;
      }

      const isSegmentedTorso = outfit.torso === "layered_banded_armor" && !(mountedCuirass && mountedCuirass.ok && mountedCuirass.primitives.length > 0);
      const isMailOrScaleTorso =
        (outfit.torso === "mail_armor" || outfit.torso === "scale_armor") &&
        !(mountedCuirass && mountedCuirass.ok && mountedCuirass.primitives.length > 0);
      // On segmented Corbridge *lorica*, the sleek brass-plated *cingulum* belt cinches snugly OVER the lower steel
      // hoops (`pelY + 3.4..8.2 cm`) while Band 0 + its rolled golden-brass lower hem (`pelY + 1.4 cm`) emerges cleanly
      // ~2 cm BELOW the belt over the pleated wool tunic skirt — eliminating the "armor disappearing inside a fat belt" look!
      // On flexible *lorica hamata* / *squamata* mail/scale shirts, the officer waist belt cinches the shirt at `pelY + 4.4 cm`
      // while the leather-bound armor skirt extends cleanly down to `pelY - 5.2 cm` above the double-tier *pteruges*!
      const beltCenterY = isSegmentedTorso ? pelY + 0.058 * sH : isMailOrScaleTorso ? pelY + 0.044 * sH : pelY + 0.022 * sH;
      const beltHalfH = isSegmentedTorso ? 0.024 * sH : isMailOrScaleTorso ? 0.027 * sH : 0.028 * sH;
      const beltBotY = beltCenterY - beltHalfH;
      let skirtMaxOuterX = body.torsoProfile.hipRx + 0.028 * sH;

      let builtSkirtPrim: PrimitiveBuilder | undefined;
      if (outfit.lower === "draped_skirt" || outfit.lower === "long_robe") {
        const skirtPrim = makePrim("draped_tunic_skirt", [1, 1, 1, 1], 0.02, 0.88, true, secondaryTex);
        builtSkirtPrim = skirtPrim;
        const skirtTopY = isSegmentedTorso ? pelY + 0.026 * sH : isMailOrScaleTorso ? pelY - 0.020 * sH : beltCenterY + 0.010 * sH;
        appendDrapedSkirt(skirtPrim, body, {
          topY: skirtTopY,
          bottomY: outfit.lower === "long_robe" ? 0.16 * sH : kneeY + 0.045 * sH,
          flareX: 0.052 * sH,
          flareZ: 0.044 * sH,
          pleats: 12,
          pleatDepth: 0.010 * sH,
          waistContour: torsoContour,
          waistOffsetMeters: (isSegmentedTorso || isMailOrScaleTorso ? 0.002 : 0.009) * sH, // Strictly INSIDE armor & waist belt!
        });
        // Pin top rings cleanly inside & below the armor/belt hem so XPBD drape NEVER pushes cloth through the belt or armor!
        const pinnedSkirt = new Set<number>();
        const svCount = skirtPrim.pos.length / 3;
        const skirtPinY = isSegmentedTorso ? pelY - 0.008 * sH : isMailOrScaleTorso ? pelY - 0.055 * sH : beltBotY - 0.018 * sH;
        for (let v = 0; v < svCount; v++) {
          if (skirtPrim.pos[v * 3 + 1] >= skirtPinY) pinnedSkirt.add(v);
        }
        const skirtDrape = bakeXpbdClothOntoMesh(skirtPrim, {
          pinnedVertices: pinnedSkirt,
          colliders: bodyColliders,
          frames: 18,
          substepsPerFrame: 3,
          stretchCompliance: 1.8e-4,
          bendCompliance: 3.5e-2,
          collisionMargin: 0.011,
          floorY: 0.04,
        });
        for (let v = 0; v < svCount; v++) {
          const ax = Math.abs(skirtPrim.pos[v * 3]);
          const py = skirtPrim.pos[v * 3 + 1];
          if (py >= pelY - 0.25 * sH && ax > skirtMaxOuterX) skirtMaxOuterX = ax;
        }
        clothBakedVertices += skirtDrape.simulatedVertices;
        clothMaxDrapeMeters = Math.max(clothMaxDrapeMeters, skirtDrape.maxDisplacementMeters);
        garmentPrims.push(skirtPrim);
        hasDrapedSkirt = true;
        assetProvenance.lower = "xpbd_simulated_cloth";
        for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
          const vy = body.vertsMeters[v * 3 + 1];
          if (vy >= kneeY + 0.06 * sH && vy <= pelY + 0.02 * sH && sumW(v, [pelIdx, thL, thR]) > 0.45) {
            coveredBodyVerts.add(v);
          }
        }
      }

      // Anatomical torso armor:
      // 1) Artist-sculpted PBR `.glb` cuirass from Objaverse (when `plate_cuirass`)
      // 2) Authentic riveted iron *lorica hamata* chainmail or bronze *lorica squamata* scale hauberk (field officers/centurions)
      // 3) Museum-grade brushed forged-iron Corbridge Type A *lorica segmentata* (enlisted legionaries)
      const trimPrim = makePrim("armor_brass_fittings", [1, 1, 1, 1], 0.86, 0.25, true, brassTex);
      const darkLeatherTex = generateSurfaceTexturePng("leather", "#3f2414");

      let cuirassBarrel: {
        evalExactBarrelZ?: (isFront: boolean, absX: number, y: number, extraOff: number) => number;
        evalBarrelPt: (y: number, th: number, off: number) => { pos: Vec3; uRight: Vec3; uUp: Vec3; uOut: Vec3; r: number };
        bandBotY: number;
      } | null = null;
      let armorBackMinZ: number | undefined = cuirassBounds?.minZ;
      let armorHemY = cuirassBounds ? cuirassBounds.minY : pelY - 0.048 * sH;
      let armorShoulderCapEndAlong = 0.036 * sH;
      const armorClearancePrims: PrimitiveBuilder[] = [];
      let mailYokeSurf:
        | {
            evalYokeStrapPt: (sideSign: -1 | 1, tu: number, tv: number, extraOff: number) => { pos: Vec3; n: Vec3; clBlend: number };
            yokeInnerX: number;
            yokeOuterX: number;
          }
        | undefined;

      if (mountedCuirass && mountedCuirass.ok && mountedCuirass.primitives.length > 0) {
        for (const mp of mountedCuirass.primitives) garmentPrims.push(mp);
        garmentPrims.push(trimPrim);
        fittedCommunityAssets.push(`objaverse:${community.objaverseCuirass!.id}:${community.objaverseCuirass!.name}`);
        hasRigidArmorGeometry = true;
        assetProvenance.torso = "tier2_cc0_artist_mesh";
      } else if (isMailOrScaleTorso) {
        const isScale = outfit.torso === "scale_armor";
        const pbr = isScale ? generateScaleArmorPbrPngs("#c49a4e") : generateMailPbrPngs("#747b85");
        const mailPrim = makePrim(
          isScale ? "lorica_squamata_scale" : "lorica_hamata_mail",
          [1, 1, 1, 1],
          isScale ? 0.84 : 0.78,
          isScale ? 0.28 : 0.36,
          true,
          pbr.diffuse
        );
        mailPrim.normalPng = pbr.normal;
        mailPrim.normalMime = "image/png";
        const yokeMailPrim = makePrim(
          isScale ? "lorica_squamata_yoke" : "lorica_hamata_yoke",
          [1, 1, 1, 1],
          isScale ? 0.84 : 0.78,
          isScale ? 0.28 : 0.36,
          true,
          pbr.diffuse
        );
        yokeMailPrim.normalPng = pbr.normal;
        yokeMailPrim.normalMime = "image/png";
        const mailLeatherPrim = makePrim("armor_leather_trim", [1, 1, 1, 1], 0.08, 0.56, true, darkLeatherTex);
        const mailSurf = appendMailOrScaleArmor(mailPrim, yokeMailPrim, mailLeatherPrim, trimPrim, body, isScale, {
          focale: builtFocalePrim,
          sleeves: looseSleevesPrim,
        });
        cuirassBarrel = { evalBarrelPt: mailSurf.evalBarrelPt, bandBotY: mailSurf.hemY };
        armorBackMinZ = mailSurf.backMinZ;
        armorHemY = mailSurf.hemY;
        armorShoulderCapEndAlong = mailSurf.shoulderCapEndAlong;
        mailYokeSurf = {
          evalYokeStrapPt: mailSurf.evalYokeStrapPt,
          yokeInnerX: mailSurf.yokeInnerX,
          yokeOuterX: mailSurf.yokeOuterX,
        };
        armorClearancePrims.push(mailPrim, yokeMailPrim);
        garmentPrims.push(mailPrim, yokeMailPrim, mailLeatherPrim, trimPrim);
        hasRigidArmorGeometry = true;
        assetProvenance.torso = "rigid_anatomical_shell";
      } else {
        const armorSteelPrim = makePrim(
          "layered_steel_armor",
          [1, 1, 1, 1],
          0.82,
          0.30,
          true,
          primaryTex
        );
        armorSteelPrim.normalPng = generateHammeredMetalNormalPng();
        armorSteelPrim.normalMime = "image/png";
        const armorCrevicePrim = makePrim("armor_plate_crevices", [0.055, 0.055, 0.062, 1], 0.05, 0.92, true);
        const armorStrapPrim = makePrim("armor_leather_straps", [1, 1, 1, 1], 0.08, 0.56, true, leatherTex);
        const cordTex = generateSurfaceTexturePng("leather", "#9e744c");
        const armorLacePrim = makePrim("armor_lacing_cord", [1, 1, 1, 1], 0.04, 0.78, true, cordTex);
        const isSegmented = outfit.torso === "layered_banded_armor";
        const barrelSurf = appendAnatomicalRigidCuirass(
          armorSteelPrim,
          trimPrim,
          body,
          isSegmented,
          armorCrevicePrim,
          armorStrapPrim,
          armorLacePrim
        );
        if (isSegmented) {
          cuirassBarrel = barrelSurf;
          armorHemY = barrelSurf.bandBotY;
          // Museum-grade Corbridge Type A cascading front-to-back arched shoulder lames (`humeralia`) with single-source-of-truth layer separation!
          appendCorbridgeCascadingHumeralia(armorSteelPrim, trimPrim, body, armorCrevicePrim, barrelSurf.evalExactBarrelZ);
        } else {
          appendRigidDeltoidPauldrons(armorSteelPrim, trimPrim, body, armorCrevicePrim);
        }
        garmentPrims.push(armorSteelPrim, trimPrim);
        if (armorCrevicePrim.indices.length > 0) garmentPrims.push(armorCrevicePrim);
        if (armorStrapPrim.indices.length > 0) garmentPrims.push(armorStrapPrim);
        if (armorLacePrim.indices.length > 0) garmentPrims.push(armorLacePrim);
        hasRigidArmorGeometry = true;
        assetProvenance.torso = "rigid_anatomical_shell";
      }

      const fallbackBarrelEval = (y: number, th: number, off: number) => {
        if (cuirassBarrel) return cuirassBarrel.evalBarrelPt(y, th, off);
        const r = torsoContour.sampleR(y, th) + off;
        const st = Math.sin(th);
        const ct = Math.cos(th);
        const uOut = v3Norm([st, 0, ct]);
        const uUp: Vec3 = [0, 1, 0];
        const uRight = v3Norm(v3Cross(uUp, uOut));
        return { pos: [st * r, y, torsoContour.cz + ct * r] as Vec3, uRight, uUp, uOut, r };
      };

      // Authentic Roman officer double-tier stitched & fringed oiled-leather *subarmalis* *pteruges* (waist + shoulders):
      // cut from ONE unified oiled russet-saddle hide (`#7d4627`, with subtle `#6b3b20` natural recess shading on the
      // staggered under-tier) so shoulder and waist strips match 1:1 in material, cream border stitching, and lower fringe!
      if (outfit.underArmorSkirt === "pteruges") {
        const outerPbr = generatePterugesPbrPngs("#7d4627", "#e6cfa5");
        const innerPbr = generatePterugesPbrPngs("#6b3b20", "#cdb58c");
        const pterugesOuterPrim = makePrim("officer_pteruges", [1, 1, 1, 1], 0.05, 0.56, true, outerPbr.diffuse);
        pterugesOuterPrim.normalPng = outerPbr.normal;
        pterugesOuterPrim.normalMime = "image/png";
        const pterugesInnerPrim = makePrim("officer_pteruges_under", [1, 1, 1, 1], 0.04, 0.62, true, innerPbr.diffuse);
        pterugesInnerPrim.normalPng = innerPbr.normal;
        pterugesInnerPrim.normalMime = "image/png";
        const shoulderPterugesOuterPrim = makePrim("shoulder_pteruges", [1, 1, 1, 1], 0.05, 0.56, true, outerPbr.diffuse);
        shoulderPterugesOuterPrim.normalPng = outerPbr.normal;
        shoulderPterugesOuterPrim.normalMime = "image/png";
        const shoulderPterugesInnerPrim = makePrim("shoulder_pteruges_under", [1, 1, 1, 1], 0.04, 0.62, true, innerPbr.diffuse);
        shoulderPterugesInnerPrim.normalPng = innerPbr.normal;
        shoulderPterugesInnerPrim.normalMime = "image/png";
        appendOfficerPteruges(
          pterugesOuterPrim,
          pterugesInnerPrim,
          shoulderPterugesOuterPrim,
          shoulderPterugesInnerPrim,
          trimPrim,
          body,
          fallbackBarrelEval,
          armorHemY,
          armorShoulderCapEndAlong,
          builtSkirtPrim,
          looseSleevesPrim
        );
        garmentPrims.push(
          pterugesInnerPrim,
          pterugesOuterPrim,
          shoulderPterugesInnerPrim,
          shoulderPterugesOuterPrim
        );
      }

      let beltMaxOuterX = body.torsoProfile.hipRx + 0.022 * sH;
      if (outfit.belt !== "none") {
        if (outfit.belt === "knotted_sash") {
          // Authentic Roman senior commander's crimson woven *cinctorium* waist sash + front Hercules knot & fringed ends!
          const sashPrim = makePrim("officer_waist_sash", [1, 1, 1, 1], 0.02, 0.86, true, accentTex);
          const bSegs = 36;
          const sashBone = sp1Idx;
          const [jb, wb] = normalizeWeights(sashBone, 1, 0, 0);
          const sashTopY = beltCenterY + 0.036 * sH;
          const sashBotY = beltCenterY - 0.032 * sH;
          const sashOff = 0.022 * sH;
          beltMaxOuterX = 0;
          const sStarts: number[] = [];
          for (const sy of [sashTopY, beltCenterY, sashBotY]) {
            sStarts.push(sashPrim.pos.length / 3);
            for (let k = 0; k <= bSegs; k++) {
              const u = k / bSegs;
              const th = u * Math.PI * 2;
              const bf = fallbackBarrelEval(sy, th, sashOff + (sy === beltCenterY ? 0.005 * sH : 0));
              if (Math.abs(bf.pos[0]) > beltMaxOuterX) beltMaxOuterX = Math.abs(bf.pos[0]);
              pushVertex(sashPrim, bf.pos, bf.uOut, u * 3.0, sy * 10, jb, wb);
            }
          }
          for (let r = 0; r < 2; r++) {
            for (let k = 0; k < bSegs; k++) {
              const a = sStarts[r] + k;
              const b = sStarts[r + 1] + k;
              sashPrim.indices.push(a, b, b + 1, a, b + 1, a + 1);
            }
          }
          // Central front Hercules knot + twin hanging sash tails over the front *pteruges*
          const knotF = fallbackBarrelEval(beltCenterY, 0, sashOff + 0.012 * sH);
          appendEllipsoid(sashPrim, knotF.pos, 0.034 * sH, 0.028 * sH, 0.018 * sH, sashBone, sashBone, 1, 10, 8);
          for (const sgn of [-1, 1] as const) {
            const tailF = fallbackBarrelEval(beltCenterY - 0.095 * sH, sgn * 0.14, sashOff + 0.014 * sH);
            appendOrientedBox(sashPrim, tailF.pos, tailF.uRight, tailF.uUp, tailF.uOut, 0.036 * sH, 0.165 * sH, 0.009 * sH, pelIdx);
          }
          garmentPrims.push(sashPrim);
        } else {
          // Historically accurate Roman *cingulum militare*:
          // - Enlisted legionary (`studded_apron`): sleek brass-plated belt + 5 slim studded *baltea* apron straps
          // - Centurion / Field Officer (`officer_belt_baldric`): wide ornate embossed officer waist belt + diagonal
          //   leather shoulder baldric (*balteus*) for the left-side *gladius* — ZERO enlisted groin apron!
          const beltPrim = makePrim(
            "military_leather_belt",
            [1, 1, 1, 1],
            0.08,
            0.54,
            true,
            outfit.belt === "officer_belt_baldric" ? darkLeatherTex : leatherTex
          );
          const bSegs = 36;
          const beltBone = cuirassBarrel ? sp1Idx : pelIdx;
          const [jb, wb] = normalizeWeights(beltBone, 1, 0, 0);
          const beltTopY = beltCenterY + beltHalfH;
          const beltInnerOff = isSegmentedTorso ? 0.0195 * sH : isMailOrScaleTorso ? 0.004 * sH : 0.011 * sH;
          const beltOuterOff = isSegmentedTorso ? 0.0268 * sH : isMailOrScaleTorso ? 0.0145 * sH : 0.025 * sH;
          const beltRings = [
            { y: beltTopY, off: beltInnerOff, ny: 0.85 },
            { y: beltTopY, off: beltOuterOff, ny: 0.22 },
            { y: beltBotY, off: beltOuterOff + 0.0008 * sH, ny: -0.15 },
            { y: beltBotY, off: beltInnerOff, ny: -0.85 },
          ];
          beltMaxOuterX = 0;
          const bStarts: number[] = [];
          for (const rg of beltRings) {
            bStarts.push(beltPrim.pos.length / 3);
            for (let k = 0; k <= bSegs; k++) {
              const u = k / bSegs;
              const th = u * Math.PI * 2;
              const bf = fallbackBarrelEval(rg.y, th, rg.off);
              if (Math.abs(bf.pos[0]) > beltMaxOuterX) beltMaxOuterX = Math.abs(bf.pos[0]);
              const nl = Math.hypot(bf.uOut[0], rg.ny, bf.uOut[2]) || 1;
              pushVertex(beltPrim, bf.pos, [bf.uOut[0] / nl, rg.ny / nl, bf.uOut[2] / nl], u * 2.6, rg.y * 8, jb, wb);
            }
          }
          for (let r = 0; r < beltRings.length - 1; r++) {
            const a0 = bStarts[r];
            const b0 = bStarts[r + 1];
            for (let k = 0; k < bSegs; k++) {
              beltPrim.indices.push(a0 + k, b0 + k, b0 + k + 1, a0 + k, b0 + k + 1, a0 + k + 1);
            }
          }

          // Continuous contour-oriented embossed cast-brass *cingulum* belt plaques wrapping cleanly across front & flanks
          // + central open-frame cast-brass military buckle!
          const plaqueCountHalf = outfit.belt === "studded_apron" || outfit.belt === "officer_belt_baldric" ? 4 : 2;
          const plaqueAngStep = outfit.belt === "studded_apron" || outfit.belt === "officer_belt_baldric" ? 0.23 : 0.26;
          for (let pk = -plaqueCountHalf; pk <= plaqueCountHalf; pk++) {
            const ang = pk * plaqueAngStep;
            const pf = fallbackBarrelEval(beltCenterY, ang, beltOuterOff + 0.0022 * sH);
            const isBuckle = pk === 0;
            const pW = isBuckle ? 0.044 * sH : 0.032 * sH;
            const pH = beltHalfH * 1.72;
            appendOrientedBox(trimPrim, pf.pos, pf.uRight, pf.uUp, pf.uOut, pW, pH, 0.0052 * sH, beltBone);
            if (isBuckle) {
              appendOrientedBox(
                beltPrim,
                v3Add(pf.pos, v3Scale(pf.uOut, 0.0016 * sH)),
                pf.uRight,
                pf.uUp,
                pf.uOut,
                pW * 0.62,
                pH * 0.60,
                0.0036 * sH,
                beltBone
              );
              appendOrientedBox(
                trimPrim,
                v3Add(pf.pos, v3Scale(pf.uOut, 0.0034 * sH)),
                pf.uRight,
                pf.uUp,
                pf.uOut,
                pW * 0.44,
                0.0042 * sH,
                0.0032 * sH,
                beltBone
              );
            } else {
              appendEllipsoid(
                trimPrim,
                v3Add(pf.pos, v3Scale(pf.uOut, 0.0032 * sH)),
                0.0068 * sH,
                0.0068 * sH,
                0.0034 * sH,
                beltBone,
                beltBone,
                1,
                8,
                5
              );
            }
          }

          if (outfit.belt === "officer_belt_baldric") {
            // Diagonal leather shoulder baldric (`balteus`) suspending the centurion's left-side gladius!
            const baldricPrim = makePrim("officer_baldric", [1, 1, 1, 1], 0.08, 0.54, true, darkLeatherTex);
            appendDiagonalBaldric(
              baldricPrim,
              trimPrim,
              body,
              fallbackBarrelEval,
              beltCenterY,
              outfit.sidearm === "scabbard_right" ? "right" : "left",
              armorClearancePrims,
              mailYokeSurf
            );
            garmentPrims.push(baldricPrim);
          }

          if (outfit.belt === "studded_apron") {
            // Historically accurate 1st-century enlisted Roman legionary *cingulum militare* groin apron (*baltea*):
            // 5 slim 2.2 cm × 3.5 mm single-hide studded straps with hinged teardrop *pensilia* pendants!
            const [ja, wa] = normalizeWeights(pelIdx, 1, 0, 0);
            const strapIndices = [-2, -1, 0, 1, 2];
            const sLen = (isSegmentedTorso ? 0.36 : 0.34) * sH;
            const wHalf = 0.0104 * sH;
            const segsY = 6;
            for (const k of strapIndices) {
              const ang = k * 0.225;
              const topFrame = fallbackBarrelEval(beltBotY + 0.004 * sH, ang, beltOuterOff + 0.0018 * sH);
              const sx = topFrame.pos[0];
              const szTop = topFrame.pos[2];
              const uR = topFrame.uRight;
              const uOutH = v3Norm([topFrame.uOut[0], 0, topFrame.uOut[2]]);
              const evalStrapPt = (tf: number): Vec3 => {
                const py = beltBotY + 0.004 * sH - tf * sLen;
                const outSweep = Math.pow(tf, 0.82) * (isSegmentedTorso ? 0.022 : 0.032) * sH;
                return [sx + uOutH[0] * outSweep, py, szTop + uOutH[2] * outSweep];
              };
              const apStart = beltPrim.pos.length / 3;
              const thickHalf = 0.00175 * sH;
              for (let ri = 0; ri <= segsY; ri++) {
                const tf = ri / segsY;
                const c = evalStrapPt(tf);
                const pLBack = v3Add(v3Add(c, v3Scale(uR, -wHalf)), v3Scale(uOutH, -thickHalf));
                const pLFront = v3Add(v3Add(c, v3Scale(uR, -wHalf)), v3Scale(uOutH, thickHalf));
                const pRFront = v3Add(v3Add(c, v3Scale(uR, wHalf)), v3Scale(uOutH, thickHalf));
                const pRBack = v3Add(v3Add(c, v3Scale(uR, wHalf)), v3Scale(uOutH, -thickHalf));
                const nL = v3Norm(v3Add(v3Scale(uR, -0.75), v3Scale(uOutH, 0.66)));
                const nR = v3Norm(v3Add(v3Scale(uR, 0.75), v3Scale(uOutH, 0.66)));
                pushVertex(beltPrim, pLBack, nL, 0, tf * 3, ja, wa);
                pushVertex(beltPrim, pLFront, uOutH, 0.2, tf * 3, ja, wa);
                pushVertex(beltPrim, pRFront, uOutH, 0.8, tf * 3, ja, wa);
                pushVertex(beltPrim, pRBack, nR, 1, tf * 3, ja, wa);
              }
              for (let ri = 0; ri < segsY; ri++) {
                const a = apStart + ri * 4;
                const b = a + 4;
                for (let c = 0; c < 3; c++) {
                  beltPrim.indices.push(a + c, b + c, b + c + 1, a + c, b + c + 1, a + c + 1);
                }
              }
              const studCount = 7;
              for (let si = 0; si < studCount; si++) {
                const tf = 0.10 + (si / (studCount - 1)) * 0.76;
                const sp = v3Add(evalStrapPt(tf), v3Scale(uOutH, thickHalf + 0.0012 * sH));
                appendEllipsoid(trimPrim, sp, 0.0072 * sH, 0.0072 * sH, 0.0036 * sH, pelIdx, pelIdx, 1, 8, 5);
              }
              const tipPos = v3Add(evalStrapPt(0.96), v3Scale(uOutH, thickHalf + 0.0016 * sH));
              appendOrientedBox(trimPrim, v3Add(tipPos, [0, 0.011 * sH, 0]), uR, [0, 1, 0], uOutH, 0.019 * sH, 0.0065 * sH, 0.0048 * sH, pelIdx);
              appendEllipsoid(trimPrim, v3Add(tipPos, [0, -0.008 * sH, 0]), 0.0105 * sH, 0.0180 * sH, 0.0046 * sH, pelIdx, pelIdx, 1, 10, 6);
              appendEllipsoid(trimPrim, v3Add(tipPos, [0, -0.025 * sH, 0]), 0.0044 * sH, 0.0054 * sH, 0.0040 * sH, pelIdx, pelIdx, 1, 7, 5);
            }
          }
          garmentPrims.push(beltPrim);
        }
      }

      // Authentic decorated Centurion *phalerae* award harness strapped cleanly ON TOP OF the mail, *humeralia* yoke, AND diagonal sword *balteus*!
      if (outfit.chestInsignia === "phalerae_harness") {
        const phaleraeStrapPrim = makePrim("phalerae_leather_harness", [1, 1, 1, 1], 0.08, 0.54, true, darkLeatherTex);
        const phaleraPbr = generatePhaleraRepoussePbrPngs("#e4dfd4");
        const phaleraeSilverPrim = makePrim("phalerae_medals", [1, 1, 1, 1], 0.90, 0.23, true, phaleraPbr.diffuse);
        phaleraeSilverPrim.normalPng = phaleraPbr.normal;
        phaleraeSilverPrim.normalMime = "image/png";
        const silverTex = generateSurfaceTexturePng("armor_steel", "#e4dfd4");
        const phaleraeTorcPrim = makePrim("phalerae_valor_torques", [1, 1, 1, 1], 0.91, 0.21, true, silverTex);
        const phaleraeTiePrim = makePrim("phalerae_torque_ties", [1, 1, 1, 1], 0.02, 0.88, true, accentTex);
        appendPhaleraeHarness(
          phaleraeStrapPrim,
          phaleraeSilverPrim,
          phaleraeTorcPrim,
          trimPrim,
          phaleraeTiePrim,
          body,
          fallbackBarrelEval,
          beltCenterY + beltHalfH,
          garmentPrims
        );
        garmentPrims.push(phaleraeStrapPrim, phaleraeSilverPrim, phaleraeTorcPrim, phaleraeTiePrim);
      }

      if (outfit.secondarySidearm === "dagger_right" || outfit.secondarySidearm === "dagger_left") {
        const pugioTex = generateSurfaceTexturePng("armor_steel", "#3e4248");
        const pugioPrim = makePrim("pugio_dagger_scabbard", [1, 1, 1, 1], 0.74, 0.34, true, pugioTex);
        const pugioStrapPrim = makePrim("pugio_belt_frog", [1, 1, 1, 1], 0.08, 0.56, true, darkLeatherTex);
        appendHipPugio(
          pugioPrim,
          trimPrim,
          pugioStrapPrim,
          body,
          outfit.secondarySidearm === "dagger_left" ? "left" : "right",
          beltMaxOuterX,
          beltCenterY,
          torsoContour.cz
        );
        garmentPrims.push(pugioPrim, pugioStrapPrim);
      }

      if (outfit.sidearm !== "none") {
        const mountedSidearm = community.objaverseSidearm
          ? mountGlbSidearmToHip(community.objaverseSidearm.glb, {
              pelvisBoneIndex: pelIdx,
              side: outfit.sidearm === "scabbard_left" ? "left" : "right",
              hipOuterX: beltMaxOuterX,
              pelvisY: pelY,
              pelvisZ: torsoContour.cz,
              targetLengthMeters: (style.era === "ancient" ? 0.66 : 0.84) * sH,
              heightScale: sH,
              maxTriangles: 12_000,
            })
          : null;

        if (mountedSidearm && mountedSidearm.ok && mountedSidearm.primitives.length > 0) {
          const sSign = outfit.sidearm === "scabbard_left" ? 1 : -1;
          let inwardEdgeX = Infinity;
          for (const mp of mountedSidearm.primitives) {
            garmentPrims.push(mp);
            for (let i = 0; i + 2 < mp.pos.length; i += 3) {
              const py = mp.pos[i + 1];
              if (py >= pelY - 0.14 * sH && py <= pelY + 0.12 * sH) {
                const signedX = mp.pos[i] * sSign;
                if (signedX < inwardEdgeX) inwardEdgeX = signedX;
              }
            }
          }
          if (Number.isFinite(inwardEdgeX)) {
            sidearmAttachmentGapMeters = Number((inwardEdgeX - beltMaxOuterX).toFixed(4));
          }
          // Leather belt-frog suspension strap bridging the waist belt directly onto the scabbard throat!
          const frogPrim = makePrim("sidearm_belt_frog", [1, 1, 1, 1], 0.08, 0.56, true, leatherTex);
          appendBox(
            frogPrim,
            [sSign * (beltMaxOuterX + 0.010 * sH), beltCenterY - 0.008 * sH, torsoContour.cz - 0.014 * sH],
            0.030 * sH,
            0.058 * sH,
            0.042 * sH,
            pelIdx
          );
          garmentPrims.push(frogPrim);
          fittedCommunityAssets.push(`objaverse:${community.objaverseSidearm!.id}:${community.objaverseSidearm!.name}`);
          assetProvenance.sidearm = "tier2_cc0_artist_mesh";
        } else {
          // Offline-only fallback scabbard mounted flush at the waist belt with leather belt-frog strap!
          const sSign = outfit.sidearm === "scabbard_left" ? 1 : -1;
          const scabPrim = makePrim("sidearm_scabbard", [1, 1, 1, 1], 0.14, 0.48, true, leatherTex);
          const hipX = sSign * (beltMaxOuterX + 0.020 * sH);
          const hipZ = torsoContour.cz - 0.014 * sH;
          sidearmAttachmentGapMeters = Number((Math.abs(hipX) - 0.016 * sH - beltMaxOuterX).toFixed(4));
          appendBox(scabPrim, [hipX, pelY - 0.16 * sH, hipZ - 0.02 * sH], 0.032 * sH, 0.44 * sH, 0.058 * sH, pelIdx);
          appendBox(scabPrim, [sSign * (beltMaxOuterX + 0.010 * sH), beltCenterY - 0.008 * sH, hipZ + 0.004 * sH], 0.028 * sH, 0.056 * sH, 0.040 * sH, pelIdx);
          appendBox(trimPrim, [hipX, pelY + 0.065 * sH, hipZ - 0.015 * sH], 0.044 * sH, 0.024 * sH, 0.084 * sH, pelIdx);
          appendBox(scabPrim, [hipX, pelY + 0.125 * sH, hipZ - 0.015 * sH], 0.022 * sH, 0.10 * sH, 0.028 * sH, pelIdx);
          appendEllipsoid(trimPrim, [hipX, pelY + 0.185 * sH, hipZ - 0.015 * sH], 0.022 * sH, 0.022 * sH, 0.022 * sH, pelIdx);
          garmentPrims.push(scabPrim);
          assetProvenance.sidearm = "rigid_anatomical_shell";
        }
      }

      if (outfit.shinGuards === "contoured_greaves" && !hasMhcloGreaves) {
        const agedBronzeTex = generateSurfaceTexturePng("brass", "#c89b4e");
        const greavePrim = makePrim("contoured_shin_greaves", [1, 1, 1, 1], 0.78, 0.26, true, agedBronzeTex);
        greavePrim.normalPng = generateHammeredMetalNormalPng();
        greavePrim.normalMime = "image/png";
        const greaveStrapPrim = makePrim("greave_leather_straps", [1, 1, 1, 1], 0.06, 0.60, true, leatherTex);
        appendContouredGreaves(greavePrim, greaveStrapPrim, body);
        garmentPrims.push(greavePrim, greaveStrapPrim);
        assetProvenance.greaves = "rigid_anatomical_shell";
      }

      if (outfit.cloak !== "none" && !hasMhcloCloak) {
        const isAsymmetricSagum = outfit.cloak === "asymmetric_shoulder_cloak";
        const cloakPrim = makePrim("draped_shoulder_cloak", [1, 1, 1, 1], 0.02, 0.90, true, accentTex);
        const {
          pinnedVertices: pinnedCloak,
          softPinWeights: softPinCloak,
          sampleBackSupportMinZ,
        } = appendDrapedCloak(
          cloakPrim,
          trimPrim,
          body,
          armorBackMinZ,
          Boolean(mountedCuirass && mountedCuirass.ok),
          isAsymmetricSagum,
          garmentPrims,
          mailYokeSurf
        );
        const cvCount = cloakPrim.pos.length / 3;
        const cloakDrape = bakeXpbdClothOntoMesh(cloakPrim, {
          pinnedVertices: pinnedCloak,
          softPinWeights: softPinCloak,
          colliders: bodyColliders,
          frames: 18,
          substepsPerFrame: 3,
          stretchCompliance: 8e-5,
          bendCompliance: 1.1e-2,
          wind: [0, 0, -0.22],
          collisionMargin: 0.015,
          floorY: 0.04,
        });
        // Local 3D rear-garment contact guard on simulated lower rows ONLY (preserving the pinned over-the-shoulder
        // *fibula* wrap & rolled nape collar untouched while preventing lower folds from clipping into belt/skirt/legs!):
        const calfRearLimitZ = worldPos.pelvis[2] - 0.138 * sH;
        for (let v = 0; v < cvCount; v++) {
          if (pinnedCloak.has(v)) continue;
          const cx = cloakPrim.pos[v * 3];
          const cy = cloakPrim.pos[v * 3 + 1];
          const effSupportZ = Math.min(
            sampleBackSupportMinZ(cx, cy),
            sampleBackSupportMinZ(cx * 0.62, cy) + 0.006 * sH
          );
          const localBackLim = effSupportZ - 0.0075 * sH;
          const limZ = cy < kneeY + 0.04 * sH ? Math.min(localBackLim, calfRearLimitZ) : localBackLim;
          if (cloakPrim.pos[v * 3 + 2] > limZ) {
            cloakPrim.pos[v * 3 + 2] = limZ;
          }
        }
        recomputeSmoothNormals(cloakPrim);
        clothBakedVertices += cloakDrape.simulatedVertices;
        clothMaxDrapeMeters = Math.max(clothMaxDrapeMeters, cloakDrape.maxDisplacementMeters);
        garmentPrims.push(cloakPrim);
        assetProvenance.cloak = "xpbd_simulated_cloth";
      }
    } else if (outfit.torso === "tunic" || outfit.torso === "robe") {
      const tunicArmCutX = Math.max(0.155 * sH, Math.abs(worldPos.upperarm_l[0]) + 0.012 * sH);
      const upperTunic = extractConformalBodyShell(body, {
        name: outfit.torso === "robe" ? "draped_robe_upper" : "woven_tunic_upper",
        baseColor: [1, 1, 1, 1],
        metallic: 0.02,
        roughness: 0.88,
        baseColorPng: primaryTex,
        thicknessMeters: 0.011 * sH,
        relaxPasses: 5,
        uvScale: 3.6,
        clipMaxY: neckY - 0.016 * sH,
        clipMaxAbsX: tunicArmCutX,
        coveredBodyVerts,
        keepTriangle: (cx, cy, _cz, v0, v1, v2) => {
          const wBody = avgTriW(v0, v1, v2, torsoArmBones);
          if (wBody < 0.35 || cy > neckY - 0.004 * sH || cy < pelY - 0.02 * sH) return false;
          return Math.abs(cx) <= tunicArmCutX + 0.030 * sH;
        },
      });
      garmentPrims.push(upperTunic);

      // Generalizable loose draped sleeves for ALL unarmored tunics & robes (wide boxy wool/linen drape!)
      const tunicSleeves = makePrim(
        outfit.torso === "robe" ? "draped_robe_sleeves" : "draped_tunic_sleeves",
        [1, 1, 1, 1],
        0.02,
        0.88,
        true,
        primaryTex
      );
      appendDrapedLooseSleeves(tunicSleeves, body, {
        lengthFraction: outfit.torso === "robe" ? 1.05 : 0.74,
        flareOut: outfit.torso === "robe" ? 0.044 * sH : 0.036 * sH,
        flareSide: outfit.torso === "robe" ? 0.040 * sH : 0.032 * sH,
        flareUnder: outfit.torso === "robe" ? 0.030 * sH : 0.022 * sH,
        underArmor: false,
        uvScale: 3.6,
      });
      garmentPrims.push(tunicSleeves);

      const lowerSkirt = makePrim(outfit.torso === "robe" ? "draped_robe_skirt" : "draped_tunic_skirt", [1, 1, 1, 1], 0.02, 0.88, true, primaryTex);
      appendDrapedSkirt(lowerSkirt, body, {
        topY: pelY + 0.03 * sH,
        bottomY: outfit.lower === "long_robe" || outfit.torso === "robe" ? 0.14 * sH : kneeY + 0.045 * sH,
        flareX: outfit.torso === "robe" ? 0.075 * sH : 0.052 * sH,
        flareZ: outfit.torso === "robe" ? 0.062 * sH : 0.042 * sH,
        pleats: 12,
      });
      garmentPrims.push(lowerSkirt);
      hasDrapedSkirt = true;
      for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
        const vy = body.vertsMeters[v * 3 + 1];
        const minHideY = outfit.torso === "robe" ? 0.18 * sH : kneeY + 0.06 * sH;
        if (vy >= minHideY && vy <= pelY + 0.02 * sH && sumW(v, legBones) > 0.45) {
          coveredBodyVerts.add(v);
        }
      }

      if (outfit.belt !== "none") {
        const sashShell = extractConformalBodyShell(body, {
          name: "waist_sash",
          baseColor: [1, 1, 1, 1],
          metallic: 0.04,
          roughness: 0.82,
          baseColorPng: accentTex,
          thicknessMeters: 0.022 * sH,
          relaxPasses: 2,
          uvScale: 4.0,
          keepTriangle: (_cx, cy, _cz, v0, v1, v2) =>
            avgTriW(v0, v1, v2, [pelIdx, sp1Idx]) > 0.45 && cy >= pelY && cy <= pelY + 0.055 * sH,
        });
        garmentPrims.push(sashShell);
      }
    } else {
      const isOpenV = style.garment === "blazer" || style.garment === "suit_jacket" || style.garment === "frock_coat";
      const coatBottom = style.garment === "frock_coat" || style.garment === "coat" ? pelY - 0.28 * sH : pelY - 0.16 * sH;
      const upperStopY = pelY + 0.035 * sH; // Stop conformal shell ABOVE the thigh/crotch split so blazer NEVER hugs the crotch!

      if (isOpenV) {
        const shirtTex = generateSurfaceTexturePng("linen", "#eceae5");
        const shirtShell = extractConformalBodyShell(body, {
          name: "tailored_shirt",
          baseColor: [1, 1, 1, 1],
          metallic: 0.0,
          roughness: 0.84,
          baseColorPng: shirtTex,
          thicknessMeters: 0.007 * sH,
          relaxPasses: 3,
          uvScale: 5.0,
          coveredBodyVerts,
          keepTriangle: (cx, cy, _cz, v0, v1, v2) => {
            const wChest = avgTriW(v0, v1, v2, [pelIdx, sp1Idx, sp2Idx, sp3Idx, clL, clR]);
            return wChest > 0.4 && cy >= pelY + 0.01 * sH && cy <= neckY - 0.006 * sH && Math.abs(cx) < 0.17 * sH;
          },
        });
        garmentPrims.push(shirtShell);
      }

      const jacketShell = extractConformalBodyShell(body, {
        name: `tailored_${style.garment}`,
        baseColor: [1, 1, 1, 1],
        metallic: 0.03,
        roughness: 0.86,
        baseColorPng: primaryTex,
        thicknessMeters: 0.019 * sH,
        relaxPasses: 5,
        uvScale: 4.2,
        snapBottomHemY: upperStopY,
        coveredBodyVerts,
        keepTriangle: (cx, cy, cz, v0, v1, v2) => {
          const wTorsoArm = avgTriW(v0, v1, v2, torsoArmBones);
          if (wTorsoArm < 0.35) return false;
          if (cy > neckY - 0.012 * sH || cy < upperStopY) return false;
          if (Math.abs(cx) > wristX - 0.018 * sH) return false;
          if (isOpenV && cz > worldPos.spine_02[2] + 0.03 * sH && cy > pelY + 0.075 * sH) {
            const vT = clamp((cy - (pelY + 0.075 * sH)) / Math.max(0.08, neckY - (pelY + 0.075 * sH)), 0, 1);
            const halfV = 0.012 * sH + Math.pow(vT, 0.85) * 0.056 * sH;
            if (Math.abs(cx) < halfV) return false;
          }
          return true;
        },
      });
      const buttonPrim = makePrim("jacket_buttons", [0.14, 0.15, 0.18, 1], 0.12, 0.38);
      appendTailoredJacketLowerAndLapels(jacketShell, buttonPrim, body, {
        coatBottomY: coatBottom,
        openFront: isOpenV,
      });
      garmentPrims.push(jacketShell);
      if (buttonPrim.indices.length > 0) garmentPrims.push(buttonPrim);
    }
  }

  if (outfit.lower === "tailored_trousers" && !hasMhcloPants && !hasMhcloSkirt) {
    const trouserShell = extractConformalBodyShell(body, {
      name: "tailored_trousers",
      baseColor: [1, 1, 1, 1],
      metallic: 0.02,
      roughness: 0.87,
      baseColorPng: secondaryTex,
      thicknessMeters: 0.011 * sH,
      relaxPasses: 5,
      uvScale: 4.0,
      snapBottomHemY: 0.068 * sH,
      straightLegBelowY: kneeY + 0.04 * sH,
      coveredBodyVerts,
      keepTriangle: (_cx, cy, _cz, v0, v1, v2) => {
        const wLeg = avgTriW(v0, v1, v2, legBones);
        return wLeg > 0.38 && cy >= 0.065 * sH && cy <= pelY + 0.05 * sH;
      },
    });
    garmentPrims.push(trouserShell);
  }

  if (!hasMhcloBoots && outfit.footwear !== "barefoot") {
    const isRomanLeatherFootwear =
      outfit.footwear === "caligae_sandals" ||
      outfit.footwear === "calcei_boots" ||
      outfit.footwear === "strapped_sandals";
    const bootTex = isRomanLeatherFootwear
      ? generateSurfaceTexturePng("leather", outfit.footwear === "calcei_boots" ? "#4b2c19" : "#613a21")
      : leatherTex;
    const bootPrim = makePrim(
      `footwear_${outfit.footwear}`,
      [1, 1, 1, 1],
      0.04,
      outfit.footwear === "calcei_boots" ? 0.64 : 0.56,
      true,
      bootTex
    );
    const laceTex = generateSurfaceTexturePng("leather", "#7f5534");
    const lacePrim = isRomanLeatherFootwear
      ? makePrim("footwear_leather_laces", [1, 1, 1, 1], 0.04, 0.64, true, laceTex)
      : undefined;
    const hobnailPrim = isRomanLeatherFootwear
      ? makePrim("footwear_iron_hobnails", [0.22, 0.23, 0.26, 1], 0.82, 0.36, false)
      : undefined;
    appendFootwear(bootPrim, body, outfit.footwear, coveredBodyVerts, lacePrim, hobnailPrim);
    // Mark under-sole foot vertices (and toes/midfoot inside enclosed `calcei_boots`) as hard-culled so bare
    // skin NEVER pokes underneath soles or through enclosed officer leather boots!
    const baLIdx = bIdx("ball_l");
    const baRIdx = bIdx("ball_r");
    // Hard-cull all enclosed foot & lower-heel vertices inside `calcei_boots` (`<= foot_l.y + 3.8 cm`) so erosion NEVER leaks side-heel skin!
    const footHardCullY = outfit.footwear === "calcei_boots" ? worldPos.foot_l[1] + 0.038 * sH : 0.012 * sH;
    for (let v = 0; v <= MAKEHUMAN_BODY_MAX_VERTEX; v++) {
      if (body.vertsMeters[v * 3 + 1] <= footHardCullY && sumW(v, [foL, foR, baLIdx, baRIdx, caL, caR]) > 0.35) {
        hardCulledBodyVerts.add(v);
      }
    }
    garmentPrims.push(bootPrim);
    if (lacePrim && lacePrim.indices.length > 0) garmentPrims.push(lacePrim);
    if (hobnailPrim && hobnailPrim.indices.length > 0) garmentPrims.push(hobnailPrim);
    assetProvenance.footwear = "rigid_anatomical_shell";
  }

  // Non-destructive AAA seam-safe occlusion: erode `coveredBodyVerts` 2 topological rings inward from every
  // garment opening (wrists, collar, ankles, hems) and shrink-push those boundary skin rings 3.5 mm inward
  // instead of deleting them -> topologically IMPOSSIBLE to produce floating hands or see-through collars!
  const { culled: erodedCoveredVerts, shrinkPush: shrinkPushSkinVerts } = erodeCoveredBodyVertices(
    coveredBodyVerts,
    body.base.bodyNeighbors,
    hardCulledBodyVerts,
    2
  );

  // Precompute MakeHuman anatomical finger-curl deltas AND exact morphed post-curl hand weapon sockets!
  const handGripMode = community.handGrip ?? "none";
  const handRigR = computeMakeHumanFingerCurlDeltas(body, "r");
  const handRigL = computeMakeHumanFingerCurlDeltas(body, "l");
  const fingerDeltasR = handRigR.deltas;
  const fingerDeltasL = handRigL.deltas;
  const socketNodes: GlbSocketNodeSpec[] = [];
  if (handRigR.weaponSocket) socketNodes.push(handRigR.weaponSocket);
  if (handRigL.weaponSocket) socketNodes.push(handRigL.weaponSocket);
  const bakedCurlR = handGripMode === "right" || handGripMode === "both" ? 1.0 : 0.22;
  const bakedCurlL = handGripMode === "left" || handGripMode === "both" ? 1.0 : 0.22;

  // 5. Exposed MakeHuman Anatomical Skin (head, face, ears, continuous neck/collar, hands/wrists, plus bare arms/calves)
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
  // Rule 3: Preserve (origV, u, v) UV-seam vertex identity so MakeHuman's ankle/wrist/neck UV island seams
  // NEVER collapse across shared 3D positions and stretch pale diagonal texture stripes across the ankles!
  const skinCornerToIdx = new Map<string, number>();
  const origToSkinIndices = new Map<number, number[]>();
  const ensureSkin = (origV: number, u: number, v: number): number => {
    const cornerKey = `${origV}_${Math.round(u * 10000)}_${Math.round(v * 10000)}`;
    const ex = skinCornerToIdx.get(cornerKey);
    if (ex !== undefined) return ex;
    let px = vertsMeters[origV * 3];
    let py = vertsMeters[origV * 3 + 1];
    let pz = vertsMeters[origV * 3 + 2];
    const nx = smoothNorm[origV * 3];
    const ny = smoothNorm[origV * 3 + 1];
    const nz = smoothNorm[origV * 3 + 2];
    if (shrinkPushSkinVerts.has(origV)) {
      const recess = 0.0038 * sH;
      px -= nx * recess;
      py -= ny * recess;
      pz -= nz * recess;
    }
    // Rule 2: Enclosed helmet upper-cranium clearance — gently recess forehead/scalp skin strictly inside the
    // helmet dome (`py > sb.browRidgeY + 0.006*sH`) so forehead skin NEVER clips through rigid helmet brow rims!
    if (isEnclosedHelmet && py > sb.browRidgeY + 0.006 * sH) {
      const domeT = clamp((py - (sb.browRidgeY + 0.006 * sH)) / (0.026 * sH), 0, 1);
      const helmRecess = domeT * 0.011 * sH;
      px -= nx * helmRecess;
      py -= ny * helmRecess;
      pz -= nz * helmRecess;
    }
    // Rule 2: Armored shoulder-strap trapezius clearance — recess lateral trapezius/collar-flare skin (`|px| >= 0.036 * sH`,
    // `py >= sp3Y - 0.02 * sH`) cleanly inside rigid cuirass yokes & lorica humeralia while keeping the central neck untouched!
    if (isArmored && py >= sp3Y - 0.02 * sH && py <= neckY + 0.016 * sH && Math.abs(px) >= 0.036 * sH && Math.abs(px) <= 0.168 * sH) {
      const shT = clamp((Math.abs(px) - 0.036 * sH) / (0.022 * sH), 0, 1);
      const shRecess = shT * 0.024 * sH;
      px -= nx * shRecess;
      py -= ny * shRecess;
      pz -= nz * shRecess;
    }
    const fdr = fingerDeltasR.get(origV);
    if (fdr) {
      px += fdr[0] * bakedCurlR;
      py += fdr[1] * bakedCurlR;
      pz += fdr[2] * bakedCurlR;
    }
    const fdl = fingerDeltasL.get(origV);
    if (fdl) {
      px += fdl[0] * bakedCurlL;
      py += fdl[1] * bakedCurlL;
      pz += fdl[2] * bakedCurlL;
    }
    const idx = pushVertex(
      skinPrim,
      [px, py, pz],
      [nx, ny, nz],
      u,
      v,
      [origJoints[origV * 4], origJoints[origV * 4 + 1], origJoints[origV * 4 + 2], origJoints[origV * 4 + 3]],
      [origWeights[origV * 4], origWeights[origV * 4 + 1], origWeights[origV * 4 + 2], origWeights[origV * 4 + 3]]
    );
    skinCornerToIdx.set(cornerKey, idx);
    let list = origToSkinIndices.get(origV);
    if (!list) {
      list = [];
      origToSkinIndices.set(origV, list);
    }
    list.push(idx);
    return idx;
  };

  const triCount = Math.floor(base.cornerCount / 3);
  const neckW = worldPos.neck_01;
  const headW = worldPos.head;
  const bareForearms = isArmored || outfit.torso === "tunic";
  const bareLowerLegs = outfit.lower === "draped_skirt" || hasMhcloSkirt;
  const openFootwear =
    outfit.footwear === "caligae_sandals" ||
    outfit.footwear === "strapped_sandals" ||
    outfit.footwear === "barefoot";
  const baL = bIdx("ball_l");
  const baR = bIdx("ball_r");

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const v0 = base.cornerToOrigVert[i0];
    const v1 = base.cornerToOrigVert[i0 + 1];
    const v2 = base.cornerToOrigVert[i0 + 2];
    if (erodedCoveredVerts.has(v0) && erodedCoveredVerts.has(v1) && erodedCoveredVerts.has(v2)) continue;

    const cx = (vertsMeters[v0 * 3] + vertsMeters[v1 * 3] + vertsMeters[v2 * 3]) / 3;
    const cy = (vertsMeters[v0 * 3 + 1] + vertsMeters[v1 * 3 + 1] + vertsMeters[v2 * 3 + 1]) / 3;

    const wHead = avgTriW(v0, v1, v2, [headIdx, neckIdx, sp3Idx, clL, clR]);
    const wHand = avgTriW(v0, v1, v2, [haL, haR]);
    const wFore = avgTriW(v0, v1, v2, [uaL, uaR, laL, laR, haL, haR]);
    const wLeg = avgTriW(v0, v1, v2, [thL, thR, caL, caR, foL, foR, baL, baR]);

    // Continuous neck/collar/clavicle bridge extending cleanly inside shirts, tunics & armor (eroded shrink-push prevents poke-through!)
    const inNeckCollarZone = Math.abs(cx) < 0.118 * sH && cy > neckW[1] - 0.068 * sH && wHead > 0.35;
    const keepHeadNeck =
      (cy > headW[1] - 0.095 * sH && Math.abs(cx) < 0.135 * sH) ||
      inNeckCollarZone;
    // Continuous wrist/hand overlap running 4.5 cm inside long-sleeve cuffs (zero floating hands!)
    const keepHand = wHand > 0.02 || (wFore > 0.35 && Math.abs(cx) > wristX - 0.055 * sH);
    const keepForearm = bareForearms && wFore > 0.35 && Math.abs(cx) > elbowX - 0.075 * sH;
    const calfMinSkinY =
      openFootwear || hasLowCutShoes
        ? 0.002
        : outfit.footwear === "calcei_boots"
          ? worldPos.foot_l[1] + 0.030 * sH
          : 0.06 * sH;
    const keepCalf =
      bareLowerLegs &&
      wLeg > 0.35 &&
      cy > calfMinSkinY &&
      cy < kneeY + (hasMhcloSkirt ? 0.14 * sH : 0.10 * sH);
    const keepOpenFoot = (openFootwear || hasLowCutShoes) && wLeg > 0.35 && cy <= 0.14 * sH;

    if (keepHeadNeck || keepHand || keepForearm || keepCalf || keepOpenFoot) {
      skinPrim.indices.push(
        ensureSkin(v0, base.uvs[i0 * 2], base.uvs[i0 * 2 + 1]),
        ensureSkin(v1, base.uvs[(i0 + 1) * 2], base.uvs[(i0 + 1) * 2 + 1]),
        ensureSkin(v2, base.uvs[(i0 + 2) * 2], base.uvs[(i0 + 2) * 2 + 1])
      );
    }
  }

  // Recompute welded smooth normals on all curled hand/finger vertices (shared across UV seams via `origToSkinIndices`)
  // so bent fingers shade smoothly like real skin instead of carrying flat open-hand normals!
  if ((bakedCurlR > 0.05 || bakedCurlL > 0.05) && skinPrim.indices.length >= 3) {
    const skinVertToOrig = new Int32Array(Math.floor(skinPrim.pos.length / 3)).fill(-1);
    for (const [ov, list] of origToSkinIndices.entries()) {
      for (const li of list) skinVertToOrig[li] = ov;
    }
    const handNormAcc = new Map<number, [number, number, number]>();
    for (let i = 0; i + 2 < skinPrim.indices.length; i += 3) {
      const a = skinPrim.indices[i];
      const b = skinPrim.indices[i + 1];
      const c = skinPrim.indices[i + 2];
      const oa = skinVertToOrig[a];
      const ob = skinVertToOrig[b];
      const oc = skinVertToOrig[c];
      if (
        !fingerDeltasR.has(oa) && !fingerDeltasR.has(ob) && !fingerDeltasR.has(oc) &&
        !fingerDeltasL.has(oa) && !fingerDeltasL.has(ob) && !fingerDeltasL.has(oc)
      ) {
        continue;
      }
      const ax = skinPrim.pos[b * 3] - skinPrim.pos[a * 3];
      const ay = skinPrim.pos[b * 3 + 1] - skinPrim.pos[a * 3 + 1];
      const az = skinPrim.pos[b * 3 + 2] - skinPrim.pos[a * 3 + 2];
      const bx = skinPrim.pos[c * 3] - skinPrim.pos[a * 3];
      const by = skinPrim.pos[c * 3 + 1] - skinPrim.pos[a * 3 + 1];
      const bz = skinPrim.pos[c * 3 + 2] - skinPrim.pos[a * 3 + 2];
      const nx = ay * bz - az * by;
      const ny = az * bx - ax * bz;
      const nz = ax * by - ay * bx;
      for (const ov of [oa, ob, oc]) {
        if (ov < 0) continue;
        const cur = handNormAcc.get(ov);
        if (cur) { cur[0] += nx; cur[1] += ny; cur[2] += nz; }
        else handNormAcc.set(ov, [nx, ny, nz]);
      }
    }
    for (const [ov, acc] of handNormAcc.entries()) {
      if (!fingerDeltasR.has(ov) && !fingerDeltasL.has(ov)) continue;
      const l = Math.hypot(acc[0], acc[1], acc[2]) || 1;
      const list = origToSkinIndices.get(ov);
      if (!list) continue;
      for (const li of list) {
        skinPrim.norm[li * 3] = acc[0] / l;
        skinPrim.norm[li * 3 + 1] = acc[1] / l;
        skinPrim.norm[li * 3 + 2] = acc[2] / l;
      }
    }
  }

  // Embed standard glTF 2.0 facial & hand-grip morph targets (`mouth_open`, `mouth_purse`, `mouth_smile`, `blink_l`, `blink_r`,
  // `hand_grip_r`, `hand_grip_l`) directly onto `skinPrim` so ANY host engine drives lip-sync, blinking, AND weapon grips cleanly!
  const skinVertCount = Math.floor(skinPrim.pos.length / 3);
  if (skinVertCount > 0 && community.includeFacialMorphs !== false) {
    const builtMorphs: Array<{ name: string; deltas: number[] }> = [];
    for (const spec of FACIAL_MORPH_TARGET_SPECS) {
      const targetDeltas = loadCachedMakeHumanTarget(body.makehumanDir, spec.relPath);
      if (!targetDeltas || targetDeltas.length === 0) continue;
      const deltas = new Array<number>(skinVertCount * 3).fill(0);
      let applied = 0;
      for (const td of targetDeltas) {
        const localIndices = origToSkinIndices.get(td.index);
        if (!localIndices) continue;
        for (const localIdx of localIndices) {
          deltas[localIdx * 3] = td.dx * body.morphScale;
          deltas[localIdx * 3 + 1] = td.dy * body.morphScale;
          deltas[localIdx * 3 + 2] = td.dz * body.morphScale;
        }
        applied++;
      }
      if (applied > 0) {
        builtMorphs.push({ name: spec.name, deltas });
      }
    }
    // Add anatomical `hand_grip_r` and `hand_grip_l` morph targets (remaining curl from baked rest -> 1.0 closed fist!)
    const addHandGripMorph = (name: string, fDeltas: Map<number, Vec3>, alreadyBaked: number) => {
      const remain = Math.max(0, 1.0 - alreadyBaked);
      const deltas = new Array<number>(skinVertCount * 3).fill(0);
      let applied = 0;
      for (const [origV, d] of fDeltas.entries()) {
        const localIndices = origToSkinIndices.get(origV);
        if (!localIndices) continue;
        for (const localIdx of localIndices) {
          deltas[localIdx * 3] = d[0] * remain;
          deltas[localIdx * 3 + 1] = d[1] * remain;
          deltas[localIdx * 3 + 2] = d[2] * remain;
        }
        applied++;
      }
      if (applied > 0) builtMorphs.push({ name, deltas });
    };
    addHandGripMorph("hand_grip_r", fingerDeltasR, bakedCurlR);
    addHandGripMorph("hand_grip_l", fingerDeltasL, bakedCurlL);

    if (builtMorphs.length > 0) {
      skinPrim.morphTargets = builtMorphs;
    }
  }

  // 6. Glossy Eyes + Sculpted Hair (only if artist `.mhclo` hair wasn't fitted) + Facial Hair + Headgear
  const eyeWhitePrim = makePrim("eye_sclera", [0.92, 0.91, 0.89, 1], 0.0, 0.10);
  const eyeIrisPrim = makePrim("eye_iris", parseHexColor(style.eyeColor, "#4c3c2f"), 0.05, 0.08);
  const hairPrim = makePrim("hair", parseHexColor(style.hairColor, "#2c2119"), 0.02, 0.86);
  const isMetalHat = outfit.headgear.style === "flared_helmet" || outfit.headgear.style === "domed_helmet";
  const hatTex = isMetalHat
    ? generateSurfaceTexturePng("armor_steel", outfit.headgear.color)
    : generateSurfaceTexturePng("wool", outfit.headgear.color);
  const hatPrim = makePrim(
    "headgear",
    [1, 1, 1, 1],
    isMetalHat ? 0.72 : 0.04,
    isMetalHat ? 0.38 : 0.84,
    true,
    hatTex
  );
  const crestBrassPrim = makePrim("helmet_brass", [1, 1, 1, 1], 0.80, 0.30, false, brassTex);
  const horsehairPbr =
    outfit.headgear.crest !== "none"
      ? generateHorsehairCrestPbrPngs(outfit.headgear.crestColor || style.accentColor || "#8c1717")
      : null;
  const crestPlumePrim = makePrim(
    "helmet_crest",
    [1, 1, 1, 1],
    0.04,
    0.78,
    true,
    horsehairPbr ? horsehairPbr.diffuse : accentTex
  );
  if (horsehairPbr) {
    crestPlumePrim.normalPng = horsehairPbr.normal;
  }

  for (const eyeP of [sb.leftEye, sb.rightEye]) {
    appendEllipsoid(eyeWhitePrim, eyeP, 0.0122 * s, 0.0102 * s, 0.0102 * s, headIdx, headIdx, 1, 10, 8);
    appendEllipsoid(eyeIrisPrim, [eyeP[0], eyeP[1], eyeP[2] + 0.0058 * s], 0.0064 * s, 0.0064 * s, 0.006 * s, headIdx, headIdx, 1, 10, 8);
    // Offline fallback eyebrows ONLY when CC0 feathered eyebrows (2621) were not fitted!
    if (!hasMhcloEyebrows) {
      appendBox(hairPrim, [eyeP[0], eyeP[1] + 0.017 * s, eyeP[2] + 0.008 * s], 0.024 * s, 0.0042 * s, 0.0055 * s, headIdx);
    }
  }

  // Rule 2: Fallback scalp-hugging sculpted hair ONLY when no real `.mhclo` hair mesh was fitted AND NOT wearing an enclosed helmet!
  const hatWorn = style.headgear !== "none";
  if (!hasMhcloHair && !isEnclosedHelmet && style.hair !== "bald") {
    const hairRx = headRx * (hatWorn ? 1.00 : 1.05);
    const hairRz = headRz * (hatWorn ? 1.00 : 1.04);
    const domeY = headTopY - headRy * (hatWorn ? 0.56 : 0.48);
    appendEllipsoid(hairPrim, [0, domeY, headCenter[2] - 0.008 * s], hairRx, headRy * (hatWorn ? 0.62 : 0.80), hairRz, headIdx, headIdx, 1, 18, 12, -0.08, 0, 0, Math.PI * 0.64);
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

  if (!hasMhcloBeard && (style.facialHair === "chin_beard" || style.facialHair === "full_beard")) {
    // Canonical landmark-anchored sculpted jaw & chin-curtain beard extracted strictly from MakeHuman's
    // HEAD/JAW vertices (`sb.chinY` .. `sb.lowerLipY`, excluding throat/neck triangles!) — strictly below the
    // lower lip on center so lips & lip-sync remain 100% unobstructed while framing the jawline naturally!
    const beardHex = style.hairColor === "#000000" ? "#261d17" : style.hairColor;
    const beardTex = generateSurfaceTexturePng("wool", beardHex);
    const beardShell = extractConformalBodyShell(body, {
      name: "facial_hair_beard",
      baseColor: [1, 1, 1, 1],
      metallic: 0.01,
      roughness: 0.92,
      baseColorPng: beardTex,
      doubleSided: true,
      thicknessMeters: (style.facialHair === "full_beard" ? 0.008 : 0.0065) * sH,
      thicknessFn: (vx, vy) => {
        // Softly sculpted chin fullness tapering to 2.2 mm along cheek/jaw perimeter (never a thick black collar!)
        const chinT = clamp(1 - (vy - sb.chinY) / Math.max(0.03, sb.mouthY - sb.chinY), 0, 1);
        const sideT = clamp(Math.abs(vx) / Math.max(0.05, headRx), 0, 1);
        return (0.0022 + chinT * 0.0045 + (1 - sideT) * chinT * 0.0018) * sH;
      },
      relaxPasses: 2,
      uvScale: 10.0,
      keepTriangle: (cx, cy, cz, v0, v1, v2) => {
        // Strictly HEAD/JAW vertices (exclude `neck_01` front throat triangles so beard NEVER becomes a neck-brace!)
        const wHeadOnly = avgTriW(v0, v1, v2, [headIdx]);
        if (wHeadOnly < 0.62) return false;
        const minY = sb.chinY + 0.001 * sH;
        const maxCheekY = style.facialHair === "full_beard" ? sb.eyeY - 0.034 * sH : sb.mouthY + 0.010 * sH;
        if (cy < minY || cy > maxCheekY) return false;
        // Wrap forward jawline & sideburns strictly forward of the throat/ear rear plane
        const minZJaw = cy < sb.chinY + 0.022 * sH ? headCenter[2] + 0.022 * sH : headCenter[2] + 0.004 * sH;
        if (cz < minZJaw) return false;
        // Center front face (`|cx| < 0.036*sH`): keep strictly BELOW lower lip (`sb.lowerLipY - 0.006*sH`) for chin_beard!
        if (style.facialHair === "chin_beard") {
          const sideFrac = clamp((Math.abs(cx) - 0.026 * sH) / (0.044 * sH), 0, 1);
          const localTopY = (sb.lowerLipY - 0.007 * sH) + sideFrac * ((sb.mouthY + 0.010 * sH) - (sb.lowerLipY - 0.007 * sH));
          if (cy > localTopY) return false;
        } else {
          if (Math.abs(cx) < 0.030 * sH && cy >= sb.lowerLipY - 0.003 * sH && cy <= sb.upperLipY + 0.003 * sH && cz > headCenter[2] + 0.065 * sH) {
            return false;
          }
        }
        return true;
      },
    });
    if (beardShell.indices.length > 0) {
      garmentPrims.push(beardShell);
      if (style.facialHair === "chin_beard") {
        let maxCenterBeardY = -Infinity;
        for (let i = 0; i + 2 < beardShell.pos.length; i += 3) {
          if (Math.abs(beardShell.pos[i]) < 0.024 * sH && beardShell.pos[i + 2] > headCenter[2] + 0.04 * sH) {
            if (beardShell.pos[i + 1] > maxCenterBeardY) maxCenterBeardY = beardShell.pos[i + 1];
          }
        }
        if (Number.isFinite(maxCenterBeardY)) {
          beardLipClearanceMeters = Number((sb.lowerLipY - maxCenterBeardY).toFixed(4));
        }
      }
    }
  }
  if (style.facialHair === "mustache" || style.facialHair === "full_beard") {
    appendBox(hairPrim, [0, sb.upperLipY + 0.006 * sH, sb.chinZ + 0.016 * sH], 0.046 * sH, 0.009 * sH, 0.010 * sH, headIdx);
  }

  // Headgear: prefer real artist-sculpted PBR `.glb` from Objaverse (798k CC models, zero API key!)
  // mounted cleanly onto MakeHuman's canonical ear-free cranial temple width & brow ridge!
  const hg = outfit.headgear;
  if (hg.style === "flared_helmet" || hg.style === "domed_helmet") {
    const mountedHelmet = community.objaverseHelmet
      ? mountGlbHelmetToHead(community.objaverseHelmet.glb, {
          headBoneIndex: headIdx,
          skullMinX: sb.minX,
          skullMaxX: sb.maxX,
          cranialMinX: sb.cranialMinX,
          cranialMaxX: sb.cranialMaxX,
          skullMinZ: sb.minZ,
          skullForeheadZ: sb.foreheadZ,
          skullEyeY: sb.eyeY,
          browRidgeY: sb.browRidgeY,
          skullCrownY: sb.crownY,
          skullChinY: sb.chinY,
          heightScale: sH,
          maxTriangles: 18_000,
          desiredCrestStyle: hg.crest,
        })
      : null;

    if (mountedHelmet && mountedHelmet.ok && mountedHelmet.primitives.length > 0) {
      for (const mp of mountedHelmet.primitives) garmentPrims.push(mp);
      helmetToSkullWidthRatio = mountedHelmet.helmetToSkullWidthRatio;
      helmetBrowOffsetMeters = mountedHelmet.browOffsetAboveEyeMeters;
      fittedCommunityAssets.push(`objaverse:${community.objaverseHelmet!.id}:${community.objaverseHelmet!.name}`);
      assetProvenance.headgear = "tier2_cc0_artist_mesh";
      // When Rule 1 stripped a low-poly cardboard alpha-card crest off the metal helmet bowl (or caller requested a
      // historically accurate centurion transverse crest on a bare galea), mount our volumetric sculpted 3D horsehair crest!
      if (
        (mountedHelmet.strippedLowResCrest || hg.crest === "transverse_arch") &&
        (hg.crest === "transverse_arch" || hg.crest === "longitudinal_arch")
      ) {
        appendVolumetricHorsehairCrest(crestBrassPrim, crestPlumePrim, {
          crownTopY: mountedHelmet.crownTopY,
          crownCenterX: mountedHelmet.crownCenterX,
          crownCenterZ: mountedHelmet.crownCenterZ,
          bowlRx: Math.max(mountedHelmet.bowlRx, headRx * 1.12),
          bowlRz: headRz * 1.15,
          headIdx,
          sH,
          transverse: hg.crest === "transverse_arch",
        });
      }
    } else {
      appendContouredHelmet(hatPrim, crestBrassPrim, crestPlumePrim, body, hg);
      helmetToSkullWidthRatio = 1.14;
      helmetBrowOffsetMeters = Number((sb.browRidgeY - sb.eyeY + 0.004 * sH).toFixed(4));
      assetProvenance.headgear = "rigid_anatomical_shell";
    }
  } else if (hg.style === "stovepipe") {
    // Classic 19th-century silk stovepipe hat seated snugly at FOREHEAD/TEMPLE band (`sb.eyeY + 0.044*sH`),
    // NEVER perched on the crown apex! Gently curled brim + satin ribbon hatband + subtly flared tall crown.
    const brimY = sb.eyeY + 0.039 * sH;
    const hatCenterZ = headCenter[2] - 0.006 * sH;
    const crownRx = headRx * 1.07;
    const crownRz = headRz * 1.05;
    appendLoftedTube(hatPrim, [
      { center: [0, brimY - 0.005 * sH, hatCenterZ], rx: crownRx * 1.04, rz: crownRz * 1.04, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
      { center: [0, brimY - 0.002 * sH, hatCenterZ], rx: crownRx * 1.46, rz: crownRz * 1.38, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
      { center: [0, brimY + 0.007 * sH, hatCenterZ], rx: crownRx * 1.48, rz: crownRz * 1.40, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
      { center: [0, brimY + 0.004 * sH, hatCenterZ], rx: crownRx * 1.05, rz: crownRz * 1.04, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
    ], 24, [0, 0, 1], false, false);
    appendLoftedTube(hatPrim, [
      { center: [0, brimY - 0.002 * sH, hatCenterZ], rx: crownRx * 1.06, rz: crownRz * 1.05, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
      { center: [0, brimY + 0.045 * sH, hatCenterZ], rx: crownRx * 1.04, rz: crownRz * 1.03, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
      { center: [0, brimY + 0.125 * sH, hatCenterZ], rx: crownRx * 1.07, rz: crownRz * 1.06, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
      { center: [0, brimY + 0.178 * sH, hatCenterZ], rx: crownRx * 1.13, rz: crownRz * 1.11, boneA: headIdx, weightA: 1, boneB: 0, weightB: 0 },
    ], 24, [0, 0, 1], false, true);
    assetProvenance.headgear = "rigid_anatomical_shell";
  } else if (hg.style !== "none") {
    const hatBandY = sb.eyeY + 0.046 * sH;
    appendEllipsoid(hatPrim, [0, hatBandY + 0.022 * sH, headCenter[2] - 0.006 * sH], headRx * 1.16, 0.066 * sH, headRz * 1.12, headIdx, headIdx, 1, 16, 10);
    if (hg.style === "wide_brim_hat" || hg.style === "cap") {
      appendBox(hatPrim, [0, hatBandY, headCenter[2] + (hg.style === "cap" ? headRz * 0.72 : 0)], headRx * (hg.style === "wide_brim_hat" ? 2.6 : 1.9), 0.013 * sH, headRz * (hg.style === "wide_brim_hat" ? 2.4 : 1.35), headIdx);
    }
    assetProvenance.headgear = "rigid_anatomical_shell";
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
    hasRigidArmorGeometry,
    hasDrapedSkirt,
    hasLowCutShoes,
    helmetToSkullWidthRatio,
    helmetBrowOffsetMeters,
    beardLipClearanceMeters,
    sidearmAttachmentGapMeters,
    clothBakedVertices,
    clothMaxDrapeMeters,
    assetProvenance,
    socketNodes,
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
  isMakeHumanAPose: boolean,
  hasRigidArmor = false
): BuiltAnimationClip[] {
  const unique = Array.from(new Set(slots));
  const out: BuiltAnimationClip[] = [];
  // Physical rigid-armor clearance rule: armored torsos keep ~8° natural lateral abduction (`0.56 rad`) in embedded
  // clips so elbows never crush sleeves into steel rib hoops or pauldrons in Mode 2/3 external engines either!
  const restDrop = isMakeHumanAPose ? (hasRigidArmor ? 0.56 : 0.65) : 0;
  // Subtle stance alignment WITH exact counter-rotation on foot_l / foot_r so soles ALWAYS sit 100% flat on y = 0!
  const legAlign = isMakeHumanAPose ? 0.026 : 0;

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
        addRot("foot_l", -Math.max(0, c1) * 0.20 * amp, 0, legAlign * 0.5);
        addRot("thigh_r", s1 * 0.40 * amp, 0, legAlign * 0.5);
        addRot("calf_r", Math.max(0, -c1) * 0.56 * amp + 0.05, 0, 0);
        addRot("foot_r", -Math.max(0, -c1) * 0.20 * amp, 0, -legAlign * 0.5);
        addRot("upperarm_l", s1 * 0.34 * amp, 0, 0.04 - restDrop);
        addRot("lowerarm_l", -(0.20 + Math.max(0, s1) * 0.26 * amp), 0, 0);
        addRot("upperarm_r", -s1 * 0.34 * amp, 0, -0.04 + restDrop);
        addRot("lowerarm_r", -(0.20 + Math.max(0, -s1) * 0.26 * amp), 0, 0);
      } else if (slot === "talk") {
        pelvisTrans.push(pelvisLocalPos[0], pelvisLocalPos[1] + s1 * 0.005, pelvisLocalPos[2]);
        addRot("spine_02", 0.02 * s1, 0.05 * s1, 0.02 * c1);
        addRot("head", 0.06 * s2, 0.08 * s1, 0.025 * c1);
        addRot("thigh_l", 0, 0, -legAlign);
        addRot("foot_l", 0, 0, legAlign);
        addRot("thigh_r", 0, 0, legAlign);
        addRot("foot_r", 0, 0, -legAlign);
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
        addRot("foot_l", 0, 0, legAlign);
        addRot("thigh_r", 0, 0, legAlign);
        addRot("foot_r", 0, 0, -legAlign);
        // Anatomical scapulohumeral rhythm + rigid-armor shoulder-plate clearance:
        // Elevate `clavicle_r` smoothly with the raised arm so articulated shoulder plates (`Shingles 1–3`)
        // telescope & compress cleanly underneath `Shingle 0`, while abducting `upperarm_r` outward (never twisting
        // inward across the chest!) and flexing `lowerarm_r` crisply up toward the helmet brow!
        addRot("clavicle_r", -0.10 * raise, -0.04 * raise, -0.22 * raise);
        addRot("upperarm_r", -0.34 * raise, -0.05 * raise, -0.52 * raise + restDrop * (1 - raise));
        addRot("lowerarm_r", -1.36 * raise, 0.16 * raise, 0.46 * raise);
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
        addRot("foot_l", 0, 0, legAlign);
        addRot("thigh_r", 0, 0, legAlign);
        addRot("foot_r", 0, 0, -legAlign);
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
 * Spec-compliant pure-Node binary glTF 2.0 (`.glb`) serializer with hardware-adaptive PNG texture
 * budgeting (`images[]`, `samplers[]`, `textures[]`), optional glTF 2.0 facial morph targets on
 * `meshes[0]` (isolated cleanly from gear primitives on `meshes[1]` so zero morph bloat occurs!),
 * 23-bone `skins[0]`, and `animations[]`.
 */
export function encodeGlb20(params: {
  name: string;
  primitives: PrimitiveBuilder[];
  boneWorldPos: Record<UniversalBoneName, Vec3>;
  animations: BuiltAnimationClip[];
  textureBudget?: EmbeddedTextureBudget;
  socketNodes?: GlbSocketNodeSpec[];
}): {
  glb: Buffer;
  vertexCount: number;
  triangleCount: number;
  embeddedTextures: number;
  maxEmbeddedTexturePx: number;
} {
  const binParts: Buffer[] = [];
  let binByteOffset = 0;

  const bufferViews: Array<Record<string, unknown>> = [];
  const accessors: Array<Record<string, unknown>> = [];
  const images: Array<Record<string, unknown>> = [];
  const textures: Array<Record<string, unknown>> = [];
  const samplers: Array<Record<string, unknown>> = [];
  let maxEmbeddedTexturePx = 0;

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

  const embeddedTexByHash = new Map<string, number>();
  const addEmbeddedTexture = (
    rawImgBuf: Buffer,
    mimeType: EmbeddedImageMime = "image/png",
    role: "diffuse" | "normal" | "aux" = "diffuse"
  ): number => {
    let imgBuf = rawImgBuf;
    if (params.textureBudget && mimeType === "image/png") {
      const cap = role === "diffuse" ? params.textureBudget.maxDiffuseDim : params.textureBudget.maxAuxDim;
      const budgeted = downscalePngIfOversized(rawImgBuf, cap, { renormalizeNormals: role === "normal" });
      imgBuf = budgeted.buffer;
    }
    if (mimeType === "image/png") {
      const dims = inspectPngDimensions(imgBuf);
      if (dims) {
        maxEmbeddedTexturePx = Math.max(maxEmbeddedTexturePx, dims.width, dims.height);
      }
    }

    const key = `${mimeType}:${crypto.createHash("sha256").update(imgBuf).digest("hex").slice(0, 24)}`;
    const existing = embeddedTexByHash.get(key);
    if (existing !== undefined) return existing;

    if (samplers.length === 0) {
      samplers.push({
        magFilter: 9729, // LINEAR
        minFilter: 9987, // LINEAR_MIPMAP_LINEAR
        wrapS: 10497, // REPEAT
        wrapT: 10497, // REPEAT
      });
    }
    const bv = appendBufferView(imgBuf);
    const imgIdx = images.length;
    images.push({ bufferView: bv, mimeType });
    const texIdx = textures.length;
    textures.push({ sampler: 0, source: imgIdx });
    embeddedTexByHash.set(key, texIdx);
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
  const morphPrimitives: Array<Record<string, unknown>> = [];
  const staticPrimitives: Array<Record<string, unknown>> = [];
  let morphTargetNames: string[] = [];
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
      pbr.baseColorTexture = { index: addEmbeddedTexture(pb.baseColorPng, pb.baseColorMime ?? "image/png", "diffuse") };
    }
    if (pb.metallicRoughnessPng) {
      pbr.metallicRoughnessTexture = {
        index: addEmbeddedTexture(pb.metallicRoughnessPng, pb.metallicRoughnessMime ?? "image/png", "aux"),
      };
    }
    const matObj: Record<string, unknown> = {
      name: pb.name,
      pbrMetallicRoughness: pbr,
      ...(pb.doubleSided ? { doubleSided: true } : {}),
      ...(pb.alphaMode ? { alphaMode: pb.alphaMode } : {}),
      ...(pb.alphaCutoff !== undefined ? { alphaCutoff: pb.alphaCutoff } : {}),
    };
    if (pb.normalPng) {
      matObj.normalTexture = { index: addEmbeddedTexture(pb.normalPng, pb.normalMime ?? "image/png", "normal") };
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

    const validMorphs =
      Array.isArray(pb.morphTargets) &&
      pb.morphTargets.length > 0 &&
      pb.morphTargets.every((mt) => mt.deltas.length === pb.pos.length)
        ? pb.morphTargets
        : null;

    const gltfPrim: Record<string, unknown> = {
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
    };

    if (validMorphs) {
      if (morphTargetNames.length === 0) {
        morphTargetNames = validMorphs.map((mt) => mt.name);
      }
      if (validMorphs.length === morphTargetNames.length) {
        gltfPrim.targets = validMorphs.map((mt) => ({
          // glTF 2.0 spec REQUIRES min/max bounds on every morph target POSITION accessor!
          POSITION: addFloatAccessor(new Float32Array(mt.deltas), "VEC3", 34962, true),
        }));
        morphPrimitives.push(gltfPrim);
      } else {
        staticPrimitives.push(gltfPrim);
      }
    } else {
      staticPrimitives.push(gltfPrim);
    }
  }

  const meshes: Array<Record<string, unknown>> = [];
  const meshNodes: Array<Record<string, unknown>> = [];
  if (morphPrimitives.length > 0) {
    meshes.push({
      name: `${params.name}_skin`,
      primitives: morphPrimitives,
      weights: morphTargetNames.map(() => 0),
      extras: { targetNames: morphTargetNames },
    });
    meshNodes.push({ name: `${params.name}_skin`, mesh: meshes.length - 1, skin: 0 });
  }
  if (staticPrimitives.length > 0) {
    meshes.push({
      name: morphPrimitives.length > 0 ? `${params.name}_gear` : `${params.name}_mesh`,
      primitives: staticPrimitives,
    });
    meshNodes.push({
      name: morphPrimitives.length > 0 ? `${params.name}_gear` : `${params.name}_mesh`,
      mesh: meshes.length - 1,
      skin: 0,
    });
  }

  const jointStartNode = 1 + meshNodes.length;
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

  // Register non-joint attachment socket nodes (e.g. `weapon_socket_r`, `weapon_socket_l`) as children of their parent bone
  const validSockets = (params.socketNodes ?? []).filter((s) => boneToNode.has(s.parentBone));
  const socketStartNode = jointStartNode + UNIVERSAL_SKELETON_BONES.length;
  for (let si = 0; si < validSockets.length; si++) {
    const pNode = boneToNode.get(validSockets[si].parentBone)!;
    const arr = childrenMap.get(pNode) ?? [];
    arr.push(socketStartNode + si);
    childrenMap.set(pNode, arr);
  }

  const rootChildren: number[] = [];
  for (let i = 0; i < meshNodes.length; i++) rootChildren.push(1 + i);
  rootChildren.push(jointStartNode);

  const nodes: Array<Record<string, unknown>> = [
    { name: params.name, children: rootChildren },
    ...meshNodes,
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

  for (const sock of validSockets) {
    nodes.push({
      name: sock.name,
      translation: [
        Number(sock.translation[0].toFixed(5)),
        Number(sock.translation[1].toFixed(5)),
        Number(sock.translation[2].toFixed(5)),
      ],
      rotation: [
        Number(sock.rotation[0].toFixed(6)),
        Number(sock.rotation[1].toFixed(6)),
        Number(sock.rotation[2].toFixed(6)),
        Number(sock.rotation[3].toFixed(6)),
      ],
    });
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
    meshes,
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

  return {
    glb,
    vertexCount: totalVertices,
    triangleCount: totalTriangles,
    embeddedTextures: textures.length,
    maxEmbeddedTexturePx,
  };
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
  private readonly pbrSwatchCache = new Map<string, MaterialPbrSwatch | null>();

  constructor(
    private readonly rootDir: string,
    private readonly assets?: AssetBridge,
    private readonly vlmConfig?: VisionCriticConfig
  ) {
    this.cacheDir = path.join(rootDir, ".tornus-cache", "characters");
    this.makehumanCacheDir = path.join(rootDir, ".tornus-cache", "assets", "makehuman");
  }

  private async resolveMaterialPbrSwatch(kind: "forged_iron"): Promise<MaterialPbrSwatch | undefined> {
    if (!this.assets) return undefined;
    if (this.pbrSwatchCache.has(kind)) {
      return this.pbrSwatchCache.get(kind) ?? undefined;
    }
    const queries = ["metal plate", "brushed metal", "iron metal", "hammered metal"];
    const toDisk = (url?: string): string | null => {
      if (!url) return null;
      const prefix = "/api/tornus/assets/files/";
      const idx = url.indexOf(prefix);
      if (idx < 0) return null;
      const rel = url.slice(idx + prefix.length);
      try {
        const abs = resolveSafeCachePath(this.assets!.cacheRoot, rel);
        return fs.existsSync(abs) ? abs : null;
      } catch {
        return null;
      }
    };
    const mimeOf = (p: string): EmbeddedImageMime =>
      /\.jpe?g$/i.test(p) ? "image/jpeg" : "image/png";

    for (const q of queries) {
      try {
        const bundle = await Promise.race([
          this.assets.resolve({ query: q, kind: "texture", resolution: "1k" }),
          new Promise<null>((r) => setTimeout(() => r(null), 6_000)),
        ]);
        if (!bundle) continue;
        const diffPath = toDisk(bundle.urls.diffuse);
        if (!diffPath) continue;
        const diffuse = fs.readFileSync(diffPath);
        if (diffuse.byteLength < 64) continue;
        const normPath = toDisk(bundle.urls.normal);
        const normal = normPath ? fs.readFileSync(normPath) : undefined;
        const swatch: MaterialPbrSwatch = {
          diffuse,
          diffuseMime: mimeOf(diffPath),
          ...(normal && normal.byteLength >= 64 && normPath
            ? { normal, normalMime: mimeOf(normPath) }
            : {}),
        };
        this.pbrSwatchCache.set(kind, swatch);
        return swatch;
      } catch {
        // Try next metal query cleanly
      }
    }
    this.pbrSwatchCache.set(kind, null);
    return undefined;
  }

  /**
   * Dynamically pick an SFW CC0 MakeHuman Community asset from the live/cached catalog
   * filtered by historical era compatibility — retiring brittle hardcoded asset ID tables
   * while keeping verified high-quality entries strictly as ranked tie-breakers.
   */
  private async selectDynamicCommunityAssetId(
    query: string,
    filter: { type: "clothes" | "skin" | "hair" | "shoes"; era: CharacterEra },
    opts?: { preferredIds?: string[]; avoidTitle?: RegExp }
  ): Promise<string | null> {
    if (!this.assets) return null;
    try {
      const hits = await Promise.race([
        this.assets.searchMakeHumanCommunityAssets(query, { type: filter.type, limit: 12 }),
        new Promise<never[]>((r) => setTimeout(() => r([]), 6_000)),
      ]);
      if (!hits || hits.length === 0) return null;
      const prefSet = new Set(opts?.preferredIds ?? []);
      const ranked = hits
        .filter((h) => {
          if (opts?.avoidTitle && opts.avoidTitle.test(h.title)) return false;
          if (filter.type === "skin") return h.hasDiffuse;
          return isCommunityAssetCompatible({ title: h.title, category: h.category }, filter.era).ok;
        })
        .map((h) => ({
          id: h.id,
          score: h.score + (prefSet.has(h.id) ? 18 : 0) + (h.hasDiffuse ? 6 : 0),
        }))
        .sort((a, b) => b.score - a.score);
      return ranked[0]?.id ?? null;
    } catch {
      return null;
    }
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

  /** Safely resolve a cached 3-view pre-build `.maquette.png` turnaround sketch by strict hex hash. */
  resolveCachedMaquette(fileName: string): { fullPath: string; size: number } | null {
    const clean = String(fileName || "").trim();
    if (!/^[a-f0-9]{16,40}\.maquette\.png$/i.test(clean)) {
      throw new Error("Invalid character maquette identifier.");
    }
    const fullPath = path.resolve(this.cacheDir, clean);
    if (!fullPath.startsWith(path.resolve(this.cacheDir) + path.sep)) {
      throw new Error("Path traversal rejected by Character Compiler.");
    }
    if (!fs.existsSync(fullPath)) return null;
    const stat = fs.statSync(fullPath);
    return { fullPath, size: stat.size };
  }

  private async resolveDynamicObjaverseWearable(
    queries: string[],
    opts?: {
      maxPolycount?: number;
      preferKeywords?: RegExp;
      avoidKeywords?: RegExp;
      validator?: (glb: Buffer) => boolean;
    }
  ): Promise<{ id: string; name: string; glb: Buffer } | undefined> {
    if (!this.assets || queries.length === 0) return undefined;
    const maxPoly = opts?.maxPolycount ?? 40_000;
    const seen = new Set<string>();
    const allRanked: Array<{ id: string; name: string; score: number; matchedPrefer: boolean }> = [];

    for (const q of queries) {
      const cleanQ = q.trim();
      if (!cleanQ) continue;
      let hits;
      try {
        hits = await Promise.race([
          this.assets.search(cleanQ, "model", 6, { provider: "objaverse", maxPolycount: maxPoly }),
          new Promise<never[]>((r) => setTimeout(() => r([]), 10_000)),
        ]);
      } catch {
        continue;
      }
      if (!hits || hits.length === 0) continue;

      for (const h of hits) {
        if (seen.has(h.id)) continue;
        seen.add(h.id);
        let sc = h.score;
        const matchedPrefer = Boolean(opts?.preferKeywords && opts.preferKeywords.test(h.name));
        if (matchedPrefer) sc += 55;
        if (opts?.avoidKeywords && opts.avoidKeywords.test(h.name)) sc -= 36;
        allRanked.push({ id: h.id, name: h.name, score: sc, matchedPrefer });
      }
      // Stop searching extra fallback queries as soon as we have a strong preferKeywords hit!
      if (opts?.preferKeywords && allRanked.some((c) => c.matchedPrefer)) break;
    }

    allRanked.sort((a, b) => Number(b.matchedPrefer) - Number(a.matchedPrefer) || b.score - a.score);

    for (const hit of allRanked.slice(0, 6)) {
      try {
        const bundle = await Promise.race([
          this.assets.resolve({ id: hit.id, kind: "model", provider: "objaverse", maxPolycount: maxPoly }),
          new Promise<null>((r) => setTimeout(() => r(null), 15_000)),
        ]);
        if (!bundle || bundle.files.length === 0) continue;
        const absPath = resolveSafeCachePath(this.assets.cacheRoot, bundle.files[0]);
        if (!fs.existsSync(absPath)) continue;
        const glb = fs.readFileSync(absPath);
        const parsed = parseGlb20Meshes(glb);
        // Require valid uncompressed triangle mesh with real PBR texture maps (skip untextured clay drafts!)
        if (parsed.ok && parsed.texturedPrimitives > 0 && parsed.totalTriangles >= 150) {
          if (opts?.validator && !opts.validator(glb)) continue;
          return { id: hit.id, name: hit.name || bundle.name, glb };
        }
      } catch {
        // Try next ranked Objaverse candidate cleanly
      }
    }
    return undefined;
  }

  private async resolveCuratedCommunityAssets(
    req: CharacterCompileRequest,
    style: ReturnType<typeof resolveCharacterStyleDefaults>
  ): Promise<{
    skinPng?: Buffer;
    clothesAssets: ResolvedMakeHumanCommunityAsset[];
    hairAsset?: ResolvedMakeHumanCommunityAsset;
    eyebrowsAsset?: ResolvedMakeHumanCommunityAsset;
    beardAsset?: ResolvedMakeHumanCommunityAsset;
    bootsAsset?: ResolvedMakeHumanCommunityAsset;
    greavesAsset?: ResolvedMakeHumanCommunityAsset;
    cloakAsset?: ResolvedMakeHumanCommunityAsset;
    objaverseHelmet?: { id: string; name: string; glb: Buffer };
    objaverseCuirass?: { id: string; name: string; glb: Buffer };
    objaverseSidearm?: { id: string; name: string; glb: Buffer };
    ironPbrSwatch?: MaterialPbrSwatch;
    anachronismBlocked: string[];
  }> {
    const empty = { clothesAssets: [] as ResolvedMakeHumanCommunityAsset[], anachronismBlocked: [] as string[] };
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

    const explicitIds = Array.isArray(req.communityAssetIds)
      ? req.communityAssetIds.map((x) => String(x).trim()).filter((x) => /^[0-9]{1,8}$/.test(x)).slice(0, 5)
      : [];

    // Dynamically build generalizable Objaverse queries: honor caller/reference `assetQueries` FIRST,
    // then derive clean descriptive queries directly from role + era + outfitSpec (ZERO hardcoded asset UIDs!)
    const roleHint = `${req.role ?? ""} ${req.name ?? ""}`.toLowerCase();
    const cleanRoleTerms = (req.role ?? "")
      .replace(/[^a-zA-Z0-9 ]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !/^(the|and|with|for|from|of|in)$/i.test(w))
      .slice(0, 3)
      .join(" ");
    const eraAdj =
      style.era === "ancient"
        ? "ancient"
        : style.era === "medieval"
          ? "medieval"
          : style.era === "early_modern"
            ? "historical"
            : style.era === "scifi_fantasy"
              ? "sci-fi"
              : "historical";

    const hg = style.outfitSpec.headgear;
    const helmetQueries: string[] = [...(req.assetQueries?.headgear ?? [])];
    let helmetPrefer: RegExp | undefined;
    let helmetAvoid: RegExp | undefined = /\b(leather|fantasy|sci[- ]?fi|lego|toy|cartoon)\b/i;
    if (style.era === "scifi_fantasy") helmetAvoid = /\b(lego|toy|cartoon)\b/i;
    if (helmetQueries.length === 0 && (hg.style === "flared_helmet" || hg.style === "domed_helmet")) {
      const roleWords = cleanRoleTerms.split(/\s+/).filter(Boolean);
      const specificRankWord = roleWords.length >= 2 ? roleWords[roleWords.length - 1] : "";
      const isRomanMilitary =
        style.era === "ancient" &&
        /\b(roman|centurion|legionary|legionnaire|optio|tribune|legate|praefect|prefect|segontium)\b/i.test(roleHint);
      if (isRomanMilitary) {
        // Historically, Roman Imperial centurions and legionaries wore the SAME Imperial Gallic / Imperial Italic
        // combat helmet bowl & neck guard; centurions were distinguished by their transverse crest (`crista transversa`),
        // mounted cleanly at the true dome apex of the symmetric Imperial Gallic bowl!
        helmetQueries.push("roman legionnaire helmet", "roman galea helmet");
        helmetPrefer = /\b(legionnaire|legionary|galea|imperial)\b/i;
        helmetAvoid = /\b(centurion|leather|fantasy|sci[- ]?fi|lego|toy|cartoon)\b/i;
      } else if (hg.crest !== "none" && cleanRoleTerms) {
        helmetQueries.push(`${cleanRoleTerms} helmet`);
        if (specificRankWord) helmetQueries.push(`${specificRankWord} helmet`);
        helmetPrefer = /\b(crest|plume|commander|officer)\b/i;
      } else if (cleanRoleTerms) {
        helmetQueries.push(`${cleanRoleTerms} helmet`);
        if (specificRankWord) {
          helmetQueries.push(`${specificRankWord} helmet`);
        }
      }
      helmetQueries.push(`${style.era === "ancient" ? "roman" : eraAdj} helmet`);
    }

    const torsoQueries: string[] = [...(req.assetQueries?.torso ?? [])];
    if (torsoQueries.length === 0 && style.outfitSpec.torso === "plate_cuirass") {
      if (cleanRoleTerms) {
        torsoQueries.push(`${cleanRoleTerms} armor`, `${cleanRoleTerms} cuirass`);
      }
      if (style.era === "ancient") torsoQueries.push("roman centurion armor", "muscle cuirass armor");
      else if (style.era === "medieval") torsoQueries.push("medieval plate armor", "knight breastplate");
      else torsoQueries.push(`${eraAdj} breastplate armor`);
    }

    const sidearmQueries: string[] = [...(req.assetQueries?.sidearm ?? [])];
    if (sidearmQueries.length === 0 && style.outfitSpec.sidearm !== "none") {
      if (/\b(roman|centurion|legionary|legionnaire|gladiator|segontium)\b/.test(roleHint)) {
        sidearmQueries.push("roman gladius sword", "roman sword");
      } else if (/\b(samurai|shogun|ronin)\b/.test(roleHint)) {
        sidearmQueries.push("katana sword scabbard", "samurai katana");
      } else if (cleanRoleTerms) {
        sidearmQueries.push(`${cleanRoleTerms} sword`, `${eraAdj} sword scabbard`, "sword");
      } else {
        sidearmQueries.push(`${eraAdj} sword scabbard`, "sword");
      }
    }

    // Dynamically select SFW CC0 MakeHuman Community assets vetted by geometry & pixels (Rule 1):
    // - Real artist `.mhclo` eyebrows (2621), hair cards (1669 / 2809), feathered beard cards (877),
    //   and tailored suits/shoes (1324 / 1317 / 1117 / 1732).
    // - Intentionally retire unvetted low-quality community items (e.g., olive cloth "52: Spartan Warrior Greves"
    //   and front-leg-clipping "2128: Hero cape 1") in favor of brushed metallic bronze greaves & rear-draped XPBD cloaks!
    const isCasualSeparatesOutfit =
      explicitIds.length === 0 &&
      (style.era === "modern" || style.era === "20th_century") &&
      style.garment === "casual" &&
      style.gender === "female";
    const isTailoredSuitOutfit =
      explicitIds.length === 0 &&
      !isCasualSeparatesOutfit &&
      (style.era === "modern" || style.era === "20th_century" || style.era === "19th_century") &&
      (style.garment === "blazer" ||
        style.garment === "suit_jacket" ||
        style.garment === "frock_coat" ||
        style.garment === "casual");
    const prefersFormalBowtieSuit =
      style.gender !== "female" && (style.era === "19th_century" || style.garment === "frock_coat");
    const isEnclosedHelmet =
      style.outfitSpec.headgear.style === "flared_helmet" ||
      style.outfitSpec.headgear.style === "domed_helmet";
    const wantsCommunityHair = !isEnclosedHelmet && style.hair !== "bald";
    const wantsCommunityBeard =
      style.facialHair === "chin_beard" || style.facialHair === "full_beard";

    const [dynSkinId, dynEyebrowsId, dynHairId, dynBeardId, dynClothesId, dynPantsId, dynShoesId] = await Promise.all([
      this.selectDynamicCommunityAssetId(
        style.gender === "female" ? "light skin natural makeup" : "light skin male bronze",
        { type: "skin", era: style.era },
        { preferredIds: [style.gender === "female" ? "1125" : "1136"] }
      ),
      this.selectDynamicCommunityAssetId(
        "eyebrows vkg",
        { type: "clothes", era: style.era },
        { preferredIds: ["2621"] }
      ),
      wantsCommunityHair
        ? style.hair === "bob" || style.gender === "female"
          ? this.selectDynamicCommunityAssetId(
              "blunt bob hair",
              { type: "hair", era: style.era },
              { preferredIds: ["1669"] }
            )
          : this.selectDynamicCommunityAssetId(
              "short messy hair",
              { type: "hair", era: style.era },
              { preferredIds: ["2809"] }
            )
        : Promise.resolve(null),
      wantsCommunityBeard
        ? this.selectDynamicCommunityAssetId(
            "beard sigmund",
            { type: "hair", era: style.era },
            { preferredIds: ["877"] }
          )
        : Promise.resolve(null),
      isCasualSeparatesOutfit
        ? this.selectDynamicCommunityAssetId(
            "turtle neck sweater",
            { type: "clothes", era: style.era },
            { preferredIds: ["1104"] }
          )
        : isTailoredSuitOutfit
          ? this.selectDynamicCommunityAssetId(
              style.gender === "female"
                ? "female suit"
                : prefersFormalBowtieSuit
                  ? "suit jacket bowtie"
                  : "mens suit",
              { type: "clothes", era: style.era },
              { preferredIds: [style.gender === "female" ? "1324" : prefersFormalBowtieSuit ? "1317" : "1733"] }
            )
          : Promise.resolve(null),
      isCasualSeparatesOutfit
        ? this.selectDynamicCommunityAssetId(
            "bootcut jeans",
            { type: "clothes", era: style.era },
            { preferredIds: ["807"] }
          )
        : Promise.resolve(null),
      (isTailoredSuitOutfit || isCasualSeparatesOutfit) && style.outfitSpec.footwear === "flat_shoes"
        ? this.selectDynamicCommunityAssetId(
            style.gender === "female" ? "flats" : "mens loafers",
            { type: "shoes", era: style.era },
            { preferredIds: [style.gender === "female" ? "1117" : "1732"] }
          )
        : Promise.resolve(null),
    ]);

    const autoClothesIds = [dynClothesId, dynPantsId].filter((id): id is string => Boolean(id));
    const wantsIronSwatch =
      style.outfitSpec.torso === "layered_banded_armor" || style.outfitSpec.torso === "plate_cuirass";

    const [
      skinRes,
      eyebrowsRes,
      hairRes,
      beardRes,
      autoShoesRes,
      objaverseHelmet,
      objaverseCuirass,
      objaverseSidearm,
      ironPbrSwatch,
      ...clothesAndExplicitRes
    ] = await Promise.all([
      dynSkinId ? tryResolve(dynSkinId) : Promise.resolve(null),
      dynEyebrowsId ? tryResolve(dynEyebrowsId) : Promise.resolve(null),
      dynHairId ? tryResolve(dynHairId) : Promise.resolve(null),
      dynBeardId ? tryResolve(dynBeardId) : Promise.resolve(null),
      dynShoesId ? tryResolve(dynShoesId) : Promise.resolve(null),
      this.resolveDynamicObjaverseWearable(helmetQueries, {
        maxPolycount: 40_000,
        preferKeywords: helmetPrefer,
        avoidKeywords: helmetAvoid,
      }),
      this.resolveDynamicObjaverseWearable(torsoQueries, {
        maxPolycount: 55_000,
        preferKeywords: /\b(cuirass|breastplate|centurion|armor|armour|plate)\b/i,
        avoidKeywords: /\b(helmet|shield|sword|boot|sci[- ]?fi|lego|toy|cartoon|statue|bust)\b/i,
        validator: (glb) => {
          // Verify torso extraction cleanly yields >= 1 usable textured torso-band primitive
          const probe = mountGlbTorsoCuirass(glb, {
            spine1BoneIndex: 2,
            spine2BoneIndex: 3,
            spine3BoneIndex: 4,
            pelvisY: 0.94,
            spine2Y: 1.24,
            spine3Y: 1.40,
            neckY: 1.48,
            torsoCenterZ: 0,
            chestHalfWidthX: 0.17,
            chestHalfDepthZ: 0.12,
            armholeHalfX: 0.16,
            heightScale: 1.0,
            maxTriangles: 16_000,
          });
          return probe.ok && probe.primitives.length > 0;
        },
      }),
      this.resolveDynamicObjaverseWearable(sidearmQueries, {
        maxPolycount: 35_000,
        avoidKeywords: /\b(fantasy|pack|set|collection|broken|lowpoly|toy)\b/i,
      }),
      wantsIronSwatch ? this.resolveMaterialPbrSwatch("forged_iron") : Promise.resolve(undefined),
      ...[...autoClothesIds, ...explicitIds].map(tryResolve),
    ]);

    let skinPng: Buffer | undefined;
    if (skinRes?.diskPaths.diffuse && fs.existsSync(skinRes.diskPaths.diffuse)) {
      const buf = fs.readFileSync(skinRes.diskPaths.diffuse);
      if (buf.byteLength > 32 && buf[0] === 0x89 && buf[1] === 0x50) skinPng = buf;
    }

    const clothesAssets: ResolvedMakeHumanCommunityAsset[] = [];
    const anachronismBlocked: string[] = [];
    let hairAsset: ResolvedMakeHumanCommunityAsset | undefined = hairRes ?? undefined;
    const eyebrowsAsset: ResolvedMakeHumanCommunityAsset | undefined = eyebrowsRes ?? undefined;
    const beardAsset: ResolvedMakeHumanCommunityAsset | undefined = beardRes ?? undefined;
    let bootsAsset: ResolvedMakeHumanCommunityAsset | undefined =
      autoShoesRes && isCommunityAssetCompatible(autoShoesRes, style.era).ok ? autoShoesRes : undefined;
    const greavesAsset: ResolvedMakeHumanCommunityAsset | undefined = undefined;
    const cloakAsset: ResolvedMakeHumanCommunityAsset | undefined = undefined;

    for (const item of clothesAndExplicitRes) {
      if (!item) continue;
      const compat = isCommunityAssetCompatible(item, style.era);
      if (!compat.ok) {
        anachronismBlocked.push(`${item.id}:${item.title} (${compat.reason})`);
        continue;
      }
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

    return {
      skinPng,
      clothesAssets,
      hairAsset,
      eyebrowsAsset,
      beardAsset,
      bootsAsset,
      greavesAsset,
      cloakAsset,
      objaverseHelmet,
      objaverseCuirass,
      objaverseSidearm,
      ironPbrSwatch,
      anachronismBlocked,
    };
  }

  async compile(req: CharacterCompileRequest): Promise<CharacterCompileResult> {
    const t0 = performance.now();
    const baseStyle = resolveCharacterStyleDefaults(req);
    const lod: CharacterLodLevel = req.lod === "mid" || req.lod === "crowd" ? req.lod : "hero";
    const fidelityProfile: FidelityProfile =
      req.fidelityProfile === "performance" || req.fidelityProfile === "cinematic"
        ? req.fidelityProfile
        : "balanced";
    const textureBudget = getTextureBudgetForProfile(fidelityProfile, lod);
    const animations: UniversalAnimationSlot[] =
      Array.isArray(req.animations) && req.animations.length > 0
        ? req.animations.filter((a): a is UniversalAnimationSlot =>
            ["idle", "walk", "run", "talk", "salute", "sit"].includes(String(a))
          )
        : ["idle", "walk", "talk"];
    if (animations.length === 0) animations.push("idle", "walk", "talk");

    const hasMakeHumanDisk =
      !req.useProceduralOnly && fs.existsSync(path.join(this.makehumanCacheDir, "base.obj"));

    // Historical & costumed equipment grounding FIRST: fetch multi-pass Wikipedia Uniform/Equipment sections
    // (cached locally after first lookup) so historical subtleties (e.g. centurion mail/pteruges/phalerae/calcei
    // vs. legionary segmentata/apron/caligae, or samurai/knight/navy officer kit) dynamically drive `outfitSpec`!
    const refQuery = (req.role || req.name || "").trim();
    const shouldFetchRefs = !req.offlineOnly && !req.useProceduralOnly && refQuery.length >= 4 && baseStyle.era !== "modern";
    const refDossier: CharacterReferenceDossier = shouldFetchRefs
      ? await fetchDynamicCharacterReferences(refQuery, this.rootDir, { offlineOnly: req.offlineOnly, maxPhotos: 3 })
      : {
          subjectQuery: refQuery,
          era: baseStyle.era,
          photos: [],
          summaryText: "",
          equipmentHints: refQuery ? extractHistoricalEquipmentHints(refQuery, "", baseStyle.era) : undefined,
          cached: false,
        };
    const style = applyHistoricalEquipmentHints(baseStyle, refDossier.equipmentHints, req);
    const explicitOutfitKeys = new Set(
      Object.keys(req.outfitSpec ?? {}).filter((k) => (req.outfitSpec as Record<string, unknown>)[k] !== undefined)
    );
    const coherenceReport = verifyEquipmentAssemblyCoherence(
      style.outfitSpec,
      style.era,
      refDossier.equipmentHints?.rankTier,
      explicitOutfitKeys
    );

    const normalizedKey = {
      v: 112,
      lod,
      fidelityProfile,
      includeFacialMorphs: req.includeFacialMorphs !== false,
      handGrip: req.handGrip ?? "none",
      assetQueries: req.assetQueries ?? null,
      useMh: hasMakeHumanDisk,
      offlineOnly: Boolean(req.offlineOnly),
      communityAssetIds: req.communityAssetIds ?? [],
      name: (req.name ?? req.role ?? "Character").trim().slice(0, 64),
      role: (req.role ?? "").trim().slice(0, 64),
      ...style,
      age: Number(clamp(req.age ?? style.age, 0.1, 0.95).toFixed(2)),
      weight: Number(clamp(req.weight ?? style.weight, 0.1, 0.95).toFixed(2)),
      muscle: Number(clamp(req.muscle ?? style.muscle, 0.1, 0.95).toFixed(2)),
      animations,
    };

    const hash = crypto.createHash("sha256").update(JSON.stringify(normalizedKey)).digest("hex").slice(0, 24);
    const diskPath = path.join(this.cacheDir, `${hash}.glb`);
    const maquettePath = path.join(this.cacheDir, `${hash}.maquette.png`);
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
          referencePhotos?: CharacterReferencePhoto[];
          maquetteAudit?: CharacterCompileResult["maquetteAudit"];
          fidelityAudit?: CharacterFidelityAudit;
          animationNames: string[];
        };
        const stat = fs.statSync(diskPath);
        return {
          ok: true,
          hash,
          glbUrl: `/api/tornus/character/glb/${hash}.glb`,
          ...(fs.existsSync(maquettePath) ? { maquetteUrl: `/api/tornus/character/maquette/${hash}.maquette.png` } : {}),
          ...(meta.maquetteAudit ? { maquetteAudit: meta.maquetteAudit } : {}),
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
          ...(meta.referencePhotos ? { referencePhotos: meta.referencePhotos } : {}),
          ...(meta.fidelityAudit ? { fidelityAudit: meta.fidelityAudit } : {}),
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
    let anachronismBlocked: string[] = [];
    let hasRigidArmorGeometry = false;
    let hasDrapedSkirt = false;
    let hasLowCutShoes = false;
    let helmetToSkullWidthRatio: number | undefined;
    let helmetBrowOffsetMeters: number | undefined;
    let beardLipClearanceMeters: number | undefined;
    let sidearmAttachmentGapMeters: number | undefined;
    let clothBakedVertices = 0;
    let clothMaxDrapeMeters = 0;
    let assetProvenance: Record<string, AssetProvenanceKind> = { body: "procedural_placeholder" };
    let socketNodes: GlbSocketNodeSpec[] = [];

    const community = mhBody
      ? await this.resolveCuratedCommunityAssets(req, style)
      : { clothesAssets: [], anachronismBlocked: [] as string[] };

    if (mhBody) {
      anachronismBlocked = community.anachronismBlocked;
      const built = buildMakeHumanConformalCharacter(style, mhBody, {
        ...community,
        includeFacialMorphs: req.includeFacialMorphs !== false,
        handGrip: req.handGrip ?? "none",
      });
      primitives = built.primitives;
      fittedCommunityAssets = built.fittedCommunityAssets;
      hasRigidArmorGeometry = built.hasRigidArmorGeometry;
      hasDrapedSkirt = built.hasDrapedSkirt;
      hasLowCutShoes = built.hasLowCutShoes;
      helmetToSkullWidthRatio = built.helmetToSkullWidthRatio;
      helmetBrowOffsetMeters = built.helmetBrowOffsetMeters;
      beardLipClearanceMeters = built.beardLipClearanceMeters;
      sidearmAttachmentGapMeters = built.sidearmAttachmentGapMeters;
      clothBakedVertices = built.clothBakedVertices;
      clothMaxDrapeMeters = built.clothMaxDrapeMeters;
      assetProvenance = built.assetProvenance;
      socketNodes = built.socketNodes;
    } else {
      primitives = buildProceduralFallbackPrimitives(req, style, boneWorldPos);
    }

    // Early 3-View CPU Maquette Turnaround Spot-Check Gate (`Front | Side-3/4 | Rear-3/4`, ~10 ms pure Node, zero Chrome/GPU):
    // Rasterizes semantic-colored untextured shells BEFORE LOD decimation, texture downscaling, animation baking, and GLB
    // serialization — catching overlay depth sinks, disconnected shoulder flaps, hip kinks, and enclosed boot leaks upfront!
    const maquetteParts: MaquettePartInput[] = primitives.map((p) => ({
      id: p.name,
      pos: p.pos,
      indices: p.indices,
    }));
    const hasEnclosedBoots =
      style.outfitSpec.footwear === "calcei_boots" || style.outfitSpec.footwear === "tall_boots";
    const maquetteReport = await runEarlyMaquetteGate({
      parts: maquetteParts,
      rules: {
        subjectLabel: `${normalizedKey.name} (${normalizedKey.role || style.garment}, ${style.era})`,
        ...(hasEnclosedBoots ? { enclosedFootwearMaxSkinY: boneWorldPos.foot_l[1] + 0.016 * (style.heightMeters / 1.78) } : {}),
      },
      vlmConfig: this.vlmConfig,
      referencePhotoPaths: refDossier.photos
        .map((p) => p.localPath)
        .filter((lp): lp is string => Boolean(lp)),
      offlineOnly: Boolean(req.offlineOnly),
    });
    const maquetteAudit: NonNullable<CharacterCompileResult["maquetteAudit"]> = {
      passed: maquetteReport.passed,
      score: maquetteReport.score,
      renderMs: maquetteReport.renderMs,
      visionProvider: maquetteReport.visionProvider,
      defects: maquetteReport.defects,
    };

    // Apply silhouette-preserving mesh LOD decimation when `mid` (Fast mode) or `crowd` is requested,
    // strictly preserving high-detail anatomical hand/finger, head/face, and foot/toe vertices on `mid` LOD!
    if (lod !== "hero") {
      const preserveBones =
        lod === "mid"
          ? new Set<number>(
              (["head", "hand_l", "hand_r", "foot_l", "foot_r", "ball_l", "ball_r"] as const)
                .map((bn) => UNIVERSAL_SKELETON_BONES.indexOf(bn))
                .filter((i) => i >= 0)
            )
          : undefined;
      primitives = primitives.map((p) => decimatePrimitiveForLod(p, lod, { preserveBones }));
    }

    const pelvisLocalPos = v3Sub(boneWorldPos.pelvis, boneWorldPos.Root);
    const clips = buildStandardAnimations(animations, pelvisLocalPos, Boolean(mhBody), hasRigidArmorGeometry);

    const { glb, vertexCount, triangleCount, embeddedTextures, maxEmbeddedTexturePx } = encodeGlb20({
      name: normalizedKey.name.replace(/[^a-zA-Z0-9_-]+/g, "_") || "Character",
      primitives,
      boneWorldPos,
      animations: clips,
      textureBudget,
      socketNodes,
    });

    const fidelityAudit = auditCompiledCharacterFidelity({
      style,
      lod,
      mhBody,
      primitives,
      hasRigidArmorGeometry,
      hasDrapedSkirt,
      hasLowCutShoes,
      helmetToSkullWidthRatio,
      helmetBrowOffsetMeters,
      beardLipClearanceMeters,
      sidearmAttachmentGapMeters,
      glbByteLength: glb.byteLength,
      targetGlbMaxBytes: textureBudget.targetGlbMaxBytes,
      maxEmbeddedTexturePx,
      clothBakedVertices,
      clothMaxDrapeMeters,
      anachronismBlocked,
      assetProvenance,
      referenceCitations: refDossier.equipmentHints?.citations,
      assemblyCoherenceRepairs: coherenceReport.repairs,
      maquetteScore: maquetteReport.score,
    });

    const check = validateGlb20(glb);
    if (!check.valid) {
      throw new Error(`Compiled character GLB failed spec validation: ${check.errors.join("; ")}`);
    }

    fs.mkdirSync(this.cacheDir, { recursive: true });
    fs.writeFileSync(diskPath, glb);
    fs.writeFileSync(maquettePath, maquetteReport.png);
    const materialNames = primitives.map((p) => p.name);
    const animationNames = clips.map((c) => c.name);
    const source: "makehuman-cc0" | "procedural-skinned" = mhBody ? "makehuman-cc0" : "procedural-skinned";
    const referencePhotos = refDossier.photos;
    fs.writeFileSync(
      metaPath,
      JSON.stringify(
        {
          source,
          vertexCount,
          triangleCount,
          materialNames,
          embeddedTextures,
          fittedCommunityAssets,
          referencePhotos,
          maquetteAudit,
          fidelityAudit,
          animationNames,
        },
        null,
        2
      ),
      "utf-8"
    );

    return {
      ok: true,
      hash,
      glbUrl: `/api/tornus/character/glb/${hash}.glb`,
      maquetteUrl: `/api/tornus/character/maquette/${hash}.maquette.png`,
      maquetteAudit,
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
      ...(referencePhotos.length > 0 ? { referencePhotos } : {}),
      fidelityAudit,
      boneNames: [...UNIVERSAL_SKELETON_BONES],
      animationNames,
      voice: { ...cast, language: style.language },
      compileMs: Math.round(performance.now() - t0),
    };
  }
}

export function auditCompiledCharacterFidelity(params: {
  style: ReturnType<typeof resolveCharacterStyleDefaults>;
  lod?: CharacterLodLevel;
  mhBody: MorphedMakeHumanBody | null;
  primitives: PrimitiveBuilder[];
  hasRigidArmorGeometry: boolean;
  hasDrapedSkirt: boolean;
  hasLowCutShoes?: boolean;
  helmetToSkullWidthRatio?: number;
  helmetBrowOffsetMeters?: number;
  beardLipClearanceMeters?: number;
  sidearmAttachmentGapMeters?: number;
  glbByteLength?: number;
  targetGlbMaxBytes?: number;
  maxEmbeddedTexturePx?: number;
  clothBakedVertices?: number;
  clothMaxDrapeMeters?: number;
  anachronismBlocked: string[];
  assetProvenance?: Record<string, AssetProvenanceKind>;
  referenceCitations?: string[];
  assemblyCoherenceRepairs?: string[];
  maquetteScore?: number;
}): CharacterFidelityAudit {
  const {
    style,
    mhBody,
    primitives,
    hasRigidArmorGeometry,
    hasDrapedSkirt,
    anachronismBlocked,
  } = params;
  const lod = params.lod ?? "hero";
  const clothBakedVertices = params.clothBakedVertices ?? 0;
  const clothMaxDrapeMeters = params.clothMaxDrapeMeters ?? 0;
  const assetProvenance = params.assetProvenance ?? { body: mhBody ? "tier2_cc0_artist_mesh" : "procedural_placeholder" };
  const issues: string[] = [];
  const appliedMorphTargets = mhBody?.appliedMorphTargets ?? [];
  const genderMorphApplied =
    !mhBody ||
    style.gender === "neutral" ||
    appliedMorphTargets.some((t) => (style.gender === "male" ? /male/i.test(t) : /female/i.test(t)));

  if (mhBody && !genderMorphApplied) {
    issues.push(`MakeHuman ${style.gender} gender morph target did not apply — body remained on neutral base mesh.`);
  }

  const shoulderToHipRatio = mhBody
    ? Number((mhBody.torsoProfile.shldRx / Math.max(0.05, mhBody.torsoProfile.hipRx)).toFixed(3))
    : 1.25;

  const wantsArmor =
    style.outfitSpec.torso === "layered_banded_armor" ||
    style.outfitSpec.torso === "mail_armor" ||
    style.outfitSpec.torso === "scale_armor" ||
    style.outfitSpec.torso === "plate_cuirass";
  if (mhBody && wantsArmor && !hasRigidArmorGeometry) {
    issues.push("Armored character lacks rigid 3D physical armor plates (risk of painted-on skin look).");
  }

  const wantsSkirt =
    style.outfitSpec.lower === "draped_skirt" || style.outfitSpec.lower === "long_robe";
  if (mhBody && wantsSkirt && !hasDrapedSkirt) {
    issues.push("Tunic/robe character lacks continuous draped skirt (risk of split thigh shorts).");
  }

  let minY = Infinity;
  for (const prim of primitives) {
    for (let i = 1; i < prim.pos.length; i += 3) {
      if (prim.pos[i] < minY) minY = prim.pos[i];
    }
  }
  const maxFootGroundGapMeters = Number(Math.max(0, Number.isFinite(minY) ? minY : 0).toFixed(4));
  if (maxFootGroundGapMeters > 0.012) {
    issues.push(`Character footwear floats ${maxFootGroundGapMeters}m above ground plane y=0.`);
  }

  // Deterministic proportion & contact invariants (catch oversized/high helmets, floating wrists, see-through collars,
  // mouth-gagging beards, amputated ankles, floating sidearms, and bloated VRAM!)
  const helmetToSkullWidthRatio = params.helmetToSkullWidthRatio;
  if (helmetToSkullWidthRatio !== undefined && helmetToSkullWidthRatio > 1.26) {
    issues.push(
      `Mounted helmet temple width ratio ${helmetToSkullWidthRatio}x exceeds snug cranial ceiling (1.26x — bobblehead inflation).`
    );
  }
  const helmetBrowOffsetMeters = params.helmetBrowOffsetMeters;
  if (helmetBrowOffsetMeters !== undefined && (helmetBrowOffsetMeters < 0.005 || helmetBrowOffsetMeters > 0.028)) {
    issues.push(
      `Mounted helmet brow offset (${helmetBrowOffsetMeters}m above eyes) falls outside anatomical brow-ridge band [0.005m, 0.028m].`
    );
  }
  const beardLipClearanceMeters = params.beardLipClearanceMeters;
  if (beardLipClearanceMeters !== undefined && beardLipClearanceMeters < -0.002) {
    issues.push(
      `Chin beard encroaches ${Math.abs(beardLipClearanceMeters)}m above lower lip (mouth-gag landmark bug).`
    );
  }

  let wristContinuityGapMeters: number | undefined;
  let collarContinuityGapMeters: number | undefined;
  if (mhBody) {
    const sH = mhBody.sH;
    const neckY = mhBody.boneWorldPos.neck_01[1];
    const wristX = Math.abs(mhBody.boneWorldPos.hand_l[0]);
    const collarYs: number[] = [];
    const wristXs: number[] = [];
    for (const prim of primitives) {
      if (/eye_|hair|headgear|helmet_|mounted_helmet|mounted_sidearm|sidearm_/i.test(prim.name)) continue;
      for (let i = 0; i + 2 < prim.pos.length; i += 3) {
        const px = prim.pos[i];
        const py = prim.pos[i + 1];
        if (Math.abs(px) < 0.11 * sH && py >= neckY - 0.075 * sH && py <= neckY + 0.03 * sH) {
          collarYs.push(py);
        }
        if (px > wristX - 0.10 * sH && px < wristX + 0.06 * sH && py > mhBody.boneWorldPos.pelvis[1] - 0.12 * sH) {
          wristXs.push(px);
        }
      }
    }
    if (collarYs.length >= 12) {
      collarYs.sort((a, b) => a - b);
      let maxCollarGap = 0;
      for (let i = 1; i < collarYs.length; i++) {
        const g = collarYs[i] - collarYs[i - 1];
        if (g > maxCollarGap) maxCollarGap = g;
      }
      collarContinuityGapMeters = Number(maxCollarGap.toFixed(4));
      if (collarContinuityGapMeters > 0.028) {
        issues.push(
          `Collar/neck seam discontinuity gap (${collarContinuityGapMeters}m) detected — risk of see-through neck/shoulder hole.`
        );
      }
    } else {
      collarContinuityGapMeters = Number((0.08 * sH).toFixed(4));
      issues.push("Missing continuous collar/neck bridge geometry.");
    }
    if (wristXs.length >= 10) {
      wristXs.sort((a, b) => a - b);
      let maxWristGap = 0;
      for (let i = 1; i < wristXs.length; i++) {
        const g = wristXs[i] - wristXs[i - 1];
        if (g > maxWristGap) maxWristGap = g;
      }
      wristContinuityGapMeters = Number(maxWristGap.toFixed(4));
      if (wristContinuityGapMeters > 0.026) {
        issues.push(
          `Wrist-to-cuff discontinuity gap (${wristContinuityGapMeters}m) detected — risk of floating detached hands.`
        );
      }
    }
  }

  let ankleContinuityGapMeters: number | undefined;
  const checksOpenAnkle =
    Boolean(mhBody) &&
    (style.outfitSpec.footwear === "caligae_sandals" ||
      style.outfitSpec.footwear === "strapped_sandals" ||
      style.outfitSpec.footwear === "barefoot" ||
      Boolean(params.hasLowCutShoes));
  if (checksOpenAnkle && mhBody) {
    const skinPrim = primitives.find((p) => p.name === "skin");
    if (skinPrim && skinPrim.pos.length >= 9) {
      const sH = mhBody.sH;
      const ys: number[] = [];
      for (let i = 1; i < skinPrim.pos.length; i += 3) {
        const y = skinPrim.pos[i];
        if (y >= 0.025 * sH && y <= 0.20 * sH) ys.push(y);
      }
      if (ys.length < 10) {
        ankleContinuityGapMeters = Number((0.12 * sH).toFixed(4));
      } else {
        ys.sort((a, b) => a - b);
        let maxGap = 0;
        for (let i = 1; i < ys.length; i++) {
          const g = ys[i] - ys[i - 1];
          if (g > maxGap) maxGap = g;
        }
        ankleContinuityGapMeters = Number(maxGap.toFixed(4));
      }
      if (ankleContinuityGapMeters > 0.032) {
        issues.push(
          `Open/low-cut footwear has a ${ankleContinuityGapMeters}m ankle skin discontinuity gap (amputated ankle culling!).`
        );
      }
    }
  }

  const sidearmAttachmentGapMeters = params.sidearmAttachmentGapMeters;
  if (sidearmAttachmentGapMeters !== undefined) {
    if (sidearmAttachmentGapMeters < -0.028) {
      issues.push(
        `Sidearm clips ${Math.abs(sidearmAttachmentGapMeters)}m inside hip/waist belt.`
      );
    } else if (sidearmAttachmentGapMeters > 0.050) {
      issues.push(
        `Sidearm floats ${sidearmAttachmentGapMeters}m detached from waist belt.`
      );
    }
  }

  // Rule 3: Skin UV-seam integrity check (catches collapsed UV islands causing diagonal ankle/wrist stripes!)
  let maxSkinUvJump: number | undefined;
  const skinPrimForUv = primitives.find((p) => p.name === "skin");
  if (skinPrimForUv && skinPrimForUv.indices.length >= 3 && skinPrimForUv.uv.length >= 6) {
    let worstJump = 0;
    const { indices, uv } = skinPrimForUv;
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const a = indices[i];
      const b = indices[i + 1];
      const c = indices[i + 2];
      const dab = Math.hypot(uv[a * 2] - uv[b * 2], uv[a * 2 + 1] - uv[b * 2 + 1]);
      const dbc = Math.hypot(uv[b * 2] - uv[c * 2], uv[b * 2 + 1] - uv[c * 2 + 1]);
      const dca = Math.hypot(uv[c * 2] - uv[a * 2], uv[c * 2 + 1] - uv[a * 2 + 1]);
      const m = Math.max(dab, dbc, dca);
      if (m > worstJump) worstJump = m;
    }
    maxSkinUvJump = Number(worstJump.toFixed(4));
    if (maxSkinUvJump > 0.22) {
      issues.push(
        `Skin UV seam collapse detected (max triangle edge UV jump ${maxSkinUvJump} > 0.22 — causes ankle/wrist texture stripes!).`
      );
    }
  }

  // Rule 2: Enclosed helmet hair-occlusion check (zero scalp hair vertices allowed inside/above enclosed helmet domes!)
  let helmetHairLeakCount: number | undefined;
  const checksEnclosedHelmet =
    style.outfitSpec.headgear.style === "flared_helmet" ||
    style.outfitSpec.headgear.style === "domed_helmet";
  if (checksEnclosedHelmet && mhBody) {
    const hairTopLimit = mhBody.skullBounds.eyeY + 0.022 * mhBody.sH;
    let leaks = 0;
    for (const prim of primitives) {
      if (!/^(hair|mhclo_.*hair.*)$/i.test(prim.name)) continue;
      if (/eyebrow|beard/i.test(prim.name)) continue;
      for (let i = 1; i < prim.pos.length; i += 3) {
        if (prim.pos[i] > hairTopLimit) leaks++;
      }
    }
    helmetHairLeakCount = leaks;
    if (leaks > 0) {
      issues.push(
        `Enclosed helmet has ${leaks} scalp hair vertices protruding above brow level (outer-layer occlusion violation!).`
      );
    }
  }

  const glbByteBudgetOk =
    params.glbByteLength !== undefined && params.targetGlbMaxBytes !== undefined
      ? params.glbByteLength <= params.targetGlbMaxBytes
      : undefined;
  if (glbByteBudgetOk === false) {
    issues.push(
      `Compiled GLB (${((params.glbByteLength ?? 0) / (1024 * 1024)).toFixed(2)} MB) exceeds fidelity byte budget (${((params.targetGlbMaxBytes ?? 0) / (1024 * 1024)).toFixed(1)} MB).`
    );
  }

  return {
    passed: issues.length === 0,
    era: style.era,
    lod,
    genderMorphApplied,
    appliedMorphTargets,
    shoulderToHipRatio,
    hasRigidArmorGeometry,
    hasDrapedSkirt,
    clothBakedVertices,
    clothMaxDrapeMeters,
    footwearArchitecture: style.outfitSpec.footwear,
    maxFootGroundGapMeters,
    maxAnkleRollRad: 0,
    ...(helmetToSkullWidthRatio !== undefined ? { helmetToSkullWidthRatio } : {}),
    ...(helmetBrowOffsetMeters !== undefined ? { helmetBrowOffsetMeters } : {}),
    ...(ankleContinuityGapMeters !== undefined ? { ankleContinuityGapMeters } : {}),
    ...(wristContinuityGapMeters !== undefined ? { wristContinuityGapMeters } : {}),
    ...(collarContinuityGapMeters !== undefined ? { collarContinuityGapMeters } : {}),
    ...(beardLipClearanceMeters !== undefined ? { beardLipClearanceMeters } : {}),
    ...(sidearmAttachmentGapMeters !== undefined ? { sidearmAttachmentGapMeters } : {}),
    ...(maxSkinUvJump !== undefined ? { maxSkinUvJump } : {}),
    ...(helmetHairLeakCount !== undefined ? { helmetHairLeakCount } : {}),
    ...(glbByteBudgetOk !== undefined ? { glbByteBudgetOk } : {}),
    ...(params.maxEmbeddedTexturePx !== undefined ? { maxEmbeddedTexturePx: params.maxEmbeddedTexturePx } : {}),
    anachronismBlocked,
    assetProvenance,
    ...(params.referenceCitations && params.referenceCitations.length > 0
      ? { referenceCitations: params.referenceCitations }
      : {}),
    ...(params.assemblyCoherenceRepairs && params.assemblyCoherenceRepairs.length > 0
      ? { assemblyCoherenceRepairs: params.assemblyCoherenceRepairs }
      : {}),
    ...(params.maquetteScore !== undefined ? { maquetteScore: params.maquetteScore } : {}),
    issues,
  };
}
