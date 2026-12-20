import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { classifyPath, loadManifest, type TornusManifest } from "./manifest";

export type ContextLayer = "layer1_capability" | "layer2_malleable";
export type MalleableSublayer = "layer2a_content" | "layer2b_systems";

export interface PackedFile {
  relPath: string;
  absPath: string;
  layer: ContextLayer;
  sublayer?: MalleableSublayer;
  group: string;
  bytes: number;
  estTokens: number;
  sha256: string;
}

export interface LayerStats {
  files: number;
  bytes: number;
  estTokens: number;
  groups: Record<string, { files: number; bytes: number; estTokens: number }>;
}

export interface PackedContext {
  mode: "world" | "wrap";
  rootDir: string;
  malleablePrefix: string;
  manifest: TornusManifest | null;
  prefixHash: string;
  text: string;
  totalFiles: number;
  totalBytes: number;
  estTokens: number;
  excludedStats: {
    filesSkipped: number;
    bytesSkipped: number;
    reasons: string[];
  };
  layers: {
    layer1_capability: LayerStats;
    layer2_malleable: LayerStats;
    layer2b_systems: LayerStats;
    layer2a_content: LayerStats;
  };
  files: PackedFile[];
}

const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".d.ts",
  ".json",
  ".html",
  ".css",
  ".scss",
  ".glsl",
  ".vert",
  ".frag",
  ".wgsl",
  ".md",
  ".txt",
  ".toml",
  ".yaml",
  ".yml",
  ".py",
  ".rs",
  ".go",
  ".lua",
  ".gd",
  ".cs",
  ".swift",
  ".kt",
  ".java",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".rb",
  ".sh",
  ".sql",
  ".xml",
  ".ini",
  ".cfg",
  ".csv",
  ".geojson",
  ".gpx",
  ".kml",
  ".prj",
  ".wkt",
]);

const ALWAYS_SKIP_DIRS = new Set([
  ".git",
  "dist",
  "build",
  ".vite",
  ".next",
  ".nuxt",
  ".tornus-cache",
  ".tornus-sessions",
  ".tornus-datasets",
  "coverage",
  "__pycache__",
  ".venv",
]);

const ALWAYS_SKIP_FILES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  ".DS_Store",
  ".env",
  ".env.local",
  ".local.toml",
]);

/** Conservative code token estimator (~3.65 bytes/token for JS/TS source). */
export function estimateCodeTokens(bytes: number): number {
  return Math.ceil(bytes / 3.65);
}

function isTextFile(filePath: string): boolean {
  if (filePath.endsWith(".d.ts")) return true;
  if (filePath.endsWith(".min.js") || filePath.endsWith(".min.css") || filePath.endsWith(".map")) {
    return false;
  }
  const ext = path.extname(filePath).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
}

function walkFiles(
  dir: string,
  opts: {
    skipNodeModules?: boolean;
    maxFileBytes?: number;
    excludedCounter: { files: number; bytes: number };
  }
): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];

  function visit(current: string) {
    const entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (ALWAYS_SKIP_DIRS.has(entry.name)) continue;
        if (opts.skipNodeModules && entry.name === "node_modules") continue;
        visit(full);
      } else if (entry.isFile()) {
        const stat = fs.statSync(full);
        if (ALWAYS_SKIP_FILES.has(entry.name) || !isTextFile(full)) {
          opts.excludedCounter.files++;
          opts.excludedCounter.bytes += stat.size;
          continue;
        }
        if (opts.maxFileBytes && stat.size > opts.maxFileBytes) {
          opts.excludedCounter.files++;
          opts.excludedCounter.bytes += stat.size;
          continue;
        }
        results.push(full);
      }
    }
  }

  visit(dir);
  return results;
}

function makeEmptyLayerStats(): LayerStats {
  return { files: 0, bytes: 0, estTokens: 0, groups: {} };
}

function recordLayerFile(stats: LayerStats, f: PackedFile): void {
  stats.files++;
  stats.bytes += f.bytes;
  stats.estTokens += f.estTokens;
  const g = (stats.groups[f.group] ??= { files: 0, bytes: 0, estTokens: 0 });
  g.files++;
  g.bytes += f.bytes;
  g.estTokens += f.estTokens;
}

