import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { TornusConfig } from "./config";
import { estimateCodeTokens } from "./packer";
import { SavantClient, type ChatMessage, type SavantUsage } from "./savantClient";

export interface SpecialistStatus {
  enabled: boolean;
  label: string;
  sources: string[];
  primed: boolean;
  busy: boolean;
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
  usage: SavantUsage;
  elapsedMs: number;
  ttftMs: number | null;
  label: string;
}

const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", ".vite", "__pycache__", ".venv", ".tornus-cache", ".tornus-sessions"]);
const TEXT_EXTS = new Set([
  ".md", ".txt", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".d.ts",
  ".py", ".rs", ".go", ".json", ".toml", ".yaml", ".yml", ".html", ".css", ".sql", ".csv",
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
  private readonly label: string;
  private readonly sources: string[];
  private readonly prefixHash: string;
  private readonly totalFiles: number;
  private readonly totalBytes: number;
  private readonly estTokens: number;

  private primed = false;
  private busy = false;
  private lastMeasuredPromptTokens = 0;
  private lastCachePct = 0;
  private lastCacheTouchAt: number | null = null;
  private totalQueries = 0;
  private totalUsd = 0;

  constructor(
    private readonly cfg: TornusConfig,
    corpusPaths: string[],
    opts?: { label?: string; maxTokens?: number; maxFileBytes?: number }
  ) {
    this.client = new SavantClient(cfg);
    this.sources = corpusPaths.map((p) => path.resolve(p));
    this.label = opts?.label?.trim() || corpusPaths.map((p) => path.basename(p)).join(" + ") || "Specialist Corpus";

    // Dense JS/TS SDK source tokenizes at ~2.7-2.9 chars/tok (~1.3x denser than estimateCodeTokens's 3.65 chars/tok);
    // capping estTokens at 2.10M reliably lands around ~2.6-2.8M real measured tokens, staying safely below Savant's 4M window
    // and leaving rolling 60s ITPM headroom alongside Brain A's keep-warm traffic.
    const maxTok = opts?.maxTokens ?? 2_100_000;
    const files = walkCorpusFiles(this.sources, maxTok, opts?.maxFileBytes ?? 1_600_000);
    const seqTag = (i: number) => `S${String(i + 1).padStart(4, "0")}`;

    const header = [
      `# TORNUS BRAIN-B SPECIALIST CORPUS (${this.label})`,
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

    this.messages = [
      {
        role: "system",
        content: [
          `You are Tornus Brain B — a dedicated long-context Specialist Reference Engine holding the complete "${this.label}" corpus in Turn 1.`,
          "Your job is to answer targeted technical, factual, API, or lore queries for Brain A (the live code architect) or for live in-world agents.",
          "RULES:",
          "1. Ground every claim strictly in the loaded Turn-1 documents and cite exact [S####] doc tags and file paths.",
          "2. Keep answers concise, concrete, and directly actionable (120–300 words max) with exact symbols/signatures/facts.",
          "3. Keep internal reasoning minimal and direct—never rehearse your answer inside thinking; cite [S####] tags and emit immediately.",
        ].join("\n"),
      },
      { role: "user", content: packedText },
      {
        role: "assistant",
        content: `Specialist corpus "${this.label}" (${this.totalFiles} files) indexed in working memory. Ready for cited queries.`,
      },
    ];
  }

  getStatus(): SpecialistStatus {
    return {
      enabled: true,
      label: this.label,
      sources: this.sources,
      primed: this.primed,
      busy: this.busy,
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

  async prime(signal?: AbortSignal): Promise<SpecialistStatus> {
    if (this.primed) return this.getStatus();
    if (this.busy) throw new Error("Specialist Brain B is currently busy.");
    this.busy = true;
    const startedAt = Date.now();
    const lenBefore = this.messages.length;
    try {
      this.messages.push({ role: "user", content: "Warmup handshake: reply ONLY with OK." });
      const res = await this.client.chatStream(this.messages, {
        runName: "tornus_brain_b_prime",
        maxTokens: 1024,
        timeoutMs: 300_000,
        signal,
      });
      this.messages.push({ role: "assistant", content: res.content.trim() || "OK" });
      this.primed = true;
      this.lastMeasuredPromptTokens = res.usage.promptTokens;
      this.lastCachePct = res.usage.cachePct;
      this.lastCacheTouchAt = startedAt;
      this.totalUsd += res.usage.estimatedUsd;
      return this.getStatus();
    } catch (err) {
      this.messages.length = lenBefore;
      throw err;
    } finally {
      this.busy = false;
    }
  }

  /** Query Brain B's full cached corpus (appending to Brain B's own tape so Turn 1 stays 99.9% cached!). */
  async consult(question: string, signal?: AbortSignal): Promise<SpecialistConsultResult> {
    const cleanQ = question.trim();
    if (!cleanQ) throw new Error("Specialist question must be non-empty.");
    if (this.busy) throw new Error("Specialist Brain B is currently busy.");

    this.busy = true;
    const startedAt = Date.now();
    const lenBefore = this.messages.length;
    try {
      this.messages.push({
        role: "user",
        content: `SPECIALIST QUERY #${this.totalQueries + 1}:\n${cleanQ}\n\nRespond concisely with exact facts, API signatures, and [S####] citations.`,
      });
      const res = await this.client.chatStream(this.messages, {
        runName: `tornus_brain_b_q${this.totalQueries + 1}`,
        maxTokens: 4096,
        timeoutMs: 180_000,
        signal,
      });
      const answer = res.content.trim() || "(no specialist answer returned)";
      this.messages.push({ role: "assistant", content: answer });
      this.primed = true;
      this.totalQueries++;
      this.lastMeasuredPromptTokens = res.usage.promptTokens;
      this.lastCachePct = res.usage.cachePct;
      this.lastCacheTouchAt = startedAt;
      this.totalUsd += res.usage.estimatedUsd;
      return {
        question: cleanQ,
        answer,
        usage: res.usage,
        elapsedMs: res.elapsedMs,
        ttftMs: res.ttftMs,
        label: this.label,
      };
    } catch (err) {
      this.messages.length = lenBefore;
      throw err;
    } finally {
      this.busy = false;
    }
  }

  /** Ephemeral read-only keepalive ping to refresh Brain B's 5-minute KV TTL without polluting tape history. */
  async keepWarmPing(signal?: AbortSignal): Promise<{ cachePct: number; elapsedMs: number; usd: number }> {
    if (!this.primed || this.busy) return { cachePct: this.lastCachePct, elapsedMs: 0, usd: 0 };
    this.busy = true;
    const startedAt = Date.now();
    try {
      const pingMsgs: ChatMessage[] = [...this.messages, { role: "user", content: "Reply OK." }];
      const res = await this.client.chatStream(pingMsgs, {
        runName: "tornus_brain_b_keepwarm",
        maxTokens: 128,
        timeoutMs: 60_000,
        maxRetries: 1,
        signal,
      });
      this.lastMeasuredPromptTokens = res.usage.promptTokens;
      this.lastCachePct = res.usage.cachePct;
      this.lastCacheTouchAt = startedAt;
      this.totalUsd += res.usage.estimatedUsd;
      return { cachePct: res.usage.cachePct, elapsedMs: res.elapsedMs, usd: res.usage.estimatedUsd };
    } finally {
      this.busy = false;
    }
  }
}
