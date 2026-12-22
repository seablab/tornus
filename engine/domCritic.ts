/**
 * Generalizable DOM & Overlay UI Layout Critic (Modes 1 & 2).
 *
 * Pure, framework-agnostic layout & accessibility verifier that runs identically in Node unit tests
 * and in Tornus's live browser HUD (`collectDomSnapshot`), catching silent UI defects that pass
 * `esbuild` + `tsc` and throw zero console errors:
 *   - `ui-text-overflow`: non-scrollable button/badge/heading clipping its own text
 *   - `ui-control-overlap`: two interactive controls overlapping in the same visual plane
 *   - `ui-offscreen-control`: interactive control placed outside the viewport with no scroll container
 *   - `ui-low-contrast`: text foreground vs. resolved opaque background below WCAG 3.0:1 threshold
 *   - `ui-modal-trap`: full-viewport pointer-blocking backdrop/modal with zero interactive dismiss/action controls
 *   - `ui-chrome-collision`: fixed overlay colliding with Tornus's reserved HUD chrome zones
 */

export interface DomRectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface RgbaColor {
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
  a: number; // 0..1
}

export type DomCriticCode =
  | "ui-text-overflow"
  | "ui-control-overlap"
  | "ui-offscreen-control"
  | "ui-low-contrast"
  | "ui-modal-trap"
  | "ui-chrome-collision";

export interface DomAuditNodeInput {
  id: string;
  tag: string;
  label?: string;
  rect: DomRectBox;
  interactive?: boolean;
  disabled?: boolean;
  position?: string;
  zIndex?: number;
  pointerEvents?: string;
  overflowX?: string;
  overflowY?: string;
  textOverflow?: string;
  hasTitleTooltip?: boolean;
  clientWidth?: number;
  scrollWidth?: number;
  clientHeight?: number;
  scrollHeight?: number;
  insideScrollableAncestor?: boolean;
  textLength?: number;
  fontSizePx?: number;
  fgColor?: RgbaColor | string | null;
  bgColor?: RgbaColor | string | null;
  interactiveDescendantCount?: number;
  modalScopeId?: string | null;
}

export interface DomCriticFinding {
  code: DomCriticCode;
  severity: "warning" | "error";
  nodeId: string;
  peerNodeId?: string;
  message: string;
}

export interface DomCriticReport {
  passed: boolean;
  checkedCount: number;
  countsByCode: Partial<Record<DomCriticCode, number>>;
  findings: DomCriticFinding[];
  warnings: string[];
}

export interface DomCriticOptions {
  /** Minimum contrast ratio before flagging `ui-low-contrast` (default 3.0). */
  minContrastRatio?: number;
  /** Minimum overlap fraction of the smaller control's area to flag `ui-control-overlap` (default 0.25). */
  minControlOverlapRatio?: number;
  /** Reserved Tornus HUD chrome rectangles (`topRightBar`, `bottomPromptDock`). */
  chromeRects?: Array<{ name: string; rect: DomRectBox }>;
  /** Maximum findings returned (default 12). */
  maxFindings?: number;
}

export function parseCssRgba(input: RgbaColor | string | null | undefined): RgbaColor | null {
  if (!input) return null;
  if (typeof input === "object") {
    if (
      Number.isFinite(input.r) &&
      Number.isFinite(input.g) &&
      Number.isFinite(input.b) &&
      Number.isFinite(input.a)
    ) {
      return {
        r: Math.max(0, Math.min(255, input.r)),
        g: Math.max(0, Math.min(255, input.g)),
        b: Math.max(0, Math.min(255, input.b)),
        a: Math.max(0, Math.min(1, input.a)),
      };
    }
    return null;
  }

  const s = input.trim().toLowerCase();
  if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
  if (hexMatch) {
    const h = hexMatch[1];
    if (h.length === 3) {
      return {
        r: parseInt(h[0] + h[0], 16),
        g: parseInt(h[1] + h[1], 16),
        b: parseInt(h[2] + h[2], 16),
        a: 1,
      };
    }
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }

  const rgbMatch = /^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.%]+))?\s*\)$/.exec(
    s
  );
  if (rgbMatch) {
    const r = Math.max(0, Math.min(255, Number(rgbMatch[1])));
    const g = Math.max(0, Math.min(255, Number(rgbMatch[2])));
    const b = Math.max(0, Math.min(255, Number(rgbMatch[3])));
    let a = 1;
    if (rgbMatch[4] !== undefined) {
      const rawA = rgbMatch[4];
      a = rawA.endsWith("%") ? Number(rawA.slice(0, -1)) / 100 : Number(rawA);
    }
    if ([r, g, b, a].every(Number.isFinite)) {
      return { r, g, b, a: Math.max(0, Math.min(1, a)) };
    }
  }
  return null;
}

