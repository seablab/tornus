import {
  parsePaintedWorldsAssetId,
  type AssetBridge,
  type AssetKind,
  type AssetProviderId,
  type AssetResolution,
  type ResolvedAssetBundle,
} from "./assetBridge";
import type { TornusConfig } from "./config";
import type {
  KnowledgePipeline,
  ReferenceBlueprint,
  ReferenceImagePreview,
  VisualPaletteSample,
} from "./knowledgePipeline";
import type { TornusCapabilities } from "./manifest";
import {
  classifySceneObjectRealism,
  getClothAndLodBudgetForProfile,
  type ObjectRealismDecision,
} from "./objectRealism";
import { SavantClient } from "./savantClient";
import { SNAP_CASCADE_CONFIDENCE_THRESHOLD, type SnapRouteDecision } from "./snapRouter";

export type SceneIntent = "additive" | "replace_world" | "replace_feature";

export type FidelityProfile = "performance" | "balanced" | "cinematic";

export interface FidelityProfileSpec {
  id: FidelityProfile;
  label: string;
  shortLabel: string;
  maxPolycount: number;
  textureResolution: AssetResolution;
  /** Hardware-adaptive PNG dimension ceiling for embedded character/prop GLB textures (`512` / `1024` / `2048`). */
  maxEmbeddedTexturePx: 512 | 1024 | 2048;
  foliageLod: 1 | 2 | 3;
  characterLod: "hero" | "mid" | "crowd";
  bakeCompileTimeClothDrape: boolean;
  liveClothMaxInstances: number;
  liveClothRadiusMeters: number;
  allowHeavyScans: boolean;
  laptopFpsExpectation: string;
  dedicatedGpuFpsExpectation: string;
  tradeoffSummary: string;
}

export const FIDELITY_PROFILES: Readonly<Record<FidelityProfile, FidelityProfileSpec>> = {
  performance: {
    id: "performance",
    label: "Fast · 60 fps",
    shortLabel: "Fast",
    maxPolycount: 60_000,
    textureResolution: "1k",
    maxEmbeddedTexturePx: 512,
    foliageLod: 3,
    characterLod: "mid",
    bakeCompileTimeClothDrape: true,
    liveClothMaxInstances: 0,
    liveClothRadiusMeters: 0,
    allowHeavyScans: false,
    laptopFpsExpectation: "~50–60 fps on MacBook Air / integrated GPU",
    dedicatedGpuFpsExpectation: "60+ fps locked on dedicated GPU",
    tradeoffSummary:
      "Smooth frame rate first: real MakeHuman + CC0 sculpted silhouettes decimated to Mid LOD, baked compile-time XPBD cloth drape (0 ms/frame live cloth physics), lean curved-branch trees (LOD 3), 1K PBR, and light CC0 props (<=60k tris).",
  },
  balanced: {
    id: "balanced",
    label: "Balanced",
    shortLabel: "Balanced",
    maxPolycount: 150_000,
    textureResolution: "1k",
    maxEmbeddedTexturePx: 1024,
    foliageLod: 2,
    characterLod: "hero",
    bakeCompileTimeClothDrape: true,
    liveClothMaxInstances: 3,
    liveClothRadiusMeters: 12,
    allowHeavyScans: false,
    laptopFpsExpectation: "~35–60 fps on MacBook Air / integrated GPU",
    dedicatedGpuFpsExpectation: "60+ fps on dedicated GPU",
    tradeoffSummary:
      "Recommended everyday balance: Hero LOD MakeHuman + artist CC0 .mhclo garments, baked XPBD rest drape + live XPBD cloth sway on nearest 3 rigs within 12 m (<0.4 ms/frame), volumetric trees (LOD 2), 1K PBR, and scanned CC0 props (<=150k tris).",
  },
  cinematic: {
    id: "cinematic",
    label: "Ultra · High Detail",
    shortLabel: "Ultra",
    maxPolycount: 600_000,
    textureResolution: "2k",
    maxEmbeddedTexturePx: 2048,
    foliageLod: 1,
    characterLod: "hero",
    bakeCompileTimeClothDrape: true,
    liveClothMaxInstances: 8,
    liveClothRadiusMeters: 24,
    allowHeavyScans: true,
    laptopFpsExpectation: "~15–30 fps on MacBook Air / integrated GPU (heavier load)",
    dedicatedGpuFpsExpectation: "~45–60+ fps on dedicated GPU",
    tradeoffSummary:
      "Maximum representation fidelity: Hero LOD sculpted meshes, 2K PBR maps, live XPBD cloth sway on nearest 8 rigs within 24 m, high-poly Poly Haven & Smithsonian CC0 scans (<=600k tris), full-richness foliage (LOD 1), and Tier-3 Reference-to-3D hero meshes.",
  },
};

export interface FidelityIntentAssessment {
  activeProfile: FidelityProfile;
  suggestedProfile: FidelityProfile;
  userExplicitlySignaled: boolean;
  signalReason: string;
  spec: FidelityProfileSpec;
  representationSummary: string;
  experienceForecast: string;
}

export type GeometryAssetClass =
  | "structural"
  | "organic_scanned"
  | "human_character"
  | "bespoke_hero";

export interface GeometryIntentPlan {
  classes: GeometryAssetClass[];
  structuralSubjects: string[];
  organicSubjects: string[];
  humanSubjects: string[];
  bespokeSubjects: string[];
  recommendTier2Catalogs: boolean;
  recommendTier3Generation: boolean;
  routingGuidance: string;
}

export interface GroundingReferenceQuery {
  topic: string;
  focus: string;
  /** Optional SSRF-allowlisted MediaWiki host: "strategywiki.org", "<franchise>.fandom.com", "*.wiki.gg", or "en.wikipedia.org". */
  wikiHost?: string;
}

export interface GroundingAssetQuery {
  query: string;
  kind: AssetKind;
  purpose: string;
  provider?: AssetProviderId | "auto";
}

export interface GroundingPlanProbe {
  sceneIntent: SceneIntent;
  sceneIntentReason: string;
  /** 2-5 concrete fidelity/layout invariants so the build hits the exact landmarks, vantage, and mechanics the user expects. */
  fidelityChecklist: string[];
  referenceQueries: GroundingReferenceQuery[];
  assetQueries: GroundingAssetQuery[];
}

export interface GroundedReference {
  topic: string;
  focus: string;
  title: string;
  wikiHost?: string;
  sourceUrl: string;
  summary: string;
  blueprint: string;
  keyFacts: string[];
  referenceImages?: ReferenceImagePreview[];
  visualPalette?: VisualPaletteSample;
  cached: boolean;
}

export interface GroundedAsset {
  id: string;
  name: string;
  kind: AssetKind;
  provider: AssetProviderId;
  purpose: string;
  license: string;
  attribution: string;
  urls: ResolvedAssetBundle["urls"];
  thumbnailUrl?: string;
  cached: boolean;
}

export interface PreBuildGroundingBundle {
  sceneIntent: SceneIntent;
  sceneIntentReason: string;
  geometryIntent?: GeometryIntentPlan;
  objectRealism?: ObjectRealismDecision[];
  fidelity?: FidelityIntentAssessment;
  fidelityChecklist?: string[];
  visualPalette?: VisualPaletteSample;
  referenceImages?: ReferenceImagePreview[];
  references: GroundedReference[];
  assets: GroundedAsset[];
  elapsedMs: number;
  estimatedUsd: number;
}

