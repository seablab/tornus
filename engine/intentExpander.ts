import type { TornusConfig } from "./config";
import { SavantClient } from "./savantClient";
import type { SnapRouteDecision } from "./snapRouter";

export interface ExpandedSpec {
  expanded: boolean;
  title: string;
  brief: string;
  elapsedMs: number;
  estimatedUsd: number;
}

const TINY_TWEAK_RE =
  /^\s*(fix|hide|show|remove|delete|rename|change|set|make\s+\w+\s+(red|blue|green|yellow|purple|white|black|bigger|smaller|faster|slower|brighter|darker)|move|stop|mute|unmute|pause|resume)\b/i;

/**
 * Pure gate deciding whether a user instruction benefits from automatic Intent-to-Spec expansion.
 * Triggers on concise high-concept feature/experience requests (e.g. "recreate the Dam level from GoldenEye"
 * or "make this feel like Linear") while staying completely out of the way for tiny tweaks, HUD themes,
 * auto-heal turns, or prompts where the user already wrote a detailed specification (>260 chars).
 */
export function shouldExpandIntent(params: {
  instruction: string;
  enabled: boolean;
  isAutoHeal?: boolean;
  snapRoute?: SnapRouteDecision | null;
}): boolean {
  if (!params.enabled || params.isAutoHeal) return false;
  const clean = params.instruction.trim();
  if (clean.length < 10 || clean.length > 260) return false;
  if (params.snapRoute?.surface === "hud_ui") return false;
  if (params.snapRoute?.scope === "quick_tweak") return false;
  if (!params.snapRoute && clean.length < 70 && TINY_TWEAK_RE.test(clean)) return false;
  return true;
}

export function parseExpandedSpecJson(
  raw: string,
  fallbackInstruction: string
): Omit<ExpandedSpec, "elapsedMs" | "estimatedUsd"> {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const obj = JSON.parse(trimmed.slice(start, end + 1)) as {
        expand?: boolean;
        title?: string;
        brief?: string;
      };
      if (obj.expand === false) {
        return { expanded: false, title: "", brief: fallbackInstruction };
      }
      const brief = typeof obj.brief === "string" ? obj.brief.trim() : "";
      const title = typeof obj.title === "string" ? obj.title.trim().slice(0, 80) : "";
      if (brief.length >= 60) {
        return {
          expanded: true,
          title: title || "Compiled Implementation Spec",
          brief: brief.slice(0, 2000),
        };
      }
    } catch {
      // Fall through to plain-text salvage below
    }
  }
  return { expanded: false, title: "", brief: fallbackInstruction };
}

/**
 * Generalizable Harness Intent-to-Spec Compiler (Stage 2 of the Tornus cognitive harness).
 * Works across ANY wrapped application (3D worlds, React/Vite apps, dashboards, creative tools, TUIs):
 * expands a concise high-concept human wish ("recreate the Dam level from GoldenEye" or "turn this into
 * a Linear-style Kanban board") into a crisp, faithful, concrete plain-English implementation brief
 * (~3-6s, ~$0.0005, stateless — zero impact on the 1.7M-token KV prefix cache!).
 */
export class IntentExpander {
  private readonly client: SavantClient;

  constructor(cfg: TornusConfig) {
    this.client = new SavantClient(cfg);
  }

  async expand(params: {
    instruction: string;
    mode: "world" | "wrap";
    manifestName?: string | null;
    existingModules?: string[];
    capabilitiesSummary?: string;
    signal?: AbortSignal;
  }): Promise<ExpandedSpec> {
    const clean = params.instruction.trim();
    if (!clean) {
      return { expanded: false, title: "", brief: clean, elapsedMs: 0, estimatedUsd: 0 };
    }

    const defaultCaps =
      params.mode === "world"
        ? "Interactive real-time 3D WebGL world (Three.js + JSM Sky/Water/Reflector/MarchingCubes, Cannon-es physics, Tone.js procedural synth/sound effects, Layer-1 CC0 Asset Bridge for real PBR materials / HDRI skies / GLTF models / open images, SubQ Snap real-time NPC decision making, custom HUD overlays & input controls)."
        : "Live interactive web/software application with direct component/UI editing, state management, keyboard shortcuts, and Tornus's zero-CORS Layer-1 Asset Bridge for real photography/media.";

    const sys = [
      "You are Tornus's fast Intent-to-Spec Architect for live runtime-malleable software.",
      "The user gave a concise high-concept request (often referencing an iconic game level, famous app feel, or rich feature). Your job is to unpack that short request into a faithful, vivid, concrete plain-English implementation brief so the code-writing engine builds the exact iconic experience on Attempt #1 without guessing or wasting reasoning tokens.",
      "Return ONLY raw JSON (no markdown fences, no commentary):",
      '{"expand":true,"title":"<3-7 word spec title>","brief":"<120-210 word crisp plain-English architectural spec>"}',
      "If the request is already a tiny unambiguous tweak that needs no expansion, return {\"expand\":false,\"title\":\"\",\"brief\":\"\"}.",
      "Rules:",
      "- Keep internal reasoning tiny (under 50 words) and emit JSON immediately.",
      "- Write ONLY in clear, vivid plain English — NEVER invent internal function names, file paths, or code syntax.",
      "- Ground the brief in the target application's real capabilities (APP_MODE & CAPABILITIES).",
      "- For 3D worlds/games: specify whether starter scenery should be hidden or kept, exact atmosphere/sky/materials, 3–5 iconic spatial landmarks & layout flow, player perspective/controls/mechanics, HUD/objectives, sound/AI behavior, and signature payoff.",
      "- For 2D/web/productivity apps: specify layout hierarchy, visual density/aesthetic, interactive components, keyboard/mouse workflows, realistic sample states/assets, and polish details.",
      "- Stay 100% faithful to the user's request — enrich fidelity and completeness without inventing unrelated scope creep.",
    ].join("\n");

    const userMsg = [
      `APP_MODE: ${params.mode}`,
      `TARGET_APP: ${params.manifestName || params.mode}`,
      `CAPABILITIES: ${params.capabilitiesSummary || defaultCaps}`,
      `EXISTING_SURFACE: ${(params.existingModules ?? []).slice(0, 16).join(", ") || "(starter)"}`,
      `USER_REQUEST: ${clean}`,
    ].join("\n");

    const t0 = performance.now();
    try {
      const res = await this.client.chatStream(
        [
          { role: "system", content: sys },
          { role: "user", content: userMsg },
        ],
        {
          runName: "tornus_intent_expand",
          maxTokens: 1400,
          reasoningEffort: "low",
          timeoutMs: 28_000,
          maxRetries: 1,
          signal: params.signal,
        }
      );
      const elapsedMs = Math.round(performance.now() - t0);
      const parsed = parseExpandedSpecJson(res.content, clean);
      return {
        ...parsed,
        elapsedMs,
        estimatedUsd: res.usage.estimatedUsd,
      };
    } catch {
      return {
        expanded: false,
        title: "",
        brief: clean,
        elapsedMs: Math.round(performance.now() - t0),
        estimatedUsd: 0,
      };
    }
  }
}
