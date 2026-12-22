import type { TornusConfig } from "./config";
import { SavantClient } from "./savantClient";

export interface ClarificationOption {
  id: string;
  label: string;
  description: string;
  refinedInstruction: string;
}

export interface ClarificationPlan {
  needed: boolean;
  question: string;
  options: ClarificationOption[];
  elapsedMs: number;
  estimatedUsd: number;
}

/**
 * Generalizable Intent Clarification Helper (works for ANY software wrapped in Tornus:
 * 3D worlds, web apps, dashboards, TUIs). When SubQ Snap flags a prompt as underspecified,
 * generates 1 crisp clarifying question + 3 concrete clickable architectural choices (~1-2s, ~$0.0002)
 * so the user picks the exact experience they meant before Savant writes a single line of code.
 */
export class IntentClarifier {
  private readonly client: SavantClient;

  constructor(cfg: TornusConfig) {
    this.client = new SavantClient(cfg);
  }

  async clarify(params: {
    instruction: string;
    mode: "world" | "wrap";
    existingModules?: string[];
  }): Promise<ClarificationPlan> {
    const clean = params.instruction.trim();
    if (!clean) {
      return { needed: false, question: "", options: [], elapsedMs: 0, estimatedUsd: 0 };
    }

    const sys = [
      "You are Tornus's fast intent clarifier for runtime-malleable software.",
      "The user gave a broad or underspecified request. Help them articulate the exact experience in ONE short question with 3 genuinely distinct, high-craft clickable choices.",
      "Return ONLY raw JSON (no markdown fences, no commentary):",
      '{"question":"<1 concise question>","options":[{"id":"opt_1","label":"<2-4 word title>","description":"<1 short line explaining the feel/tradeoff>","refinedInstruction":"<clear, specific, self-contained plain-English prompt preserving user intent plus concrete camera/controls/layout/mechanics details>"}, ... (3 options)]}',
      "Rules:",
      "- Keep internal reasoning minimal (under 40 words) and emit JSON immediately.",
      "- Make each option genuinely distinct in architecture/feel, not tiny variations.",
      "- HISTORICAL & VISUAL ARCHETYPE CLARIFICATION: Whenever the user asks for historical, cultural, or military figures/crowds/vehicles/buildings whose era or kit strongly changes what they actually wear or look like (e.g., 'Roman soldiers', 'knights', 'samurai', 'sailors', 'spaceships') without specifying the era or variant, clarify the exact historical period and authentic attire/equipment (e.g. specific century, armor/clothing, headgear, footwear) across the 3 options rather than guessing a generic costume!",
      "- Keep refinedInstruction plain English (2-3 crisp sentences) with zero internal code jargon.",
    ].join("\n");

    const userMsg = [
      `APP_MODE: ${params.mode}`,
      `EXISTING_MODULES: ${(params.existingModules ?? []).slice(0, 16).join(", ") || "(starter)"}`,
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
          runName: "tornus_intent_clarify",
          maxTokens: 1200,
          reasoningEffort: "low",
          timeoutMs: 25_000,
          maxRetries: 1,
        }
      );
      const elapsedMs = Math.round(performance.now() - t0);
      const parsed = parseClarificationJson(res.content, clean);
      return {
        ...parsed,
        elapsedMs,
        estimatedUsd: res.usage.estimatedUsd,
      };
    } catch {
      return {
        needed: false,
        question: "",
        options: [],
        elapsedMs: Math.round(performance.now() - t0),
        estimatedUsd: 0,
      };
    }
  }
}

export function parseClarificationJson(raw: string, fallbackInstruction: string): Omit<ClarificationPlan, "elapsedMs" | "estimatedUsd"> {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) {
    return { needed: false, question: "", options: [] };
  }
  try {
    const obj = JSON.parse(trimmed.slice(start, end + 1));
    const question = typeof obj.question === "string" ? obj.question.trim() : "";
    const rawOpts = Array.isArray(obj.options) ? obj.options : [];
    const options: ClarificationOption[] = rawOpts
      .slice(0, 3)
      .map((o: any, i: number) => ({
        id: typeof o?.id === "string" && o.id.trim() ? o.id.trim() : `opt_${i + 1}`,
        label: typeof o?.label === "string" ? o.label.trim().slice(0, 48) : `Option ${i + 1}`,
        description: typeof o?.description === "string" ? o.description.trim().slice(0, 140) : "",
        refinedInstruction:
          typeof o?.refinedInstruction === "string" && o.refinedInstruction.trim()
            ? o.refinedInstruction.trim()
            : fallbackInstruction,
      }))
      .filter((o: ClarificationOption) => o.label.length > 0 && o.refinedInstruction.length > 0);

    if (!question || options.length < 2) {
      return { needed: false, question: "", options: [] };
    }
    return { needed: true, question, options };
  } catch {
    return { needed: false, question: "", options: [] };
  }
}
