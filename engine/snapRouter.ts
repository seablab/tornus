import type { MalleabilityTier } from "./manifest";
import type { SnapClient } from "./snapClient";

export type RouteScope = "quick_tweak" | "single_feature" | "multi_system";
export type RouteSurface = "content_2a" | "systems_2b" | "hud_ui";
export type RouteClarity = "clear" | "ambiguous";

/** Calibrated cascade confidence threshold: Snap acts directly at >= 90%, otherwise escalates cleanly to Savant. */
export const SNAP_CASCADE_CONFIDENCE_THRESHOLD = 0.9;

export interface SpecialistBankHint {
  id: string;
  label: string;
}

export interface SnapRouteDecision {
  scope: RouteScope;
  scopeConfidence: number;
  scopeConfident?: boolean;
  surface: RouteSurface;
  surfaceConfidence: number;
  surfaceConfident?: boolean;
  clarity: RouteClarity;
  clarityConfidence: number;
  clarityConfident?: boolean;
  consultSpecialist: boolean;
  targetSpecialistBankId: string | null;
  suggestedSpecialistBankId?: string | null;
  specialistConfidence: number;
  specialistConfident?: boolean;
  escalatedToSavant?: boolean;
  fastPath: boolean;
  latencyMs: number;
  inputTokens: number;
  estimatedUsd: number;
  model: string;
  fallback: boolean;
}

/**
 * Dual-Process System-1 Router powered by SubQ Snap (/v1/systemone, ~120ms, ~$0.000004/call).
 * Sits in front of SubQ Savant's 4M-token System-2 architect and multi-brain KV Cache Fabric:
 *  - Classifies request scope (quick_tweak / single_feature / multi_system -> Latency Governor)
 *  - Classifies target surface (Layer 2A Content / Layer 2B Systems / Safe Malleable HUD)
 *  - Detects underspecified/ambiguous requests (clear / ambiguous -> optional clickable clarification)
 *  - Routes to the exact Specialist Bank inside the KV Cache Fabric (none | bank_1 | bank_2 | ...)
 */
export class SnapRouter {
  constructor(private readonly snap: SnapClient) {}

