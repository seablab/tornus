import fs from "node:fs";
import path from "node:path";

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
  sourceUrl: string;
  summary: string;
  /** Focused <= 1,800-char structural/factual digest prioritizing layout, progression, architecture, or specs. */
  blueprint: string;
  keyFacts: string[];
  cached: boolean;
  fetchedAt: string;
}

const STRUCTURAL_KEYWORDS = [
  "layout", "architecture", "design", "structure", "dimensions", "height", "length",
  "mission", "level", "gameplay", "plot", "setting", "objective", "objectives",
  "walkthrough", "progression", "mechanics", "specifications", "specs", "interior",
  "exterior", "features", "controls", "history", "overview", "description", "opening",
  "dam", "tower", "tunnel", "bridge", "orbit", "scale", "physics", "formula",
];

function stripWikiHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<table[\s\S]*?<\/table>/gi, " ")
    .replace(/<div[^>]*id=["']toc["'][^>]*>[\s\S]*?<\/div>/gi, " ")
    .replace(/<div[^>]*class=["'][^"']*(?:mw-heading|toc|hatnote|shortdescription|thumb|navbox)[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, " ")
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

  constructor(repoRoot: string) {
    this.cacheDir = path.join(repoRoot, ".tornus-cache", "knowledge");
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
   * Deep pre-build factual/architectural blueprint fetcher for Roadmap Item 1.
   * Pulls up to 16K chars from Wikipedia (covering Gameplay / Layout / Architecture / Specifications sections),
   * extracts the highest-signal sections matching `focus`, and caches locally for 0ms repeat hits.
   */
  async fetchReferenceBlueprint(topic: string, focus = ""): Promise<ReferenceBlueprint | null> {
    const cleanTopic = topic.trim();
    const cleanFocus = focus.trim();
    if (!cleanTopic) return null;

    const slug = slugify(`${cleanTopic}-${cleanFocus.slice(0, 40)}`);
    const cachePath = path.join(this.cacheDir, `bp-${slug}.json`);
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

    // 1. Resolve best Wikipedia title among top 3 search hits (prefer exact / focus-relevant match)
    let resolvedTitle = cleanTopic;
    try {
      const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        cleanTopic
      )}&srlimit=3&format=json`;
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
          let best = results[0];
          let bestScore = -1;
          for (const r of results) {
            const hay = `${r.title ?? ""} ${r.snippet ?? ""}`.toLowerCase();
            let sc = 0;
            for (const w of focusWords) {
              if (hay.includes(w)) sc += 2;
            }
            if ((r.title ?? "").toLowerCase().includes(cleanTopic.toLowerCase().slice(0, 14))) sc += 3;
            if (sc > bestScore) {
              bestScore = sc;
              best = r;
            }
          }
          if (typeof best?.title === "string" && best.title.trim()) {
            resolvedTitle = best.title.trim();
          }
        }
      }
    } catch {
      // Fall back to cleanTopic
    }

    // 2. Fetch concise summary + full MediaWiki section table in parallel (avoids exchars=1200 truncation!)
    let summary = "";
    let sourceUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(resolvedTitle.replace(/ /g, "_"))}`;
    let sectionsMeta: Array<{ index: string; line: string; toclevel?: number }> = [];

    const [sumRes, secRes] = await Promise.allSettled([
      fetch(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(resolvedTitle.replace(/ /g, "_"))}`,
        { headers, signal: AbortSignal.timeout(6_000) }
      ).then((r) => (r.ok ? r.json() : null)),
      fetch(
        `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(
          resolvedTitle
        )}&prop=sections&redirects=1&format=json`,
        { headers, signal: AbortSignal.timeout(6_500) }
      ).then((r) => (r.ok ? r.json() : null)),
    ]);

    if (sumRes.status === "fulfilled" && sumRes.value) {
      const sd = sumRes.value as any;
      if (typeof sd?.extract === "string") summary = sd.extract.trim();
      if (typeof sd?.title === "string" && sd.title.trim()) resolvedTitle = sd.title.trim();
      if (typeof sd?.content_urls?.desktop?.page === "string") sourceUrl = sd.content_urls.desktop.page;
    }
    if (secRes.status === "fulfilled" && secRes.value) {
      const parsed = (secRes.value as any)?.parse;
      if (typeof parsed?.title === "string" && parsed.title.trim()) resolvedTitle = parsed.title.trim();
      if (Array.isArray(parsed?.sections)) {
        sectionsMeta = parsed.sections
          .filter((s: any) => s && typeof s.index === "string" && typeof s.line === "string")
          .map((s: any) => ({
            index: String(s.index),
            line: String(s.line).replace(/<[^>]+>/g, "").trim(),
            toclevel: typeof s.toclevel === "number" ? s.toclevel : 1,
          }));
      }
    }

    // 3. Score sections against focus + structural/design/gameplay keywords and fetch top 2 sections in parallel
    const focusTokens = `${cleanFocus} ${cleanTopic}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3);

    const SKIP_HEADING_RE =
      /^(references|external links|see also|notes|bibliography|further reading|awards|reception|sales|legacy|soundtrack|cast|development|release|marketing|sequels?|remakes?|ports?)$/i;

    const topSections = sectionsMeta
      .filter((s) => s.line && !SKIP_HEADING_RE.test(s.line))
      .map((s) => {
        const low = s.line.toLowerCase();
        let score = s.toclevel === 1 ? 6 : 3;
        for (const ft of focusTokens) {
          if (low.includes(ft)) score += 24;
        }
        for (const kw of STRUCTURAL_KEYWORDS) {
          if (low.includes(kw)) score += 18;
        }
        return { ...s, score };
      })
      .filter((s) => s.score >= 12)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2);

    const fetchedSections: Array<{ heading: string; body: string }> = [];
    if (topSections.length > 0) {
      const secBodies = await Promise.allSettled(
        topSections.map((sec) =>
          fetch(
            `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(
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
      );
      for (const r of secBodies) {
        if (r.status === "fulfilled" && r.value && r.value.body.length >= 35) {
          fetchedSections.push(r.value);
        }
      }
    }

    if (!summary && fetchedSections.length === 0) return null;
    const blueprint = buildBlueprintFromParts(summary, fetchedSections, 2000);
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
      sourceUrl,
      summary: (summary || blueprint).slice(0, 600),
      blueprint,
      keyFacts,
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
}