const EXPLICIT_KEEP_STARTER_RE =
  /\b(keep (?:the )?(?:courtyard|starter|orb|pillars|meadow)|next to (?:the )?(?:orb|courtyard|pedestal)|inside the courtyard|on top of (?:the )?(?:courtyard|existing)|don'?t remove (?:the )?(?:courtyard|starter)|add (?:a|an|some) .* to (?:the )?(?:courtyard|current scene))\b/i;

const EXPLICIT_REPLACE_WORLD_RE =
  /\b(recreate\s+(?:the\s+)?[\w\s'-]{2,48}?\s+(?:level|mission|map|scene|world|dam|facility|base|arena|city|stadium|island|temple)|replace (?:the )?(?:starter|courtyard|whole scene|entire scene|world)|wipe (?:the )?(?:starter|courtyard|scene)|turn (?:this|the (?:whole )?(?:world|scene)) into\b|build a full (?:level|world|environment)|start from scratch)\b/i;

const EXPLICIT_PAINTED_WORLDS_RE =
  /(?:\bpainted[- ]?worlds?\b|(?:#|(?:\b))PW_\d{3}(?:[_:-]effect)?\b|#?effects\/PW_\d{3}\b)/i;

const EXPLICIT_PHOTOREAL_RE =
  /\b(photoreal(?:istic)?|photo[- ]real|realistic|archviz|architectural visualization|lidar|gis|arcgis|satellite|digital twin|true[- ]scale|cad|scanned)\b/i;

const STYLIZED_ART_STYLE_RE =
  /\b(stylized|hand[- ]?painted|painterly|cel[- ]?shaded|toon|cartoon(?:y)?|illustrated|storybook|ghibli|arcane[- ]style|warcraft(?:-style)?|sea of thieves|fable[- ]style|torchlight|borderlands[- ]style|watercolor)\b/i;

const STYLIZED_WORLD_THEME_RE =
  /\b(fantasy\s+(?:rpg|world|dungeon|cavern|cave|village|tavern|town|castle|market|forest|sanctum|temple)|magic(?:al)?\s+(?:cavern|cave|crystal|sanctum|forest|ruins|dungeon|tower|portal|runes?)|enchanted|eldritch|crystal\s+(?:cavern|cave|sanctum|grotto|mine)|spore\s+garden|bioluminescent\s+(?:cavern|cave|forest|fungus)|wizard(?:'s)?\s+tower|alchemist(?:'s)?|glowing\s+(?:corruption|runes?|crystals?|veins?)|alien\s+(?:infestation|hive|flora|cavern|ruins|hull|starship)|crashed\s+(?:alien\s+)?starship|lantern\s+market)\b/i;

const HUMAN_SUBJECT_RE =
  /\b(human(?:s|oid)?|person|people|character(?:s)?|npc(?:s)?|crowd(?:s)?|garrison|soldier(?:s)?|guard(?:s)?|legionary|legionaries|centurion(?:s)?|optio(?:nes)?|gladiator(?:s)?|knight(?:s)?|warrior(?:s)?|archer(?:s)?|villager(?:s)?|civilian(?:s)?|citizen(?:s)?|merchant(?:s)?|blacksmith(?:s)?|smith(?:s)?|priest(?:s)?|monk(?:s)?|comedian(?:s)?|lincoln|napoleon|caesar|socrates|einstein|pilot(?:s)?|astronaut(?:s)?|detective|scientist(?:s)?|dancer(?:s)?|musician(?:s)?|crew|squad|patrol|avatar(?:s)?)\b/gi;

const ORGANIC_SCANNED_RE =
  /\b(tree(?:s)?|olive(?:\s+tree)?s?|oak(?:s)?|pine(?:s)?|birch(?:es)?|cypress(?:es)?|willow(?:s)?|cedar(?:s)?|palm(?:s)?|redwood(?:s)?|forest|woods|grove|orchard|shrub(?:s)?|bush(?:es)?|hedge(?:s)?|fern(?:s)?|foliage|vegetation|vine(?:s)?|ivy|flower(?:s)?|garden|boulder(?:s)?|rock(?:s)?|cliff(?:s)?|statue(?:s)?|bust(?:s)?|sculpture(?:s)?|amphora(?:e)?|pottery|urn(?:s)?|relic(?:s)?|fossil(?:s)?|artifact(?:s)?|museum\s+piece)\b/gi;

const BESPOKE_HERO_RE =
  /\b(horse(?:s)?|warhorse(?:s)?|dog(?:s)?|wolf|wolves|deer|stag|bear(?:s)?|lion(?:s)?|eagle(?:s)?|hawk(?:s)?|raven(?:s)?|bird(?:s)?|flock|sheep|goat(?:s)?|ox(?:en)?|cattle|livestock|elephant(?:s)?|whale(?:s)?|shark(?:s)?|dragon(?:s)?|monster(?:s)?|creature(?:s)?|dinosaur(?:s)?|animal(?:s)?|chariot(?:s)?|trireme|galleon|frigate|spaceship|starship|mech(?:a)?|gargoyle(?:s)?|throne|ornate\s+(?:armor|helmet|shield|fountain|chandelier)|custom\s+(?:creature|model|sculpt|vehicle))\b/gi;

const STRUCTURAL_SUBJECT_RE =
  /\b(building(?:s)?|fort(?:ress)?|castle|wall(?:s)?|rampart(?:s)?|tower(?:s)?|gate(?:house)?|bridge|dam|road(?:s)?|street(?:s)?|plaza|courtyard|room|interior|bunker|house(?:s)?|barracks|granary|principia|temple|arena|stadium|dock(?:s)?|pier|roof|stair(?:s|case)?|arch(?:way)?|pillar(?:s)?|column(?:s)?|alley|city|town|village|facility|base|hangar|cockpit|warehouse)\b/gi;

function collectUniqueMatches(text: string, re: RegExp): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const token = m[0].trim().toLowerCase();
    if (token && !seen.has(token)) {
      seen.add(token);
      out.push(token);
      if (out.length >= 8) break;
    }
  }
  return out;
}

/**
 * Deterministic Geometry-Class Intent Router:
 * Distinguishes architectural/structural geometry (where engine polygons + PBR textures excel)
 * from organic/anatomical/sculpted subjects (humans, trees, animals, historical artifacts) that
 * MUST route to MakeHuman CC0, Layer-1 volumetric foliage, Tier-2 open CC0 scans (Poly Haven /
 * Smithsonian / MakeHuman Community), or Tier-3 Reference-to-3D generation instead of crude
 * code-generated cylinder/tube/capsule proxies.
 */
export function classifyGeometryIntent(instruction: string): GeometryIntentPlan {
  const clean = instruction.trim();
  const structuralSubjects = collectUniqueMatches(clean, STRUCTURAL_SUBJECT_RE);
  const organicSubjects = collectUniqueMatches(clean, ORGANIC_SCANNED_RE);
  const humanSubjects = collectUniqueMatches(clean, HUMAN_SUBJECT_RE);
  const bespokeSubjects = collectUniqueMatches(clean, BESPOKE_HERO_RE);

  const classes: GeometryAssetClass[] = [];
  if (structuralSubjects.length > 0) classes.push("structural");
  if (organicSubjects.length > 0) classes.push("organic_scanned");
  if (humanSubjects.length > 0) classes.push("human_character");
  if (bespokeSubjects.length > 0) classes.push("bespoke_hero");

  const guidanceParts: string[] = [];
  if (structuralSubjects.length > 0) {
    guidanceParts.push(
      `STRUCTURAL (${structuralSubjects.slice(0, 4).join(", ")}): build clean architectural geometry with real photographed PBR materials (Poly Haven / AmbientCG CC0) and proper bevels/trim — polygons excel here.`
    );
  }
  if (organicSubjects.length > 0) {
    guidanceParts.push(
      `ORGANIC / SCANNED (${organicSubjects.slice(0, 4).join(", ")}): NEVER build cylinder-stick trees or sphere/cone foliage lollipops! Use Layer-1 \`runtime.foliage.createTree({ species, height, lod: 2 })\` for trees, lightweight Poly Haven CC0 (\`maxPolycount <= 150000\` for laptop GPU safety, e.g. shrubs/ferns/rocks), Objaverse open 798k CC GLBs (\`provider: "objaverse"\`, zero API key), and Smithsonian Open Access 3D CC0 (\`provider: "smithsonian"\`) for historical sculptures/artifacts.`
    );
  }
  if (humanSubjects.length > 0) {
    guidanceParts.push(
      `HUMAN CHARACTERS (${humanSubjects.slice(0, 4).join(", ")}): NEVER assemble people from capsules, boxes, or pinched math tubes! Use Layer-1 \`runtime.createHumanoid(...)\` (Mode 1) or \`POST /api/tornus/character/compile\` (Mode 2/3, backed by MakeHuman CC0 sculpted body-conformal meshes + MakeHuman Community CC0 \`.mhclo\` garments/hair/boots/UV skins + zero-key Objaverse artist PBR helmets/sidearms).`
    );
  }
  if (bespokeSubjects.length > 0) {
    guidanceParts.push(
      `BESPOKE SCULPTED HEROES (${bespokeSubjects.slice(0, 4).join(", ")}): check Tier-2 zero-key open catalogs first — Objaverse 798k CC GLB library (\`provider: "objaverse"\`, zero API key!), Poly Haven CC0, and Smithsonian (\`provider: "smithsonian"\`); for unique animals, creatures, or bespoke heroes absent from Tier-2 catalogs, check \`GET /api/tornus/assets/generate-3d/status\` and call Tier-3 \`POST /api/tornus/assets/generate-3d\` (passing any pre-fetched Wikimedia \`referenceImageUrl\`).`
    );
  }

  return {
    classes,
    structuralSubjects,
    organicSubjects,
    humanSubjects,
    bespokeSubjects,
    recommendTier2Catalogs: organicSubjects.length > 0 || humanSubjects.length > 0 || bespokeSubjects.length > 0,
    recommendTier3Generation: bespokeSubjects.length > 0,
    routingGuidance: guidanceParts.join("\n- "),
  };
}

const ULTRA_FIDELITY_SIGNAL_RE =
  /\b(ultra[- ]?(?:real(?:istic)?|detailed|high)|museum[- ]?(?:grade|quality)|cinematic|hero[- ]?(?:detail|quality|close[- ]?up)|4k|2k\s+pbr|maximum\s+(?:detail|fidelity|realism)|highest\s+(?:detail|fidelity|quality)|photogrammetry\s+trees?|full\s+scanned\s+trees?)\b/i;

const PERFORMANCE_FIDELITY_SIGNAL_RE =
  /\b(fast|lightweight|60\s*fps|smooth\s+frame\s*rate|low[- ]?poly|performance\s+mode|battery|lag[- ]?free|huge\s+crowd|hundreds?\s+of\s+(?:people|soldiers|trees|agents)|massive\s+crowd|macbook\s+air\s+friendly)\b/i;

/**
 * Understand user fidelity intent alongside active profile so the user has both direct control
 * and an honest, plain-English preview of the visual quality vs. performance experience they'll get.
 */
export function resolveFidelityIntent(
  instruction: string,
  activeProfile: FidelityProfile = "balanced",
  geometryIntent?: GeometryIntentPlan
): FidelityIntentAssessment {
  const clean = instruction.trim();
  const safeActive: FidelityProfile =
    activeProfile === "performance" || activeProfile === "cinematic" ? activeProfile : "balanced";
  const geo = geometryIntent ?? classifyGeometryIntent(clean);

  let suggestedProfile: FidelityProfile = safeActive;
  let userExplicitlySignaled = false;
  let signalReason = `Using your active ${FIDELITY_PROFILES[safeActive].label} detail profile.`;

  if (ULTRA_FIDELITY_SIGNAL_RE.test(clean)) {
    suggestedProfile = "cinematic";
    userExplicitlySignaled = true;
    signalReason =
      safeActive === "cinematic"
        ? "Prompt asks for maximum visual detail — Ultra mode is active."
        : "Prompt asks for ultra/hero visual detail (switch to Ultra for 2K PBR & high-poly scans, or keep Balanced for faster laptop FPS).";
  } else if (PERFORMANCE_FIDELITY_SIGNAL_RE.test(clean)) {
    suggestedProfile = "performance";
    userExplicitlySignaled = true;
    signalReason =
      safeActive === "performance"
        ? "Prompt emphasizes speed/large scale — Fast 60 fps mode is active."
        : "Prompt emphasizes speed or large crowd scale (Fast mode keeps 50–60 fps on laptops).";
  }

  const spec = FIDELITY_PROFILES[safeActive];
  const repParts: string[] = [];
  if (geo.structuralSubjects.length > 0) {
    repParts.push(`Structures: polygons + ${spec.textureResolution.toUpperCase()} PBR`);
  }
  if (geo.humanSubjects.length > 0) {
    repParts.push(
      safeActive === "performance"
        ? "Humans: lean MakeHuman CC0 rigs"
        : "Humans: MakeHuman CC0 + .mhclo clothes/hair/UV skin"
    );
  }
  if (geo.organicSubjects.length > 0) {
    repParts.push(
      safeActive === "cinematic"
        ? "Foliage/Scans: full-detail LOD 1 trees + high-poly CC0/Smithsonian scans"
        : `Foliage/Scans: curved-branch trees (LOD ${spec.foliageLod}) + CC0 props (<=${Math.round(spec.maxPolycount / 1000)}k tris)`
    );
  }
  if (geo.bespokeSubjects.length > 0) {
    repParts.push("Bespoke heroes: Tier-2 CC0 scan -> Tier-3 Reference-to-3D if configured");
  }
  const representationSummary =
    repParts.length > 0
      ? repParts.join(" · ")
      : `${spec.label} (${spec.textureResolution.toUpperCase()} PBR, <=${Math.round(spec.maxPolycount / 1000)}k tris/model)`;

  const experienceForecast = `${spec.label}: ${spec.laptopFpsExpectation} | ${spec.dedicatedGpuFpsExpectation}.`;

  return {
    activeProfile: safeActive,
    suggestedProfile,
    userExplicitlySignaled,
    signalReason,
    spec,
    representationSummary,
    experienceForecast,
  };
}

/**
 * Deterministic art-direction guardrail:
 * Keeps default 3D material searches strictly photographed (Poly Haven + AmbientCG CC0)
 * so hand-painted tiles with baked crevice shadows never leak into photorealistic builds,
 * while unlocking Painted Worlds stylized 1K PBR materials when the prompt calls for a
 * stylized, painterly, fantasy-magic, or alien-biome aesthetic.
 */
export function isStylizedArtDirection(instruction: string): boolean {
  const clean = instruction.trim();
  if (!clean) return false;
  if (EXPLICIT_PAINTED_WORLDS_RE.test(clean)) return true;
  if (EXPLICIT_PHOTOREAL_RE.test(clean)) return false;
  return STYLIZED_ART_STYLE_RE.test(clean) || STYLIZED_WORLD_THEME_RE.test(clean);
}

/**
 * Deterministic safeguard so explicit user intent on replacement vs additive never gets overridden.
 */
export function detectExplicitSceneIntent(
  instruction: string,
  mode: "world" | "wrap"
): { intent: SceneIntent; reason: string } | null {
  const clean = instruction.trim();
  if (!clean) return null;
  if (EXPLICIT_KEEP_STARTER_RE.test(clean)) {
    return { intent: "additive", reason: "User explicitly asked to keep the existing starter scene." };
  }
  if (mode === "world" && EXPLICIT_REPLACE_WORLD_RE.test(clean)) {
    return {
      intent: "replace_world",
      reason: "User asked for a full-scene or faithful level conversion rather than adding onto the starter courtyard.",
    };
  }
  return null;
}

export function parseGroundingProbeJson(
  raw: string,
  instruction: string,
  mode: "world" | "wrap"
): GroundingPlanProbe {
  const explicit = detectExplicitSceneIntent(instruction, mode);
  const fallback: GroundingPlanProbe = {
    sceneIntent: explicit?.intent ?? "additive",
    sceneIntentReason: explicit?.reason ?? "Default additive mutation.",
    fidelityChecklist: [],
    referenceQueries: [],
    assetQueries: [],
  };

  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return fallback;

  try {
    const obj = JSON.parse(trimmed.slice(start, end + 1)) as {
      sceneIntent?: string;
      sceneIntentReason?: string;
      fidelityChecklist?: unknown[];
      referenceQueries?: Array<{ topic?: string; focus?: string; wikiHost?: string }>;
      assetQueries?: Array<{ query?: string; kind?: string; purpose?: string; provider?: string }>;
    };

    const rawIntent = String(obj.sceneIntent ?? "").trim().toLowerCase();
    let sceneIntent: SceneIntent =
      rawIntent === "replace_world" || rawIntent === "replace_feature" || rawIntent === "additive"
        ? (rawIntent as SceneIntent)
        : "additive";
    let sceneIntentReason =
      typeof obj.sceneIntentReason === "string" && obj.sceneIntentReason.trim()
        ? obj.sceneIntentReason.trim().slice(0, 140)
        : fallback.sceneIntentReason;

    if (mode === "wrap" && sceneIntent === "replace_world") {
      sceneIntent = "replace_feature";
    }
    if (explicit) {
      sceneIntent = explicit.intent;
      sceneIntentReason = explicit.reason;
    }

    const referenceQueries: GroundingReferenceQuery[] = Array.isArray(obj.referenceQueries)
      ? obj.referenceQueries
          .map((q) => ({
            topic: typeof q?.topic === "string" ? q.topic.trim().slice(0, 90) : "",
            focus: typeof q?.focus === "string" ? q.focus.trim().slice(0, 120) : "",
            ...(typeof q?.wikiHost === "string" && q.wikiHost.trim()
              ? { wikiHost: q.wikiHost.trim().toLowerCase().slice(0, 64) }
              : {}),
          }))
          .filter((q) => q.topic.length >= 2)
          .slice(0, 3)
      : [];

    const fidelityChecklist: string[] = Array.isArray(obj.fidelityChecklist)
      ? obj.fidelityChecklist
          .map((item) => String(item ?? "").trim().slice(0, 140))
          .filter((item) => item.length >= 6)
          .slice(0, 5)
      : [];

    const wantsSkyChange = /\b(sky|hdri|sunset|sunrise|night|storm|overcast|fog|mood|atmosphere|lighting|weather|dawn|dusk|space|orbit)\b/i.test(
      instruction
    );
    const wants3dInWrap = /\b(3d|webgl|three\.?js|hdri|gltf|pbr|shader)\b/i.test(instruction);
    const allowedKinds = new Set<AssetKind>(
      mode === "world" || wants3dInWrap
        ? sceneIntent === "replace_world" || wantsSkyChange
          ? ["hdri", "texture", "model", "image"]
          : ["texture", "model", "image"]
        : ["image", "texture"]
    );

    const stylizedArt = isStylizedArtDirection(instruction);
    const assetQueries: GroundingAssetQuery[] = Array.isArray(obj.assetQueries)
      ? obj.assetQueries
          .map((a) => {
            const rawKind = String(a?.kind ?? "").trim().toLowerCase();
            const kind: AssetKind =
              rawKind === "hdri" || rawKind === "texture" || rawKind === "model" || rawKind === "image"
                ? (rawKind as AssetKind)
                : mode === "world"
                  ? "texture"
                  : "image";
            const query = typeof a?.query === "string" ? a.query.trim().slice(0, 64) : "";
            const purpose = typeof a?.purpose === "string" ? a.purpose.trim().slice(0, 90) : "";
            const rawProv = String(a?.provider ?? "").trim().toLowerCase();
            const explicitPwQuery = parsePaintedWorldsAssetId(query) !== null;
            let provider: AssetProviderId | "auto" | undefined;
            if (kind === "texture") {
              if (explicitPwQuery || stylizedArt) {
                provider =
                  !explicitPwQuery && (rawProv === "polyhaven" || rawProv === "ambientcg")
                    ? (rawProv as AssetProviderId)
                    : "paintedworlds";
              } else if (rawProv === "polyhaven" || rawProv === "ambientcg") {
                provider = rawProv as AssetProviderId;
              }
            } else if (kind === "model") {
              if (
                rawProv === "polyhaven" ||
                rawProv === "smithsonian" ||
                rawProv === "objaverse" ||
                rawProv === "auto"
              ) {
                provider = rawProv as AssetProviderId | "auto";
              }
            }
            return {
              query,
              kind,
              purpose,
              ...(provider ? { provider } : {}),
            };
          })
          .filter((a) => a.query.length >= 2 && allowedKinds.has(a.kind))
          .slice(0, 4)
      : [];

    return { sceneIntent, sceneIntentReason, fidelityChecklist, referenceQueries, assetQueries };
  } catch {
    return fallback;
  }
}

export function formatGroundingForExpander(
  bundle: PreBuildGroundingBundle | null | undefined,
  mode: "world" | "wrap",
  capabilities?: TornusCapabilities | null
): string {
  if (!bundle) return "";
  const parts: string[] = [];

  if (mode === "world" && bundle.sceneIntent === "replace_world") {
    parts.push(
      `SCENE_INTENT: replace_world (${bundle.sceneIntentReason}) — Stage 1 MUST replace the starter courtyard/orb/meadow cleanly via Layer-1 scope.replaceStarterScene() and spawn the player at the exact intended starting vantage point (1-click Undo restores the starter courtyard automatically).`
    );
  } else if (mode === "world" && bundle.sceneIntent === "additive") {
    parts.push(
      `SCENE_INTENT: additive (${bundle.sceneIntentReason}) — Keep the existing courtyard, pillars, hills, centerpiece, and sky intact; do NOT call scope.replaceStarterScene() or repaint the environment.`
    );
  } else if (bundle.sceneIntent === "replace_feature") {
    parts.push(`SCENE_INTENT: replace_feature (${bundle.sceneIntentReason}) — replace/redesign the target feature cleanly rather than duplicating it.`);
  }

  const totalRefChars = bundle.references.reduce((s, r) => s + r.blueprint.length, 0);
  if (bundle.references.length > 0) {
    const refLines = bundle.references.map(
      (r) => `- ${r.title} (${r.sourceUrl}):\n  ${r.blueprint.slice(0, 1450).replace(/\n+/g, " ")}`
    );
    parts.push(`AUTHORITATIVE PRE-BUILD VERIFIED REFERENCE BLUEPRINTS (follow this exact zone-by-zone map order, starting spawn point, landmark silhouettes, enemies, and weapons — NEVER override these facts with generic tropes!):\n${refLines.join("\n")}`);
  }

  if (bundle.visualPalette && bundle.sceneIntent === "replace_world") {
    const vp = bundle.visualPalette;
    parts.push(
      `MEASURED REFERENCE VISUAL PALETTE (sampled from ${vp.sampledImages} real reference screenshot(s)): ` +
        `mood=${vp.mood} (luminance=${vp.meanLuminance}), sky=${vp.skyTop}, horizon/mountains=${vp.horizonMid}, structures/walls=${vp.structureLower}, road/ground=${vp.groundBottom}. ` +
        (vp.mood === "dark_moody"
          ? "CRITICAL: This reference is DARK & BROODING — do NOT wash it out with a bright sunny white sky or green grass hills; match the dark twilight/slate sky, brooding horizon, and dark weathered materials!"
          : "Match lighting, sky, fog, and surface palette closely to these measured colors.")
    );
  }

  // In wrap mode, ALWAYS preserve experiential/lifecycle fidelityChecklist; in world mode only emit when rich walkthrough text wasn't retrieved
  if ((mode === "wrap" || totalRefChars < 1200) && bundle.fidelityChecklist && bundle.fidelityChecklist.length > 0) {
    parts.push(
      (mode === "wrap"
        ? `EXPERIENTIAL & LIFECYCLE INTENT ANCHORS (make sure the stages deliver this authentic look, persistence lifecycle, and interactive feel):\n`
        : `FIDELITY & SPATIAL CHECKLIST (make sure the stages deliver these recognizable landmarks, vantage points, and mechanics faithfully):\n`) +
        bundle.fidelityChecklist.map((c) => `- ${c}`).join("\n")
    );
  }

  if (mode === "world") {
    parts.push(
      `LIVING CHARACTER & VOICE RULE (Mode 1 Unified Layer-1): Whenever spawning human characters, historical figures, guards, soldiers, or NPCs (additive OR replace_world), build them via Layer-1 \`runtime.createHumanoid({ name, role, headgear, appearance, outfitSpec, assetQueries, language, fidelityProfile, voice, motionSet })\` — which compiles through Tornus's unified \`/api/tornus/character/compile\` pipeline (MakeHuman CC0 + live multi-pass Wikipedia historical equipment lookup & assembly coherence verification + early 3-view CPU maquette turnaround spot-check gate + Objaverse PBR armor/helmets/sidearms + glTF facial morphs + hardware-adaptive texture budgeting + CMU BVH mo-cap) and auto-upgrades held weapons via Objaverse \`.glb\`. For ANY unfamiliar character, device, vehicle, or structure where confidence is not high, atomize it into its discrete physical sub-components via targeted reference lookups, verify whole-assembly coherence, and optionally run an early <15 ms 3-view coarse blockout spot-check via \`POST /api/tornus/maquette/check\` before heavy geometry/texture generation. Wire spoken dialogue via \`runtime.audio.speak(line, { humanoid, character, voice })\` (Kokoro neural TTS + lip-sync). Never build people out of primitives or substitute unrelated external hat models. For large crowds (10+ agents) or non-English/Latin dialogue, also use \`POST /api/npc/decide-batch\` and \`POST /api/npc/tts\` (\`language: "la" | "cy" | "it" | "es" | "fr" | "en-us"\`).`
    );
  } else if (capabilities?.characterGlb || capabilities?.gltfModels || capabilities?.npcCrowd) {
    parts.push(
      `HOST-AGNOSTIC LIVING CHARACTERS, MULTILINGUAL VOICE & CROWD CONTRACT (Wrap/Connect Mode — Renderer-Independent):\n` +
        `- NEVER hand-code crude box/cylinder stick-figure people, guess anachronistic costumes, or shrink-wrap painted-on armor! Derive every character's exact attire, rank distinctions, headgear, footwear, and colors from the PRE-BUILD VERIFIED REFERENCE BLUEPRINTS & PHOTOS above, then compile standard binary glTF 2.0 rigged characters via \`POST /api/tornus/character/compile\` passing BOTH base fields (\`name, role, gender, heightMeters, primaryColor, secondaryColor, accentColor, bootColor, language, fidelityProfile, assetQueries: { headgear, torso, sidearm }, animations\`) AND the composable \`outfitSpec\` (\`{ torso: "layered_banded_armor" | "mail_armor" | "scale_armor" | "plate_cuirass" | "tailored_jacket" | "frock_coat" | "tunic" | "robe" | "shirt", lower: "draped_skirt" | "tailored_trousers" | "long_robe", belt: "none" | "simple" | "studded_apron" | "officer_belt_baldric" | "knotted_sash" | "sash", underArmorSkirt: "none" | "pteruges", chestInsignia: "none" | "phalerae_harness", sidearm: "none" | "scabbard_left" | "scabbard_right", secondarySidearm: "none" | "dagger_left" | "dagger_right", cloak: "none" | "shoulder_cloak" | "asymmetric_shoulder_cloak" | "full_cape", shinGuards: "none" | "contoured_greaves", footwear: "caligae_sandals" | "calcei_boots" | "strapped_sandals" | "flat_shoes" | "tall_boots", headgear: { style: "none" | "flared_helmet" | "domed_helmet" | "stovepipe" | "wide_brim_hat" | "cap" | "hood", neckGuard, cheekGuards, browVisor, crest: "none" | "transverse_arch" | "longitudinal_arch" | "plume", color, trimColor, crestColor } }\`) — or call Tier-3 \`POST /api/tornus/assets/generate-3d\` seeded with the pre-fetched Wikimedia \`referenceImageUrl\` for bespoke sculpted armor/helmets when configured!\n` +
        `- CONFIDENCE-GATED ENTITY ATOMIZATION, ASSEMBLY COHERENCE & EARLY 3-VIEW MAQUETTE SPOT-CHECK (Applies to ALL characters, devices, vehicles, props & structures): Whenever confidence in the exact sub-components of an entity is not high (e.g. rank-specific historical uniforms, specialized mechanisms, period footwear/fasteners, or architectural assemblies), atomize the entity into its discrete physical parts via targeted follow-up reference lookups and verify whole-assembly coherence BEFORE rendering — and use \`POST /api/tornus/maquette/check\` (or inspect \`maquetteUrl\` / \`maquetteAudit\` from \`/api/tornus/character/compile\`) for a <15 ms 3-view turnaround blockout sanity check before committing to heavy asset/shader/physics work.\n` +
        `- For autonomous crowds (up to 64 agents per tick), use \`POST /api/npc/decide-batch\` (batched SubQ Snap calibrated sampling, hierarchy awareness, social turn-taking) and \`POST /api/npc/tts\` (\`format: "json"\`) for multilingual neural speech + 30 fps \`visemes.frames\`.`
    );
  }

  if (bundle.fidelity && (mode === "world" || capabilities?.gltfModels || capabilities?.characterGlb || capabilities?.pbrTextures)) {
    const f = bundle.fidelity;
    const budget = getClothAndLodBudgetForProfile(f.activeProfile);
    parts.push(
      `USER FIDELITY PROFILE: "${f.activeProfile}" (${f.spec.label}) — textureResolution="${f.spec.textureResolution}", maxEmbeddedTexturePx=${f.spec.maxEmbeddedTexturePx}px, maxPolycount=${f.spec.maxPolycount}, foliageLod=${f.spec.foliageLod}, characterLod="${budget.characterLod}", maxCharacterTriangles=${budget.maxCharacterTriangles}, liveClothMaxInstances=${budget.liveClothMaxInstances} (${budget.liveClothRadiusMeters}m), allowHeavyScans=${f.spec.allowHeavyScans}. ${budget.summary} Build-time realism (real sculpted CC0/Objaverse meshes + baked XPBD cloth drape) is ALWAYS preserved; scale runtime cost via LOD decimation, embedded texture caps, and distance-budgeted live cloth sway — NEVER drop back to math-tube proxies.`
    );
  }

  if ((bundle.geometryIntent?.routingGuidance || (bundle.objectRealism && bundle.objectRealism.length > 0)) && (mode === "world" || capabilities?.gltfModels || capabilities?.characterGlb || capabilities?.pbrTextures)) {
    const realismLines = (bundle.objectRealism ?? [])
      .slice(0, 5)
      .map(
        (d) =>
          `- [${d.materialClass}] "${d.subject}" (primitives=${d.allowPolygonalPrimitives ? "allowed" : "FORBIDDEN"}, clothSim=${d.requiresClothSimulation}, rigidMount=${d.requiresRigidBoneMount}): ${d.guidance}`
      );
    parts.push(
      `GEOMETRY-CLASS ASSET ROUTING & UNIVERSAL OBJECT REALISM CONTRACT (applies to ALL non-polygonal objects — clothing, armor, banners, humans, trees, animals, furniture, statues, props):\n` +
        (bundle.geometryIntent?.routingGuidance ? `- ${bundle.geometryIntent.routingGuidance}\n` : "") +
        (realismLines.length > 0 ? `${realismLines.join("\n")}\n` : "") +
        `- Zero-key Objaverse CC 3D Catalog (798,759 artist .glb models) is live on \`/api/tornus/assets/search?kind=model&provider=objaverse\` and \`runtime.assets.loadModel(query, { provider: "objaverse", maxPolycount })\` — ALWAYS prefer real scanned/sculpted .glb assets over primitive box/cylinder stand-ins!`
    );
  }

  if (bundle.assets.length > 0) {
    const assetLines = bundle.assets.map(
      (a) => `- [${a.kind.toUpperCase()}] "${a.name}" (id="${a.id}", provider=${a.provider}, purpose: ${a.purpose})`
    );
    parts.push(`PRE-FETCHED LOCAL CC0/OPEN ASSETS ALREADY CACHED ON DISK (incorporate these concrete materials/skies/models/images into the stages rather than building everything out of flat primitives):\n${assetLines.join("\n")}`);
  }

  return parts.join("\n\n");
}

function liftHexColor(hex: string, factor: number, minVal = 48): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return hex;
  const ch = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)].map((v) =>
    Math.max(minVal, Math.min(235, Math.round(v * factor)))
  );
  return "#" + ch.map((v) => v.toString(16).padStart(2, "0")).join("");
}

