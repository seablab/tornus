import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export type AssetKind = "texture" | "hdri" | "model" | "image" | "motion";
export type AssetResolution = "1k" | "2k";
export type AssetProviderId =
  | "polyhaven"
  | "ambientcg"
  | "paintedworlds"
  | "wikimedia"
  | "smithsonian"
  | "objaverse"
  | "cmu-mocap"
  | "makehuman";

export interface AssetSearchHit {
  id: string;
  provider: AssetProviderId;
  kind: AssetKind;
  name: string;
  description: string;
  tags: string[];
  categories: string[];
  license: string;
  attribution: string;
  thumbnailUrl?: string;
  polycount?: number;
  downloadCount?: number;
  score: number;
}

export interface ResolvedAssetBundle {
  id: string;
  provider: AssetProviderId;
  kind: AssetKind;
  name: string;
  resolution: AssetResolution;
  license: string;
  attribution: string;
  cached: boolean;
  resolvedAt: string;
  /** Same-origin /api/tornus/assets/files/... URLs ready for browser <img>, TextureLoader, RGBELoader, GLTFLoader, or custom WebGPU texture arrays with zero CORS. */
  urls: {
    // PBR Texture maps
    diffuse?: string;
    normal?: string;
    roughness?: string;
    ao?: string;
    displacement?: string;
    metalness?: string;
    // HDRI
    hdri?: string;
    // GLTF 3D model (all relative .bin & texture files are pre-cached beside it!)
    gltf?: string;
    // Generic 2D image
    image?: string;
    // Motion capture clip (.bvh)
    bvh?: string;
  };
  files: string[];
  totalBytes: number;
}

export interface AssetProviderInfo {
  id: AssetProviderId;
  name: string;
  kinds: AssetKind[];
  license: string;
  requiresKey: boolean;
}

export interface AssetPackRequestItem {
  key: string;
  query?: string;
  id?: string;
  kind: AssetKind;
  provider?: AssetProviderId | "auto";
  resolution?: AssetResolution;
  maxPolycount?: number;
}

export interface AssetPackResponse {
  resolvedAt: string;
  items: Record<string, ResolvedAssetBundle>;
  errors: Record<string, string>;
}

interface PolyHavenCatalogEntry {
  type?: number;
  name?: string;
  description?: string;
  tags?: string[];
  categories?: string[];
  category?: string;
  attributes?: {
    surface_use?: string;
    material?: string[];
    condition?: string[];
    [key: string]: unknown;
  };
  authors?: Record<string, string>;
  polycount?: number;
  download_count?: number;
  thumbnail_url?: string;
}

export interface PaintedWorldsCatalogEntry {
  id: string;
  name: string;
  collection: string;
  collectionName: string;
  category: string;
  effect: string;
  tileWidthCm: number;
  bytes: number;
  downloadUrl: string;
  sha256: string;
  studioUrl: string;
}

const USER_AGENT = "Tornus-AssetBridge/0.1 (local-runtime-malleable-software; CC0/open-assets)";

const ALLOWED_UPSTREAM_HOSTS = new Set([
  "api.polyhaven.com",
  "dl.polyhaven.org",
  "cdn.polyhaven.com",
  "ambientcg.com",
  "cdn3.ambientcg.com",
  "acg-download.struffelproductions.com",
  "en.wikipedia.org",
  "commons.wikimedia.org",
  "upload.wikimedia.org",
  "thumb.wikimedia.org",
  "3d-api.si.edu",
  "api.sketchfab.com",
  "www.makehumancommunity.org",
  "files.makehumancommunity.org",
  "static.makehumancommunity.org",
  "huggingface.co",
  "kennethfal-painted-worlds.static.hf.space",
  "cas-bridge.xethub.hf.co",
]);

function isAllowedHuggingFaceCdnHost(host: string): boolean {
  return (
    host.endsWith(".cdn.hf.co") ||
    /^cdn-lfs(?:-[a-z0-9-]+)?\.(?:hf\.co|huggingface\.co)$/.test(host)
  );
}

const ALLOWED_REPO_SCOPED_PREFIXES: Record<string, readonly string[]> = {
  "cdn.jsdelivr.net": [
    "/gh/makehumancommunity/mpfb2@",
    "/gh/Makehuman-2/MH2_Asset_Repository_CCO@",
    "/gh/una-dinosauria/cmu-mocap@",
    "/npm/three@",
  ],
  "raw.githubusercontent.com": [
    "/makehumancommunity/mpfb2/",
    "/Makehuman-2/MH2_Asset_Repository_CCO/",
    "/una-dinosauria/cmu-mocap/",
  ],
};

function isAllowedRepoScopedUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  const prefixes = ALLOWED_REPO_SCOPED_PREFIXES[host];
  if (!prefixes) return false;
  const decoded = decodeURIComponent(parsed.pathname);
  if (decoded.includes("..") || decoded.includes("\\") || decoded.includes("\0")) {
    return false;
  }
  return prefixes.some((p) => decoded.startsWith(p));
}

/** Minimal pure-Node ZIP central-directory extractor (handles STORE=0 and DEFLATE=8 with zero external deps). */
export function extractZipEntries(zipBuf: Buffer): Array<{ name: string; data: Buffer }> {
  // Locate End of Central Directory record (0x06054b50) scanning backwards from end of file
  let eocd = -1;
  const minPos = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= minPos; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Invalid ZIP archive: missing EOCD signature.");

  const cdCount = zipBuf.readUInt16LE(eocd + 10);
  const cdOffset = zipBuf.readUInt32LE(eocd + 16);
  const entries: Array<{ name: string; data: Buffer }> = [];
  let pos = cdOffset;

  for (let k = 0; k < cdCount; k++) {
    if (pos + 46 > zipBuf.length || zipBuf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = zipBuf.readUInt16LE(pos + 10);
    const compSize = zipBuf.readUInt32LE(pos + 20);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    const localOffset = zipBuf.readUInt32LE(pos + 42);
    const name = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString("utf-8");
    pos += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/") || compSize === 0) continue;
    if (localOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const lNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const lExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > zipBuf.length) continue;
    const raw = zipBuf.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      entries.push({ name, data: Buffer.from(raw) });
    } else if (method === 8) {
      entries.push({ name, data: zlib.inflateRawSync(raw) });
    }
  }
  return entries;
}

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".gif": "image/gif",
  ".hdr": "image/vnd.radiance",
  ".exr": "image/x-exr",
  ".gltf": "model/gltf+json",
  ".glb": "model/gltf-binary",
  ".bin": "application/octet-stream",
  ".json": "application/json; charset=utf-8",
  ".obj": "text/plain; charset=utf-8",
  ".bvh": "text/plain; charset=utf-8",
  ".target": "text/plain; charset=utf-8",
  ".mhclo": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const MAX_ASSET_FILE_BYTES = 35 * 1024 * 1024; // 35 MB hard safety cap per individual file
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000; // 24h local catalog cache

export interface CmuMotionCatalogEntry {
  id: string;
  subject: string;
  description: string;
  subjectSummary: string;
}

export interface MakeHumanCommunityAssetEntry {
  id: string;
  title: string;
  type: "clothes" | "skin" | "material" | "target" | "pose" | "expression" | "proxy" | "rig" | "model";
  category: string;
  description: string;
  author: string;
  license: string;
  files: Record<string, string>;
}

export interface MakeHumanCommunityAssetHit {
  id: string;
  title: string;
  type: MakeHumanCommunityAssetEntry["type"];
  category: string;
  author: string;
  license: string;
  hasMhclo: boolean;
  hasObj: boolean;
  hasDiffuse: boolean;
  score: number;
}

export interface ResolvedMakeHumanCommunityAsset {
  id: string;
  title: string;
  type: MakeHumanCommunityAssetEntry["type"];
  category: string;
  license: string;
  attribution: string;
  cached: boolean;
  diskPaths: {
    obj?: string;
    mhclo?: string;
    mhmat?: string;
    diffuse?: string;
    normals?: string;
  };
  urls: {
    obj?: string;
    mhclo?: string;
    mhmat?: string;
    diffuse?: string;
    normals?: string;
  };
  errors: Record<string, string>;
}

const MH_NSFW_DENY_RE =
  /\b(genital\w*|vulva|penis|phall\w*|nude|naked|nipple\w*|breast\w*|lingerie|bra|panties|thong|bikini|underwear|underpant\w*|sexy|bdsm|slave|fetish|erotic|nsfw|porn\w*|pubic|topless|corset|swimsuit|stripper|crotch|anatomic\w*\s+sex|adult\s+only|g-string|boob\w*)\b/i;

/** Strict SFW + CC0 license filter for MakeHuman Community assets so only clean public-domain assets surface. */
export function isMakeHumanCommunityAssetSfw(entry: {
  title?: string;
  category?: string;
  description?: string;
  license?: string;
}): boolean {
  if (!String(entry.license ?? "").toLowerCase().includes("cc0")) return false;
  const hay = `${entry.title ?? ""} ${entry.category ?? ""} ${entry.description ?? ""}`;
  return !MH_NSFW_DENY_RE.test(hay);
}

const SMITHSONIAN_HINT_RE =
  /\b(museum|smithsonian|historical|ancient|roman|greek|medieval|viking|samurai|knight|helmet|armor|armour|cuirass|sword|shield|bust|statue|sculpture|fossil|skeleton|artifact|artefact|cannon|musket|amphora|urn|column\s+capital|relief|coin)\b/i;

export interface CharacterBaseBundle {
  provider: "makehuman";
  license: "CC0 1.0 Public Domain";
  cached: boolean;
  resolvedAt: string;
  urls: {
    baseObj: string;
    rig: string;
    weights: string;
    vertexGroups: string;
    targets: Record<string, string>;
  };
  errors: Record<string, string>;
}

/** Semantic aliases mapped to verified clean CMU Graphics Lab MoCap `.bvh` captures. */
export const CMU_SEMANTIC_MOTION_SLOTS: Readonly<Record<string, string>> = {
  walk: "07_01",
  stroll: "07_02",
  run: "09_01",
  jog: "02_03",
  sit: "13_01",
  seated_idle: "13_05",
  idle: "13_05",
  talk: "18_08",
  talk_gestures: "18_08",
  talk_walk: "18_09",
  converse: "18_08",
  laugh: "13_14",
  turn: "01_01",
};

/** Parse CMU Graphics Lab `cmu-mocap-index-text.txt` into searchable motion entries. */
export function parseCmuMocapIndex(text: string): CmuMotionCatalogEntry[] {
  const out: CmuMotionCatalogEntry[] = [];
  const lines = String(text ?? "").split(/\r?\n/);
  let currentSubjectSummary = "";
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const subjMatch = line.match(/^Subject\s+#(\d+)\s*\((.+)\)$/i);
    if (subjMatch) {
      currentSubjectSummary = subjMatch[2].trim();
      continue;
    }
    const rowMatch = line.match(/^(\d{2,3})_(\d{2})\s+(.+)$/);
    if (!rowMatch) continue;
    const subjNum = rowMatch[1].padStart(3, "0");
    const id = `${rowMatch[1]}_${rowMatch[2]}`;
    const description = rowMatch[3].trim();
    out.push({
      id,
      subject: subjNum,
      description,
      subjectSummary: currentSubjectSummary,
    });
  }
  return out;
}

