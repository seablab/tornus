import type { FidelityProfile } from "./preBuildGrounding";

export type ObjectMaterialClass =
  | "architectural_geometric"
  | "cloth_draped"
  | "rigid_crafted_gear"
  | "organic_sculpted";

export type AssetProvenanceKind =
  | "tier2_cc0_artist_mesh"
  | "tier3_reference_to_3d"
  | "xpbd_simulated_cloth"
  | "rigid_anatomical_shell"
  | "procedural_placeholder";

export interface ObjectRealismDecision {
  subject: string;
  materialClass: ObjectMaterialClass;
  allowPolygonalPrimitives: boolean;
  requiresClothSimulation: boolean;
  requiresRigidBoneMount: boolean;
  preferredSources: AssetProvenanceKind[];
  guidance: string;
}

export interface FidelityPhysicsAndLodBudget {
  profile: FidelityProfile;
  characterLod: "hero" | "mid" | "crowd";
  bakeCompileTimeClothDrape: boolean;
  liveClothMaxInstances: number;
  liveClothRadiusMeters: number;
  liveClothSubsteps: number;
  maxCharacterTriangles: number;
  summary: string;
}

const ARCHITECTURAL_RE =
  /\b(wall|rampart|fort|tower|gatehouse|plaza|courtyard|floor|ground|road|path|bridge|dam|spillway|building|house|hall|column|pillar|arch|stairs|steps|bench|table|crate|box|platform|terrain|hill|cliff|water|basin|pool|fence|post|beam|roof|brick|stone\s+block)\b/i;

const CLOTH_DRAPED_RE =
  /\b(jacket|blazer|coat|frock|suit|shirt|blouse|tunic|robe|toga|chiton|skirt|dress|gown|trouser|pants|cloak|cape|mantle|hood|scarf|sash|curtain|drape|flag|banner|pennant|standard|sail|tent|canopy|tapestry|tablecloth|cloth)\b/i;

const RIGID_CRAFTED_GEAR_RE =
  /\b(armor|armour|lorica|cuirass|breastplate|pauldron|shoulder\s+guard|helmet|galea|kabuto|helm|greave|ocreae|shin\s+guard|shield|scutum|sword|gladius|katana|spear|pilum|axe|hammer|scabbard|crown|visor|gauntlet|buckler|weapon|lantern|goblet|chalice|pottery|amphora|chair|throne|carriage|chariot|cart|ship|boat|car|truck|aircraft|spaceship|mech|robot)\b/i;

const ORGANIC_SCULPTED_RE =
  /\b(human|person|man|woman|soldier|legionary|centurion|knight|samurai|comedian|civilian|npc|character|crowd|tree|oak|olive|pine|palm|willow|bush|shrub|fern|flower|plant|vine|foliage|horse|dog|wolf|bird|eagle|lion|deer|animal|creature|dragon|statue|bust|sculpture|fossil|rock|boulder)\b/i;

/**
 * Universal Object Realism Classifier (generalizable across ALL Tornus modes — Mode 1, Mode 2 wrapped
 * apps, Mode 3 Blender/Unreal). Separates pure architectural polygons from cloth, rigid crafted gear,
 * and organic sculpted subjects so Tornus never substitutes math tubes for non-polygonal objects.
 */
