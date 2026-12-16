import type { TornusConfig } from "./config";
import { SavantClient } from "./savantClient";
import { SNAP_CASCADE_CONFIDENCE_THRESHOLD, type SnapRouteDecision } from "./snapRouter";

export interface SpecStage {
  title: string;
  goal: string;
  brief: string;
}

export interface ExpandedSpec {
  expanded: boolean;
  title: string;
  brief: string;
  /** Ordered 1–3 independently runnable, additive stages for progressive live compilation. */
  stages: SpecStage[];
  elapsedMs: number;
  estimatedUsd: number;
}

const TINY_TWEAK_RE =
  /^\s*(fix|hide|show|remove|delete|rename|change|set|make\s+\w+\s+(red|blue|green|yellow|purple|white|black|bigger|smaller|faster|slower|brighter|darker)|move|stop|mute|unmute|pause|resume)\b/i;

/**
 * Pure gate deciding whether a user instruction benefits from automatic Intent-to-Spec expansion
 * and progressive staging. Triggers on concise feature or multi-system requests (e.g., "recreate
 * the Dam level from GoldenEye", "make this feel like Linear", "turn this into a portfolio terminal")
 * while staying completely out of the way for tiny tweaks, HUD themes, auto-heal turns, or
 * prompts where the user already wrote a detailed spec (>420 chars).
 */
export function shouldExpandIntent(params: {
  instruction: string;
  enabled: boolean;
  isAutoHeal?: boolean;
  snapRoute?: SnapRouteDecision | null;
}): boolean {
  if (!params.enabled || params.isAutoHeal) return false;
  const clean = params.instruction.trim();
  if (clean.length < 10 || clean.length > 1200) return false;
  const rt = params.snapRoute;
  const hudTrusted =
    rt &&
    rt.surface === "hud_ui" &&
    (rt.fallback || rt.surfaceConfidence >= SNAP_CASCADE_CONFIDENCE_THRESHOLD);
  if (hudTrusted) return false;
  const quickTweakTrusted =
    rt &&
    rt.scope === "quick_tweak" &&
    (rt.fallback || rt.scopeConfidence >= SNAP_CASCADE_CONFIDENCE_THRESHOLD);
  if (quickTweakTrusted) return false;
  if (!rt && clean.length < 70 && TINY_TWEAK_RE.test(clean)) return false;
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
        stages?: Array<{ title?: string; goal?: string; brief?: string }>;
      };
      if (obj.expand === false) {
        return { expanded: false, title: "", brief: fallbackInstruction, stages: [] };
      }

      const title = typeof obj.title === "string" ? obj.title.trim().slice(0, 80) : "";
      const rawStages = Array.isArray(obj.stages) ? obj.stages : [];
      const stages: SpecStage[] = rawStages
        .slice(0, 3)
        .map((s, idx) => ({
          title:
            typeof s?.title === "string" && s.title.trim()
              ? s.title.trim().slice(0, 64)
              : `Stage ${idx + 1}`,
          goal: typeof s?.goal === "string" ? s.goal.trim().slice(0, 120) : "",
          brief: typeof s?.brief === "string" ? s.brief.trim().slice(0, 900) : "",
        }))
        .filter((s) => s.brief.length >= 25);

      if (stages.length > 0) {
        const combinedBrief =
          (typeof obj.brief === "string" && obj.brief.trim().length >= 40
            ? obj.brief.trim().slice(0, 2000)
            : stages.map((s, i) => `Stage ${i + 1} (${s.title}): ${s.brief}`).join("\n"));
        return {
          expanded: true,
          title: title || stages[0].title || "Progressive Build Plan",
          brief: combinedBrief,
          stages,
        };
      }

      // Backward-compatible single-stage brief shape
      const brief = typeof obj.brief === "string" ? obj.brief.trim() : "";
      if (brief.length >= 60) {
        return {
          expanded: true,
          title: title || "Compiled Implementation Spec",
          brief: brief.slice(0, 2000),
          stages: [
            {
              title: title || "Core Implementation",
              goal: "Deliver the complete feature cleanly in one focused pass.",
              brief: brief.slice(0, 900),
            },
          ],
        };
      }
    } catch {
      // Fall through cleanly
    }
  }
  return { expanded: false, title: "", brief: fallbackInstruction, stages: [] };
}

