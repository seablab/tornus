import type { MalleabilityTier } from "./manifest";
import type { SnapClient } from "./snapClient";

export type RouteScope = "quick_tweak" | "single_feature" | "multi_system";
export type RouteSurface = "content_2a" | "systems_2b" | "hud_ui";

export interface SnapRouteDecision {
  scope: RouteScope;
  scopeConfidence: number;
  surface: RouteSurface;
  surfaceConfidence: number;
  consultSpecialist: boolean;
  specialistConfidence: number;
  fastPath: boolean;
  latencyMs: number;
  inputTokens: number;
  estimatedUsd: number;
  model: string;
  fallback: boolean;
}

/**
 * Dual-Process System-1 Router powered by SubQ Snap (/v1/systemone, ~150ms, ~$0.00002/call).
 * Sits in front of SubQ Savant's 4M-token System-2 architect:
 *  - Classifies request scope (quick_tweak -> tight low-reasoning fast path vs full build)
 *  - Classifies target surface (Layer 2A Content vs Layer 2B Systems vs Tornus's own Malleable HUD)
 *  - Decides whether to consult an attached Brain-B Specialist corpus before editing
 */
export class SnapRouter {
  constructor(private readonly snap: SnapClient) {}

  async route(params: {
    instruction: string;
    mode: "world" | "wrap";
    activeTier: MalleabilityTier;
    hasSpecialist: boolean;
    specialistLabel?: string;
    existingModules?: string[];
  }): Promise<SnapRouteDecision> {
    const state = [
      `APP_MODE: ${params.mode}`,
      `ACTIVE_MALLEABILITY_TIER: ${params.activeTier}`,
      `EXISTING_LAYER2_FILES: ${(params.existingModules ?? []).slice(0, 20).join(", ") || "(starter)"}`,
      `SPECIALIST_BRAIN_ATTACHED: ${params.hasSpecialist ? `yes (${params.specialistLabel ?? "external reference corpus"})` : "no"}`,
      `USER_REQUEST: ${params.instruction}`,
    ].join("\n");

    const questions: Record<string, { instructions: string; criteria: Record<string, string> }> = {
      scope: {
        instructions:
          "Classify the coding scope of this live software modification request.",
        criteria: {
          quick_tweak:
            "Small targeted tweak: changing colors, speeds, labels, hiding/deleting an object, silencing audio, or adjusting a few lines.",
          single_feature:
            "Adding or rewriting one self-contained feature, NPC, vehicle, UI widget, or filter.",
          multi_system:
            "Building or overhauling a complex multi-part system (e.g. full solar system, destructible physics + weapons, multi-module architecture).",
        },
      },
      surface: {
        instructions:
          "Classify which layer of the running software the user wants to modify.",
        criteria: {
          content_2a:
            "Everyday app content, gameplay entities, UI widgets, props, vehicles, NPCs, colors, tuning, or new feature modules.",
          systems_2b:
            "Core architecture, lighting/sky/terrain substrate, gravity/physics rules, or underlying data store schema.",
          hud_ui:
            "Explicitly reshaping Tornus's own overlay HUD itself (the Tornus prompt bar, progress donut, cost/cache pills, HUD position, or Tornus theme).",
        },
      },
    };

    if (params.hasSpecialist) {
      questions.specialist = {
        instructions:
          "Should Tornus query the attached Brain-B Specialist corpus for deep domain facts/docs before writing code?",
        criteria: {
          no: "Standard coding/3D/UI edit that does not require consulting the external specialist corpus.",
          yes: "Requires specific facts, specs, formulas, lore, or documentation stored inside the external specialist corpus.",
        },
      };
    }

    const res = await this.snap.classifyMulti({
      state,
      questions,
      runName: "tornus_snap_router",
      timeoutMs: 8_000,
    });

    const scopeAns = res.answers.scope;
    const surfAns = res.answers.surface;
    const specAns = res.answers.specialist;

    const scope = (scopeAns?.choice as RouteScope) || "single_feature";
    const surface = (surfAns?.choice as RouteSurface) || "content_2a";
    const consultSpecialist = Boolean(params.hasSpecialist && specAns?.choice === "yes" && (specAns?.confidence ?? 0) >= 0.55);

    // Heuristic guard if Snap is in local fallback mode
    if (res.fallback) {
      return heuristicRoute(params);
    }

    return {
      scope,
      scopeConfidence: scopeAns?.confidence ?? 0.7,
      surface,
      surfaceConfidence: surfAns?.confidence ?? 0.7,
      consultSpecialist,
      specialistConfidence: specAns?.confidence ?? 0,
      fastPath: scope === "quick_tweak",
      latencyMs: res.latencyMs,
      inputTokens: res.inputTokens,
      estimatedUsd: res.estimatedUsd,
      model: res.model,
      fallback: false,
    };
  }
}

export function heuristicRoute(params: {
  instruction: string;
  hasSpecialist: boolean;
}): SnapRouteDecision {
  const low = params.instruction.toLowerCase();
  const isHud =
    /\b(tornus\s+hud|prompt\s+bar|progress\s+(donut|ring)|cost\s+pill|cache\s+pill|hide\s+the\s+cost|move\s+the\s+dock|hud\s+theme|dock\s+to\s+the\s+top)\b/i.test(
      low
    );
  const isQuick =
    params.instruction.length < 95 &&
    /\b(hide|show|remove|delete|color|faster|slower|bigger|smaller|rename|silence|stop|mute|move|top|bottom|theme)\b/i.test(
      low
    );
  const isMulti =
    params.instruction.length > 220 ||
    /\b(solar system|entire|all \d+|destructible.*and.*|redesign.*and.*|from scratch)\b/i.test(low);
  const is2B = /\b(gravity|lighting|skybox|terrain|schema|store\.ts|data model|environment\.ts)\b/i.test(low);

  const scope: RouteScope = isQuick ? "quick_tweak" : isMulti ? "multi_system" : "single_feature";
  const surface: RouteSurface = isHud ? "hud_ui" : is2B ? "systems_2b" : "content_2a";

  return {
    scope,
    scopeConfidence: 0.7,
    surface,
    surfaceConfidence: 0.7,
    consultSpecialist: false,
    specialistConfidence: 0,
    fastPath: scope === "quick_tweak",
    latencyMs: 1,
    inputTokens: 0,
    estimatedUsd: 0,
    model: "local-fallback",
    fallback: true,
  };
}
