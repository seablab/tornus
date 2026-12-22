import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import * as esbuild from "esbuild";
import type { AssetKind, AssetResolution, ResolvedAssetBundle } from "./assetBridge";

export const STANDALONE_HTML_HARD_LIMIT_BYTES = 12 * 1024 * 1024; // Strict <12 MB ceiling
export const STANDALONE_HTML_DEFAULT_MAX_BYTES = Math.floor(11.5 * 1024 * 1024); // 11.5 MB default budget

export interface ExportStandaloneHtmlOptions {
  repoRoot: string;
  /** Which built-in scenario boots automatically on page open (default "courtyard"). */
  defaultScenario?: "courtyard" | "dam";
  /** Maximum final UTF-8 HTML file size in bytes (clamped below 12 MB). */
  maxBytes?: number;
  /** Custom <title> for the exported HTML document. */
  title?: string;
}

export interface ExportStandaloneHtmlResult {
  html: string;
  byteLength: number;
  jsBytes: number;
  assetRawBytes: number;
  assetGzipBytes: number;
  embeddedAssets: string[];
  skippedAssets: string[];
  defaultScenario: "courtyard" | "dam";
  includesGaussianSplatsRuntime?: boolean;
}

interface AssetRefCandidate {
  queryOrId: string;
  kind: AssetKind;
  primaryScenario: boolean;
}

interface PackedBinaryFile {
  key: string;
  mime: string;
  data: Buffer;
}

interface PackedGltfDescriptor {
  gltfKey: string;
  offset: number;
  length: number;
  uriMap: Record<string, string>;
}

interface PackedBundleManifestEntry {
  id: string;
  provider: "polyhaven" | "ambientcg" | "paintedworlds" | "wikimedia";
  kind: AssetKind;
  name: string;
  resolution: AssetResolution;
  license: string;
  attribution: string;
  resolvedAt: string;
  aliases: string[];
  urlKeys: Record<string, string>;
  files: string[];
  totalBytes: number;
}

interface PreparedCandidateBundle {
  entry: PackedBundleManifestEntry;
  binaryFiles: PackedBinaryFile[];
  gltfFiles: Array<{ gltfKey: string; jsonBuf: Buffer; uriMap: Record<string, string> }>;
  rawBytes: number;
  /** Optional lighter variant for PBR textures (diffuse + normal only) when nearing the 12 MB cap. */
  compactVariant?: {
    urlKeys: Record<string, string>;
    binaryFiles: PackedBinaryFile[];
    rawBytes: number;
  };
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
  ".spz": "application/octet-stream",
  ".ply": "application/octet-stream",
  ".sog": "application/octet-stream",
  ".rad": "application/octet-stream",
  ".lcc2": "application/octet-stream",
  ".json": "application/json",
};

const ASSET_FILES_URL_PREFIX = "/api/tornus/assets/files/";

function mimeForPath(relPath: string): string {
  const ext = path.extname(relPath).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

function urlToCacheKey(url: string): string | null {
  if (!url.startsWith(ASSET_FILES_URL_PREFIX)) return null;
  return url.slice(ASSET_FILES_URL_PREFIX.length).replace(/^\/+/, "");
}

function scanCachedBundles(cacheAssetsRoot: string): ResolvedAssetBundle[] {
  if (!fs.existsSync(cacheAssetsRoot)) return [];
  const found: ResolvedAssetBundle[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 6) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && ent.name === "_bundle.json") {
        try {
          const parsed = JSON.parse(fs.readFileSync(full, "utf-8")) as ResolvedAssetBundle;
          if (parsed && parsed.id && parsed.kind && parsed.urls) {
            found.push(parsed);
          }
        } catch {
          // ignore malformed cache manifest
        }
      }
    }
  };
  walk(cacheAssetsRoot, 0);
  return found;
}

