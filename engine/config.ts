import fs from "node:fs";
import path from "node:path";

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
    return path.join(process.env.HOME ?? "", p.slice(2));
  }
  return p;
}

export function loadTornusConfig(cwd = process.cwd()): TornusConfig {
  const envFromFiles = {
    ...loadDotEnv(path.join(cwd, ".env")),
    ...loadDotEnv(path.join(cwd, ".env.local")),
  };
  const get = (k: string, fallback = ""): string =>
    (process.env[k] ?? envFromFiles[k] ?? fallback).trim();

  const rawEffort = get("TORNUS_REASONING_EFFORT", "low");
  const reasoningEffort: "low" | "high" | "max" =
    rawEffort === "high" || rawEffort === "max" ? rawEffort : "low";

  const maxTokens = Math.max(4096, Number(get("TORNUS_MAX_TOKENS", "32768")) || 32768);
  const targetMaxContextTokens = Math.max(
    100_000,
    Number(get("TORNUS_TARGET_CONTEXT_TOKENS", "1850000")) || 1_850_000
  );

  return {
    baseUrl: get("SUBQ_BASE_URL", "https://api.subq.ai").replace(/\/+$/, ""),
    apiKey: get("SUBQ_API_KEY", ""),
    caFile: expandHome(get("SUBQ_CA_FILE") || undefined),
    runHeader: get("SUBQ_RUN_HEADER") || undefined,
    savantModel: get("TORNUS_SAVANT_MODEL", "subq-savant-1.4"),
    snapModel: get("TORNUS_SNAP_MODEL", "subq-snap-1.3"),
    reasoningEffort,
    maxTokens,
    targetMaxContextTokens,
  };
}

/** Rate-derived marginal API estimate for SubQ Savant ($0.10/1M uncached, $0.01/1M cached, $0.50/1M output). */
export function estimateSavantUsd(usage: {
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
}): number {
  const uncached = Math.max(0, usage.promptTokens - usage.cachedTokens);
  return (
    (uncached / 1_000_000) * 0.1 +
    (usage.cachedTokens / 1_000_000) * 0.01 +
    (usage.completionTokens / 1_000_000) * 0.5
  );
}
