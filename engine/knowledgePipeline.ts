import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface VisualPaletteSample {
  skyTop: string;
  horizonMid: string;
  structureLower: string;
  groundBottom: string;
  meanLuminance: number;
  mood: "dark_moody" | "overcast_cool" | "neutral" | "bright_daylight";
  sampledImages: number;
}

export interface ReferenceImagePreview {
  title: string;
  localUrl: string;
  sourceUrl: string;
}

export interface KnowledgeDigest {
  topic: string;
  title: string;
  summary: string;
  extract: string;
  keyFacts: string[];
  sourceUrl: string;
  cached: boolean;
  fetchedAt: string;
}

export interface ReferenceBlueprint {
  topic: string;
  focus: string;
  title: string;
  wikiHost?: string;
  sourceUrl: string;
  summary: string;
  /** Focused structural/factual digest prioritizing layout, zone progression, architecture, enemies/weapons, or specs. */
  blueprint: string;
  keyFacts: string[];
  referenceImages?: ReferenceImagePreview[];
  visualPalette?: VisualPaletteSample;
  cached: boolean;
  fetchedAt: string;
}

const STRUCTURAL_KEYWORDS = [
  "layout", "architecture", "design", "structure", "dimensions", "height", "length",
  "mission", "level", "gameplay", "plot", "setting", "objective", "objectives",
  "walkthrough", "strategies", "progression", "mechanics", "specifications", "specs", "interior",
  "exterior", "features", "controls", "history", "overview", "description", "opening",
  "enemies", "weapons", "gadgets", "equipment", "zones", "areas", "map", "landmarks",
  "dam", "tower", "tunnel", "bridge", "orbit", "scale", "physics", "formula",
];

interface ResolvedWikiEndpoint {
  host: string;
  apiUrl: string;
  articleBase: string;
  isWikipedia: boolean;
}

export function resolveAllowedWikiHost(rawHost?: string): ResolvedWikiEndpoint {
  const clean = (rawHost ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!clean || clean === "en.wikipedia.org" || clean === "wikipedia.org") {
    return {
      host: "en.wikipedia.org",
      apiUrl: "https://en.wikipedia.org/w/api.php",
      articleBase: "https://en.wikipedia.org/wiki/",
      isWikipedia: true,
    };
  }
  if (clean === "strategywiki.org") {
    return {
      host: "strategywiki.org",
      apiUrl: "https://strategywiki.org/w/api.php",
      articleBase: "https://strategywiki.org/wiki/",
      isWikipedia: false,
    };
  }
  if (/^[a-z0-9][a-z0-9-]{1,40}\.fandom\.com$/.test(clean)) {
    return {
      host: clean,
      apiUrl: `https://${clean}/api.php`,
      articleBase: `https://${clean}/wiki/`,
      isWikipedia: false,
    };
  }
  if (/^[a-z0-9][a-z0-9-]{1,40}\.wiki\.gg$/.test(clean)) {
    return {
      host: clean,
      apiUrl: `https://${clean}/api.php`,
      articleBase: `https://${clean}/wiki/`,
      isWikipedia: false,
    };
  }
  if (clean === "en.uesp.net" || clean === "minecraft.wiki" || clean === "www.mariowiki.com") {
    return {
      host: clean,
      apiUrl: `https://${clean}/w/api.php`,
      articleBase: `https://${clean}/wiki/`,
      isWikipedia: false,
    };
  }
  return {
    host: "en.wikipedia.org",
    apiUrl: "https://en.wikipedia.org/w/api.php",
    articleBase: "https://en.wikipedia.org/wiki/",
    isWikipedia: true,
  };
}

function isAllowedReferenceImageHost(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    return (
      h === "upload.wikimedia.org" ||
      h === "static.wikia.nocookie.net" ||
      h === "strategywiki.org" ||
      h === "cdn.wikimg.net" ||
      h.endsWith(".wiki.gg") ||
      h.endsWith(".uesp.net")
    );
  } catch {
    return false;
  }
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    "#" +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"))
      .join("")
  );
}

/**
 * Zero-dependency deterministic 4-band RGB + luminance pixel sampler for fetched reference images.
 * Uses built-in macOS `sips` to downsample any PNG/JPEG/WebP into a 32x32 uncompressed BMP in ~15ms,
 * measuring actual sky, horizon, architecture, and ground colors so text-only models match real reference mood.
 */