function extractAssetRefsFromSource(source: string, primaryScenario: boolean): AssetRefCandidate[] {
  const out: AssetRefCandidate[] = [];
  const methodPatterns: Array<{ re: RegExp; kind: AssetKind }> = [
    { re: /\.loadHDRI\(\s*["'`]([^"'`]+)["'`]/g, kind: "hdri" },
    { re: /\.loadModel\(\s*["'`]([^"'`]+)["'`]/g, kind: "model" },
    { re: /\.loadPBRMaterial\(\s*["'`]([^"'`]+)["'`]/g, kind: "texture" },
    { re: /\.loadImageTexture\(\s*["'`]([^"'`]+)["'`]/g, kind: "image" },
  ];

  for (const { re, kind } of methodPatterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      const val = m[1]?.trim();
      if (val) out.push({ queryOrId: val, kind, primaryScenario });
    }
  }
  return out;
}

function matchCachedBundle(
  allBundles: ResolvedAssetBundle[],
  kind: AssetKind,
  queryOrId: string
): ResolvedAssetBundle | null {
  const needle = queryOrId.trim().toLowerCase();
  const sameKind = allBundles.filter((b) => b.kind === kind);
  if (sameKind.length === 0) return null;

  // Prefer 1k over 2k for compact standalone <12 MB packing
  const rankRes = (b: ResolvedAssetBundle) => (b.resolution === "1k" ? 0 : 1);

  const exact = sameKind
    .filter((b) => b.id.toLowerCase() === needle || b.name.toLowerCase() === needle)
    .sort((a, b) => rankRes(a) - rankRes(b));
  if (exact.length > 0) return exact[0];

  const tokens = needle.split(/[\s_-]+/).filter(Boolean);
  if (tokens.length === 0) return null;
  const scored = sameKind
    .map((b) => {
      const hay = `${b.id} ${b.name}`.toLowerCase();
      let hits = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) hits++;
      }
      return { bundle: b, hits };
    })
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || rankRes(a.bundle) - rankRes(b.bundle));

  return scored[0]?.bundle ?? null;
}

function prepareBundle(
  cacheAssetsRoot: string,
  bundle: ResolvedAssetBundle,
  aliases: string[]
): PreparedCandidateBundle | null {
  const readCachedFile = (key: string): Buffer | null => {
    const abs = path.resolve(cacheAssetsRoot, key);
    if (!abs.startsWith(path.resolve(cacheAssetsRoot))) return null;
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
    return fs.readFileSync(abs);
  };

  const binaryFiles: PackedBinaryFile[] = [];
  const gltfFiles: Array<{ gltfKey: string; jsonBuf: Buffer; uriMap: Record<string, string> }> = [];
  const urlKeys: Record<string, string> = {};

  if (bundle.kind === "hdri") {
    const key = bundle.urls.hdri ? urlToCacheKey(bundle.urls.hdri) : null;
    if (!key) return null;
    const buf = readCachedFile(key);
    if (!buf) return null;
    urlKeys.hdri = key;
    binaryFiles.push({ key, mime: mimeForPath(key), data: buf });
  } else if (bundle.kind === "image") {
    const key = bundle.urls.image ? urlToCacheKey(bundle.urls.image) : null;
    if (!key) return null;
    const buf = readCachedFile(key);
    if (!buf) return null;
    urlKeys.image = key;
    binaryFiles.push({ key, mime: mimeForPath(key), data: buf });
  } else if (bundle.kind === "model") {
    const gltfKey = bundle.urls.gltf ? urlToCacheKey(bundle.urls.gltf) : null;
    if (!gltfKey) return null;
    const gltfBuf = readCachedFile(gltfKey);
    if (!gltfBuf) return null;
    urlKeys.gltf = gltfKey;

    if (gltfKey.toLowerCase().endsWith(".glb")) {
      binaryFiles.push({ key: gltfKey, mime: "model/gltf-binary", data: gltfBuf });
    } else {
      let parsed: {
        buffers?: Array<{ uri?: string }>;
        images?: Array<{ uri?: string }>;
      };
      try {
        parsed = JSON.parse(gltfBuf.toString("utf-8"));
      } catch {
        return null;
      }
      const gltfDir = path.posix.dirname(gltfKey);
      const uriMap: Record<string, string> = {};
      const seenDepKeys = new Set<string>();

      const registerUri = (relUri: string | undefined): boolean => {
        if (!relUri || relUri.startsWith("data:") || /^https?:\/\//i.test(relUri)) return true;
        const cleanRel = decodeURIComponent(relUri);
        const depKey = path.posix.normalize(path.posix.join(gltfDir, cleanRel));
        const depBuf = readCachedFile(depKey);
        if (!depBuf) return false;
        uriMap[relUri] = depKey;
        if (!seenDepKeys.has(depKey)) {
          seenDepKeys.add(depKey);
          binaryFiles.push({ key: depKey, mime: mimeForPath(depKey), data: depBuf });
        }
        return true;
      };

      for (const b of parsed.buffers ?? []) {
        if (!registerUri(b.uri)) return null;
      }
      for (const im of parsed.images ?? []) {
        if (!registerUri(im.uri)) return null;
      }
      gltfFiles.push({ gltfKey, jsonBuf: gltfBuf, uriMap });
    }
  } else if (bundle.kind === "texture") {
    // Exclude displacement (unused by loadPBRMaterial and typically 1.5-3 MB PNG)
    const fullSlots = ["diffuse", "normal", "roughness", "metalness", "ao"] as const;
    const compactSlots = ["diffuse", "normal"] as const;
    const compactFiles: PackedBinaryFile[] = [];
    const compactUrlKeys: Record<string, string> = {};

    for (const slot of fullSlots) {
      const rawUrl = bundle.urls[slot];
      const key = rawUrl ? urlToCacheKey(rawUrl) : null;
      if (!key) continue;
      const buf = readCachedFile(key);
      if (!buf) continue;
      urlKeys[slot] = key;
      const item: PackedBinaryFile = { key, mime: mimeForPath(key), data: buf };
      binaryFiles.push(item);
      if ((compactSlots as readonly string[]).includes(slot)) {
        compactUrlKeys[slot] = key;
        compactFiles.push(item);
      }
    }
    if (Object.keys(urlKeys).length === 0) return null;

    const fullBytes = binaryFiles.reduce((acc, f) => acc + f.data.length, 0);
    const compactBytes = compactFiles.reduce((acc, f) => acc + f.data.length, 0);

    return {
      entry: {
        id: bundle.id,
        provider: bundle.provider,
        kind: bundle.kind,
        name: bundle.name,
        resolution: bundle.resolution,
        license: bundle.license,
        attribution: bundle.attribution,
        resolvedAt: bundle.resolvedAt,
        aliases,
        urlKeys,
        files: binaryFiles.map((f) => f.key),
        totalBytes: fullBytes,
      },
      binaryFiles,
      gltfFiles: [],
      rawBytes: fullBytes,
      ...(compactFiles.length > 0 && compactBytes < fullBytes
        ? {
            compactVariant: {
              urlKeys: compactUrlKeys,
              binaryFiles: compactFiles,
              rawBytes: compactBytes,
            },
          }
        : {}),
    };
  }

  const rawBytes =
    binaryFiles.reduce((acc, f) => acc + f.data.length, 0) +
    gltfFiles.reduce((acc, g) => acc + g.jsonBuf.length, 0);

  return {
    entry: {
      id: bundle.id,
      provider: bundle.provider,
      kind: bundle.kind,
      name: bundle.name,
      resolution: bundle.resolution,
      license: bundle.license,
      attribution: bundle.attribution,
      resolvedAt: bundle.resolvedAt,
      aliases,
      urlKeys,
      files: [...binaryFiles.map((f) => f.key), ...gltfFiles.map((g) => g.gltfKey)],
      totalBytes: rawBytes,
    },
    binaryFiles,
    gltfFiles,
    rawBytes,
  };
}

function detectGaussianSplatUsage(source: string): boolean {
  // Strip single-line and block comments so commented-out hints don't trigger bundling
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  return /\b(?:splats\.(?:load|createProcedural|stream|ensureRenderer|captureEnvMap|addSceneSdfEdit|addSceneBlindEdit)|scope\.(?:loadSplat|createProceduralSplats|streamSplats)|from\s+["']gaussian-splat-lite["']|import\s*\(\s*["']gaussian-splat-lite["']\s*\))/.test(
    stripped
  );
}

function extractDatasetUrlsFromSource(source: string): string[] {
  const out: string[] = [];
  const re = /["'`](\/api\/tornus\/datasets\/[^"'`\s]+)["'`]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const u = m[1]?.trim();
    if (u && !out.includes(u)) out.push(u);
  }
  return out;
}

function serializeAssetArchive(
  selected: PreparedCandidateBundle[],
  gzipLevel = 6,
  datasetFiles: Array<{ url: string; file: PackedBinaryFile }> = []
): {
  rawBuffer: Buffer;
  gzipBuffer: Buffer;
} {
  if (selected.length === 0 && datasetFiles.length === 0) {
    return { rawBuffer: Buffer.alloc(0), gzipBuffer: Buffer.alloc(0) };
  }

  const fileOffsets = new Map<string, { mime: string; offset: number; length: number }>();
  const gltfDescriptors: PackedGltfDescriptor[] = [];
  const datasetMap: Record<string, string> = {};
  const chunks: Buffer[] = [];
  let cursor = 0;

  for (const ds of datasetFiles) {
    datasetMap[ds.url] = ds.file.key;
    if (fileOffsets.has(ds.file.key)) continue;
    fileOffsets.set(ds.file.key, {
      mime: ds.file.mime,
      offset: cursor,
      length: ds.file.data.length,
    });
    chunks.push(ds.file.data);
    cursor += ds.file.data.length;
  }

  for (const item of selected) {
    for (const bf of item.binaryFiles) {
      if (fileOffsets.has(bf.key)) continue;
      fileOffsets.set(bf.key, { mime: bf.mime, offset: cursor, length: bf.data.length });
      chunks.push(bf.data);
      cursor += bf.data.length;
    }
    for (const gf of item.gltfFiles) {
      gltfDescriptors.push({
        gltfKey: gf.gltfKey,
        offset: cursor,
        length: gf.jsonBuf.length,
        uriMap: gf.uriMap,
      });
      chunks.push(gf.jsonBuf);
      cursor += gf.jsonBuf.length;
    }
  }

  const headerObj = {
    version: 1,
    bundles: selected.map((s) => s.entry),
    datasets: datasetMap,
    files: Array.from(fileOffsets.entries()).map(([key, meta]) => ({
      key,
      mime: meta.mime,
      offset: meta.offset,
      length: meta.length,
    })),
    gltfs: gltfDescriptors,
  };
  const headerBuf = Buffer.from(JSON.stringify(headerObj), "utf-8");
  const lenPrefix = Buffer.alloc(4);
  lenPrefix.writeUInt32LE(headerBuf.length, 0);

  const rawBuffer = Buffer.concat([lenPrefix, headerBuf, ...chunks]);
  const gzipBuffer = zlib.gzipSync(rawBuffer, { level: gzipLevel });
  return { rawBuffer, gzipBuffer };
}

function estimateSingleBundleGzipBytes(
  binaryFiles: PackedBinaryFile[],
  gltfFiles: Array<{ jsonBuf: Buffer }>
): number {
  const bufs = [...binaryFiles.map((f) => f.data), ...gltfFiles.map((g) => g.jsonBuf)];
  if (bufs.length === 0) return 0;
  return zlib.gzipSync(Buffer.concat(bufs), { level: 6 }).length + 512;
}

function escapeInlineScript(js: string): string {
  // Prevent any embedded "</script" literal from closing the HTML <script> tag prematurely
  return js.replace(/<\/(script)/gi, "<\\/$1");
}

function extractIndexHtmlParts(worldRoot: string): { css: string; appHtml: string } {
  const indexHtmlPath = path.join(worldRoot, "index.html");
  const raw = fs.readFileSync(indexHtmlPath, "utf-8");
  const styleMatch = raw.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
  const appMatch = raw.match(/<div id="app">[\s\S]*?<\/div>\s*(?=<script)/i);

  const css = styleMatch ? styleMatch[1].trim() : "";
  const appHtml = appMatch
    ? appMatch[0].trim()
    : `<div id="app"><canvas id="world-canvas"></canvas><div id="controls-hint"><strong>TORNUS</strong> · WASD · Drag / <strong>F</strong> look · Shift sprint</div><div id="fps-crosshair"></div><div id="world-overlay-root"></div><div id="world-controls-tray"></div></div>`;

  return { css, appHtml };
}

function buildStandaloneEntrySource(
  moduleFiles: string[],
  defaultScenario: "courtyard" | "dam"
): string {
  const imports: string[] = [];
  const entries: string[] = [];

  moduleFiles.forEach((fileName, idx) => {
    const stem = fileName.replace(/\.ts$/, "");
    const varName = `__tornusMod_${idx}`;
    imports.push(`import * as ${varName} from "./modules/${stem}";`);
    entries.push(`  ${JSON.stringify(`./modules/${fileName}`)}: ${varName},`);
  });

  return `
${imports.join("\n")}
import { bootWorld } from "./main";

const __w = window as unknown as Record<string, unknown>;
const __prebundled = {
${entries.join("\n")}
};
__w.__TORNUS_PREBUNDLED_MODULES__ = __prebundled;

async function unpackEmbeddedAssets(): Promise<void> {
  const packEl = document.getElementById("tornus-standalone-assets");
  const b64 = packEl?.textContent?.trim() ?? "";
  if (!b64) {
    __w.__TORNUS_STANDALONE_RESOLVE__ = () => null;
    __w.__TORNUS_STANDALONE_DATASET_URL__ = () => null;
    return;
  }

  const u8Ctor = Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array };
  let gzBytes: Uint8Array;
  if (typeof u8Ctor.fromBase64 === "function") {
    gzBytes = u8Ctor.fromBase64(b64);
  } else {
    const bin = atob(b64);
    gzBytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      gzBytes[i] = bin.charCodeAt(i);
    }
  }

  const ds = new DecompressionStream("gzip");
  const gzArrayBuf = gzBytes.buffer.slice(
    gzBytes.byteOffset,
    gzBytes.byteOffset + gzBytes.byteLength
  ) as ArrayBuffer;
  const rawAb = await new Response(new Blob([gzArrayBuf]).stream().pipeThrough(ds)).arrayBuffer();
  const dv = new DataView(rawAb);
  const headerLen = dv.getUint32(0, true);
  const headerText = new TextDecoder().decode(new Uint8Array(rawAb, 4, headerLen));
  const payloadOffset = 4 + headerLen;
  const manifest = JSON.parse(headerText) as {
    bundles: Array<{
      id: string;
      provider: "polyhaven" | "ambientcg" | "paintedworlds" | "wikimedia";
      kind: "texture" | "hdri" | "model" | "image";
      name: string;
      resolution: "1k" | "2k";
      license: string;
      attribution: string;
      resolvedAt: string;
      aliases: string[];
      urlKeys: Record<string, string>;
      files: string[];
      totalBytes: number;
    }>;
    files: Array<{ key: string; mime: string; offset: number; length: number }>;
    gltfs: Array<{ gltfKey: string; offset: number; length: number; uriMap: Record<string, string> }>;
    datasets?: Record<string, string>;
  };

  const blobUrls: Record<string, string> = Object.create(null);
  for (const f of manifest.files) {
    const slice = rawAb.slice(payloadOffset + f.offset, payloadOffset + f.offset + f.length);
    blobUrls[f.key] = URL.createObjectURL(new Blob([slice], { type: f.mime }));
  }

  const td = new TextDecoder();
  for (const g of manifest.gltfs) {
    const jsonText = td.decode(new Uint8Array(rawAb, payloadOffset + g.offset, g.length));
    const parsed = JSON.parse(jsonText) as {
      buffers?: Array<{ uri?: string }>;
      images?: Array<{ uri?: string }>;
    };
    for (const b of parsed.buffers ?? []) {
      if (b.uri && g.uriMap[b.uri] && blobUrls[g.uriMap[b.uri]]) {
        b.uri = blobUrls[g.uriMap[b.uri]];
      }
    }
    for (const im of parsed.images ?? []) {
      if (im.uri && g.uriMap[im.uri] && blobUrls[g.uriMap[im.uri]]) {
        im.uri = blobUrls[g.uriMap[im.uri]];
      }
    }
    blobUrls[g.gltfKey] = URL.createObjectURL(
      new Blob([JSON.stringify(parsed)], { type: "model/gltf+json" })
    );
  }

  const hydrated = manifest.bundles.map((b) => {
    const urls: Record<string, string> = {};
    for (const [slot, fileKey] of Object.entries(b.urlKeys)) {
      if (blobUrls[fileKey]) urls[slot] = blobUrls[fileKey];
    }
    return {
      aliases: b.aliases.map((a) => a.toLowerCase()),
      bundle: {
        id: b.id,
        provider: b.provider,
        kind: b.kind,
        name: b.name,
        resolution: b.resolution,
        license: b.license,
        attribution: b.attribution,
        cached: true,
        resolvedAt: b.resolvedAt,
        urls,
        files: b.files,
        totalBytes: b.totalBytes,
      },
    };
  });

  __w.__TORNUS_STANDALONE_RESOLVE__ = (opts: {
    query?: string;
    id?: string;
    kind: string;
  }) => {
    const needle = (opts.id ?? opts.query ?? "").trim().toLowerCase();
    if (!needle) return null;
    for (const item of hydrated) {
      if (item.bundle.kind !== opts.kind) continue;
      if (
        item.bundle.id.toLowerCase() === needle ||
        item.bundle.name.toLowerCase() === needle ||
        item.aliases.includes(needle)
      ) {
        return item.bundle;
      }
    }
    return null;
  };
  const dsMap = manifest.datasets ?? {};
  __w.__TORNUS_STANDALONE_DATASET_URL__ = (url: string) => {
    const fileKey = dsMap[url];
    return fileKey && blobUrls[fileKey] ? blobUrls[fileKey] : null;
  };
}

void (async () => {
  try {
    await unpackEmbeddedAssets();
  } catch (err) {
    console.error("[Tornus Standalone] Asset unpack failed:", err);
  }
  await bootWorld(__prebundled);
})();
`;
}

/**
 * Packages Tornus Mode 1 (Live 3D WebGPU World + TSL shaders + physics + cached CC0 assets)
 * into a single zero-server, zero-API-key standalone HTML file strictly under 12 MB.
 */
export async function exportStandaloneWorldHtml(
  opts: ExportStandaloneHtmlOptions
): Promise<ExportStandaloneHtmlResult> {
  const repoRoot = path.resolve(opts.repoRoot);
  const worldRoot = path.join(repoRoot, "world");
  const worldSrcDir = path.join(worldRoot, "src");
  const modulesDir = path.join(worldSrcDir, "modules");
  const defaultScenario: "courtyard" | "dam" = opts.defaultScenario === "dam" ? "dam" : "courtyard";
  const maxBytes = Math.min(
    opts.maxBytes ?? STANDALONE_HTML_DEFAULT_MAX_BYTES,
    STANDALONE_HTML_HARD_LIMIT_BYTES - 16_384
  );

  const moduleFiles = fs.existsSync(modulesDir)
    ? fs
        .readdirSync(modulesDir)
        .filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"))
        .sort()
    : [];

  // Scan live modules & scenario source before bundling so zero-splat exports omit the 2.0 MB gaussian-splat-lite runtime!
  const moduleSources: Array<{ file: string; src: string }> = moduleFiles.map((mf) => ({
    file: mf,
    src: fs.readFileSync(path.join(modulesDir, mf), "utf-8"),
  }));
  const damScenarioPath = path.join(worldSrcDir, "runtime/scenarios/goldeneyeDam.ts");
  const damSrc = fs.existsSync(damScenarioPath) ? fs.readFileSync(damScenarioPath, "utf-8") : "";

  const usesGaussianSplats =
    moduleSources.some((m) => detectGaussianSplatUsage(m.src)) ||
    (defaultScenario === "dam" && detectGaussianSplatUsage(damSrc));

  const referencedDatasetUrls: string[] = [];
  for (const m of moduleSources) {
    for (const u of extractDatasetUrlsFromSource(m.src)) {
      if (!referencedDatasetUrls.includes(u)) referencedDatasetUrls.push(u);
    }
  }

  const entrySource = buildStandaloneEntrySource(moduleFiles, defaultScenario);

  const threeWebgpuPath = path.join(repoRoot, "node_modules/three/build/three.webgpu.js");

  // 1. Bundle Three.js r188 WebGPU + TSL + Cannon-es + Tone.js + all live world modules into a single ESM string
  const buildResult = await esbuild.build({
    stdin: {
      contents: entrySource,
      resolveDir: worldSrcDir,
      sourcefile: "standalone-entry.ts",
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "none",
    logLevel: "silent",
    banner: {
      js: "const __tornusNoopGlob=()=>({});",
    },
    define: {
      "import.meta.glob": "__tornusNoopGlob",
    },
    plugins: [
      {
        name: "tornus-exact-three-webgpu",
        setup(build) {
          build.onResolve({ filter: /^three$/ }, () => ({ path: threeWebgpuPath }));
          if (!usesGaussianSplats) {
            build.onResolve({ filter: /^gaussian-splat-lite$/ }, () => ({
              path: "gaussian-splat-lite-omitted",
              namespace: "tornus-virtual",
            }));
            build.onLoad({ filter: /^gaussian-splat-lite-omitted$/, namespace: "tornus-virtual" }, () => ({
              contents: "export const __omitted = true;",
              loader: "js",
            }));
          }
        },
      },
    ],
  });

  const rawJs = buildResult.outputFiles[0]?.text ?? "";
  const safeJs = escapeInlineScript(rawJs);
  const jsBytes = Buffer.byteLength(safeJs, "utf-8");

  // 2. Discover referenced assets across modules and built-in scenarios
  const candidateRefs: AssetRefCandidate[] = [];
  for (const m of moduleSources) {
    candidateRefs.push(...extractAssetRefsFromSource(m.src, defaultScenario === "courtyard"));
  }
  if (damSrc) {
    candidateRefs.push(...extractAssetRefsFromSource(damSrc, defaultScenario === "dam"));
  }

  const cacheAssetsRoot = path.join(repoRoot, ".tornus-cache/assets");
  const allCachedBundles = scanCachedBundles(cacheAssetsRoot);

  const groupedByBundle = new Map<
    string,
    { bundle: ResolvedAssetBundle; aliases: Set<string>; primaryScenario: boolean }
  >();
  const unresolvedRefs: string[] = [];

  for (const ref of candidateRefs) {
    const matched = matchCachedBundle(allCachedBundles, ref.kind, ref.queryOrId);
    if (!matched) {
      if (!unresolvedRefs.includes(ref.queryOrId)) unresolvedRefs.push(ref.queryOrId);
      continue;
    }
    const key = `${matched.provider}:${matched.kind}:${matched.id}:${matched.resolution}`;
    const existing = groupedByBundle.get(key);
    if (existing) {
      existing.aliases.add(ref.queryOrId);
      if (ref.primaryScenario) existing.primaryScenario = true;
    } else {
      groupedByBundle.set(key, {
        bundle: matched,
        aliases: new Set([ref.queryOrId, matched.id]),
        primaryScenario: ref.primaryScenario,
      });
    }
  }

  const kindPriority: Record<AssetKind, number> = {
    hdri: 0,
    model: 1,
    image: 2,
    texture: 3,
  };

  const preparedCandidates: Array<PreparedCandidateBundle & { primaryScenario: boolean }> = [];
  for (const item of groupedByBundle.values()) {
    const prep = prepareBundle(cacheAssetsRoot, item.bundle, Array.from(item.aliases));
    if (prep) {
      preparedCandidates.push({ ...prep, primaryScenario: item.primaryScenario });
    } else {
      unresolvedRefs.push(item.bundle.id);
    }
  }

  // Always embed irreplacable 3D models, HDRIs, and 2D images across scenarios before heavy PBR texture maps
  // (since PBR surfaces have compact diffuse+normal variants and procedural TSL fallbacks, whereas glTF meshes & HDRI skies do not).
  preparedCandidates.sort((a, b) => {
    const aNonTex = a.entry.kind !== "texture";
    const bNonTex = b.entry.kind !== "texture";
    if (aNonTex !== bNonTex) return aNonTex ? -1 : 1;
    if (a.primaryScenario !== b.primaryScenario) return a.primaryScenario ? -1 : 1;
    const kp = kindPriority[a.entry.kind] - kindPriority[b.entry.kind];
    if (kp !== 0) return kp;
    return a.rawBytes - b.rawBytes;
  });

  // 3. Assemble HTML shell first so we measure exact byte headroom before packing binary assets
  const { css, appHtml } = extractIndexHtmlParts(worldRoot);
  const title =
    opts.title ??
    (defaultScenario === "dam"
      ? "Tornus — GoldenEye Dam (Standalone WebGPU)"
      : "Tornus — Courtyard World (Standalone WebGPU)");
  const safeTitle = title
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  const renderHtml = (assetBase64: string): string => `<!doctype html>
<html lang="en" class="tornus-standalone">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="icon" href="data:," />
    <title>${safeTitle}</title>
    <style>
${css}
      html.tornus-standalone #world-controls-tray {
        top: 16px;
      }
    </style>
  </head>
  <body>
    ${appHtml}
    <script>
      window.__TORNUS_STANDALONE__ = true;
      window.__TORNUS_DEFER_BOOT__ = true;
      window.__TORNUS_DEFAULT_SCENARIO__ = ${JSON.stringify(defaultScenario)};
      (function () {
        var shown = false;
        function showBootFallback(reason) {
          if (shown || (window.__TORNUS_CORE__ && window.__TORNUS_CORE__.graphics && window.__TORNUS_CORE__.graphics.isReady())) return;
          shown = true;
          var card = document.createElement('div');
          card.setAttribute('role', 'alert');
          card.style.cssText = 'position:fixed;inset:0;z-index:99999;display:grid;place-items:center;background:rgba(6,10,16,0.92);color:#e2e8f0;font:14px/1.55 system-ui,sans-serif;padding:24px;text-align:center';
          var box = document.createElement('div');
          box.style.cssText = 'max-width:520px;padding:24px 28px;border:1px solid rgba(148,163,184,0.3);border-radius:14px;background:#0f172a';
          var h = document.createElement('h2');
          h.style.cssText = 'margin:0 0 10px;font-size:18px;color:#f8fafc';
          h.textContent = 'WebGPU World Did Not Finish Starting';
          var p1 = document.createElement('p');
          p1.style.cssText = 'margin:0 0 8px;color:#cbd5e1';
          p1.textContent = !('gpu' in navigator)
            ? 'This browser does not expose WebGPU. Open this file in a current desktop Chrome, Edge, or Safari 26+ browser.'
            : 'The graphics adapter took too long or encountered a startup error. Reloading will automatically boot in Safe Balanced Mode.';
          var p2 = document.createElement('p');
          p2.style.cssText = 'margin:0 0 16px;font-size:12px;color:#94a3b8';
          p2.textContent = String(reason || '');
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.style.cssText = 'padding:8px 18px;border:1px solid #38bdf8;border-radius:999px;background:#0369a1;color:#f0f9ff;font:inherit;cursor:pointer';
          btn.textContent = 'Reload in Safe Balanced Mode';
          btn.onclick = function () {
            try { localStorage.setItem('tornus.webgpu.loading.v1', JSON.stringify({ since: Date.now() })); } catch (e) {}
            location.reload();
          };
          box.append(h, p1, p2, btn);
          card.appendChild(box);
          document.body.appendChild(card);
        }
        if (!('gpu' in navigator)) {
          addEventListener('DOMContentLoaded', function () { showBootFallback('navigator.gpu is unavailable'); });
        } else {
          setTimeout(function () { showBootFallback('WebGPU renderer did not become ready within 45s'); }, 45000);
        }
      })();
    </script>
    <script id="tornus-standalone-assets" type="text/plain">${assetBase64}</script>
    <script type="module">
${safeJs}
    </script>
  </body>
</html>
`;

  const emptyShellBytes = Buffer.byteLength(renderHtml(""), "utf-8");
  const availAssetBase64Bytes = Math.max(0, maxBytes - emptyShellBytes);
  // Base64 expands n bytes to ceil(n / 3) * 4 bytes; keep a 4 KB safety cushion for final level-9 gzip variance
  const maxGzipBytes = Math.max(0, Math.floor((availAssetBase64Bytes * 3) / 4) - 4096);

  const selected: PreparedCandidateBundle[] = [];
  const selectedDatasets: Array<{ url: string; file: PackedBinaryFile }> = [];
  const embeddedAssets: string[] = [];
  const skippedAssets: string[] = [...unresolvedRefs];
  let runningGzipEst = 1024; // Reserve 1 KB for JSON header

  // Embed referenced /api/tornus/datasets/<bankId>/<...file> assets (such as .spz/.ply/.geojson) before optional PBR textures
  const datasetsRoot = path.resolve(repoRoot, ".tornus-datasets");
  for (const dsUrl of referencedDatasetUrls) {
    const prefix = "/api/tornus/datasets/";
    if (!dsUrl.startsWith(prefix)) continue;
    const relParts = dsUrl
      .slice(prefix.length)
      .split("/")
      .filter(Boolean)
      .map((s) => decodeURIComponent(s));
    if (relParts.length < 2) continue;
    const absPath = path.resolve(datasetsRoot, ...relParts);
    if (!absPath.startsWith(datasetsRoot + path.sep) || !fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      skippedAssets.push(dsUrl);
      continue;
    }
    const buf = fs.readFileSync(absPath);
    const key = `__dataset__/${relParts.join("/")}`;
    const packedFile: PackedBinaryFile = { key, mime: mimeForPath(absPath), data: buf };
    const dsEst = estimateSingleBundleGzipBytes([packedFile], []);
    if (runningGzipEst + dsEst <= maxGzipBytes) {
      selectedDatasets.push({ url: dsUrl, file: packedFile });
      embeddedAssets.push(dsUrl);
      runningGzipEst += dsEst;
    } else {
      skippedAssets.push(dsUrl);
    }
  }

  for (const cand of preparedCandidates) {
    const fullEst = estimateSingleBundleGzipBytes(cand.binaryFiles, cand.gltfFiles);
    if (runningGzipEst + fullEst <= maxGzipBytes) {
      selected.push(cand);
      embeddedAssets.push(cand.entry.id);
      runningGzipEst += fullEst;
      continue;
    }

    // For PBR textures, try compact diffuse+normal variant before skipping
    if (cand.compactVariant) {
      const compactEst = estimateSingleBundleGzipBytes(cand.compactVariant.binaryFiles, []);
      if (runningGzipEst + compactEst <= maxGzipBytes) {
        const compactCand: PreparedCandidateBundle = {
          ...cand,
          entry: {
            ...cand.entry,
            urlKeys: cand.compactVariant.urlKeys,
            files: cand.compactVariant.binaryFiles.map((f) => f.key),
            totalBytes: cand.compactVariant.rawBytes,
          },
          binaryFiles: cand.compactVariant.binaryFiles,
          rawBytes: cand.compactVariant.rawBytes,
        };
        selected.push(compactCand);
        embeddedAssets.push(cand.entry.id);
        runningGzipEst += compactEst;
        continue;
      }
    }

    skippedAssets.push(cand.entry.id);
  }

  let finalRawBytes = 0;
  let finalGzipBuf: Buffer = Buffer.alloc(0);
  while (selected.length > 0 || selectedDatasets.length > 0) {
    const packed = serializeAssetArchive(selected, 6, selectedDatasets);
    if (packed.gzipBuffer.length <= maxGzipBytes) {
      finalRawBytes = packed.rawBuffer.length;
      finalGzipBuf = packed.gzipBuffer;
      break;
    }
    if (selected.length > 0) {
      const popped = selected.pop()!;
      const idx = embeddedAssets.lastIndexOf(popped.entry.id);
      if (idx >= 0) embeddedAssets.splice(idx, 1);
      skippedAssets.push(popped.entry.id);
    } else {
      const poppedDs = selectedDatasets.pop()!;
      const idx = embeddedAssets.lastIndexOf(poppedDs.url);
      if (idx >= 0) embeddedAssets.splice(idx, 1);
      skippedAssets.push(poppedDs.url);
    }
  }

  const assetBase64 = finalGzipBuf.length > 0 ? finalGzipBuf.toString("base64") : "";
  const html = renderHtml(assetBase64);
  const byteLength = Buffer.byteLength(html, "utf-8");

  if (byteLength >= STANDALONE_HTML_HARD_LIMIT_BYTES) {
    throw new Error(
      `Standalone HTML export (${(byteLength / (1024 * 1024)).toFixed(2)} MB) exceeded 12 MB ceiling.`
    );
  }

  return {
    html,
    byteLength,
    jsBytes,
    assetRawBytes: finalRawBytes,
    assetGzipBytes: finalGzipBuf.length,
    embeddedAssets,
    skippedAssets,
    defaultScenario,
    includesGaussianSplatsRuntime: usesGaussianSplats,
  };
}