export function assertAllowedUpstreamUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid upstream asset URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Upstream asset URL must use https: (${parsed.protocol})`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !ALLOWED_UPSTREAM_HOSTS.has(host) &&
    !isAllowedHuggingFaceCdnHost(host) &&
    !isAllowedRepoScopedUrl(parsed)
  ) {
    throw new Error(`Upstream host "${parsed.hostname}" is not in the Layer-1 Asset Bridge allowlist.`);
  }
  return parsed;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Buffers(typeBuf: Buffer, dataBuf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < typeBuf.length; i++) {
    c = CRC32_TABLE[(c ^ typeBuf[i]) & 0xff] ^ (c >>> 8);
  }
  for (let i = 0; i < dataBuf.length; i++) {
    c = CRC32_TABLE[(c ^ dataBuf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  typeBuf.copy(out, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32Buffers(typeBuf, data), 8 + data.length);
  return out;
}

export function decodePng8Bit(pngBuf: Buffer): {
  width: number;
  height: number;
  colorType: 0 | 2 | 6;
  bpp: 1 | 3 | 4;
  pixels: Uint8Array;
} | null {
  if (pngBuf.length < 33 || !pngBuf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = -1;
  const idats: Buffer[] = [];

  let pos = 8;
  while (pos + 12 <= pngBuf.length) {
    const len = pngBuf.readUInt32BE(pos);
    const type = pngBuf.subarray(pos + 4, pos + 8).toString("ascii");
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > pngBuf.length) return null;
    if (type === "IHDR") {
      if (len < 13) return null;
      width = pngBuf.readUInt32BE(dataStart);
      height = pngBuf.readUInt32BE(dataStart + 4);
      bitDepth = pngBuf[dataStart + 8];
      colorType = pngBuf[dataStart + 9];
      const comp = pngBuf[dataStart + 10];
      const filt = pngBuf[dataStart + 11];
      interlace = pngBuf[dataStart + 12];
      if (comp !== 0 || filt !== 0) return null;
    } else if (type === "IDAT") {
      idats.push(pngBuf.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    pos = dataEnd + 4;
  }

  if (
    width <= 0 ||
    height <= 0 ||
    bitDepth !== 8 ||
    interlace !== 0 ||
    (colorType !== 0 && colorType !== 2 && colorType !== 6) ||
    idats.length === 0
  ) {
    return null;
  }

  const bpp: 1 | 3 | 4 = colorType === 0 ? 1 : colorType === 2 ? 3 : 4;
  const stride = width * bpp;
  const expectedRaw = height * (1 + stride);
  let raw: Buffer;
  try {
    raw = zlib.inflateSync(Buffer.concat(idats));
  } catch {
    return null;
  }
  if (raw.length < expectedRaw) return null;

  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const rawRow = y * (1 + stride);
    const filter = raw[rawRow];
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[rawRow + 1 + i];
      const a = i >= bpp ? pixels[dstRow + i - bpp] : 0;
      const b = y > 0 ? pixels[prevRow + i] : 0;
      const c = y > 0 && i >= bpp ? pixels[prevRow + i - bpp] : 0;
      let val = x;
      if (filter === 1) {
        val = (x + a) & 0xff;
      } else if (filter === 2) {
        val = (x + b) & 0xff;
      } else if (filter === 3) {
        val = (x + ((a + b) >> 1)) & 0xff;
      } else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        val = (x + pr) & 0xff;
      } else if (filter !== 0) {
        return null;
      }
      pixels[dstRow + i] = val;
    }
  }

  return { width, height, colorType: colorType as 0 | 2 | 6, bpp, pixels };
}

export function encodePng8Bit(
  width: number,
  height: number,
  colorType: 0 | 2 | 6,
  pixels: Uint8Array
): Buffer {
  const bpp = colorType === 0 ? 1 : colorType === 2 ? 3 : 4;
  const stride = width * bpp;
  const raw = Buffer.allocUnsafe(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const srcRow = y * stride;
    const dstRow = y * (1 + stride);
    raw[dstRow] = 1; // Sub filter for compact continuous-tone compression
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? pixels[srcRow + i - bpp] : 0;
      raw[dstRow + 1 + i] = (pixels[srcRow + i] - a) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 4 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Convert a DirectX-convention tangent-space normal PNG (`NormalDX`, -Y green)
 * into an OpenGL-convention normal PNG (`NormalGL`, +Y green) for Three.js / WebGPU.
 */
export function convertNormalDxPngToGl(pngBuf: Buffer): Buffer {
  const decoded = decodePng8Bit(pngBuf);
  if (!decoded || decoded.bpp < 3) return pngBuf;
  const { width, height, colorType, bpp, pixels } = decoded;
  for (let i = 1; i < pixels.length; i += bpp) {
    pixels[i] = 255 - pixels[i];
  }
  return encodePng8Bit(width, height, colorType, pixels);
}

/**
 * Unpack an Unreal/glTF-style packed `ORM` PNG (`R=AO, G=Roughness, B=Metallic`)
 * into three standalone 8-bit grayscale PNGs so `.r == .g == .b` across both Three.js
 * and custom WebGPU / WebGL shaders.
 */
export function splitOrmPngToGrayscaleMaps(
  pngBuf: Buffer
): { ao: Buffer; roughness: Buffer; metalness: Buffer } | null {
  const decoded = decodePng8Bit(pngBuf);
  if (!decoded || decoded.bpp < 3) return null;
  const { width, height, bpp, pixels } = decoded;
  const count = width * height;
  const ao = new Uint8Array(count);
  const roughness = new Uint8Array(count);
  const metalness = new Uint8Array(count);
  for (let idx = 0, p = 0; idx < count; idx++, p += bpp) {
    ao[idx] = pixels[p];
    roughness[idx] = pixels[p + 1];
    metalness[idx] = pixels[p + 2];
  }
  return {
    ao: encodePng8Bit(width, height, 0, ao),
    roughness: encodePng8Bit(width, height, 0, roughness),
    metalness: encodePng8Bit(width, height, 0, metalness),
  };
}

function parseCsvRow(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parsePaintedWorldsCatalogCsv(csvText: string): Record<string, PaintedWorldsCatalogEntry> {
  const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return {};
  const headers = parseCsvRow(lines[0]).map((h) => h.toLowerCase());
  const colIdx = (name: string) => headers.indexOf(name.toLowerCase());

  const iId = colIdx("id");
  const iMat = colIdx("material");
  const iColl = colIdx("collection");
  const iCat = colIdx("category");
  const iEff = colIdx("effect");
  const iCm = colIdx("tile width (cm)");
  const iBytes = colIdx("bytes");
  const iDl = colIdx("download");
  const iSha = colIdx("sha-256");
  const iStudio = colIdx("edit in studio");
  if (iId < 0 || iMat < 0 || iDl < 0) return {};

  const catalog: Record<string, PaintedWorldsCatalogEntry> = {};
  for (let r = 1; r < lines.length; r++) {
    const cols = parseCsvRow(lines[r]);
    const id = (cols[iId] ?? "").trim().toUpperCase();
    if (!/^PW_\d{3}$/.test(id)) continue;
    const collection = cols[iColl] ?? "";
    const collectionName = collection.replace(/^\d+\s+/, "").trim() || collection;
    catalog[id] = {
      id,
      name: cols[iMat] ?? id,
      collection,
      collectionName,
      category: (cols[iCat] ?? "stone").toLowerCase(),
      effect: cols[iEff] ?? "",
      tileWidthCm: Number(cols[iCm] ?? 200) || 200,
      bytes: Number(cols[iBytes] ?? 0) || 0,
      downloadUrl: cols[iDl] ?? "",
      sha256: (cols[iSha] ?? "").toLowerCase(),
      studioUrl: cols[iStudio] ?? `https://kennethfal-painted-worlds.static.hf.space/#${id}`,
    };
  }
  return catalog;
}