export function sampleImagePalette(imgPath: string): {
  bands: { sky: [number, number, number]; horizon: [number, number, number]; structure: [number, number, number]; ground: [number, number, number] };
  meanLuminance: number;
} | null {
  if (process.platform !== "darwin" || !fs.existsSync(imgPath)) return null;
  const tmpBmp = `${imgPath}.${process.pid}.32.bmp`;
  try {
    execFileSync("sips", ["-z", "32", "32", "-s", "format", "bmp", imgPath, "--out", tmpBmp], {
      stdio: "pipe",
      timeout: 4_000,
    });
    const buf = fs.readFileSync(tmpBmp);
    if (buf.length < 54 || buf[0] !== 0x42 || buf[1] !== 0x4d) return null;
    const dataOffset = buf.readUInt32LE(10);
    const width = buf.readInt32LE(18);
    const rawH = buf.readInt32LE(22);
    const height = Math.abs(rawH);
    const topDown = rawH < 0;
    const bpp = buf.readUInt16LE(28);
    if (width <= 0 || height <= 0 || (bpp !== 24 && bpp !== 32)) return null;
    const bytesPerPx = bpp / 8;
    const rowStride = Math.ceil((width * bytesPerPx) / 4) * 4;

    const acc = [
      { y0: 0, y1: Math.floor(height * 0.25), r: 0, g: 0, b: 0, n: 0 },
      { y0: Math.floor(height * 0.25), y1: Math.floor(height * 0.52), r: 0, g: 0, b: 0, n: 0 },
      { y0: Math.floor(height * 0.52), y1: Math.floor(height * 0.78), r: 0, g: 0, b: 0, n: 0 },
      { y0: Math.floor(height * 0.78), y1: height, r: 0, g: 0, b: 0, n: 0 },
    ];
    let totL = 0;
    let totN = 0;
    for (let y = 0; y < height; y++) {
      const fileY = topDown ? y : height - 1 - y;
      const band = acc.find((a) => y >= a.y0 && y < a.y1);
      for (let x = 0; x < width; x++) {
        const off = dataOffset + fileY * rowStride + x * bytesPerPx;
        if (off + 2 >= buf.length) continue;
        const b = buf[off];
        const g = buf[off + 1];
        const r = buf[off + 2];
        // Ignore black pillarbox/letterbox border pixels
        if (r + g + b < 14) continue;
        totL += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        totN++;
        if (band) {
          band.r += r;
          band.g += g;
          band.b += b;
          band.n++;
        }
      }
    }
    if (totN === 0) return null;
    const avg = (a: { r: number; g: number; b: number; n: number }): [number, number, number] =>
      a.n > 0 ? [a.r / a.n, a.g / a.n, a.b / a.n] : [64, 68, 74];
    return {
      bands: {
        sky: avg(acc[0]),
        horizon: avg(acc[1]),
        structure: avg(acc[2]),
        ground: avg(acc[3]),
      },
      meanLuminance: totL / totN,
    };
  } catch {
    return null;
  } finally {
    try {
      if (fs.existsSync(tmpBmp)) fs.unlinkSync(tmpBmp);
    } catch {
      // ignore
    }
  }
}

export function mergePaletteSamples(
  samples: Array<NonNullable<ReturnType<typeof sampleImagePalette>>>
): VisualPaletteSample | undefined {
  if (samples.length === 0) return undefined;
  const avgBand = (key: "sky" | "horizon" | "structure" | "ground") => {
    let r = 0, g = 0, b = 0;
    for (const s of samples) {
      r += s.bands[key][0];
      g += s.bands[key][1];
      b += s.bands[key][2];
    }
    return rgbToHex(r / samples.length, g / samples.length, b / samples.length);
  };
  const meanLuminance = Number(
    (samples.reduce((sum, s) => sum + s.meanLuminance, 0) / samples.length).toFixed(2)
  );
  const avgSky = samples.reduce(
    (acc, s) => [acc[0] + s.bands.sky[0], acc[1] + s.bands.sky[1], acc[2] + s.bands.sky[2]],
    [0, 0, 0]
  );
  const skyCoolBias = avgSky[2] > avgSky[0] + 10;
  const mood: VisualPaletteSample["mood"] =
    meanLuminance < 0.32
      ? "dark_moody"
      : meanLuminance < 0.52 && skyCoolBias
        ? "overcast_cool"
        : meanLuminance > 0.62
          ? "bright_daylight"
          : "neutral";
  return {
    skyTop: avgBand("sky"),
    horizonMid: avgBand("horizon"),
    structureLower: avgBand("structure"),
    groundBottom: avgBand("ground"),
    meanLuminance,
    mood,
    sampledImages: samples.length,
  };
}

function stripWikiHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<aside[\s\S]*?<\/aside>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<table[\s\S]*?<\/table>/gi, " ")
    .replace(/<div[^>]*id=["']toc["'][^>]*>[\s\S]*?<\/div>/gi, " ")
    .replace(/<div[^>]*class=["'][^"']*(?:mw-heading|toc|hatnote|shortdescription|thumb|navbox|t_colbox|header_box)[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, " ")
    .replace(/<sup[^>]*>[\s\S]*?<\/sup>/gi, "")
    .replace(/<span[^>]*class=["'][^"']*mw-editsection[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, "")
    .replace(/<\/(?:p|li|h[1-6]|div|br)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/\[?\s*edit(?:\s*\|\s*edit source)?\s*\]/gi, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#\d+;/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

function buildBlueprintFromParts(
  summary: string,
  sections: Array<{ heading: string; body: string }>,
  maxChars = 2000
): string {
  const out: string[] = [];
  let used = 0;
  const cleanSummary = summary.replace(/\s+/g, " ").trim();
  if (cleanSummary) {
    const cap = sections.length > 0 ? 480 : maxChars;
    const lead =
      cleanSummary.length <= cap
        ? cleanSummary
        : `${cleanSummary.slice(0, cap - 3).replace(/\s+\S*$/, "")}...`;
    out.push(`[Overview] ${lead}`);
    used += out[0].length + 2;
  }
  for (const sec of sections) {
    const remaining = maxChars - used;
    if (remaining < 140) break;
    const body = sec.body.replace(/\s+/g, " ").trim();
    if (body.length < 30) continue;
    const prefix = `[${sec.heading}] `;
    const slice =
      body.length + prefix.length <= remaining
        ? body
        : `${body.slice(0, Math.max(80, remaining - prefix.length - 3)).replace(/\s+\S*$/, "")}...`;
    out.push(`${prefix}${slice}`);
    used += prefix.length + slice.length + 2;
  }
  return out.join("\n\n").slice(0, maxChars);
}

function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/**
 * Live public knowledge pipeline for on-demand historical/subject context hydration.
 * Fetches clean encyclopedic background from Wikipedia REST + MediaWiki API and caches locally.
 */
export class KnowledgePipeline {
  private readonly cacheDir: string;
  private readonly refImgCacheDir: string;

  constructor(repoRoot: string) {
    this.cacheDir = path.join(repoRoot, ".tornus-cache", "knowledge");
    // Stored under .tornus-cache/assets/refs so /api/tornus/assets/files/refs/* serves them with zero CORS!
    this.refImgCacheDir = path.join(repoRoot, ".tornus-cache", "assets", "refs");
  }

  async fetchTopic(topic: string): Promise<KnowledgeDigest> {
    const cleanTopic = topic.trim();
    if (!cleanTopic) {
      throw new Error("Topic must be non-empty.");
    }
    const slug = slugify(cleanTopic);
    const cachePath = path.join(this.cacheDir, `${slug}.json`);
    if (fs.existsSync(cachePath)) {
      const existing = JSON.parse(fs.readFileSync(cachePath, "utf-8")) as KnowledgeDigest;
      return { ...existing, cached: true };
    }

    const headers = {
      "User-Agent": "TornusLiveWorld/0.1 (https://github.com/seablab/tornus; open-source research demo)",
      Accept: "application/json",
    };

    // 1. Resolve best Wikipedia page title via OpenSearch / query search
    let resolvedTitle = cleanTopic;
    try {
      const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        cleanTopic
      )}&srlimit=1&format=json`;
      const sResp = await fetch(searchUrl, { headers, signal: AbortSignal.timeout(8000) });
      if (sResp.ok) {
        const sData = (await sResp.json()) as any;
        const hit = sData?.query?.search?.[0]?.title;
        if (typeof hit === "string" && hit.trim()) {
          resolvedTitle = hit.trim();
        }
      }
    } catch {
      // Fall back to direct topic string
    }

    // 2. Fetch concise summary + deeper plain-text extract
    let summary = "";
    let sourceUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(resolvedTitle.replace(/ /g, "_"))}`;
    let extract = "";

    try {
      const sumUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
        resolvedTitle.replace(/ /g, "_")
      )}`;
      const sumResp = await fetch(sumUrl, { headers, signal: AbortSignal.timeout(8000) });
      if (sumResp.ok) {
        const sumData = (await sumResp.json()) as any;
        if (typeof sumData?.extract === "string") summary = sumData.extract.trim();
        if (typeof sumData?.title === "string") resolvedTitle = sumData.title;
        if (typeof sumData?.content_urls?.desktop?.page === "string") {
          sourceUrl = sumData.content_urls.desktop.page;
        }
      }
    } catch {
      // Continue to MediaWiki extract
    }

    try {
      const extUrl = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=5500&titles=${encodeURIComponent(
        resolvedTitle
      )}&format=json&redirects=1`;
      const extResp = await fetch(extUrl, { headers, signal: AbortSignal.timeout(10000) });
      if (extResp.ok) {
        const extData = (await extResp.json()) as any;
        const pages = extData?.query?.pages ?? {};
        const firstPage = Object.values(pages)[0] as any;
        if (typeof firstPage?.extract === "string" && firstPage.extract.trim()) {
          extract = firstPage.extract.trim();
        }
      }
    } catch {
      // Use summary fallback
    }

    if (!extract && summary) extract = summary;
    if (!summary && extract) summary = extract.slice(0, 600);
    if (!summary) {
      summary = `Public reference profile for ${cleanTopic} (live network fetch unavailable; using model baseline knowledge).`;
      extract = summary;
    }

    const sentences = extract
      .replace(/\s+/g, " ")
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 35 && s.length < 280);
    const keyFacts = sentences.slice(0, 8);

    const digest: KnowledgeDigest = {
      topic: cleanTopic,
      title: resolvedTitle,
      summary,
      extract: extract.slice(0, 5500),
      keyFacts,
      sourceUrl,
      cached: false,
      fetchedAt: new Date().toISOString(),
    };

    fs.mkdirSync(this.cacheDir, { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(digest, null, 2), "utf-8");
    return digest;
  }

  /**
   * Deep pre-build factual/architectural + visual-palette blueprint fetcher (Roadmap Item 1).
   * Supports SSRF-allowlisted MediaWiki sources (Wikipedia, StrategyWiki, *.fandom.com, *.wiki.gg, etc.),
   * extracts structural/walkthrough/enemy/weapon sections cleanly, downloads up to 3 real reference
   * images into local zero-CORS cache, and runs 4-band pixel palette + luminance sampling so Brain A
   * matches the real reference mood, colors, layout, and architecture.
   */
  async fetchReferenceBlueprint(
    topic: string,
    focus = "",
    opts?: { wikiHost?: string; sampleImages?: boolean }
  ): Promise<ReferenceBlueprint | null> {
    const cleanTopic = topic.trim();
    const cleanFocus = focus.trim();
    if (!cleanTopic) return null;

    const wiki = resolveAllowedWikiHost(opts?.wikiHost);
    const slug = slugify(`${wiki.host}-${cleanTopic}-${cleanFocus.slice(0, 40)}`);
    const cachePath = path.join(this.cacheDir, `bp2-${slug}.json`);
    if (fs.existsSync(cachePath)) {
      try {
        const existing = JSON.parse(fs.readFileSync(cachePath, "utf-8")) as ReferenceBlueprint;
        if (existing?.blueprint) return { ...existing, cached: true };
      } catch {
        // Re-fetch on corrupt cache
      }
    }

    const headers = {
      "User-Agent": "TornusLiveWorld/0.1 (https://github.com/seablab/tornus; open-source research demo)",
      Accept: "application/json",
    };

    // 1. Resolve best page title among top 5 MediaWiki search hits (penalizing unsolicited remakes/ports)
    let resolvedTitle = cleanTopic;
    const topicWantsYear = /\b(19|20)\d\d\b|\bremake\b|\bds\b|\bwii\b|\bxbla\b/i.test(`${cleanTopic} ${cleanFocus}`);
    try {
      const searchUrl = `${wiki.apiUrl}?action=query&list=search&srsearch=${encodeURIComponent(
        cleanTopic
      )}&srlimit=5&format=json`;
      const sResp = await fetch(searchUrl, { headers, signal: AbortSignal.timeout(6_000) });
      if (sResp.ok) {
        const sData = (await sResp.json()) as {
          query?: { search?: Array<{ title?: string; snippet?: string }> };
        };
        const results = sData?.query?.search ?? [];
        if (results.length > 0) {
          const focusWords = cleanFocus
            .toLowerCase()
            .split(/\s+/)
            .filter((w) => w.length >= 4);
          const topicWords = cleanTopic
            .toLowerCase()
            .split(/\s+/)
            .filter((w) => w.length >= 3);
          let best = results[0];
          let bestScore = -999;
          results.forEach((r, rank) => {
            const title = (r.title ?? "").trim();
            const titleLow = title.toLowerCase();
            const hay = `${titleLow} ${(r.snippet ?? "").toLowerCase()}`;
            let sc = 10 - rank * 2;
            for (const w of focusWords) {
              if (hay.includes(w)) sc += 2;
            }
            for (const tw of topicWords) {
              if (titleLow.includes(tw)) sc += 5;
            }
            if (titleLow === cleanTopic.toLowerCase()) sc += 18;
            // Unless the user specifically asked for a remake/port, avoid matching "(2010)" / "(DS)" / "(remake)" over the original!
            if (!topicWantsYear && /\((?:20\d\d(?:\s+video\s+game)?|ds|wii|remake|xbla|mobile)\)/i.test(title)) {
              sc -= 18;
            }
            if (sc > bestScore) {
              bestScore = sc;
              best = r;
            }
          });
          if (typeof best?.title === "string" && best.title.trim()) {
            resolvedTitle = best.title.trim();
          }
        }
      }
    } catch {
      // Fall back to cleanTopic
    }

    // 2. Fetch concise lead + full MediaWiki sections + page images list in parallel
    let summary = "";
    let sourceUrl = `${wiki.articleBase}${encodeURIComponent(resolvedTitle.replace(/ /g, "_"))}`;
    let sectionsMeta: Array<{ index: string; line: string; toclevel?: number }> = [];
    let pageImages: string[] = [];

    const summaryPromise = wiki.isWikipedia
      ? fetch(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(resolvedTitle.replace(/ /g, "_"))}`,
          { headers, signal: AbortSignal.timeout(6_000) }
        ).then((r) => (r.ok ? r.json() : null))
      : fetch(
          `${wiki.apiUrl}?action=parse&page=${encodeURIComponent(
            resolvedTitle
          )}&section=0&prop=text&redirects=1&format=json`,
          { headers, signal: AbortSignal.timeout(6_000) }
        ).then((r) => (r.ok ? r.json() : null));

    const [sumRes, secRes] = await Promise.allSettled([
      summaryPromise,
      fetch(
        `${wiki.apiUrl}?action=parse&page=${encodeURIComponent(
          resolvedTitle
        )}&prop=sections|images&redirects=1&format=json`,
        { headers, signal: AbortSignal.timeout(6_500) }
      ).then((r) => (r.ok ? r.json() : null)),
    ]);

    if (sumRes.status === "fulfilled" && sumRes.value) {
      const sd = sumRes.value as any;
      if (wiki.isWikipedia) {
        if (typeof sd?.extract === "string") summary = sd.extract.trim();
        if (typeof sd?.title === "string" && sd.title.trim()) resolvedTitle = sd.title.trim();
        if (typeof sd?.content_urls?.desktop?.page === "string") sourceUrl = sd.content_urls.desktop.page;
      } else {
        const html0 = sd?.parse?.text?.["*"];
        if (typeof html0 === "string") summary = stripWikiHtml(html0).slice(0, 700);
        if (typeof sd?.parse?.title === "string" && sd.parse.title.trim()) resolvedTitle = sd.parse.title.trim();
      }
    }
    if (secRes.status === "fulfilled" && secRes.value) {
      const parsed = (secRes.value as any)?.parse;
      if (typeof parsed?.title === "string" && parsed.title.trim()) {
        resolvedTitle = parsed.title.trim();
        sourceUrl = `${wiki.articleBase}${encodeURIComponent(resolvedTitle.replace(/ /g, "_"))}`;
      }
      if (Array.isArray(parsed?.sections)) {
        sectionsMeta = parsed.sections
          .filter((s: any) => s && typeof s.index === "string" && typeof s.line === "string")
          .map((s: any) => ({
            index: String(s.index),
            line: String(s.line).replace(/<[^>]+>/g, "").trim(),
            toclevel: typeof s.toclevel === "number" ? s.toclevel : 1,
          }));
      }
      if (Array.isArray(parsed?.images)) {
        pageImages = parsed.images.filter((n: unknown): n is string => typeof n === "string");
      }
    }

    // 3. Score sections against focus + structural/walkthrough/enemy/weapon keywords and fetch top 3 sections in parallel
    const focusTokens = `${cleanFocus} ${cleanTopic}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3);

    const SKIP_HEADING_RE =
      /^(references|external links|see also|notes|bibliography|further reading|awards|reception|sales|legacy|soundtrack|theme song|cast|development|release|marketing|sequels?|remakes?|ports?|trivia|glitches|navigation|gallery)$/i;

    const maxSections = wiki.isWikipedia ? 2 : 4;
    const topSections = sectionsMeta
      .filter((s) => s.line && !SKIP_HEADING_RE.test(s.line))
      .map((s) => {
        const low = s.line.toLowerCase();
        let score = s.toclevel === 1 ? 8 : 4;
        for (const ft of focusTokens) {
          if (low.includes(ft)) score += 24;
        }
        for (const kw of STRUCTURAL_KEYWORDS) {
          if (low.includes(kw)) score += 18;
        }
        return { ...s, score };
      })
      .filter((s) => s.score >= 10)
      .sort((a, b) => b.score - a.score)
      .slice(0, maxSections);

    const fetchedSections: Array<{ heading: string; body: string }> = [];
    const sectionPromise =
      topSections.length > 0
        ? Promise.allSettled(
            topSections.map((sec) =>
              fetch(
                `${wiki.apiUrl}?action=parse&page=${encodeURIComponent(
                  resolvedTitle
                )}&section=${encodeURIComponent(sec.index)}&prop=text&redirects=1&format=json`,
                { headers, signal: AbortSignal.timeout(6_500) }
              )
                .then((r) => (r.ok ? r.json() : null))
                .then((d: any) => {
                  const html = d?.parse?.text?.["*"];
                  return typeof html === "string" ? { heading: sec.line, body: stripWikiHtml(html) } : null;
                })
            )
          )
        : Promise.resolve([]);

    // 4. Download up to 3 substantive reference images & extract real 4-band RGB + luminance visual palette
    const wantImages = opts?.sampleImages !== false && pageImages.length > 0;
    const imagePalettePromise = wantImages
      ? this.fetchReferenceImagesAndPalette(wiki, pageImages, resolvedTitle, headers)
      : Promise.resolve({ referenceImages: [] as ReferenceImagePreview[], visualPalette: undefined });

    const [secBodies, imgResult] = await Promise.all([sectionPromise, imagePalettePromise]);
    for (const r of secBodies) {
      if (r.status === "fulfilled" && r.value && r.value.body.length >= 30) {
        fetchedSections.push(r.value);
      }
    }

    if (!summary && fetchedSections.length === 0) return null;
    const maxBlueprintChars = wiki.isWikipedia ? 2000 : 2800;
    const blueprint = buildBlueprintFromParts(summary, fetchedSections, maxBlueprintChars);
    const keyFacts = blueprint
      .replace(/\[[^\]]+\]\s*/g, "")
      .replace(/\s+/g, " ")
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 30 && s.length < 240)
      .slice(0, 6);

    const out: ReferenceBlueprint = {
      topic: cleanTopic,
      focus: cleanFocus,
      title: resolvedTitle,
      wikiHost: wiki.host,
      sourceUrl,
      summary: (summary || blueprint).slice(0, 600),
      blueprint,
      keyFacts,
      ...(imgResult.referenceImages.length > 0 ? { referenceImages: imgResult.referenceImages } : {}),
      ...(imgResult.visualPalette ? { visualPalette: imgResult.visualPalette } : {}),
      cached: false,
      fetchedAt: new Date().toISOString(),
    };

    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(cachePath, JSON.stringify(out, null, 2), "utf-8");
    } catch {
      // Non-fatal cache write error
    }
    return out;
  }

  private async fetchReferenceImagesAndPalette(
    wiki: ResolvedWikiEndpoint,
    imageNames: string[],
    pageTitle: string,
    headers: Record<string, string>
  ): Promise<{ referenceImages: ReferenceImagePreview[]; visualPalette?: VisualPaletteSample }> {
    const JUNK_IMG_RE =
      /(icon|logo|flag|stub|cleanup|arrow|button|badge|music|audio|midi|map_pin|commons-logo|wiki|ambox|padlock|question_book|edit|speaker|xbla|remake|2010|cover|boxart)/i;
    const titleWord = pageTitle.toLowerCase().split(/[\s/_-]+/).find((w) => w.length >= 3) ?? "";
    const candidates = imageNames
      .filter((n) => /\.(png|jpe?g|webp)$/i.test(n) && !JUNK_IMG_RE.test(n))
      .sort((a, b) => {
        const aMatch = titleWord && a.toLowerCase().includes(titleWord) ? 1 : 0;
        const bMatch = titleWord && b.toLowerCase().includes(titleWord) ? 1 : 0;
        return bMatch - aMatch;
      })
      .slice(0, 4);
    if (candidates.length === 0) return { referenceImages: [] };

    try {
      const titlesParam = candidates.map((n) => `File:${n}`).join("|");
      const infoUrl = `${wiki.apiUrl}?action=query&titles=${encodeURIComponent(
        titlesParam
      )}&prop=imageinfo&iiprop=url|size|mime&format=json`;
      const resp = await fetch(infoUrl, { headers, signal: AbortSignal.timeout(5_000) });
      if (!resp.ok) return { referenceImages: [] };
      const data = (await resp.json()) as {
        query?: {
          pages?: Record<
            string,
            { title?: string; imageinfo?: Array<{ url?: string; width?: number; height?: number; mime?: string }> }
          >;
        };
      };
      const pages = Object.values(data.query?.pages ?? {})
        .filter((p) => {
          const info = p.imageinfo?.[0];
          return (
            info?.url &&
            isAllowedReferenceImageHost(info.url) &&
            (info.width ?? 0) >= 240 &&
            (info.height ?? 0) >= 160
          );
        })
        .slice(0, 3);
      if (pages.length === 0) return { referenceImages: [] };

      fs.mkdirSync(this.refImgCacheDir, { recursive: true });
      const previews: ReferenceImagePreview[] = [];
      const paletteSamples: Array<NonNullable<ReturnType<typeof sampleImagePalette>>> = [];

      await Promise.allSettled(
        pages.map(async (p) => {
          const info = p.imageinfo![0];
          const srcUrl = info.url!;
          const hash = crypto.createHash("sha256").update(srcUrl).digest("hex").slice(0, 14);
          const extMatch = path.extname(new URL(srcUrl).pathname).toLowerCase();
          const ext = [".png", ".jpg", ".jpeg", ".webp"].includes(extMatch) ? extMatch : ".png";
          const fileName = `${hash}${ext}`;
          const destPath = path.join(this.refImgCacheDir, fileName);

          if (!fs.existsSync(destPath)) {
            const imgResp = await fetch(srcUrl, { headers, signal: AbortSignal.timeout(6_000) });
            if (!imgResp.ok) return;
            const buf = Buffer.from(await imgResp.arrayBuffer());
            if (buf.byteLength === 0 || buf.byteLength > 4 * 1024 * 1024) return;
            const tmp = `${destPath}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, buf);
            fs.renameSync(tmp, destPath);
          }

          const cleanTitle = (p.title ?? fileName)
            .replace(/^File:/i, "")
            .replace(/\.[a-z0-9]{2,5}$/i, "")
            .replace(/[_]+/g, " ")
            .trim();
          previews.push({
            title: cleanTitle,
            localUrl: `/api/tornus/assets/files/refs/${encodeURIComponent(fileName)}`,
            sourceUrl: srcUrl,
          });
          const pal = sampleImagePalette(destPath);
          if (pal) paletteSamples.push(pal);
        })
      );

      return {
        referenceImages: previews,
        visualPalette: mergePaletteSamples(paletteSamples),
      };
    } catch {
      return { referenceImages: [] };
    }
  }
}