function buildFileEntry(
  rootDir: string,
  absPath: string,
  layer: ContextLayer,
  group: string,
  displayRelPath?: string,
  sublayer?: MalleableSublayer
): { meta: PackedFile; content: string } {
  const content = fs.readFileSync(absPath, "utf-8");
  const bytes = Buffer.byteLength(content, "utf-8");
  const relPath = (displayRelPath ?? path.relative(rootDir, absPath)).split(path.sep).join("/");
  const sha256 = crypto.createHash("sha256").update(content).digest("hex").slice(0, 12);
  return {
    meta: {
      relPath,
      absPath,
      layer,
      ...(sublayer ? { sublayer } : {}),
      group,
      bytes,
      estTokens: estimateCodeTokens(bytes),
      sha256,
    },
    content,
  };
}

function extractCompactExports(content: string): string {
  const names: string[] = [];
  const re = /\bexport\s+(?:async\s+)?(?:function|class|const|interface|type)\s+([A-Za-z0-9_]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null && names.length < 8) {
    names.push(m[1]);
  }
  return names.length > 0 ? ` exports=[${names.join(",")}]` : "";
}

function formatManifestAndBlocks(
  mode: "world" | "wrap",
  malleablePrefix: string,
  items: Array<{ meta: PackedFile; content: string }>
): string {
  const l1 = items.filter((i) => i.meta.layer === "layer1_capability");
  const l2 = items.filter((i) => i.meta.layer === "layer2_malleable");

  // CRITICAL PREFIX-CACHE INVARIANT:
  // Layer 1 (frozen engine & capability surface) MUST come first with ZERO Layer-2 counts or filenames above it!
  // Sequential IDs ([L1-0001]..[L1-N] and [L2-001]..[L2-M]) follow Andrew's subq-benchmarks Seq: 1..N finding
  // that sequential indexing sharpens Savant's sparse attention and reduces reasoning overhead across 1M+ tokens
  // while keeping Layer 1 100% byte-identical from byte 0 whenever Layer 2 grows!
  const l1Tag = (idx: number) => `L1-${String(idx + 1).padStart(4, "0")}`;
  const l2Tag = (idx: number) => `L2-${String(idx + 1).padStart(3, "0")}`;

  const l1Header = [
    `# TORNUS FROZEN TURN-1 CONTEXT SNAPSHOT (${mode.toUpperCase()} MODE)`,
    `# Architecture: Stratified Context (Layer 0 opaque substrate excluded; Layer 1 frozen capability surface; Layer 2 malleable application surface)`,
    `# Editable target prefix: ${malleablePrefix}`,
    ``,
    `## FILE INDEX (LAYER 1 — FROZEN ENGINE & CAPABILITY SURFACE: ${l1.length} files)`,
    ...l1.map((i, idx) => {
      const exp = i.meta.group === "tornus-runtime-sdk" ? extractCompactExports(i.content) : "";
      return `- [${l1Tag(idx)}] ${i.meta.relPath} [${i.meta.group}]${exp}`;
    }),
    ``,
  ].join("\n");

  const l1Blocks = l1.map(
    (item, idx) =>
      `=== FILE [${l1Tag(idx)}]: ${item.meta.relPath} [layer=${item.meta.layer} group=${item.meta.group}] ===\n${item.content}\n=== END FILE [${l1Tag(idx)}]: ${item.meta.relPath} ===`
  );

  const l2Header = [
    `## FILE INDEX (LAYER 2 — MALLEABLE APPLICATION SURFACE: ${l2.length} files)`,
    ...l2.map((i, idx) => `- [${l2Tag(idx)}] ${i.meta.relPath} [${i.meta.sublayer ?? "layer2a_content"}] (${i.meta.bytes} bytes)${extractCompactExports(i.content)}`),
    ``,
  ].join("\n");

  const l2Blocks = l2.map(
    (item, idx) =>
      `=== FILE [${l2Tag(idx)}]: ${item.meta.relPath} [layer=${item.meta.sublayer ?? item.meta.layer} group=${item.meta.group}] ===\n${item.content}\n=== END FILE [${l2Tag(idx)}]: ${item.meta.relPath} ===`
  );

  return [l1Header, ...l1Blocks, l2Header, ...l2Blocks].join("\n\n");
}