export function formatGroundingForExecutor(
  bundle: PreBuildGroundingBundle | null | undefined,
  mode: "world" | "wrap",
  capabilities?: TornusCapabilities | null
): string {
  if (!bundle) return "";
  const parts: string[] = [];

  if (mode === "wrap" && capabilities) {
    const is3d =
      capabilities.renderer === "webgpu-custom" ||
      capabilities.renderer === "webgl-custom" ||
      capabilities.renderer === "threejs";
    if (is3d) {
      const capsList = [
        `renderer=${capabilities.renderer}`,
        `pbrTextures=${Boolean(capabilities.pbrTextures)}`,
        `gltfModels=${Boolean(capabilities.gltfModels)}`,
        `gpuInstancing=${Boolean(capabilities.gpuInstancing)}`,
        `foliageScatter=${Boolean(capabilities.foliageScatter)}`,
        `realTerrainDem=${Boolean(capabilities.realTerrainDem)}`,
      ].join(", ");
      const hintLine = capabilities.assetApiHint
        ? `\n- TARGET ENGINE ASSET API: ${capabilities.assetApiHint}`
        : !capabilities.pbrTextures || !capabilities.gltfModels
          ? `\n- UPGRADE NOTE: This wrapped 3D engine has not yet declared PBR texture / glTF model support. If the user asks for photographic textures or high-poly models, wire Tornus's \`/api/tornus/assets/pack\` or \`/api/tornus/assets/resolve\` endpoints (Poly Haven + AmbientCG CC0) into a GPU texture array / glTF loader rather than stacking flat solid-colored boxes.`
          : "";
      parts.push(`WRAPPED 3D ENGINE CAPABILITIES (${capsList}):${hintLine}`);
    }
  }

  if (mode === "world" && bundle.sceneIntent === "replace_world") {
    parts.push(
      `FULL-SCENE REPLACEMENT DIRECTIVE (${bundle.sceneIntentReason}):\n` +
        `- At the start of mount(), call \`scope.replaceStarterScene({ hideCourtyard: true, hideMeadow: true, hideSky: <true if setting custom HDRI/sky>, spawn: [x, y, z], lookAt: [lx, ly, lz], walkRadius: <e.g. 240>, getTerrainHeight: (x, z) => <ground elevation> })\`.\n` +
        `- If the user asked for a pure 2D / non-3D engine conversion (e.g., authentic 2D isometric Fallout 2 / Jagged Alliance 2 / Monkey Island tile+sprite canvas game), ALSO pass \`suspendOtherModules: true, hideWebGLCanvas: true\` to \`scope.replaceStarterScene(...)\` and render onto a full-viewport 2D HTML5 \`<canvas>\` via \`scope.addOverlay(canvas)\` so zero 3D models, duplicate characters, or old HUD bars bleed through (and 1-click Undo restores the entire 3D world cleanly!).\n` +
        `- This cleanly hides the starter stone courtyard, 8 pillars, floating blue orb, and starter meadow, places the player at the exact intended starting vantage point facing the focal architecture, and automatically restores everything on 1-click Undo! NEVER leave the starter courtyard or floating orb visible inside a full-scene replacement.`
    );
  } else if (mode === "world" && bundle.sceneIntent === "additive") {
    parts.push(
      `ADDITIVE SCENE RULE (${bundle.sceneIntentReason}):\n` +
        `- Keep the existing courtyard, pillars, meadow hills, centerpiece, and sky completely intact. Do NOT call \`scope.replaceStarterScene()\` or override scene lighting/sky unless the user explicitly asked to change the environment.`
    );
  }

  const totalExecRefChars = bundle.references.reduce((s, r) => s + r.blueprint.length, 0);
  if ((mode === "wrap" || totalExecRefChars < 1200) && bundle.fidelityChecklist && bundle.fidelityChecklist.length > 0) {
    parts.push(
      (mode === "wrap"
        ? `EXPERIENTIAL & LIFECYCLE INTENT INVARIANTS (deliver this authentic physical/visual feel, persistent object lifecycle, and toggleable overlays faithfully):\n`
        : `FIDELITY & LAYOUT INVARIANTS (deliver these specific recognizable spatial/visual/mechanical anchors faithfully):\n`) +
        bundle.fidelityChecklist.map((c) => `- ${c}`).join("\n")
    );
  }

  if (bundle.visualPalette && mode === "world" && bundle.sceneIntent === "replace_world") {
    const vp = bundle.visualPalette;
    const skyTopLifted = vp.mood === "dark_moody" ? liftHexColor(vp.skyTop, 1.35, 36) : vp.skyTop;
    const horizonLifted = vp.mood === "dark_moody" ? liftHexColor(vp.horizonMid, 1.45, 42) : vp.horizonMid;
    const pbrWallTint = vp.mood === "dark_moody" ? liftHexColor(vp.structureLower, 2.3, 98) : vp.structureLower;
    const pbrGroundTint = vp.mood === "dark_moody" ? liftHexColor(vp.groundBottom, 2.0, 82) : vp.groundBottom;
    parts.push(
      `MEASURED REFERENCE VISUAL PALETTE & LIGHTING (sampled directly from ${vp.sampledImages} real reference screenshot(s) — MATCH THIS LOOK!):\n` +
        `- Mood: ${vp.mood} (mean luminance ${vp.meanLuminance})\n` +
        `- Measured Reference Hexes -> Sky Top: ${vp.skyTop} | Horizon/Mountains: ${vp.horizonMid} | Walls/Concrete: ${vp.structureLower} | Road/Ground: ${vp.groundBottom}\n` +
        (vp.mood === "dark_moody" || vp.mood === "overcast_cool"
          ? `- SKY & FOG DIRECTIVE (CRITICAL — NEVER USE RAW UN-ENCODED DARK ShaderMaterial OR BLACK SKY!): Use Layer-1 \`const skyDome = createCloudySkyDome({ topColor: "${skyTopLifted}", horizonColor: "${horizonLifted}", bottomColor: "${vp.horizonMid}", cloudColor: "#9eb3cc", cloudOpacity: 0.36 }); scope.addObject(skyDome);\` (update \`skyDome.position.copy(runtime.camera.position)\` in \`scope.onUpdate\`) + \`runtime.scene.background = new THREE.Color("${horizonLifted}")\` + \`runtime.scene.fog = new THREE.FogExp2("${horizonLifted}", 0.0045)\` + cool crisp directional light (\`intensity: 1.15\`) + hemisphere light (\`intensity: 0.72\`) so architecture and characters stay crisply legible against a brooding moody overcast sky! Use HDRI ONLY as subtle \`setEnvironment: true, setBackground: false\` (\`envMapIntensity: 0.45\`).\n` +
            `- PBR SURFACE TINTING & ARCHITECTURAL CRAFT: Pass calibrated PBR albedo tints into \`runtime.assets.loadPBRMaterial(id, { repeat, color: "${pbrWallTint}", envMapIntensity: 0.45 })\` for concrete/walls and \`color: "${pbrGroundTint}"\` for dark asphalt roadways (NEVER multiply a dark texture by #2c2c2c which turns it pitch black!). Use \`createHazardStripeTexture()\` from \`../runtime/builders\` on checkpoint walls/bunker aprons, keep any terrain mesh strictly BELOW road/deck surfaces (\`y <= deckY - 1.5\`) so terrain NEVER bleeds through roadways, and sculpt jagged slate-blue rocky cliff/mountain silhouettes around the horizon rather than flat white snow sheets!`
          : `- LIGHTING DIRECTIVE: Use \`createCloudySkyDome({ topColor: "${vp.skyTop}", horizonColor: "${vp.horizonMid}" })\` from \`../runtime/builders\` and tune fog, lighting, and \`loadPBRMaterial\` tints to match the measured reference palette.`)
    );
  }

  if (mode === "world") {
    parts.push(
      `ARTICULATED CHARACTER & FIRST-PERSON FIDELITY RULE:\n` +
        `- Whenever the scene has soldiers, guards, historical figures, comedians, knights, civilians, or human NPCs, ALWAYS build them via Layer-1 \`runtime.createHumanoid({ name, role, uniformColor, pantsColor, bootColor, headgear, appearance, outfitSpec, assetQueries, language, fidelityProfile, voice, motionSet })\` (unified \`/api/tornus/character/compile\` + Objaverse PBR gear + facial lip-sync morphs + CMU BVH mo-cap; call \`humanoid.update(dt, { mode, speed, talking, seated, aimTarget, triggerFire })\` every frame!). NEVER use floating capsules, pills, cylinders, or cones for people!\n` +
        `- Whenever the scene has a first-person held weapon/tool (silenced pistol, rifle, sniper rifle, flashlight, sword), use Layer-1 \`runtime.createFirstPersonWeapon({ kind })\` attached cleanly to the camera with real walk-bob, recoil, muzzle flash, and reload animations!`
    );
  }

  if (bundle.references.length > 0) {
    const refText = bundle.references
      .map((r) => `### ${r.title} (${r.sourceUrl})\n${r.blueprint}`)
      .join("\n\n");
    parts.push(
      `PRE-BUILD VERIFIED REFERENCE BLUEPRINTS (follow real geography, zone-by-zone map progression, iconic silhouettes, enemy uniforms, weapons, and specifications closely):\n${refText}`
    );
  }

  if (mode === "world") {
    parts.push(
      `LIVING CHARACTER & VOICE RULE (Mode 1 Layer-1): Whenever spawning human characters, historical figures, guards, or NPCs (additive OR replace_world), build them via Layer-1 \`runtime.createHumanoid({ name, headgear: 'stovepipe' | 'fedora' | 'beret' | 'cap' | 'helmet' | 'ushanka' | 'none', appearance, voice, motionSet })\` (MakeHuman + CMU BVH mo-cap) and wire spoken dialogue via \`runtime.audio.speak(line, { humanoid, character, voice })\` (Kokoro neural TTS + lip-sync). Never substitute unrelated external hat/prop models for native humanoid headgear. For large crowds (10+ agents) or non-English/Latin dialogue, also use \`POST /api/npc/decide-batch\` and \`POST /api/npc/tts\` (\`language: "la" | "cy" | "it" | "es" | "fr" | "en-us"\`).`
    );
  } else if (capabilities?.characterGlb || capabilities?.gltfModels || capabilities?.npcCrowd) {
    parts.push(
      `HOST-AGNOSTIC LIVING CHARACTERS, MULTILINGUAL VOICE & CROWD CONTRACT (Wrap/Connect Mode — Renderer-Independent):\n` +
        `- NEVER hand-code crude box/cylinder stick-figure people, guess anachronistic costumes, or shrink-wrap painted-on armor! Derive every character's exact attire, rank distinctions, headgear, footwear, and colors from the PRE-BUILD VERIFIED REFERENCE BLUEPRINTS & PHOTOS above, then compile standard binary glTF 2.0 rigged characters via \`POST /api/tornus/character/compile\` passing BOTH base fields (\`name, role, gender, heightMeters, primaryColor, secondaryColor, accentColor, bootColor, language, animations\`) AND the composable \`outfitSpec\` (\`{ torso: "layered_banded_armor" | "mail_armor" | "scale_armor" | "plate_cuirass" | "tailored_jacket" | "frock_coat" | "tunic" | "robe" | "shirt", lower: "draped_skirt" | "tailored_trousers" | "long_robe", belt: "none" | "simple" | "studded_apron" | "officer_belt_baldric" | "knotted_sash" | "sash", underArmorSkirt: "none" | "pteruges", chestInsignia: "none" | "phalerae_harness", sidearm: "none" | "scabbard_left" | "scabbard_right", secondarySidearm: "none" | "dagger_left" | "dagger_right", cloak: "none" | "shoulder_cloak" | "asymmetric_shoulder_cloak" | "full_cape", shinGuards: "none" | "contoured_greaves", footwear: "caligae_sandals" | "calcei_boots" | "strapped_sandals" | "flat_shoes" | "tall_boots", headgear: { style: "none" | "flared_helmet" | "domed_helmet" | "stovepipe" | "wide_brim_hat" | "cap" | "hood", neckGuard, cheekGuards, browVisor, crest: "none" | "transverse_arch" | "longitudinal_arch" | "plume", color, trimColor, crestColor } }\`) — or call Tier-3 \`POST /api/tornus/assets/generate-3d\` seeded with the pre-fetched Wikimedia \`referenceImageUrl\` for bespoke sculpted armor/helmets when configured!\n` +
        `- CONFIDENCE-GATED ENTITY ATOMIZATION & ASSEMBLY COHERENCE (Applies to ALL characters, devices, vehicles, props & structures): Whenever confidence in the exact sub-components of an entity is not high, atomize the entity into its discrete physical parts via targeted follow-up reference lookups and verify whole-assembly coherence BEFORE rendering — ensuring every part belongs to the same era/rank/engineering system, attaches cleanly, and makes functional sense together.\n` +
        `- For autonomous crowds (up to 64 agents per tick), use \`POST /api/npc/decide-batch\` (batched SubQ Snap calibrated sampling, hierarchy awareness, social turn-taking) and \`POST /api/npc/tts\` (\`format: "json"\`) for multilingual neural speech + 30 fps \`visemes.frames\`.`
    );
  }

  if (bundle.fidelity && (mode === "world" || capabilities?.gltfModels || capabilities?.characterGlb || capabilities?.pbrTextures)) {
    const f = bundle.fidelity;
    const budget = getClothAndLodBudgetForProfile(f.activeProfile);
    parts.push(
      `ACTIVE USER FIDELITY PROFILE ("${f.activeProfile}" · ${f.spec.label}):\n` +
        `- Representation budget: ${budget.summary} (embedded GLB textures capped at ${f.spec.maxEmbeddedTexturePx}px diffuse)\n` +
        `- Pass \`lod: ${f.spec.foliageLod}\` to \`runtime.foliage.createTree\`, \`lod: "${budget.characterLod}"\` and \`fidelityProfile: "${f.activeProfile}"\` to \`POST /api/tornus/character/compile\` (or \`runtime.createHumanoid\`), \`resolution: "${f.spec.textureResolution}"\` to PBR loads, and \`maxPolycount: ${f.spec.maxPolycount}\` on scanned/Objaverse model searches. Use \`runtime.cloth.createDrapedBanner(...)\` / \`runtime.cloth.registerClothMesh(...)\` for flags, curtains, and loose cloth (automatically distance-budgeted to ${budget.liveClothMaxInstances} live sims within ${budget.liveClothRadiusMeters} m; baked XPBD rest drape costs 0 ms/frame).`
    );
  }

  if ((bundle.geometryIntent?.routingGuidance || (bundle.objectRealism && bundle.objectRealism.length > 0)) && (mode === "world" || capabilities?.gltfModels || capabilities?.characterGlb || capabilities?.pbrTextures)) {
    const realismLines = (bundle.objectRealism ?? [])
      .slice(0, 5)
      .map(
        (d) =>
          `- [${d.materialClass}] "${d.subject}": ${d.guidance}`
      );
    parts.push(
      `GEOMETRY-CLASS ASSET ROUTING DIRECTIVE — UNIVERSAL OBJECT REALISM (NEVER fabricate primitive cylinder/capsule/tube proxies for non-polygonal objects — humans, clothing, armor, trees, animals, furniture, banners, props!):\n` +
        (bundle.geometryIntent?.routingGuidance ? `- ${bundle.geometryIntent.routingGuidance}\n` : "") +
        (realismLines.length > 0 ? `${realismLines.join("\n")}\n` : "") +
        `- For sculpted 3D props/vehicles/gear/animals, call \`runtime.assets.loadModel(query, { provider: "objaverse", maxPolycount })\` or \`POST /api/tornus/assets/resolve\` with \`provider: "objaverse"\` (798,759 zero-key CC .glb assets)!`
    );
  }

  if (bundle.assets.length > 0) {
    const isMoody = bundle.visualPalette?.mood === "dark_moody";
    const assetLines = bundle.assets.map((a) => {
      if (mode === "world") {
        if (a.kind === "hdri") {
          return isMoody
            ? `- [HDRI · subtle IBL reflections only] "${a.name}" (id="${a.id}") -> Reference is DARK/MOODY: use \`const hdri = await runtime.assets.loadHDRI("${a.id}", { setEnvironment: true, setBackground: false }); scope.onCleanup(() => hdri.dispose());\` and paint a faithful dark sky dome matching ${bundle.visualPalette!.skyTop} -> ${bundle.visualPalette!.horizonMid}!`
            : `- [HDRI · ${a.purpose}] "${a.name}" (id="${a.id}") -> \`const hdri = await runtime.assets.loadHDRI("${a.id}", { setEnvironment: true, setBackground: true }); scope.onCleanup(() => hdri.dispose());\``;
        }
        if (a.kind === "texture") {
          const pbrTint =
            isMoody && a.provider !== "paintedworlds"
              ? liftHexColor(bundle.visualPalette!.structureLower, 2.3, 98)
              : "";
          const provTag = a.provider === "paintedworlds" ? `, ${a.license}` : "";
          return `- [PBR MATERIAL · ${a.purpose}] "${a.name}" (id="${a.id}"${provTag}) -> \`const mat = await runtime.assets.loadPBRMaterial("${a.id}", { repeat: [4, 4]${pbrTint ? `, color: "${pbrTint}", envMapIntensity: 0.45` : ""} });\``;
        }
        if (a.kind === "model") {
          return `- [3D GLTF MODEL · ${a.purpose}] "${a.name}" (id="${a.id}") -> \`const m = await runtime.assets.loadModel("${a.id}", { targetHeight: 1.4 }); scope.addObject(m.group);\``;
        }
        return `- [IMAGE TEXTURE · ${a.purpose}] "${a.name}" (url="${a.urls.image ?? ""}") -> \`const { texture } = await runtime.assets.loadImageTexture("${a.id}");\``;
      }
      if (capabilities?.pbrTextures || capabilities?.gltfModels) {
        if (a.kind === "texture") {
          const maps = Object.entries(a.urls)
            .filter(([, u]) => Boolean(u))
            .map(([k, u]) => `${k}="${u}"`)
            .join(", ");
          return `- [PBR MATERIAL · ${a.purpose}] "${a.name}" (${a.provider}, ${a.license}) -> maps: { ${maps} }`;
        }
        if (a.kind === "model") {
          return `- [3D GLTF MODEL · ${a.purpose}] "${a.name}" (${a.provider}, ${a.license}) -> gltf URL: \`${a.urls.gltf ?? ""}\` (all relative .bin and texture files are already cached beside it, ZERO CORS!)`;
        }
      }
      const directUrl = a.urls.image || a.urls.diffuse || a.urls.gltf || a.urls.hdri || "";
      return `- [${a.kind.toUpperCase()} · ${a.purpose}] "${a.name}" (${a.license}, attribution: ${a.attribution}) -> same-origin cached URL: \`${directUrl}\` (load directly via \`<img src="${directUrl}">\` or \`fetch("${directUrl}")\` with ZERO CORS!)`;
    });
    parts.push(
      `PRE-FETCHED LOCAL CC0/OPEN ASSETS (ALREADY DOWNLOADED & CACHED ON DISK — <10ms SAME-ORIGIN LOAD, ZERO CORS):\n` +
        `${assetLines.join("\n")}\n` +
        `USE these verified pre-fetched assets directly instead of flat untextured solid colors or crude fallback boxes wherever they fit (remember in async mount() or Promise.then() to check an \`alive\` flag cleared in \`scope.onCleanup\`).`
    );
  }

  if (parts.length === 0) return "";
  return `\n\n=== PRE-BUILD GROUNDING & ASSET MANIFEST ===\n${parts.join("\n\n")}\n=== END PRE-BUILD GROUNDING ===`;
}