function srgbChannelToLinear(c255: number): number {
  const c = Math.max(0, Math.min(255, c255)) / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(rgb: { r: number; g: number; b: number }): number {
  return (
    0.2126 * srgbChannelToLinear(rgb.r) +
    0.7152 * srgbChannelToLinear(rgb.g) +
    0.0722 * srgbChannelToLinear(rgb.b)
  );
}

/** Compute WCAG 2.1 contrast ratio (`1.0` to `21.0`) after alpha-blending `fg` over `bg`. */
export function computeContrastRatio(
  fgInput: RgbaColor | string | null | undefined,
  bgInput: RgbaColor | string | null | undefined
): number | null {
  const fg = parseCssRgba(fgInput);
  const bg = parseCssRgba(bgInput);
  if (!fg || !bg || bg.a < 0.75 || fg.a < 0.2) return null;

  const alpha = fg.a;
  const blendedFg = {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };

  const l1 = relativeLuminance(blendedFg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

function intersectionArea(a: DomRectBox, b: DomRectBox): number {
  const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return ox * oy;
}

export function auditDomLayout(
  nodes: readonly DomAuditNodeInput[],
  viewport: { width: number; height: number },
  opts?: DomCriticOptions
): DomCriticReport {
  const vw = Math.max(1, viewport.width);
  const vh = Math.max(1, viewport.height);
  const minContrast = opts?.minContrastRatio ?? 3.0;
  const minOverlapRatio = opts?.minControlOverlapRatio ?? 0.25;
  const maxFindings = Math.max(1, opts?.maxFindings ?? 12);
  const chromeRects = opts?.chromeRects ?? [];

  const findings: DomCriticFinding[] = [];
  const countsByCode: Partial<Record<DomCriticCode, number>> = {};

  const addFinding = (f: DomCriticFinding) => {
    countsByCode[f.code] = (countsByCode[f.code] ?? 0) + 1;
    if (findings.length < maxFindings) {
      findings.push(f);
    }
  };

  const interactiveControls: DomAuditNodeInput[] = [];

  for (const n of nodes) {
    if (n.rect.width < 2 || n.rect.height < 2) continue;
    const tag = n.tag.toLowerCase();
    const label = (n.label || n.id || tag).slice(0, 48);
    const effectiveTextLen = n.textLength ?? (n.label ? n.label.trim().length : 0);
    const isRootCanvas = tag === "canvas" && n.rect.width >= vw * 0.88 && n.rect.height >= vh * 0.88;

    // 1. Text overflow in non-scrollable fixed/clipped boxes
    const ox = (n.overflowX ?? "visible").toLowerCase();
    const oy = (n.overflowY ?? "visible").toLowerCase();
    const clipsX = ox === "hidden" || ox === "clip";
    const clipsY = oy === "hidden" || oy === "clip";
    const hasIntentionalEllipsis = n.textOverflow === "ellipsis" && Boolean(n.hasTitleTooltip);

    if (
      effectiveTextLen > 0 &&
      clipsX &&
      !hasIntentionalEllipsis &&
      typeof n.scrollWidth === "number" &&
      typeof n.clientWidth === "number" &&
      n.clientWidth >= 16 &&
      n.scrollWidth > n.clientWidth + 6
    ) {
      addFinding({
        code: "ui-text-overflow",
        severity: "warning",
        nodeId: n.id,
        message: `UI text overflow on "${label}" (<${tag}>): scrollWidth=${Math.round(
          n.scrollWidth
        )}px exceeds clientWidth=${Math.round(n.clientWidth)}px`,
      });
    } else if (
      effectiveTextLen > 0 &&
      clipsY &&
      typeof n.scrollHeight === "number" &&
      typeof n.clientHeight === "number" &&
      n.clientHeight >= 14 &&
      n.scrollHeight > n.clientHeight + 8
    ) {
      addFinding({
        code: "ui-text-overflow",
        severity: "warning",
        nodeId: n.id,
        message: `UI vertical text clip on "${label}" (<${tag}>): scrollHeight=${Math.round(
          n.scrollHeight
        )}px exceeds clientHeight=${Math.round(n.clientHeight)}px`,
      });
    }

    // 2. Low foreground/background text contrast
    if (effectiveTextLen >= 2 && (n.fontSizePx ?? 13) >= 9 && n.fgColor && n.bgColor) {
      const ratio = computeContrastRatio(n.fgColor, n.bgColor);
      const threshold = (n.fontSizePx ?? 13) >= 22 ? Math.min(minContrast, 2.6) : minContrast;
      if (ratio !== null && ratio < threshold) {
        addFinding({
          code: "ui-low-contrast",
          severity: "warning",
          nodeId: n.id,
          message: `Low UI text contrast on "${label}" (<${tag}>): ratio ${ratio}:1 < ${threshold}:1`,
        });
      }
    }

    // 3. Full-viewport pointer-blocking modal trap with zero escape/action controls
    const isFixedOrAbs = n.position === "fixed" || n.position === "absolute";
    const blocksPointer = (n.pointerEvents ?? "auto") !== "none";
    const isFullScreenBackdrop = n.rect.width >= vw * 0.72 && n.rect.height >= vh * 0.72;
    if (
      !isRootCanvas &&
      tag !== "canvas" &&
      isFixedOrAbs &&
      blocksPointer &&
      isFullScreenBackdrop &&
      typeof n.interactiveDescendantCount === "number" &&
      n.interactiveDescendantCount === 0 &&
      !n.interactive
    ) {
      addFinding({
        code: "ui-modal-trap",
        severity: "error",
        nodeId: n.id,
        message: `Blocking full-screen overlay "${label}" (${Math.round(n.rect.width)}x${Math.round(
          n.rect.height
        )}) captures pointer events with zero interactive close or action controls`,
      });
    }

    // 4. Chrome reservation collisions on fixed/sticky panels (excluding full-screen modal backdrops)
    if (
      !isRootCanvas &&
      !isFullScreenBackdrop &&
      (n.position === "fixed" || n.position === "sticky") &&
      blocksPointer
    ) {
      for (const c of chromeRects) {
        const area = intersectionArea(n.rect, c.rect);
        if (area >= 360) {
          addFinding({
            code: "ui-chrome-collision",
            severity: "warning",
            nodeId: n.id,
            message: `Fixed UI "${label}" overlaps Tornus ${c.name} (respect CSS --tornus-chrome-* safe-area insets)`,
          });
        }
      }
    }

    // 5. Offscreen interactive controls
    if (n.interactive && !n.disabled && blocksPointer) {
      interactiveControls.push(n);
      if (!n.insideScrollableAncestor) {
        const outRight = n.rect.right > vw + 6;
        const outBottom = n.rect.bottom > vh + 6;
        const outLeft = n.rect.left < -6;
        const outTop = n.rect.top < -6;
        if (outRight || outBottom || outLeft || outTop) {
          addFinding({
            code: "ui-offscreen-control",
            severity: "warning",
            nodeId: n.id,
            message: `Interactive control "${label}" (<${tag}>) extends outside viewport (${Math.round(
              n.rect.left
            )},${Math.round(n.rect.top)}..${Math.round(n.rect.right)},${Math.round(n.rect.bottom)} vs ${vw}x${vh})`,
          });
        }
      }
    }
  }

  // 6. Pairwise interactive control overlap in the same modal/layer scope
  for (let i = 0; i < interactiveControls.length; i++) {
    const a = interactiveControls[i];
    const areaA = Math.max(1, a.rect.width * a.rect.height);
    for (let j = i + 1; j < interactiveControls.length; j++) {
      const b = interactiveControls[j];
      if ((a.modalScopeId ?? null) !== (b.modalScopeId ?? null)) continue;
      if (Math.abs((a.zIndex ?? 0) - (b.zIndex ?? 0)) > 5) continue;

      const inter = intersectionArea(a.rect, b.rect);
      if (inter <= 16) continue;
      const minArea = Math.min(areaA, Math.max(1, b.rect.width * b.rect.height));
      const ratio = inter / minArea;
      if (ratio >= minOverlapRatio) {
        const labelA = (a.label || a.id || a.tag).slice(0, 32);
        const labelB = (b.label || b.id || b.tag).slice(0, 32);
        addFinding({
          code: "ui-control-overlap",
          severity: "warning",
          nodeId: a.id,
          peerNodeId: b.id,
          message: `Interactive controls "${labelA}" and "${labelB}" overlap by ${Math.round(ratio * 100)}%`,
        });
      }
    }
  }

  const hasError = findings.some((f) => f.severity === "error");
  return {
    passed: findings.length === 0 && !hasError,
    checkedCount: nodes.length,
    countsByCode,
    findings,
    warnings: findings.map((f) => f.message),
  };
}
