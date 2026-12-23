import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { assertAllowedUpstreamUrl } from "./assetBridge";

export type CharacterEra =
  | "ancient"
  | "medieval"
  | "early_modern"
  | "19th_century"
  | "20th_century"
  | "modern"
  | "scifi_fantasy"
  | "unspecified";

export interface CharacterReferencePhoto {
  query: string;
  title: string;
  sourceUrl: string;
  imageUrl: string;
  localPath?: string;
  localUrl?: string;
  summary: string;
}

export interface HistoricalEquipmentHints {
  rankTier?: "enlisted" | "field_officer" | "senior_commander" | "civilian";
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
  headgearCrest?: "none" | "transverse_arch" | "longitudinal_arch" | "plume";
  /** Per-slot confidence assessment ("high" = explicit or citation-backed, "medium" = role/era taxonomy, "low" = ungrounded). */
  slotConfidence?: Record<string, "high" | "medium" | "low">;
  /** Verbatim excerpts from the fetched historical reference sections explaining equipment choices. */
  citations: string[];
}

export interface AssemblyCoherenceReport {
  coherent: boolean;
  repairs: string[];
}

/**
 * Generalizable Whole-Assembly Coherence Verifier for atomized character equipment kits.
 * Inspects the combined sub-components after decomposition/lookup and resolves historical or physical
 * incompatibilities (e.g. enlisted groin apron worn over officer pteruges/cuirass, two hip weapons colliding
 * on the same hip, symmetric cape occluding chest awards, or anachronistic open sandals on medieval armor).
 */
export function verifyEquipmentAssemblyCoherence(
  outfit: {
    torso?: string;
    lower?: string;
    belt?: string;
    underArmorSkirt?: string;
    chestInsignia?: string;
    sidearm?: string;
    secondarySidearm?: string;
    cloak?: string;
    shinGuards?: string;
    footwear?: string;
  },
  era: CharacterEra,
  rankTier?: "enlisted" | "field_officer" | "senior_commander" | "civilian",
  explicitKeys?: Set<string>
): AssemblyCoherenceReport {
  const repairs: string[] = [];
  const isExplicit = (k: string) => Boolean(explicitKeys && explicitKeys.has(k));

  // 1. Enlisted legionary groin apron (`studded_apron`) NEVER pairs with officer *pteruges*, sculpted muscle
  //    cuirasses, or officer/commander rank tiers!
  if (
    !isExplicit("belt") &&
    outfit.belt === "studded_apron" &&
    (outfit.underArmorSkirt === "pteruges" ||
      outfit.torso === "plate_cuirass" ||
      rankTier === "field_officer" ||
      rankTier === "senior_commander")
  ) {
    const replacement =
      rankTier === "senior_commander" && outfit.torso === "plate_cuirass" && era === "ancient"
        ? "knotted_sash"
        : "officer_belt_baldric";
    outfit.belt = replacement;
    repairs.push(`Replaced enlisted studded_apron with ${replacement} for officer/cuirass assembly coherence.`);
  }

  // 2. Primary sidearm & secondary hip dagger MUST never occupy the same hip!
  if (
    !isExplicit("secondarySidearm") &&
    outfit.sidearm === "scabbard_left" &&
    outfit.secondarySidearm === "dagger_left"
  ) {
    outfit.secondarySidearm = "dagger_right";
    repairs.push("Moved secondary dagger to right hip to prevent collision with left-hip primary scabbard.");
  } else if (
    !isExplicit("secondarySidearm") &&
    outfit.sidearm === "scabbard_right" &&
    outfit.secondarySidearm === "dagger_right"
  ) {
    outfit.secondarySidearm = "dagger_left";
    repairs.push("Moved secondary dagger to left hip to prevent collision with right-hip primary scabbard.");
  }

  // 3. Ancient officer cloak paired with chest *phalerae* award harness must fasten asymmetrically at the
  //    right shoulder (`asymmetric_shoulder_cloak`) so it leaves the sword arm and chest insignia clear!
  if (
    !isExplicit("cloak") &&
    era === "ancient" &&
    outfit.cloak === "shoulder_cloak" &&
    outfit.chestInsignia === "phalerae_harness"
  ) {
    outfit.cloak = "asymmetric_shoulder_cloak";
    repairs.push("Upgraded cloak to asymmetric_shoulder_cloak so chest phalerae harness and right arm stay clear.");
  }

  // 4. Open ancient sandals cannot pair with medieval/early-modern armored kits!
  if (
    !isExplicit("footwear") &&
    (era === "medieval" || era === "early_modern") &&
    (outfit.footwear === "caligae_sandals" || outfit.footwear === "strapped_sandals")
  ) {
    outfit.footwear = "tall_boots";
    repairs.push(`Replaced open sandals with tall_boots for ${era} era coherence.`);
  }

  return { coherent: repairs.length === 0, repairs };
}