  async route(params: {
    instruction: string;
    mode: "world" | "wrap";
    activeTier: MalleabilityTier;
    hasSpecialist: boolean;
    specialistLabel?: string;
    specialistBanks?: SpecialistBankHint[];
    existingModules?: string[];
  }): Promise<SnapRouteDecision> {
    const banks: SpecialistBankHint[] =
      params.specialistBanks && params.specialistBanks.length > 0
        ? params.specialistBanks
        : params.hasSpecialist
          ? [{ id: "bank_1", label: params.specialistLabel ?? "external reference corpus" }]
          : [];

    const bankDesc =
      banks.length > 0
        ? banks.map((b) => `${b.id}="${b.label}"`).join("; ")
        : "none";

    const state = [
      `APP_MODE: ${params.mode}`,
      `ACTIVE_MALLEABILITY_TIER: ${params.activeTier}`,
      `EXISTING_LAYER2_FILES: ${(params.existingModules ?? []).slice(0, 20).join(", ") || "(starter)"}`,
      `KV_CACHE_FABRIC_BANKS: ${bankDesc}`,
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
            "Building or overhauling a complex multi-part system (e.g. full RTS, racing circuit with AI rivals, action-RPG combat + inventory, solar system).",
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
      clarity: {
        instructions:
          "Is the user request specific enough to implement directly, or underspecified in gameplay, visual style, or historical era/unit details where 2-3 major choices are missing?",
        criteria: {
          clear:
            "Specific enough to implement directly with high fidelity (names concrete era/unit/attire, tweaks, mechanics, visuals, or behaviors).",
          ambiguous:
            "Short or broad genre/feature/historical/visual label missing key choices (e.g. 'make this an RPG', 'populate with Roman soldiers' without specifying era/unit/density, 'add knights', 'add a spaceship', 'make it cooler').",
        },
      },
    };

    if (banks.length === 1) {
      questions.specialist = {
        instructions:
          `Should Tornus query the attached KV Cache Fabric Specialist bank "${banks[0].label}" for deep domain facts/APIs before writing code?`,
        criteria: {
          none: "Standard edit that does not require consulting the external specialist corpus.",
          [banks[0].id]: `Requires specific APIs, specs, formulas, lore, or documentation inside "${banks[0].label}".`,
        },
      };
    } else if (banks.length > 1) {
      const bankCriteria: Record<string, string> = {
        none: "Standard edit that does not require consulting any external specialist bank.",
      };
      for (const b of banks.slice(0, 8)) {
        bankCriteria[b.id] = `Consult Specialist bank "${b.label}" for authoritative APIs, specs, docs, or domain facts.`;
      }
      questions.specialist = {
        instructions:
          "Select which KV Cache Fabric Specialist bank (if any) Tornus should consult before writing code.",
        criteria: bankCriteria,
      };
    }

    const res = await this.snap.classifyMulti({
      state,
      questions,
      runName: "tornus_snap_router",
      timeoutMs: 8_000,
    });

    if (res.fallback) {
      return heuristicRoute(params);
    }

    const scopeAns = res.answers.scope;
    const surfAns = res.answers.surface;
    const clarityAns = res.answers.clarity;
    const specAns = res.answers.specialist;

    const scope = (scopeAns?.choice as RouteScope) || "single_feature";
    const surface = (surfAns?.choice as RouteSurface) || "content_2a";
    const clarity = (clarityAns?.choice as RouteClarity) || "clear";

    const scopeConfidence = scopeAns?.confidence ?? 0.7;
    const surfaceConfidence = surfAns?.confidence ?? 0.7;
    const clarityConfidence = clarityAns?.confidence ?? 0.75;
    const specialistConfidence = specAns?.confidence ?? 0;

    const scopeConfident = scopeConfidence >= SNAP_CASCADE_CONFIDENCE_THRESHOLD;
    const surfaceConfident = surfaceConfidence >= SNAP_CASCADE_CONFIDENCE_THRESHOLD;
    const clarityConfident = clarityConfidence >= SNAP_CASCADE_CONFIDENCE_THRESHOLD;
    const specialistConfident = specialistConfidence >= SNAP_CASCADE_CONFIDENCE_THRESHOLD;

    const suggestedBank =
      banks.length > 0 && specAns?.choice && specAns.choice !== "none"
        ? specAns.choice
        : null;
    const chosenBank = suggestedBank && specialistConfident ? suggestedBank : null;

    return {
      scope,
      scopeConfidence,
      scopeConfident,
      surface,
      surfaceConfidence,
      surfaceConfident,
      clarity,
      clarityConfidence,
      clarityConfident,
      consultSpecialist: Boolean(chosenBank),
      targetSpecialistBankId: chosenBank,
      suggestedSpecialistBankId: suggestedBank,
      specialistConfidence,
      specialistConfident,
      escalatedToSavant: !scopeConfident,
      fastPath: scope === "quick_tweak" && scopeConfident,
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
  specialistBanks?: SpecialistBankHint[];
}): SnapRouteDecision {
  const clean = params.instruction.trim();
  const low = clean.toLowerCase();
  const isHud =
    /\b(tornus\s+hud|prompt\s+bar|progress\s+(donut|ring)|cost\s+pill|cache\s+pill|hide\s+the\s+cost|move\s+the\s+dock|hud\s+theme|dock\s+to\s+the\s+top)\b/i.test(
      low
    );
  const isQuick =
    clean.length < 95 &&
    /\b(hide|show|remove|delete|color|faster|slower|bigger|smaller|rename|silence|stop|mute|move|top|bottom|theme)\b/i.test(
      low
    );
  const isMulti =
    clean.length > 220 ||
    /\b(solar system|entire|all \d+|destructible.*and.*|redesign.*and.*|from scratch|real-time strategy|action-rpg|racing circuit)\b/i.test(low);
  const is2B = /\b(gravity|lighting|skybox|terrain|schema|store\.ts|data model|environment\.ts)\b/i.test(low);
  const wordCount = clean.split(/\s+/).filter(Boolean).length;
  const hasSpecificVisualDetails =
    /\b(1st|2nd|3rd|4th|century|imperial|republican|late|early|victorian|tudor|feudal|ww2|modern|futuristic|lorica|galea|segmentata|hamata|musculata|centurion|legionary|gladius|tunic|stovepipe|blazer|lincoln|golden[- ]hour|sunset|overcast|exact|wearing|armed\s+with)\b/i.test(
      low
    );
  const isBroadVisualOrHistoricalPrompt =
    wordCount <= 12 &&
    !hasSpecificVisualDetails &&
    /\b(roman\s+soldiers?|soldiers?|knights?|samurai|vikings?|guards?|warriors?|crowd|garrison|spaceship|starship|castle|fort|village|creatures?|monsters?)\b/i.test(
      low
    );
  const isAmbiguous =
    !isHud &&
    !isQuick &&
    ((wordCount <= 7 &&
      /\b(game|rpg|rts|racing|dashboard|app|better|cooler|improve|upgrade|fun|world)\b/i.test(low)) ||
      isBroadVisualOrHistoricalPrompt);

  const scope: RouteScope = isQuick ? "quick_tweak" : isMulti ? "multi_system" : "single_feature";
  const surface: RouteSurface = isHud ? "hud_ui" : is2B ? "systems_2b" : "content_2a";

  return {
    scope,
    scopeConfidence: 0.7,
    scopeConfident: false,
    surface,
    surfaceConfidence: 0.7,
    surfaceConfident: false,
    clarity: isAmbiguous ? "ambiguous" : "clear",
    clarityConfidence: isAmbiguous ? 0.8 : 0.78,
    clarityConfident: false,
    consultSpecialist: false,
    targetSpecialistBankId: null,
    specialistConfidence: 0,
    specialistConfident: false,
    escalatedToSavant: true,
    fastPath: false,
    latencyMs: 1,
    inputTokens: 0,
    estimatedUsd: 0,
    model: "local-fallback",
    fallback: true,
  };
}
