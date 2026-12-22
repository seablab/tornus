import type {
  TouchActionBinding,
  TouchControlsDiagnostic,
  TouchControlsMode,
  TouchControlsSurfacePlan,
} from "./types";

const COMMON_VERB_PRIORITY: readonly string[] = [
  "jump",
  "interact",
  "use",
  "fire",
  "shoot",
  "attack",
  "action",
  "reload",
  "crouch",
  "sprint",
];

/**
 * Pure mobile/tablet touch surface planner & diagnostic validator:
 * ranks registered `TouchActionBinding` verbs by explicit `slot (1..4)` -> common gameplay verb priority -> declaration order,
 * caps onscreen thumb chips at 4 so phone viewports stay uncluttered, and reports dropped/conflicting bindings.
 */
export function resolveTouchControls(bindings: readonly TouchActionBinding[]): TouchControlsSurfacePlan {
  const diagnostics: TouchControlsDiagnostic[] = [];
  const valid: Array<{ binding: TouchActionBinding; declOrder: number }> = [];

  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i];
    if (!b || !b.id?.trim() || !b.key?.trim() || !b.label?.trim()) {
      diagnostics.push({
        code: "invalid-binding",
        actionId: b?.id || `binding_${i}`,
        message: `Touch action binding "${b?.id || i}" is missing a non-empty id, key, or label.`,
      });
      continue;
    }
    valid.push({ binding: b, declOrder: i });
  }

  const usedExplicitSlots = new Set<number>();
  for (const item of valid) {
    const s = item.binding.slot;
    if (typeof s === "number" && s >= 1 && s <= 4) {
      const slotInt = Math.floor(s);
      if (usedExplicitSlots.has(slotInt)) {
        diagnostics.push({
          code: "duplicate-slot",
          actionId: item.binding.id,
          message: `Action "${item.binding.id}" shares explicit touch slot ${slotInt} with an earlier binding.`,
        });
      } else {
        usedExplicitSlots.add(slotInt);
      }
    }
  }

  const verbRank = (b: TouchActionBinding): number => {
    const hay = `${b.id} ${b.label}`.toLowerCase();
    for (let i = 0; i < COMMON_VERB_PRIORITY.length; i++) {
      if (hay.includes(COMMON_VERB_PRIORITY[i])) return i;
    }
    return 999;
  };

  const sorted = [...valid].sort((a, b) => {
    const sa = typeof a.binding.slot === "number" && a.binding.slot >= 1 && a.binding.slot <= 4 ? Math.floor(a.binding.slot) : 99;
    const sb = typeof b.binding.slot === "number" && b.binding.slot >= 1 && b.binding.slot <= 4 ? Math.floor(b.binding.slot) : 99;
    if (sa !== sb) return sa - sb;
    const va = verbRank(a.binding);
    const vb = verbRank(b.binding);
    if (va !== vb) return va - vb;
    return a.declOrder - b.declOrder;
  });

  const kept = sorted.slice(0, 4);
  const dropped = sorted.slice(4);
  const droppedActions: string[] = [];

  for (const d of dropped) {
    droppedActions.push(d.binding.id);
    diagnostics.push({
      code: "capped-action-dropped",
      actionId: d.binding.id,
      message: `Touch chip "${d.binding.label}" (${d.binding.id}) was dropped because mobile touch surfaces cap at 4 action buttons.`,
    });
  }

  const chips = kept.map((item, idx) => ({
    id: item.binding.id,
    key: item.binding.key,
    label: item.binding.label.trim().slice(0, 14),
    slot: idx + 1,
    primary: idx === 0,
  }));

  return {
    moveStick: true,
    dragLook: true,
    chips,
    droppedActions,
    diagnostics,
  };
}

export interface TouchOverlayCallbacks {
  setVirtualKey(code: string, down: boolean): void;
  addLookDelta(dxPx: number, dyPx: number): void;
  triggerAction(actionId: string, keyCode: string): void;
}