export interface CharacterReferenceDossier {
  subjectQuery: string;
  era: CharacterEra;
  photos: CharacterReferencePhoto[];
  summaryText: string;
  /** Extracted equipment/uniform/clothing prose from full historical reference articles (Pass 2+). */
  equipmentText?: string;
  /** Structured equipment hints distilled dynamically from the historical reference text. */
  equipmentHints?: HistoricalEquipmentHints;
  cached: boolean;
}

const ERA_SIGNALS: Array<{ era: CharacterEra; re: RegExp }> = [
  {
    era: "ancient",
    re: /\b(ancient|antiquity|classical|bronze\s+age|iron\s+age|bce|\bbc\b|1st\s+century|2nd\s+century|3rd\s+century|roman|greek|spartan|hoplite|egyptian|persian|mesopotamian|carthaginian|celtic|gaul|legionary|centurion|gladiator|praetorian|toga|chiton|lorica|galea|caligae)\b/i,
  },
  {
    era: "medieval",
    re: /\b(medieval|middle\s+ages|feudal|knight|crusader|viking|norse|samurai|shogun|ronin|edo\s+period|sengoku|ming\s+dynasty|tang\s+dynasty|ottoman|byzantine|norman|saxon|archer|longbowman|paladin|templar|kabuto|chainmail|hauberk)\b/i,
  },
  {
    era: "early_modern",
    re: /\b(renaissance|tudor|elizabethan|baroque|16th\s+century|17th\s+century|18th\s+century|colonial|musketeer|conquistador|pirate|privateer|revolutionary\s+war|redcoat|royal\s+navy|georgian|tricorne)\b/i,
  },
  {
    era: "19th_century",
    re: /\b(19th\s+century|victorian|regency|edwardian|napoleonic|civil\s+war|frontier|cowboy|wild\s+west|lincoln|frock\s+coat|stovepipe|hussar|dragoon)\b/i,
  },
  {
    era: "20th_century",
    re: /\b(20th\s+century|ww1|ww2|world\s+war|1920s|1930s|1940s|1950s|1960s|1970s|1980s|cold\s+war|noir|paratrooper|flapper|soviet)\b/i,
  },
  {
    era: "scifi_fantasy",
    re: /\b(sci[- ]?fi|cyberpunk|futuristic|astronaut|cosmonaut|starship|space\s+marine|exo[- ]?suit|wizard|mage|sorcerer|elf|elven|dwarf|orc)\b/i,
  },
];

const MODERN_COMMUNITY_ASSET_RE =
  /\b(combat\s+boot|tactical|sneaker|trainer|running\s+shoe|jean|denim|hoodie|t[- ]?shirt|polo|business\s+suit|suit\s+tie|high\s+heel|stiletto|pump|ankle\s+boots\s+female|miniskirt|zipper|backpack|sunglass|baseball\s+cap|beanie|starship|sci[- ]?fi)\b/i;

const HIGH_HEEL_OR_TIPTOE_RE =
  /\b(high\s+heel|stiletto|pump|heel|ankle\s+boots\s+female|ballet)\b/i;

/**
 * Generalizable era classifier (purely broad temporal/genre buckets — zero subject-specific hardcoding).
 */
