import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { TornusConfig } from "./config";
import { estimateCodeTokens } from "./packer";
import { SavantClient, type ChatMessage, type SavantUsage } from "./savantClient";

export interface SpecialistStatus {
  enabled: boolean;
  bankId: string;
  slotType: "frozen";
  epoch: number;
  label: string;
  sources: string[];
  primed: boolean;
  busy: boolean;
  keepwarmHalted: boolean;
  prefixHash: string;
  totalFiles: number;
  totalBytes: number;
  estTokens: number;
  lastMeasuredPromptTokens: number;
  lastCachePct: number;
  lastCacheTouchAt: number | null;
  totalQueries: number;
  totalUsd: number;
}

export interface SpecialistConsultResult {
  question: string;
  answer: string;
  abstained: boolean;
  trust: "CANDIDATE_EVIDENCE" | "PARTIAL" | "UNVERIFIED";
  usage: SavantUsage;
  elapsedMs: number;
  ttftMs: number | null;
  label: string;
}

const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", ".vite", "__pycache__", ".venv", ".tornus-cache", ".tornus-sessions"]);
const TEXT_EXTS = new Set([
  ".md", ".txt", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".d.ts",
  ".py", ".rs", ".go", ".json", ".toml", ".yaml", ".yml", ".html", ".css", ".sql", ".csv",
  ".geojson", ".gpx", ".kml", ".prj", ".wkt", ".xml",
]);

function walkCorpusFiles(
  paths: string[],
  maxTokens: number,
  maxFileBytes = 1_600_000
): Array<{ relPath: string; content: string; bytes: number; estTokens: number }> {
  const out: Array<{ relPath: string; content: string; bytes: number; estTokens: number }> = [];
  const seen = new Set<string>();
  let totalTok = 0;

  const visit = (abs: string, rootBase: string, prefixName: string) => {
    if (!fs.existsSync(abs) || seen.has(abs)) return;
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      const entries = fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const e of entries) {
        if (e.isDirectory() && SKIP_DIRS.has(e.name)) continue;
        visit(path.join(abs, e.name), rootBase, prefixName);
      }
      return;
    }
    if (!stat.isFile() || stat.size > maxFileBytes) return;
    const lower = abs.toLowerCase();
    if (lower.endsWith(".min.js") || lower.endsWith(".min.css") || lower.endsWith(".map")) return;
    const ext = lower.endsWith(".d.ts") ? ".d.ts" : path.extname(lower);
    if (!TEXT_EXTS.has(ext)) return;

    const content = fs.readFileSync(abs, "utf-8");
    const bytes = Buffer.byteLength(content, "utf-8");
    const estTokens = estimateCodeTokens(bytes);
    if (totalTok + estTokens > maxTokens) return;

    seen.add(abs);
    totalTok += estTokens;
    const relInside = abs === rootBase ? prefixName : path.posix.join(prefixName, path.relative(rootBase, abs).split(path.sep).join("/"));
    out.push({ relPath: relInside, content, bytes, estTokens });
  };

  for (const raw of paths) {
    const abs = path.resolve(raw);
    if (!fs.existsSync(abs)) {
      throw new Error(`Specialist corpus path not found: ${abs}`);
    }
    visit(abs, abs, path.basename(abs));
  }
  return out;
}

/**
 * Brain B — Independent Second Cached SubQ Savant Stream ("Dual-Savant Multi-Brain Architecture").
 * Holds up to 3.8M tokens of external domain/reference/SDK/lore corpora in its OWN immutable Turn-1 KV cache,
 * giving Tornus up to 8M effective hot tokens across Brain A (live codebase) + Brain B (specialist corpus)
 * without ever bloating or busting Brain A's code prefix!
 */
export class SpecialistBrain {
  private readonly client: SavantClient;
  private readonly messages: ChatMessage[];
  private readonly bankId: string;
  private readonly epoch = 1;
  private readonly label: string;
  private readonly sources: string[];
  private readonly prefixHash: string;
  private readonly totalFiles: number;
  private readonly totalBytes: number;
  private readonly estTokens: number;
  private readonly indexedTokens: Set<string>;
  private readonly indexedSymbolTokens: Set<string>;
  private readonly indexedPathsLower: string[];

  private primed = false;
  private busy = false;
  private keepwarmHalted = false;
  private keepWarmInFlight: Promise<unknown> | null = null;
  private keepWarmAbort: AbortController | null = null;
  private lastMeasuredPromptTokens = 0;
  private lastCachePct = 0;
  private lastCacheTouchAt: number | null = null;
  private totalQueries = 0;
  private totalUsd = 0;