export function parsePaintedWorldsAssetId(
  rawId: string
): { baseId: string; useEffect: boolean; canonicalId: string } | null {
  const trimmed = rawId.trim().replace(/^#/, "");
  const effectPrefixMatch = /^effects\/(PW_\d{3})$/i.exec(trimmed);
  if (effectPrefixMatch) {
    const baseId = effectPrefixMatch[1].toUpperCase();
    return { baseId, useEffect: true, canonicalId: `${baseId}_effect` };
  }
  const suffixMatch = /^(PW_\d{3})(?:[_:-]effect)?$/i.exec(trimmed);
  if (!suffixMatch) return null;
  const baseId = suffixMatch[1].toUpperCase();
  const useEffect = /[_:-]effect$/i.test(trimmed);
  return { baseId, useEffect, canonicalId: useEffect ? `${baseId}_effect` : baseId };
}

const EXPLICIT_STYLIZED_QUERY_RE =
  /\b(stylized|hand[- ]?painted|painterly|painted[- ]?worlds?|cel[- ]?shaded|toon)\b/i;

const PAINTED_WORLDS_STYLE_META_STOP = new Set([
  "stylized", "hand", "painted", "painterly", "worlds", "world", "cel", "shaded", "toon", "cartoon", "style",
]);

export function scorePaintedWorldsEntry(
  entry: PaintedWorldsCatalogEntry,
  tokens: string[],
  rawQuery: string
): { baseScore: number; effectScore: number } {
  const idLow = entry.id.toLowerCase();
  const nameLow = entry.name.toLowerCase();
  const catLow = entry.category.toLowerCase();
  const collLow = entry.collectionName.toLowerCase();
  const effLow = entry.effect.toLowerCase();
  const qLow = rawQuery.trim().toLowerCase().replace(/^#(?:effects\/)?/, "");

  const contentTokens = tokens.filter((t) => !PAINTED_WORLDS_STYLE_META_STOP.has(t));
  const activeTokens = contentTokens.length > 0 ? contentTokens : tokens;

  let baseScore = 0;
  let effectBonus = 0;

  if (qLow && (idLow === qLow || `${idLow}_effect` === qLow || nameLow === qLow)) {
    baseScore += 140;
  } else if (qLow && (nameLow.includes(qLow) || qLow.includes(nameLow))) {
    baseScore += 42;
  }
  if (/[_:-]effect$/i.test(rawQuery.trim()) || /^#?effects\//i.test(rawQuery.trim())) {
    effectBonus += 60;
  }

  let matchedBase = 0;
  let matchedAny = 0;
  for (const tok of activeTokens) {
    let baseHit = false;
    let effHit = false;
    const nameWords = nameLow.split(/[^a-z0-9]+/);
    const collWords = collLow.split(/[^a-z0-9]+/);
    const effWords = effLow.split(/[^a-z0-9]+/);

    if (idLow === tok || nameWords.includes(tok)) {
      baseScore += 38;
      baseHit = true;
    } else if (nameLow.includes(tok)) {
      baseScore += 22;
      baseHit = true;
    }
    if (catLow === tok) {
      baseScore += 26;
      baseHit = true;
    } else if (catLow.includes(tok)) {
      baseScore += 14;
      baseHit = true;
    }
    if (collWords.includes(tok)) {
      baseScore += 18;
      baseHit = true;
    } else if (collLow.includes(tok)) {
      baseScore += 10;
      baseHit = true;
    }
    if (effWords.includes(tok)) {
      effectBonus += 32;
      effHit = true;
    } else if (effLow.includes(tok)) {
      effectBonus += 18;
      effHit = true;
    }
    if (baseHit) matchedBase++;
    if (baseHit || effHit) matchedAny++;
  }

  if (activeTokens.length > 1 && matchedBase === activeTokens.length) {
    baseScore += 24;
  }
  const effectScore =
    effectBonus > 0
      ? baseScore + effectBonus + (activeTokens.length > 1 && matchedAny === activeTokens.length ? 20 : 0)
      : 0;

  return {
    baseScore: Number(baseScore.toFixed(2)),
    effectScore: Number(effectScore.toFixed(2)),
  };
}

export function resolveSafeCachePath(cacheRoot: string, relUrlPath: string): string {
  const decoded = decodeURIComponent(relUrlPath).replace(/^\/+/, "");
  if (!decoded || decoded.includes("\0")) {
    throw new Error("Invalid asset file path.");
  }
  const normalizedRoot = path.resolve(cacheRoot);
  const resolved = path.resolve(normalizedRoot, decoded);
  if (resolved !== normalizedRoot && !resolved.startsWith(normalizedRoot + path.sep)) {
    throw new Error(`Path traversal rejected by Layer-1 Asset Bridge: "${relUrlPath}"`);
  }
  return resolved;
}

export function mimeTypeForPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

function sanitizeSegment(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 96) || "asset";
}

function tokenizeQuery(query: string): string[] {
  const stop = new Set([
    "a", "an", "the", "of", "for", "with", "in", "on", "to", "and", "or",
    "realistic", "photorealistic", "high", "poly", "detailed", "texture", "pbr",
    "material", "hdri", "sky", "model", "3d", "gltf", "image", "photo",
  ]);
  const raw = query
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const filtered = raw.filter((t) => t.length >= 2 && !stop.has(t));
  return filtered.length > 0 ? filtered : raw;
}

const GENERIC_MODEL_MODIFIER_TOKENS = new Set([
  "vintage",
  "antique",
  "retro",
  "classic",
  "old",
  "ancient",
  "modern",
  "new",
  "small",
  "large",
  "big",
  "tiny",
  "tall",
  "short",
  "black",
  "white",
  "dark",
  "light",
  "brown",
  "red",
  "blue",
  "green",
  "gold",
  "golden",
  "silver",
  "wooden",
  "wood",
  "metal",
  "metallic",
  "iron",
  "steel",
  "brass",
  "stone",
  "rusty",
  "weathered",
  "worn",
  "dirty",
  "clean",
  "handheld",
  "portable",
  "prop",
  "model",
  "object",
  "item",
  "asset",
  "standup",
  "comedy",
  "stage",
  "historical",
]);

/**
 * Strict relevance gate for pre-fetched 3D GLTF models so weak adjective-only or broad-head-noun
 * Poly Haven fuzzy matches (e.g., "vintage microphone" -> "Vintage Radio Transceiver", or
 * "stovepipe hat" -> "Fishermans Hat") are rejected rather than force-injected into a stage plan.
 */
export function isRelevantPreFetchModelHit(query: string, hit: AssetSearchHit): boolean {
  if (!hit || hit.score < 30) return false;
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return false;

  const coreTokens = tokens.filter((t) => !GENERIC_MODEL_MODIFIER_TOKENS.has(t));
  const required = coreTokens.length > 0 ? coreTokens : tokens;

  const haystackWords = new Set(
    [hit.id, hit.name, ...(hit.tags ?? []), ...(hit.categories ?? [])]
      .join(" ")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter(Boolean)
  );
  const haystackJoined = Array.from(haystackWords).join(" ");

  const tokenMatches = (tok: string): boolean => {
    if (haystackWords.has(tok)) return true;
    // Handle simple singular/plural stems (e.g., barrels <-> barrel, lamps <-> lamp)
    if (tok.endsWith("s") && tok.length > 3 && haystackWords.has(tok.slice(0, -1))) return true;
    if (haystackWords.has(`${tok}s`)) return true;
    // Allow substring match inside compound slugs only for specific >=4-char nouns
    if (tok.length >= 4 && haystackJoined.includes(tok)) return true;
    return false;
  };

  const matchedCount = required.filter(tokenMatches).length;
  if (matchedCount === required.length) return true;

  // For Objaverse's 798k descriptive artist titles, multi-word queries (3+ core tokens, e.g.
  // "roman wooden supply cart" or "ancient roman gladius sword") legitimately omit one synonym
  // while matching the head noun & >= 65% of core descriptors with high Sketchfab rank (`score >= 45`).
  if (hit.provider === "objaverse" && required.length >= 3 && hit.score >= 45) {
    const headMatches = tokenMatches(required[required.length - 1]);
    if (matchedCount >= Math.ceil(required.length * 0.65) && (headMatches || matchedCount >= required.length - 1)) {
      return true;
    }
  }
  return false;
}

export function scoreCatalogEntry(
  id: string,
  entry: PolyHavenCatalogEntry,
  tokens: string[],
  rawQuery: string
): number {
  const idLow = id.toLowerCase();
  const nameLow = (entry.name ?? "").toLowerCase();
  const tagsLow = (entry.tags ?? []).map((t) => t.toLowerCase());
  const catsLow = (entry.categories ?? []).map((c) => c.toLowerCase());
  const categoryPathLow = (entry.category ?? "").toLowerCase();
  const surfaceUseLow = String(entry.attributes?.surface_use ?? "").toLowerCase();
  const descLow = (entry.description ?? "").toLowerCase();
  const qLow = rawQuery.trim().toLowerCase();

  let score = 0;
  if (qLow && (idLow === qLow || nameLow === qLow)) score += 120;
  if (qLow && (idLow.includes(qLow) || nameLow.includes(qLow))) score += 40;

  let matchedTokens = 0;
  for (const tok of tokens) {
    let tokHit = false;
    if (idLow.split(/[_-]+/).includes(tok) || nameLow.split(/\s+/).includes(tok)) {
      score += 36;
      tokHit = true;
    } else if (idLow.includes(tok) || nameLow.includes(tok)) {
      score += 22;
      tokHit = true;
    }
    if (surfaceUseLow && surfaceUseLow === tok) {
      score += 24;
      tokHit = true;
    }
    if (tagsLow.includes(tok)) {
      score += 28;
      tokHit = true;
    } else if (tagsLow.some((t) => t.includes(tok))) {
      score += 14;
      tokHit = true;
    }
    if (catsLow.includes(tok) || categoryPathLow.includes(tok)) {
      score += 20;
      tokHit = true;
    } else if (catsLow.some((c) => c.includes(tok))) {
      score += 10;
      tokHit = true;
    }
    if (descLow.includes(tok)) {
      score += 7;
      tokHit = true;
    }
    if (tokHit) matchedTokens++;
  }

  // Prefer architectural slabs/floor/tiles over raw cliffs when the user did NOT ask for a cliff/rock face
  const wantsNaturalRock = tokens.some((t) => ["cliff", "rock", "boulder", "crag", "mountain", "cave"].includes(t));
  if (!wantsNaturalRock && score > 0) {
    if (categoryPathLow.includes("cliff") || idLow.includes("cliff")) {
      score -= 14;
    }
    if (surfaceUseLow === "floor" && tokens.some((t) => ["floor", "tile", "tiles", "paving", "courtyard", "marble", "stone"].includes(t))) {
      score += 12;
    }
  }

  if (tokens.length > 1 && matchedTokens === tokens.length) {
    score += 25;
  }
  if (score > 0 && entry.download_count) {
    score += Math.min(8, Math.log10(Math.max(10, entry.download_count)));
  }
  return Number(score.toFixed(2));
}

function pickPolyHavenMapFile(
  mapObj: unknown,
  preferredRes: AssetResolution
): { url: string; ext: string; size?: number } | null {
  if (!mapObj || typeof mapObj !== "object") return null;
  const byRes = mapObj as Record<string, Record<string, { url?: string; size?: number }>>;
  const resOrder = preferredRes === "2k" ? ["2k", "1k", "4k"] : ["1k", "2k", "4k"];
  for (const res of resOrder) {
    const formats = byRes[res];
    if (!formats || typeof formats !== "object") continue;
    for (const fmt of ["jpg", "png", "webp"]) {
      const f = formats[fmt];
      if (f && typeof f.url === "string" && f.url.startsWith("https://")) {
        return { url: f.url, ext: `.${fmt}`, size: f.size };
      }
    }
  }
  return null;
}

/**
 * Generalizable Layer-1 Host Asset Bridge.
 * Provides zero-CORS, license-clean, disk-cached asset search and resolution for ANY Tornus app:
 * - Poly Haven CC0: PBR textures (albedo/normal/roughness/ao/displacement/metal), HDRI skies, 3D GLTF models
 * - Wikimedia Commons CC/PD: real photography, illustrations, portraits, and textures for 2D or 3D apps
 */
export class AssetBridge {
  readonly cacheRoot: string;
  private readonly polyHavenCatalogCache = new Map<
    "textures" | "hdris" | "models",
    { fetchedAt: number; data: Record<string, PolyHavenCatalogEntry> }
  >();
  private readonly wikimediaQueryCache = new Map<
    string,
    { fetchedAt: number; hits: AssetSearchHit[] }
  >();
  private readonly ambientCgQueryCache = new Map<
    string,
    { fetchedAt: number; hits: AssetSearchHit[] }
  >();
  private paintedWorldsCatalogCache: {
    fetchedAt: number;
    data: Record<string, PaintedWorldsCatalogEntry>;
  } | null = null;
  private cmuCatalogCache: {
    fetchedAt: number;
    entries: CmuMotionCatalogEntry[];
  } | null = null;
  private mhCommunityCatalogCache: {
    fetchedAt: number;
    entries: MakeHumanCommunityAssetEntry[];
    byId: Map<string, MakeHumanCommunityAssetEntry>;
  } | null = null;
  private readonly smithsonianQueryCache = new Map<
    string,
    { fetchedAt: number; hits: Array<AssetSearchHit & { glbUrl: string }> }
  >();
  private readonly smithsonianUrlById = new Map<string, { title: string; glbUrl: string }>();
  private objaversePathIndex: Record<string, string> | null = null;
  private objaverseIndexLoadPromise: Promise<Record<string, string>> | null = null;
  private readonly objaverseQueryCache = new Map<
    string,
    { fetchedAt: number; hits: AssetSearchHit[] }
  >();
  private readonly objaverseMetaById = new Map<
    string,
    { name: string; license: string; attribution: string; thumbnailUrl?: string; polycount?: number }
  >();

  constructor(rootDir: string) {
    this.cacheRoot = path.join(rootDir, ".tornus-cache", "assets");
  }

  getProviders(): AssetProviderInfo[] {
    return [
      {
        id: "polyhaven",
        name: "Poly Haven (CC0 3D Textures, HDRIs & GLTF Models)",
        kinds: ["texture", "hdri", "model"],
        license: "CC0 1.0 Public Domain",
        requiresKey: false,
      },
      {
        id: "ambientcg",
        name: "AmbientCG (2,500+ CC0 Photographed PBR Material Sets)",
        kinds: ["texture"],
        license: "CC0 1.0 Public Domain",
        requiresKey: false,
      },
      {
        id: "paintedworlds",
        name: "Painted Worlds (500 Stylized / Hand-Painted 1K PBR Materials + Smart Weathering Variants)",
        kinds: ["texture"],
        license: "Apache-2.0",
        requiresKey: false,
      },
      {
        id: "wikimedia",
        name: "Wikimedia Commons (Open CC / Public Domain Images)",
        kinds: ["image"],
        license: "CC / Public Domain (attribution included)",
        requiresKey: false,
      },
      {
        id: "smithsonian",
        name: "Smithsonian Open Access 3D (CC0 Museum-Scanned GLB Models)",
        kinds: ["model"],
        license: "CC0 1.0 Public Domain",
        requiresKey: false,
      },
      {
        id: "objaverse",
        name: "Objaverse Open 3D Archive (798,000+ Creative Commons Artist PBR GLB Models, Zero API Key)",
        kinds: ["model"],
        license: "CC0 / CC-BY / CC-BY-SA (attribution included)",
        requiresKey: false,
      },
      {
        id: "cmu-mocap",
        name: "CMU Graphics Lab Motion Capture Database (2,500+ Public BVH Clips)",
        kinds: ["motion"],
        license: "Public Research / Free Use (CMU Graphics Lab)",
        requiresKey: false,
      },
      {
        id: "makehuman",
        name: "MakeHuman MPFB2 Parametric Human Data (CC0 Base Mesh, Game Rig, Weights & Morph Targets)",
        kinds: ["model"],
        license: "CC0 1.0 Public Domain",
        requiresKey: false,
      },
    ];
  }

  getCacheStats(): { cacheRoot: string; cachedFiles: number; totalBytes: number } {
    if (!fs.existsSync(this.cacheRoot)) {
      return { cacheRoot: this.cacheRoot, cachedFiles: 0, totalBytes: 0 };
    }
    let cachedFiles = 0;
    let totalBytes = 0;
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && !entry.name.endsWith(".tmp")) {
          cachedFiles++;
          totalBytes += fs.statSync(full).size;
        }
      }
    };
    walk(this.cacheRoot);
    return { cacheRoot: this.cacheRoot, cachedFiles, totalBytes };
  }

  /** Safely resolve a /api/tornus/assets/files/<relPath> request to a file inside cacheRoot. */
  resolveCachedFile(relUrlPath: string): { fullPath: string; contentType: string; size: number } | null {
    const fullPath = resolveSafeCachePath(this.cacheRoot, relUrlPath);
    if (!fs.existsSync(fullPath)) return null;
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) return null;
    return {
      fullPath,
      contentType: mimeTypeForPath(fullPath),
      size: stat.size,
    };
  }

  private async getPolyHavenCatalog(
    typeKey: "textures" | "hdris" | "models"
  ): Promise<Record<string, PolyHavenCatalogEntry>> {
    const mem = this.polyHavenCatalogCache.get(typeKey);
    if (mem && Date.now() - mem.fetchedAt < CATALOG_TTL_MS) {
      return mem.data;
    }

    const diskPath = path.join(this.cacheRoot, "catalogs", `polyhaven_${typeKey}.json`);
    if (fs.existsSync(diskPath)) {
      const stat = fs.statSync(diskPath);
      if (Date.now() - stat.mtimeMs < CATALOG_TTL_MS) {
        const data = JSON.parse(fs.readFileSync(diskPath, "utf-8")) as Record<string, PolyHavenCatalogEntry>;
        this.polyHavenCatalogCache.set(typeKey, { fetchedAt: stat.mtimeMs, data });
        return data;
      }
    }

    const url = `https://api.polyhaven.com/assets?t=${typeKey}`;
    assertAllowedUpstreamUrl(url);
    const resp = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) {
      // Fallback to stale disk cache if Poly Haven is transiently unavailable
      if (fs.existsSync(diskPath)) {
        const stale = JSON.parse(fs.readFileSync(diskPath, "utf-8")) as Record<string, PolyHavenCatalogEntry>;
        this.polyHavenCatalogCache.set(typeKey, { fetchedAt: Date.now(), data: stale });
        return stale;
      }
      throw new Error(`Poly Haven catalog fetch failed (${resp.status}) for ${typeKey}`);
    }
    const data = (await resp.json()) as Record<string, PolyHavenCatalogEntry>;
    fs.mkdirSync(path.dirname(diskPath), { recursive: true });
    const tmp = `${diskPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), "utf-8");
    fs.renameSync(tmp, diskPath);
    this.polyHavenCatalogCache.set(typeKey, { fetchedAt: Date.now(), data });
    return data;
  }

  private async downloadToCache(upstreamUrl: string, relCachePath: string): Promise<{ relPath: string; bytes: number; fromCache: boolean }> {
    const cleanRel = relCachePath.replace(/\\/g, "/").replace(/^\/+/, "");
    const destPath = resolveSafeCachePath(this.cacheRoot, cleanRel);
    if (fs.existsSync(destPath)) {
      const stat = fs.statSync(destPath);
      if (stat.isFile() && stat.size > 0) {
        return { relPath: cleanRel, bytes: stat.size, fromCache: true };
      }
    }

    assertAllowedUpstreamUrl(upstreamUrl);
    const resp = await fetch(upstreamUrl, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(35_000),
    });
    if (!resp.ok) {
      throw new Error(`Upstream asset download failed (${resp.status}) for ${upstreamUrl}`);
    }
    const contentLen = Number(resp.headers.get("content-length") ?? 0);
    if (contentLen > MAX_ASSET_FILE_BYTES) {
      throw new Error(`Upstream asset exceeds ${MAX_ASSET_FILE_BYTES} byte safety cap (${contentLen} bytes).`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.byteLength > MAX_ASSET_FILE_BYTES) {
      throw new Error(`Downloaded asset exceeds ${MAX_ASSET_FILE_BYTES} byte safety cap.`);
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmp = `${destPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, destPath);
    return { relPath: cleanRel, bytes: buf.byteLength, fromCache: false };
  }

  private toPublicFileUrl(relPath: string): string {
    const encoded = relPath
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return `/api/tornus/assets/files/${encoded}`;
  }

  async search(
    query: string,
    kind: AssetKind = "texture",
    limit = 6,
    opts?: { maxPolycount?: number; provider?: AssetProviderId | "auto"; allowPopularFallback?: boolean }
  ): Promise<AssetSearchHit[]> {
    const cleanQuery = query.trim();
    const clampedLimit = Math.max(1, Math.min(20, Math.round(limit)));
    const provider = opts?.provider ?? "auto";

    if (kind === "image") {
      return this.searchWikimediaImages(cleanQuery || "landscape", clampedLimit);
    }

    if (kind === "motion" || provider === "cmu-mocap") {
      return this.searchCmuMotions(cleanQuery || "walk", clampedLimit);
    }

    if (kind === "model" && provider === "smithsonian") {
      return this.searchSmithsonianModels(cleanQuery || "helmet", clampedLimit);
    }

    if (kind === "model" && provider === "objaverse") {
      return this.searchObjaverseModels(cleanQuery || "helmet", clampedLimit, {
        maxPolycount: opts?.maxPolycount,
      });
    }

    if (kind === "texture" && provider === "ambientcg") {
      return this.searchAmbientCgTextures(cleanQuery || "stone", clampedLimit);
    }

    if (
      kind === "texture" &&
      (provider === "paintedworlds" ||
        (provider === "auto" &&
          cleanQuery.length > 0 &&
          (parsePaintedWorldsAssetId(cleanQuery) !== null || EXPLICIT_STYLIZED_QUERY_RE.test(cleanQuery))))
    ) {
      return this.searchPaintedWorldsTextures(cleanQuery || "stone", clampedLimit);
    }

    const typeKey = kind === "texture" ? "textures" : kind === "hdri" ? "hdris" : "models";
    const catalog = await this.getPolyHavenCatalog(typeKey);
    const tokens = tokenizeQuery(cleanQuery);
    const maxPoly = typeof opts?.maxPolycount === "number" && opts.maxPolycount > 0 ? opts.maxPolycount : undefined;

    const hits: AssetSearchHit[] = [];
    for (const [id, entry] of Object.entries(catalog)) {
      if (kind === "model" && maxPoly && entry.polycount && entry.polycount > maxPoly) {
        continue;
      }
      const score = cleanQuery
        ? scoreCatalogEntry(id, entry, tokens, cleanQuery)
        : Math.log10(Math.max(10, entry.download_count ?? 10));
      if (cleanQuery && score <= 0) continue;
      const authorNames = Object.keys(entry.authors ?? {}).join(", ");
      hits.push({
        id,
        provider: "polyhaven",
        kind,
        name: entry.name ?? id,
        description: entry.description ?? "",
        tags: entry.tags ?? [],
        categories: entry.categories ?? [],
        license: "CC0 1.0",
        attribution: authorNames ? `Poly Haven (${authorNames}, CC0)` : "Poly Haven (CC0)",
        thumbnailUrl: entry.thumbnail_url,
        polycount: entry.polycount,
        downloadCount: entry.download_count,
        score,
      });
    }

    hits.sort((a, b) => b.score - a.score || (b.downloadCount ?? 0) - (a.downloadCount ?? 0));

    // When Poly Haven has weak/no texture hits and provider is auto, supplement cleanly from AmbientCG CC0!
    if (kind === "texture" && provider === "auto" && cleanQuery && (hits.length === 0 || (hits[0]?.score ?? 0) < 28)) {
      try {
        const acgHits = await this.searchAmbientCgTextures(cleanQuery, clampedLimit);
        hits.push(...acgHits);
        hits.sort((a, b) => b.score - a.score || (b.downloadCount ?? 0) - (a.downloadCount ?? 0));
      } catch {
        // Keep Poly Haven results if AmbientCG is momentarily unreachable
      }
    }

    // When Poly Haven has weak/no 3D model hits on auto queries, supplement from Objaverse (798k CC GLBs, zero API key!)
    if (
      kind === "model" &&
      provider === "auto" &&
      cleanQuery &&
      (hits.length === 0 || (hits[0]?.score ?? 0) < 38)
    ) {
      try {
        const obvHits = await this.searchObjaverseModels(cleanQuery, clampedLimit, {
          maxPolycount: maxPoly,
        });
        hits.push(...obvHits);
        hits.sort((a, b) => b.score - a.score || (b.downloadCount ?? 0) - (a.downloadCount ?? 0));
      } catch {
        // Non-fatal if Sketchfab search or HuggingFace Objaverse index is momentarily unreachable
      }
    }

    // Also supplement from Smithsonian Open Access 3D (CC0) on museum/historical queries when still sparse
    if (
      kind === "model" &&
      provider === "auto" &&
      cleanQuery &&
      (hits.length === 0 || (hits[0]?.score ?? 0) < 28) &&
      SMITHSONIAN_HINT_RE.test(cleanQuery)
    ) {
      try {
        const siHits = await this.searchSmithsonianModels(cleanQuery, clampedLimit);
        hits.push(...siHits);
        hits.sort((a, b) => b.score - a.score || (b.downloadCount ?? 0) - (a.downloadCount ?? 0));
      } catch {
        // Non-fatal if Smithsonian API is momentarily unreachable
      }
    }

    // Graceful fallback: if strict keyword query yields 0 hits, return top popular entries of that kind
    // (disabled during Pre-Build Grounding preFetch so unrelated popular props are never injected).
    if (hits.length === 0 && cleanQuery && opts?.allowPopularFallback !== false) {
      return this.search("", kind, clampedLimit, opts);
    }
    return hits.slice(0, clampedLimit);
  }

  private async searchAmbientCgTextures(query: string, limit: number): Promise<AssetSearchHit[]> {
    const cacheKey = `${query.trim().toLowerCase()}:${limit}`;
    const mem = this.ambientCgQueryCache.get(cacheKey);
    if (mem && Date.now() - mem.fetchedAt < 60 * 60 * 1000) {
      return mem.hits;
    }

    const url =
      `https://ambientcg.com/api/v2/full_json?q=${encodeURIComponent(query)}` +
      `&type=Material&include=tagData,previewData&limit=${encodeURIComponent(String(Math.min(12, limit)))}`;
    assertAllowedUpstreamUrl(url);
    const resp = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!resp.ok) {
      throw new Error(`AmbientCG search failed (${resp.status})`);
    }
    const data = (await resp.json()) as {
      foundAssets?: Array<{
        assetId?: string;
        displayName?: string;
        displayCategory?: string;
        tags?: string[];
        previewImage?: Record<string, string>;
        downloadCount?: number;
      }>;
    };
    const out: AssetSearchHit[] = [];
    for (const [idx, item] of (data.foundAssets ?? []).entries()) {
      const id = item.assetId?.trim();
      if (!id) continue;
      const preview = item.previewImage?.["256-JPG-242424"] || item.previewImage?.["512-JPG-242424"] || Object.values(item.previewImage ?? {})[0];
      out.push({
        id,
        provider: "ambientcg",
        kind: "texture",
        name: item.displayName || id,
        description: item.displayCategory ? `${item.displayCategory} PBR material` : "AmbientCG CC0 PBR material",
        tags: Array.isArray(item.tags) ? item.tags : [],
        categories: item.displayCategory ? [item.displayCategory] : ["ambientcg"],
        license: "CC0 1.0",
        attribution: "ambientCG (CC0 1.0)",
        thumbnailUrl: preview,
        downloadCount: item.downloadCount,
        score: Math.max(10, 65 - idx * 4),
      });
      if (out.length >= limit) break;
    }
    this.ambientCgQueryCache.set(cacheKey, { fetchedAt: Date.now(), hits: out });
    return out;
  }

  private async resolveAmbientCgTexture(
    assetId: string,
    resolution: AssetResolution
  ): Promise<ResolvedAssetBundle> {
    const safeId = sanitizeSegment(assetId);
    const manifestCachePath = resolveSafeCachePath(
      this.cacheRoot,
      `ambientcg/texture/${safeId}/${resolution}/_bundle.json`
    );
    if (fs.existsSync(manifestCachePath)) {
      const cached = JSON.parse(fs.readFileSync(manifestCachePath, "utf-8")) as ResolvedAssetBundle;
      const ok = cached.files.length > 0 && cached.files.every((rel) => fs.existsSync(resolveSafeCachePath(this.cacheRoot, rel)));
      if (ok) return { ...cached, cached: true };
    }

    const infoUrl = `https://ambientcg.com/api/v2/full_json?id=${encodeURIComponent(assetId)}&include=downloadData`;
    assertAllowedUpstreamUrl(infoUrl);
    const infoResp = await fetch(infoUrl, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!infoResp.ok) throw new Error(`AmbientCG asset lookup failed (${infoResp.status}) for "${assetId}"`);
    const infoJson = (await infoResp.json()) as {
      foundAssets?: Array<{
        assetId?: string;
        displayName?: string;
        downloadFolders?: {
          default?: {
            downloadFiletypeCategories?: {
              zip?: {
                downloads?: Array<{ attribute?: string; fullDownloadPath?: string; downloadLink?: string; size?: number }>;
              };
            };
          };
        };
      }>;
    };
    const asset = infoJson.foundAssets?.[0];
    const downloads = asset?.downloadFolders?.default?.downloadFiletypeCategories?.zip?.downloads ?? [];
    const prefAttrs = resolution === "2k" ? ["2K-JPG", "1K-JPG"] : ["1K-JPG", "2K-JPG"];
    let chosen: { fullDownloadPath?: string; downloadLink?: string; size?: number } | undefined;
    for (const attr of prefAttrs) {
      chosen = downloads.find((d) => String(d.attribute ?? "").toUpperCase() === attr && (!d.size || d.size <= MAX_ASSET_FILE_BYTES));
      if (chosen) break;
    }
    const zipUrl = chosen?.fullDownloadPath || chosen?.downloadLink;
    if (!zipUrl) throw new Error(`AmbientCG asset "${assetId}" has no downloadable ${resolution} JPG zip.`);

    assertAllowedUpstreamUrl(zipUrl);
    const zResp = await fetch(zipUrl, {
      headers: { "User-Agent": USER_AGENT },
      redirect: "follow",
      signal: AbortSignal.timeout(35_000),
    });
    if (!zResp.ok) throw new Error(`AmbientCG ZIP download failed (${zResp.status}) for "${assetId}"`);
    if (zResp.url) assertAllowedUpstreamUrl(zResp.url);
    const zipBuf = Buffer.from(await zResp.arrayBuffer());
    if (zipBuf.byteLength > MAX_ASSET_FILE_BYTES) {
      throw new Error(`AmbientCG ZIP exceeds ${MAX_ASSET_FILE_BYTES} byte safety cap.`);
    }

    const entries = extractZipEntries(zipBuf);
    const baseRelDir = `ambientcg/texture/${safeId}/${resolution}`;
    const urls: ResolvedAssetBundle["urls"] = {};
    const files: string[] = [];
    let totalBytes = 0;

    const mapMatch: Array<{ outKey: keyof ResolvedAssetBundle["urls"]; rx: RegExp }> = [
      { outKey: "diffuse", rx: /_Color\.(jpg|jpeg|png)$/i },
      { outKey: "normal", rx: /_NormalGL\.(jpg|jpeg|png)$/i },
      { outKey: "roughness", rx: /_Roughness\.(jpg|jpeg|png)$/i },
      { outKey: "ao", rx: /_AmbientOcclusion\.(jpg|jpeg|png)$/i },
      { outKey: "displacement", rx: /_Displacement\.(jpg|jpeg|png)$/i },
      { outKey: "metalness", rx: /_Metalness\.(jpg|jpeg|png)$/i },
    ];

    for (const ent of entries) {
      const base = path.basename(ent.name);
      for (const m of mapMatch) {
        if (urls[m.outKey]) continue;
        if (!m.rx.test(base)) continue;
        const ext = path.extname(base).toLowerCase() || ".jpg";
        const relPath = `${baseRelDir}/${m.outKey}${ext}`;
        const dest = resolveSafeCachePath(this.cacheRoot, relPath);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, ent.data);
        files.push(relPath);
        totalBytes += ent.data.byteLength;
        urls[m.outKey] = this.toPublicFileUrl(relPath);
      }
    }

    if (!urls.diffuse && !urls.normal) {
      throw new Error(`AmbientCG archive "${assetId}" contained no Color or NormalGL maps.`);
    }

    const bundle: ResolvedAssetBundle = {
      id: assetId,
      provider: "ambientcg",
      kind: "texture",
      name: asset?.displayName || assetId,
      resolution,
      license: "CC0 1.0",
      attribution: "ambientCG (CC0 1.0)",
      cached: false,
      resolvedAt: new Date().toISOString(),
      urls,
      files,
      totalBytes,
    };
    fs.mkdirSync(path.dirname(manifestCachePath), { recursive: true });
    fs.writeFileSync(manifestCachePath, JSON.stringify(bundle, null, 2), "utf-8");
    return bundle;
  }

  private async getPaintedWorldsCatalog(): Promise<Record<string, PaintedWorldsCatalogEntry>> {
    if (
      this.paintedWorldsCatalogCache &&
      Date.now() - this.paintedWorldsCatalogCache.fetchedAt < CATALOG_TTL_MS
    ) {
      return this.paintedWorldsCatalogCache.data;
    }

    const diskPath = path.join(this.cacheRoot, "catalogs", "paintedworlds_textures.json");
    if (fs.existsSync(diskPath)) {
      const stat = fs.statSync(diskPath);
      if (Date.now() - stat.mtimeMs < CATALOG_TTL_MS) {
        const data = JSON.parse(fs.readFileSync(diskPath, "utf-8")) as Record<string, PaintedWorldsCatalogEntry>;
        this.paintedWorldsCatalogCache = { fetchedAt: stat.mtimeMs, data };
        return data;
      }
    }

    const url = "https://huggingface.co/datasets/KennethFal/PaintedWorlds-Materials/raw/main/catalog.csv";
    assertAllowedUpstreamUrl(url);
    const resp = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "text/csv,text/plain,*/*" },
      redirect: "follow",
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) {
      if (fs.existsSync(diskPath)) {
        const stale = JSON.parse(fs.readFileSync(diskPath, "utf-8")) as Record<string, PaintedWorldsCatalogEntry>;
        this.paintedWorldsCatalogCache = { fetchedAt: Date.now(), data: stale };
        return stale;
      }
      throw new Error(`Painted Worlds catalog fetch failed (${resp.status})`);
    }
    if (resp.url) assertAllowedUpstreamUrl(resp.url);
    const csvText = await resp.text();
    const data = parsePaintedWorldsCatalogCsv(csvText);
    if (Object.keys(data).length === 0) {
      throw new Error("Painted Worlds catalog.csv contained no valid material entries.");
    }

    fs.mkdirSync(path.dirname(diskPath), { recursive: true });
    const tmp = `${diskPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), "utf-8");
    fs.renameSync(tmp, diskPath);
    this.paintedWorldsCatalogCache = { fetchedAt: Date.now(), data };
    return data;
  }

  private async searchPaintedWorldsTextures(query: string, limit: number): Promise<AssetSearchHit[]> {
    const catalog = await this.getPaintedWorldsCatalog();
    const cleanQuery = query.trim();
    const explicitId = parsePaintedWorldsAssetId(cleanQuery);
    const tokens = tokenizeQuery(cleanQuery);

    const hits: AssetSearchHit[] = [];
    for (const entry of Object.values(catalog)) {
      if (explicitId && entry.id !== explicitId.baseId) continue;

      const { baseScore, effectScore } = cleanQuery
        ? scorePaintedWorldsEntry(entry, tokens, cleanQuery)
        : { baseScore: 50, effectScore: 0 };

      const thumb = `https://kennethfal-painted-worlds.static.hf.space/thumbs/${entry.id}.jpg`;
      const baseTags = [
        entry.category,
        ...tokenizeQuery(entry.collectionName),
        "stylized",
        "hand-painted",
      ];

      if ((!explicitId || !explicitId.useEffect) && (!cleanQuery || baseScore > 0 || explicitId)) {
        hits.push({
          id: entry.id,
          provider: "paintedworlds",
          kind: "texture",
          name: entry.name,
          description: `Stylized 1K PBR surface from ${entry.collectionName} (${entry.tileWidthCm} cm tile)`,
          tags: baseTags,
          categories: [entry.category, entry.collectionName],
          license: "Apache-2.0",
          attribution: "Painted Worlds by KennethFal (Apache-2.0)",
          thumbnailUrl: thumb,
          score: explicitId && !explicitId.useEffect ? 200 : baseScore,
        });
      }

      if (
        entry.effect &&
        ((explicitId && explicitId.useEffect) || (!explicitId && effectScore > baseScore && effectScore > 0))
      ) {
        hits.push({
          id: `${entry.id}_effect`,
          provider: "paintedworlds",
          kind: "texture",
          name: `${entry.name} (${entry.effect})`,
          description: `Stylized 1K PBR surface with ${entry.effect.toLowerCase()} smart layer from ${entry.collectionName} (${entry.tileWidthCm} cm tile)`,
          tags: [...baseTags, ...tokenizeQuery(entry.effect)],
          categories: [entry.category, entry.collectionName, entry.effect],
          license: "Apache-2.0",
          attribution: "Painted Worlds by KennethFal (Apache-2.0)",
          thumbnailUrl: thumb,
          score: explicitId && explicitId.useEffect ? 200 : effectScore,
        });
      }
    }

    hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    if (hits.length === 0 && cleanQuery) {
      return this.searchPaintedWorldsTextures("", limit);
    }
    return hits.slice(0, limit);
  }

  private async resolvePaintedWorldsTexture(
    rawAssetId: string,
    _resolution: AssetResolution
  ): Promise<ResolvedAssetBundle> {
    const catalog = await this.getPaintedWorldsCatalog();
    let parsed = parsePaintedWorldsAssetId(rawAssetId);
    if (!parsed || !catalog[parsed.baseId]) {
      const hits = await this.searchPaintedWorldsTextures(rawAssetId.replace(/[_-]+/g, " "), 3);
      if (hits.length === 0) {
        throw new Error(`Painted Worlds texture "${rawAssetId}" not found.`);
      }
      parsed = parsePaintedWorldsAssetId(hits[0].id);
      if (!parsed || !catalog[parsed.baseId]) {
        throw new Error(`Painted Worlds catalog entry "${rawAssetId}" could not be resolved.`);
      }
    }

    const entry = catalog[parsed.baseId];
    const safeId = sanitizeSegment(parsed.canonicalId);
    const baseRelDir = `paintedworlds/texture/${safeId}/1k`;
    const manifestCachePath = resolveSafeCachePath(this.cacheRoot, `${baseRelDir}/_bundle.json`);

    if (fs.existsSync(manifestCachePath)) {
      const cached = JSON.parse(fs.readFileSync(manifestCachePath, "utf-8")) as ResolvedAssetBundle;
      const ok =
        cached.files.length > 0 &&
        cached.files.every((rel) => fs.existsSync(resolveSafeCachePath(this.cacheRoot, rel)));
      if (ok) return { ...cached, cached: true };
    }

    if (!entry.downloadUrl) {
      throw new Error(`Painted Worlds entry "${entry.id}" has no download URL.`);
    }
    if (entry.bytes > MAX_ASSET_FILE_BYTES) {
      throw new Error(`Painted Worlds archive "${entry.id}" exceeds ${MAX_ASSET_FILE_BYTES} byte safety cap.`);
    }

    assertAllowedUpstreamUrl(entry.downloadUrl);
    const zResp = await fetch(entry.downloadUrl, {
      headers: { "User-Agent": USER_AGENT },
      redirect: "follow",
      signal: AbortSignal.timeout(35_000),
    });
    if (!zResp.ok) {
      throw new Error(`Painted Worlds ZIP download failed (${zResp.status}) for "${entry.id}"`);
    }
    if (zResp.url) assertAllowedUpstreamUrl(zResp.url);

    const zipBuf = Buffer.from(await zResp.arrayBuffer());
    if (zipBuf.byteLength > MAX_ASSET_FILE_BYTES) {
      throw new Error(`Painted Worlds ZIP exceeds ${MAX_ASSET_FILE_BYTES} byte safety cap.`);
    }
    if (entry.sha256 && /^[0-9a-f]{64}$/.test(entry.sha256)) {
      const actualSha = crypto.createHash("sha256").update(zipBuf).digest("hex");
      if (actualSha !== entry.sha256) {
        throw new Error(`Painted Worlds SHA-256 mismatch for "${entry.id}" (expected ${entry.sha256}, got ${actualSha}).`);
      }
    }

    const entries = extractZipEntries(zipBuf);
    const prefix = parsed.useEffect ? `T_${entry.id}_Effect_` : `T_${entry.id}_`;
    const findSourcePng = (suffix: string): Buffer | null => {
      const target = `${prefix}${suffix}`.toLowerCase();
      const hit = entries.find(
        (e) =>
          e.name.toLowerCase().startsWith("sourceart/") &&
          path.posix.basename(e.name).toLowerCase() === target
      );
      return hit ? hit.data : null;
    };

    const baseColorBuf = findSourcePng("BaseColor.png");
    const normalDxBuf = findSourcePng("NormalDX.png");
    const ormBuf = findSourcePng("ORM.png");
    const heightBuf = findSourcePng("Height.png");

    if (!baseColorBuf && !normalDxBuf) {
      throw new Error(`Painted Worlds archive "${entry.id}" contained no SourceArt/${prefix}*.png maps.`);
    }

    const urls: ResolvedAssetBundle["urls"] = {};
    const files: string[] = [];
    let totalBytes = 0;

    const writeMap = (slot: keyof ResolvedAssetBundle["urls"], filename: string, data: Buffer) => {
      const relPath = `${baseRelDir}/${filename}`;
      const dest = resolveSafeCachePath(this.cacheRoot, relPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, dest);
      files.push(relPath);
      totalBytes += data.byteLength;
      urls[slot] = this.toPublicFileUrl(relPath);
    };

    if (baseColorBuf) {
      writeMap("diffuse", "diffuse.png", baseColorBuf);
    }
    if (normalDxBuf) {
      writeMap("normal", "normal.png", convertNormalDxPngToGl(normalDxBuf));
    }
    if (ormBuf) {
      const split = splitOrmPngToGrayscaleMaps(ormBuf);
      if (split) {
        writeMap("ao", "ao.png", split.ao);
        writeMap("roughness", "roughness.png", split.roughness);
        writeMap("metalness", "metalness.png", split.metalness);
      } else {
        // Fallback: preserve packed ORM (R=AO, G=Roughness, B=Metallic)
        writeMap("orm" as keyof ResolvedAssetBundle["urls"], "orm.png", ormBuf);
        const ormUrl = this.toPublicFileUrl(`${baseRelDir}/orm.png`);
        urls.ao = ormUrl;
        urls.roughness = ormUrl;
        urls.metalness = ormUrl;
        delete (urls as Record<string, string | undefined>).orm;
      }
    }
    if (heightBuf) {
      writeMap("displacement", "displacement.png", heightBuf);
    }

    const displayName = parsed.useEffect && entry.effect ? `${entry.name} (${entry.effect})` : entry.name;
    const bundle: ResolvedAssetBundle = {
      id: parsed.canonicalId,
      provider: "paintedworlds",
      kind: "texture",
      name: displayName,
      resolution: "1k",
      license: "Apache-2.0",
      attribution: "Painted Worlds by KennethFal (Apache-2.0)",
      cached: false,
      resolvedAt: new Date().toISOString(),
      urls,
      files,
      totalBytes,
    };

    fs.mkdirSync(path.dirname(manifestCachePath), { recursive: true });
    const tmpManifest = `${manifestCachePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpManifest, JSON.stringify(bundle, null, 2), "utf-8");
    fs.renameSync(tmpManifest, manifestCachePath);
    return bundle;
  }

  private async searchWikimediaImages(query: string, limit: number): Promise<AssetSearchHit[]> {
    const cacheKey = `${query.trim().toLowerCase()}:${limit}`;
    const mem = this.wikimediaQueryCache.get(cacheKey);
    if (mem && Date.now() - mem.fetchedAt < 60 * 60 * 1000) {
      return mem.hits;
    }

    const wantsVector = /\b(svg|vector|diagram|schematic|blueprint|icon|silhouette|logo|symbol)\b/i.test(query);
    const fileFilter = wantsVector ? "filetype:drawing|bitmap" : "filetype:bitmap";
    const url =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6` +
      `&gsrsearch=${encodeURIComponent(`${query} ${fileFilter}`)}` +
      `&gsrlimit=${encodeURIComponent(String(Math.min(12, limit * 2)))}` +
      `&prop=imageinfo&iiprop=url|mime|size|extmetadata&iiurlwidth=1280&format=json`;
    assertAllowedUpstreamUrl(url);
    const resp = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!resp.ok) {
      throw new Error(`Wikimedia Commons search failed (${resp.status})`);
    }
    const data = (await resp.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            pageid?: number;
            title?: string;
            index?: number;
            imageinfo?: Array<{
              url?: string;
              thumburl?: string;
              mime?: string;
              width?: number;
              height?: number;
              extmetadata?: {
                LicenseShortName?: { value?: string };
                Artist?: { value?: string };
                ImageDescription?: { value?: string };
              };
            }>;
          }
        >;
      };
    };

    const pages = Object.values(data.query?.pages ?? {}).sort(
      (a, b) => (a.index ?? 999) - (b.index ?? 999)
    );
    const out: AssetSearchHit[] = [];
    for (const p of pages) {
      const info = p.imageinfo?.[0];
      if (!info) continue;
      const mime = (info.mime ?? "").toLowerCase();
      if (!mime.startsWith("image/") || mime.includes("tiff") || mime.includes("djvu")) continue;
      const isSvg = mime.includes("svg");
      // Preserve real scalable SVG source URLs (while using 1280px thumburl for large bitmaps)
      const imgUrl = isSvg ? (info.url || info.thumburl) : (info.thumburl || info.url);
      const previewUrl = info.thumburl || info.url;
      if (!imgUrl) continue;
      const title = (p.title ?? "File:Image").replace(/^File:/i, "");
      const license = info.extmetadata?.LicenseShortName?.value ?? "CC / Public Domain";
      const rawArtist = (info.extmetadata?.Artist?.value ?? "Wikimedia Commons").replace(/<[^>]+>/g, "").trim();
      const rawDesc = (info.extmetadata?.ImageDescription?.value ?? title).replace(/<[^>]+>/g, "").trim().slice(0, 220);
      out.push({
        id: imgUrl, // exact verified Wikimedia URL serves as stable ID for resolve()
        provider: "wikimedia",
        kind: "image",
        name: title.replace(/\.[^.]+$/, ""),
        description: rawDesc,
        tags: tokenizeQuery(title),
        categories: isSvg ? ["wikimedia-commons", "svg"] : ["wikimedia-commons"],
        license,
        attribution: `${rawArtist.slice(0, 80)} (${license})`,
        thumbnailUrl: previewUrl,
        score: Math.max(1, (isSvg && wantsVector ? 115 : 100) - (p.index ?? 0) * 5),
      });
      if (out.length >= limit) break;
    }
    this.wikimediaQueryCache.set(cacheKey, { fetchedAt: Date.now(), hits: out });
    return out;
  }

  async resolve(opts: {
    query?: string;
    id?: string;
    kind: AssetKind;
    resolution?: AssetResolution;
    provider?: AssetProviderId | "auto";
    maxPolycount?: number;
  }): Promise<ResolvedAssetBundle> {
    const kind: AssetKind = opts.kind ?? "texture";
    const resolution: AssetResolution = opts.resolution === "2k" ? "2k" : "1k";

    if (kind === "image") {
      return this.resolveWikimediaImage(opts.id, opts.query);
    }

    if (kind === "motion" || opts.provider === "cmu-mocap") {
      return this.resolveCmuMotion(opts.id, opts.query);
    }

    if (kind === "model" && opts.provider === "smithsonian") {
      return this.resolveSmithsonianModel(opts.id, opts.query);
    }

    if (
      kind === "model" &&
      (opts.provider === "objaverse" ||
        ((!opts.provider || opts.provider === "auto") && /^[a-f0-9]{32}$/i.test((opts.id ?? "").trim())))
    ) {
      return this.resolveObjaverseModel(opts.id, opts.query, { maxPolycount: opts.maxPolycount });
    }

    if (kind === "texture" && opts.provider === "ambientcg") {
      let acgId = (opts.id ?? "").trim();
      if (!acgId) {
        const q = (opts.query ?? "").trim();
        if (!q) throw new Error("Provide either 'id' or 'query' to resolve an AmbientCG texture.");
        const hits = await this.searchAmbientCgTextures(q, 3);
        if (hits.length === 0) throw new Error(`No AmbientCG textures matched "${q}".`);
        acgId = hits[0].id;
      }
      return this.resolveAmbientCgTexture(acgId, resolution);
    }

    const explicitPwId = kind === "texture" && opts.id ? parsePaintedWorldsAssetId(opts.id) : null;
    if (
      kind === "texture" &&
      (opts.provider === "paintedworlds" ||
        ((!opts.provider || opts.provider === "auto") && explicitPwId !== null))
    ) {
      let pwId = explicitPwId ? explicitPwId.canonicalId : (opts.id ?? "").trim();
      if (!pwId) {
        const q = (opts.query ?? "").trim();
        if (!q) throw new Error("Provide either 'id' or 'query' to resolve a Painted Worlds texture.");
        const hits = await this.searchPaintedWorldsTextures(q, 3);
        if (hits.length === 0) throw new Error(`No Painted Worlds textures matched "${q}".`);
        pwId = hits[0].id;
      }
      return this.resolvePaintedWorldsTexture(pwId, resolution);
    }

    // 1. Resolve exact Poly Haven asset ID (either explicit or top ranked search hit)
    let assetId = (opts.id ?? "").trim();
    let meta: AssetSearchHit | undefined;
    if (!assetId) {
      const q = (opts.query ?? "").trim();
      if (!q) throw new Error("Provide either 'id' or 'query' to resolve an asset.");
      const hits = await this.search(q, kind, 3, { maxPolycount: opts.maxPolycount, provider: opts.provider });
      if (hits.length === 0) {
        throw new Error(`No ${kind} assets matched "${q}".`);
      }
      meta = hits[0];
      if (meta.provider === "ambientcg" && kind === "texture") {
        return this.resolveAmbientCgTexture(meta.id, resolution);
      }
      if (meta.provider === "smithsonian" && kind === "model") {
        return this.resolveSmithsonianModel(meta.id, opts.query);
      }
      if (meta.provider === "objaverse" && kind === "model") {
        return this.resolveObjaverseModel(meta.id, opts.query, { maxPolycount: opts.maxPolycount });
      }
      if (meta.provider === "paintedworlds" && kind === "texture") {
        return this.resolvePaintedWorldsTexture(meta.id, resolution);
      }
      assetId = meta.id;
    } else {
      const typeKey = kind === "texture" ? "textures" : kind === "hdri" ? "hdris" : "models";
      const catalog = await this.getPolyHavenCatalog(typeKey);
      const entry = catalog[assetId];
      if (!entry) {
        // Treat unknown id gracefully as a search query so Savant never crashes on a guessed slug!
        const hits = await this.search(assetId.replace(/[_-]+/g, " "), kind, 3, { maxPolycount: opts.maxPolycount });
        if (hits.length === 0) throw new Error(`Poly Haven ${kind} asset "${assetId}" not found.`);
        meta = hits[0];
        if (meta.provider === "ambientcg" && kind === "texture") {
          return this.resolveAmbientCgTexture(meta.id, resolution);
        }
        if (meta.provider === "objaverse" && kind === "model") {
          return this.resolveObjaverseModel(meta.id, opts.query, { maxPolycount: opts.maxPolycount });
        }
        if (meta.provider === "smithsonian" && kind === "model") {
          return this.resolveSmithsonianModel(meta.id, opts.query);
        }
        if (meta.provider === "paintedworlds" && kind === "texture") {
          return this.resolvePaintedWorldsTexture(meta.id, resolution);
        }
        assetId = meta.id;
      } else {
        const authorNames = Object.keys(entry.authors ?? {}).join(", ");
        meta = {
          id: assetId,
          provider: "polyhaven",
          kind,
          name: entry.name ?? assetId,
          description: entry.description ?? "",
          tags: entry.tags ?? [],
          categories: entry.categories ?? [],
          license: "CC0 1.0",
          attribution: authorNames ? `Poly Haven (${authorNames}, CC0)` : "Poly Haven (CC0)",
          score: 100,
        };
      }
    }

    const safeId = sanitizeSegment(assetId);
    const manifestCachePath = resolveSafeCachePath(
      this.cacheRoot,
      `polyhaven/${kind}/${safeId}/${resolution}/_bundle.json`
    );
    if (fs.existsSync(manifestCachePath)) {
      const cachedBundle = JSON.parse(fs.readFileSync(manifestCachePath, "utf-8")) as ResolvedAssetBundle;
      // Verify every referenced file is still intact on disk
      const allPresent =
        cachedBundle.files.length > 0 &&
        cachedBundle.files.every((rel) => fs.existsSync(resolveSafeCachePath(this.cacheRoot, rel)));
      if (allPresent) {
        return { ...cachedBundle, cached: true };
      }
    }

    // 2. Fetch Poly Haven file manifest
    const filesUrl = `https://api.polyhaven.com/files/${encodeURIComponent(assetId)}`;
    assertAllowedUpstreamUrl(filesUrl);
    const fResp = await fetch(filesUrl, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!fResp.ok) {
      throw new Error(`Poly Haven files manifest failed (${fResp.status}) for "${assetId}"`);
    }
    const manifest = (await fResp.json()) as Record<string, any>;

    const baseRelDir = `polyhaven/${kind}/${safeId}/${resolution}`;
    const urls: ResolvedAssetBundle["urls"] = {};
    const files: string[] = [];
    let totalBytes = 0;
    let allFromCache = true;

    const fetchAndTrack = async (upstreamUrl: string, relFile: string) => {
      const dl = await this.downloadToCache(upstreamUrl, `${baseRelDir}/${relFile}`);
      files.push(dl.relPath);
      totalBytes += dl.bytes;
      if (!dl.fromCache) allFromCache = false;
      return this.toPublicFileUrl(dl.relPath);
    };

    if (kind === "texture") {
      const mapSpecs: Array<{
        outKey: "diffuse" | "normal" | "roughness" | "ao" | "displacement" | "metalness";
        candidates: string[];
      }> = [
        { outKey: "diffuse", candidates: ["Diffuse", "diffuse", "col", "Albedo"] },
        { outKey: "normal", candidates: ["nor_gl", "Normal", "nor_dx"] },
        { outKey: "roughness", candidates: ["Rough", "rough_ao", "Roughness"] },
        { outKey: "ao", candidates: ["AO", "ao"] },
        { outKey: "displacement", candidates: ["Displacement", "disp"] },
        { outKey: "metalness", candidates: ["Metal", "Metallic"] },
      ];

      await Promise.all(
        mapSpecs.map(async ({ outKey, candidates }) => {
          for (const key of candidates) {
            const picked = pickPolyHavenMapFile(manifest[key], resolution);
            if (picked) {
              urls[outKey] = await fetchAndTrack(picked.url, `${outKey}${picked.ext}`);
              break;
            }
          }
        })
      );

      if (!urls.diffuse && !urls.normal) {
        throw new Error(`Poly Haven texture "${assetId}" had no downloadable PBR maps.`);
      }
    } else if (kind === "hdri") {
      const hdriResOrder = resolution === "2k" ? ["2k", "1k", "4k"] : ["1k", "2k", "4k"];
      let pickedUrl: string | null = null;
      let pickedExt = ".hdr";
      for (const r of hdriResOrder) {
        const entry = manifest?.hdri?.[r]?.hdr;
        if (entry?.url) {
          pickedUrl = entry.url;
          pickedExt = ".hdr";
          break;
        }
      }
      if (!pickedUrl) {
        throw new Error(`Poly Haven HDRI "${assetId}" had no downloadable .hdr file.`);
      }
      urls.hdri = await fetchAndTrack(pickedUrl, `${safeId}_${resolution}${pickedExt}`);
    } else if (kind === "model") {
      const gltfResOrder = resolution === "2k" ? ["2k", "1k", "4k"] : ["1k", "2k", "4k"];
      let gltfEntry: { url?: string; include?: Record<string, { url?: string }> } | null = null;
      for (const r of gltfResOrder) {
        const cand = manifest?.gltf?.[r]?.gltf;
        if (cand?.url) {
          gltfEntry = cand;
          break;
        }
      }
      if (!gltfEntry?.url) {
        throw new Error(`Poly Haven model "${assetId}" had no downloadable .gltf bundle.`);
      }
      const gltfFilename = path.basename(new URL(gltfEntry.url).pathname) || `${safeId}.gltf`;
      const includeEntries = Object.entries(gltfEntry.include ?? {}).filter(
        ([rel, info]) => Boolean(rel) && typeof info?.url === "string"
      );

      // Download primary .gltf + every relative .bin / textures/*.jpg dependency side-by-side!
      const [mainUrl] = await Promise.all([
        fetchAndTrack(gltfEntry.url, gltfFilename),
        ...includeEntries.map(([rel, info]) => {
          const safeRel = rel
            .replace(/\\/g, "/")
            .replace(/^\/+/, "")
            .split("/")
            .filter((seg) => seg && seg !== "." && seg !== "..")
            .join("/");
          return fetchAndTrack(info.url!, safeRel);
        }),
      ]);
      urls.gltf = mainUrl;
    }

    const bundle: ResolvedAssetBundle = {
      id: assetId,
      provider: "polyhaven",
      kind,
      name: meta?.name ?? assetId,
      resolution,
      license: meta?.license ?? "CC0 1.0",
      attribution: meta?.attribution ?? "Poly Haven (CC0)",
      cached: allFromCache,
      resolvedAt: new Date().toISOString(),
      urls,
      files,
      totalBytes,
    };

    fs.mkdirSync(path.dirname(manifestCachePath), { recursive: true });
    const tmp = `${manifestCachePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(bundle, null, 2), "utf-8");
    fs.renameSync(tmp, manifestCachePath);
    return bundle;
  }

  private async resolveWikimediaImage(idOrUrl?: string, query?: string): Promise<ResolvedAssetBundle> {
    let targetUrl = (idOrUrl ?? "").trim();
    let hit: AssetSearchHit | undefined;
    if (!targetUrl.startsWith("https://")) {
      const q = (query || targetUrl).trim();
      if (!q) throw new Error("Provide either an image 'query' or verified Wikimedia URL 'id'.");
      const hits = await this.searchWikimediaImages(q, 3);
      if (hits.length === 0) throw new Error(`No Wikimedia Commons images matched "${q}".`);
      hit = hits[0];
      targetUrl = hit.id;
    }

    const parsed = assertAllowedUpstreamUrl(targetUrl);
    const hash = crypto.createHash("sha256").update(targetUrl).digest("hex").slice(0, 16);
    const extMatch = path.extname(parsed.pathname).toLowerCase();
    const ext = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg"].includes(extMatch) ? extMatch : ".jpg";
    const relPath = `wikimedia/image/${hash}${ext}`;
    const dl = await this.downloadToCache(targetUrl, relPath);

    const rawBase = hit?.name ?? path.basename(parsed.pathname);
    let cleanName = rawBase;
    try {
      cleanName = decodeURIComponent(rawBase);
    } catch {
      cleanName = rawBase;
    }
    cleanName = cleanName
      .replace(/^\d+px-/i, "")
      .replace(/\.[a-z0-9]{2,5}$/i, "")
      .replace(/[_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    return {
      id: hash,
      provider: "wikimedia",
      kind: "image",
      name: cleanName || rawBase,
      resolution: "1k",
      license: hit?.license ?? "CC / Public Domain",
      attribution: hit?.attribution ?? "Wikimedia Commons",
      cached: dl.fromCache,
      resolvedAt: new Date().toISOString(),
      urls: {
        image: this.toPublicFileUrl(dl.relPath),
      },
      files: [dl.relPath],
      totalBytes: dl.bytes,
    };
  }

  private async getCmuMocapCatalog(): Promise<CmuMotionCatalogEntry[]> {
    if (this.cmuCatalogCache && Date.now() - this.cmuCatalogCache.fetchedAt < CATALOG_TTL_MS) {
      return this.cmuCatalogCache.entries;
    }
    const diskPath = path.join(this.cacheRoot, "catalogs", "cmu_mocap_index.txt");
    if (fs.existsSync(diskPath)) {
      const stat = fs.statSync(diskPath);
      if (Date.now() - stat.mtimeMs < CATALOG_TTL_MS) {
        const entries = parseCmuMocapIndex(fs.readFileSync(diskPath, "utf-8"));
        this.cmuCatalogCache = { fetchedAt: stat.mtimeMs, entries };
        return entries;
      }
    }
    const url = "https://cdn.jsdelivr.net/gh/una-dinosauria/cmu-mocap@master/cmu-mocap-index-text.txt";
    assertAllowedUpstreamUrl(url);
    const resp = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "text/plain" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) {
      if (fs.existsSync(diskPath)) {
        const stale = parseCmuMocapIndex(fs.readFileSync(diskPath, "utf-8"));
        this.cmuCatalogCache = { fetchedAt: Date.now(), entries: stale };
        return stale;
      }
      throw new Error(`CMU MoCap index fetch failed (${resp.status})`);
    }
    const text = await resp.text();
    fs.mkdirSync(path.dirname(diskPath), { recursive: true });
    fs.writeFileSync(diskPath, text, "utf-8");
    const entries = parseCmuMocapIndex(text);
    this.cmuCatalogCache = { fetchedAt: Date.now(), entries };
    return entries;
  }

  private async searchCmuMotions(query: string, limit: number): Promise<AssetSearchHit[]> {
    const clean = query.trim().toLowerCase();
    const entries = await this.getCmuMocapCatalog();
    const aliasId = CMU_SEMANTIC_MOTION_SLOTS[clean.replace(/[\s-]+/g, "_")];
    const tokens = tokenizeQuery(clean);
    const scored: AssetSearchHit[] = [];

    for (const e of entries) {
      let score = 0;
      if (aliasId && e.id === aliasId) score += 200;
      if (e.id === clean) score += 220;
      const descLow = e.description.toLowerCase();
      const subjLow = e.subjectSummary.toLowerCase();
      let matched = 0;
      for (const tok of tokens) {
        if (descLow.includes(tok)) {
          score += 24;
          matched++;
        } else if (subjLow.includes(tok)) {
          score += 12;
          matched++;
        }
      }
      if (tokens.length > 1 && matched === tokens.length) score += 20;
      if (score <= 0 && clean) continue;
      scored.push({
        id: e.id,
        provider: "cmu-mocap",
        kind: "motion",
        name: `${e.id}: ${e.description}`,
        description: e.subjectSummary ? `${e.description} (${e.subjectSummary})` : e.description,
        tags: tokenizeQuery(`${e.description} ${e.subjectSummary}`),
        categories: ["mocap", "bvh", `subject-${e.subject}`],
        license: "Public Research / Free Use (CMU Graphics Lab)",
        attribution: "CMU Graphics Lab Motion Capture Database (BVH via cgspeed/una-dinosauria)",
        score: score || 10,
      });
    }

    scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return scored.slice(0, limit);
  }

  private async resolveCmuMotion(idOrSlot?: string, query?: string): Promise<ResolvedAssetBundle> {
    const rawKey = (idOrSlot || query || "walk").trim().toLowerCase();
    const normalizedSlot = rawKey.replace(/[\s-]+/g, "_");
    let clipId = CMU_SEMANTIC_MOTION_SLOTS[normalizedSlot] ?? "";

    if (!clipId && /^\d{2,3}_\d{2}$/.test(rawKey)) {
      clipId = rawKey;
    }
    let metaName = clipId;
    if (!clipId) {
      const hits = await this.searchCmuMotions(query || rawKey, 3);
      if (hits.length === 0) {
        clipId = CMU_SEMANTIC_MOTION_SLOTS.walk;
      } else {
        clipId = hits[0].id;
        metaName = hits[0].name;
      }
    }

    const parts = clipId.split("_");
    const subjectDir = parts[0].padStart(3, "0");
    const safeFile = `${sanitizeSegment(clipId)}.bvh`;
    const relPath = `cmu-mocap/${subjectDir}/${safeFile}`;
    const url = `https://cdn.jsdelivr.net/gh/una-dinosauria/cmu-mocap@master/data/${subjectDir}/${safeFile}`;
    const dl = await this.downloadToCache(url, relPath);

    return {
      id: clipId,
      provider: "cmu-mocap",
      kind: "motion",
      name: metaName || `CMU ${clipId}`,
      resolution: "1k",
      license: "Public Research / Free Use (CMU Graphics Lab)",
      attribution: "CMU Graphics Lab Motion Capture Database",
      cached: dl.fromCache,
      resolvedAt: new Date().toISOString(),
      urls: {
        bvh: this.toPublicFileUrl(dl.relPath),
      },
      files: [dl.relPath],
      totalBytes: dl.bytes,
    };
  }

  /**
   * Fetch and locally cache MakeHuman MPFB2 CC0 1.0 parametric human base data
   * (`base.obj`, `rig.game_engine.json`, `weights.game_engine.json`, `basemesh_vertex_groups.json`)
   * plus requested `.target.gz` morph deltas (gunzipped cleanly in Node to plain text `.target`).
   * Zero custom hosting: pulls directly from `cdn.jsdelivr.net/gh/makehumancommunity/mpfb2@master/`.
   */
  async resolveMakeHumanBundle(targetRelPaths: string[] = []): Promise<CharacterBaseBundle> {
    const baseCdn = "https://cdn.jsdelivr.net/gh/makehumancommunity/mpfb2@master/src/mpfb/data";
    const coreSpecs = [
      { key: "baseObj" as const, upstream: `${baseCdn}/3dobjs/base.obj`, rel: "makehuman/base.obj" },
      { key: "rig" as const, upstream: `${baseCdn}/rigs/standard/rig.game_engine.json`, rel: "makehuman/rig.game_engine.json" },
      { key: "weights" as const, upstream: `${baseCdn}/rigs/standard/weights.game_engine.json`, rel: "makehuman/weights.game_engine.json" },
      { key: "vertexGroups" as const, upstream: `${baseCdn}/mesh_metadata/basemesh_vertex_groups.json`, rel: "makehuman/basemesh_vertex_groups.json" },
    ];

    const coreResults = await Promise.all(
      coreSpecs.map(async (spec) => {
        const dl = await this.downloadToCache(spec.upstream, spec.rel);
        return { key: spec.key, url: this.toPublicFileUrl(dl.relPath), fromCache: dl.fromCache };
      })
    );

    const urls = {
      baseObj: "",
      rig: "",
      weights: "",
      vertexGroups: "",
      targets: {} as Record<string, string>,
    };
    let allCached = true;
    for (const r of coreResults) {
      urls[r.key] = r.url;
      if (!r.fromCache) allCached = false;
    }

    const errors: Record<string, string> = {};
    const cleanTargets = Array.from(
      new Set(
        targetRelPaths
          .map((t) => String(t || "").trim().replace(/^\/+/, ""))
          .filter((t) => /^[a-z0-9/_-]+\.target(?:\.gz)?$/i.test(t) && !t.includes(".."))
      )
    ).slice(0, 32);

    const rawFallbackCdn = "https://raw.githubusercontent.com/makehumancommunity/mpfb2/master/src/mpfb/data";
    const fetchOneTarget = async (rawRel: string): Promise<void> => {
      const gzRel = rawRel.endsWith(".gz") ? rawRel : `${rawRel}.gz`;
      const plainRel = gzRel.replace(/\.gz$/i, "");
      const cacheRel = `makehuman/targets/${plainRel}`;
      const cacheAbs = resolveSafeCachePath(this.cacheRoot, cacheRel);

      if (fs.existsSync(cacheAbs) && fs.statSync(cacheAbs).size > 0) {
        urls.targets[plainRel] = this.toPublicFileUrl(cacheRel);
        return;
      }

      allCached = false;
      const candidates = [`${baseCdn}/targets/${gzRel}`, `${rawFallbackCdn}/targets/${gzRel}`];
      let lastErr = "fetch failed";
      for (const upstreamUrl of candidates) {
        try {
          assertAllowedUpstreamUrl(upstreamUrl);
          const resp = await fetch(upstreamUrl, {
            headers: { "User-Agent": USER_AGENT },
            redirect: "follow",
            signal: AbortSignal.timeout(15_000),
          });
          if (!resp.ok) {
            lastErr = `HTTP ${resp.status}`;
            continue;
          }
          if (resp.url) assertAllowedUpstreamUrl(resp.url);
          const rawBuf = Buffer.from(await resp.arrayBuffer());
          const plainBuf =
            rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b
              ? zlib.gunzipSync(rawBuf)
              : rawBuf;
          fs.mkdirSync(path.dirname(cacheAbs), { recursive: true });
          const tmp = `${cacheAbs}.${process.pid}.tmp`;
          fs.writeFileSync(tmp, plainBuf);
          fs.renameSync(tmp, cacheAbs);
          urls.targets[plainRel] = this.toPublicFileUrl(cacheRel);
          return;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
      errors[plainRel] = lastErr;
    };

    // Pace target fetches at concurrency=4 to avoid CDN burst 403/429 throttling
    const queue = [...cleanTargets];
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length > 0) {
        const next = queue.shift();
        if (next) await fetchOneTarget(next);
      }
    });
    await Promise.all(workers);

    return {
      provider: "makehuman",
      license: "CC0 1.0 Public Domain",
      cached: allCached,
      resolvedAt: new Date().toISOString(),
      urls,
      errors,
    };
  }

  /**
   * Fetch and locally cache the MakeHuman Community CC0 catalog (`files.makehumancommunity.org/sites/default/files/assets.json`)
   * filtered strictly to SFW CC0 1.0 clothes, hair, shoes, and UV-mapped human skins.
   */
  private async getMakeHumanCommunityCatalog(): Promise<{
    entries: MakeHumanCommunityAssetEntry[];
    byId: Map<string, MakeHumanCommunityAssetEntry>;
  }> {
    const now = Date.now();
    if (this.mhCommunityCatalogCache && now - this.mhCommunityCatalogCache.fetchedAt < 24 * 60 * 60_000) {
      return {
        entries: this.mhCommunityCatalogCache.entries,
        byId: this.mhCommunityCatalogCache.byId,
      };
    }

    const diskPath = resolveSafeCachePath(this.cacheRoot, "makehuman-community/catalog.json");
    let rawDict: Record<string, any> | null = null;
    if (fs.existsSync(diskPath)) {
      try {
        const stat = fs.statSync(diskPath);
        if (now - stat.mtimeMs < 7 * 24 * 60 * 60_000) {
          rawDict = JSON.parse(fs.readFileSync(diskPath, "utf-8"));
        }
      } catch {
        rawDict = null;
      }
    }

    if (!rawDict) {
      const catalogUrls = [
        "https://files.makehumancommunity.org/sites/default/files/assets.json",
        "https://www.makehumancommunity.org/sites/default/files/assets.json",
      ];
      let lastErr = "MakeHuman Community catalog fetch failed";
      for (const u of catalogUrls) {
        try {
          assertAllowedUpstreamUrl(u);
          const resp = await fetch(u, {
            headers: { "User-Agent": USER_AGENT },
            signal: AbortSignal.timeout(20_000),
          });
          if (!resp.ok) {
            lastErr = `HTTP ${resp.status}`;
            continue;
          }
          const txt = await resp.text();
          rawDict = JSON.parse(txt);
          fs.mkdirSync(path.dirname(diskPath), { recursive: true });
          const tmp = `${diskPath}.${process.pid}.tmp`;
          fs.writeFileSync(tmp, txt, "utf-8");
          fs.renameSync(tmp, diskPath);
          break;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
      if (!rawDict) {
        if (fs.existsSync(diskPath)) {
          rawDict = JSON.parse(fs.readFileSync(diskPath, "utf-8"));
        } else {
          throw new Error(lastErr);
        }
      }
    }

    const entries: MakeHumanCommunityAssetEntry[] = [];
    const byId = new Map<string, MakeHumanCommunityAssetEntry>();
    for (const [id, v] of Object.entries(rawDict ?? {})) {
      if (!v || typeof v !== "object") continue;
      if (!isMakeHumanCommunityAssetSfw(v)) continue;
      const filesRaw = (v.files && typeof v.files === "object" ? v.files : {}) as Record<string, unknown>;
      const files: Record<string, string> = {};
      for (const [fk, fv] of Object.entries(filesRaw)) {
        if (typeof fv === "string" && fv.trim()) {
          // Upgrade legacy http://files.makehumancommunity.org URLs to strict https://
          files[fk] = fv.trim().replace(/^http:\/\/(files|www|static)\.makehumancommunity\.org\//i, "https://$1.makehumancommunity.org/");
        }
      }
      const entry: MakeHumanCommunityAssetEntry = {
        id: String(id),
        title: String(v.title ?? id).trim(),
        type: String(v.type ?? "clothes").toLowerCase() as MakeHumanCommunityAssetEntry["type"],
        category: String(v.category ?? "").trim(),
        description: String(v.description ?? "").trim(),
        author: String(v.username ?? "MakeHuman Community").trim(),
        license: "CC0 1.0",
        files,
      };
      entries.push(entry);
      byId.set(entry.id, entry);
    }

    this.mhCommunityCatalogCache = { fetchedAt: now, entries, byId };
    return { entries, byId };
  }

  /**
   * Search SFW CC0 MakeHuman Community assets (real artist-modeled `.mhclo`/`.obj` clothes, hair,
   * footwear, and photographed UV-mapped human skin diffuse textures).
   */
  async searchMakeHumanCommunityAssets(
    query: string,
    filter?: { type?: "clothes" | "skin" | "hair" | "shoes" | "any"; limit?: number }
  ): Promise<MakeHumanCommunityAssetHit[]> {
    const { entries } = await this.getMakeHumanCommunityCatalog();
    const tokens = tokenizeQuery(query);
    const kindFilter = filter?.type ?? "any";
    const limit = Math.max(1, Math.min(25, Math.round(filter?.limit ?? 8)));
    const scored: MakeHumanCommunityAssetHit[] = [];

    for (const e of entries) {
      const hasMhclo = Boolean(e.files.mhclo);
      const hasObj = Boolean(e.files.obj);
      const hasDiffuse = Boolean(e.files.diffuse);
      const catLow = e.category.toLowerCase();

      if (kindFilter === "skin") {
        if (e.type !== "skin" || !hasDiffuse) continue;
      } else if (kindFilter === "hair") {
        if (e.type !== "clothes" || !hasMhclo || !hasObj || !catLow.includes("hair")) continue;
      } else if (kindFilter === "shoes") {
        if (e.type !== "clothes" || !hasMhclo || !hasObj || !/shoe|boot|sock|sandal/.test(catLow)) continue;
      } else if (kindFilter === "clothes") {
        if (e.type !== "clothes" || !hasMhclo || !hasObj) continue;
      }

      const titleLow = e.title.toLowerCase();
      const descLow = e.description.toLowerCase();
      let score = 0;
      if (tokens.length === 0) {
        score = hasDiffuse ? 25 : 15;
      } else {
        for (const tok of tokens) {
          if (titleLow.includes(tok)) score += 32;
          else if (catLow.includes(tok)) score += 18;
          else if (descLow.includes(tok)) score += 8;
        }
      }
      if (score <= 0) continue;
      // Prefer assets with real diffuse/normal textures and avoid entries explicitly labelled "crude"
      if (hasDiffuse) score += 10;
      if (e.files.normals || e.files.bump) score += 6;
      if (/\bcrude\b|\btest\b|\bannotated\b|\bxray\b|\bhulk\b|\bork\b/i.test(titleLow)) score -= 18;

      scored.push({
        id: e.id,
        title: e.title,
        type: e.type,
        category: e.category,
        author: e.author,
        license: e.license,
        hasMhclo,
        hasObj,
        hasDiffuse,
        score,
      });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit);
  }

  /**
   * Download & locally cache a specific SFW CC0 MakeHuman Community asset (`.obj`, `.mhclo`,
   * `.mhmat`, `diffuse`, `normals`) returning BOTH local disk paths (for pure-Node GLB baking)
   * and zero-CORS same-origin `/api/tornus/assets/files/...` URLs (for browser Mode 1).
   */
  async resolveMakeHumanCommunityAsset(assetId: string): Promise<ResolvedMakeHumanCommunityAsset> {
    const cleanId = String(assetId || "").trim();
    if (!/^[0-9]{1,8}$/.test(cleanId)) {
      throw new Error(`Invalid MakeHuman Community asset ID "${assetId}".`);
    }
    const { byId } = await this.getMakeHumanCommunityCatalog();
    const entry = byId.get(cleanId);
    if (!entry) {
      throw new Error(`SFW CC0 MakeHuman Community asset "${cleanId}" not found.`);
    }

    const keysToFetch: Array<keyof ResolvedMakeHumanCommunityAsset["urls"]> = [
      "obj",
      "mhclo",
      "mhmat",
      "diffuse",
      "normals",
    ];
    const diskPaths: ResolvedMakeHumanCommunityAsset["diskPaths"] = {};
    const urls: ResolvedMakeHumanCommunityAsset["urls"] = {};
    const errors: Record<string, string> = {};
    let allCached = true;

    await Promise.all(
      keysToFetch.map(async (k) => {
        const rawUrl = entry.files[k];
        if (!rawUrl) return;
        const extMatch = /\.([a-z0-9]{2,6})(?:\?|$)/i.exec(rawUrl);
        const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : k === "diffuse" || k === "normals" ? ".png" : `.${k}`;
        const rel = `makehuman-community/${cleanId}/${k}${ext}`;
        try {
          const dl = await this.downloadToCache(rawUrl, rel);
          if (!dl.fromCache) allCached = false;
          diskPaths[k] = resolveSafeCachePath(this.cacheRoot, dl.relPath);
          urls[k] = this.toPublicFileUrl(dl.relPath);
        } catch (err) {
          errors[k] = err instanceof Error ? err.message : String(err);
        }
      })
    );

    return {
      id: entry.id,
      title: entry.title,
      type: entry.type,
      category: entry.category,
      license: "CC0 1.0 Public Domain",
      attribution: `MakeHuman Community — ${entry.title} by ${entry.author} (CC0)`,
      cached: allCached,
      diskPaths,
      urls,
      errors,
    };
  }

  /**
   * Search Smithsonian Open Access 3D CC0 museum-scanned `.glb` models (`3d-api.si.edu`, zero auth).
   */
  private async searchSmithsonianModels(query: string, limit: number): Promise<AssetSearchHit[]> {
    const clean = query.trim().slice(0, 100);
    if (!clean) return [];
    const cacheKey = `${clean.toLowerCase()}::${limit}`;
    const cached = this.smithsonianQueryCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < 30 * 60_000) {
      return cached.hits.slice(0, limit);
    }

    const searchUrl = `https://3d-api.si.edu/api/v1.0/content/file/search?q=${encodeURIComponent(clean)}&file_type=glb&rows=${Math.min(24, limit * 4)}`;
    assertAllowedUpstreamUrl(searchUrl);
    const resp = await fetch(searchUrl, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(12_000),
    });
    if (!resp.ok) {
      throw new Error(`Smithsonian 3D API search failed (${resp.status})`);
    }
    const json = (await resp.json()) as {
      rows?: Array<{
        title?: string;
        content?: {
          uri?: string;
          quality?: string;
          draco_compressed?: boolean;
          model_url?: string;
        };
      }>;
    };

    const tokens = tokenizeQuery(clean);
    const qualityRank: Record<string, number> = { Low: 4, Medium: 3, Thumb: 2, AR: 1, High: 0 };
    const byPkg = new Map<string, { title: string; glbUrl: string; qScore: number; draco: boolean }>();

    for (const row of json.rows ?? []) {
      const c = row.content;
      if (!c?.uri || !c.uri.startsWith("https://3d-api.si.edu/")) continue;
      const pkgKey = (c.model_url || c.uri).replace(/[^a-zA-Z0-9_-]+/g, "_").slice(-40);
      const qScore = qualityRank[String(c.quality ?? "")] ?? 1;
      const draco = Boolean(c.draco_compressed);
      const prev = byPkg.get(pkgKey);
      // Prefer uncompressed glTF first, then Web3D Low/Medium (~1-8 MB) over 4K High
      if (!prev || (!draco && prev.draco) || (draco === prev.draco && qScore > prev.qScore)) {
        byPkg.set(pkgKey, { title: String(row.title ?? pkgKey).trim(), glbUrl: c.uri, qScore, draco });
      }
    }

    const out: Array<AssetSearchHit & { glbUrl: string }> = [];
    for (const [pkgId, info] of byPkg.entries()) {
      const titleLow = info.title.toLowerCase();
      let score = 20;
      for (const tok of tokens) {
        if (titleLow.includes(tok)) score += 26;
      }
      if (!info.draco) score += 8;
      this.smithsonianUrlById.set(pkgId, { title: info.title, glbUrl: info.glbUrl });
      out.push({
        id: pkgId,
        provider: "smithsonian",
        kind: "model",
        name: info.title,
        description: `Smithsonian Open Access 3D scan (${info.draco ? "Draco GLB" : "standard GLB"})`,
        tags: [...tokenizeQuery(info.title), "smithsonian", "museum", "historical"],
        categories: ["historical", "museum", "3d-scan"],
        license: "CC0 1.0 Public Domain",
        attribution: `Smithsonian Open Access 3D — ${info.title} (CC0)`,
        score,
        glbUrl: info.glbUrl,
      });
    }

    out.sort((a, b) => b.score - a.score);
    this.smithsonianQueryCache.set(cacheKey, { fetchedAt: Date.now(), hits: out });
    return out.slice(0, limit);
  }

  private async resolveSmithsonianModel(id?: string, query?: string): Promise<ResolvedAssetBundle> {
    let pkgId = (id ?? "").trim();
    let info = pkgId ? this.smithsonianUrlById.get(pkgId) : undefined;
    if (!info) {
      const q = (query ?? pkgId).trim();
      if (!q) throw new Error("Provide 'id' or 'query' to resolve a Smithsonian 3D model.");
      const hits = await this.searchSmithsonianModels(q, 5);
      if (hits.length === 0) throw new Error(`No Smithsonian 3D GLB models matched "${q}".`);
      pkgId = hits[0].id;
      info = this.smithsonianUrlById.get(pkgId);
    }
    if (!info) throw new Error(`Smithsonian 3D package "${pkgId}" could not be resolved.`);

    const safeId = pkgId.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 48);
    const dl = await this.downloadToCache(info.glbUrl, `smithsonian/${safeId}/model.glb`);
    const absPath = resolveSafeCachePath(this.cacheRoot, dl.relPath);
    const buf = fs.readFileSync(absPath);
    if (buf.byteLength < 12 || buf.readUInt32LE(0) !== 0x46546c67) {
      fs.unlinkSync(absPath);
      throw new Error(`Downloaded Smithsonian asset "${info.title}" is not a valid binary glTF 2.0 (.glb).`);
    }

    return {
      id: safeId,
      provider: "smithsonian",
      kind: "model",
      name: info.title,
      resolution: "1k",
      license: "CC0 1.0 Public Domain",
      attribution: `Smithsonian Open Access 3D — ${info.title} (CC0)`,
      cached: dl.fromCache,
      resolvedAt: new Date().toISOString(),
      urls: { gltf: this.toPublicFileUrl(dl.relPath) },
      files: [dl.relPath],
      totalBytes: dl.bytes,
    };
  }

  /**
   * Load and memory-cache the Allen Institute for AI Objaverse 1.0 UID -> GLB path index
   * (`huggingface.co/datasets/allenai/objaverse/resolve/main/object-paths.json.gz`, 798,759 CC `.glb` models, zero API key!).
   */
  private async getObjaverseIndex(): Promise<Record<string, string>> {
    if (this.objaversePathIndex) return this.objaversePathIndex;
    if (this.objaverseIndexLoadPromise) return this.objaverseIndexLoadPromise;

    this.objaverseIndexLoadPromise = (async () => {
      const diskPath = resolveSafeCachePath(this.cacheRoot, "objaverse/object-paths.json.gz");
      if (!fs.existsSync(diskPath) || fs.statSync(diskPath).size < 1024) {
        const indexUrl = "https://huggingface.co/datasets/allenai/objaverse/resolve/main/object-paths.json.gz";
        assertAllowedUpstreamUrl(indexUrl);
        const resp = await fetch(indexUrl, {
          headers: { "User-Agent": USER_AGENT },
          redirect: "follow",
          signal: AbortSignal.timeout(45_000),
        });
        if (!resp.ok) {
          throw new Error(`Objaverse index fetch failed (${resp.status})`);
        }
        if (resp.url) assertAllowedUpstreamUrl(resp.url);
        const gzBuf = Buffer.from(await resp.arrayBuffer());
        if (gzBuf.byteLength > MAX_ASSET_FILE_BYTES) {
          throw new Error(`Objaverse index exceeds ${MAX_ASSET_FILE_BYTES} byte safety cap.`);
        }
        fs.mkdirSync(path.dirname(diskPath), { recursive: true });
        const tmp = `${diskPath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, gzBuf);
        fs.renameSync(tmp, diskPath);
      }

      const rawGz = fs.readFileSync(diskPath);
      const rawJson =
        rawGz.length >= 2 && rawGz[0] === 0x1f && rawGz[1] === 0x8b
          ? zlib.gunzipSync(rawGz).toString("utf-8")
          : rawGz.toString("utf-8");
      const parsed = JSON.parse(rawJson) as Record<string, string>;
      this.objaversePathIndex = parsed;
      return parsed;
    })();

    try {
      return await this.objaverseIndexLoadPromise;
    } catch (err) {
      this.objaverseIndexLoadPromise = null;
      throw err;
    }
  }

  /**
   * Search Objaverse's 798,759 open Creative Commons artist `.glb` models with ZERO API keys:
   * queries Sketchfab's open public `/v3/search` metadata index and intersects results against
   * the local/HuggingFace `allenai/objaverse` `.glb` archive!
   */
  private async searchObjaverseModels(
    query: string,
    limit: number,
    opts?: { maxPolycount?: number }
  ): Promise<AssetSearchHit[]> {
    const clean = query.trim().slice(0, 100);
    if (!clean) return [];
    const maxPoly =
      typeof opts?.maxPolycount === "number" && opts.maxPolycount > 0 ? opts.maxPolycount : 120_000;
    const cacheKey = `${clean.toLowerCase()}::${limit}::${maxPoly}`;
    const cached = this.objaverseQueryCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < 30 * 60_000) {
      return cached.hits.slice(0, limit);
    }

    const [index, resp] = await Promise.all([
      this.getObjaverseIndex(),
      (async () => {
        const searchUrl =
          `https://api.sketchfab.com/v3/search?type=models&downloadable=true&licenses=cc0,by,by-sa,by-nc` +
          `&q=${encodeURIComponent(clean)}&count=24`;
        assertAllowedUpstreamUrl(searchUrl);
        return fetch(searchUrl, {
          headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
          signal: AbortSignal.timeout(12_000),
        });
      })(),
    ]);

    if (!resp.ok) {
      throw new Error(`Objaverse metadata search failed (${resp.status})`);
    }
    const json = (await resp.json()) as {
      results?: Array<{
        uid?: string;
        name?: string;
        description?: string;
        faceCount?: number;
        vertexCount?: number;
        isAgeRestricted?: boolean;
        likeCount?: number;
        viewCount?: number;
        license?: { label?: string; slug?: string };
        user?: { displayName?: string; username?: string };
        tags?: Array<{ name?: string; slug?: string }>;
        categories?: Array<{ name?: string; slug?: string }>;
        thumbnails?: { images?: Array<{ url?: string; width?: number }> };
      }>;
    };

    const tokens = tokenizeQuery(clean);
    const wantsPackOrScene = /\b(pack|set|collection|scene|diorama|kit|statue|bust|sculpture|character|full)\b/i.test(clean);
    const hits: AssetSearchHit[] = [];

    for (const [rankIdx, item] of (json.results ?? []).entries()) {
      const uid = String(item.uid ?? "").trim().toLowerCase();
      if (!/^[a-f0-9]{32}$/.test(uid)) continue;
      if (!index[uid]) continue; // Must exist in open HuggingFace Objaverse `.glb` archive!
      if (item.isAgeRestricted) continue;

      const name = String(item.name ?? uid).trim();
      const desc = String(item.description ?? "").trim().slice(0, 220);
      const tags = (item.tags ?? []).map((t) => String(t.name ?? t.slug ?? "").trim()).filter(Boolean);
      const categories = (item.categories ?? []).map((c) => String(c.name ?? c.slug ?? "").trim()).filter(Boolean);
      const hay = `${name} ${tags.join(" ")} ${categories.join(" ")} ${desc}`;
      if (MH_NSFW_DENY_RE.test(hay)) continue;

      const faces = typeof item.faceCount === "number" ? item.faceCount : undefined;
      if (faces !== undefined && (faces > maxPoly || (faces > 0 && faces < 60))) continue;

      const nameLow = name.toLowerCase();
      const tagsLow = tags.map((t) => t.toLowerCase());
      const nameWords = new Set(nameLow.replace(/[^a-z0-9]+/g, " ").split(/\s+/).filter(Boolean));

      let score = Math.max(12, 34 - rankIdx * 1.0);
      let matchedTokens = 0;
      for (const tok of tokens) {
        if (nameWords.has(tok) || (tok.endsWith("s") && nameWords.has(tok.slice(0, -1)))) {
          score += 24;
          matchedTokens++;
        } else if (nameLow.includes(tok)) {
          score += 15;
          matchedTokens++;
        } else if (tagsLow.some((t) => t.includes(tok))) {
          score += 10;
          matchedTokens++;
        }
      }
      if (tokens.length > 1 && matchedTokens === tokens.length) {
        score += 18;
      }

      // Prefer real-time crisp hero polycounts (1k..35k faces) and open CC0/CC-BY licenses
      if (faces !== undefined) {
        if (faces >= 1_000 && faces <= 35_000) score += 10;
        else if (faces > 60_000) score -= 8;
      }
      const licSlug = String(item.license?.slug ?? "").toLowerCase();
      const licLabel = String(item.license?.label ?? "CC-BY 4.0").trim();
      if (licSlug === "cc0" || licLabel.toLowerCase().includes("cc0")) score += 8;
      else if (licSlug === "by") score += 4;

      if (
        !wantsPackOrScene &&
        /\b(packs?|sets?|collections?|diorama|scene|kit|bundle|assortment|swords|weapons|rifles|pistols|guns|helmets|armors|statue|bust|sculpture|mannequin|wip|untextured|test|scan)\b/i.test(
          nameLow
        )
      ) {
        score -= 28;
      }

      const author = String(item.user?.displayName || item.user?.username || "Sketchfab / Objaverse Artist").trim();
      const attribution = `Objaverse / ${author} — "${name}" (${licLabel})`;
      const thumbs = (item.thumbnails?.images ?? []).filter((im) => typeof im.url === "string");
      thumbs.sort((a, b) => Math.abs((a.width ?? 0) - 512) - Math.abs((b.width ?? 0) - 512));
      const thumbnailUrl = thumbs[0]?.url;

      this.objaverseMetaById.set(uid, {
        name,
        license: licLabel,
        attribution,
        thumbnailUrl,
        polycount: faces,
      });

      hits.push({
        id: uid,
        provider: "objaverse",
        kind: "model",
        name,
        description: desc || `Objaverse CC artist 3D GLB model (${faces ? `${faces.toLocaleString()} faces` : "standard GLB"})`,
        tags: [...new Set([...tags, "objaverse", "glb"])],
        categories: categories.length > 0 ? categories : ["objaverse", "3d-model"],
        license: licLabel,
        attribution,
        thumbnailUrl,
        polycount: faces,
        downloadCount: item.likeCount ?? item.viewCount,
        score: Number(score.toFixed(2)),
      });
    }

    hits.sort((a, b) => b.score - a.score || (b.downloadCount ?? 0) - (a.downloadCount ?? 0));
    this.objaverseQueryCache.set(cacheKey, { fetchedAt: Date.now(), hits });
    return hits.slice(0, limit);
  }

  private async resolveObjaverseModel(
    id?: string,
    query?: string,
    opts?: { maxPolycount?: number }
  ): Promise<ResolvedAssetBundle> {
    let uid = (id ?? "").trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(uid)) {
      const q = (query ?? id ?? "").trim();
      if (!q) throw new Error("Provide 'id' (32-hex Objaverse UID) or 'query' to resolve an Objaverse 3D model.");
      const hits = await this.searchObjaverseModels(q, 5, opts);
      if (hits.length === 0) throw new Error(`No Objaverse CC 3D GLB models matched "${q}".`);
      uid = hits[0].id;
    }

    const index = await this.getObjaverseIndex();
    const relGlb = index[uid];
    if (!relGlb || relGlb.includes("..") || !relGlb.endsWith(".glb")) {
      throw new Error(`Objaverse UID "${uid}" is not present in the open Objaverse archive.`);
    }

    const glbUrl = `https://huggingface.co/datasets/allenai/objaverse/resolve/main/${relGlb.replace(/^\/+/, "")}`;
    const dl = await this.downloadToCache(glbUrl, `objaverse/${uid}/model.glb`);
    const absPath = resolveSafeCachePath(this.cacheRoot, dl.relPath);
    const buf = fs.readFileSync(absPath);
    if (buf.byteLength < 20 || buf.readUInt32LE(0) !== 0x46546c67) {
      fs.unlinkSync(absPath);
      throw new Error(`Downloaded Objaverse asset "${uid}" is not a valid binary glTF 2.0 (.glb).`);
    }

    const meta = this.objaverseMetaById.get(uid);
    return {
      id: uid,
      provider: "objaverse",
      kind: "model",
      name: meta?.name ?? `Objaverse Model ${uid.slice(0, 8)}`,
      resolution: "1k",
      license: meta?.license ?? "Creative Commons (Objaverse)",
      attribution: meta?.attribution ?? `Objaverse / AllenAI Open 3D Archive (${uid})`,
      cached: dl.fromCache,
      resolvedAt: new Date().toISOString(),
      urls: { gltf: this.toPublicFileUrl(dl.relPath) },
      files: [dl.relPath],
      totalBytes: dl.bytes,
    };
  }

  /**
   * Batch resolve a named dictionary of PBR textures, GLTF models, HDRIs, and images in parallel
   * so any wrapped WebGPU / Three.js app can hydrate an entire AAA palette in a single request.
   */
  async resolvePack(requests: AssetPackRequestItem[]): Promise<AssetPackResponse> {
    const clean = requests.filter((r) => r && typeof r.key === "string" && r.key.trim().length > 0).slice(0, 32);
    const items: Record<string, ResolvedAssetBundle> = {};
    const errors: Record<string, string> = {};

    await Promise.all(
      clean.map(async (req) => {
        const key = req.key.trim();
        try {
          items[key] = await this.resolve({
            id: req.id,
            query: req.query,
            kind: req.kind,
            provider: req.provider,
            resolution: req.resolution ?? "1k",
            maxPolycount: req.maxPolycount ?? (req.kind === "model" ? 150_000 : undefined),
          });
        } catch (err) {
          errors[key] = err instanceof Error ? err.message : String(err);
        }
      })
    );

    return {
      resolvedAt: new Date().toISOString(),
      items,
      errors,
    };
  }

  /**
   * Batch pre-fetch and disk-cache verified CC0/open assets before Stage 1 starts coding (Roadmap Item 3).
   * Resolves top-ranked matches in parallel with graceful partial success so Savant receives exact,
   * ready-to-load asset IDs and zero-CORS `/api/tornus/assets/files/...` URLs without guessing.
   */
  async preFetch(
    requests: Array<{
      query: string;
      kind: AssetKind;
      purpose?: string;
      provider?: AssetProviderId | "auto";
      resolution?: AssetResolution;
      maxPolycount?: number;
    }>
  ): Promise<Array<ResolvedAssetBundle & { purpose: string; thumbnailUrl?: string; query: string }>> {
    const cleanReqs = requests
      .map((r) => ({
        query: (r.query ?? "").trim(),
        kind: r.kind,
        purpose: (r.purpose ?? r.query ?? "").trim(),
        provider: r.provider ?? ("auto" as AssetProviderId | "auto"),
        resolution: r.resolution ?? ("1k" as AssetResolution),
        maxPolycount: r.maxPolycount ?? (r.kind === "model" ? 150_000 : undefined),
      }))
      .filter((r) => r.query.length >= 2)
      .slice(0, 4);

    if (cleanReqs.length === 0) return [];

    const perAssetTimeoutMs = 20_000;
    const settled = await Promise.allSettled(
      cleanReqs.map((req) =>
        Promise.race([
          (async () => {
            const hits = await this.search(req.query, req.kind, 3, {
              maxPolycount: req.maxPolycount,
              provider: req.provider,
              allowPopularFallback: false,
            });
            if (hits.length === 0) return null;
            // Require strict core-noun relevance for Poly Haven models so unrelated props (like Fisherman's Hat
            // for "stovepipe hat" or Vintage Radio Transceiver for "vintage microphone") are never force-injected.
            const top = hits[0];
            if (req.kind === "model" && !isRelevantPreFetchModelHit(req.query, top)) return null;
            const bundle = await this.resolve({
              id: top.id,
              query: req.query,
              kind: req.kind,
              provider: top.provider,
              resolution: req.resolution,
              maxPolycount: req.maxPolycount,
            });
            // Prefer same-origin cached local image/diffuse thumbnail for instant zero-CORS HUD previews
            const localPreview = bundle.urls.image || bundle.urls.diffuse || top.thumbnailUrl;
            return {
              ...bundle,
              name: top.name || bundle.name,
              purpose: req.purpose || top.name,
              thumbnailUrl: localPreview,
              query: req.query,
            };
          })(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), perAssetTimeoutMs)),
        ])
      )
    );

    const seen = new Set<string>();
    const results: Array<ResolvedAssetBundle & { purpose: string; thumbnailUrl?: string; query: string }> = [];
    for (const s of settled) {
      if (s.status !== "fulfilled" || !s.value) continue;
      const key = `${s.value.provider}:${s.value.kind}:${s.value.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(s.value);
    }
    return results;
  }
}
