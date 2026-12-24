import fs from "node:fs";
import path from "node:path";

export type MalleabilityTier = "content" | "systems";
export type StratifiedLayer = "layer0" | "layer1" | "layer2b" | "layer2a" | "unclassified";

export interface SpxfBankConfig {
  id?: string;
  label: string;
  paths: string[];
  maxTokens?: number;
}

/**
 * Optional declarative capability contract telling Tornus what rendering, asset, and geospatial
 * primitives a wrapped application supports (zero cost for non-3D apps; unlocks automatic CC0 PBR
 * textures, polycount-safe GLTF models, GPU instancing, and real-world DEM/GIS grounding for 3D apps).
 */
export interface TornusCapabilities {
  renderer?: "threejs" | "webgpu-custom" | "webgl-custom" | "canvas2d" | "dom" | "blender" | "unreal" | "godot" | "unity";
  pbrTextures?: boolean;
  gltfModels?: boolean;
  gpuInstancing?: boolean;
  foliageScatter?: boolean;
  realTerrainDem?: boolean;
  /** True when the host can load engine-neutral rigged `.glb` characters from `/api/tornus/character/compile`. */
  characterGlb?: boolean;
  /** True when the host supports batched Snap crowd coordination via `/api/npc/decide-batch`. */
  npcCrowd?: boolean;
  /** True when the host can consume local multilingual neural audio & viseme JSON via `/api/npc/tts`. */
  multilingualTts?: boolean;
  /** True when the host runtime can render an unbiased path-traced reference oracle (WebGPUPathTracer, Cycles, Unreal Path Tracer). */
  pathTracing?: boolean;
  /** Short target-specific API hint shown to Savant when pre-fetched PBR/GLTF assets are handed off. */
  assetApiHint?: string;
}

export interface TornusLookDevManifestConfig {
  maxPasses?: number;
  targetScore?: number;
  usePathTraceOracle?: boolean;
  referenceSamples?: number;
  maxUsd?: number;
  visionProvider?: "auto" | "none" | "gemini" | "openai" | "anthropic" | "openai-compatible";
  visionModel?: string;
}

export interface TornusManifest {
  /** Human-readable name of the malleable application. */
  name: string;
  description?: string;
  mode?: "world" | "wrap" | "generic";
  /**
   * Default malleability tier when the app launches:
   * - "content": Layer 2A only (content, tuning, UI, spawning — protects core systems in 2B)
   * - "systems": Layer 2A + Layer 2B unlocked (full structural/mechanics reshaping)
   */
  defaultTier: MalleabilityTier;
  layers: {
    /** Excluded from context (0 tokens): binaries, caches, opaque drivers. */
    layer0_exclude: string[];
    /** Frozen read-only in Turn-1 cache (never editable by live mutations). */
    layer1_frozen: string[];
    /** Deeper mechanics, architecture, schema & world substrate (editable in "systems" tier). */
    layer2b_systems: string[];
    /** Everyday content, gameplay modules, tuning & UI (always editable in Layer 2). */
    layer2a_content: string[];
  };
  /** Optional proactive knowledge/SDK paths preloaded into leftover Layer 1 context. */
  knowledge?: string[];
  /** Optional Staged Prefix Fusion (SPxF) standby specialist banks loaded on demand when the user activates SPxF. */
  spxf?: {
    banks: SpxfBankConfig[];
  };
  /** Optional renderer & asset capability contract (auto-inferred when omitted). */
  capabilities?: TornusCapabilities;
  /** Optional closed-loop Look-Dev defaults (passes, target quality score, path-tracer oracle, budget). */
  lookdev?: TornusLookDevManifestConfig;
  /** Optional language-agnostic pre-commit verification command (e.g. "python3 -m py_compile", "cargo check"). */
  verify?: {
    command: string;
    timeoutMs?: number;
  };
  /** Runtime host adapter configuration (browser Vite HMR, generic local HTTP runtime, proxy dev-server, or noop). */
  adapter?: {
    type: "vite" | "proxy" | "http" | "noop";
    stateUrl?: string;
    reloadUrl?: string;
    probeUrl?: string;
    targetUrl?: string;
    devCommand?: string;
    devCwd?: string;
    devEnv?: Record<string, string>;
  };
}

export interface EditPermissionCheck {
  allowed: boolean;
  layer: StratifiedLayer;
  reason?: string;
}

function normalizeRel(relPath: string): string {
  return path.posix.normalize(relPath.replace(/\\/g, "/")).replace(/^\/+/, "");
}

/**
 * Match a POSIX relative path against a clean glob/prefix pattern:
 * - trailing "/" matches the directory and anything inside it
 * - "**" matches zero or more path segments
 * - "*" matches any single-segment characters except "/"
 */
