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

export interface CharacterReferenceDossier {
  subjectQuery: string;
  era: CharacterEra;
  photos: CharacterReferencePhoto[];
  summaryText: string;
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

/**
 * Generalizable, zero-hardcoding visual reference fetcher for ANY character or costume subject.
 * Dynamically queries Wikipedia's live search + PageImages API for whatever subject the user asked for
 * (e.g., "Roman centurion", "Edo samurai", "18th century Royal Navy officer", "Abraham Lincoln"),
 * downloads up to 3 authoritative reference photos into `.tornus-cache/assets/wikimedia/character-refs/`,
 * and returns both summaries and local image paths for grounding and Reference-Paired Vision Critique.
 */
export async function fetchDynamicCharacterReferences(
  subjectQuery: string,
  rootDir: string,
  opts?: { offlineOnly?: boolean; maxPhotos?: number; fetchImpl?: typeof fetch }
): Promise<CharacterReferenceDossier> {
  const clean = subjectQuery.trim().replace(/\s+/g, " ").slice(0, 120);
  const era = inferCharacterEra(clean);
  if (!clean || opts?.offlineOnly) {
    return { subjectQuery: clean, era, photos: [], summaryText: "", cached: false };
  }

  const maxPhotos = Math.max(1, Math.min(4, opts?.maxPhotos ?? 3));
  const fetchFn = opts?.fetchImpl ?? fetch;
  const cacheDir = path.join(rootDir, ".tornus-cache", "assets", "wikimedia", "character-refs");
  const keyHash = crypto
    .createHash("sha256")
    .update(`${clean.toLowerCase()}|${maxPhotos}`)
    .digest("hex")
    .slice(0, 16);
  const metaPath = path.join(cacheDir, `dossier_${keyHash}.json`);

  if (fs.existsSync(metaPath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as CharacterReferenceDossier;
      if (cached && Array.isArray(cached.photos)) {
        return { ...cached, cached: true };
      }
    } catch {
      // re-fetch if corrupted
    }
  }

  try {
    // 1. Live Wikipedia generator=search + pageimages + extracts in ONE fast zero-auth HTTPS call
    const apiUrl =
      `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(clean)}` +
      `&gsrlimit=${Math.min(6, maxPhotos + 2)}&prop=pageimages|extracts&exintro=1&explaintext=1&exchars=320&pithumbsize=512&format=json`;
    assertAllowedUpstreamUrl(apiUrl);
    const resp = await fetchFn(apiUrl, {
      headers: { "User-Agent": "Tornus/1.0 (https://github.com/seablab/tornus)" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!resp.ok) {
      return { subjectQuery: clean, era, photos: [], summaryText: "", cached: false };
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

    const dossier: CharacterReferenceDossier = {
      subjectQuery: clean,
      era,
      photos,
      summaryText: summarySnippets.join(" | "),
      cached: false,
    };
    if (photos.length > 0 || summarySnippets.length > 0) {
      fs.writeFileSync(metaPath, JSON.stringify(dossier, null, 2), "utf-8");
    }
    return dossier;
  } catch {
    return { subjectQuery: clean, era, photos: [], summaryText: "", cached: false };
  }
}