/**
 * Pack Stratified Context for World Mode (Layer 1 = Three.js core + JSM shaders/sky/water/bloom/controls +
 * Cannon-es physics + Tone.js procedural audio + Tornus Runtime SDK; Layer 2 = world/src/modules/* + main.ts).
 */
export function packWorldContext(
  repoRoot: string,
  targetMaxTokens = 1_850_000
): PackedContext {
  const manifest = loadManifest(repoRoot);
  const excludedCounter = { files: 0, bytes: 0 };
  const items: Array<{ meta: PackedFile; content: string }> = [];
  const seen = new Set<string>();
  let runningTokens = 0;

  // Reserve explicit headroom for Layer 2 so Layer 1's file set is 100% invariant across Layer-2 growth
  const layer1MaxTokens = Math.max(200_000, targetMaxTokens - 120_000);
  let layer1Tokens = 0;

  const pushFiles = (
    absPaths: string[],
    layer: ContextLayer,
    group: string,
    enforceBudget: boolean
  ) => {
    for (const abs of absPaths) {
      if (seen.has(abs)) continue;
      const rel = path.relative(repoRoot, abs).split(path.sep).join("/");
      let sublayer: MalleableSublayer | undefined;
      if (layer === "layer2_malleable") {
        const cls = manifest ? classifyPath(rel, manifest) : "layer2a";
        sublayer = cls === "layer2b" ? "layer2b_systems" : "layer2a_content";
      }
      const entry = buildFileEntry(repoRoot, abs, layer, group, undefined, sublayer);
      if (enforceBudget && layer === "layer1_capability" && layer1Tokens + entry.meta.estTokens > layer1MaxTokens) {
        excludedCounter.files++;
        excludedCounter.bytes += entry.meta.bytes;
        continue;
      }
      if (enforceBudget && runningTokens + entry.meta.estTokens > targetMaxTokens) {
        excludedCounter.files++;
        excludedCounter.bytes += entry.meta.bytes;
        continue;
      }
      seen.add(abs);
      runningTokens += entry.meta.estTokens;
      if (layer === "layer1_capability") layer1Tokens += entry.meta.estTokens;
      items.push(entry);
    }
  };

  // 1. Always pack Layer 2 malleable world files FIRST into budget accounting (100% guaranteed included)
  const worldHtml = path.join(repoRoot, "world/index.html");
  if (fs.existsSync(worldHtml)) {
    pushFiles([worldHtml], "layer2_malleable", "world-shell", false);
  }
  const worldMain = path.join(repoRoot, "world/src/main.ts");
  if (fs.existsSync(worldMain)) {
    pushFiles([worldMain], "layer2_malleable", "world-entry", false);
  }
  pushFiles(
    walkFiles(path.join(repoRoot, "world/src/modules"), {
      skipNodeModules: true,
      excludedCounter,
    }),
    "layer2_malleable",
    "world-modules",
    false
  );

  // 2. Always pack Tornus Runtime SDK (Layer 1 — core contracts, Snap/LLM/Knowledge bridge, audio, builders)
  pushFiles(
    walkFiles(path.join(repoRoot, "world/src/runtime"), {
      skipNodeModules: true,
      excludedCounter,
    }),
    "layer1_capability",
    "tornus-runtime-sdk",
    false
  );

  // 3. Curated Three.js JSM capability modules (Sky, Water, Postprocessing/Bloom, Shaders, Controls, Geometries, Lights)
  const jsmGroups = [
    "objects",
    "postprocessing",
    "shaders",
    "controls",
    "environments",
    "geometries",
    "lights",
    "helpers",
    "lines",
    "curves",
    "materials",
    "modifiers",
    "utils",
    "csm",
    "effects",
    "misc",
  ];
  for (const sub of jsmGroups) {
    pushFiles(
      walkFiles(path.join(repoRoot, "node_modules/three/examples/jsm", sub), {
        maxFileBytes: 250_000,
        excludedCounter,
      }),
      "layer1_capability",
      `three-jsm-${sub}`,
      true
    );
  }

  // 4. Cannon-es 3D physics TypeScript declarations & source
  const cannonDir = path.join(repoRoot, "node_modules/cannon-es/dist");
  const cannonFiles = walkFiles(cannonDir, { maxFileBytes: 450_000, excludedCounter }).filter(
    (p) => p.endsWith(".d.ts") || p.endsWith("cannon-es.js")
  );
  pushFiles(cannonFiles, "layer1_capability", "cannon-es-physics", true);

  // 5. Tone.js procedural WebAudio instruments, effects, and sources
  const toneGroups = ["instrument", "effect", "source", "component"];
  for (const sub of toneGroups) {
    pushFiles(
      walkFiles(path.join(repoRoot, "node_modules/tone/build/esm", sub), {
        maxFileBytes: 120_000,
        excludedCounter,
      }),
      "layer1_capability",
      `tone-audio-${sub}`,
      true
    );
  }

  // 6. Full readable Three.js engine core (node_modules/three/src/)
  pushFiles(
    walkFiles(path.join(repoRoot, "node_modules/three/src"), {
      maxFileBytes: 350_000,
      excludedCounter,
    }),
    "layer1_capability",
    "three-core-src",
    true
  );

  const l1Stats = makeEmptyLayerStats();
  const l2Stats = makeEmptyLayerStats();
  const l2bStats = makeEmptyLayerStats();
  const l2aStats = makeEmptyLayerStats();
  for (const { meta } of items) {
    if (meta.layer === "layer1_capability") {
      recordLayerFile(l1Stats, meta);
    } else {
      recordLayerFile(l2Stats, meta);
      recordLayerFile(meta.sublayer === "layer2b_systems" ? l2bStats : l2aStats, meta);
    }
  }

  const text = formatManifestAndBlocks("world", "world/src/", items);
  const totalBytes = Buffer.byteLength(text, "utf-8");
  const prefixHash = crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);

  return {
    mode: "world",
    rootDir: repoRoot,
    malleablePrefix: "world/src/",
    manifest,
    prefixHash,
    text,
    totalFiles: items.length,
    totalBytes,
    estTokens: estimateCodeTokens(totalBytes),
    excludedStats: {
      filesSkipped: excludedCounter.files,
      bytesSkipped: excludedCounter.bytes,
      reasons: [
        "Layer 0 excluded: WebGL driver, bundler internals (.vite/dist), binary/wasm vendor libs (three/examples/jsm/libs 9.3MB), minified bundles (three/build), lockfiles",
      ],
    },
    layers: {
      layer1_capability: l1Stats,
      layer2_malleable: l2Stats,
      layer2b_systems: l2bStats,
      layer2a_content: l2aStats,
    },
    files: items.map((i) => i.meta),
  };
}