  constructor(
    private readonly cfg: TornusConfig,
    corpusPaths: string[],
    opts?: { id?: string; label?: string; maxTokens?: number; maxFileBytes?: number }
  ) {
    this.client = new SavantClient(cfg);
    this.sources = corpusPaths.map((p) => path.resolve(p));
    this.label = opts?.label?.trim() || corpusPaths.map((p) => path.basename(p)).join(" + ") || "Specialist Corpus";
    this.bankId =
      opts?.id?.trim() ||
      this.label
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 28) ||
      "bank_1";

    // Dense JS/TS SDK source tokenizes at ~2.7-2.9 chars/tok (~1.3x denser than estimateCodeTokens's 3.65 chars/tok);
    // capping estTokens at 2.10M reliably lands around ~2.6-2.8M real measured tokens, staying safely below Savant's 4M window
    // and leaving rolling 60s ITPM headroom alongside Brain A's keep-warm traffic.
    const maxTok = opts?.maxTokens ?? 2_100_000;
    const files = walkCorpusFiles(this.sources, maxTok, opts?.maxFileBytes ?? 1_600_000);
    const seqTag = (i: number) => `S${String(i + 1).padStart(4, "0")}`;

    const capabilityCard = [
      `bank_id: ${this.bankId}`,
      `slot_type: frozen`,
      `epoch: ${this.epoch}`,
      `label: ${this.label}`,
      `files: ${files.length}`,
      `roots: ${this.sources.map((s) => path.basename(s)).join(", ")}`,
    ].join("\n");

    const header = [
      `[SPXF_BANK=${this.bankId} SLOT=frozen EPOCH=${this.epoch}]`,
      `=== STRUCTURAL CAPABILITY CARD ===`,
      capabilityCard,
      `=== END CAPABILITY CARD ===`,
      ``,
      `# TORNUS SPxF FROZEN PREFIX BANK (${this.label})`,
      `# Sequential File Index (${files.length} files):`,
      ...files.map((f, i) => `- [${seqTag(i)}] ${f.relPath} (${f.bytes} bytes)`),
      ``,
    ].join("\n");

    const blocks = files.map(
      (f, i) => `=== DOC [${seqTag(i)}]: ${f.relPath} ===\n${f.content}\n=== END DOC [${seqTag(i)}]: ${f.relPath} ===`
    );