/**
 * Self-contained browser mobile/tablet touch-controls overlay:
 * renders a floating bottom-left virtual analog thumbstick (`KeyW/A/S/D` + `ShiftLeft` outer sprint ring),
 * right-zone drag-look, and up to 4 ergonomic action chips clear of `var(--tornus-chrome-bottom-inset)`.
 */
export class TouchControlsOverlay {
  private mode: TouchControlsMode = "auto";
  private rootEl: HTMLElement | null = null;
  private chipsWrapEl: HTMLElement | null = null;
  private stickRingEl: HTMLElement | null = null;
  private stickThumbEl: HTMLElement | null = null;
  private activePlan: TouchControlsSurfacePlan = resolveTouchControls([]);
  private readonly heldKeys = new Set<string>();

  constructor(
    private readonly hostParent: HTMLElement,
    private readonly callbacks: TouchOverlayCallbacks
  ) {}

  private shouldShow(): boolean {
    if (this.mode === "on") return true;
    if (this.mode === "off") return false;
    if (typeof window === "undefined") return false;
    const coarse = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    const hasTouch = typeof navigator !== "undefined" && navigator.maxTouchPoints > 0 && window.innerWidth <= 1024;
    return coarse || hasTouch;
  }

  setMode(mode: TouchControlsMode): void {
    this.mode = mode;
    this.syncDom();
  }

  getMode(): TouchControlsMode {
    return this.mode;
  }

  getPlan(): TouchControlsSurfacePlan {
    return this.activePlan;
  }

  updateBindings(bindings: readonly TouchActionBinding[]): TouchControlsSurfacePlan {
    this.activePlan = resolveTouchControls(bindings);
    this.syncDom();
    return this.activePlan;
  }

  private setKey(code: string, down: boolean): void {
    const has = this.heldKeys.has(code);
    if (down && !has) {
      this.heldKeys.add(code);
      this.callbacks.setVirtualKey(code, true);
    } else if (!down && has) {
      this.heldKeys.delete(code);
      this.callbacks.setVirtualKey(code, false);
    }
  }

  private releaseStickKeys(): void {
    for (const k of ["KeyW", "KeyS", "KeyA", "KeyD", "ShiftLeft"]) {
      this.setKey(k, false);
    }
  }

