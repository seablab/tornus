import fs from "node:fs";
import path from "node:path";

export type VisionCriticProvider =
  | "auto"
  | "none"
  | "gemini"
  | "openai"
  | "anthropic"
  | "openai-compatible";

export interface VisionCriticConfig {
  provider: VisionCriticProvider;
  resolvedProvider: "none" | "gemini" | "openai" | "anthropic" | "openai-compatible";
  apiKey: string;
  baseUrl?: string;
  model: string;
}

export interface TornusConfig {
  baseUrl: string;
  apiKey: string;
  caFile?: string;
  runHeader?: string;
  savantModel: string;
  snapModel: string;
  reasoningEffort: "low" | "high" | "max";
  maxTokens: number;
  targetMaxContextTokens: number;
  visionCritic?: VisionCriticConfig;
}

function loadDotEnv(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  const raw = fs.readFileSync(filePath, "utf-8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function expandHome(p: string | undefined): string | undefined {
  if (!p) return undefined;
  if (p.startsWith("~/")) {
    return path.join(process.env.HOME ?? process.env.USERPROFILE ?? "", p.slice(2));
  }
  return p;
}

export function isPlaceholderApiKey(raw: string | undefined): boolean {
  const v = (raw ?? "").trim().toLowerCase();
  if (!v) return true;
  return (
    v === "your_subq_api_key_here" ||
    v === "paste_your_real_subq_key_here" ||
    v === "changeme" ||
    v.startsWith("your_") && v.endsWith("_here")
  );
}

export function loadMergedEnv(
  cwd = process.cwd(),
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const envFromFiles = {
    ...loadDotEnv(path.join(cwd, ".env")),
    ...loadDotEnv(path.join(cwd, ".env.local")),
  };
  const merged: NodeJS.ProcessEnv = { ...envFromFiles };
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v !== undefined) merged[k] = v;
  }
  return merged;
}

export function loadTornusConfig(cwd = process.cwd()): TornusConfig {
  const mergedEnv = loadMergedEnv(cwd);
  const get = (k: string, fallback = ""): string => (mergedEnv[k] ?? fallback).trim();

  const rawEffort = get("TORNUS_REASONING_EFFORT", "low");
  const reasoningEffort: "low" | "high" | "max" =
    rawEffort === "high" || rawEffort === "max" ? rawEffort : "low";

  const maxTokens = Math.max(4096, Number(get("TORNUS_MAX_TOKENS", "32768")) || 32768);
  const targetMaxContextTokens = Math.max(
    100_000,
    Number(get("TORNUS_TARGET_CONTEXT_TOKENS", "1850000")) || 1_850_000
  );

  const rawVisionProvider = get("TORNUS_VISION_PROVIDER", "auto").toLowerCase();
  const visionProvider: VisionCriticProvider =
    rawVisionProvider === "none" ||
    rawVisionProvider === "gemini" ||
    rawVisionProvider === "openai" ||
    rawVisionProvider === "anthropic" ||
    rawVisionProvider === "openai-compatible"
      ? rawVisionProvider
      : "auto";
  const explicitVisionKey = get("TORNUS_VISION_API_KEY");
  const explicitVisionUrl = get("TORNUS_VISION_BASE_URL").replace(/\/+$/, "") || undefined;
  const explicitVisionModel = get("TORNUS_VISION_MODEL");
  const geminiKey = get("GEMINI_API_KEY") || get("GOOGLE_API_KEY");
  const openaiKey = get("OPENAI_API_KEY");
  const anthropicKey = get("ANTHROPIC_API_KEY");

  let resolvedVisionProvider: VisionCriticConfig["resolvedProvider"] = "none";
  let resolvedVisionKey = "";
  let resolvedVisionModel = explicitVisionModel;

  if (visionProvider === "none") {
    resolvedVisionProvider = "none";
  } else if (visionProvider === "openai-compatible" || (visionProvider === "auto" && explicitVisionUrl)) {
    resolvedVisionProvider = "openai-compatible";
    resolvedVisionKey = explicitVisionKey || openaiKey;
    resolvedVisionModel = explicitVisionModel || "gpt-4o-mini";
  } else if (visionProvider === "gemini" || (visionProvider === "auto" && geminiKey)) {
    const key = explicitVisionKey || geminiKey;
    if (key) {
      resolvedVisionProvider = "gemini";
      resolvedVisionKey = key;
      resolvedVisionModel = explicitVisionModel || "gemini-2.5-flash";
    }
  } else if (visionProvider === "openai" || (visionProvider === "auto" && openaiKey)) {
    const key = explicitVisionKey || openaiKey;
    if (key) {
      resolvedVisionProvider = "openai";
      resolvedVisionKey = key;
      resolvedVisionModel = explicitVisionModel || "gpt-4o-mini";
    }
  } else if (visionProvider === "anthropic" || (visionProvider === "auto" && anthropicKey)) {
    const key = explicitVisionKey || anthropicKey;
    if (key) {
      resolvedVisionProvider = "anthropic";
      resolvedVisionKey = key;
      resolvedVisionModel = explicitVisionModel || "claude-sonnet-4-20250514";
    }
  }

  const rawApiKey = get("SUBQ_API_KEY", "");
  return {
    baseUrl: get("SUBQ_BASE_URL", "https://api.subq.ai").replace(/\/+$/, ""),
    apiKey: isPlaceholderApiKey(rawApiKey) ? "" : rawApiKey,
    caFile: expandHome(get("SUBQ_CA_FILE") || undefined),
    runHeader: get("SUBQ_RUN_HEADER") || undefined,
    savantModel: get("TORNUS_SAVANT_MODEL", "subq-savant-1.4"),
    snapModel: get("TORNUS_SNAP_MODEL", "subq-snap-1.3"),
    reasoningEffort,
    maxTokens,
    targetMaxContextTokens,
    visionCritic: {
      provider: visionProvider,
      resolvedProvider: resolvedVisionProvider,
      apiKey: resolvedVisionKey,
      ...(explicitVisionUrl ? { baseUrl: explicitVisionUrl } : {}),
      model: resolvedVisionModel || "",
    },
  };
}

/**
 * Verified published SubQ API rates (confirmed Dec 2026 against subq.ai):
 * - SubQ Savant (subq-savant-1.4): $0.10/1M uncached input, $0.01/1M cached input, $0.50/1M output (completion_tokens includes reasoning_tokens)
 * - SubQ Snap   (subq-snap-1.3):   $0.04/1M text input, $0.00 output
 */
export const SUBQ_RATES_USD_PER_M = {
  savantUncachedInput: 0.1,
  savantCachedInput: 0.01,
  savantOutput: 0.5,
  snapTextInput: 0.04,
  snapOutput: 0.0,
} as const;

export function estimateSavantUsd(usage: {
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
}): number {
  const uncached = Math.max(0, usage.promptTokens - usage.cachedTokens);
  return (
    (uncached / 1_000_000) * SUBQ_RATES_USD_PER_M.savantUncachedInput +
    (usage.cachedTokens / 1_000_000) * SUBQ_RATES_USD_PER_M.savantCachedInput +
    (usage.completionTokens / 1_000_000) * SUBQ_RATES_USD_PER_M.savantOutput
  );
}

export function estimateSnapUsd(inputTokens: number): number {
  return (Math.max(0, inputTokens) / 1_000_000) * SUBQ_RATES_USD_PER_M.snapTextInput;
}