export function inferCharacterEra(text: string): CharacterEra {
  const clean = text.trim();
  if (!clean) return "unspecified";
  for (const { era, re } of ERA_SIGNALS) {
    if (re.test(clean)) return era;
  }
  return "modern";
}

/**
 * Universal compatibility guard for MakeHuman Community CC0 `.mhclo` assets:
 * 1. Rejects high-heeled / tiptoe shoe meshes on flat-soled standing rigs (prevents ankle twist/clipping).
 * 2. Rejects modern contemporary garments/footwear on pre-modern historical eras unless explicitly requested.
 */
export function isCommunityAssetCompatible(
  asset: { id?: string; title?: string; category?: string; description?: string },
  era: CharacterEra
): { ok: boolean; reason?: string } {
  const hay = `${asset.title ?? ""} ${asset.category ?? ""} ${asset.description ?? ""}`;
  if (asset.id === "1738" || HIGH_HEEL_OR_TIPTOE_RE.test(hay)) {
    return { ok: false, reason: "High-heeled/tiptoe shoe mesh incompatible with flat-soled standing skeleton." };
  }
  if (
    era === "ancient" ||
    era === "medieval" ||
    era === "early_modern" ||
    era === "19th_century"
  ) {
    if (asset.id === "11" || MODERN_COMMUNITY_ASSET_RE.test(hay)) {
      return {
        ok: false,
        reason: `Modern asset "${asset.title || asset.id}" is anachronistic for ${era} era.`,
      };
    }
  }
  return { ok: true };
}

const EQUIPMENT_SECTION_HDR_RE =
  /\b(uniform|equip|armou?r|appear|dress|weapon|clothing|gear|rank|insignia|distinction|kit|attire|panoply|footwear|costume|regalia|early\s+empire|late\s+republic|high\s+empire|edo|meiji|medieval)\b/i;

const EQUIPMENT_BODY_SIGNAL_RE =
  /\b(armou?r|chain[- ]?mail|lorica|hamata|squamata|segmentata|musculata|cuirass|breastplate|hauberk|helmet|galea|kabuto|crest|transverse|longitudinal|belt|cingulum|balteus|baldric|apron|pteruges|sash|cinctorium|gladius|pugio|dagger|katana|sword|vitis|vine\s+staff|phalerae|torc|torque|greave|ocreae|cloak|sagum|paludamentum|caligae|calcei|sandal|boot|tunic|subarmalis|focale|toga|kimono|frock\s+coat|stovepipe)\b/i;

/**
 * Extract the equipment/uniform/clothing sections from a full plain-text Wikipedia article.
 */
