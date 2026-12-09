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
}