/**
 * Pack Stratified Context for Mode 2: Existing-App Wrap Mode (`tornus wrap <targetDir>`).
 * Packs the target application's entire source tree into Layer 2, configs/types into Layer 1,
 * and proactively preloads optional `--knowledge` dirs/files (SDKs, platform docs, domain corpora)
 * into the remaining Layer 1 budget up to `targetMaxTokens`.
 */
export function packWrappedAppContext(
  targetDir: string,
  targetMaxTokens = 3_400_000,
  knowledgePaths: string[] = []
): PackedContext {
  const absTarget = path.resolve(targetDir);
  if (!fs.existsSync(absTarget)) {
    throw new Error(`Target app directory not found: ${absTarget}`);
  }
  const manifest = loadManifest(absTarget);
  const excludedCounter = { files: 0, bytes: 0 };
  const allFiles = walkFiles(absTarget, {
    skipNodeModules: true,
    maxFileBytes: 400_000,
    excludedCounter,
  });

  const items: Array<{ meta: PackedFile; content: string }> = [];
  const seen = new Set<string>();
  let runningTokens = 0;

  for (const abs of allFiles) {
    const rel = path.relative(absTarget, abs).split(path.sep).join("/");
    let layer: ContextLayer;
    let sublayer: MalleableSublayer | undefined;

    if (manifest) {
      const cls = classifyPath(rel, manifest);
      if (cls === "layer0") {
        excludedCounter.files++;
        excludedCounter.bytes += fs.statSync(abs).size;
        continue;
      }
      if (cls === "layer1") {
        layer = "layer1_capability";
      } else if (cls === "layer2b") {
        layer = "layer2_malleable";
        sublayer = "layer2b_systems";
      } else if (cls === "layer2a") {
        layer = "layer2_malleable";
        sublayer = "layer2a_content";
      } else {
        const fallbackFrozen =
          rel.endsWith(".d.ts") ||
          rel === "package.json" ||
          rel === "tornus.json" ||
          rel.startsWith("tsconfig") ||
          rel.startsWith("vite.config") ||
          rel.endsWith(".md");
        layer = fallbackFrozen ? "layer1_capability" : "layer2_malleable";
        if (layer === "layer2_malleable") sublayer = "layer2a_content";
      }
    } else {
      const isConfigOrTypes =
        rel.endsWith(".d.ts") ||
        rel === "package.json" ||
        rel.startsWith("tsconfig") ||
        rel.startsWith("vite.config") ||
        rel.endsWith(".md");
      layer = isConfigOrTypes ? "layer1_capability" : "layer2_malleable";
      if (layer === "layer2_malleable") sublayer = "layer2a_content";
    }

    const group =
      layer === "layer1_capability"
        ? "app-frozen-layer1"
        : sublayer === "layer2b_systems"
          ? "app-systems-2b"
          : rel.includes("/")
            ? rel.split("/")[0]
            : "root";

    const entry = buildFileEntry(absTarget, abs, layer, group, undefined, sublayer);
    if (runningTokens + entry.meta.estTokens > targetMaxTokens) {
      excludedCounter.files++;
      excludedCounter.bytes += entry.meta.bytes;
      continue;
    }
    seen.add(abs);
    runningTokens += entry.meta.estTokens;
    items.push(entry);
  }

  // Merge optional CLI --knowledge paths with any manifest-declared knowledge packs
  const combinedKnowledge = [
    ...(manifest?.knowledge ?? []).map((kp) => path.resolve(absTarget, kp)),
    ...knowledgePaths.map((kp) => path.resolve(kp)),
  ];

  // Proactively preload optional external knowledge/SDK packs into leftover Layer 1 budget
  for (const absPack of combinedKnowledge) {
    if (!fs.existsSync(absPack)) {
      throw new Error(`Knowledge pack path not found: ${absPack}`);
    }
    const stat = fs.statSync(absPack);
    const packName = path.basename(absPack);
    const packFiles = stat.isDirectory()
      ? walkFiles(absPack, { skipNodeModules: false, maxFileBytes: 350_000, excludedCounter })
      : [absPack];

    for (const pf of packFiles) {
      if (seen.has(pf)) continue;
      const relInside = stat.isDirectory()
        ? path.posix.join(`@knowledge/${packName}`, path.relative(absPack, pf).split(path.sep).join("/"))
        : `@knowledge/${packName}`;
      const entry = buildFileEntry(absTarget, pf, "layer1_capability", `knowledge:${packName}`, relInside);
      if (runningTokens + entry.meta.estTokens > targetMaxTokens) {
        excludedCounter.files++;
        excludedCounter.bytes += entry.meta.bytes;
        continue;
      }
      seen.add(pf);
      runningTokens += entry.meta.estTokens;
      items.push(entry);
    }
  }

  const l1Stats = makeEmptyLayerStats();
  const l2Stats = makeEmptyLayerStats();
  const l2bStats = makeEmptyLayerStats();
  const l2aStats = makeEmptyLayerStats();
  for (const { meta } of items) {
    if (meta.layer === "layer1_capability") {
      recordLayerFile(l1Stats, meta);
    } else {
      recordLayerFile(l2Stats, meta);
      recordLayerFile(meta.sublayer === "layer2b_systems" ? l2bStats : l2aStats, meta);
    }
  }

  const text = formatManifestAndBlocks("wrap", "", items);
  const totalBytes = Buffer.byteLength(text, "utf-8");
  const prefixHash = crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);

  return {
    mode: "wrap",
    rootDir: absTarget,
    malleablePrefix: "",
    manifest,
    prefixHash,
    text,
    totalFiles: items.length,
    totalBytes,
    estTokens: estimateCodeTokens(totalBytes),
    excludedStats: {
      filesSkipped: excludedCounter.files,
      bytesSkipped: excludedCounter.bytes,
      reasons: [
        "Layer 0 excluded: node_modules, .git, dist/build, lockfiles, sourcemaps, minified bundles, binary assets",
      ],
    },
    layers: {
      layer1_capability: l1Stats,
      layer2_malleable: l2Stats,
      layer2b_systems: l2bStats,
      layer2a_content: l2aStats,
    },
    files: items.map((i) => i.meta),
  };
}
