import fs from "node:fs";
import path from "node:path";
import type { TornusConfig } from "./config";
import { SavantClient, type SavantUsage } from "./savantClient";

/**
 * Safe Malleable HUD Presentation Layer.
 * Deliberately separated from the frozen recovery plane (patcher.ts / session.ts / manifest.ts):
 * users can reshape how Tornus's own HUD looks, where it sits, and what telemetry pills it displays
 * in plain English—with strict schema validation, full Undo stack, and 1-click Reset—without ever
 * risking breaking Undo, Cancel, or pre-commit verification.
 */
export interface TornusHudTheme {
  dockPosition: "bottom" | "top";
  barPosition: "top-right" | "top-left" | "bottom-right" | "bottom-dock";
  accentColor: string;
  panelBg: string;
  textColor: string;
  donutScale: number;
  showTokensPill: boolean;
  showCachePill: boolean;
  showCostPill: boolean;
  showTierButton: boolean;
  showQuickChips: boolean;
  showSnapRoutePill: boolean;
  compact: boolean;
  customCss: string;
}

export const DEFAULT_HUD_THEME: TornusHudTheme = {
  dockPosition: "bottom",
  barPosition: "top-right",
  accentColor: "#63b3ed",
  panelBg: "rgba(11, 15, 23, 0.82)",
  textColor: "#f0f4f8",
  donutScale: 1.0,
  showTokensPill: true,
  showCachePill: true,
  showCostPill: true,
  showTierButton: true,
  showQuickChips: true,
  showSnapRoutePill: true,
  compact: false,
  customCss: "",
};