export function classifySceneObjectRealism(description: string): ObjectRealismDecision {
  const subject = description.trim();
  const low = subject.toLowerCase();

  if (CLOTH_DRAPED_RE.test(low)) {
    return {
      subject,
      materialClass: "cloth_draped",
      allowPolygonalPrimitives: false,
      requiresClothSimulation: true,
      requiresRigidBoneMount: false,
      preferredSources: ["tier2_cc0_artist_mesh", "xpbd_simulated_cloth", "tier3_reference_to_3d"],
      guidance:
        "Tailored/draped cloth MUST use an independent artist-sculpted CC0 `.mhclo` garment or an XPBD gravity-draped cloth mesh against anatomical capsule colliders — NEVER skin-extruded wetsuits or glued math cylinders.",
    };
  }

  if (RIGID_CRAFTED_GEAR_RE.test(low)) {
    return {
      subject,
      materialClass: "rigid_crafted_gear",
      allowPolygonalPrimitives: false,
      requiresClothSimulation: false,
      requiresRigidBoneMount: true,
      preferredSources: ["tier2_cc0_artist_mesh", "tier3_reference_to_3d", "rigid_anatomical_shell"],
      guidance:
        "Rigid crafted gear/armor/helmets/props MUST use a real CC0 sculpted mesh or Tier-3 Reference-to-3D `.glb` mounted as a single-bone rigid attachment (never soft-skinned rubbery tubes across moving arms).",
    };
  }

  if (ORGANIC_SCULPTED_RE.test(low)) {
    return {
      subject,
      materialClass: "organic_sculpted",
      allowPolygonalPrimitives: false,
      requiresClothSimulation: false,
      requiresRigidBoneMount: false,
      preferredSources: ["tier2_cc0_artist_mesh", "tier3_reference_to_3d"],
      guidance:
        "Organic/sculpted subjects (humans, trees, animals, statues) MUST use MakeHuman CC0, Layer-1 botanical foliage, Poly Haven/Smithsonian CC0 scans, or Tier-3 Reference-to-3D — NEVER geometric primitives.",
    };
  }

  if (ARCHITECTURAL_RE.test(low)) {
    return {
      subject,
      materialClass: "architectural_geometric",
      allowPolygonalPrimitives: true,
      requiresClothSimulation: false,
      requiresRigidBoneMount: false,
      preferredSources: ["tier2_cc0_artist_mesh"],
      guidance:
        "Geometric/architectural structure: native engine polygons + real photographed CC0 PBR materials (Poly Haven / AmbientCG) are ideal and fast.",
    };
  }

  // Conservative default for unknown hero props: prefer real CC0 scan or Tier-3 3D over math tubes
  return {
    subject,
    materialClass: "rigid_crafted_gear",
    allowPolygonalPrimitives: false,
    requiresClothSimulation: false,
    requiresRigidBoneMount: false,
    preferredSources: ["tier2_cc0_artist_mesh", "tier3_reference_to_3d"],
    guidance:
      "Check Tier-2 open CC0 catalogs (Poly Haven / Smithsonian) or Tier-3 Reference-to-3D before hand-coding polygons.",
  };
}

/**
 * Decoupled Build-Time vs Runtime Resource Model tied directly to Tornus's User-Controlled Fidelity Profiles:
 * - Build-time realism (real sculpted meshes + baked XPBD rest drape) is ALWAYS enabled (0 ms/frame GPU penalty).
 * - Runtime cost scales cleanly via mesh LOD decimation & distance-budgeted live XPBD cloth sway.
 */
export function getClothAndLodBudgetForProfile(profile: FidelityProfile): FidelityPhysicsAndLodBudget {
  if (profile === "performance") {
    return {
      profile: "performance",
      characterLod: "mid",
      bakeCompileTimeClothDrape: true,
      liveClothMaxInstances: 0,
      liveClothRadiusMeters: 0,
      liveClothSubsteps: 0,
      maxCharacterTriangles: 18_000,
      summary:
        "Fast: real sculpted meshes decimated to Mid LOD (~45% tris) + baked compile-time XPBD cloth drape (0 ms/frame live cloth physics).",
    };
  }
  if (profile === "cinematic") {
    return {
      profile: "cinematic",
      characterLod: "hero",
      bakeCompileTimeClothDrape: true,
      liveClothMaxInstances: 8,
      liveClothRadiusMeters: 24,
      liveClothSubsteps: 4,
      maxCharacterTriangles: 65_000,
      summary:
        "Ultra: full Hero LOD sculpted meshes + baked XPBD rest drape + live XPBD cloth sway on nearest 8 rigs within 24 m.",
    };
  }
  return {
    profile: "balanced",
    characterLod: "hero",
    bakeCompileTimeClothDrape: true,
    liveClothMaxInstances: 3,
    liveClothRadiusMeters: 12,
    liveClothSubsteps: 2,
    maxCharacterTriangles: 42_000,
    summary:
      "Balanced: Hero LOD sculpted meshes + baked XPBD rest drape + live XPBD cloth sway on nearest 3 rigs within 12 m (<0.4 ms/frame).",
  };
}