  private ensureDom(): void {
    if (this.rootEl || typeof document === "undefined") return;
    const root = document.createElement("div");
    root.id = "tornus-touch-controls";
    root.style.cssText =
      "position:fixed;inset:0;z-index:24;pointer-events:none;user-select:none;-webkit-user-select:none;touch-action:none;";

    // Left virtual thumbstick zone (clears both Tornus bottom prompt bar and Mode 1's bottom-left controls pill)
    const leftZone = document.createElement("div");
    leftZone.style.cssText =
      "position:absolute;left:16px;bottom:calc(max(46px, var(--tornus-chrome-bottom-inset, 96px)) + 12px);width:136px;height:136px;pointer-events:auto;touch-action:none;";

    const ring = document.createElement("div");
    ring.style.cssText =
      "position:absolute;inset:12px;border-radius:50%;background:rgba(13,17,23,0.48);border:2px solid rgba(226,241,255,0.34);backdrop-filter:blur(8px);display:flex;align-items:center;justify-content:center;";
    const thumb = document.createElement("div");
    thumb.style.cssText =
      "width:46px;height:46px;border-radius:50%;background:rgba(99,179,237,0.72);border:1.5px solid rgba(255,255,255,0.78);box-shadow:0 4px 14px rgba(0,0,0,0.35);transform:translate3d(0,0,0);";
    ring.appendChild(thumb);
    leftZone.appendChild(ring);

    let stickPointerId: number | null = null;
    let centerX = 0;
    let centerY = 0;
    const maxRadius = 42;

    const updateStick = (clientX: number, clientY: number) => {
      const dx = clientX - centerX;
      const dy = clientY - centerY;
      const dist = Math.hypot(dx, dy);
      const clamped = Math.min(maxRadius, dist);
      const angle = Math.atan2(dy, dx);
      const ox = dist > 1 ? Math.cos(angle) * clamped : 0;
      const oy = dist > 1 ? Math.sin(angle) * clamped : 0;
      thumb.style.transform = `translate3d(${ox.toFixed(1)}px, ${oy.toFixed(1)}px, 0)`;

      const nx = ox / maxRadius;
      const ny = oy / maxRadius;
      this.setKey("KeyW", ny < -0.28);
      this.setKey("KeyS", ny > 0.28);
      this.setKey("KeyA", nx < -0.28);
      this.setKey("KeyD", nx > 0.28);
      this.setKey("ShiftLeft", dist > maxRadius * 0.86);
    };

    leftZone.addEventListener("pointerdown", (e) => {
      if (stickPointerId !== null) return;
      stickPointerId = e.pointerId;
      leftZone.setPointerCapture?.(e.pointerId);
      const rect = ring.getBoundingClientRect();
      centerX = rect.left + rect.width * 0.5;
      centerY = rect.top + rect.height * 0.5;
      updateStick(e.clientX, e.clientY);
      e.stopPropagation();
    });
    leftZone.addEventListener("pointermove", (e) => {
      if (e.pointerId !== stickPointerId) return;
      updateStick(e.clientX, e.clientY);
      e.stopPropagation();
    });
    const endStick = (e: PointerEvent) => {
      if (e.pointerId !== stickPointerId) return;
      stickPointerId = null;
      thumb.style.transform = "translate3d(0,0,0)";
      this.releaseStickKeys();
    };
    leftZone.addEventListener("pointerup", endStick);
    leftZone.addEventListener("pointercancel", endStick);

    // Right action-chip cluster
    const chipsWrap = document.createElement("div");
    chipsWrap.style.cssText =
      "position:absolute;right:18px;bottom:calc(var(--tornus-chrome-bottom-inset, 96px) + 14px);display:flex;flex-wrap:wrap-reverse;justify-content:flex-end;align-items:center;gap:10px;max-width:186px;pointer-events:auto;";

    root.append(leftZone, chipsWrap);
    this.hostParent.appendChild(root);
    this.rootEl = root;
    this.chipsWrapEl = chipsWrap;
    this.stickRingEl = ring;
    this.stickThumbEl = thumb;
  }

  private syncDom(): void {
    if (!this.shouldShow()) {
      if (this.rootEl) this.rootEl.style.display = "none";
      this.releaseStickKeys();
      return;
    }
    this.ensureDom();
    if (!this.rootEl || !this.chipsWrapEl) return;
    this.rootEl.style.display = "block";
    this.chipsWrapEl.replaceChildren();

    for (const chip of this.activePlan.chips) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.touchAction = chip.id;
      btn.textContent = chip.label;
      const dim = chip.primary ? 60 : 50;
      btn.style.cssText = `min-width:${dim}px;height:${dim}px;padding:0 12px;border-radius:999px;border:2px solid rgba(99,179,237,0.68);background:${
        chip.primary ? "rgba(43,108,176,0.78)" : "rgba(13,17,23,0.68)"
      };color:#f0f8ff;font-size:11px;font-weight:700;letter-spacing:0.03em;backdrop-filter:blur(8px);box-shadow:0 6px 18px rgba(0,0,0,0.35);cursor:pointer;touch-action:manipulation;`;

      btn.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
        btn.style.transform = "scale(0.94)";
        this.setKey(chip.key, true);
        this.callbacks.triggerAction(chip.id, chip.key);
      });
      const up = () => {
        btn.style.transform = "";
        this.setKey(chip.key, false);
      };
      btn.addEventListener("pointerup", up);
      btn.addEventListener("pointercancel", up);
      btn.addEventListener("pointerleave", up);
      this.chipsWrapEl.appendChild(btn);
    }
  }

  dispose(): void {
    this.releaseStickKeys();
    this.rootEl?.remove();
    this.rootEl = null;
    this.chipsWrapEl = null;
    this.stickRingEl = null;
    this.stickThumbEl = null;
  }
}