/**
 * Generalizable Harness Intent-to-Spec & Progressive Staged Planner (Stage 2 of the Tornus cognitive harness).
 * Works identically across ANY software wrapped by Tornus (3D worlds, React/Vite web apps, dashboards,
 * creative tools, Python TUIs):
 * - Single-feature requests -> 1 focused stage (~60-90 words).
 * - Ambitious multi-system requests ("recreate GoldenEye Dam", "make this feel like Linear", "turn this
 *   into a live trading terminal") -> 2 or 3 ordered, independently runnable, additive stages:
 *     Stage 1: Foundation & Structure (immediately visible/usable live after hot-swap!)
 *     Stage 2: Core Interaction & Mechanics (stacks cleanly on Stage 1)
 *     Stage 3: Intelligence, Progression & Signature Polish (stacks cleanly on Stages 1+2)
 * Because each stage stays tightly scoped (~50-90 words, 3-5 deliverables), Brain A stays fast (~60-120s/stage),
 * streams playable live updates progressively, and naturally refreshes the 5-minute 99.8% KV cache clock!
 */
export class IntentExpander {
  private readonly client: SavantClient;

  constructor(cfg: TornusConfig) {
    this.client = new SavantClient(cfg);
  }

  async expand(params: {
    instruction: string;
    mode: "world" | "wrap";
    isNonBrowser?: boolean;
    manifestName?: string | null;
    scope?: SnapRouteDecision["scope"];
    scopeConfidence?: number;
    existingModules?: string[];
    liveInventory?: string;
    capabilitiesSummary?: string;
    groundingContext?: string;
    signal?: AbortSignal;
  }): Promise<ExpandedSpec> {
    const clean = params.instruction.trim();
    if (!clean) {
      return { expanded: false, title: "", brief: clean, stages: [], elapsedMs: 0, estimatedUsd: 0 };
    }

    const defaultCaps =
      params.mode === "world"
        ? "Interactive real-time 3D WebGL world (Three.js + JSM Sky/Water/Reflector/MarchingCubes, Cannon-es physics, Tone.js procedural synth/sound effects, Layer-1 CC0 Asset Bridge for real PBR materials / HDRI skies / GLTF models / open images, SubQ Snap real-time NPC decision making, custom HUD overlays & input controls)."
        : params.isNonBrowser
          ? "Live non-browser software runtime connected via Tornus HttpHostAdapter (live state snapshot, language verifier command, and state-preserving in-process hot-reload; no browser DOM or HTML canvas)."
          : "Live interactive software application (direct UI/component/logic editing, live hot-reload, state management, keyboard shortcuts, data visualization, and Tornus's zero-CORS Layer-1 Asset Bridge for real photography/media).";

    const snapScopeTrusted = (params.scopeConfidence ?? 0) >= SNAP_CASCADE_CONFIDENCE_THRESHOLD;
    const isHighConfSingle =
      snapScopeTrusted &&
      params.scope === "single_feature" &&
      clean.length <= 150;
    const stageGuidance = isHighConfSingle
      ? "This looks like a tightly scoped single-layer feature: return 1 clean stage (only use 2 if the user explicitly requested BOTH a live core engine AND a distinct control panel, slider bank, or toggleable visualization)."
      : "Match stage count strictly to real architectural dependency boundaries—never split tightly coupled core code across artificial stages, and NEVER invent an unrequested Stage 2 panel or debug overlay! Default to 1 clean stage for focused single-layer mechanics, behavioral upgrades, or additions that do not ask for new UI controls (e.g., making shapes solid, adding collisions, or adding a new behavior to an existing feature). Use 2 stages ONLY when the user explicitly requests BOTH a real interactive engine/tool AND a distinct tuning panel, sliders, presets, or toggleable visualization layer (Stage 1 = complete live core engine + rendering + direct manipulation; Stage 2 = the requested native controls and toggleable visualizations). Reserve 3 stages ONLY for true multi-subsystem overhauls (e.g., recreating a full game level or converting an app into a new genre with separate map/architecture, UI, and AI subsystems).";

    const sys = [
      "You are Tornus's universal Intent-to-Spec & Progressive Staged Planner for runtime-malleable software.",
      "Turn a concise human request into a crisp, faithful, app-agnostic progressive build plan grounded in TARGET_APP and CAPABILITIES.",
      stageGuidance,
      "Return ONLY raw JSON (no markdown fences, no commentary):",
      '{"expand":true,"title":"<3-7 word plan title>","stages":[{"title":"<2-5 word stage title>","goal":"<1 short line describing what becomes live after this stage>","brief":"<45-85 word crisp plain-English spec with concrete deliverables for THIS stage>"}]}',
      "If the request is already a tiny unambiguous tweak that needs no planning, return {\"expand\":false,\"title\":\"\",\"stages\":[]}.",
      "Rules:",
      "- Keep internal reasoning tiny (under 50 words) and emit JSON immediately.",
      "- Write ONLY in clear plain English — NEVER invent internal function names, file paths, or code syntax.",
      "- STRICT PER-STAGE BUDGET: every stage's `brief` MUST be 45–85 words and cover ONLY 3–5 concrete deliverables so the live code engine ships each stage cleanly without over-planning.",
      "- DEPENDENCY-ORDERED ENGINE-FIRST STAGING — EVERY stage MUST leave the running application real, visual, and usable on its own (NEVER plan a throwaway static illustration or CSS mockup in Stage 1 that Stage 2 has to rip out and replace!):",
      "  * Stage 1 = Working Core Engine, Foundation & Direct Interaction: build the deepest foundational bones together in ONE coherent pass—the real live simulation/solver/data engine ticking on frames, persistent object lifecycle, live viewport rendering, and direct on-surface manipulation (such as grabbing, stretching, tearing, or editing) so nothing downstream ever has to retrofit Stage 1's substrate.",
      "  * Stage 2 (ONLY when the user actually asked for tuning controls, sliders, presets, toggleable overlays, or a distinct secondary layer — NEVER invent an unrequested second control panel for a pure single-layer mechanic!) = Native Controls, Tuning & Toggleable Visualizations: cleanly layer theme-matched sliders, presets, and optional diagnostic overlays (heatmaps, legends, metrics) directly onto Stage 1's already-running engine.",
      "  * Stage 3 (ONLY for genuinely multi-subsystem worlds/overhauls) = Autonomous Intelligence, AI Cast, Progression, or Signature Finale stacking cleanly onto Stages 1–2.",
      "- EXPLICIT USER TRIGGERS & NON-DESTRUCTIVE UX: Whenever the user says 'let me turn X into Y', 'let me do X', or asks for a new mode/tool inside an existing app, ALWAYS plan a clearly labeled explicit UI trigger (a floating control panel button or toolbar toggle acting on the currently selected item) — NEVER hijack a core native app gesture with an invisible automatic side-effect. For real-time physics, live visual shaders, or continuous simulations inside an existing web app, plan a dedicated transparent 60fps overlay canvas + floating panel mounted cleanly in one place rather than hacking static document/vector shapes. DIRECT ON-OBJECT MANIPULATION: when the user asks to grab, drag, pull, or manipulate an object directly on screen, plan direct pointer grabbing anywhere on the object's surface—never restrict interaction to 2–3 isolated handle dots unless the user explicitly asked for handles.",
      ...(params.mode === "wrap" && !params.isNonBrowser
        ? [
            "- PERSISTENT OBJECT LIFECYCLE & EXPERIENTIAL CRAFT: Whenever the user says 'let me turn any X into Y', selection ONLY picks which item to convert or revert—once converted, Y MUST persist live on the canvas even after deselecting it or drawing other shapes (hiding/replacing the static original while active, never vanishing or resetting on deselect, and supporting multiple converted items). Plan domain-authentic experiential realism so the thing immediately looks and behaves like the real physical/domain object (e.g., natural scalloped drape/folds/sway from discrete anchor points rather than a stiff flat grid). Whenever an analytical or diagnostic overlay (like a strain heatmap, wireframe, or metrics view) is requested alongside a primary look, ALWAYS plan a dedicated on/off toggle switch (defaulting to the clean natural look) rather than locking the diagnostic view permanently on.",
            "- NATIVE HOST UI & HUMAN-CALIBRATED FEEL: Plan every new control panel to match the host app's native light/dark theme and dock in open space clear of existing host sidebars (like left-side property inspectors when an item is selected) and Tornus's bottom bar—never include internal stage labels in UI copy. Plan direct-manipulation controls (grabbing, dragging, stretching, tearing, live heatmaps) so they respond generously and visibly on a casual drag at default settings, with slider directions matching everyday intuition (e.g., thickness = stiffness/resistance, weight = gravity/sag, tear strength = breaking threshold).",
          ]
        : []),
      "- LIVE STATE & CONTINUITY: Inspect `LIVE_SCENE_INVENTORY` and `EXISTING_SURFACE`. Whenever the user asks to convert, restyle, or reimagine the current app or scene (e.g., layout overhaul, workflow redesign, visual paradigm shift), AUTOMATICALLY preserve and carry forward every currently active feature, widget, tool, entity, character, and signature behavior unless the user explicitly asked to remove them — the user should NEVER have to re-list what is already live on screen.",
      "- SHARED VIEWPORT / VISUAL RENDER CONTRACT: When Stage 1 creates a custom full-viewport `<canvas>`, interactive surface, or primary visual container, EVERY subsequent stage that adds visual items, controls, overlays, or entities MUST visibly render and wire them directly into that same active surface (never plan a disconnected data-only or audio-only companion stage that omits visual output).",
      "- Stay 100% faithful to the user's request; enrich concrete clarity without inventing unrelated scope creep.",
    ].join("\n");

    const scopeLine =
      snapScopeTrusted && params.scope
        ? `SNAP_SCOPE: ${params.scope} (${Math.round((params.scopeConfidence ?? 0) * 100)}% confident — Snap >=90% cascade)`
        : `SNAP_SCOPE: uncertain (Snap ${Math.round((params.scopeConfidence ?? 0) * 100)}% < 90% — escalated to Savant to judge scope & stages)`;
    const userMsg = [
      `APP_MODE: ${params.mode}`,
      `TARGET_APP: ${params.manifestName || params.mode}`,
      scopeLine,
      `CAPABILITIES: ${params.capabilitiesSummary || defaultCaps}`,
      `EXISTING_SURFACE: ${(params.existingModules ?? []).slice(0, 24).join(", ") || "(starter)"}`,
      ...(params.liveInventory ? [`LIVE_SCENE_INVENTORY (currently live on screen — preserve continuity when converting/reimagining!):\n${params.liveInventory}`] : []),
      ...(params.groundingContext ? [`GROUNDING_CONTEXT:\n${params.groundingContext}`] : []),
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
          runName: "tornus_intent_plan",
          // SubQ Savant counts reasoning tokens inside max_tokens; give ample headroom when GROUNDING_CONTEXT is present
          maxTokens: 2_800,
          reasoningEffort: "low",
          timeoutMs: 42_000,
          maxRetries: 1,
          signal: params.signal,
        }
      );
      const elapsedMs = Math.round(performance.now() - t0);
      const parsed = parseExpandedSpecJson(res.content, clean);
      if (!parsed.expanded && res.content.trim().length > 20 && !/"expand"\s*:\s*false/.test(res.content)) {
        console.warn("[Tornus IntentExpander] Failed to parse staged plan JSON (len=" + res.content.length + ")");
      }
      return {
        ...parsed,
        elapsedMs,
        estimatedUsd: res.usage.estimatedUsd,
      };
    } catch (err) {
      console.warn("[Tornus IntentExpander] Plan call error:", err instanceof Error ? err.message : String(err));
      return {
        expanded: false,
        title: "",
        brief: clean,
        stages: [],
        elapsedMs: Math.round(performance.now() - t0),
        estimatedUsd: 0,
      };
    }
  }
}
