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

function extractFocusedBlueprint(fullExtract: string, summary: string, focus: string, maxChars = 1850): string {
  const cleanFull = fullExtract.trim();
  if (!cleanFull) return summary.slice(0, maxChars);

  const focusTokens = focus
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  // Split MediaWiki plain-text extract into == Section == chunks
  const rawSections = cleanFull.split(/\n(?===\s*[^=]+?\s*==)/);
  const scored: Array<{ heading: string; body: string; score: number; order: number }> = [];

  rawSections.forEach((chunk, idx) => {
    const lines = chunk.trim().split("\n");
    const first = lines[0]?.trim() ?? "";
    const headingMatch = first.match(/^=+\s*(.+?)\s*=+$/);
    const heading = headingMatch ? headingMatch[1].trim() : idx === 0 ? "Overview" : "Details";
    const body = (headingMatch ? lines.slice(1).join("\n") : chunk).replace(/\n{3,}/g, "\n\n").trim();
    if (body.length < 40) return;

    const headLow = heading.toLowerCase();
    // Skip low-value bibliography/reference/reception sections when looking for concrete design/layout
    if (/^(references|external links|see also|notes|bibliography|further reading|awards|reception|sales|legacy|soundtrack|cast)$/.test(headLow)) {
      return;
    }

    const combinedLow = `${headLow} ${body.toLowerCase()}`;
    let score = idx === 0 ? 18 : 4;
    for (const ft of focusTokens) {
      if (headLow.includes(ft)) score += 28;
      const matches = combinedLow.split(ft).length - 1;
      if (matches > 0) score += Math.min(20, matches * 5);
    }
    for (const kw of STRUCTURAL_KEYWORDS) {
      if (headLow.includes(kw)) score += 16;
      else if (combinedLow.includes(kw)) score += 2;
    }
    scored.push({ heading, body, score, order: idx });
  });

  if (scored.length === 0) return (summary || cleanFull).slice(0, maxChars);

  // Keep intro + highest-scoring structural sections in original reading order
  const picked = scored
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, 4)
    .sort((a, b) => a.order - b.order);

  const outParts: string[] = [];
  let used = 0;
  for (const sec of picked) {
    const remaining = maxChars - used;
    if (remaining < 160) break;
    const prefix = `[${sec.heading}] `;
    const slice = sec.body.length + prefix.length <= remaining
      ? sec.body
      : `${sec.body.slice(0, Math.max(80, remaining - prefix.length - 3)).replace(/\s+\S*$/, "")}...`;
    outParts.push(`${prefix}${slice}`);
    used += prefix.length + slice.length + 2;
  }
  return outParts.join("\n\n").slice(0, maxChars);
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

    // 2. Fetch summary + deep 16K plain-text extract in parallel
    let summary = "";
    let sourceUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(resolvedTitle.replace(/ /g, "_"))}`;
    let fullExtract = "";

    const [sumRes, extRes] = await Promise.allSettled([
      fetch(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(resolvedTitle.replace(/ /g, "_"))}`,
        { headers, signal: AbortSignal.timeout(6_000) }
      ).then((r) => (r.ok ? r.json() : null)),
      fetch(
        `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=16000&titles=${encodeURIComponent(
          resolvedTitle
        )}&format=json&redirects=1`,
        { headers, signal: AbortSignal.timeout(7_500) }
      ).then((r) => (r.ok ? r.json() : null)),
    ]);

    if (sumRes.status === "fulfilled" && sumRes.value) {
      const sd = sumRes.value as any;
      if (typeof sd?.extract === "string") summary = sd.extract.trim();
      if (typeof sd?.title === "string" && sd.title.trim()) resolvedTitle = sd.title.trim();
      if (typeof sd?.content_urls?.desktop?.page === "string") sourceUrl = sd.content_urls.desktop.page;
    }
    if (extRes.status === "fulfilled" && extRes.value) {
      const pages = (extRes.value as any)?.query?.pages ?? {};
      const firstPage = Object.values(pages)[0] as any;
      if (typeof firstPage?.extract === "string" && firstPage.extract.trim()) {
        fullExtract = firstPage.extract.trim();
      }
      if (typeof firstPage?.title === "string" && firstPage.title.trim()) {
        resolvedTitle = firstPage.title.trim();
      }
    }

    if (!summary && !fullExtract) return null;
    if (!summary) summary = fullExtract.slice(0, 500);

    const blueprint = extractFocusedBlueprint(fullExtract || summary, summary, cleanFocus || cleanTopic, 1850);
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
      summary: summary.slice(0, 600),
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