/**
 * Universal Pre-Build Grounding Engine (Roadmap Items 1, 2 & 3 unified):
 * Before Stage 1 starts coding (or during Stage Plan Review), detects:
 * 1. Scene Intent (`replace_world` vs `replace_feature` vs `additive`)
 * 2. External factual/architectural Reference Blueprints (Wikipedia MediaWiki deep section extracts)
 * 3. External CC0/Open Assets (Poly Haven PBR/HDRI/GLTF + Wikimedia Commons images/SVGs)
 * Fetches all references and assets in parallel into local same-origin disk cache so both
 * the Stage Planner and Brain A build with real facts and real assets on the first try.
 */
export class PreBuildGrounder {
  private readonly client: SavantClient;

  constructor(
    cfg: TornusConfig,
    private readonly knowledge?: KnowledgePipeline | null,
    private readonly assetBridge?: AssetBridge | null
  ) {
    this.client = new SavantClient(cfg);
  }

  async ground(params: {
    instruction: string;
    mode: "world" | "wrap";
    manifestName?: string | null;
    capabilities?: TornusCapabilities | null;
    fidelityProfile?: FidelityProfile;
    scope?: SnapRouteDecision["scope"];
    scopeConfidence?: number;
    liveInventory?: string;
    signal?: AbortSignal;
  }): Promise<PreBuildGroundingBundle> {
    const clean = params.instruction.trim();
    const t0 = performance.now();
    const explicit = detectExplicitSceneIntent(clean, params.mode);
    const geometryIntent = classifyGeometryIntent(clean);
    const fidelity = resolveFidelityIntent(clean, params.fidelityProfile ?? "balanced", geometryIntent);
    const highConfQuickTweak =
      params.scope === "quick_tweak" &&
      (params.scopeConfidence ?? 0) >= SNAP_CASCADE_CONFIDENCE_THRESHOLD;

    if (!clean || clean.length < 14 || highConfQuickTweak) {
      return {
        sceneIntent: explicit?.intent ?? "additive",
        sceneIntentReason: explicit?.reason ?? "Quick tweak or short prompt — additive.",
        ...(geometryIntent.classes.length > 0 ? { geometryIntent } : {}),
        fidelity,
        references: [],
        assets: [],
        elapsedMs: 0,
        estimatedUsd: 0,
      };
    }

    const supports3dAssets =
      params.mode === "world" ||
      Boolean(params.capabilities?.pbrTextures || params.capabilities?.gltfModels);
    const stylizedArt = isStylizedArtDirection(clean);

    const assetHint = supports3dAssets
      ? `For 3D worlds and scenes (including wrapped WebGPU/Three.js engines with pbrTextures/gltfModels), request up to 4 concrete open PBR/3D assets ONLY when genuinely needed: 1 "hdri" ONLY when sceneIntent is "replace_world" or user asks to change sky/lighting (e.g. "overcast mountain"), 1-2 "texture" (stone wall, grass turf, roof slate, terracotta, wood planks, cobblestone, mud, asphalt, metal), and 1-2 "model" for static environment props, vehicles, furniture, animals, weapons, or museum artifacts across our zero-key Tier-2 open CC libraries: Poly Haven ("barrel", "crate", "bench", "fern", "shrub", "street lamp", "rock", "fire pit"), Smithsonian ("provider":"smithsonian" for museum 3D scans like "roman bust", "amphora", "marble statue", "fossil", "relic"), or Objaverse ("provider":"objaverse" — 798,759 Creative Commons artist .glb models for virtually ANY crafted prop, vehicle, cart, tent, brazier, banner stand, animal, furniture, or historical gear!). Avoid massive multi-million-poly photogrammetry full trees in Poly Haven (trees use Layer-1 runtime.foliage.createTree + lightweight Poly Haven shrubs/ferns!). NEVER request "model" assets for human characters, clothing, or hats—Layer-1 runtime.createHumanoid and /api/tornus/character/compile already build MakeHuman CC0 humans + Objaverse PBR headgear/armor/sidearms + .mhclo clothes/hair/boots natively! Return [] if the prompt only adds characters/NPCs/dialogue/UI onto the existing courtyard.` +
        (stylizedArt
          ? ` Stylized/fantasy art direction detected: "texture" queries will search Painted Worlds (500 hand-painted 1K PBR surfaces across magic/crystal caverns, lantern market, castle walls, timber, shingles, foliage, sci-fi starship, and alien spores — e.g. "gold veined azurite crystal", "painted cedar shingles", "mossy temple floor", "alien hull spores"); keep "hdri" and "model" as simple Poly Haven CC0 terms.`
          : "")
      : `For 2D/web apps, ONLY request "image" (Wikimedia Commons photos/diagrams/SVGs) if the user explicitly asks for real external photography, portraits, planets, maps, or historical diagrams—NEVER request 3D PBR "texture" or "model" assets for 2D simulations, physics, UI tools, or editors! When the user explicitly asks for a multi-item real photo set (e.g. multiple planets or landmarks), emit 3-4 DISTINCT specific "image" queries. Return [] for pure code/UI/physics/shader/data tools.`;

    const checklistHint =
      params.mode === "wrap"
        ? "- fidelityChecklist (3-5 concrete bullets): unpack the user's IMPLICIT experiential and lifecycle expectations so the feature feels unmistakably real rather than a sterile grid/tech-demo: (1) sensory & physical authenticity (what makes a human instantly recognize and feel it—e.g. natural scalloped drape/folds/sway from discrete anchor points rather than a flat rigid grid, smooth responsive manipulation), (2) persistent object lifecycle (converted/created items persist live on canvas in a keyed collection even after deselection or using other tools, hiding the static original until reverted—never vanishing or resetting on deselect), (3) optional diagnostic overlays (heatmaps/wireframes/metrics ship with an explicit toggle switch so the natural look shines first), (4) responsive defaults that work effortlessly on a casual drag."
        : "- fidelityChecklist (0-5 concrete bullets): when recreating a known game level, real landmark, or domain-authentic tool, list the exact recognizable zone-by-zone map progression, iconic silhouettes, atmospheric lighting/color mood, and signature mechanics so the build feels unmistakable rather than generic! When converting/reimagining the CURRENT running scene or app (e.g. 'turn this courtyard into an isometric game'), inspect LIVE_SCENE_INVENTORY and automatically include every currently live character, prop, and signature behavior so nothing already on screen gets dropped.";
    const refQueryHint =
      params.mode === "wrap"
        ? '- referenceQueries (0-3 items): Add whenever the user names a specific real-world, historical, cultural, or military subject (characters, soldiers, clothing, armor, headgear, footwear, landmarks, planets, or technical standards) so we pull real Wikipedia/Wikimedia visual references BEFORE picking silhouettes, outfits, or materials — NEVER guess period costumes from memory! Return [] for generic UI/physics/chart/editor tools.'
        : '- referenceQueries (0-3 items): Add whenever referencing a real game level, fictional location, landmark, historical/cultural/military character or uniform (ALWAYS pull real Wikipedia visual reference articles for their actual clothing, armor, headgear, and footwear so we never invent generic costumes!), or scientific/engineering system. CRITICAL SOURCE SELECTION: for ANY video game level/mission/map, query BOTH `"wikiHost":"strategywiki.org"` AND `"wikiHost":"<franchise>.fandom.com"`; for real-world landmarks, historical figures/attire, and science, use `"wikiHost":"en.wikipedia.org"`. Return [] for generic UI/abstract prompts.';

    const sys = [
      "You are Tornus's universal Pre-Build Grounding & Intent Analyzer for runtime-malleable software.",
      "Given USER_REQUEST and APP_MODE, decide four things in ONE tiny JSON object (no markdown fences):",
      '{"sceneIntent":"additive|replace_world|replace_feature","sceneIntentReason":"<short reason>","fidelityChecklist":["<concrete experiential, lifecycle, visual, or mechanical anchor the user expects>"],"referenceQueries":[{"topic":"<exact page/subject title>","focus":"<zone progression, level layout, architecture, enemies, weapons, specs>","wikiHost":"en.wikipedia.org|strategywiki.org|<franchise>.fandom.com"}],"assetQueries":[{"query":"<simple 1-3 word CC0/Wikimedia search term>","kind":"hdri|texture|model|image","purpose":"<where used>"}]}',
      "Rules:",
      "- Keep internal reasoning tiny (<45 words) and emit JSON immediately.",
      "- sceneIntent:",
      '  * "replace_world" (ONLY in world mode): user wants a distinct full scene, recreated game level, real-world landmark/environment, or complete world conversion where the starter stone courtyard & floating orb should be cleanly hidden (Undo restores it).',
      '  * "replace_feature": user asks to redesign/replace a specific existing component or subsystem.',
      '  * "additive": user wants to add a feature, tool, prop, NPC, vehicle, or panel onto the existing app/world.',
      checklistHint,
      refQueryHint,
      `- assetQueries (0-4 items): ${assetHint}`,
    ].join("\n");

    const snapTrusted = (params.scopeConfidence ?? 0) >= SNAP_CASCADE_CONFIDENCE_THRESHOLD;
    const userMsg = [
      `APP_MODE: ${params.mode}`,
      `TARGET_APP: ${params.manifestName || params.mode}`,
      `SNAP_SCOPE: ${snapTrusted && params.scope ? `${params.scope} (${Math.round((params.scopeConfidence ?? 0) * 100)}%)` : "escalated_to_savant (<90%)"}`,
      ...(params.liveInventory ? [`LIVE_SCENE_INVENTORY:\n${params.liveInventory}`] : []),
      `USER_REQUEST: ${clean.slice(0, 900)}`,
    ].join("\n");

    let probe: GroundingPlanProbe;
    let estimatedUsd = 0;

    try {
      const res = await this.client.chatStream(
        [
          { role: "system", content: sys },
          { role: "user", content: userMsg },
        ],
        {
          runName: "tornus_grounding_probe",
          // SubQ Savant counts internal reasoning tokens inside max_tokens; give ample headroom
          // so fidelityChecklist + referenceQueries + assetQueries JSON never truncates mid-object.
          maxTokens: 2_800,
          reasoningEffort: "low",
          timeoutMs: 28_000,
          maxRetries: 1,
          signal: params.signal,
        }
      );
      estimatedUsd = res.usage.estimatedUsd;
      probe = parseGroundingProbeJson(res.content, clean, params.mode);
    } catch {
      probe = {
        sceneIntent: explicit?.intent ?? "additive",
        sceneIntentReason: explicit?.reason ?? "Fallback additive intent.",
        fidelityChecklist: [],
        referenceQueries: [],
        assetQueries: [],
      };
    }

    if (params.signal?.aborted) {
      return {
        sceneIntent: probe.sceneIntent,
        sceneIntentReason: probe.sceneIntentReason,
        fidelityChecklist: probe.fidelityChecklist,
        references: [],
        assets: [],
        elapsedMs: Math.round(performance.now() - t0),
        estimatedUsd,
      };
    }

    // Fetch Reference Blueprints + Pre-fetch CC0/Open Assets in parallel with per-item timeouts
    // so one slow download NEVER discards already-completed references or other cached assets.
    const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T | null> =>
      Promise.race([
        p,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
      ]);

    const refsPromise: Promise<GroundedReference[]> =
      this.knowledge && probe.referenceQueries.length > 0
        ? Promise.allSettled(
            probe.referenceQueries.map((q) =>
              withTimeout(
                this.knowledge!.fetchReferenceBlueprint(q.topic, q.focus, {
                  wikiHost: q.wikiHost,
                  sampleImages: true,
                }),
                12_000
              )
            )
          ).then((settled) => {
            const out: GroundedReference[] = [];
            const seenUrls = new Set<string>();
            for (const s of settled) {
              if (s.status !== "fulfilled" || !s.value) continue;
              const bp: ReferenceBlueprint = s.value;
              const key = bp.sourceUrl.toLowerCase();
              if (seenUrls.has(key)) continue;
              seenUrls.add(key);
              out.push({
                topic: bp.topic,
                focus: bp.focus,
                title: bp.title,
                wikiHost: bp.wikiHost,
                sourceUrl: bp.sourceUrl,
                summary: bp.summary,
                blueprint: bp.blueprint,
                keyFacts: bp.keyFacts,
                ...(bp.referenceImages?.length ? { referenceImages: bp.referenceImages } : {}),
                ...(bp.visualPalette ? { visualPalette: bp.visualPalette } : {}),
                cached: bp.cached,
              });
            }
            return out;
          })
        : Promise.resolve([]);

    const assetsPromise: Promise<GroundedAsset[]> =
      this.assetBridge && probe.assetQueries.length > 0
        ? this.assetBridge
            .preFetch(
              probe.assetQueries.map((q) => ({
                ...q,
                resolution: fidelity.spec.textureResolution,
                ...(q.kind === "model" ? { maxPolycount: fidelity.spec.maxPolycount } : {}),
              }))
            )
            .then((bundles) =>
              bundles.map((b) => ({
                id: b.id,
                name: b.name,
                kind: b.kind,
                provider: b.provider,
                purpose: b.purpose,
                license: b.license,
                attribution: b.attribution,
                urls: b.urls,
                thumbnailUrl: b.thumbnailUrl,
                cached: b.cached,
              }))
            )
            .catch(() => [])
        : Promise.resolve([]);

    const [references, assets] = await Promise.all([refsPromise, assetsPromise]);
    const elapsedMs = Math.round(performance.now() - t0);

    // Aggregate reference screenshots and (for replace_world ONLY) measured visual palette from fetched wiki blueprints
    const referenceImages: ReferenceImagePreview[] = [];
    const seenImgUrl = new Set<string>();
    const seenImgStem = new Set<string>();
    let visualPalette: VisualPaletteSample | undefined;
    for (const r of references) {
      if (
        probe.sceneIntent === "replace_world" &&
        r.visualPalette &&
        (!visualPalette || r.visualPalette.sampledImages > visualPalette.sampledImages)
      ) {
        visualPalette = r.visualPalette;
      }
      if (r.referenceImages) {
        for (const img of r.referenceImages) {
          const normStem = (img.title || "")
            .toLowerCase()
            .replace(/\b\d+px\b/g, "")
            .replace(/\.[a-z0-9]{2,5}$/i, "")
            .replace(/[^a-z0-9]+/g, "")
            .slice(0, 42);
          if (seenImgUrl.has(img.localUrl) || (normStem.length >= 6 && seenImgStem.has(normStem))) {
            continue;
          }
          seenImgUrl.add(img.localUrl);
          if (normStem.length >= 6) seenImgStem.add(normStem);
          referenceImages.push(img);
        }
      }
    }

    if (references.length > 0 || assets.length > 0 || probe.sceneIntent === "replace_world") {
      const palTag = visualPalette
        ? ` | palette=${visualPalette.mood}(L=${visualPalette.meanLuminance},sky=${visualPalette.skyTop},wall=${visualPalette.structureLower})`
        : "";
      console.log(
        `[Tornus Grounding] intent=${probe.sceneIntent} | checklist=${probe.fidelityChecklist.length} | refs=${references.length} (${references.map((r) => `${r.wikiHost || "wiki"}:${r.title}`).join(", ") || "none"}) | refImgs=${referenceImages.length}${palTag} | assets=${assets.length} (${assets.map((a) => `${a.kind}:${a.id}`).join(", ") || "none"}) | ${elapsedMs}ms`
      );
    }

    const realismSubjects = Array.from(
      new Set([
        ...geometryIntent.humanSubjects,
        ...geometryIntent.organicSubjects,
        ...geometryIntent.bespokeSubjects,
        ...geometryIntent.structuralSubjects,
        ...probe.assetQueries.map((q) => q.query),
      ])
    ).slice(0, 8);
    const seenRealismClasses = new Set<string>();
    const objectRealism: ObjectRealismDecision[] = [];
    for (const subj of realismSubjects.length > 0 ? realismSubjects : [clean.slice(0, 80)]) {
      const dec = classifySceneObjectRealism(subj);
      const key = `${dec.materialClass}:${dec.subject.toLowerCase()}`;
      if (!seenRealismClasses.has(key)) {
        seenRealismClasses.add(key);
        objectRealism.push(dec);
      }
    }

    return {
      sceneIntent: probe.sceneIntent,
      sceneIntentReason: probe.sceneIntentReason,
      ...(geometryIntent.classes.length > 0 ? { geometryIntent } : {}),
      ...(objectRealism.length > 0 ? { objectRealism } : {}),
      fidelity,
      fidelityChecklist: probe.fidelityChecklist,
      ...(visualPalette ? { visualPalette } : {}),
      ...(referenceImages.length > 0 ? { referenceImages: referenceImages.slice(0, 4) } : {}),
      references,
      assets,
      elapsedMs,
      estimatedUsd,
    };
  }
}