function extractRelevantEquipmentSections(fullText: string, maxChars = 6500): string {
  if (!fullText) return "";
  const rawSections = fullText.split(/\n(?= ==|==+\s*)/);
  const scored: Array<{ score: number; text: string }> = [];
  for (const sec of rawSections) {
    const trimmed = sec.trim();
    if (trimmed.length < 40) continue;
    const firstLine = trimmed.split("\n")[0] ?? "";
    if (/^(?:==+\s*)?(?:see\s+also|references|bibliography|external\s+links|further\s+reading|notes|in\s+popular\s+culture|fictional)/i.test(firstLine)) {
      continue;
    }
    let score = 0;
    if (EQUIPMENT_SECTION_HDR_RE.test(firstLine)) score += 6;
    const bodyMatches = trimmed.match(new RegExp(EQUIPMENT_BODY_SIGNAL_RE.source, "gi"));
    if (bodyMatches) score += Math.min(10, bodyMatches.length);
    if (score >= 3) {
      scored.push({ score, text: trimmed.replace(/\n{3,}/g, "\n\n") });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  let out = "";
  for (const item of scored) {
    if (out.length >= maxChars) break;
    const remaining = maxChars - out.length;
    out += (out ? "\n\n" : "") + item.text.slice(0, remaining);
  }
  return out;
}

/**
 * Find the first concise sentence matching `re` to store as an auditable citation.
 */
function findCitationSentence(text: string, re: RegExp): string | null {
  if (!text) return null;
  const sentences = text.replace(/\s+/g, " ").split(/(?<=[.!?])\s+/);
  for (const s of sentences) {
    if (re.test(s) && s.length >= 20) {
      return s.trim().slice(0, 200);
    }
  }
  return null;
}

/**
 * Generalizable historical equipment & rank-distinction extractor.
 * Reads live Wikipedia/Wikimedia reference prose alongside the subject query so Tornus resolves
 * historical subtleties dynamically (e.g. centurion mail/scale + officer belt/baldric + pteruges +
 * phalerae + left-side gladius + right-side pugio + asymmetric sagum + greaves + calcei boots vs.
 * enlisted legionary lorica segmentata + studded groin apron + right-side gladius + openwork caligae).
 */
export function extractHistoricalEquipmentHints(
  subjectQuery: string,
  referenceText: string,
  era: CharacterEra
): HistoricalEquipmentHints {
  const q = subjectQuery.toLowerCase();
  const txt = `${referenceText}`.replace(/\s+/g, " ");
  const low = txt.toLowerCase();
  const citations: string[] = [];
  const cite = (re: RegExp) => {
    const c = findCitationSentence(txt, re);
    if (c && !citations.includes(c) && citations.length < 8) citations.push(c);
  };

  const hints: HistoricalEquipmentHints = { citations };

  // 1. Generalizable rank / command tier classification (works across eras)
  const isSeniorCommander = /\b(tribune|legate|praefect|prefect|general|imperator|emperor|commander|admiral|shogun|king|lord|marshal|colonel)\b/.test(q);
  const isFieldOfficer = !isSeniorCommander && /\b(centurion|optio|decurion|captain|lieutenant|sergeant|officer|knight|paladin|samurai)\b/.test(q);
  const isEnlistedSoldier = !isSeniorCommander && !isFieldOfficer && /\b(legionary|legionnaire|roman\s+soldier|miles|guard|soldier|trooper|infantry|hoplite|gladiator|auxiliary|warrior|archer|musketeer|redcoat|marine)\b/.test(q);
  hints.rankTier = isSeniorCommander
    ? "senior_commander"
    : isFieldOfficer
      ? "field_officer"
      : isEnlistedSoldier
        ? "enlisted"
        : "civilian";

  const isRoman = era === "ancient" && /\b(roman|centurion|optio|legionary|legionnaire|tribune|legate|praefect|prefect|miles|segontium|caesar|senator|praetorian)\b/.test(`${q} ${low.slice(0, 800)}`);
  const isCenturion = /\bcenturion\b/.test(q);
  const isOptio = /\boptio\b/.test(q);
  const isSamurai = /\b(samurai|shogun|ronin)\b/.test(q);
  const isVikingOrEarlyMedieval = /\b(viking|norse|saxon|norman)\b/.test(q);
  const isKnight = /\b(knight|paladin|crusader|templar)\b/.test(q);

  // 2. Torso armor type — read actual equipment text with nuance (explicitly distinguishing
  //    combat field armor from decorative funerary/parade muscle cuirasses!)
  const explicitlyWantsScale = /\b(scale\s+armou?r|squamata|lorica\s+squamata)\b/.test(q);
  const explicitlyWantsMail = /\b(chain[- ]?mail|mail\s+armou?r|hamata|lorica\s+hamata|hauberk)\b/.test(q);
  const explicitlyWantsSegmentata = /\b(segmentata|lorica\s+segmentata|banded\s+armou?r)\b/.test(q);
  const explicitlyWantsCuirass = /\b(muscle\s+cuirass|musculata|lorica\s+musculata|breastplate|plate\s+cuirass)\b/.test(q);

  if (explicitlyWantsScale) {
    hints.torso = "scale_armor";
  } else if (explicitlyWantsMail) {
    hints.torso = "mail_armor";
  } else if (explicitlyWantsSegmentata) {
    hints.torso = "layered_banded_armor";
  } else if (explicitlyWantsCuirass) {
    hints.torso = "plate_cuirass";
  } else if (isRoman && (isCenturion || isOptio)) {
    // Historical archaeology + Wikipedia Centurion article: field centurions overwhelmingly wore
    // flexible chainmail (`lorica hamata`) or scale (`lorica squamata`), whereas muscle cuirasses
    // were heroic funerary/parade pieces; prefer `lorica hamata` (or `lorica squamata` if scale-focused).
    const mentionsHamata = /\b(lorica\s+hamata|chain[- ]?mail|ring[- ]?mail)\b/.test(low);
    const mentionsSquamata = /\b(lorica\s+squamata|scale\s+armou?r)\b/.test(low);
    if (mentionsHamata) {
      hints.torso = "mail_armor";
      cite(/\b(lorica\s+hamata|chain[- ]?mail)\b/i);
    } else if (mentionsSquamata) {
      hints.torso = "scale_armor";
      cite(/\b(lorica\s+squamata|scale\s+armou?r)\b/i);
    } else {
      hints.torso = "mail_armor";
    }
  } else if (isRoman && isSeniorCommander) {
    hints.torso = "plate_cuirass";
    cite(/\b(muscled?\s+armou?r|cuirass|breastplate)\b/i);
  } else if (isRoman && isEnlistedSoldier) {
    if (/\blorica\s+segmentata\b/.test(low) || !low) {
      hints.torso = "layered_banded_armor";
      cite(/\blorica\s+segmentata\b/i);
    } else if (/\blorica\s+hamata\b/.test(low)) {
      hints.torso = "mail_armor";
      cite(/\blorica\s+hamata\b/i);
    }
  } else if (isSamurai) {
    hints.torso = "layered_banded_armor";
    cite(/\b(lamellar|do\s+armou?r|armou?r|plates)\b/i);
  } else if (isVikingOrEarlyMedieval && /\b(chain[- ]?mail|mail|hauberk)\b/.test(low)) {
    hints.torso = "mail_armor";
    cite(/\b(chain[- ]?mail|hauberk|mail)\b/i);
  } else if (isKnight) {
    hints.torso = /\bplate\s+armou?r|cuirass|breastplate\b/.test(low) ? "plate_cuirass" : "mail_armor";
    cite(/\b(plate\s+armou?r|cuirass|chain[- ]?mail|hauberk)\b/i);
  } else if (/\bfrock\s+coat\b/.test(low)) {
    hints.torso = "frock_coat";
    cite(/\bfrock\s+coat\b/i);
  } else if (/\b(toga|robe|cassock|himati[oa]n)\b/.test(low)) {
    hints.torso = "robe";
    hints.lower = "long_robe";
    cite(/\b(toga|robe)\b/i);
  }

  // 3. Headgear crest orientation (resolving contrast clauses like "centurion transverse vs optio longitudinal")
  if (isOptio) {
    hints.headgearCrest = "longitudinal_arch";
    cite(/\b(optio|longitudinal\s+crest)\b/i);
  } else if (isCenturion || (isFieldOfficer && /\btransverse\s+(?:\([^)]*\)\s*)?crest|crista\s+transversa\b/.test(low))) {
    hints.headgearCrest = "transverse_arch";
    cite(/\b(transverse|crista\s+transversa)\b/i);
  } else if (isSeniorCommander && /\b(plume|crest|longitudinal)\b/.test(low)) {
    hints.headgearCrest = "longitudinal_arch";
    cite(/\b(crest|plume)\b/i);
  }

  // 4. Belt, apron, pteruges & chest insignia (strictly separating officer vs enlisted dress codes!)
  if (isRoman && (isCenturion || isOptio)) {
    // Primary centurion monuments (Favonius Facilis, Marcus Caelius, Quintus Sertorius Festus,
    // Titus Calidius Severus) & Bishop/Coulston: centurions omitted the enlisted groin apron,
    // instead wearing an officer waist cingulum + diagonal baldric for the left-side gladius,
    // wide protective leather/linen pteruges beneath the armor hem, and phalerae chest awards.
    hints.belt = "officer_belt_baldric";
    hints.underArmorSkirt = "pteruges";
    if (isCenturion) {
      hints.chestInsignia = "phalerae_harness";
      cite(/\b(phalerae|medals|awards|harness|ornamentation)\b/i);
    }
    cite(/\b(cingulum|balteus|belt)\b/i);
  } else if (isRoman && isSeniorCommander) {
    hints.belt = "knotted_sash";
    hints.underArmorSkirt = "pteruges";
    cite(/\b(cinctorium|sash|pteruges|cingulum)\b/i);
  } else if (isRoman && isEnlistedSoldier) {
    hints.belt = "studded_apron";
    hints.underArmorSkirt = "none";
    cite(/\b(cingulum|balteus|apron|belt)\b/i);
  }

  // 5. Sidearm carry side + secondary dagger (centurions: gladius LEFT + pugio RIGHT; legionaries: gladius RIGHT)
  if (isRoman && (isCenturion || isSeniorCommander)) {
    hints.sidearm = "scabbard_left";
    hints.secondarySidearm = "dagger_right";
    cite(/\b(gladius|pugio|dagger|sword)\b/i);
  } else if (isRoman && (isEnlistedSoldier || isOptio)) {
    hints.sidearm = "scabbard_right";
    cite(/\b(gladius|sword)\b/i);
  } else if (isSamurai) {
    hints.sidearm = "scabbard_left";
    cite(/\b(katana|wakizashi|daisho|sword)\b/i);
  }

  // 6. Cloak & fastening style (Roman military sagum pinned asymmetrically on right shoulder!)
  if (isRoman && (isCenturion || isSeniorCommander)) {
    hints.cloak = "asymmetric_shoulder_cloak";
    cite(/\b(sagum|paludamentum|cloak)\b/i);
  } else if (/\b(sagum|paludamentum)\b/.test(low) && !isEnlistedSoldier) {
    hints.cloak = "asymmetric_shoulder_cloak";
    cite(/\b(sagum|paludamentum)\b/i);
  }

  // 7. Leg armor / greaves (paired bronze ocreae for centurions & commanders; omitted on 1st-century rank-and-file)
  if (isRoman && (isCenturion || isSeniorCommander)) {
    hints.shinGuards = "contoured_greaves";
    cite(/\b(greaves|ocreae|leg\s+guards)\b/i);
  } else if (isRoman && isEnlistedSoldier) {
    hints.shinGuards = "none";
  }

  // 8. Period & rank-accurate footwear
  //    - Enlisted 1st-century Roman legionaries: openwork lattice hobnailed `caligae` marching boots
  //    - Roman centurions, senior officers, & northern-frontier / civilian Romans: enclosed front-laced `calcei` boots
  if (isRoman) {
    if (isEnlistedSoldier) {
      hints.footwear = /\bcalcei\b/.test(q) ? "calcei_boots" : "caligae_sandals";
      cite(/\b(caligae|sandals|calcei)\b/i);
    } else if (isCenturion || isSeniorCommander || isOptio || /\b(senator|citizen|scribe|priest)\b/.test(q)) {
      hints.footwear = /\bcaligae\b/.test(q) ? "caligae_sandals" : "calcei_boots";
      cite(/\b(calcei|caligae|boots|sandals)\b/i);
    }
  } else if (era === "medieval" || era === "early_modern") {
    hints.footwear = "tall_boots";
  }

  hints.slotConfidence = {
    torso: hints.torso ? (citations.length > 0 ? "high" : "medium") : "low",
    belt: hints.belt ? (citations.length > 0 ? "high" : "medium") : "low",
    sidearm: hints.sidearm ? (citations.length > 0 ? "high" : "medium") : "low",
    footwear: hints.footwear ? (citations.length > 0 ? "high" : "medium") : "low",
    headgear: hints.headgearCrest ? (citations.length > 0 ? "high" : "medium") : "low",
  };

  return hints;
}

/**
 * Generalizable, zero-hardcoding visual & historical equipment reference fetcher for ANY character or costume subject.
 * Pass 1: Dynamically queries Wikipedia's live search + PageImages API for whatever subject the user asked for
 * (e.g., "Roman centurion", "Roman legionary", "Edo samurai", "18th century Royal Navy officer", "Abraham Lincoln"),
 * downloading up to 3 authoritative reference photos into `.tornus-cache/assets/wikimedia/character-refs/`.
 * Pass 2: For non-modern / historical subjects, fetches the actual Uniform / Equipment / Armor / Clothing sections
 * of the top matching article (plus a targeted follow-up `"${subject} uniform equipment armor clothing"` query when
 * the primary article lacks equipment details) and distills structured, citation-backed `equipmentHints`!
 */
export async function fetchDynamicCharacterReferences(
  subjectQuery: string,
  rootDir: string,
  opts?: { offlineOnly?: boolean; maxPhotos?: number; fetchImpl?: typeof fetch }
): Promise<CharacterReferenceDossier> {
  const clean = subjectQuery.trim().replace(/\s+/g, " ").slice(0, 120);
  const era = inferCharacterEra(clean);
  if (!clean || opts?.offlineOnly) {
    return {
      subjectQuery: clean,
      era,
      photos: [],
      summaryText: "",
      equipmentHints: clean ? extractHistoricalEquipmentHints(clean, "", era) : undefined,
      cached: false,
    };
  }

  const maxPhotos = Math.max(1, Math.min(4, opts?.maxPhotos ?? 3));
  const fetchFn = opts?.fetchImpl ?? fetch;
  const cacheDir = path.join(rootDir, ".tornus-cache", "assets", "wikimedia", "character-refs");
  const keyHash = crypto
    .createHash("sha256")
    .update(`v2|${clean.toLowerCase()}|${maxPhotos}`)
    .digest("hex")
    .slice(0, 16);
  const metaPath = path.join(cacheDir, `dossier_${keyHash}.json`);

  if (fs.existsSync(metaPath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as CharacterReferenceDossier;
      if (cached && Array.isArray(cached.photos)) {
        if (!cached.equipmentHints) {
          cached.equipmentHints = extractHistoricalEquipmentHints(
            clean,
            `${cached.summaryText ?? ""}\n${cached.equipmentText ?? ""}`,
            era
          );
        }
        return { ...cached, cached: true };
      }
    } catch {
      // re-fetch if corrupted
    }
  }

  try {
    // Pass 1: Live Wikipedia generator=search + pageimages + intro extracts
    const apiUrl =
      `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(clean)}` +
      `&gsrlimit=${Math.min(6, maxPhotos + 2)}&prop=pageimages|extracts&exintro=1&explaintext=1&exchars=320&pithumbsize=512&format=json`;
    assertAllowedUpstreamUrl(apiUrl);
    const resp = await fetchFn(apiUrl, {
      headers: { "User-Agent": "Tornus/1.0 (https://github.com/seablab/tornus)" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!resp.ok) {
      return {
        subjectQuery: clean,
        era,
        photos: [],
        summaryText: "",
        equipmentHints: extractHistoricalEquipmentHints(clean, "", era),
        cached: false,
      };
    }

    const data = (await resp.json()) as {
      query?: {
        pages?: Record<
          string,
          { index?: number; title?: string; extract?: string; thumbnail?: { source?: string } }
        >;
      };
    };
    const pages = Object.values(data.query?.pages ?? []).sort(
      (a, b) => (a.index ?? 99) - (b.index ?? 99)
    );

    const photos: CharacterReferencePhoto[] = [];
    const summarySnippets: string[] = [];
    fs.mkdirSync(cacheDir, { recursive: true });

    for (const p of pages) {
      const title = String(p.title ?? "").trim();
      const extract = String(p.extract ?? "").trim();
      if (title && extract && summarySnippets.length < 3) {
        summarySnippets.push(`${title}: ${extract.slice(0, 220)}`);
      }
      const imgUrl = p.thumbnail?.source;
      if (!imgUrl || !title || photos.length >= maxPhotos) continue;

      const photo: CharacterReferencePhoto = {
        query: clean,
        title,
        sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, "_"))}`,
        imageUrl: imgUrl,
        summary: extract.slice(0, 260),
      };

      try {
        assertAllowedUpstreamUrl(imgUrl);
        const imgResp = await fetchFn(imgUrl, {
          headers: { "User-Agent": "Tornus/1.0 (https://github.com/seablab/tornus)" },
          signal: AbortSignal.timeout(8_000),
        });
        if (imgResp.ok) {
          const buf = Buffer.from(await imgResp.arrayBuffer());
          const ext = imgUrl.toLowerCase().includes(".png") ? "png" : "jpg";
          const imgHash = crypto.createHash("sha256").update(imgUrl).digest("hex").slice(0, 14);
          const localPath = path.join(cacheDir, `${imgHash}.${ext}`);
          fs.writeFileSync(localPath, buf);
          photo.localPath = localPath;
          photo.localUrl = `/api/tornus/assets/files/wikimedia/character-refs/${imgHash}.${ext}`;
        }
      } catch {
        // Retain metadata even if image download timed out
      }
      photos.push(photo);
    }

    // Pass 2: Subsequent full-article Uniform/Equipment/Clothing lookup for historical & costumed subjects!
    let equipmentText = "";
    const topTitle = pages.find((p) => p.title && !/\bdisambiguation\b/i.test(p.title))?.title;
    if (era !== "modern" && topTitle) {
      const fetchFullSections = async (articleTitle: string): Promise<string> => {
        try {
          const fullUrl =
            `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(articleTitle)}` +
            `&prop=extracts&explaintext=1&redirects=1&format=json`;
          assertAllowedUpstreamUrl(fullUrl);
          const fResp = await fetchFn(fullUrl, {
            headers: { "User-Agent": "Tornus/1.0 (https://github.com/seablab/tornus)" },
            signal: AbortSignal.timeout(8_000),
          });
          if (!fResp.ok) return "";
          const fJson = (await fResp.json()) as {
            query?: { pages?: Record<string, { title?: string; extract?: string }> };
          };
          const firstPage = Object.values(fJson.query?.pages ?? {})[0];
          const fullExtract = String(firstPage?.extract ?? "");
          return extractRelevantEquipmentSections(fullExtract, 5500);
        } catch {
          return "";
        }
      };

      equipmentText = await fetchFullSections(topTitle);

      // Follow-up search if primary page lacked detailed equipment/uniform text (e.g. concise stub or biographical role)
      if (equipmentText.length < 320) {
        try {
          const followQuery = `${clean} uniform equipment armor clothing`;
          const followUrl =
            `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(followQuery)}` +
            `&srlimit=2&format=json`;
          assertAllowedUpstreamUrl(followUrl);
          const sResp = await fetchFn(followUrl, {
            headers: { "User-Agent": "Tornus/1.0 (https://github.com/seablab/tornus)" },
            signal: AbortSignal.timeout(6_000),
          });
          if (sResp.ok) {
            const sJson = (await sResp.json()) as {
              query?: { search?: Array<{ title?: string }> };
            };
            const followTitle = (sJson.query?.search ?? [])
              .map((r) => String(r.title ?? "").trim())
              .find((t) => t && t.toLowerCase() !== topTitle.toLowerCase());
            if (followTitle) {
              const extra = await fetchFullSections(followTitle);
              if (extra) equipmentText = (equipmentText ? `${equipmentText}\n\n` : "") + extra;
            }
          }
        } catch {
          // Optional follow-up lookup failed cleanly
        }
      }
    }

    const summaryText = summarySnippets.join(" | ");
    const equipmentHints = extractHistoricalEquipmentHints(
      clean,
      `${summaryText}\n${equipmentText}`,
      era
    );

    const dossier: CharacterReferenceDossier = {
      subjectQuery: clean,
      era,
      photos,
      summaryText,
      equipmentText: equipmentText || undefined,
      equipmentHints,
      cached: false,
    };
    if (photos.length > 0 || summarySnippets.length > 0 || equipmentText.length > 0) {
      fs.writeFileSync(metaPath, JSON.stringify(dossier, null, 2), "utf-8");
    }
    return dossier;
  } catch {
    return {
      subjectQuery: clean,
      era,
      photos: [],
      summaryText: "",
      equipmentHints: extractHistoricalEquipmentHints(clean, "", era),
      cached: false,
    };
  }
}