const SAFE_COLOR_RE = /^(#[0-9a-fA-F]{3,8}|rgba?\([\d.,\s%]+\)|hsla?\([\d.,\s%deg]+\)|[a-zA-Z]{3,20})$/;

function sanitizeColor(val: unknown, fallback: string): string {
  if (typeof val !== "string") return fallback;
  const trimmed = val.trim();
  return SAFE_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

function sanitizeCustomCss(raw: unknown): string {
  if (typeof raw !== "string") return "";
  // Strip any script/import/url injection patterns while allowing safe visual CSS inside HUD Shadow DOM
  const cleaned = raw
    .replace(/<\/?style[^>]*>/gi, "")
    .replace(/@import[^;]*;?/gi, "")
    .replace(/expression\s*\(/gi, "")
    .replace(/url\s*\([^)]*\)/gi, "")
    .slice(0, 1800)
    .trim();
  return cleaned;
}

export function sanitizeHudTheme(patch: Partial<TornusHudTheme>, base: TornusHudTheme = DEFAULT_HUD_THEME): TornusHudTheme {
  const dockPosition = patch.dockPosition === "top" ? "top" : patch.dockPosition === "bottom" ? "bottom" : base.dockPosition;
  const barPosition =
    patch.barPosition === "top-left" ||
    patch.barPosition === "bottom-right" ||
    patch.barPosition === "bottom-dock" ||
    patch.barPosition === "top-right"
      ? patch.barPosition
      : base.barPosition;

  const rawScale = typeof patch.donutScale === "number" && Number.isFinite(patch.donutScale) ? patch.donutScale : base.donutScale;
  const donutScale = Number(Math.min(1.75, Math.max(0.7, rawScale)).toFixed(2));

  return {
    dockPosition,
    barPosition,
    accentColor: patch.accentColor !== undefined ? sanitizeColor(patch.accentColor, base.accentColor) : base.accentColor,
    panelBg: patch.panelBg !== undefined ? sanitizeColor(patch.panelBg, base.panelBg) : base.panelBg,
    textColor: patch.textColor !== undefined ? sanitizeColor(patch.textColor, base.textColor) : base.textColor,
    donutScale,
    showTokensPill: typeof patch.showTokensPill === "boolean" ? patch.showTokensPill : base.showTokensPill,
    showCachePill: typeof patch.showCachePill === "boolean" ? patch.showCachePill : base.showCachePill,
    showCostPill: typeof patch.showCostPill === "boolean" ? patch.showCostPill : base.showCostPill,
    showTierButton: typeof patch.showTierButton === "boolean" ? patch.showTierButton : base.showTierButton,
    showQuickChips: typeof patch.showQuickChips === "boolean" ? patch.showQuickChips : base.showQuickChips,
    showSnapRoutePill: typeof patch.showSnapRoutePill === "boolean" ? patch.showSnapRoutePill : base.showSnapRoutePill,
    compact: typeof patch.compact === "boolean" ? patch.compact : base.compact,
    customCss: patch.customCss !== undefined ? sanitizeCustomCss(patch.customCss) : base.customCss,
  };
}

export class HudThemeStore {
  private readonly filePath: string;
  private readonly baseTheme: TornusHudTheme;
  private current: TornusHudTheme;
  private readonly undoStack: TornusHudTheme[] = [];
  private readonly client: SavantClient;

  constructor(rootDir: string, cfg: TornusConfig, baseTheme: TornusHudTheme = DEFAULT_HUD_THEME) {
    this.filePath = path.join(path.resolve(rootDir), ".tornus-sessions", "hud-theme.json");
    this.baseTheme = { ...baseTheme };
    this.client = new SavantClient(cfg);
    this.current = this.loadFromDisk();
  }

  private loadFromDisk(): TornusHudTheme {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf-8"));
        return sanitizeHudTheme(parsed, this.baseTheme);
      }
    } catch {
      // Fall back cleanly to defaults
    }
    return { ...this.baseTheme };
  }

  private saveToDisk(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.current, null, 2) + "\n", "utf-8");
    } catch {
      // Non-fatal
    }
  }

  get(): TornusHudTheme {
    return { ...this.current };
  }

  applyPatch(patch: Partial<TornusHudTheme>): TornusHudTheme {
    this.undoStack.push({ ...this.current });
    if (this.undoStack.length > 20) this.undoStack.shift();
    this.current = sanitizeHudTheme(patch, this.current);
    this.saveToDisk();
    return this.get();
  }

  undo(): TornusHudTheme | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.current = prev;
    this.saveToDisk();
    return this.get();
  }

  reset(): TornusHudTheme {
    this.undoStack.push({ ...this.current });
    this.current = { ...this.baseTheme };
    this.saveToDisk();
    return this.get();
  }

  /**
   * Shape Tornus's own HUD in plain English via a tiny, fast Savant call (never touches the recovery plane!).
   */
  async shapeWithNaturalLanguage(
    instruction: string,
    signal?: AbortSignal
  ): Promise<{ theme: TornusHudTheme; summary: string; spokenReply: string; usage: SavantUsage; elapsedMs: number }> {
    const res = await this.client.chatStream(
      [
        {
          role: "system",
          content: [
            "You reshape Tornus's own Shadow-DOM HUD presentation theme cleanly in response to plain English.",
            "Output ONLY a valid JSON object (no markdown fences) with shape:",
            '{"summary":"<1-line change>","spoken_reply":"<1-sentence friendly confirmation>","patch":{...}}',
            "Allowed fields inside patch (include ONLY fields being changed):",
            "- dockPosition: 'bottom' | 'top'",
            "- barPosition: 'top-right' | 'top-left' | 'bottom-right' | 'bottom-dock'",
            "- accentColor: CSS hex/rgb color (e.g. '#f6ad55')",
            "- panelBg: CSS rgba/hex background (e.g. 'rgba(20, 12, 8, 0.88)')",
            "- textColor: CSS color",
            "- donutScale: number between 0.7 and 1.75 (default 1.0)",
            "- showTokensPill, showCachePill, showCostPill, showTierButton, showQuickChips, showSnapRoutePill, compact: boolean",
            "- customCss: optional safe CSS targeting .telemetry-bar, .dock, .input-row, .progress-card, .donut-wrap, .pill, .btn-sm, .send-btn",
            "Keep reasoning minimal (under 100 tokens).",
          ].join("\n"),
        },
        {
          role: "user",
          content: `CURRENT HUD THEME:\n${JSON.stringify(this.current)}\n\nUSER REQUEST:\n${instruction}`,
        },
      ],
      {
        runName: "tornus_hud_shape",
        maxTokens: 2048,
        reasoningEffort: "low",
        timeoutMs: 30_000,
        maxRetries: 2,
        signal,
      }
    );

    const raw = res.content.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();
    let parsed: { summary?: string; spoken_reply?: string; patch?: Partial<TornusHudTheme> } = {};
    try {
      parsed = JSON.parse(raw);
    } catch {
      const m = raw.match(/\{[\s\S]*\}/);
      if (m) parsed = JSON.parse(m[0]);
    }

    const patch = parsed.patch && typeof parsed.patch === "object" ? parsed.patch : {};
    const theme = this.applyPatch(patch);
    return {
      theme,
      summary: String(parsed.summary ?? "Updated Tornus HUD presentation."),
      spokenReply: String(parsed.spoken_reply ?? parsed.summary ?? "Updated the HUD."),
      usage: res.usage,
      elapsedMs: res.elapsedMs,
    };
  }
}