export function matchLayerPattern(relPath: string, rawPattern: string): boolean {
  const normPath = normalizeRel(relPath);
  const pattern = rawPattern.replace(/\\/g, "/").trim().replace(/^\/+/, "");
  if (!pattern) return false;

  if (pattern.endsWith("/")) {
    const prefix = pattern.slice(0, -1);
    return normPath === prefix || normPath.startsWith(prefix + "/");
  }

  // Convert glob pattern cleanly to RegExp
  let rx = "^";
  let i = 0;
  while (i < pattern.length) {
    if (pattern[i] === "*" && pattern[i + 1] === "*") {
      if (pattern[i + 2] === "/") {
        rx += "(?:.*/)?";
        i += 3;
      } else {
        rx += ".*";
        i += 2;
      }
    } else if (pattern[i] === "*") {
      rx += "[^/]*";
      i += 1;
    } else {
      rx += pattern[i].replace(/[.+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
    }
  }
  rx += "$";
  return new RegExp(rx).test(normPath);
}

function matchesAny(relPath: string, patterns: string[]): boolean {
  for (const p of patterns) {
    if (matchLayerPattern(relPath, p)) return true;
  }
  return false;
}

/**
 * Classify a relative file path into Tornus's 4-tier stratified architecture.
 * Strictest boundary wins: layer0 -> layer1 -> layer2b -> layer2a -> unclassified.
 */
export function classifyPath(relPath: string, manifest: TornusManifest): StratifiedLayer {
  const norm = normalizeRel(relPath);
  if (matchesAny(norm, manifest.layers.layer0_exclude)) return "layer0";
  if (matchesAny(norm, manifest.layers.layer1_frozen)) return "layer1";
  if (matchesAny(norm, manifest.layers.layer2b_systems)) return "layer2b";
  if (matchesAny(norm, manifest.layers.layer2a_content)) return "layer2a";
  return "unclassified";
}

/**
 * Enforce declarative Layer 1 / Layer 2B / Layer 2A edit permissions before a patch touches disk.
 */
export function checkEditPermission(
  relPath: string,
  manifest: TornusManifest,
  activeTier: MalleabilityTier
): EditPermissionCheck {
  const norm = normalizeRel(relPath);
  const layer = classifyPath(norm, manifest);

  if (layer === "layer0") {
    return {
      allowed: false,
      layer,
      reason: `Path "${norm}" is in Layer 0 (excluded substrate) per tornus.json and cannot be modified.`,
    };
  }
  if (layer === "layer1") {
    return {
      allowed: false,
      layer,
      reason: `Path "${norm}" is locked in Layer 1 (frozen engine/invariants) per tornus.json and cannot be modified.`,
    };
  }
  if (layer === "layer2b") {
    if (activeTier === "systems") {
      return { allowed: true, layer };
    }
    return {
      allowed: false,
      layer,
      reason: `Path "${norm}" is in Layer 2B (Systems/Mechanics). Active malleability tier is "content" (Layer 2A only) — switch to "systems" (Full 2A+2B) to reshape core mechanics or structure.`,
    };
  }
  if (layer === "layer2a") {
    return { allowed: true, layer };
  }

  return {
    allowed: false,
    layer,
    reason: `Path "${norm}" is outside the malleable Layer 2A/2B rules declared in tornus.json.`,
  };
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.map((x) => String(x).trim()).filter(Boolean);
}

/**
 * Load and validate `<rootDir>/tornus.json` if present. Returns null if the repo has no manifest.
 */
export function loadManifest(rootDir: string): TornusManifest | null {
  const manifestPath = path.join(path.resolve(rootDir), "tornus.json");
  if (!fs.existsSync(manifestPath)) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
  } catch (err) {
    throw new Error(
      `Invalid JSON in ${manifestPath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!raw || typeof raw !== "object") {
    throw new Error(`Invalid tornus.json at ${manifestPath}: root must be a JSON object.`);
  }
  const obj = raw as Record<string, unknown>;
  const layersObj = (obj.layers && typeof obj.layers === "object"
    ? obj.layers
    : {}) as Record<string, unknown>;

  const rawTier = String(obj.defaultTier ?? "systems").toLowerCase();
  const defaultTier: MalleabilityTier = rawTier === "content" ? "content" : "systems";

  const rawMode = obj.mode ? String(obj.mode).toLowerCase() : undefined;
  const mode: TornusManifest["mode"] =
    rawMode === "world" || rawMode === "wrap" || rawMode === "generic" ? rawMode : undefined;

  let verify: TornusManifest["verify"];
  if (obj.verify && typeof obj.verify === "object") {
    const v = obj.verify as Record<string, unknown>;
    if (typeof v.command === "string" && v.command.trim()) {
      verify = {
        command: v.command.trim(),
        timeoutMs: typeof v.timeoutMs === "number" && v.timeoutMs > 0 ? v.timeoutMs : 20_000,
      };
    }
  }

  let adapter: TornusManifest["adapter"];
  if (obj.adapter && typeof obj.adapter === "object") {
    const a = obj.adapter as Record<string, unknown>;
    const t = String(a.type ?? "vite").toLowerCase();
    let devEnv: Record<string, string> | undefined;
    if (a.devEnv && typeof a.devEnv === "object" && !Array.isArray(a.devEnv)) {
      const entries = Object.entries(a.devEnv as Record<string, unknown>)
        .filter(([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")
        .map(([k, v]) => [k, String(v)] as const);
      if (entries.length > 0) devEnv = Object.fromEntries(entries);
    }
    adapter = {
      type: t === "http" || t === "noop" || t === "proxy" ? t : "vite",
      stateUrl: typeof a.stateUrl === "string" && a.stateUrl.trim() ? a.stateUrl.trim() : undefined,
      reloadUrl: typeof a.reloadUrl === "string" && a.reloadUrl.trim() ? a.reloadUrl.trim() : undefined,
      probeUrl: typeof a.probeUrl === "string" && a.probeUrl.trim() ? a.probeUrl.trim() : undefined,
      targetUrl: typeof a.targetUrl === "string" && a.targetUrl.trim() ? a.targetUrl.trim() : undefined,
      devCommand: typeof a.devCommand === "string" && a.devCommand.trim() ? a.devCommand.trim() : undefined,
      devCwd: typeof a.devCwd === "string" && a.devCwd.trim() ? a.devCwd.trim() : undefined,
      ...(devEnv ? { devEnv } : {}),
    };
  }

  let spxf: TornusManifest["spxf"];
  if (obj.spxf && typeof obj.spxf === "object") {
    const s = obj.spxf as Record<string, unknown>;
    if (Array.isArray(s.banks)) {
      const banks: SpxfBankConfig[] = [];
      for (const rawBank of s.banks) {
        if (!rawBank || typeof rawBank !== "object") continue;
        const b = rawBank as Record<string, unknown>;
        const paths = asStringArray(b.paths);
        if (paths.length === 0) continue;
        const label = typeof b.label === "string" && b.label.trim() ? b.label.trim() : `Bank ${banks.length + 1}`;
        const id = typeof b.id === "string" && b.id.trim() ? b.id.trim() : undefined;
        const maxTokens = typeof b.maxTokens === "number" && b.maxTokens > 0 ? Math.round(b.maxTokens) : undefined;
        banks.push({ ...(id ? { id } : {}), label, paths, ...(maxTokens ? { maxTokens } : {}) });
      }
      if (banks.length > 0) spxf = { banks };
    }
  }

  let capabilities: TornusCapabilities | undefined;
  if (obj.capabilities && typeof obj.capabilities === "object" && !Array.isArray(obj.capabilities)) {
    const c = obj.capabilities as Record<string, unknown>;
    const rawR = typeof c.renderer === "string" ? c.renderer.trim().toLowerCase() : undefined;
    const renderer: TornusCapabilities["renderer"] =
      rawR === "threejs" ||
      rawR === "webgpu-custom" ||
      rawR === "webgl-custom" ||
      rawR === "canvas2d" ||
      rawR === "dom" ||
      rawR === "blender" ||
      rawR === "unreal" ||
      rawR === "godot" ||
      rawR === "unity"
        ? rawR
        : undefined;
    capabilities = {
      ...(renderer ? { renderer } : {}),
      ...(typeof c.pbrTextures === "boolean" ? { pbrTextures: c.pbrTextures } : {}),
      ...(typeof c.gltfModels === "boolean" ? { gltfModels: c.gltfModels } : {}),
      ...(typeof c.gpuInstancing === "boolean" ? { gpuInstancing: c.gpuInstancing } : {}),
      ...(typeof c.foliageScatter === "boolean" ? { foliageScatter: c.foliageScatter } : {}),
      ...(typeof c.realTerrainDem === "boolean" ? { realTerrainDem: c.realTerrainDem } : {}),
      ...(typeof c.characterGlb === "boolean" ? { characterGlb: c.characterGlb } : {}),
      ...(typeof c.npcCrowd === "boolean" ? { npcCrowd: c.npcCrowd } : {}),
      ...(typeof c.multilingualTts === "boolean" ? { multilingualTts: c.multilingualTts } : {}),
      ...(typeof c.pathTracing === "boolean" ? { pathTracing: c.pathTracing } : {}),
      ...(typeof c.assetApiHint === "string" && c.assetApiHint.trim() ? { assetApiHint: c.assetApiHint.trim() } : {}),
    };
  }

  let lookdev: TornusLookDevManifestConfig | undefined;
  if (obj.lookdev && typeof obj.lookdev === "object" && !Array.isArray(obj.lookdev)) {
    const ld = obj.lookdev as Record<string, unknown>;
    const rawProv = typeof ld.visionProvider === "string" ? ld.visionProvider.trim().toLowerCase() : undefined;
    const visionProvider: TornusLookDevManifestConfig["visionProvider"] =
      rawProv === "auto" ||
      rawProv === "none" ||
      rawProv === "gemini" ||
      rawProv === "openai" ||
      rawProv === "anthropic" ||
      rawProv === "openai-compatible"
        ? rawProv
        : undefined;
    lookdev = {
      ...(typeof ld.maxPasses === "number" && ld.maxPasses >= 1 ? { maxPasses: Math.min(30, Math.round(ld.maxPasses)) } : {}),
      ...(typeof ld.targetScore === "number" && ld.targetScore >= 1 && ld.targetScore <= 100
        ? { targetScore: Math.round(ld.targetScore) }
        : {}),
      ...(typeof ld.usePathTraceOracle === "boolean" ? { usePathTraceOracle: ld.usePathTraceOracle } : {}),
      ...(typeof ld.referenceSamples === "number" && ld.referenceSamples >= 4
        ? { referenceSamples: Math.min(1024, Math.round(ld.referenceSamples)) }
        : {}),
      ...(typeof ld.maxUsd === "number" && ld.maxUsd > 0 ? { maxUsd: Number(ld.maxUsd.toFixed(4)) } : {}),
      ...(visionProvider ? { visionProvider } : {}),
      ...(typeof ld.visionModel === "string" && ld.visionModel.trim() ? { visionModel: ld.visionModel.trim() } : {}),
    };
  }

  return {
    name: typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : path.basename(rootDir),
    description: typeof obj.description === "string" ? obj.description.trim() : undefined,
    mode,
    defaultTier,
    layers: {
      layer0_exclude: asStringArray(layersObj.layer0_exclude),
      layer1_frozen: asStringArray(layersObj.layer1_frozen),
      layer2b_systems: asStringArray(layersObj.layer2b_systems),
      layer2a_content: asStringArray(layersObj.layer2a_content),
    },
    knowledge: asStringArray(obj.knowledge),
    ...(spxf ? { spxf } : {}),
    ...(capabilities ? { capabilities } : {}),
    ...(lookdev ? { lookdev } : {}),
    verify,
    adapter,
  };
}

/**
 * Resolve effective app capabilities from explicit `tornus.json` declarations plus lightweight
 * static inspection of `package.json` and source extensions (zero cost, deterministic).
 */
export function resolveAppCapabilities(
  rootDir: string,
  mode: "world" | "wrap",
  manifest: TornusManifest | null
): TornusCapabilities {
  if (mode === "world") {
    return {
      renderer: "threejs",
      pbrTextures: true,
      gltfModels: true,
      gpuInstancing: true,
      foliageScatter: false,
      realTerrainDem: false,
      characterGlb: true,
      npcCrowd: true,
      multilingualTts: true,
      pathTracing: true,
      ...manifest?.capabilities,
    };
  }

  const inferred: TornusCapabilities = {
    renderer: "dom",
    pbrTextures: false,
    gltfModels: false,
    gpuInstancing: false,
    foliageScatter: false,
    realTerrainDem: false,
  };

  try {
    const pkgPath = path.join(path.resolve(rootDir), "package.json");
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps.three || deps["@react-three/fiber"] || deps["babylonjs"] || deps["@babylonjs/core"]) {
        inferred.renderer = "threejs";
        inferred.pbrTextures = true;
        inferred.gltfModels = true;
        inferred.gpuInstancing = true;
      } else if (deps["@webgpu/types"]) {
        inferred.renderer = "webgpu-custom";
      }
    }
    const srcShaders = path.join(path.resolve(rootDir), "src", "shaders");
    if (inferred.renderer === "dom" && fs.existsSync(srcShaders)) {
      const hasWgsl = fs.readdirSync(srcShaders).some((f) => f.endsWith(".wgsl"));
      if (hasWgsl) inferred.renderer = "webgpu-custom";
    }
  } catch {
    // Ignore inspection errors; explicit manifest overrides always win.
  }

  const merged: TornusCapabilities = {
    ...inferred,
    ...manifest?.capabilities,
  };
  const is3dRenderer =
    merged.renderer === "threejs" ||
    merged.renderer === "webgpu-custom" ||
    merged.renderer === "webgl-custom" ||
    merged.renderer === "blender" ||
    merged.renderer === "unreal" ||
    merged.renderer === "godot";
  if (merged.characterGlb === undefined) {
    merged.characterGlb = Boolean(merged.gltfModels || is3dRenderer);
  }
  if (merged.npcCrowd === undefined) {
    merged.npcCrowd = is3dRenderer;
  }
  if (merged.multilingualTts === undefined) {
    merged.multilingualTts = true;
  }
  return merged;
}