    const packedText = [header, ...blocks].join("\n\n");
    this.totalFiles = files.length;
    this.totalBytes = Buffer.byteLength(packedText, "utf-8");
    this.estTokens = estimateCodeTokens(this.totalBytes);
    this.prefixHash = crypto.createHash("sha256").update(packedText).digest("hex").slice(0, 16);
    this.indexedPathsLower = files.map((f) => f.relPath.toLowerCase());
    this.indexedTokens = new Set<string>();
    this.indexedSymbolTokens = new Set<string>();
    for (const p of this.indexedPathsLower) {
      for (const tok of p.split(/[^a-z0-9]+/)) {
        if (tok.length >= 3) this.indexedTokens.add(tok);
      }
    }
    for (const tok of this.label.toLowerCase().split(/[^a-z0-9]+/)) {
      if (tok.length >= 3) this.indexedTokens.add(tok);
    }
    // Lightweight symbol index (<30ms at pack time): extract declared API/type/class identifiers + CamelCase parts
    // plus Markdown headings & GeoJSON/GPX/KML named GIS features for zero-cost Stage-1 IDF routing.
    const declRe = /(?:^|\n)\s*(?:export\s+)?(?:declare\s+)?(?:interface|class|type|function|enum|namespace)\s+([A-Za-z_$][A-Za-z0-9_$]{2,48})/g;
    const mdHeadingRe = /(?:^|\n)#{1,4}\s+([^\n]{3,96})/g;
    const gisNameRe = /"(?:name|id|category|bngRef|title|historic)"\s*:\s*"([^"\n]{2,72})"/g;
    const xmlNameRe = /<name>([^<\n]{2,72})<\/name>/g;
    const addTokens = (phrase: string) => {
      for (const tok of phrase.toLowerCase().split(/[^a-z0-9]+/)) {
        if (tok.length >= 3) this.indexedSymbolTokens.add(tok);
      }
    };
    for (const f of files) {
      declRe.lastIndex = 0;
      let count = 0;
      let m: RegExpExecArray | null;
      while ((m = declRe.exec(f.content)) !== null && count < 12_000) {
        count++;
        const ident = m[1];
        const low = ident.toLowerCase();
        if (low.length >= 3) this.indexedSymbolTokens.add(low);
        const parts = ident.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/);
        for (const part of parts) {
          if (part.length >= 3) this.indexedSymbolTokens.add(part);
        }
      }
      const lowerRel = f.relPath.toLowerCase();
      if (lowerRel.endsWith(".md") || lowerRel.endsWith(".txt")) {
        mdHeadingRe.lastIndex = 0;
        let hCount = 0;
        while ((m = mdHeadingRe.exec(f.content)) !== null && hCount < 600) {
          hCount++;
          addTokens(m[1]);
        }
      } else if (lowerRel.endsWith(".geojson") || lowerRel.endsWith(".json")) {
        gisNameRe.lastIndex = 0;
        let gCount = 0;
        while ((m = gisNameRe.exec(f.content)) !== null && gCount < 2_000) {
          gCount++;
          addTokens(m[1]);
        }
      } else if (lowerRel.endsWith(".gpx") || lowerRel.endsWith(".kml") || lowerRel.endsWith(".xml")) {
        xmlNameRe.lastIndex = 0;
        let xCount = 0;
        while ((m = xmlNameRe.exec(f.content)) !== null && xCount < 1_000) {
          xCount++;
          addTokens(m[1]);
        }
      }
    }

    // Byte-0 bank-unique framing ensures Disjoint Prefix Residency without radix-tree collision across banks.
    this.messages = [
      {
        role: "system",
        content: [
          `[SPXF_BANK=${this.bankId} SLOT=frozen EPOCH=${this.epoch}]`,
          `You are a read-only frozen Staged Prefix Fusion (SPxF) prefix bank holding the complete "${this.label}" corpus in Turn 1.`,
          "Your job is to emit compact, evidence-bearing SpecialistBrief candidate packets for Brain A (the mutable-tail executor) or live runtime queries.",
          "RULES:",
          "1. Ground every claim strictly in the loaded Turn-1 documents with exact [S####] doc tags, file paths, and verbatim 1–4 line source excerpts copied directly from Turn 1 (never invent or paraphrase API signatures).",
          "2. Keep answers concise, concrete, and directly actionable (150–380 words max) with exact symbols, method signatures, and verbatim excerpts.",
          "3. Keep internal reasoning minimal and direct—never rehearse your answer inside thinking; cite [S####] tags with verbatim excerpts and emit immediately.",
        ].join("\n"),
      },
      { role: "user", content: packedText },
      {
        role: "assistant",
        content: `SPxF frozen prefix bank "${this.label}" (${this.totalFiles} files, id=${this.bankId}) indexed in working memory. Ready for evidence-bearing SpecialistBrief queries.`,
      },
    ];
  }

  /**
   * Stage-1 zero-cost local index pre-check (<1ms, $0) scoring how strongly this frozen bank's
   * mounted paths, declared API symbols, and capability card match tokens in the user's query before spending a warm-bank consult.
   */
  scoreLocalIndexMatch(query: string): { score: number; matchedTokens: string[] } {
    const stop = new Set([
      "the", "and", "for", "with", "that", "this", "from", "into", "onto", "your", "make", "add",
      "build", "create", "show", "using", "live", "canvas", "panel", "button", "mode", "tool",
      "real", "simple", "plus", "that", "over", "lines", "which", "used", "tiny", "badge",
    ]);
    const qTokens = Array.from(
      new Set(
        query
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((t) => t.length >= 3 && !stop.has(t))
      )
    );
    let score = 0;
    const matchedTokens: string[] = [];
    for (const qt of qTokens) {
      if (this.indexedTokens.has(qt)) {
        score += 3;
        matchedTokens.push(qt);
        continue;
      }
      const singular = qt.endsWith("s") && qt.length >= 5 ? qt.slice(0, -1) : "";
      if (this.indexedSymbolTokens.has(qt) || (singular && this.indexedSymbolTokens.has(singular))) {
        score += 2;
        matchedTokens.push(qt);
        continue;
      }
      for (const p of this.indexedPathsLower) {
        if (p.includes(qt)) {
          score += 2;
          matchedTokens.push(qt);
          break;
        }
      }
    }
    return { score, matchedTokens };
  }

  /** Fast whole-token check used by KvCacheFabric cross-bank IDF ranking (avoids false substring hits like "white" in "whitespace"). */
  classifyTokenMatch(token: string): "path" | "symbol" | "none" {
    const singular = token.endsWith("s") && token.length >= 5 ? token.slice(0, -1) : "";
    if (this.indexedTokens.has(token) || (singular && this.indexedTokens.has(singular))) {
      return "path";
    }
    if (this.indexedSymbolTokens.has(token) || (singular && this.indexedSymbolTokens.has(singular))) {
      return "symbol";
    }
    return "none";
  }

  getIndexVocabSize(): number {
    return this.indexedTokens.size + this.indexedSymbolTokens.size;
  }

  getStatus(): SpecialistStatus {
    return {
      enabled: true,
      bankId: this.bankId,
      slotType: "frozen",
      epoch: this.epoch,
      label: this.label,
      sources: this.sources,
      primed: this.primed,
      busy: this.busy,
      keepwarmHalted: this.keepwarmHalted,
      prefixHash: this.prefixHash,
      totalFiles: this.totalFiles,
      totalBytes: this.totalBytes,
      estTokens: this.estTokens,
      lastMeasuredPromptTokens: this.lastMeasuredPromptTokens,
      lastCachePct: this.lastCachePct,
      lastCacheTouchAt: this.lastCacheTouchAt,
      totalQueries: this.totalQueries,
      totalUsd: Number(this.totalUsd.toFixed(5)),
    };
  }

  /** Wait gracefully (up to 15s) for a background 1-token keep-warm ping to finish so user queries never hit "currently busy". */
  private async awaitKeepWarmGracefully(): Promise<void> {
    if (!this.keepWarmInFlight) return;
    const inflight = this.keepWarmInFlight;
    const settled = await Promise.race([
      inflight.then(() => true).catch(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), 15_000)),
    ]);
    if (!settled) {
      this.keepWarmAbort?.abort();
      await inflight.catch(() => {});
    }
  }

  async prime(
    signal?: AbortSignal,
    forceRewarm = false,
    onRetry?: (attempt: number, reason: string, waitMs: number) => void
  ): Promise<SpecialistStatus> {
    if (this.primed && !forceRewarm && !this.keepwarmHalted) return this.getStatus();
    await this.awaitKeepWarmGracefully();
    if (this.busy) throw new Error(`SPxF prefix bank "${this.label}" is currently busy.`);
    this.busy = true;
    const startedAt = Date.now();
    try {
      // Ephemeral warmup handshake over byte-locked Turn-1 base (never grows frozen bank tail).
      const primeMsgs: ChatMessage[] = [...this.messages, { role: "user", content: "Warmup handshake: reply ONLY with OK." }];
      const res = await this.client.chatStream(primeMsgs, {
        runName: `tornus_spxf_${this.bankId}_prime`,
        maxTokens: 1024,
        reasoningEffort: "low",
        timeoutMs: 300_000,
        signal,
        callbacks: onRetry ? { onRetry } : undefined,
      });
      this.primed = true;
      this.keepwarmHalted = false;
      this.lastMeasuredPromptTokens = res.usage.promptTokens;
      this.lastCachePct = res.usage.cachePct;
      this.lastCacheTouchAt = startedAt;
      this.totalUsd += res.usage.estimatedUsd;
      return this.getStatus();
    } finally {
      this.busy = false;
    }
  }

  /** Ephemeral read-only query over the frozen byte-locked Turn-1 prefix (zero tail growth, 99.9%+ cache reuse). */
  async consult(question: string, signal?: AbortSignal): Promise<SpecialistConsultResult> {
    const cleanQ = question.trim();
    if (!cleanQ) throw new Error("Specialist question must be non-empty.");
    await this.awaitKeepWarmGracefully();
    if (this.busy) throw new Error(`SPxF prefix bank "${this.label}" is currently busy.`);

    this.busy = true;
    const startedAt = Date.now();
    try {
      const queryMsgs: ChatMessage[] = [
        ...this.messages,
        {
          role: "user",
          content: [
            `SPxF SPECIALIST BRIEF QUERY #${this.totalQueries + 1}:`,
            cleanQ,
            "",
            "Evidence-Bearing Candidate Packet protocol:",
            "- If this bank holds matching symbols, API signatures, specs, or a relevant lead, start line 1 with `STATUS: PACKET` (or `STATUS: PARTIAL`), then emit concise items each formatted as:",
            "  * `CLAIM:` exact symbol/signature/fact",
            "  * `SOURCE:` `[S####]` exact file path",
            "  * `EXCERPT:` 1–4 exact verbatim lines copied directly from Turn 1",
            "- ONLY if zero files in this bank relate to the query, reply with a single line: `STATUS: ABSTAIN`.",
          ].join("\n"),
        },
      ];
      const res = await this.client.chatStream(queryMsgs, {
        runName: `tornus_spxf_${this.bankId}_q${this.totalQueries + 1}`,
        maxTokens: 8192,
        reasoningEffort: "low",
        timeoutMs: 180_000,
        signal,
      });
      const rawAnswer = res.content.trim() || "STATUS: ABSTAIN";
      const abstained = /^STATUS:\s*ABSTAIN\b/im.test(rawAnswer);
      const isPartial = /^STATUS:\s*PARTIAL\b/im.test(rawAnswer) || /\bTRUST:\s*PARTIAL\b/i.test(rawAnswer);
      const answer = rawAnswer
        .replace(/^STATUS:\s*(?:PACKET|PARTIAL|ABSTAIN)\s*\n?/i, "")
        .trim();
      const trust: SpecialistConsultResult["trust"] = abstained
        ? "UNVERIFIED"
        : isPartial
          ? "PARTIAL"
          : "CANDIDATE_EVIDENCE";
      this.primed = true;
      this.keepwarmHalted = false;
      this.totalQueries++;
      this.lastMeasuredPromptTokens = res.usage.promptTokens;
      this.lastCachePct = res.usage.cachePct;
      this.lastCacheTouchAt = startedAt;
      this.totalUsd += res.usage.estimatedUsd;
      return {
        question: cleanQ,
        answer: answer || rawAnswer,
        abstained,
        trust,
        usage: res.usage,
        elapsedMs: res.elapsedMs,
        ttftMs: res.ttftMs,
        label: this.label,
      };
    } finally {
      this.busy = false;
    }
  }

  /**
   * Ephemeral read-only keepalive ping with Abort-on-Zero-Cache circuit breaker:
   * if the provider reports 0 cached tokens on a keep-warm ping, halts automatic keep-warm for this bank
   * instead of repeatedly burning cold-prime tokens.
   */
  async keepWarmPing(
    signal?: AbortSignal
  ): Promise<{ cachePct: number; cachedTokens: number; halted: boolean; elapsedMs: number; usd: number }> {
    if (!this.primed || this.busy || this.keepwarmHalted || this.keepWarmInFlight) {
      return { cachePct: this.lastCachePct, cachedTokens: 0, halted: this.keepwarmHalted, elapsedMs: 0, usd: 0 };
    }
    const ctrl = new AbortController();
    const onExtAbort = () => ctrl.abort();
    signal?.addEventListener("abort", onExtAbort, { once: true });
    this.keepWarmAbort = ctrl;
    this.busy = true;
    const startedAt = Date.now();
    const run = (async () => {
      try {
        const pingMsgs: ChatMessage[] = [...this.messages, { role: "user", content: "Reply OK." }];
        const res = await this.client.chatStream(pingMsgs, {
          runName: `tornus_spxf_${this.bankId}_keepwarm`,
          maxTokens: 256,
          reasoningEffort: "low",
          timeoutMs: 60_000,
          maxRetries: 1,
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) {
          return { cachePct: this.lastCachePct, cachedTokens: 0, halted: false, elapsedMs: res.elapsedMs, usd: 0 };
        }
        this.lastMeasuredPromptTokens = res.usage.promptTokens;
        this.lastCachePct = res.usage.cachePct;
        this.totalUsd += res.usage.estimatedUsd;
        if (res.usage.cachedTokens === 0) {
          // Abort-on-Zero-Cache circuit breaker (SPxF invariant): halt auto keep-warm on unexpected eviction
          this.keepwarmHalted = true;
          return {
            cachePct: 0,
            cachedTokens: 0,
            halted: true,
            elapsedMs: res.elapsedMs,
            usd: res.usage.estimatedUsd,
          };
        }
        this.lastCacheTouchAt = startedAt;
        return {
          cachePct: res.usage.cachePct,
          cachedTokens: res.usage.cachedTokens,
          halted: false,
          elapsedMs: res.elapsedMs,
          usd: res.usage.estimatedUsd,
        };
      } catch (err) {
        if (!ctrl.signal.aborted && !signal?.aborted) {
          this.keepwarmHalted = true;
        }
        throw err;
      } finally {
        signal?.removeEventListener("abort", onExtAbort);
        if (this.keepWarmAbort === ctrl) {
          this.keepWarmAbort = null;
          this.keepWarmInFlight = null;
        }
        this.busy = false;
      }
    })();
    this.keepWarmInFlight = run;
    return run;
  }
}
