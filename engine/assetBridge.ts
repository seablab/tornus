import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export type AssetKind = "texture" | "hdri" | "model" | "image";
export type AssetResolution = "1k" | "2k";
export type AssetProviderId = "polyhaven" | "ambientcg" | "wikimedia";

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

const USER_AGENT = "Tornus-AssetBridge/0.1 (local-runtime-malleable-software; CC0/open-assets)";

const ALLOWED_UPSTREAM_HOSTS = new Set([
  "api.polyhaven.com",
  "dl.polyhaven.org",
  "cdn.polyhaven.com",
  "ambientcg.com",
  "cdn3.ambientcg.com",
  "acg-download.struffelproductions.com",
  "commons.wikimedia.org",
  "upload.wikimedia.org",
  "thumb.wikimedia.org",
]);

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
};

const MAX_ASSET_FILE_BYTES = 35 * 1024 * 1024; // 35 MB hard safety cap per individual file
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000; // 24h local catalog cache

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
  if (!ALLOWED_UPSTREAM_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Upstream host "${parsed.hostname}" is not in the Layer-1 Asset Bridge allowlist.`);
  }
  return parsed;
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
        id: "wikimedia",
        name: "Wikimedia Commons (Open CC / Public Domain Images)",
        kinds: ["image"],
        license: "CC / Public Domain (attribution included)",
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
    opts?: { maxPolycount?: number; provider?: AssetProviderId | "auto" }
  ): Promise<AssetSearchHit[]> {
    const cleanQuery = query.trim();
    const clampedLimit = Math.max(1, Math.min(20, Math.round(limit)));
    const provider = opts?.provider ?? "auto";

    if (kind === "image") {
      return this.searchWikimediaImages(cleanQuery || "landscape", clampedLimit);
    }

    if (kind === "texture" && provider === "ambientcg") {
      return this.searchAmbientCgTextures(cleanQuery || "stone", clampedLimit);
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

    // Graceful fallback: if strict keyword query yields 0 hits, return top popular entries of that kind
    if (hits.length === 0 && cleanQuery) {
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
    requests: Array<{ query: string; kind: AssetKind; purpose?: string; resolution?: AssetResolution; maxPolycount?: number }>
  ): Promise<Array<ResolvedAssetBundle & { purpose: string; thumbnailUrl?: string; query: string }>> {
    const cleanReqs = requests
      .map((r) => ({
        query: (r.query ?? "").trim(),
        kind: r.kind,
        purpose: (r.purpose ?? r.query ?? "").trim(),
        resolution: r.resolution ?? ("1k" as AssetResolution),
        maxPolycount: r.maxPolycount ?? (r.kind === "model" ? 150_000 : undefined),
      }))
      .filter((r) => r.query.length >= 2)
      .slice(0, 4);

    if (cleanReqs.length === 0) return [];

    const perAssetTimeoutMs = 15_000;
    const settled = await Promise.allSettled(
      cleanReqs.map((req) =>
        Promise.race([
          (async () => {
            const hits = await this.search(req.query, req.kind, 3, { maxPolycount: req.maxPolycount });
            if (hits.length === 0) return null;
            // Require a reasonable relevance score for Poly Haven models so unrelated props aren't force-injected
            const top = hits[0];
            if (req.kind === "model" && top.score < 22) return null;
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
