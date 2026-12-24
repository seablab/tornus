/**
 * Self-contained browser HUD script injected via Vite transformIndexHtml into BOTH
 * World Mode and Mode 2 (`tornus wrap <any-vite-app>`). Zero framework dependencies,
 * isolated inside a Shadow DOM root so it never collides with target app CSS!
 */
export function buildHudScript(mode: "world" | "wrap"): string {
  const quickPrompts =
    mode === "world"
      ? [
          "Switch to golden-hour sunset lighting using Three.js Sky shader and plant three swaying pine trees in front of me with soft shadows",
          "Place a spaceship with a cockpit on the ground near me so I can get in, fly into space, and warp across a full scale solar system with Earth under the courtyard",
          "Spawn Abraham Lincoln and a witty stand-up comedian in the courtyard, fetch Lincoln's real history via fetchKnowledge, wire their behavior through SubQ Snap, and give me a voice-synced chat box to talk to both of them",
          "Make the courtyard pillars destructible with real Cannon-es physics and give me an FPS energy-orb launcher (press F for crosshair) that blasts pillars apart and triggers Lincoln and the comedian to react via SubQ Snap",
        ]
      : [
          "Add a live command palette (Cmd+K) for quick actions and navigation",
          "Add an interactive Presentation / Focus mode with keyboard stepping",
          "Add subtle Web Audio feedback and a live status widget in the workspace",
        ];

  return `
(() => {
  if (window.__TORNUS_HUD_MOUNTED__) return;
  window.__TORNUS_HUD_MOUNTED__ = true;

  const MODE = ${JSON.stringify(mode)};
  const QUICK_PROMPTS = ${JSON.stringify(quickPrompts)};

  const host = document.createElement("div");
  host.id = "tornus-hud-host";
  host.style.position = "fixed";
  host.style.inset = "0";
  host.style.pointerEvents = "none";
  host.style.zIndex = "2147483000";
  document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: "open" });

  // Universal Shadow-DOM Keyboard & Clipboard Isolation:
  // Host web apps (Excalidraw, CAD/design tools, 3D editors) attach bubble-phase document/window keydown
  // listeners whose isInputLike(ev.target) checks fail across Shadow DOM boundaries because ev.target
  // retargets to host (a <div>). Stopping bubble propagation on shadow and host keeps 100% of typing,
  // Backspace, Space, paste, and single-letter shortcuts inside Tornus HUD inputs without ever firing host hotkeys.
  const ISOLATED_EVENTS = ["keydown", "keyup", "keypress", "beforeinput", "input", "paste", "copy", "cut"];
  for (const evtName of ISOLATED_EVENTS) {
    shadow.addEventListener(evtName, (ev) => ev.stopPropagation(), false);
    host.addEventListener(evtName, (ev) => ev.stopPropagation(), false);
  }

  shadow.innerHTML = \`
    <style>
      :host {
        font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
        color: #f0f4f8;
      }
      * { box-sizing: border-box; }
      .interactive { pointer-events: auto; }

      /* Top-right telemetry bar */
      .telemetry-bar {
        position: fixed;
        top: 14px;
        right: 14px;
        max-width: calc(100vw - 28px);
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        align-items: center;
        gap: 6px;
        background: rgba(11, 15, 23, 0.84);
        backdrop-filter: blur(16px);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 14px;
        padding: 6px 10px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
        font-size: 12px;
      }
      .brand-dot {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        background: #f6ad55;
        box-shadow: 0 0 10px rgba(246, 173, 85, 0.8);
      }
      .brand-dot.primed {
        background: #48bb78;
        box-shadow: 0 0 10px rgba(72, 187, 120, 0.85);
      }
      .pill {
        padding: 3px 8px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        color: #e2e8f0;
        white-space: nowrap;
      }
      .pill.green {
        background: rgba(72, 187, 120, 0.18);
        color: #9ae6b4;
        border: 1px solid rgba(72, 187, 120, 0.35);
      }
      .pill.amber {
        background: rgba(246, 173, 85, 0.16);
        color: #fbd38d;
        border: 1px solid rgba(246, 173, 85, 0.35);
      }
      .btn-sm {
        background: rgba(255, 255, 255, 0.09);
        border: 1px solid rgba(255, 255, 255, 0.16);
        color: #f7fafc;
        border-radius: 8px;
        padding: 4px 9px;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .btn-sm:hover:not(:disabled) {
        background: rgba(99, 179, 237, 0.25);
        border-color: rgba(99, 179, 237, 0.55);
      }
      .btn-sm:disabled {
        opacity: 0.4;
        cursor: not-allowed;
      }

      /* Expandable Drawer (Layers + History + Diffs) */
      .drawer {
        position: fixed;
        top: 66px;
        right: 16px;
        width: 390px;
        max-height: calc(100vh - 210px);
        overflow-y: auto;
        background: rgba(11, 15, 23, 0.90);
        backdrop-filter: blur(18px);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 16px;
        padding: 14px;
        box-shadow: 0 20px 48px rgba(0, 0, 0, 0.45);
        display: none;
        flex-direction: column;
        gap: 12px;
        font-size: 12px;
      }
      .drawer.open { display: flex; }
      .drawer h3 {
        margin: 0 0 6px 0;
        font-size: 11px;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: #90cdf4;
      }
      .layer-card {
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.09);
        border-radius: 10px;
        padding: 9px 11px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .layer-row {
        display: flex;
        justify-content: space-between;
        gap: 8px;
        font-size: 11px;
      }
      .mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      .muted { color: rgba(226, 232, 240, 0.65); }
      .history-item {
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.09);
        border-radius: 10px;
        padding: 9px 10px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .history-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        font-size: 10.5px;
        color: #9ae6b4;
      }

      /* Active Mutation Radial Progress Donut Card */
      .progress-card {
        position: fixed;
        bottom: 108px;
        left: 50%;
        transform: translateX(-50%);
        width: min(680px, calc(100vw - 32px));
        background: rgba(11, 15, 23, 0.88);
        backdrop-filter: blur(18px);
        border: 1px solid rgba(99, 179, 237, 0.35);
        border-radius: 16px;
        padding: 12px 16px;
        box-shadow: 0 18px 44px rgba(0, 0, 0, 0.5);
        display: none;
        align-items: center;
        gap: 14px;
      }
      .progress-card.active { display: flex; }
      .donut-wrap {
        position: relative;
        width: 58px;
        height: 58px;
        flex-shrink: 0;
      }
      .donut-wrap svg {
        transform: rotate(-90deg);
        width: 58px;
        height: 58px;
      }
      @keyframes tornusDonutOrbit {
        from { transform: rotate(-90deg); }
        to { transform: rotate(270deg); }
      }
      .donut-wrap svg.orbiting {
        animation: tornusDonutOrbit 1.35s linear infinite;
      }
      .donut-bg {
        fill: none;
        stroke: rgba(255, 255, 255, 0.12);
        stroke-width: 5.5;
      }
      .donut-fg {
        fill: none;
        stroke: #63b3ed;
        stroke-width: 5.5;
        stroke-linecap: round;
        transition: stroke-dashoffset 0.18s linear, stroke 0.25s ease;
      }
      .donut-fg.orbit {
        stroke-dasharray: 46 164 !important;
        stroke-dashoffset: 0 !important;
        transition: stroke 0.25s ease;
      }
      .donut-fg.done { stroke: #48bb78; }
      .donut-fg.warn { stroke: #f6ad55; }
      .donut-fg.err { stroke: #fc8181; }
      .phase-trail {
        display: none;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 1px;
        font-size: 10.5px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        color: rgba(203, 213, 225, 0.45);
      }
      .phase-trail.visible { display: flex; }
      .phase-step { display: inline-flex; align-items: center; gap: 3px; }
      .phase-step.active { color: #90cdf4; font-weight: 600; }
      .phase-step.done { color: #68d391; }
      .phase-step.err { color: #fc8181; font-weight: 600; }
      .phase-sep { opacity: 0.35; }
      .donut-center {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        font-weight: 600;
        color: #e2e8f0;
      }
      .progress-body {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .progress-title {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        font-size: 12.5px;
        font-weight: 600;
        color: #ffffff;
      }
      .thought-stream {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        line-height: 1.4;
        color: rgba(190, 227, 248, 0.86);
        white-space: pre-wrap;
        word-break: break-word;
        max-height: 76px;
        overflow-y: auto;
      }
      .stage-strip {
        display: none;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 2px;
      }
      .stage-strip.visible { display: flex; }
      .stage-pill {
        font-size: 10.5px;
        padding: 2px 8px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.14);
        color: rgba(240, 244, 248, 0.68);
        white-space: nowrap;
      }
      .stage-pill.active {
        background: rgba(99, 179, 237, 0.2);
        border-color: rgba(99, 179, 237, 0.65);
        color: #bfe3ff;
        font-weight: 600;
      }
      .stage-pill.done {
        background: rgba(72, 187, 120, 0.18);
        border-color: rgba(72, 187, 120, 0.55);
        color: #9ae6b4;
      }

      /* Smart Clarify Card (shown when Snap flags an underspecified prompt) */
      .clarify-card {
        position: fixed;
        bottom: 112px;
        left: 50%;
        transform: translateX(-50%);
        width: min(720px, calc(100vw - 32px));
        background: rgba(11, 15, 23, 0.94);
        backdrop-filter: blur(18px);
        border: 1px solid rgba(167, 139, 250, 0.5);
        border-radius: 16px;
        padding: 13px 16px;
        box-shadow: 0 20px 48px rgba(0, 0, 0, 0.55);
        display: none;
        flex-direction: column;
        gap: 10px;
      }
      .clarify-card.open { display: flex; }
      .clarify-opts {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
        gap: 8px;
      }
      .clarify-opt {
        text-align: left;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(167, 139, 250, 0.35);
        border-radius: 11px;
        padding: 9px 11px;
        color: #f0f4f8;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        gap: 3px;
        transition: all 0.15s ease;
      }
      .clarify-opt:hover {
        background: rgba(139, 92, 246, 0.22);
        border-color: rgba(196, 181, 253, 0.75);
      }

      /* Runtime error toast */
      .err-toast {
        position: fixed;
        top: 66px;
        left: 50%;
        transform: translateX(-50%);
        background: rgba(120, 24, 34, 0.92);
        border: 1px solid rgba(252, 129, 129, 0.6);
        border-radius: 12px;
        padding: 9px 14px;
        font-size: 12px;
        display: none;
        align-items: center;
        gap: 10px;
        max-width: 580px;
      }
      .err-toast.show { display: flex; }

      /* Bottom-center Floating Voice & Command Dock */
      .dock {
        position: fixed;
        bottom: 18px;
        left: 50%;
        transform: translateX(-50%);
        width: min(820px, calc(100vw - 28px));
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .chips {
        display: flex;
        gap: 6px;
        overflow-x: auto;
        padding-bottom: 2px;
        scrollbar-width: none;
      }
      .chips::-webkit-scrollbar { display: none; }
      .chip {
        flex-shrink: 0;
        background: rgba(11, 15, 23, 0.72);
        backdrop-filter: blur(10px);
        border: 1px solid rgba(255, 255, 255, 0.14);
        color: rgba(240, 244, 248, 0.85);
        border-radius: 999px;
        padding: 5px 11px;
        font-size: 11px;
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .chip:hover {
        background: rgba(99, 179, 237, 0.24);
        border-color: rgba(99, 179, 237, 0.55);
        color: #ffffff;
      }
      .input-row {
        display: flex;
        align-items: flex-end;
        gap: 8px;
        background: rgba(11, 15, 23, 0.86);
        backdrop-filter: blur(18px);
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 16px;
        padding: 8px 10px;
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.48);
      }
      .mic-btn {
        width: 38px;
        height: 38px;
        border-radius: 11px;
        border: 1px solid rgba(255, 255, 255, 0.18);
        background: rgba(255, 255, 255, 0.08);
        color: #ffffff;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
        transition: all 0.15s ease;
      }
      .mic-btn:hover { background: rgba(99, 179, 237, 0.25); }
      .mic-btn.listening {
        background: rgba(229, 62, 62, 0.85);
        border-color: #feb2b2;
        box-shadow: 0 0 0 6px rgba(229, 62, 62, 0.28);
      }
      .mic-btn-sm {
        width: 28px;
        height: 28px;
        border-radius: 7px;
      }
      .mic-btn-sm.listening {
        box-shadow: 0 0 0 4px rgba(229, 62, 62, 0.32);
      }
      .mic-field-row {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
      }
      .mic-field-row > input,
      .mic-field-row > textarea {
        flex: 1;
        min-width: 0;
      }
      .chat-input-row {
        display: flex;
        align-items: center;
        gap: 6px;
        padding-top: 6px;
        border-top: 1px solid rgba(255, 255, 255, 0.09);
      }
      .chat-input-row > input {
        flex: 1;
        min-width: 0;
      }
      .prompt-input {
        flex: 1;
        background: transparent;
        border: none;
        outline: none;
        color: #ffffff;
        font-family: inherit;
        font-size: 14px;
        line-height: 1.45;
        padding: 7px 4px;
        min-height: 36px;
        max-height: 180px;
        resize: none;
        overflow-y: auto;
        white-space: pre-wrap;
        word-break: break-word;
        box-sizing: border-box;
      }
      .prompt-input::placeholder {
        color: rgba(226, 232, 240, 0.5);
      }
      .send-btn {
        background: linear-gradient(135deg, #4299e1, #3182ce);
        border: none;
        color: #ffffff;
        border-radius: 11px;
        min-width: 36px;
        height: 36px;
        padding: 0 11px;
        font-size: 15px;
        font-weight: 700;
        cursor: pointer;
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: filter 0.15s ease;
      }
      .send-btn:hover:not(:disabled) { filter: brightness(1.12); }
      .send-btn:disabled { opacity: 0.45; cursor: not-allowed; }
      .send-btn.discuss-mode {
        background: linear-gradient(135deg, #805ad5, #6b46c1);
      }
      .mode-btn {
        background: rgba(255, 255, 255, 0.08);
        border: 1px solid rgba(255, 255, 255, 0.18);
        color: #e2e8f0;
        border-radius: 10px;
        padding: 7px 10px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        flex-shrink: 0;
        transition: all 0.15s ease;
        white-space: nowrap;
      }
      .mode-btn:hover { background: rgba(255, 255, 255, 0.15); }
      .mode-btn.discuss {
        background: rgba(139, 92, 246, 0.28);
        border-color: rgba(167, 139, 250, 0.65);
        color: #e9d8fd;
      }
      .clear-input-btn {
        display: none;
        width: 24px;
        height: 24px;
        border-radius: 999px;
        border: none;
        background: rgba(255, 255, 255, 0.12);
        color: rgba(226, 232, 240, 0.85);
        font-size: 14px;
        line-height: 1;
        cursor: pointer;
        flex-shrink: 0;
        align-items: center;
        justify-content: center;
      }
      .clear-input-btn.show { display: inline-flex; }
      .clear-input-btn:hover { background: rgba(255, 255, 255, 0.24); color: #fff; }
      .chat-card, .plan-card {
        position: fixed;
        bottom: ${mode === "wrap" ? "142px" : "126px"};
        left: 50%;
        transform: translateX(-50%);
        width: min(740px, calc(100vw - 32px));
        max-height: 48vh;
        display: none;
        flex-direction: column;
        gap: 10px;
        background: rgba(11, 15, 23, 0.94);
        backdrop-filter: blur(22px);
        border: 1px solid rgba(167, 139, 250, 0.42);
        border-radius: 16px;
        padding: 12px 14px;
        box-shadow: 0 20px 56px rgba(0, 0, 0, 0.65);
        overflow: hidden;
        z-index: 2147483008;
      }
      .plan-card {
        border-color: rgba(99, 179, 237, 0.5);
        max-height: min(68vh, calc(100vh - 205px));
      }
      .chat-card.open, .plan-card.open { display: flex; }
      .card-hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-bottom: 6px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.09);
      }
      .chat-messages {
        display: flex;
        flex-direction: column;
        gap: 10px;
        overflow-y: auto;
        padding-right: 4px;
        flex: 1;
        min-height: 60px;
      }
      .chat-msg {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 9px 11px;
        border-radius: 11px;
        font-size: 12.5px;
        line-height: 1.48;
      }
      .chat-msg.user {
        align-self: flex-end;
        max-width: 86%;
        background: rgba(66, 153, 225, 0.22);
        border: 1px solid rgba(99, 179, 237, 0.35);
        color: #ebf8ff;
      }
      .chat-msg.assistant {
        align-self: flex-start;
        width: 100%;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: #edf2f7;
      }
      .chat-text {
        white-space: pre-wrap;
        word-break: break-word;
      }
      .chat-meta {
        font-size: 10.5px;
        color: rgba(160, 174, 192, 0.85);
      }
      .chat-choices {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 2px;
      }
      .chat-choice-btn {
        background: rgba(139, 92, 246, 0.18);
        border: 1px solid rgba(167, 139, 250, 0.45);
        color: #e9d8fd;
        border-radius: 999px;
        padding: 4px 10px;
        font-size: 11.5px;
        cursor: pointer;
        text-align: left;
      }
      .chat-choice-btn:hover { background: rgba(139, 92, 246, 0.35); color: #fff; }
      .chat-build-btn {
        align-self: flex-start;
        background: linear-gradient(135deg, #38a169, #2f855a);
        border: none;
        color: #fff;
        border-radius: 9px;
        padding: 6px 12px;
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        margin-top: 2px;
      }
      .chat-build-btn:hover { filter: brightness(1.12); }
      .asset-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
        gap: 6px;
        margin-top: 4px;
      }
      .asset-card {
        display: flex;
        flex-direction: column;
        gap: 4px;
        background: rgba(15, 23, 42, 0.85);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 8px;
        padding: 5px;
        cursor: pointer;
        text-align: left;
        color: #e2e8f0;
      }
      .asset-card:hover { border-color: rgba(99, 179, 237, 0.7); }
      .asset-card img {
        width: 100%;
        height: 62px;
        object-fit: cover;
        border-radius: 5px;
        background: rgba(255, 255, 255, 0.06);
      }
      .plan-stages-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
        overflow-y: auto;
        padding-right: 4px;
        flex: 1;
      }
      .plan-stage-row {
        display: flex;
        flex-direction: column;
        gap: 5px;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.11);
        border-radius: 10px;
        padding: 8px 10px;
      }
      .plan-stage-hdr {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .plan-grounding {
        display: none;
        flex-direction: column;
        gap: 6px;
        background: rgba(56, 189, 248, 0.07);
        border: 1px solid rgba(56, 189, 248, 0.28);
        border-radius: 10px;
        padding: 8px 10px;
        font-size: 11px;
      }
      .plan-grounding.visible { display: flex; }
      .grounding-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        align-items: center;
      }
      .grounding-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 8px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.72);
        border: 1px solid rgba(125, 211, 252, 0.35);
        color: #e0f2fe;
        font-size: 10.5px;
        max-width: 260px;
      }
      .grounding-chip-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-width: 0;
      }
      .grounding-chip img {
        width: 18px;
        height: 18px;
        border-radius: 4px;
        object-fit: cover;
        flex-shrink: 0;
      }
      .plan-input, .plan-textarea {
        width: 100%;
        background: rgba(0, 0, 0, 0.35);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 7px;
        color: #f7fafc;
        font-family: inherit;
        font-size: 12px;
        padding: 5px 8px;
        outline: none;
      }
      .plan-input:focus, .plan-textarea:focus {
        border-color: rgba(99, 179, 237, 0.7);
      }
      .plan-textarea {
        resize: vertical;
        min-height: 56px;
        line-height: 1.4;
      }
      .plan-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        padding-top: 6px;
        border-top: 1px solid rgba(255, 255, 255, 0.09);
      }

      /* Staged Prefix Fusion (SPxF) button & multi-bank loading donuts */
      .spxf-btn {
        font-weight: 700;
        letter-spacing: 0.03em;
        border-color: rgba(125, 211, 252, 0.35);
        color: #bae6fd;
        transition: all 0.2s ease;
      }
      .spxf-btn:hover {
        border-color: rgba(56, 189, 248, 0.78);
        background: rgba(56, 189, 248, 0.16);
        color: #fff;
      }
      .spxf-btn.active {
        background: linear-gradient(135deg, rgba(14, 165, 233, 0.28), rgba(139, 92, 246, 0.34));
        border-color: rgba(56, 189, 248, 0.85);
        color: #f0f9ff;
        box-shadow: 0 0 14px rgba(56, 189, 248, 0.32);
      }
      .spxf-btn.priming {
        animation: spxfBtnPulse 1.6s ease-in-out infinite;
      }
      @keyframes spxfBtnPulse {
        0%, 100% { box-shadow: 0 0 10px rgba(56, 189, 248, 0.28); }
        50% { box-shadow: 0 0 20px rgba(167, 139, 250, 0.65); }
      }
      .pill.tokens-climb {
        background: rgba(16, 185, 129, 0.24) !important;
        color: #a7f3d0 !important;
        box-shadow: 0 0 14px rgba(52, 211, 153, 0.4);
        transition: all 0.35s ease;
      }
      .pill.spxf-hot {
        background: linear-gradient(135deg, rgba(14, 165, 233, 0.22), rgba(16, 185, 129, 0.22));
        border: 1px solid rgba(56, 189, 248, 0.45);
        color: #e0f2fe;
        font-weight: 600;
      }
      .spxf-card {
        position: fixed;
        top: 66px;
        right: 16px;
        width: min(868px, calc(100vw - 28px));
        background: rgba(11, 15, 23, 0.94);
        backdrop-filter: blur(20px);
        border: 1px solid rgba(56, 189, 248, 0.42);
        border-radius: 16px;
        padding: 12px 14px;
        box-shadow: 0 20px 52px rgba(0, 0, 0, 0.58);
        display: none;
        flex-direction: column;
        gap: 10px;
        z-index: 2147483002;
      }
      .spxf-card.open { display: flex; }
      .spxf-donuts {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        justify-content: center;
      }
      .spxf-bank {
        width: 112px;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 12px;
        padding: 8px 6px 7px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 5px;
        text-align: center;
        transition: border-color 0.28s ease, background 0.28s ease;
        animation: spxfPopIn 0.28s cubic-bezier(0.22, 1, 0.36, 1) both;
      }
      .spxf-bank.warm {
        border-color: rgba(72, 187, 120, 0.48);
        background: rgba(72, 187, 120, 0.07);
      }
      .spxf-bank.priming {
        border-color: rgba(56, 189, 248, 0.6);
        background: rgba(56, 189, 248, 0.09);
      }
      .spxf-bank.consulting {
        border-color: rgba(167, 139, 250, 0.85);
        background: linear-gradient(135deg, rgba(139, 92, 246, 0.18), rgba(56, 189, 248, 0.14));
        box-shadow: 0 0 18px rgba(139, 92, 246, 0.36);
      }
      .spxf-bank.pacing {
        border-color: rgba(246, 173, 85, 0.52);
        background: rgba(246, 173, 85, 0.07);
      }
      .spxf-bank.error {
        border-color: rgba(252, 129, 129, 0.55);
        background: rgba(229, 62, 62, 0.09);
      }
      .spxf-card.stacked-above-progress:not([data-dragged="1"]) {
        bottom: 266px !important;
      }
      .drag-handle {
        cursor: grab;
        user-select: none;
        touch-action: none;
      }
      .drag-handle.dragging {
        cursor: grabbing !important;
      }
      .pill.clickable {
        cursor: pointer;
      }
      .pill.clickable:hover {
        filter: brightness(1.15);
      }
      @keyframes spxfPopIn {
        from { opacity: 0; transform: scale(0.84) translateY(8px); }
        to { opacity: 1; transform: scale(1) translateY(0); }
      }
      .spxf-ring-wrap {
        position: relative;
        width: 54px;
        height: 54px;
      }
      .spxf-ring-wrap svg {
        width: 54px;
        height: 54px;
        transform: rotate(-90deg);
      }
      .spxf-ring-wrap.spinning svg {
        animation: spxfSpin 1.15s linear infinite;
      }
      @keyframes spxfSpin {
        from { transform: rotate(-90deg); }
        to { transform: rotate(270deg); }
      }
      .spxf-ring-bg {
        fill: none;
        stroke: rgba(255, 255, 255, 0.11);
        stroke-width: 4.5;
      }
      .spxf-ring-fg {
        fill: none;
        stroke: #38bdf8;
        stroke-width: 4.5;
        stroke-linecap: round;
        transition: stroke-dashoffset 0.3s ease, stroke 0.25s ease;
      }
      .spxf-ring-fg.warm { stroke: #48bb78; }
      .spxf-ring-fg.consulting { stroke: #a78bfa; }
      .spxf-ring-fg.pacing { stroke: #f6ad55; }
      .spxf-ring-fg.queued { stroke: rgba(148, 163, 184, 0.45); stroke-dasharray: 6 5; }
      .spxf-ring-fg.error { stroke: #fc8181; }
      .spxf-ring-center {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 10.5px;
        font-weight: 700;
        color: #f1f5f9;
      }
      .spxf-bank-name {
        font-size: 10.5px;
        font-weight: 600;
        color: #e2e8f0;
        line-height: 1.25;
        max-height: 27px;
        overflow: hidden;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
      }
      .spxf-bank-sub {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 9.5px;
        color: rgba(203, 213, 225, 0.78);
      }
      .spxf-slot-tag {
        font-size: 9px;
        padding: 1px 6px;
        border-radius: 999px;
        background: rgba(148, 163, 184, 0.14);
        color: rgba(203, 213, 225, 0.8);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      .spxf-slot-tag.mutable {
        background: rgba(99, 179, 237, 0.18);
        color: #bae6fd;
      }
      .spxf-footer {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        font-size: 10.5px;
        color: rgba(203, 213, 225, 0.78);
        padding-top: 6px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
      }
      .spxf-dropzone {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        padding: 8px 10px;
        border-radius: 10px;
        border: 1px dashed rgba(125, 211, 252, 0.35);
        background: rgba(15, 23, 42, 0.48);
        font-size: 11px;
        color: #cbd5e1;
        transition: border-color 0.15s, background 0.15s;
      }
      .spxf-dropzone.dragover {
        border-color: #38bdf8;
        background: rgba(56, 189, 248, 0.16);
        color: #f0f9ff;
      }
      .spxf-dataset-links {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        width: 100%;
      }
      .spxf-dataset-chip {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 10px;
        padding: 2px 7px;
        border-radius: 999px;
        background: rgba(56, 189, 248, 0.14);
        border: 1px solid rgba(125, 211, 252, 0.35);
        color: #bae6fd;
        cursor: pointer;
      }
      .spxf-dataset-chip:hover {
        background: rgba(56, 189, 248, 0.28);
        color: #ffffff;
      }
      .lookdev-card {
        position: fixed;
        top: 66px;
        right: 16px;
        width: min(500px, calc(100vw - 32px));
        max-height: calc(100vh - 180px);
        overflow-y: auto;
        display: none;
        flex-direction: column;
        gap: 10px;
        padding: 13px 15px;
        border-radius: 16px;
        background: rgba(11, 15, 23, 0.94);
        backdrop-filter: blur(18px);
        border: 1px solid rgba(52, 211, 153, 0.42);
        box-shadow: 0 18px 48px rgba(0, 0, 0, 0.52);
        z-index: 2147483015;
      }
      .lookdev-card.open { display: flex; }
      .lookdev-controls {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        align-items: center;
      }
      .lookdev-select {
        background: rgba(15, 23, 42, 0.85);
        color: #e2e8f0;
        border: 1px solid rgba(148, 163, 184, 0.35);
        border-radius: 8px;
        padding: 4px 8px;
        font-size: 11px;
        outline: none;
      }
      .lookdev-log {
        display: flex;
        flex-direction: column;
        gap: 7px;
        max-height: 280px;
        overflow-y: auto;
      }
      .lookdev-pass {
        padding: 8px 10px;
        border-radius: 10px;
        background: rgba(15, 23, 42, 0.72);
        border: 1px solid rgba(148, 163, 184, 0.22);
        font-size: 11.5px;
        line-height: 1.4;
      }
      .lookdev-pass.kept { border-color: rgba(52, 211, 153, 0.55); }
      .lookdev-pass.reverted { border-color: rgba(251, 191, 36, 0.55); }
      .lookdev-thumb {
        width: 100%;
        max-height: 120px;
        object-fit: cover;
        border-radius: 7px;
        margin-top: 6px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        cursor: pointer;
      }
      .fidelity-card {
        position: fixed;
        top: 66px;
        right: 16px;
        width: min(410px, calc(100vw - 32px));
        display: none;
        flex-direction: column;
        gap: 9px;
        padding: 13px 15px;
        border-radius: 16px;
        background: rgba(11, 15, 23, 0.94);
        border: 1px solid rgba(125, 211, 252, 0.32);
        backdrop-filter: blur(18px);
        box-shadow: 0 18px 48px rgba(0, 0, 0, 0.52);
        color: #e2e8f0;
        z-index: 42;
      }
      .fidelity-card.open { display: flex; }
      .fidelity-hw-line {
        font-size: 11px;
        color: #93c5fd;
        background: rgba(30, 58, 138, 0.28);
        border: 1px solid rgba(96, 165, 250, 0.25);
        border-radius: 9px;
        padding: 6px 9px;
        line-height: 1.4;
      }
      .fidelity-options {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .fidelity-opt {
        text-align: left;
        padding: 8px 10px;
        border-radius: 10px;
        border: 1px solid rgba(148, 163, 184, 0.22);
        background: rgba(15, 23, 42, 0.65);
        color: #e2e8f0;
        cursor: pointer;
        transition: border-color 0.15s, background 0.15s;
      }
      .fidelity-opt:hover {
        border-color: rgba(125, 211, 252, 0.55);
        background: rgba(30, 41, 59, 0.85);
      }
      .fidelity-opt.active {
        border-color: rgba(56, 189, 248, 0.85);
        background: rgba(14, 116, 144, 0.26);
      }
      .fidelity-opt-hdr {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        font-size: 12px;
        font-weight: 600;
      }
      .fidelity-opt-fps {
        font-size: 10.5px;
        font-weight: 500;
        color: #7dd3fc;
      }
      .fidelity-opt-desc {
        margin-top: 3px;
        font-size: 10.8px;
        color: rgba(203, 213, 225, 0.85);
        line-height: 1.35;
      }
      .plan-fidelity-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        margin-top: 6px;
        padding-top: 6px;
        border-top: 1px solid rgba(148, 163, 184, 0.16);
        font-size: 10.8px;
        color: #cbd5e1;
      }
      .plan-fidelity-pills {
        display: inline-flex;
        gap: 4px;
      }
      .plan-fidelity-pill {
        font-size: 10px;
        padding: 2px 7px;
        border-radius: 999px;
        border: 1px solid rgba(148, 163, 184, 0.35);
        background: rgba(15, 23, 42, 0.65);
        color: #cbd5e1;
        cursor: pointer;
      }
      .plan-fidelity-pill.active {
        border-color: rgba(56, 189, 248, 0.85);
        background: rgba(14, 116, 144, 0.36);
        color: #e0f2fe;
        font-weight: 600;
      }
    </style>
    <style id="hud-theme-override"></style>

    <div id="telemetry-bar" class="telemetry-bar interactive">
      <div id="status-dot" class="brand-dot" title="Cache status"></div>
      <span id="tokens-pill" class="pill">Loading context...</span>
      <span id="cache-pill" class="pill amber">Cold</span>
      <span id="cost-pill" class="pill">$0.000</span>
      <button id="prime-btn" class="btn-sm" title="Warm Turn-1 prefix in Savant KV cache">Prime</button>
      <button id="mute-btn" class="btn-sm" title="Mute/unmute world audio and NPC speech">Audio: On</button>
      <button id="tier-btn" class="btn-sm" title="Toggle Malleability Tier: Layer 2A (Content Only) vs Layer 2A+2B (Full Systems) without busting cache">Tier: 2A+2B</button>
      <button id="fidelity-btn" class="btn-sm" style="border-color:rgba(125,211,252,0.45);color:#bae6fd;" title="Choose your visual detail vs. frame-rate profile (Fast / Balanced / Ultra) with live GPU forecast — zero cache bust">Detail: Balanced</button>
      <button id="spxf-btn" class="btn-sm spxf-btn" style="display:none;" title="Staged Prefix Fusion (SPxF) — expand live Staged Context Set across disjoint prefix banks">SPxF</button>
      <button id="lookdev-btn" class="btn-sm" style="border-color:rgba(52,211,153,0.45);color:#a7f3d0;" title="Open Closed-Loop Look-Dev Refiner (live render probe, optional path-tracer oracle, Vision Critic &amp; Keep-Best rollback)">Look-Dev</button>
      <button id="save-btn" class="btn-sm" disabled title="Save accepted live mutations as a local git checkpoint">Save</button>
      <button id="undo-btn" class="btn-sm" disabled title="Revert last live mutation">Undo</button>
      <button id="export-html-btn" class="btn-sm" style="${mode === "world" ? "" : "display:none;"}" title="Package the entire live 3D WebGPU world + cached assets into a single <12MB zero-server .html file">Export HTML</button>
      <button id="chat-toggle-btn" class="btn-sm" title="Open or hide the Co-Creation Fork chat drawer">Chat</button>
      <button id="drawer-btn" class="btn-sm">Layers</button>
      <button id="hud-collapse-btn" class="btn-sm" title="Minimize or expand Tornus HUD">−</button>
    </div>
    <button id="hud-pill-restore" class="btn-sm interactive" style="display:none;position:fixed;bottom:14px;right:64px;background:rgba(11,15,23,0.88);backdrop-filter:blur(14px);border:1px solid rgba(99,179,237,0.45);border-radius:999px;padding:6px 12px;box-shadow:0 8px 24px rgba(0,0,0,0.4);" title="Expand Tornus HUD">⚡ Tornus</button>

    <div id="fidelity-card" class="fidelity-card interactive">
      <div id="fidelity-hdr" class="card-hdr">
        <strong style="font-size:13px;color:#bae6fd;">Visual Detail &amp; Experience Forecast</strong>
        <button id="fidelity-close-btn" class="btn-sm" title="Close Detail selector">×</button>
      </div>
      <div id="fidelity-hw-line" class="fidelity-hw-line">Detecting GPU capabilities...</div>
      <div id="fidelity-options" class="fidelity-options">
        <button class="fidelity-opt" data-fidelity="performance">
          <div class="fidelity-opt-hdr"><span>Fast · 60 fps</span><span class="fidelity-opt-fps" data-fps-slot="performance">~50–60 fps laptop</span></div>
          <div class="fidelity-opt-desc">Smooth frame rate first: real MakeHuman silhouettes, lean curved-branch trees (LOD 3), 1K PBR, lightweight CC0 props (&le;60k tris), and dynamic scaling.</div>
        </button>
        <button class="fidelity-opt active" data-fidelity="balanced">
          <div class="fidelity-opt-hdr"><span>Balanced · Default</span><span class="fidelity-opt-fps" data-fps-slot="balanced">~35–60 fps laptop</span></div>
          <div class="fidelity-opt-desc">Recommended for MacBook Air &amp; laptops: MakeHuman + .mhclo characters &amp; UV skin, curved-branch trees (LOD 2), 1K PBR, and scanned CC0 props (&le;150k tris).</div>
        </button>
        <button class="fidelity-opt" data-fidelity="cinematic">
          <div class="fidelity-opt-hdr"><span>Ultra · High Detail</span><span class="fidelity-opt-fps" data-fps-slot="cinematic">~15–30 fps laptop · 50+ dGPU</span></div>
          <div class="fidelity-opt-desc">Maximum visual craft: 2K PBR maps, high-poly Poly Haven &amp; Smithsonian CC0 scans (&le;600k tris), full-richness foliage (LOD 1), full native resolution, and Tier-3 Reference-to-3D.</div>
        </button>
      </div>
      <div style="font-size:10.5px;color:rgba(148,163,184,0.88);line-height:1.35;">Switching detail level updates asset budgets and runtime scaling live with zero KV-cache reset.</div>
    </div>

    <div id="drawer" class="drawer interactive">
      <div id="drawer-hdr" class="card-hdr drag-handle" title="Drag to move · Double-click to reset position">
        <strong style="font-size:13px;color:#bee3f8;">Layers &amp; Session</strong>
        <button id="drawer-close-btn" class="btn-sm" title="Hide Layers">×</button>
      </div>
      <div>
        <h3>Stratified Context Architecture</h3>
        <div id="layers-content" class="layer-card"></div>
        <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">
          <button id="keepwarm-btn" class="btn-sm" title="Automatically send a 1-token read-only ping every 3.5 min while active (auto-pauses after 25m idle) so SubQ's 5m KV cache never cools">Keep-Warm: Off</button>
          <button id="autospec-btn" class="btn-sm" title="When On, concise high-concept requests (like 'recreate GoldenEye Dam' or 'make this feel like Linear') are automatically unpacked into a crisp architectural brief in ~3-5s before Savant codes">Auto-Spec: On</button>
          <button id="planreview-btn" class="btn-sm" style="border-color:rgba(99,179,237,0.65);" title="When On, Auto-Spec shows its editable staged plan so you can tweak stages or add comments before Brain A builds">Plan Review: On</button>
          <button id="clarify-toggle-btn" class="btn-sm" style="border-color:rgba(167,139,250,0.7);" title="Auto: when SubQ Snap flags a genuinely underspecified visual, historical, or genre prompt, shows 3 clickable choices (with 1-click Skip — run as-is)">Smart Clarify: Auto</button>
          <button id="guardrails-btn" class="btn-sm" title="Auto: Savant protects smooth FPS and Layer-1 watchdog/quotas stay active. Lax: user-opted lab mode prioritizing requested fidelity/scale over frame-rate caps (no cache bust).">Guardrails: Auto</button>
          <button id="prime-fabric-btn" class="btn-sm" style="display:none;" title="Open Staged Prefix Fusion (SPxF) and warm all attached prefix banks">Open SPxF</button>
          <button id="reset-hud-btn" class="btn-sm" title="Reset malleable Tornus HUD theme back to defaults">Reset HUD</button>
        </div>
      </div>
      <div>
        <h3>Live Append-Only Mutation Tape</h3>
        <div id="history-content" style="display:flex;flex-direction:column;gap:8px;"></div>
      </div>
    </div>

    <div id="spxf-card" class="spxf-card interactive">
      <div id="spxf-hdr" class="card-hdr drag-handle" title="Drag to move · Double-click to reset position">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:13px;color:#e0f2fe;">Staged Prefix Fusion (SPxF)</strong>
          <span id="spxf-total-pill" class="pill spxf-hot" style="font-size:11px;">Staged Context Set</span>
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          <button id="spxf-cancel-btn" class="btn-sm" style="display:none;border-color:rgba(252,129,129,0.55);color:#feb2b2;" title="Cancel in-flight SPxF bank priming">Cancel</button>
          <button id="spxf-rewarm-btn" class="btn-sm" title="Re-warm only cooled or cold SPxF prefix banks (Shift+click to force re-warm all)">Re-warm</button>
          <button id="spxf-disable-btn" class="btn-sm" title="Return SPxF prefix banks to standby (single-bank mode)">Standby</button>
          <button id="spxf-close-btn" class="btn-sm" title="Hide SPxF panel (keeps banks hot)">×</button>
        </div>
      </div>
      <div id="spxf-donuts" class="spxf-donuts"></div>
      <div id="spxf-dropzone" class="spxf-dropzone" title="Drop 3DGS (.spz, .ply, .sog, .rad, .lcc2), GeoJSON, GPX, KML, CSV, JSON or Markdown files to mount a live frozen SPxF bank + /api/tornus/datasets/ stream">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong style="color:#7dd3fc;">+ Drop 3DGS / GIS / Historical Dataset</strong>
          <span id="spxf-drop-status" style="color:rgba(203,213,225,0.78);">.spz · .ply · .sog · .rad · .geojson · .csv · .md</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          <input id="spxf-file-input" type="file" multiple accept=".spz,.ply,.sog,.rad,.lcc2,.webp,.geojson,.json,.gpx,.kml,.csv,.md,.txt,.wkt,.prj,.xml" style="display:none;" />
          <button id="spxf-browse-btn" class="btn-sm" type="button">Attach Files</button>
        </div>
        <div id="spxf-dataset-links" class="spxf-dataset-links" style="display:none;"></div>
      </div>
      <div id="spxf-footer" class="spxf-footer mono"></div>
    </div>

    <div id="lookdev-card" class="lookdev-card interactive">
      <div id="lookdev-hdr" class="card-hdr drag-handle" title="Drag to move · Double-click to reset position">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:13px;color:#a7f3d0;">Look-Dev Loop</strong>
          <span id="lookdev-critic-pill" class="pill" style="font-size:10.5px;color:#a7f3d0;background:rgba(16,185,129,0.16);border:1px solid rgba(52,211,153,0.35);">$0 Deterministic</span>
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          <button id="lookdev-cancel-btn" class="btn-sm" style="display:none;border-color:rgba(252,129,129,0.55);color:#feb2b2;">Cancel</button>
          <button id="lookdev-close-btn" class="btn-sm" title="Hide Look-Dev panel">×</button>
        </div>
      </div>
      <input id="lookdev-goal-input" class="plan-input" type="text" placeholder="Optional art direction (e.g., match sunlit bounce, richer material depth, cleaner framing)..." />
      <div class="lookdev-controls">
        <label style="font-size:11px;color:#cbd5e1;display:flex;align-items:center;gap:4px;">
          Passes
          <select id="lookdev-passes-select" class="lookdev-select">
            <option value="1">1</option>
            <option value="2">2</option>
            <option value="3" selected>3</option>
            <option value="5">5</option>
            <option value="8">8</option>
          </select>
        </label>
        <label style="font-size:11px;color:#cbd5e1;display:flex;align-items:center;gap:4px;">
          Target
          <select id="lookdev-module-select" class="lookdev-select" title="Whole scene viewport or isolate one module on the Asset Bench turntable">
            <option value="">Whole Scene</option>
          </select>
        </label>
        <label id="lookdev-pt-wrap" style="font-size:11px;color:#cbd5e1;display:${mode === "world" ? "flex" : "none"};align-items:center;gap:4px;cursor:pointer;" title="Capture a paired unbiased WebGPUPathTracer reference frame to measure real-time RMSE/SSIM lighting alignment">
          <input id="lookdev-pt-checkbox" type="checkbox" />
          Path-Trace Oracle
        </label>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <span id="lookdev-status-text" style="font-size:11px;color:rgba(203,213,225,0.78);">Ready · Keep-Best auto-undo guards every pass.</span>
        <div style="display:flex;gap:6px;">
          <button id="lookdev-audit-btn" type="button" class="btn-sm" title="Capture 1 baseline probe &amp; score with zero Savant edits ($0)">1-Shot Audit ($0)</button>
          <button id="lookdev-run-btn" type="button" class="send-btn" style="padding:6px 12px;font-size:11.5px;">Run Polish</button>
        </div>
      </div>
      <div id="lookdev-log" class="lookdev-log"></div>
    </div>

    <div id="err-toast" class="err-toast interactive">
      <span id="err-text"></span>
      <button id="fix-err-btn" class="btn-sm">Auto-Fix</button>
      <button id="dismiss-err-btn" class="btn-sm">Dismiss</button>
    </div>

    <div id="clarify-card" class="clarify-card interactive">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <span id="clarify-question" style="font-size:13px;font-weight:600;color:#e9d8fd;"></span>
        <button id="clarify-skip-btn" class="btn-sm">Skip — run as-is</button>
      </div>
      <div id="clarify-opts" class="clarify-opts"></div>
    </div>

    <div id="plan-card" class="plan-card interactive">
      <div id="plan-hdr" class="card-hdr drag-handle" title="Drag to move · Double-click to reset position">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong id="plan-card-title" style="font-size:13px;color:#bee3f8;">Stage Plan Review</strong>
          <span id="plan-card-meta" class="pill" style="font-size:10.5px;"></span>
          <button id="plan-scene-mode-btn" class="btn-sm" style="display:none;font-size:10.5px;" title="Toggle whether Stage 1 hides the starter courtyard/orb (1-click Undo restores it) or builds additively onto the current scene"></button>
        </div>
        <button id="plan-close-btn" class="btn-sm" title="Cancel and return prompt to input">Cancel</button>
      </div>
      <div id="plan-grounding" class="plan-grounding"></div>
      <div id="plan-stages-list" class="plan-stages-list"></div>
      <div class="mic-field-row">
        <button id="plan-notes-mic-btn" type="button" class="mic-btn mic-btn-sm" title="Dictate optional note or override for Brain A (click again to stop &amp; edit)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>
            <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
            <line x1="12" y1="19" x2="12" y2="23"></line>
            <line x1="8" y1="23" x2="16" y2="23"></line>
          </svg>
        </button>
        <input id="plan-notes-input" class="plan-input" type="text" placeholder="${mode === "wrap" ? "Optional note or adjustment for Brain A (e.g., keep it minimal, dock on right edge)..." : "Optional note or adjustment for Brain A (e.g., keep it minimal, use dark glass panel)..."}" />
      </div>
      <div class="plan-actions">
        <button id="plan-discuss-btn" class="btn-sm" style="border-color:rgba(167,139,250,0.55);color:#e9d8fd;">Discuss Plan First</button>
        <div style="display:flex;gap:6px;">
          <button id="plan-approve-btn" class="send-btn" style="padding:7px 14px;font-size:12px;">Approve &amp; Build</button>
        </div>
      </div>
    </div>

    <div id="chat-card" class="chat-card interactive">
      <div id="chat-hdr" class="card-hdr drag-handle" title="Drag to move · Double-click to reset position">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:13px;color:#e9d8fd;">Co-Creation Fork</strong>
          <span id="chat-rebase-pill" class="pill" style="font-size:10.5px;color:#c4b5fd;background:rgba(139,92,246,0.18);border:1px solid rgba(167,139,250,0.35);">Rebased on live code</span>
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          <button id="chat-build-from-chat-btn" class="chat-build-btn" style="display:none;margin-top:0;padding:4px 10px;font-size:11px;" title="Hand what we just discussed in this Co-Creation Fork straight to Build / Stage Plan Review">Build from chat →</button>
          <button id="chat-clear-btn" class="btn-sm" title="Start a fresh Co-Creation dialogue (never touches committed code)">Clear</button>
          <button id="chat-close-btn" class="btn-sm" title="Hide Co-Creation chat">×</button>
        </div>
      </div>
      <div id="chat-messages" class="chat-messages">
        <div style="font-size:12px;color:rgba(226,232,240,0.65);line-height:1.45;">
          Ask about the live codebase, explore Poly Haven textures/models or Wikimedia images, estimate build effort, or refine an idea before building. Conversations fork off the warm codebase prefix without polluting the build tape.
        </div>
      </div>
      <div class="chat-input-row">
        <button id="chat-mic-btn" type="button" class="mic-btn mic-btn-sm" title="Dictate a question or refinement into chat (click again to stop &amp; edit)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>
            <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
            <line x1="12" y1="19" x2="12" y2="23"></line>
            <line x1="8" y1="23" x2="16" y2="23"></line>
          </svg>
        </button>
        <input id="chat-input" class="plan-input" type="text" placeholder="Speak or type to discuss, refine details, or ask about the codebase..." />
        <button id="chat-send-btn" type="button" class="send-btn" style="padding:5px 11px;font-size:11.5px;">Ask</button>
      </div>
    </div>

    <div id="progress-card" class="progress-card interactive">
      <div class="donut-wrap">
        <svg id="donut-svg" viewBox="0 0 64 64">
          <circle class="donut-bg" cx="32" cy="32" r="26"></circle>
          <circle id="donut-fg" class="donut-fg" cx="32" cy="32" r="26" stroke-dasharray="163.36" stroke-dashoffset="163.36"></circle>
        </svg>
        <div id="donut-center" class="donut-center">0s</div>
      </div>
      <div class="progress-body">
        <div id="progress-hdr" class="progress-title drag-handle" title="Drag to move · Double-click to reset position">
          <span id="progress-phase">Working...</span>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span id="snap-route-pill" class="pill" style="display:none;color:#c4b5fd;background:rgba(139,92,246,0.2);border:1px solid rgba(167,139,250,0.4);"></span>
            <span id="progress-eta" class="pill">Routing…</span>
            <button id="cancel-btn" class="btn-sm" title="Cancel active request">Cancel</button>
            <button id="close-progress-btn" class="btn-sm" style="display:none;" title="Dismiss message">Close</button>
          </div>
        </div>
        <div id="stage-strip" class="stage-strip"></div>
        <div id="phase-trail" class="phase-trail"></div>
        <div id="thought-stream" class="thought-stream">Waiting for Savant stream...</div>
      </div>
    </div>

    <div id="dock" class="dock interactive">
      <div id="chips" class="chips"></div>
      <div class="input-row">
        <button id="mic-btn" class="mic-btn" title="Click to dictate; click again to stop and edit before sending (Esc to cancel)">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>
            <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
            <line x1="12" y1="19" x2="12" y2="23"></line>
            <line x1="8" y1="23" x2="16" y2="23"></line>
          </svg>
        </button>
        <button id="mode-btn" class="mode-btn" title="Mode: Build (edit live app) — click to switch to Chat (Co-Creation Fork & asset browser)">Build ⇄</button>
        <textarea id="prompt-input" class="prompt-input" rows="1" placeholder="Speak or type a live change..."></textarea>
        <button id="clear-input-btn" class="clear-input-btn" title="Clear input text">×</button>
        <button id="send-btn" class="send-btn" title="Send (Enter)">↑</button>
      </div>
    </div>
  \`;

  const $ = (id) => shadow.getElementById(id);
  const hudThemeStyle = $("hud-theme-override");
  const telemetryBar = $("telemetry-bar");
  const dockEl = $("dock");
  const statusDot = $("status-dot");
  const tokensPill = $("tokens-pill");
  const cachePill = $("cache-pill");
  const costPill = $("cost-pill");
  const primeBtn = $("prime-btn");
  const muteBtn = $("mute-btn");
  const tierBtn = $("tier-btn");
  const fidelityBtn = $("fidelity-btn");
  const fidelityCard = $("fidelity-card");
  const fidelityCloseBtn = $("fidelity-close-btn");
  const fidelityHwLine = $("fidelity-hw-line");
  const fidelityOptBtns = Array.from(shadow.querySelectorAll(".fidelity-opt"));
  let currentFidelityProfile = "balanced";
  let detectedGpuInfo = { label: "WebGPU / Integrated", isDedicated: false };
  const spxfBtn = $("spxf-btn");
  const spxfCard = $("spxf-card");
  const spxfHdr = $("spxf-hdr");
  const spxfTotalPill = $("spxf-total-pill");
  const spxfCancelBtn = $("spxf-cancel-btn");
  const spxfRewarmBtn = $("spxf-rewarm-btn");
  const spxfDisableBtn = $("spxf-disable-btn");
  const spxfCloseBtn = $("spxf-close-btn");
  const spxfDonutsEl = $("spxf-donuts");
  const spxfDropzoneEl = $("spxf-dropzone");
  const spxfDropStatusEl = $("spxf-drop-status");
  const spxfFileInput = $("spxf-file-input");
  const spxfBrowseBtn = $("spxf-browse-btn");
  const spxfDatasetLinksEl = $("spxf-dataset-links");
  const spxfFooterEl = $("spxf-footer");
  const lookdevBtn = $("lookdev-btn");
  const lookdevCard = $("lookdev-card");
  const lookdevHdr = $("lookdev-hdr");
  const lookdevCriticPill = $("lookdev-critic-pill");
  const lookdevCancelBtn = $("lookdev-cancel-btn");
  const lookdevCloseBtn = $("lookdev-close-btn");
  const lookdevGoalInput = $("lookdev-goal-input");
  const lookdevPassesSelect = $("lookdev-passes-select");
  const lookdevModuleSelect = $("lookdev-module-select");
  const lookdevPtCheckbox = $("lookdev-pt-checkbox");
  const lookdevStatusText = $("lookdev-status-text");
  const lookdevAuditBtn = $("lookdev-audit-btn");
  const lookdevRunBtn = $("lookdev-run-btn");
  const lookdevLogEl = $("lookdev-log");
  const drawerHdr = $("drawer-hdr");
  const drawerCloseBtn = $("drawer-close-btn");
  const planHdr = $("plan-hdr");
  const chatHdr = $("chat-hdr");
  const progressHdr = $("progress-hdr");
  const saveBtn = $("save-btn");
  const undoBtn = $("undo-btn");
  const exportHtmlBtn = $("export-html-btn");
  const chatToggleBtn = $("chat-toggle-btn");
  const drawerBtn = $("drawer-btn");
  const hudCollapseBtn = $("hud-collapse-btn");
  const hudRestoreBtn = $("hud-pill-restore");
  const keepWarmBtn = $("keepwarm-btn");
  const autoSpecBtn = $("autospec-btn");
  const planReviewBtn = $("planreview-btn");
  const clarifyToggleBtn = $("clarify-toggle-btn");
  const guardrailsBtn = $("guardrails-btn");
  const primeFabricBtn = $("prime-fabric-btn");
  const resetHudBtn = $("reset-hud-btn");
  const clarifyCard = $("clarify-card");
  const clarifyQuestion = $("clarify-question");
  const clarifyOpts = $("clarify-opts");
  const clarifySkipBtn = $("clarify-skip-btn");
  const planCard = $("plan-card");
  const planCardTitle = $("plan-card-title");
  const planCardMeta = $("plan-card-meta");
  const planSceneModeBtn = $("plan-scene-mode-btn");
  const planGroundingEl = $("plan-grounding");
  const planStagesList = $("plan-stages-list");
  const planNotesMicBtn = $("plan-notes-mic-btn");
  const planNotesInput = $("plan-notes-input");
  const planCloseBtn = $("plan-close-btn");
  const planDiscussBtn = $("plan-discuss-btn");
  const planApproveBtn = $("plan-approve-btn");
  const chatCard = $("chat-card");
  const chatRebasePill = $("chat-rebase-pill");
  const chatBuildFromChatBtn = $("chat-build-from-chat-btn");
  const chatClearBtn = $("chat-clear-btn");
  const chatCloseBtn = $("chat-close-btn");
  const chatMessagesEl = $("chat-messages");
  const chatMicBtn = $("chat-mic-btn");
  const chatInput = $("chat-input");
  const chatSendBtn = $("chat-send-btn");
  const drawer = $("drawer");
  const layersContent = $("layers-content");
  const historyContent = $("history-content");
  const progressCard = $("progress-card");
  const donutSvg = $("donut-svg");
  const donutFg = $("donut-fg");
  const donutCenter = $("donut-center");
  const progressPhase = $("progress-phase");
  const snapRoutePill = $("snap-route-pill");
  const progressEta = $("progress-eta");
  const cancelBtn = $("cancel-btn");
  const closeProgressBtn = $("close-progress-btn");
  const stageStrip = $("stage-strip");
  const phaseTrail = $("phase-trail");
  const thoughtStream = $("thought-stream");
  const chipsEl = $("chips");
  const micBtn = $("mic-btn");
  const modeBtn = $("mode-btn");
  const promptInput = $("prompt-input");
  const clearInputBtn = $("clear-input-btn");
  const sendBtn = $("send-btn");
  const errToast = $("err-toast");
  const errText = $("err-text");
  const fixErrBtn = $("fix-err-btn");
  const dismissErrBtn = $("dismiss-err-btn");

  const CIRCUMFERENCE = 2 * Math.PI * 26;
  let busy = false;
  let donutTimer = null;
  let progressStart = 0;
  let progressEstMs = 26000;
  let lastRuntimeErr = null;
  let activeAbortController = null;
  let currentTier = "systems";
  let smartClarifyEnabled = true;
  let planReviewEnabled = true;
  let hudMode = "shape"; // "shape" | "discuss"
  let pendingRawInstruction = "";
  let pendingReviewPlan = null; // { instruction, title, stages }
  let lastCoCreationState = null;
  let lastStatusSnapshot = null;
  let displayedContextTokens = 0;
  let tokensAnimRaf = null;
  let spxfPriming = false;
  let spxfAbortController = null;
  let spxfTickTimer = null;
  let activeConsultingBankId = null;
  let topPanelZ = 2147483010;
  const spxfLiveMap = new Map(); // bankId -> { bankId, label, slotType, state, estTokens, measuredTokens, cachePct, startedAt, paceWaitSec, paceTotalSec, error }

  function makePanelDraggable(panelEl, handleEl) {
    if (!panelEl || !handleEl) return;
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    handleEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest("button, input, textarea, select, a")) return;
      const rect = panelEl.getBoundingClientRect();
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      panelEl.dataset.dragged = "1";
      panelEl.style.left = rect.left + "px";
      panelEl.style.top = rect.top + "px";
      panelEl.style.right = "auto";
      panelEl.style.bottom = "auto";
      panelEl.style.transform = "none";
      panelEl.style.zIndex = String(++topPanelZ);
      handleEl.classList.add("dragging");
      try { handleEl.setPointerCapture(e.pointerId); } catch {}
      e.preventDefault();
    });

    handleEl.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const rect = panelEl.getBoundingClientRect();
      const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
      const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
      const nextLeft = Math.min(maxLeft, Math.max(8, origLeft + (e.clientX - startX)));
      const nextTop = Math.min(maxTop, Math.max(8, origTop + (e.clientY - startY)));
      panelEl.style.left = nextLeft + "px";
      panelEl.style.top = nextTop + "px";
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      handleEl.classList.remove("dragging");
      try { if (handleEl.hasPointerCapture(e.pointerId)) handleEl.releasePointerCapture(e.pointerId); } catch {}
    };
    handleEl.addEventListener("pointerup", endDrag);
    handleEl.addEventListener("pointercancel", endDrag);

    handleEl.addEventListener("dblclick", (e) => {
      if (e.target && e.target.closest && e.target.closest("button, input, textarea, select, a")) return;
      delete panelEl.dataset.dragged;
      panelEl.style.left = "";
      panelEl.style.top = "";
      panelEl.style.right = "";
      panelEl.style.bottom = "";
      panelEl.style.transform = "";
    });
  }

  function syncSpxfStack() {
    const isBottomBar = lastStatusSnapshot?.hudTheme?.barPosition === "bottom-dock" || ${JSON.stringify(mode)} === "wrap";
    const shouldStack = isBottomBar && progressCard.classList.contains("active");
    spxfCard.classList.toggle("stacked-above-progress", shouldStack);
  }

  makePanelDraggable(spxfCard, spxfHdr);
  makePanelDraggable(drawer, drawerHdr);
  makePanelDraggable(chatCard, chatHdr);
  makePanelDraggable(planCard, planHdr);
  makePanelDraggable(progressCard, progressHdr);

  function autoSizePromptInput() {
    promptInput.style.height = "auto";
    const nextH = promptInput.value
      ? Math.min(180, Math.max(36, promptInput.scrollHeight))
      : 36;
    promptInput.style.height = nextH + "px";
    host.style.setProperty("--prompt-extra-h", Math.max(0, nextH - 36) + "px");
  }
  function syncClearBtn() {
    clearInputBtn.classList.toggle("show", Boolean(promptInput.value && promptInput.value.length > 0));
    autoSizePromptInput();
  }
  function setHudMode(nextMode) {
    hudMode = nextMode === "discuss" ? "discuss" : "shape";
    const isDiscuss = hudMode === "discuss";
    modeBtn.textContent = isDiscuss ? "Chat ⇄" : "Build ⇄";
    modeBtn.title = isDiscuss
      ? "Mode: Chat (Co-Creation Fork) — click to switch back to Build"
      : "Mode: Build (edit live app) — click to switch to Chat (Co-Creation Fork)";
    modeBtn.classList.toggle("discuss", isDiscuss);
    sendBtn.textContent = "↑";
    sendBtn.title = isDiscuss ? "Ask in Co-Creation Fork (Enter)" : "Send live build (Enter)";
    sendBtn.classList.toggle("discuss-mode", isDiscuss);
    promptInput.placeholder = isDiscuss
      ? "Ask about code, assets, or refine an idea..."
      : "Speak or type a live change...";
    if (isDiscuss) {
      planCard.classList.remove("open");
      chatCard.classList.add("open");
    }
  }

  function fmtDurShort(ms) {
    const s = Math.max(1, Math.round(ms / 1000));
    if (s < 90) return s + "s";
    const m = s / 60;
    return (m >= 2 ? Math.round(m) : m.toFixed(1).replace(/\\.0$/, "")) + "m";
  }

  function fmtEtaRange(minMs, maxMs, midMs) {
    if (minMs && maxMs && maxMs > minMs) {
      return "est " + fmtDurShort(minMs) + "–" + fmtDurShort(maxMs);
    }
    return "est ~" + fmtDurShort(midMs || 45000);
  }

  function updateCacheBadge(st) {
    if (!st) return;
    statusDot.classList.toggle("primed", Boolean(st.primed));
    if (!st.primed) {
      if (st.apiKeyConfigured === false) {
        cachePill.textContent = "No API Key (offline)";
        cachePill.className = "pill amber";
        cachePill.title = "Explore the 3D world offline now, or add SUBQ_API_KEY from https://console.subq.ai to .env.local and restart Tornus to enable Prime & live AI edits.";
        primeBtn.textContent = "Prime";
        primeBtn.title = "Requires SUBQ_API_KEY in .env.local (get one at https://console.subq.ai)";
        primeBtn.style.display = "";
        return;
      }
      cachePill.textContent = "Cold (click Prime)";
      cachePill.className = "pill amber";
      cachePill.title = "Click Prime once to load the whole codebase into SubQ Savant's prefix cache";
      primeBtn.textContent = "Prime";
      primeBtn.title = "Warm Turn-1 prefix in Savant KV cache";
      primeBtn.style.display = "";
      return;
    }

    const ttlMs = st.cacheTtlMs || 300000;
    const elapsedSinceTouch = st.lastCacheTouchAt ? Math.max(0, Date.now() - st.lastCacheTouchAt) : 0;
    const remMs = Math.max(0, ttlMs - elapsedSinceTouch);
    const remMin = Math.ceil(remMs / 60000);

    if (st.lastCacheTouchAt && remMs <= 15000) {
      cachePill.textContent = "Cache cooled (~5m TTL)";
      cachePill.className = "pill amber";
      cachePill.title = "Idle >5m since last prefill — next turn will re-prefill or click Re-Warm";
      primeBtn.textContent = "Re-Warm";
      primeBtn.style.display = "";
      return;
    }

    const warmTag = st.lastCacheTouchAt ? " · ~" + remMin + "m warm" : "";
    if (!st.totalMutations) {
      cachePill.textContent = "Primed · ready" + warmTag;
      cachePill.title = st.lastCachePct > 0
        ? "Turn 1 is fully warm in cache (" + st.lastCachePct.toFixed(1) + "% reused during prime)"
        : "Turn 1 is fully warm in Savant KV cache";
    } else if (st.lastCachePct > 0) {
      cachePill.textContent = st.lastCachePct.toFixed(2) + "% cached" + warmTag;
      cachePill.title = "Last mutation cache hit rate (KV prefix stays warm ~5m between requests)";
    } else {
      cachePill.textContent = "Primed" + warmTag;
      cachePill.title = "Turn 1 freshly warmed in Savant KV cache";
    }
    cachePill.className = "pill green";
    primeBtn.style.display = "none";
  }

  QUICK_PROMPTS.forEach((p) => {
    const b = document.createElement("button");
    b.className = "chip";
    b.textContent = p.length > 54 ? p.slice(0, 52) + "…" : p;
    b.title = p;
    b.addEventListener("click", () => {
      promptInput.value = p;
      syncClearBtn();
      promptInput.focus();
    });
    chipsEl.appendChild(b);
  });

  function setDonutProgress(fraction, elapsedSec) {
    const clamped = Math.max(0.03, Math.min(1, fraction));
    donutFg.style.strokeDashoffset = String(CIRCUMFERENCE * (1 - clamped));
    donutCenter.textContent = elapsedSec.toFixed(1) + "s";
  }

  let activePlanStages = [];
  let activeStageIdx = 0;
  let progressDeterministic = false;
  let progressLiveFrac = 0.08;
  let progressOrbiting = false;
  let progressMicroIdx = 0;
  const MICRO_PHASES = [
    { id: "route", label: "Route" },
    { id: "think", label: "Think" },
    { id: "code", label: "Code" },
    { id: "verify", label: "Verify" },
  ];

  function renderPhaseTrail(activeIdx, state) {
    if (progressDeterministic) {
      phaseTrail.classList.remove("visible");
      phaseTrail.innerHTML = "";
      return;
    }
    phaseTrail.classList.add("visible");
    phaseTrail.innerHTML = MICRO_PHASES.map((step, i) => {
      const done = state === "done" || i < activeIdx;
      const failed = state === "error" && i === activeIdx;
      const active = state === "running" && i === activeIdx;
      const cls = failed ? "phase-step err" : done ? "phase-step done" : active ? "phase-step active" : "phase-step";
      const icon = failed ? "✕" : done ? "✓" : active ? "●" : "○";
      const sep = i < MICRO_PHASES.length - 1 ? '<span class="phase-sep">›</span>' : "";
      return '<span class="' + cls + '">' + icon + " " + step.label + "</span>" + sep;
    }).join("");
  }

  function setProgressMicroPhase(stepId, pillText, fracOverride) {
    if (progressDeterministic) return;
    const idx = MICRO_PHASES.findIndex((p) => p.id === stepId);
    const safeIdx = idx >= 0 ? idx : 0;
    progressMicroIdx = safeIdx;
    renderPhaseTrail(safeIdx, "running");
    if (pillText) progressEta.textContent = pillText;
    const shouldOrbit = stepId === "route" || stepId === "think";
    progressOrbiting = shouldOrbit;
    donutSvg.classList.toggle("orbiting", shouldOrbit);
    donutFg.classList.toggle("orbit", shouldOrbit);
    if (!shouldOrbit && typeof fracOverride === "number") {
      progressLiveFrac = Math.max(progressLiveFrac, Math.min(0.96, fracOverride));
      setDonutProgress(progressLiveFrac, (performance.now() - progressStart) / 1000);
    }
  }

  function renderStageStrip() {
    if (!activePlanStages || activePlanStages.length <= 1) {
      stageStrip.classList.remove("visible");
      stageStrip.innerHTML = "";
      return;
    }
    stageStrip.classList.add("visible");
    stageStrip.innerHTML = activePlanStages
      .map((s) => {
        const cls = s.done ? "stage-pill done" : s.index === activeStageIdx ? "stage-pill active" : "stage-pill";
        const icon = s.done ? "✓ " : s.index === activeStageIdx ? "● " : "○ ";
        return \`<span class="\${cls}" title="\${escapeHtml(s.goal || s.title)}">\${icon}\${s.index}. \${escapeHtml(s.title)}</span>\`;
      })
      .join("");
  }

  function startDonut(estMs, phaseLabel, opts) {
    activePlanStages = [];
    activeStageIdx = 0;
    progressDeterministic = Boolean(opts && opts.deterministic);
    progressLiveFrac = 0.08;
    renderStageStrip();
    progressStart = performance.now();
    progressEstMs = Math.max(4000, estMs || 17000);
    donutFg.classList.remove("done", "warn", "err", "orbit");
    donutSvg.classList.remove("orbiting");
    cancelBtn.style.display = "";
    closeProgressBtn.style.display = "none";
    progressPhase.textContent = phaseLabel;
    if (progressDeterministic) {
      phaseTrail.classList.remove("visible");
      phaseTrail.innerHTML = "";
      progressOrbiting = false;
      progressEta.textContent = "est ~" + Math.round(progressEstMs / 1000) + "s";
      setDonutProgress(0.04, 0);
    } else {
      setProgressMicroPhase("route", "Routing…");
      donutCenter.textContent = "0.0s";
    }
    thoughtStream.textContent = "Sending append-only tail turn to SubQ Savant...";
    progressCard.classList.add("active");
    syncSpxfStack();
    if (donutTimer) clearInterval(donutTimer);
    donutTimer = setInterval(() => {
      const elapsedMs = performance.now() - progressStart;
      if (progressDeterministic) {
        const ratio = elapsedMs / progressEstMs;
        const frac = ratio <= 0.85 ? ratio : 0.85 + 0.11 * (1 - Math.exp(-(ratio - 0.85) * 2.2));
        setDonutProgress(frac, elapsedMs / 1000);
      } else if (progressOrbiting) {
        donutCenter.textContent = (elapsedMs / 1000).toFixed(1) + "s";
      } else {
        setDonutProgress(progressLiveFrac, elapsedMs / 1000);
      }
    }, 100);
  }

  function finishDonut(ok, finalLabel, detail) {
    if (donutTimer) {
      clearInterval(donutTimer);
      donutTimer = null;
    }
    const elapsedSec = (performance.now() - progressStart) / 1000;
    progressOrbiting = false;
    donutSvg.classList.remove("orbiting");
    donutFg.classList.remove("warn", "orbit");
    donutFg.classList.toggle("done", ok);
    donutFg.classList.toggle("err", !ok);
    if (!progressDeterministic) {
      renderPhaseTrail(ok ? MICRO_PHASES.length : progressMicroIdx, ok ? "done" : "error");
      progressEta.textContent = ok ? "Live" : "Stopped";
    }
    cancelBtn.style.display = "none";
    closeProgressBtn.style.display = ok ? "none" : "";
    setDonutProgress(1, elapsedSec);
    progressPhase.textContent = finalLabel;
    if (detail) thoughtStream.textContent = detail;
    if (ok) {
      setTimeout(() => {
        if (!busy) {
          progressCard.classList.remove("active");
          syncSpxfStack();
        }
      }, 6500);
    }
  }

  function applyHudTheme(theme) {
    if (!theme) return;
    tokensPill.style.display = theme.showTokensPill === false ? "none" : "";
    cachePill.style.display = theme.showCachePill === false ? "none" : "";
    costPill.style.display = theme.showCostPill === false ? "none" : "";
    tierBtn.style.display = theme.showTierButton === false ? "none" : "";
    chipsEl.style.display = theme.showQuickChips === false ? "none" : "";

    const dockPosCss =
      theme.dockPosition === "top"
        ? ".dock { bottom: auto; top: 70px; } .progress-card { bottom: auto; top: calc(158px + var(--prompt-extra-h, 0px)); }"
        : ".dock { top: auto; bottom: 14px; } .progress-card { top: auto; bottom: calc(132px + var(--prompt-extra-h, 0px)); }";
    const barPosCss =
      theme.barPosition === "bottom-dock"
        ? ".telemetry-bar { top: auto; bottom: calc(72px + var(--prompt-extra-h, 0px)); left: 50%; right: auto; transform: translateX(-50%); width: max-content; max-width: calc(100vw - 24px); flex-wrap: wrap; justify-content: center; } .drawer { top: auto; bottom: calc(142px + var(--prompt-extra-h, 0px)); left: 50%; right: auto; transform: translateX(-50%); } .spxf-card { top: auto; bottom: calc(144px + var(--prompt-extra-h, 0px)); left: 50%; right: auto; transform: translateX(-50%); }" + (theme.dockPosition !== "top" ? " .progress-card { bottom: calc(142px + var(--prompt-extra-h, 0px)); }" : "")
        : theme.barPosition === "top-left"
          ? ".telemetry-bar { top: 16px; left: 16px; right: auto; bottom: auto; } .spxf-card { top: 66px; left: 16px; right: auto; bottom: auto; transform: none; }"
          : theme.barPosition === "bottom-right"
            ? ".telemetry-bar { top: auto; bottom: 16px; right: 16px; left: auto; } .drawer { top: auto; bottom: 66px; right: 16px; } .spxf-card { top: auto; bottom: 66px; right: 16px; left: auto; transform: none; }"
            : ".telemetry-bar { top: 16px; right: 16px; left: auto; bottom: auto; } .spxf-card { top: 66px; right: 16px; left: auto; bottom: auto; transform: none; }";
    const scale = Math.min(1.75, Math.max(0.7, Number(theme.donutScale || 1)));
    const compactCss = theme.compact
      ? ".telemetry-bar { padding: 5px 8px; gap: 5px; font-size: 11px; } .dock { width: clamp(260px, calc(100vw - 380px), 500px); } .input-row { padding: 6px 8px; border-radius: 13px; } .mic-btn { width: 32px; height: 32px; } .send-btn { padding: 7px 13px; font-size: 12px; }"
      : "";
    const accent = theme.accentColor || "#63b3ed";
    const bg = theme.panelBg || "rgba(11, 15, 23, 0.82)";
    const text = theme.textColor || "#f0f4f8";

    hudThemeStyle.textContent = [
      ":host { color: " + text + "; }",
      ".telemetry-bar, .drawer, .progress-card, .input-row { background: " + bg + "; }",
      ".send-btn { background: " + accent + "; }",
      ".donut-fg { stroke: " + accent + "; }",
      ".donut-wrap { transform: scale(" + scale + "); transform-origin: center; }",
      dockPosCss,
      barPosCss,
      compactCss,
      theme.customCss || "",
    ].join("\\n");
  }

  const SPXF_CIRC = 2 * Math.PI * 23;

  function formatTokensM(tok) {
    const n = tok || 0;
    if (n > 0 && n < 10_000) return (n / 1_000).toFixed(1) + "K";
    return (n / 1_000_000).toFixed(2) + "M";
  }

  function animateTokensPill(targetTok, suffix, isSpxfHot) {
    tokensPill.classList.toggle("spxf-hot", Boolean(isSpxfHot));
    if (!displayedContextTokens || Math.abs(targetTok - displayedContextTokens) < 25_000) {
      displayedContextTokens = targetTok;
      tokensPill.textContent = formatTokensM(targetTok) + suffix;
      return;
    }
    const startTok = displayedContextTokens;
    const grew = targetTok > startTok;
    if (grew) {
      tokensPill.classList.add("tokens-climb");
      setTimeout(() => tokensPill.classList.remove("tokens-climb"), 950);
    }
    if (tokensAnimRaf) cancelAnimationFrame(tokensAnimRaf);
    const t0 = performance.now();
    const dur = 720;
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      const cur = Math.round(startTok + (targetTok - startTok) * eased);
      displayedContextTokens = cur;
      tokensPill.textContent = formatTokensM(cur) + suffix;
      if (p < 1) {
        tokensAnimRaf = requestAnimationFrame(tick);
      } else {
        displayedContextTokens = targetTok;
        tokensAnimRaf = null;
      }
    };
    tokensAnimRaf = requestAnimationFrame(tick);
  }

  function syncSpxfLiveMapFromStatus(st) {
    if (!st) return;
    const brainATok = st.lastMeasuredPromptTokens || st.estContextTokens || 0;
    const brainAExisting = spxfLiveMap.get("brain_a");
    if (!spxfPriming || !brainAExisting) {
      const aIdle = st.lastCacheTouchAt ? Math.round((Date.now() - st.lastCacheTouchAt) / 1000) : null;
      const aState = st.primed ? (aIdle !== null && aIdle >= 300 ? "cooled" : "warm") : "standby";
      spxfLiveMap.set("brain_a", {
        bankId: "brain_a",
        label: st.manifestName || (st.mode === "world" ? "Live 3D World" : "Live App"),
        slotType: "mutable-tail",
        seq: st.totalMutations || 0,
        state: aState,
        estTokens: brainATok,
        measuredTokens: st.lastMeasuredPromptTokens || 0,
        cachePct: st.lastCachePct || 0,
        idleSec: aIdle,
      });
    } else {
      brainAExisting.seq = st.totalMutations || 0;
    }
    const banks = st.fabric?.banks || [];
    for (const b of banks) {
      const existing = spxfLiveMap.get(b.id);
      if (!spxfPriming || !existing) {
        spxfLiveMap.set(b.id, {
          bankId: b.id,
          label: b.label,
          slotType: "frozen",
          state: b.liveState || (b.status.primed ? "warm" : "standby"),
          estTokens: b.status.estTokens || 0,
          measuredTokens: b.status.lastMeasuredPromptTokens || 0,
          cachePct: b.status.lastCachePct || 0,
          idleSec: b.idleSec,
          error: existing?.error,
        });
      } else if (b.status.lastMeasuredPromptTokens) {
        existing.measuredTokens = b.status.lastMeasuredPromptTokens;
      }
    }
  }

  function renderSpxfPanel(st) {
    const snap = st || lastStatusSnapshot;
    if (!snap || !snap.fabric || !snap.fabric.specialistBanksCount) return;
    syncSpxfLiveMapFromStatus(snap);
    const fab = snap.fabric;
    const entries = [spxfLiveMap.get("brain_a"), ...fab.banks.map((b) => spxfLiveMap.get(b.id))].filter(Boolean);
    const now = Date.now();

    let warmCount = 0;
    let hotSum = 0;
    const expectedIds = entries.map((e) => e.bankId).join("|");
    if (spxfDonutsEl.dataset.bankIds !== expectedIds) {
      spxfDonutsEl.dataset.bankIds = expectedIds;
      spxfDonutsEl.innerHTML = entries
        .map((e, idx) => {
          const slotLabel = e.slotType === "mutable-tail" ? "mutable-tail · Seq " + (e.seq || 0) : "frozen";
          const slotCls = e.slotType === "mutable-tail" ? "spxf-slot-tag mutable" : "spxf-slot-tag";
          return (
            '<div class="spxf-bank" data-bank-id="' + escapeHtml(e.bankId) + '" style="animation-delay:' + (idx * 55) + 'ms;">' +
            '  <div class="spxf-ring-wrap">' +
            '    <svg viewBox="0 0 54 54">' +
            '      <circle class="spxf-ring-bg" cx="27" cy="27" r="23"></circle>' +
            '      <circle class="spxf-ring-fg" cx="27" cy="27" r="23" stroke-dasharray="' + SPXF_CIRC.toFixed(2) + '" stroke-dashoffset="' + SPXF_CIRC.toFixed(2) + '"></circle>' +
            '    </svg>' +
            '    <div class="spxf-ring-center"></div>' +
            '  </div>' +
            '  <div class="spxf-bank-name">' + escapeHtml(e.label) + '</div>' +
            '  <span class="' + slotCls + '">' + escapeHtml(slotLabel) + '</span>' +
            '  <div class="spxf-bank-sub"></div>' +
            '</div>'
          );
        })
        .join("");
    }

    entries.forEach((e) => {
      const tok = e.measuredTokens || e.estTokens || 0;
      const isConsulting = Boolean(activeConsultingBankId && e.bankId === activeConsultingBankId);
      const stName = isConsulting ? "consulting" : (e.state || "standby");
      if (e.state === "warm") {
        warmCount++;
        hotSum += tok;
      }
      let ringClass = "";
      let spinning = false;
      let dashOffset = SPXF_CIRC;
      let centerTxt = formatTokensM(tok);
      let subTxt = "Standby";

      if (stName === "consulting") {
        ringClass = "consulting";
        spinning = true;
        dashOffset = SPXF_CIRC * 0.62;
        centerTxt = formatTokensM(tok);
        subTxt = "Consulting…";
      } else if (stName === "warm") {
        ringClass = "warm";
        dashOffset = 0;
        centerTxt = formatTokensM(tok);
        subTxt = e.cachePct && e.cachePct >= 50 ? "✓ " + e.cachePct.toFixed(1) + "%" : "✓ hot";
      } else if (stName === "priming") {
        spinning = true;
        dashOffset = SPXF_CIRC * 0.65;
        const sec = e.startedAt ? Math.max(1, Math.floor((now - e.startedAt) / 1000)) : 1;
        centerTxt = sec + "s";
        subTxt = "Prefilling…";
      } else if (stName === "pacing") {
        ringClass = "pacing";
        const rem = Math.max(0, e.paceWaitSec || 0);
        const tot = Math.max(rem, e.paceTotalSec || 60);
        const frac = Math.min(1, Math.max(0.06, 1 - rem / tot));
        dashOffset = SPXF_CIRC * (1 - frac);
        centerTxt = rem + "s";
        subTxt = "TPM pace";
      } else if (stName === "queued") {
        ringClass = "queued";
        dashOffset = 0;
        centerTxt = "~" + formatTokensM(tok);
        subTxt = "Queued";
      } else if (stName === "cooled") {
        ringClass = "queued";
        dashOffset = SPXF_CIRC * 0.35;
        centerTxt = formatTokensM(tok);
        subTxt = "Cooled";
      } else if (stName === "error") {
        ringClass = "error";
        dashOffset = 0;
        centerTxt = "Err";
        subTxt = "Failed";
      } else {
        ringClass = "queued";
        dashOffset = SPXF_CIRC * 0.2;
        centerTxt = "~" + formatTokensM(tok);
        subTxt = "Standby";
      }

      const cardEl = spxfDonutsEl.querySelector('[data-bank-id="' + e.bankId + '"]');
      if (!cardEl) return;
      cardEl.className = "spxf-bank " + stName;
      if (e.error) cardEl.title = e.error;
      else cardEl.removeAttribute("title");
      const wrapEl = cardEl.querySelector(".spxf-ring-wrap");
      if (wrapEl) wrapEl.classList.toggle("spinning", spinning);
      const fgEl = cardEl.querySelector(".spxf-ring-fg");
      if (fgEl) {
        fgEl.setAttribute("class", "spxf-ring-fg" + (ringClass ? " " + ringClass : ""));
        fgEl.setAttribute("stroke-dashoffset", dashOffset.toFixed(2));
      }
      const cEl = cardEl.querySelector(".spxf-ring-center");
      if (cEl) cEl.textContent = centerTxt;
      const sEl = cardEl.querySelector(".spxf-bank-sub");
      if (sEl) sEl.textContent = subTxt;
      if (e.slotType === "mutable-tail") {
        const tagEl = cardEl.querySelector(".spxf-slot-tag");
        if (tagEl) tagEl.textContent = "mutable-tail · Seq " + (e.seq || 0);
      }
    });

    const displayHot = Math.max(hotSum, snap.hotContextTokens || 0);
    spxfTotalPill.textContent = formatTokensM(displayHot) + " hot · " + warmCount + "/" + entries.length + " prefix banks";
    spxfCancelBtn.style.display = spxfPriming ? "" : "none";
    spxfRewarmBtn.disabled = spxfPriming;
    spxfDisableBtn.disabled = spxfPriming;
    spxfFooterEl.textContent =
      "Staged Context Set · Rolling 60s ITPM: " +
      (fab.rolling60sInputTokens / 1e6).toFixed(2) +
      "M / " +
      (fab.tpmLimitTokensPerMin / 1e6).toFixed(1) +
      "M · Disjoint Prefix Residency · 5m keep-warm";
  }

  async function startSpxfPrime(forceRewarm) {
    if (spxfPriming) return;
    spxfPriming = true;
    spxfCard.classList.add("open");
    spxfCard.style.zIndex = String(++topPanelZ);
    syncSpxfStack();
    if (!chatCard.dataset.dragged) chatCard.classList.remove("open");
    if (!planCard.dataset.dragged) planCard.classList.remove("open");
    if (!drawer.dataset.dragged) drawer.classList.remove("open");
    spxfBtn.classList.add("active", "priming");
    spxfAbortController = new AbortController();
    if (spxfTickTimer) clearInterval(spxfTickTimer);
    spxfTickTimer = setInterval(() => {
      if (spxfCard.classList.contains("open")) renderSpxfPanel(lastStatusSnapshot);
    }, 1000);
    renderSpxfPanel(lastStatusSnapshot);

    try {
      const resp = await fetch("/api/tornus/spxf/prime-stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ forceRewarm: Boolean(forceRewarm) }),
        signal: spxfAbortController.signal,
      });
      if (!resp.ok || !resp.body) {
        throw new Error("SPxF prime stream failed (HTTP " + resp.status + ")");
      }
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\\n\\n");
        buf = parts.pop() || "";
        for (const chunk of parts) {
          const line = chunk.split("\\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          let evt;
          try { evt = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (evt.type === "bank_state" || evt.type === "pace_tick") {
            const prev = spxfLiveMap.get(evt.bankId) || {
              bankId: evt.bankId,
              label: evt.label,
              slotType: evt.bankId === "brain_a" ? "mutable-tail" : "frozen",
            };
            const nextEntry = {
              ...prev,
              label: evt.label || prev.label,
              state: evt.state,
              estTokens: evt.estTokens ?? prev.estTokens,
              measuredTokens: evt.measuredTokens ?? prev.measuredTokens,
              cachePct: evt.cachePct ?? prev.cachePct,
              paceWaitSec: evt.paceWaitSec,
              paceTotalSec: evt.paceTotalSec,
              error: evt.error,
              startedAt: evt.state === "priming" ? (prev.state === "priming" && prev.startedAt ? prev.startedAt : Date.now()) : undefined,
            };
            spxfLiveMap.set(evt.bankId, nextEntry);
            renderSpxfPanel(lastStatusSnapshot);
          } else if (evt.type === "status" && evt.status) {
            renderStatus(evt.status);
          } else if (evt.type === "done" && evt.status) {
            renderStatus(evt.status);
          }
        }
      }
    } catch (err) {
      if (err && err.name !== "AbortError") {
        spxfFooterEl.textContent = "SPxF error: " + (err.message || String(err));
      }
    } finally {
      spxfPriming = false;
      spxfAbortController = null;
      if (spxfTickTimer) {
        clearInterval(spxfTickTimer);
        spxfTickTimer = null;
      }
      spxfBtn.classList.remove("priming");
      try {
        const r = await fetch("/api/tornus/status");
        if (r.ok) renderStatus(await r.json());
      } catch {}
    }
  }

  function renderStatus(st) {
    if (!st) return;
    lastStatusSnapshot = st;
    if (st.hudTheme) applyHudTheme(st.hudTheme);
    const hasSpxf = Boolean(st.fabric && st.fabric.specialistBanksCount > 0);
    const spxfActive = Boolean(hasSpxf && st.fabric.active);
    const brainATok = st.lastMeasuredPromptTokens || st.estContextTokens || 0;
    const displayTok = spxfActive ? (st.hotContextTokens || brainATok) : brainATok;
    const hotBanksCount = spxfActive ? (st.fabric.activeBrains || 1) : 1;
    const suffix =
      spxfActive && hotBanksCount > 1
        ? " tok · SPxF (" + hotBanksCount + " banks)"
        : spxfActive
          ? " tok · SPxF"
          : " tok · " + st.totalFiles + " files";
    animateTokensPill(displayTok, suffix, spxfActive && hotBanksCount > 1);
    spxfBtn.style.display = hasSpxf ? "" : "none";
    spxfBtn.classList.toggle("active", spxfActive);
    spxfBtn.classList.toggle("priming", spxfPriming || Boolean(st.fabric?.priming));
    tokensPill.classList.toggle("clickable", hasSpxf);
    tokensPill.title = hasSpxf ? "Click to open/hide Staged Prefix Fusion (SPxF) prefix banks" : "";
    primeFabricBtn.style.display = hasSpxf ? "" : "none";
    if (hasSpxf && spxfCard.classList.contains("open")) {
      renderSpxfPanel(st);
    }
    updateCacheBadge(st);
    costPill.textContent = "$" + Number(st.totalUsd || 0).toFixed(3);
    currentTier = st.activeTier === "content" ? "content" : "systems";
    tierBtn.textContent = currentTier === "content" ? "Tier: 2A Only" : "Tier: 2A+2B";
    tierBtn.style.borderColor = currentTier === "content" ? "rgba(246, 173, 85, 0.55)" : "rgba(99, 179, 237, 0.45)";
    tierBtn.style.color = currentTier === "content" ? "#fbd38d" : "#bfe3ff";
    keepWarmBtn.textContent = st.autoKeepWarm ? "Keep-Warm: Auto" : "Keep-Warm: Off";
    keepWarmBtn.style.borderColor = st.autoKeepWarm ? "rgba(72, 187, 120, 0.55)" : "";
    const isAutoSpec = st.autoSpec !== false;
    autoSpecBtn.textContent = isAutoSpec ? "Auto-Spec: On" : "Auto-Spec: Off";
    autoSpecBtn.style.borderColor = isAutoSpec ? "rgba(99, 179, 237, 0.55)" : "";
    const isLax = st.guardrails === "relaxed";
    guardrailsBtn.textContent = isLax ? "Guardrails: Lax" : "Guardrails: Auto";
    guardrailsBtn.style.borderColor = isLax ? "rgba(246, 173, 85, 0.7)" : "";
    guardrailsBtn.style.color = isLax ? "#fbd38d" : "";
    if (window.__TORNUS_CORE__ && typeof window.__TORNUS_CORE__.setGuardrailsMode === "function") {
      window.__TORNUS_CORE__.setGuardrailsMode(isLax ? "relaxed" : "auto");
    }
    const fProf = st.fidelityProfile === "performance" || st.fidelityProfile === "cinematic" ? st.fidelityProfile : "balanced";
    currentFidelityProfile = fProf;
    const fLabel = fProf === "performance" ? "Fast" : fProf === "cinematic" ? "Ultra" : "Balanced";
    fidelityBtn.textContent = "Detail: " + fLabel;
    fidelityBtn.style.borderColor = fProf === "cinematic" ? "rgba(246, 173, 85, 0.7)" : fProf === "performance" ? "rgba(72, 187, 120, 0.65)" : "rgba(125, 211, 252, 0.45)";
    fidelityBtn.style.color = fProf === "cinematic" ? "#fbd38d" : fProf === "performance" ? "#9ae6b4" : "#bae6fd";
    fidelityOptBtns.forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-fidelity") === fProf);
    });
    if (window.__TORNUS_CORE__ && typeof window.__TORNUS_CORE__.setFidelityProfile === "function") {
      window.__TORNUS_CORE__.setFidelityProfile(fProf);
    }
    saveBtn.disabled = busy || !st.unsavedMutations;
    saveBtn.textContent = st.unsavedMutations ? "Save (" + st.unsavedMutations + ")" : "Save";
    undoBtn.disabled = busy || !st.totalMutations;

    const l1 = st.layers?.layer1_capability;
    const l2b = st.layers?.layer2b_systems;
    const l2a = st.layers?.layer2a_content;
    const ex = st.excludedStats;
    const fab = st.fabric;
    const spec = st.specialist;
    const fabricRows =
      fab && fab.banks && fab.banks.length > 0
        ? \`<div class="layer-row"><span class="muted">SPxF Staged Context Set (\${fab.active ? fab.activeBrains + "/" + fab.totalBrains + " hot" : "standby · " + fab.totalBrains + " banks"} · ITPM \${fab.tpmUtilizationPct}%)</span><span class="mono">\${(fab.hotContextPoolTokens / 1e6).toFixed(2)}M / \${(fab.combinedContextPoolTokens / 1e6).toFixed(2)}M</span></div>\` +
          fab.banks
            .map((b) => \`<div class="layer-row"><span class="muted">↳ \${escapeHtml(b.label)} [frozen]</span><span class="mono">\${(((b.status.lastMeasuredPromptTokens || b.status.estTokens) / 1e6)).toFixed(2)}M · \${b.status.primed ? b.status.lastCachePct.toFixed(1) + "%" : "standby"}</span></div>\`)
            .join("")
        : spec
          ? \`<div class="layer-row"><span class="muted">SPxF Prefix Bank (\${escapeHtml(spec.label)})</span><span class="mono">\${(((spec.lastMeasuredPromptTokens || spec.estTokens) / 1e6)).toFixed(2)}M tok · \${spec.primed ? spec.lastCachePct.toFixed(1) + "% cache" : "cold"}</span></div>\`
          : "";
    layersContent.innerHTML = \`
      <div class="layer-row"><span class="muted">Layer 0 (Excluded substrate)</span><span class="mono">0 tok (\${ex?.filesSkipped ?? 0} skipped)</span></div>
      <div class="layer-row"><span class="muted">Layer 1 (Frozen engine/invariants)</span><span class="mono">\${((l1?.estTokens ?? 0)/1e6).toFixed(2)}M tok (\${l1?.files ?? 0} files)</span></div>
      <div class="layer-row"><span class="muted">Layer 2B (Systems · \${currentTier === "systems" ? "UNLOCKED" : "LOCKED"})</span><span class="mono">\${((l2b?.estTokens ?? 0)/1e3).toFixed(1)}K tok (\${l2b?.files ?? 0} files)</span></div>
      <div class="layer-row"><span class="muted">Layer 2A (Content & UI · OPEN)</span><span class="mono">\${((l2a?.estTokens ?? 0)/1e3).toFixed(1)}K tok (\${l2a?.files ?? 0} files)</span></div>
      \${fabricRows}
      <div class="layer-row"><span class="muted">Manifest / Adapter</span><span class="mono">\${escapeHtml(st.manifestName || "auto")} · \${escapeHtml(st.adapterKind || "vite")}</span></div>
      <div class="layer-row"><span class="muted">Turn-1 Prefix Hash</span><span class="mono">\${st.prefixHash}</span></div>
      <div class="layer-row"><span class="muted">System-2 + System-1</span><span class="mono">\${st.model} + \${st.snapModel} (\${st.snapTotalCalls || 0} routes)</span></div>
      <div class="layer-row"><span class="muted">Verified SubQ Rates</span><span class="mono">Savant $0.10/$0.01/$0.50 · Snap $0.04/$0 /M</span></div>
      <div class="layer-row"><span class="muted">Avg Warm Mutation</span><span class="mono">\${st.avgWarmMs ? (st.avgWarmMs/1000).toFixed(1) + "s" : "—"} · 0 grep turns</span></div>
      <div class="layer-row"><span class="muted">Layer-1 Safety Rails</span><span class="mono">\${isLax ? "LAX mode (watchdog relaxed · 3x soft quotas)" : "AUTO (18ms watchdog · 120 obj · 64 bodies · 8 timers)"}</span></div>
    \`;

    if (!st.history || st.history.length === 0) {
      historyContent.innerHTML = '<div class="muted">No live mutations yet. Speak or click a prompt chip below.</div>';
    } else {
      historyContent.innerHTML = st.history
        .slice()
        .reverse()
        .map((h) => \`
          <div class="history-item">
            <div style="font-weight:600;color:#fff;">#\${h.id} · \${escapeHtml(h.summary)}</div>
            <div class="muted">"\${escapeHtml(h.instruction)}"</div>
            <div class="history-meta mono">
              <span>\${(h.elapsedMs/1000).toFixed(1)}s</span>
              <span>\${h.usage.cachePct.toFixed(2)}% cache</span>
              <span>$\${h.usage.estimatedUsd.toFixed(4)}</span>
              <span>\${h.filesChanged.length} file(s)</span>
              \${h.snapRoute ? '<span style="color:#c4b5fd;">SNAP ' + h.snapRoute.latencyMs + 'ms: ' + escapeHtml(h.snapRoute.scope) + '</span>' : ''}
              \${h.specExpanded ? '<span style="color:#90cdf4;">Auto-Spec ' + (h.specExpanded.elapsedMs/1000).toFixed(1) + 's</span>' : ''}
              \${h.specialistConsulted ? '<span style="color:#7dd3fc;">SPxF ' + escapeHtml(h.specialistConsulted.label || "Bank") + ' ' + h.specialistConsulted.cachePct.toFixed(0) + '%</span>' : ''}
              \${h.selfRepaired ? '<span style="color:#fbd38d;">pre-commit repaired</span>' : ''}
              \${h.autoHealed ? '<span style="color:#9ae6b4;">runtime auto-healed</span>' : ''}
            </div>
            <div class="mono muted" style="font-size:10px;">\${h.diffs.map(d => escapeHtml(d.op + " " + d.path + " (" + d.preview + ")")).join(" · ")}</div>
          </div>
        \`)
        .join("");
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  async function refreshStatus() {
    try {
      const r = await fetch("/api/tornus/status");
      if (r.ok) {
        const snap = await r.json();
        renderStatus(snap);
        if (snap.mutationInFlight && !busy) {
          void streamSsePost("/api/tornus/mutate/stream", null, "Resuming in-flight live build...");
        }
      }
    } catch {
      // ignore during startup
    }
  }

  async function streamSsePost(url, body, defaultPhase) {
    if (busy) return;
    busy = true;
    sendBtn.disabled = true;
    primeBtn.disabled = true;
    saveBtn.disabled = true;
    undoBtn.disabled = true;
    const isPrimeCall = typeof url === "string" && url.includes("/prime");
    startDonut(progressEstMs, defaultPhase, { deterministic: isPrimeCall });
    snapRoutePill.style.display = "none";

    let reasoningBuf = "";
    let turnConsultedBank = null;
    let stageHmrMarkMs = performance.now();
    if (wrapHmrSyncTimer) {
      window.clearTimeout(wrapHmrSyncTimer);
      wrapHmrSyncTimer = null;
    }
    activeAbortController = new AbortController();
    try {
      const resp =
        body === null
          ? await fetch(url, { method: "GET", signal: activeAbortController.signal })
          : await fetch(url, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
              signal: activeAbortController.signal,
            });
      if (!resp.ok || !resp.body) {
        const txt = await resp.text();
        throw new Error(txt || "HTTP " + resp.status);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let finishedOk = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\\n\\n");
        buf = parts.pop() || "";
        for (const frame of parts) {
          const line = frame.split("\\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          let evt;
          try {
            evt = JSON.parse(line.slice(5).trim());
          } catch {
            continue;
          }
          if (evt.type === "snap_route" && evt.route) {
            const rt = evt.route;
            const showSnap = !lastStatusSnapshot?.hudTheme || lastStatusSnapshot.hudTheme.showSnapRoutePill !== false;
            if (showSnap) {
              const pct = Math.round((rt.scopeConfidence || 0) * 100);
              const escalated = Boolean(rt.escalatedToSavant || (rt.scopeConfidence || 0) < 0.9);
              snapRoutePill.textContent = escalated
                ? "SNAP " + rt.latencyMs + "ms · escalated (" + pct + "% < 90%)"
                : "SNAP " + rt.latencyMs + "ms · " + rt.scope + " (" + pct + "%)";
              snapRoutePill.style.display = "";
            }
            if (!isPrimeCall) setProgressMicroPhase("think", "Thinking…");
          } else if (evt.type === "spec_expanded") {
            const stTag = evt.totalStages > 1 ? " · " + evt.totalStages + " progressive stages" : "";
            progressPhase.textContent = "Auto-Spec compiled: " + (evt.title || "Implementation Brief") + stTag + " (" + ((evt.elapsedMs || 0) / 1000).toFixed(1) + "s)";
            thoughtStream.textContent = "Spec: " + String(evt.brief || "").slice(0, 220) + "...";
          } else if (evt.type === "plan" && Array.isArray(evt.stages)) {
            activePlanStages = evt.stages.map((s) => ({ ...s, done: false }));
            activeStageIdx = 1;
            renderStageStrip();
          } else if (evt.type === "stage_start") {
            activeStageIdx = evt.stageIndex || 1;
            reasoningBuf = "";
            progressStart = performance.now();
            progressLiveFrac = 0.08;
            stageHmrMarkMs = performance.now();
            renderStageStrip();
            if (!isPrimeCall) setProgressMicroPhase("think", "Stage " + activeStageIdx + " · Thinking…");
            progressPhase.textContent = "Stage " + evt.stageIndex + "/" + evt.totalStages + ": " + (evt.title || "Building...");
            if (evt.goal) thoughtStream.textContent = "Goal: " + evt.goal;
          } else if (evt.type === "stage_done") {
            for (const s of activePlanStages) {
              if (s.index <= (evt.stageIndex || 0)) s.done = true;
            }
            renderStageStrip();
            if (evt.status) renderStatus(evt.status);
            const sRec = evt.record;
            thoughtStream.textContent =
              "✓ Stage " + evt.stageIndex + "/" + evt.totalStages + " live! " +
              (sRec ? (sRec.spokenReply || sRec.summary || "") + " (" + sRec.usage.cachePct.toFixed(1) + "% cached, $" + sRec.usage.estimatedUsd.toFixed(4) + ")" : "");
          } else if (evt.type === "grounding" && evt.grounding) {
            const g = evt.grounding;
            const bits = [];
            if (g.sceneIntent === "replace_world") bits.push("Replace Starter (Undo restores)");
            if (Array.isArray(g.references) && g.references.length > 0) {
              bits.push(g.references.length + " ref(s): " + g.references.map((r) => r.title).join(", "));
            }
            if (Array.isArray(g.assets) && g.assets.length > 0) {
              bits.push(g.assets.length + " cached CC0 asset(s)");
            }
            if (bits.length > 0) {
              thoughtStream.textContent = "Grounded: " + bits.join(" · ");
            }
          } else if (evt.type === "hud_theme" && evt.theme) {
            applyHudTheme(evt.theme);
          } else if (evt.type === "phase") {
            donutFg.classList.remove("warn");
            progressPhase.textContent = evt.message || evt.phase;
            const prevConsult = activeConsultingBankId;
            activeConsultingBankId = evt.phase === "specialist" && evt.bankId ? evt.bankId : null;
            if (evt.phase === "specialist_abstain") {
              turnConsultedBank = null;
            } else if (activeConsultingBankId) {
              const liveB = spxfLiveMap.get(activeConsultingBankId);
              const snapB = lastStatusSnapshot?.fabric?.banks?.find((b) => b.id === activeConsultingBankId);
              turnConsultedBank = {
                id: activeConsultingBankId,
                label: liveB?.label || snapB?.label || activeConsultingBankId,
                tokens:
                  liveB?.measuredTokens ||
                  snapB?.status?.lastMeasuredPromptTokens ||
                  liveB?.estTokens ||
                  snapB?.status?.estTokens ||
                  0,
              };
            }
            if (prevConsult !== activeConsultingBankId && spxfCard.classList.contains("open")) {
              renderSpxfPanel(lastStatusSnapshot);
            }
            if (isPrimeCall && evt.estimatedMs) {
              progressEstMs = evt.estimatedMs;
              progressEta.textContent = fmtEtaRange(evt.estimatedMinMs, evt.estimatedMaxMs, evt.estimatedMs);
            } else if (!isPrimeCall) {
              if (evt.phase === "verifying") {
                setProgressMicroPhase("verify", "Verifying (tsc)", 0.94);
              } else if (evt.phase === "streaming") {
                setProgressMicroPhase("code", "Writing code…", Math.max(progressLiveFrac, 0.58));
              } else if (evt.phase === "specialist") {
                setProgressMicroPhase("think", "Consulting bank…");
              } else if (evt.phase === "repairing") {
                setProgressMicroPhase("think", "Self-repair…");
              } else if (evt.phase === "reasoning" || evt.phase === "prefilling") {
                setProgressMicroPhase("think", "Thinking…");
              } else if (evt.phase === "grounding" || evt.phase === "spec" || evt.phase === "hud_shaping") {
                setProgressMicroPhase("route", evt.phase === "spec" ? "Planning…" : "Routing…");
              }
            }
          } else if (evt.type === "retry") {
            donutFg.classList.add("warn");
            progressPhase.textContent = "Upstream retry #" + evt.attempt + " (waiting " + Math.round((evt.waitMs || 2000) / 1000) + "s)...";
            thoughtStream.textContent = "Transient upstream issue (" + (evt.reason || "rate limit/timeout") + ") — retrying automatically...";
          } else if (evt.type === "reasoning") {
            reasoningBuf += evt.text;
            const tail = reasoningBuf.replace(/\\s+/g, " ").trim().slice(-140);
            thoughtStream.textContent = "Savant thinking: " + tail;
            if (!isPrimeCall) setProgressMicroPhase("think", "Thinking…");
          } else if (evt.type === "reasoning_progress") {
            if (!isPrimeCall) {
              const stNum = Number(evt.tokens || 0);
              const tokBadge = stNum >= 1000 ? (stNum / 1000).toFixed(1) + "K steps" : stNum > 0 ? stNum + " steps" : "";
              setProgressMicroPhase("think", tokBadge ? "Thinking · " + tokBadge : "Thinking…");
            }
            if (!reasoningBuf) {
              const sec = ((evt.elapsedMs || 0) / 1000).toFixed(0);
              const ctxTok = lastStatusSnapshot ? (lastStatusSnapshot.lastMeasuredPromptTokens || lastStatusSnapshot.estContextTokens || 0) : 0;
              const ctxLabel = ctxTok >= 100_000 ? (ctxTok / 1_000_000).toFixed(2) + "M" : "full";
              const steps = Number(evt.tokens || 0).toLocaleString();
              if (turnConsultedBank) {
                const bTok = turnConsultedBank.tokens >= 100_000 ? " (" + (turnConsultedBank.tokens / 1_000_000).toFixed(2) + "M)" : "";
                thoughtStream.textContent =
                  "Brain A (" + ctxLabel + ") fusing SpecialistBrief from " + turnConsultedBank.label + bTok + " (" + steps + " steps · " + sec + "s)...";
              } else if (lastStatusSnapshot?.fabric?.active && (lastStatusSnapshot.fabric.activeBrains || 1) > 1) {
                const hotLabel = ((lastStatusSnapshot.hotContextTokens || 0) / 1_000_000).toFixed(2) + "M";
                thoughtStream.textContent =
                  "Brain A thinking over " + ctxLabel + " live code (" + hotLabel + " SPxF set warm · " + steps + " steps · " + sec + "s)...";
              } else {
                thoughtStream.textContent = "Savant thinking over " + ctxLabel + " context (" + steps + " thinking steps · " + sec + "s)...";
              }
            }
          } else if (evt.type === "content") {
            const kChars = evt.chars >= 1000 ? (evt.chars / 1000).toFixed(1) + "K" : String(evt.chars);
            const codeFrac = 0.58 + 0.30 * (1 - Math.exp(-(evt.chars || 0) / 9000));
            if (!isPrimeCall) {
              setProgressMicroPhase("code", "Writing · " + kChars + " chars", codeFrac);
            } else {
              progressEta.textContent = "Streaming · " + kChars + " chars";
            }
            thoughtStream.textContent = "Streaming verified Tornus patch (" + evt.chars + " chars)...";
          } else if (evt.type === "repair") {
            donutFg.classList.add("warn");
            if (!isPrimeCall) setProgressMicroPhase("think", "Self-repair…");
            thoughtStream.textContent = "Verifier caught: " + String(evt.error || "validation issue").slice(0, 240);
          } else if (evt.type === "done") {
            activeConsultingBankId = null;
            finishedOk = true;
            for (const s of activePlanStages) s.done = true;
            renderStageStrip();
            renderStatus(evt.status);
            const rec = evt.record;
            const summaryLine = rec
              ? \`Hot-swapped \${rec.filesChanged.length} file(s) · \${rec.usage.cachePct.toFixed(2)}% cached · $\${rec.usage.estimatedUsd.toFixed(4)}\`
              : "Turn-1 prefix primed in Savant KV cache!";
            finishDonut(true, rec ? rec.spokenReply : "Cache Primed", summaryLine);
            if (rec && !(body && body.isAutoHeal) && Array.isArray(rec.filesChanged) && rec.filesChanged.length > 0) {
              armPostHmrWatch(rec.filesChanged);
            }
            if (rec && Array.isArray(rec.filesChanged) && rec.filesChanged.length > 0) {
              const commitMarkMs = Math.max(stageHmrMarkMs, performance.now() - 1200);
              armWrapHmrDeliveryCheck(commitMarkMs, rec.filesChanged, "mut:" + (rec.id ?? Date.now()));
            }
          } else if (evt.type === "error") {
            activeConsultingBankId = null;
            throw new Error(evt.message || "Mutation failed");
          }
        }
      }
      if (!finishedOk) {
        await refreshStatus();
        finishDonut(true, "Completed", "Live update applied.");
      }
    } catch (err) {
      if (pageUnloading) return;
      const isAbort = err && err.name === "AbortError";
      const isPrime = typeof url === "string" && url.includes("/prime");
      const errLabel = isAbort ? "Cancelled" : isPrime ? "Prime error" : "Mutation error";
      const errDetail = isAbort
        ? "Request cancelled by user."
        : err instanceof Error && err.message === "Failed to fetch"
          ? "Could not reach local Tornus server (if it just restarted, refresh and try again)."
          : (err instanceof Error ? err.message : String(err));
      finishDonut(false, errLabel, errDetail);
    } finally {
      activeAbortController = null;
      busy = false;
      sendBtn.disabled = false;
      primeBtn.disabled = false;
      if (!pageUnloading) await refreshStatus();
    }
  }

  // Universal Live Runtime Observer & Post-HMR Self-Healing (works identically in Mode 1 AND any wrapped Mode 2 app)
  const runtimeErrorLog = [];
  let pageUnloading = false;
  window.addEventListener("beforeunload", () => { pageUnloading = true; });
  let postHmrWatchUntil = 0;
  let lastMutationFiles = [];
  let autoHealedForLastTurn = false;
  let postHmrErrors = [];
  let postHmrTimer = null;
  let postHmrVisualTimer = null;
  let wrapHmrSyncTimer = null;

  function recordRuntimeError(source, message, file) {
    const cleanMsg = String(message || "Unknown runtime error").slice(0, 320);
    if (cleanMsg.includes("tornus-hud-host") || cleanMsg.includes("/@tornus/hud.js")) return;
    const entry = {
      timestamp: Date.now(),
      source: String(source || "runtime"),
      message: cleanMsg,
      ...(file ? { file: String(file).slice(0, 140) } : {}),
    };
    runtimeErrorLog.push(entry);
    if (runtimeErrorLog.length > 10) runtimeErrorLog.shift();

    lastRuntimeErr = { moduleId: entry.source, message: entry.message, file: entry.file };
    errText.textContent = "Runtime error (" + entry.source + "): " + entry.message;
    errToast.classList.add("show");

    // If this exception fired right after Vite HMR hot-swapped a new patch, trigger 1 automatic warm-cached self-heal!
    if (Date.now() <= postHmrWatchUntil && !autoHealedForLastTurn) {
      postHmrErrors.push(entry);
      if (!postHmrTimer) {
        postHmrTimer = window.setTimeout(() => {
          postHmrTimer = null;
          if (autoHealedForLastTurn || postHmrErrors.length === 0 || busy) return;
          autoHealedForLastTurn = true;
          const batch = postHmrErrors.splice(0, 4);
          errToast.classList.remove("show");
          const details = batch.map((e) => "[" + e.source + "] " + e.message + (e.file ? " (" + e.file + ")" : "")).join("; ");
          void submitInstruction(
            "Post-HMR runtime self-heal: after applying your previous change to [" +
              lastMutationFiles.join(", ") +
              "], the live running app threw: " +
              details +
              ". Fix the root cause cleanly without breaking existing features.",
            { isAutoHeal: true }
          );
        }, 450);
      }
    }
  }

  /**
   * Generalizable Post-HMR Visual Sanity Probe (<2ms local pixel check, zero API cost on healthy frames):
   * Detects dead opaque solid-monochrome viewports (e.g. a background/frame painted AFTER the scene,
   * an offscreen buffer cleared & blitted onto itself, or a silent WebGL shader compile failure rendering
   * solid black) while safely ignoring transparent overlays (avgAlpha < 240) and blank whiteboards.
   */
  // Universal <1ms HiDPI <canvas> replaced-element guard:
  // When an absolute/fixed overlay <canvas> sets backing-store canvas.width = w * dpr
  // without explicit CSS width/height, CSS renders it at dpr* viewport size on Retina displays,
  // shifting visuals diagonally away from pointer coordinates. Clamp it safely to its container box.
  function clampHiDpiCanvasBlowout() {
    const dpr = window.devicePixelRatio || 1;
    if (dpr <= 1.25) return 0;
    let fixed = 0;
    const canvases = document.querySelectorAll("canvas");
    for (let i = 0; i < canvases.length; i++) {
      const c = canvases[i];
      if (c.closest("#tornus-hud-host")) continue;
      if (c.style.width || c.style.height) continue;
      const st = window.getComputedStyle(c);
      if (st.display === "none" || (st.position !== "absolute" && st.position !== "fixed")) continue;
      const parent = c.parentElement;
      const refW = parent ? parent.getBoundingClientRect().width : window.innerWidth;
      const refH = parent ? parent.getBoundingClientRect().height : window.innerHeight;
      if (refW < 120 || refH < 80) continue;
      const rect = c.getBoundingClientRect();
      const matchesBuf = Math.abs(rect.width - c.width) <= 4 && Math.abs(rect.height - c.height) <= 4;
      const scaledByDpr =
        Math.abs(c.width - refW * dpr) <= refW * dpr * 0.15 &&
        Math.abs(c.height - refH * dpr) <= refH * dpr * 0.15;
      if (matchesBuf && scaledByDpr && rect.width > refW * 1.2 && rect.height > refH * 1.2) {
        c.style.width = "100%";
        c.style.height = "100%";
        fixed++;
      }
    }
    return fixed;
  }

  // Universal <1ms Tornus bottom-dock occlusion guard:
  // If generated app/game HUD controls (e.g. a bottom verb/toolbar strip) are positioned
  // right behind Tornus's own bottom-center prompt dock, lift them cleanly above the dock.
  function liftDockOccludedUi() {
    if (!dockEl || !document.body) return 0;
    const dr = dockEl.getBoundingClientRect();
    if (dr.width < 80 || dr.height < 24 || dr.top < window.innerHeight * 0.5) return 0;
    let dLeft = dr.left;
    let dRight = dr.right;
    let dTop = dr.top;
    let dBottom = dr.bottom;
    if (telemetryBar) {
      const tr = telemetryBar.getBoundingClientRect();
      if (tr.width >= 80 && tr.height >= 20 && tr.top >= window.innerHeight * 0.5) {
        dLeft = Math.min(dLeft, tr.left);
        dRight = Math.max(dRight, tr.right);
        dTop = Math.min(dTop, tr.top);
        dBottom = Math.max(dBottom, tr.bottom);
      }
    }
    const clearance = Math.ceil(window.innerHeight - dTop + 14);
    let lifted = 0;
    const candidates = document.body.querySelectorAll("div, nav, footer, section, aside");
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      if (el.id === "tornus-hud-host" || el.closest("#tornus-hud-host")) continue;
      if (el.dataset && el.dataset.tornusDockLifted === "1") continue;
      const st = window.getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || st.pointerEvents === "none") continue;
      if (st.position !== "fixed" && st.position !== "absolute") continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 60 || rect.width > window.innerWidth * 0.88 || rect.height < 24 || rect.height > 180) continue;
      const overlapX = Math.min(rect.right, dRight) - Math.max(rect.left, dLeft);
      const overlapY = Math.min(rect.bottom, dBottom) - Math.max(rect.top, dTop);
      if (overlapX < 28 || overlapY < 12) continue;
      if (!el.querySelector('button, input, select, textarea, [role="button"]')) continue;
      // Avoid lifting nested descendants if an outer positioned container already qualifies
      const parentPos = el.parentElement && el.parentElement !== document.body ? window.getComputedStyle(el.parentElement) : null;
      if (parentPos && (parentPos.position === "fixed" || parentPos.position === "absolute") && parentPos.pointerEvents !== "none") {
        const pr = el.parentElement.getBoundingClientRect();
        if (pr.height <= 200 && pr.width <= window.innerWidth * 0.88) continue;
      }
      el.style.bottom = clearance + "px";
      el.style.top = "auto";
      if (el.dataset) el.dataset.tornusDockLifted = "1";
      lifted++;
    }
    return lifted;
  }

  function probePostHmrVisualSanity() {
    clampHiDpiCanvasBlowout();
    liftDockOccludedUi();
    if (autoHealedForLastTurn || busy || pageUnloading || lastMutationFiles.length === 0) return;
    const probeCanvas = document.createElement("canvas");
    probeCanvas.width = 10;
    probeCanvas.height = 10;
    const pctx = probeCanvas.getContext("2d", { willReadFrequently: true });
    if (!pctx) return;

    const getEffectiveZ = (el) => {
      let cur = el;
      let ownZ = Number.parseInt(window.getComputedStyle(el).zIndex, 10);
      if (Number.isNaN(ownZ)) ownZ = 0;
      let topCtxZ = ownZ;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        const st = window.getComputedStyle(cur);
        const z = Number.parseInt(st.zIndex, 10);
        if (st.position !== "static" && !Number.isNaN(z)) {
          topCtxZ = z;
        }
        cur = cur.parentElement;
      }
      return topCtxZ;
    };

    const canvases = Array.from(document.querySelectorAll("canvas"));
    const measuredCanvases = [];
    for (let ci = 0; ci < canvases.length; ci++) {
      const c = canvases[ci];
      if (c.closest("#tornus-hud-host")) continue;
      const style = window.getComputedStyle(c);
      if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity || "1") < 0.05) continue;
      const rect = c.getBoundingClientRect();
      if (rect.width < 240 || rect.height < 180) continue;
      if (c.width < 32 || c.height < 32) continue;

      try {
        pctx.clearRect(0, 0, 10, 10);
        pctx.drawImage(c, 0, 0, 10, 10);
        const data = pctx.getImageData(0, 0, 10, 10).data;
        let sumR = 0, sumG = 0, sumB = 0, sumA = 0, maxA = 0, n = 0;
        const samples = [];
        const buckets = new Set();
        // Sample interior 8x8 grid (x=1..8, y=1..8) so decorative outer borders/frames don't mask a blank interior
        for (let y = 1; y <= 8; y++) {
          for (let x = 1; x <= 8; x++) {
            const idx = (y * 10 + x) * 4;
            const r = data[idx], g = data[idx + 1], b = data[idx + 2], a = data[idx + 3];
            sumR += r; sumG += g; sumB += b; sumA += a; n++;
            if (a > maxA) maxA = a;
            samples.push([r, g, b]);
            buckets.add((r >> 3) + "," + (g >> 3) + "," + (b >> 3));
          }
        }
        const avgA = sumA / Math.max(1, n);
        const ownZ = Number.parseInt(style.zIndex, 10);
        measuredCanvases.push({
          cls: typeof c.className === "string" ? c.className.trim().slice(0, 48) : "",
          rect,
          ownZ: Number.isNaN(ownZ) ? 0 : ownZ,
          effectiveZ: getEffectiveZ(c),
          domOrder: ci,
          avgA,
          maxA,
          pointerEvents: style.pointerEvents || "auto",
        });
        // Transparent overlays & default preserveDrawingBuffer:false WebGL canvases return avgA ~= 0 -> skip monochrome check!
        if (avgA < 240) continue;
        const meanR = sumR / n, meanG = sumG / n, meanB = sumB / n;
        // Skip deliberately blank pure-white drawing boards in wrap mode
        if (MODE === "wrap" && meanR > 246 && meanG > 246 && meanB > 246) continue;

        let varR = 0, varG = 0, varB = 0;
        for (const [r, g, b] of samples) {
          varR += (r - meanR) * (r - meanR);
          varG += (g - meanG) * (g - meanG);
          varB += (b - meanB) * (b - meanB);
        }
        const maxStd = Math.sqrt(Math.max(varR, varG, varB) / Math.max(1, n));
        if (maxStd < 1.8 && buckets.size <= 2) {
          const hex =
            "#" +
            [meanR, meanG, meanB]
              .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"))
              .join("");
          autoHealedForLastTurn = true;
          void submitInstruction(
            "Post-HMR visual sanity self-heal: after applying your previous change to [" +
              lastMutationFiles.join(", ") +
              "], the active viewport canvas (" +
              Math.round(rect.width) +
              "x" +
              Math.round(rect.height) +
              ") rendered as a completely flat solid opaque color (" +
              hex +
              ", interior pixel variance=" +
              maxStd.toFixed(2) +
              "). Search your file for which function fills that exact color (" +
              hex +
              ") or an opaque panel/frame rectangle AFTER drawImage/scene rendering and move it BEFORE the viewport blit, verify you keep any static background on a separate offscreen canvas from the cleared composite buffer, and check for silent shader/render failures so the live visuals render clearly inside the viewport.",
            { isAutoHeal: true }
          );
          return;
        }
      } catch {
        // Ignore cross-origin tainted canvases
      }
    }

    // Universal occluded-overlay check: detect a transparent overlay <canvas> buried behind an opaque host <canvas>
    if (!autoHealedForLastTurn && measuredCanvases.length >= 2) {
      const opaques = measuredCanvases.filter((m) => m.avgA >= 240);
      const overlays = measuredCanvases.filter(
        (m) => m.avgA < 240 && (m.maxA > 0 || m.pointerEvents === "none")
      );
      for (const ov of overlays) {
        const blocker = opaques.find((op) => {
          if (!rectsOverlap(ov.rect, op.rect)) return false;
          const overlapW = Math.max(0, Math.min(ov.rect.right, op.rect.right) - Math.max(ov.rect.left, op.rect.left));
          const overlapH = Math.max(0, Math.min(ov.rect.bottom, op.rect.bottom) - Math.max(ov.rect.top, op.rect.top));
          const cov = (overlapW * overlapH) / Math.max(1, ov.rect.width * ov.rect.height);
          if (cov < 0.7) return false;
          return ov.effectiveZ < op.effectiveZ || (ov.effectiveZ === op.effectiveZ && ov.domOrder < op.domOrder);
        });
        if (blocker) {
          autoHealedForLastTurn = true;
          void submitInstruction(
            "Post-HMR visual sanity self-heal: after applying your previous change to [" +
              lastMutationFiles.join(", ") +
              "], the overlay <canvas> (" +
              (ov.cls || "overlay canvas") +
              ", z-index=" +
              ov.ownZ +
              ") is occluded behind the host app's opaque <canvas> (" +
              (blocker.cls || "host canvas") +
              ", z-index=" +
              blocker.ownZ +
              "). Raise the overlay <canvas> z-index strictly above " +
              blocker.effectiveZ +
              " (e.g., z-index: " +
              (blocker.effectiveZ + 2) +
              ", still below interactive UI controls) so the live overlay visuals are visible on screen.",
            { isAutoHeal: true }
          );
          return;
        }
      }
    }

    // Universal dead-pointer check: catch interactive elements (cursor: grab/grabbing) silently inheriting pointer-events: none from an overlay wrapper
    if (!autoHealedForLastTurn && document.body) {
      const allNodes = document.body.querySelectorAll("*");
      for (let i = 0; i < allNodes.length; i++) {
        const el = allNodes[i];
        if (el.id === "tornus-hud-host" || el.closest("#tornus-hud-host")) continue;
        if (el.disabled || el.getAttribute("aria-disabled") === "true") continue;
        if (el.closest("button, a, label")) continue;
        const st = window.getComputedStyle(el);
        if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity || "1") < 0.1) continue;
        if (st.pointerEvents !== "none") continue;
        if (st.cursor !== "grab" && st.cursor !== "grabbing") continue;
        const parentSt = el.parentElement ? window.getComputedStyle(el.parentElement) : null;
        if (!parentSt || parentSt.pointerEvents !== "none") continue;
        const r = el.getBoundingClientRect();
        if (r.width < 20 || r.height < 16) continue;
        const cls = typeof el.className === "string" ? el.className.trim() : (el.getAttribute("class") || "");
        autoHealedForLastTurn = true;
        void submitInstruction(
          "Post-HMR visual sanity self-heal: after applying your previous change to [" +
            lastMutationFiles.join(", ") +
            "], interactive element (<" +
            el.tagName.toLowerCase() +
            (cls ? ' class="' + cls.slice(0, 60) + '"' : "") +
            ">, cursor=" +
            st.cursor +
            ") inherited pointer-events: none from an overlay wrapper, making it impossible for the user to grab or drag. Set explicit pointer-events: auto on that interactive surface/element (or wire capture-phase pointer listeners on the interactive canvas/window) so grabbing and dragging work immediately.",
          { isAutoHeal: true }
        );
        return;
      }
    }
  }

  function armWrapHmrDeliveryCheck(sincePerfMs, filesChanged, syncKey) {
    if (${JSON.stringify(mode)} !== "wrap") return;
    if (!Array.isArray(filesChanged) || filesChanged.length === 0) return;
    const hasFrontendFile = filesChanged.some((f) =>
      /\\.(m?[jt]sx?|css|scss|less|sass|html|vue|svelte)$/i.test(String(f || ""))
    );
    if (!hasFrontendFile) return;
    try {
      if (window.sessionStorage.getItem("tornus_wrap_hmr_synced") === syncKey) return;
    } catch {
      // ignore storage restrictions
    }
    if (wrapHmrSyncTimer) {
      window.clearTimeout(wrapHmrSyncTimer);
      wrapHmrSyncTimer = null;
    }
    wrapHmrSyncTimer = window.setTimeout(() => {
      wrapHmrSyncTimer = null;
      if (pageUnloading || busy) return;
      const entries =
        typeof performance !== "undefined" && typeof performance.getEntriesByType === "function"
          ? performance.getEntriesByType("resource")
          : [];
      const basenames = filesChanged
        .map((f) => String(f || "").split(/[\\\\/]/).pop() || "")
        .filter((b) => b.length >= 3);
      const sawHmrFetch = entries.some((entry) => {
        if (!entry || typeof entry.startTime !== "number" || entry.startTime < sincePerfMs) return false;
        const name = String(entry.name || "");
        if (!name || name.includes("/api/tornus/") || name.includes("/@tornus/")) return false;
        if (/([?&]t=\\d+|hot-update)/i.test(name)) return true;
        return basenames.some((b) => name.includes(b));
      });
      if (sawHmrFetch) return;
      try {
        window.sessionStorage.setItem("tornus_wrap_hmr_synced", syncKey);
      } catch {
        // ignore
      }
      progressCard.classList.add("active");
      progressPhase.textContent = "Syncing updated module...";
      thoughtStream.textContent =
        "External dev server did not push HMR for workspace file — reloading live view cleanly...";
      window.setTimeout(() => {
        if (!pageUnloading) window.location.reload();
      }, 350);
    }, 2000);
  }

  function armPostHmrWatch(filesChanged) {
    lastMutationFiles = filesChanged.slice(0, 8);
    autoHealedForLastTurn = false;
    postHmrErrors = [];
    postHmrWatchUntil = Date.now() + 2600;
    if (postHmrVisualTimer) {
      window.clearTimeout(postHmrVisualTimer);
      postHmrVisualTimer = null;
    }
    postHmrVisualTimer = window.setTimeout(() => {
      postHmrVisualTimer = null;
      probePostHmrVisualSanity();
    }, 1700);
  }

  function rectsOverlap(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  // Lightweight universal FPS sampler (works in Mode 1 3D worlds AND any Mode 2 wrapped web app)
  let sampledFps = 60;
  let fpsFrameCount = 0;
  let fpsWindowT0 = performance.now();
  (function sampleFpsLoop(now) {
    fpsFrameCount++;
    if (now - fpsWindowT0 >= 1000) {
      sampledFps = Math.round((fpsFrameCount * 1000) / Math.max(1, now - fpsWindowT0));
      fpsFrameCount = 0;
      fpsWindowT0 = now;
    }
    requestAnimationFrame(sampleFpsLoop);
  })(performance.now());

  // Publish live CSS custom properties reserving Tornus's top-right pill and bottom prompt dock
  // so generated Mode 1 & Mode 2 overlays/sidebars can stay clear of Tornus chrome automatically.
  function syncChromeReservationVars() {
    if (typeof document === "undefined" || !document.documentElement) return;
    const rootStyle = document.documentElement.style;
    const vh = Math.max(1, window.innerHeight);
    let topInset = 0, topRightW = 0, topRightH = 0;
    let bottomInset = 0, dockW = 0, dockH = 0;
    if (telemetryBar) {
      const tr = telemetryBar.getBoundingClientRect();
      if (tr.width > 20 && tr.height > 12) {
        if (tr.top < vh * 0.45) {
          topRightW = Math.ceil(tr.width + Math.max(0, window.innerWidth - tr.right));
          topRightH = Math.ceil(tr.height);
          topInset = Math.ceil(tr.bottom + 10);
        } else {
          bottomInset = Math.max(bottomInset, Math.ceil(vh - tr.top + 12));
        }
      }
    }
    if (dockEl) {
      const dr = dockEl.getBoundingClientRect();
      if (dr.width > 40 && dr.height > 18 && dr.top >= vh * 0.45) {
        dockW = Math.ceil(dr.width);
        dockH = Math.ceil(dr.height);
        bottomInset = Math.max(bottomInset, Math.ceil(vh - dr.top + 14));
      }
    }
    rootStyle.setProperty("--tornus-chrome-top-inset", topInset + "px");
    rootStyle.setProperty("--tornus-chrome-top-right-width", topRightW + "px");
    rootStyle.setProperty("--tornus-chrome-top-right-height", topRightH + "px");
    rootStyle.setProperty("--tornus-chrome-bottom-inset", bottomInset + "px");
    rootStyle.setProperty("--tornus-chrome-dock-width", dockW + "px");
    rootStyle.setProperty("--tornus-chrome-dock-height", dockH + "px");
  }

  window.addEventListener("resize", syncChromeReservationVars);
  if (typeof ResizeObserver === "function") {
    const chromeRo = new ResizeObserver(() => syncChromeReservationVars());
    if (telemetryBar) chromeRo.observe(telemetryBar);
    if (dockEl) chromeRo.observe(dockEl);
  }
  setTimeout(syncChromeReservationVars, 60);

  function hasScrollableParent(el) {
    let cur = el ? el.parentElement : null;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const st = window.getComputedStyle(cur);
      if (
        (st.overflowY === "auto" || st.overflowY === "scroll" || st.overflowX === "auto" || st.overflowX === "scroll") &&
        (cur.scrollHeight > cur.clientHeight + 4 || cur.scrollWidth > cur.clientWidth + 4)
      ) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function collectDomSnapshot() {
    syncChromeReservationVars();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const headings = [];
    const controls = [];
    const fixedOverlays = [];
    const canvasesInfo = [];
    const layoutWarnings = [];
    const uiCriticFindings = [];
    const interactiveRects = [];
    let domNodes = 0;
    let canvasCount = 0;

    const topRightSafe = { left: Math.max(0, vw - 460), top: 0, right: vw, bottom: 64 };
    const bottomDockSafe = { left: Math.max(0, vw / 2 - 360), top: Math.max(0, vh - 128), right: Math.min(vw, vw / 2 + 360), bottom: vh };

    try {
      const nodes = document.body ? document.body.querySelectorAll("*") : [];
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        if (el.id === "tornus-hud-host" || el.closest("#tornus-hud-host")) continue;
        domNodes++;
        const tag = el.tagName;
        if (tag === "CANVAS") canvasCount++;
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;

        if (tag === "CANVAS" && canvasesInfo.length < 8 && rect.width >= 120 && rect.height >= 80) {
          const parsedZ = Number.parseInt(style.zIndex, 10);
          canvasesInfo.push({
            cls: typeof el.className === "string" ? el.className.trim().slice(0, 48) : "",
            zIndex: Number.isNaN(parsedZ) ? 0 : parsedZ,
            w: Math.round(rect.width),
            h: Math.round(rect.height),
            bufW: el.width,
            bufH: el.height,
            pointerEvents: style.pointerEvents || "auto",
          });
        }

        if ((tag === "H1" || tag === "H2" || tag === "H3") && headings.length < 10) {
          const txt = (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 64);
          if (txt) headings.push(txt);
        }

        const isInteractiveTag =
          tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || el.getAttribute("role") === "button";

        if (isInteractiveTag && !el.disabled && style.pointerEvents !== "none") {
          const label = (
            el.getAttribute("aria-label") ||
            el.getAttribute("placeholder") ||
            el.textContent ||
            el.id ||
            tag
          ).replace(/\\s+/g, " ").trim().slice(0, 48);

          if (controls.length < 24 && (tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA")) {
            const item = { tag: tag.toLowerCase(), label };
            if (tag === "INPUT") {
              item.type = el.type || "text";
              if (el.type === "checkbox" || el.type === "radio") item.checked = Boolean(el.checked);
              else if (el.value !== undefined) item.value = String(el.value).slice(0, 32);
            } else if (tag === "SELECT") {
              item.value = String(el.value || "").slice(0, 32);
            }
            controls.push(item);
          }

          if (interactiveRects.length < 36) {
            interactiveRects.push({ el, label, tag: tag.toLowerCase(), rect });
          }

          if (uiCriticFindings.length < 8) {
            if (
              (style.overflowX === "hidden" || style.overflowX === "clip") &&
              style.textOverflow !== "ellipsis" &&
              el.clientWidth >= 16 &&
              el.scrollWidth > el.clientWidth + 6
            ) {
              const msg = 'UI text overflow on "' + label + '" (<' + tag.toLowerCase() + '>): scrollWidth=' + Math.round(el.scrollWidth) + 'px > clientWidth=' + Math.round(el.clientWidth) + 'px';
              uiCriticFindings.push({ code: "ui-text-overflow", message: msg });
              layoutWarnings.push(msg);
            }
            if (!hasScrollableParent(el) && (rect.right > vw + 6 || rect.bottom > vh + 6 || rect.left < -6 || rect.top < -6)) {
              const msg = 'Offscreen interactive control "' + label + '" (<' + tag.toLowerCase() + '>) outside ' + vw + 'x' + vh + ' viewport';
              uiCriticFindings.push({ code: "ui-offscreen-control", message: msg });
              layoutWarnings.push(msg);
            }
          }
        }

        if ((style.position === "fixed" || style.position === "sticky" || style.position === "absolute") && fixedOverlays.length < 12) {
          const isRootCanvas = tag === "CANVAS" || (rect.width >= vw * 0.9 && rect.height >= vh * 0.9 && tag === "DIV" && el.id === "app");
          if (
            !isRootCanvas &&
            tag !== "CANVAS" &&
            el.id !== "world-overlay-root" &&
            style.pointerEvents !== "none" &&
            rect.width >= vw * 0.72 &&
            rect.height >= vh * 0.72 &&
            uiCriticFindings.length < 8
          ) {
            const innerControls = el.querySelectorAll('button, input, select, textarea, a[href], [role="button"]');
            if (innerControls.length === 0 && !isInteractiveTag) {
              const trapMsg = 'Blocking full-screen overlay "' + (el.id || tag.toLowerCase()) + '" captures pointer events with zero dismiss/action controls';
              uiCriticFindings.push({ code: "ui-modal-trap", message: trapMsg });
              layoutWarnings.push(trapMsg);
            }
          }
        }

        if ((style.position === "fixed" || style.position === "sticky") && fixedOverlays.length < 12) {
          const box = {
            tag: tag.toLowerCase(),
            id: el.id || undefined,
            text: (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 48),
            top: Math.round(rect.top),
            left: Math.round(rect.left),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          };
          fixedOverlays.push(box);

          const isRootCanvas = tag === "CANVAS" || (rect.width >= vw * 0.9 && rect.height >= vh * 0.9);
          if (!isRootCanvas) {
            if (rect.bottom > vh + 4 || rect.right > vw + 4) {
              layoutWarnings.push("Fixed overlay " + (el.id || tag) + " overflows viewport (" + Math.round(rect.right) + "x" + Math.round(rect.bottom) + " vs " + vw + "x" + vh + ")");
            }
            if (MODE !== "wrap" && el.id !== "controls-hint" && el.id !== "fps-crosshair" && rectsOverlap(rect, topRightSafe)) {
              layoutWarnings.push("Fixed overlay " + (el.id || box.text || tag) + " overlaps Tornus top-right bar (use top >= var(--tornus-chrome-top-inset, 68px))");
            }
            if (el.id !== "controls-hint" && el.id !== "fps-crosshair" && rectsOverlap(rect, bottomDockSafe)) {
              layoutWarnings.push("Fixed overlay " + (el.id || box.text || tag) + " overlaps Tornus bottom dock (keep bottom >= var(--tornus-chrome-bottom-inset, 130px))");
            }
          }
        }
      }

      for (let a = 0; a < interactiveRects.length && uiCriticFindings.length < 8; a++) {
        const ra = interactiveRects[a];
        const areaA = Math.max(1, ra.rect.width * ra.rect.height);
        for (let b = a + 1; b < interactiveRects.length && uiCriticFindings.length < 8; b++) {
          const rb = interactiveRects[b];
          if (ra.el.contains(rb.el) || rb.el.contains(ra.el)) continue;
          const ox = Math.max(0, Math.min(ra.rect.right, rb.rect.right) - Math.max(ra.rect.left, rb.rect.left));
          const oy = Math.max(0, Math.min(ra.rect.bottom, rb.rect.bottom) - Math.max(ra.rect.top, rb.rect.top));
          const inter = ox * oy;
          if (inter <= 24) continue;
          const ratio = inter / Math.min(areaA, Math.max(1, rb.rect.width * rb.rect.height));
          if (ratio >= 0.28) {
            const ovMsg = 'Interactive controls "' + ra.label + '" and "' + rb.label + '" overlap by ' + Math.round(ratio * 100) + '%';
            uiCriticFindings.push({ code: "ui-control-overlap", message: ovMsg });
            layoutWarnings.push(ovMsg);
          }
        }
      }
    } catch {
      // Non-fatal DOM snapshot failure
    }

    return {
      viewport: { width: vw, height: vh },
      domNodes,
      canvasCount,
      canvases: canvasesInfo,
      headings,
      controls,
      fixedOverlays,
      uiCritic: uiCriticFindings,
      layoutWarnings: layoutWarnings.slice(0, 8),
    };
  }

  function collectLiveSnapshot() {
    const dom = collectDomSnapshot();
    const snap = {
      mode: MODE,
      url: window.location.pathname + window.location.search + window.location.hash,
      title: document.title,
      dom,
      runtimeErrors: runtimeErrorLog.slice(-6),
    };
    if (typeof window.__TORNUS_WORLD_STATE__ === "function") {
      try {
        snap.world = window.__TORNUS_WORLD_STATE__();
      } catch {
        // ignore
      }
    }
    if (typeof window.__TORNUS_APP_STATE__ === "function") {
      try {
        snap.appState = window.__TORNUS_APP_STATE__();
      } catch {
        // ignore
      }
    }
    const fps = typeof snap.world?.fps === "number" ? snap.world.fps : sampledFps;
    const mem = performance && performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : undefined;
    const worldStatus = snap.world?.renderBudget?.budgetStatus;
    const budgetStatus =
      worldStatus ||
      (fps < 24 || dom.domNodes > 4000 ? "strained" : fps < 40 || dom.domNodes > 2000 ? "heavy" : "healthy");
    snap.performance = {
      guardrails: lastStatusSnapshot?.guardrails || "auto",
      fps,
      domNodes: dom.domNodes,
      canvasCount: dom.canvasCount,
      ...(typeof mem === "number" ? { jsHeapMB: mem } : {}),
      budgetStatus,
    };
    return snap;
  }

  window.__TORNUS_LIVE_SNAPSHOT__ = collectLiveSnapshot;

  async function submitInstruction(text, opts) {
    const clean = (text || "").trim();
    if (!clean || busy) return;
    const isAutoHeal = Boolean(opts && opts.isAutoHeal);
    const skipClarify = Boolean(opts && opts.skipClarify);
    clarifyCard.classList.remove("open");

    if (!isAutoHeal && !skipClarify && smartClarifyEnabled) {
      try {
        sendBtn.disabled = true;
        const cr = await fetch("/api/tornus/clarify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ instruction: clean }),
        });
        if (cr.ok) {
          const plan = await cr.json();
          if (plan && plan.needed && Array.isArray(plan.options) && plan.options.length >= 2) {
            pendingRawInstruction = clean;
            clarifyQuestion.textContent = plan.question || "Pick the direction you want:";
            clarifyOpts.innerHTML = "";
            for (const opt of plan.options) {
              const btn = document.createElement("button");
              btn.className = "clarify-opt";
              btn.innerHTML =
                '<div style="font-weight:600;font-size:12px;color:#fff;">' +
                escapeHtml(opt.label) +
                '</div><div style="font-size:11px;color:rgba(226,232,240,0.75);">' +
                escapeHtml(opt.description || "") +
                "</div>";
              btn.addEventListener("click", () => {
                clarifyCard.classList.remove("open");
                void submitInstruction(opt.refinedInstruction || clean, { skipClarify: true });
              });
              clarifyOpts.appendChild(btn);
            }
            clarifyCard.classList.add("open");
            sendBtn.disabled = false;
            return;
          }
        }
      } catch {
        // Proceed straight to mutation if clarify endpoint fails
      } finally {
        sendBtn.disabled = false;
      }
    }

    if (!isAutoHeal && !opts?.skipPlanReview && !opts?.approvedPlan && planReviewEnabled && lastStatusSnapshot?.autoSpec !== false) {
      const planAbort = new AbortController();
      activeAbortController = planAbort;
      try {
        busy = true;
        sendBtn.disabled = true;
        sendBtn.textContent = "…";
        startDonut(16000, "Grounding references, caching CC0/open assets & drafting stages...");
        thoughtStream.textContent = "Checking scene intent, fetching external reference blueprints & pre-caching visual assets...";
        const pr = await fetch("/api/tornus/plan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ instruction: clean, liveState: collectLiveSnapshot() }),
          signal: planAbort.signal,
        });
        if (pr.ok) {
          const data = await pr.json();
          if (data.status) renderStatus(data.status);
          const plan = data.plan;
          if (plan && plan.shouldReview && Array.isArray(plan.stages) && plan.stages.length > 0) {
            pendingReviewPlan = {
              instruction: clean,
              title: plan.title || "Implementation Plan",
              stages: plan.stages.map((s) => ({ title: s.title || "", goal: s.goal || "", brief: s.brief || "" })),
              grounding: plan.grounding || null,
              sceneIntent: plan.grounding?.sceneIntent || "additive",
            };
            renderPlanReviewCard();
            finishDonut(true, "Plan ready for review");
            progressCard.classList.remove("active");
            syncSpxfStack();
            planCard.classList.add("open");
            chatCard.classList.remove("open");
            busy = false;
            activeAbortController = null;
            sendBtn.disabled = false;
            sendBtn.textContent = "↑";
            return;
          }
        }
        finishDonut(true, "Starting build...");
        progressCard.classList.remove("active");
        syncSpxfStack();
      } catch (err) {
        finishDonut(false, "Plan preview cancelled");
        progressCard.classList.remove("active");
        syncSpxfStack();
        if (planAbort.signal.aborted) {
          busy = false;
          activeAbortController = null;
          sendBtn.disabled = false;
          sendBtn.textContent = "↑";
          return;
        }
        // Proceed straight to mutation if plan preview fails for non-cancel reason
      } finally {
        busy = false;
        activeAbortController = null;
        sendBtn.disabled = false;
        sendBtn.textContent = "↑";
      }
    }

    if (!isAutoHeal) {
      promptInput.value = "";
      syncClearBtn();
    }
    planCard.classList.remove("open");
    const liveState = collectLiveSnapshot();
    await streamSsePost(
      "/api/tornus/mutate",
      {
        instruction: clean,
        liveState,
        isAutoHeal,
        approvedPlan: opts?.approvedPlan || null,
      },
      isAutoHeal
        ? "Runtime error detected after hot-reload — auto-healing via warm cache..."
        : "Shaping live software via SubQ Savant..."
    );
  }

  function renderPlanReviewCard() {
    if (!pendingReviewPlan) return;
    planCardTitle.textContent = pendingReviewPlan.title || "Stage Plan Review";
    planCardMeta.textContent = pendingReviewPlan.stages.length + " stage(s) · edit before building";
    planApproveBtn.textContent = "Approve & Build (" + pendingReviewPlan.stages.length + ")";

    // World-mode Scene Intent toggle (Replace Starter vs Additive — 1-click switch before building)
    if (${JSON.stringify(mode)} === "world") {
      const isReplace = pendingReviewPlan.sceneIntent === "replace_world";
      planSceneModeBtn.style.display = "";
      planSceneModeBtn.textContent = isReplace ? "Mode: Replace Starter (Undo restores)" : "Mode: Additive on Scene";
      planSceneModeBtn.style.borderColor = isReplace ? "rgba(56, 189, 248, 0.7)" : "rgba(255, 255, 255, 0.18)";
      planSceneModeBtn.style.color = isReplace ? "#bae6fd" : "";
    } else {
      planSceneModeBtn.style.display = "none";
    }

    // Pre-Build Grounding strip (Reference Blueprints + Pre-fetched CC0/Wikimedia Assets + Geometry & Detail Forecast)
    const g = pendingReviewPlan.grounding;
    const refs = g && Array.isArray(g.references) ? g.references : [];
    const assets = g && Array.isArray(g.assets) ? g.assets : [];
    const fid = g && g.fidelity ? g.fidelity : null;
    const geo = g && g.geometryIntent ? g.geometryIntent : null;
    if (refs.length > 0 || assets.length > 0 || fid || (geo && geo.classes && geo.classes.length > 0)) {
      const chips = [];
      for (const r of refs) {
        const tip = (r.keyFacts && r.keyFacts[0]) || r.summary || r.title;
        const hostTag = r.wikiHost && r.wikiHost !== "en.wikipedia.org" ? " (" + r.wikiHost.replace(/\.fandom\.com$/, "") + ")" : "";
        chips.push(
          '<span class="grounding-chip" title="' + escapeHtml(tip) + '"><span class="grounding-chip-label">📖 ' + escapeHtml(r.title + hostTag) + "</span></span>"
        );
      }
      const refImgs = g && Array.isArray(g.referenceImages) ? g.referenceImages : [];
      for (const ri of refImgs.slice(0, 3)) {
        chips.push(
          '<span class="grounding-chip" title="Reference image: ' + escapeHtml(ri.title) + '">' +
            '<img src="' + escapeHtml(ri.localUrl) + '" alt="" onerror="this.style.display=\\'none\\'" />' +
            '<span class="grounding-chip-label">REF: ' + escapeHtml(ri.title) + "</span></span>"
        );
      }
      for (const a of assets) {
        const thumbSrc = a.thumbnailUrl || (a.urls && (a.urls.image || a.urls.diffuse)) || "";
        const thumb = thumbSrc
          ? '<img src="' + escapeHtml(thumbSrc) + '" alt="" onerror="this.style.display=\\'none\\'" />'
          : "";
        chips.push(
          '<span class="grounding-chip" title="' + escapeHtml(a.purpose + " (" + a.provider + "/" + a.kind + ": " + a.id + ")") + '">' +
            thumb +
            '<span class="grounding-chip-label">' + escapeHtml(a.kind.toUpperCase() + ": " + (a.name || a.id)) + "</span>" +
            "</span>"
        );
      }
      const vp = g && g.visualPalette ? g.visualPalette : null;
      const palLine = vp
        ? '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:10.5px;color:#cbd5e1;">' +
            '<span>Measured palette (' + escapeHtml(vp.mood) + ' · L=' + escapeHtml(String(vp.meanLuminance)) + '):</span>' +
            [
              ["Sky", vp.skyTop],
              ["Horizon", vp.horizonMid],
              ["Walls", vp.structureLower],
              ["Ground", vp.groundBottom],
            ]
              .map(
                ([lbl, hex]) =>
                  '<span style="display:inline-flex;align-items:center;gap:3px;"><span style="width:10px;height:10px;border-radius:3px;border:1px solid rgba(255,255,255,0.35);background:' +
                  escapeHtml(hex) +
                  ';display:inline-block;"></span>' +
                  lbl +
                  "</span>"
              )
              .join("") +
          "</div>"
        : "";
      const checklist = g && Array.isArray(g.fidelityChecklist) ? g.fidelityChecklist : [];
      const checkLine = checklist.length > 0
        ? '<div style="font-size:10.5px;color:rgba(203,213,225,0.88);line-height:1.35;">Fidelity anchors: ' +
            escapeHtml(checklist.slice(0, 3).join(" · ")) +
            (checklist.length > 3 ? " (+" + (checklist.length - 3) + " more)" : "") +
          "</div>"
        : "";
      const activeProf = currentFidelityProfile || (fid && fid.activeProfile) || "balanced";
      const hwFps = fid && fid.spec
        ? (detectedGpuInfo.isDedicated ? fid.spec.dedicatedGpuFpsExpectation : fid.spec.laptopFpsExpectation)
        : "";
      const fidLine = fid
        ? '<div class="plan-fidelity-row">' +
            '<div style="flex:1;min-width:180px;line-height:1.35;">' +
              '<strong style="color:#93c5fd;">Detail Plan:</strong> ' + escapeHtml(fid.representationSummary || "") +
              (hwFps ? '<div style="color:rgba(148,163,184,0.92);font-size:10.2px;margin-top:2px;">' + escapeHtml(detectedGpuInfo.label + " · " + hwFps) + (fid.userExplicitlySignaled && fid.suggestedProfile !== activeProf ? " · " + escapeHtml(fid.signalReason) : "") + "</div>" : "") +
            "</div>" +
            '<div class="plan-fidelity-pills">' +
              ["performance", "balanced", "cinematic"].map((p) => {
                const lbl = p === "performance" ? "Fast" : p === "cinematic" ? "Ultra" : "Balanced";
                return '<button type="button" class="plan-fidelity-pill' + (activeProf === p ? " active" : "") + '" data-plan-fidelity="' + p + '">' + lbl + "</button>";
              }).join("") +
            "</div>" +
          "</div>"
        : "";
      planGroundingEl.innerHTML =
        '<div style="color:#7dd3fc;font-weight:600;font-size:10.5px;">Pre-Build Grounding Ready (' +
          refs.length + ' ref' + (refs.length === 1 ? '' : 's') +
          (refImgs.length > 0 ? ' · ' + refImgs.length + ' ref photo' + (refImgs.length === 1 ? '' : 's') : '') +
          ' · ' + assets.length + ' cached asset' + (assets.length === 1 ? '' : 's') + ')</div>' +
        (chips.length > 0 ? '<div class="grounding-chips">' + chips.join("") + "</div>" : "") +
        palLine +
        checkLine +
        fidLine;
      planGroundingEl.querySelectorAll("[data-plan-fidelity]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextP = btn.getAttribute("data-plan-fidelity");
          if (nextP) void applyFidelityProfile(nextP);
        });
      });
      planGroundingEl.classList.add("visible");
    } else {
      planGroundingEl.innerHTML = "";
      planGroundingEl.classList.remove("visible");
    }

    planStagesList.innerHTML = "";
    pendingReviewPlan.stages.forEach((st, idx) => {
      const row = document.createElement("div");
      row.className = "plan-stage-row";
      const hdr = document.createElement("div");
      hdr.className = "plan-stage-hdr";
      const badge = document.createElement("span");
      badge.className = "pill";
      badge.textContent = "Stage " + (idx + 1);
      const titleInp = document.createElement("input");
      titleInp.className = "plan-input";
      titleInp.value = st.title || "";
      titleInp.placeholder = "Stage title";
      titleInp.addEventListener("input", () => {
        st.title = titleInp.value;
      });
      const delBtn = document.createElement("button");
      delBtn.className = "btn-sm";
      delBtn.textContent = "×";
      delBtn.title = "Remove this stage";
      delBtn.disabled = pendingReviewPlan.stages.length <= 1;
      delBtn.addEventListener("click", () => {
        if (!pendingReviewPlan || pendingReviewPlan.stages.length <= 1) return;
        pendingReviewPlan.stages.splice(idx, 1);
        renderPlanReviewCard();
      });
      const briefArea = document.createElement("textarea");
      briefArea.className = "plan-textarea";
      briefArea.rows = 3;
      briefArea.value = st.brief || st.goal || "";
      briefArea.placeholder = "Stage details / instructions...";
      briefArea.addEventListener("input", () => {
        st.brief = briefArea.value;
        st.goal = briefArea.value.slice(0, 140);
      });

      const stageMicBtn = document.createElement("button");
      stageMicBtn.type = "button";
      stageMicBtn.className = "mic-btn mic-btn-sm";
      stageMicBtn.title = "Dictate into Stage " + (idx + 1) + " instructions (click again to stop & edit)";
      stageMicBtn.innerHTML =
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>' +
        '<path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>' +
        '<line x1="12" y1="19" x2="12" y2="23"></line>' +
        '<line x1="8" y1="23" x2="16" y2="23"></line>' +
        "</svg>";
      stageMicBtn.addEventListener("click", () => toggleVoiceDictation(briefArea, stageMicBtn));

      hdr.appendChild(badge);
      hdr.appendChild(titleInp);
      hdr.appendChild(stageMicBtn);
      hdr.appendChild(delBtn);
      row.appendChild(hdr);
      row.appendChild(briefArea);
      planStagesList.appendChild(row);
    });
  }

  function renderCoCreationMessages(state) {
    if (!state) return;
    lastCoCreationState = state;
    chatRebasePill.textContent = "Rebased on build #" + (state.rebasedOnTurn || 0);
    const hasTurns = Array.isArray(state.turns) && state.turns.length > 0;
    chatBuildFromChatBtn.style.display = hasTurns ? "" : "none";
    if (!hasTurns) {
      chatMessagesEl.innerHTML =
        '<div style="font-size:12px;color:rgba(226,232,240,0.65);line-height:1.45;">Ask about the live codebase, explore Poly Haven textures/models or Wikimedia images, estimate build effort, or refine an idea before building. Conversations fork off the warm codebase prefix without polluting the build tape.</div>';
      return;
    }
    chatMessagesEl.innerHTML = "";
    for (const turn of state.turns) {
      const box = document.createElement("div");
      box.className = "chat-msg " + (turn.role === "user" ? "user" : "assistant");
      const txt = document.createElement("div");
      txt.className = "chat-text";
      txt.textContent = turn.content || "";
      box.appendChild(txt);

      if (turn.role === "assistant") {
        if (Array.isArray(turn.assets) && turn.assets.length > 0) {
          const grid = document.createElement("div");
          grid.className = "asset-grid";
          for (const asset of turn.assets) {
            const card = document.createElement("button");
            card.type = "button";
            card.className = "asset-card";
            card.title = "Click to reference " + asset.provider + "/" + asset.kind + ":" + asset.id;
            const thumb = asset.thumbnailUrl
              ? '<img src="' + escapeHtml(asset.thumbnailUrl) + '" alt="' + escapeHtml(asset.name || asset.id) + '" loading="lazy" />'
              : "";
            card.innerHTML =
              thumb +
              '<div style="font-weight:600;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
              escapeHtml(asset.name || asset.id) +
              '</div><div style="font-size:10px;color:rgba(160,174,192,0.85);">' +
              escapeHtml(asset.provider + " · " + asset.kind) +
              "</div>";
            card.addEventListener("click", () => {
              const refText = "Use " + asset.provider + " " + asset.kind + ' "' + asset.id + '" (' + (asset.name || asset.id) + ")";
              promptInput.value = promptInput.value.trim() ? promptInput.value.trim() + " — " + refText : refText;
              syncClearBtn();
              promptInput.focus();
            });
            grid.appendChild(card);
          }
          box.appendChild(grid);
        }

        if (Array.isArray(turn.choices) && turn.choices.length > 0) {
          const choicesWrap = document.createElement("div");
          choicesWrap.className = "chat-choices";
          for (const ch of turn.choices) {
            const cbtn = document.createElement("button");
            cbtn.type = "button";
            cbtn.className = "chat-choice-btn";
            cbtn.textContent = ch;
            cbtn.addEventListener("click", () => void submitDiscussion(ch));
            choicesWrap.appendChild(cbtn);
          }
          box.appendChild(choicesWrap);
        }

        if (turn.readyToBuildPrompt) {
          const buildBtn = document.createElement("button");
          buildBtn.type = "button";
          buildBtn.className = "chat-build-btn";
          buildBtn.textContent = "Build This →";
          buildBtn.title = turn.readyToBuildPrompt;
          buildBtn.addEventListener("click", () => {
            setHudMode("shape");
            chatCard.classList.remove("open");
            void submitInstruction(turn.readyToBuildPrompt);
          });
          box.appendChild(buildBtn);
        }

        const metaParts = [];
        if (typeof turn.cachePct === "number") metaParts.push(turn.cachePct.toFixed(1) + "% cached");
        if (typeof turn.elapsedMs === "number") metaParts.push((turn.elapsedMs / 1000).toFixed(1) + "s");
        if (typeof turn.usd === "number") metaParts.push("$" + turn.usd.toFixed(4));
        if (turn.specialistLabel) metaParts.push("Specialist: " + turn.specialistLabel);
        if (metaParts.length > 0) {
          const meta = document.createElement("div");
          meta.className = "chat-meta";
          meta.textContent = metaParts.join(" · ");
          box.appendChild(meta);
        }
      }
      chatMessagesEl.appendChild(box);
    }
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
  }

  async function submitDiscussion(text) {
    const clean = (text || "").trim();
    if (!clean || busy) return;
    stopVoiceDictation();
    setHudMode("discuss");
    chatCard.classList.add("open");
    promptInput.value = "";
    if (chatInput) chatInput.value = "";
    syncClearBtn();

    // Optimistic user bubble + live thinking indicator
    const pendingUser = document.createElement("div");
    pendingUser.className = "chat-msg user";
    pendingUser.innerHTML = '<div class="chat-text">' + escapeHtml(clean) + "</div>";
    const thinkingEl = document.createElement("div");
    thinkingEl.className = "chat-msg assistant";
    const t0 = Date.now();
    const ctxTok = lastStatusSnapshot ? ((lastStatusSnapshot.lastMeasuredPromptTokens || lastStatusSnapshot.estContextTokens || 0) / 1e6).toFixed(2) + "M" : "live";
    thinkingEl.innerHTML = '<div class="chat-meta">Thinking over ' + ctxTok + ' codebase fork (0s)...</div>';
    chatMessagesEl.appendChild(pendingUser);
    chatMessagesEl.appendChild(thinkingEl);
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;

    busy = true;
    sendBtn.disabled = true;
    if (chatSendBtn) chatSendBtn.disabled = true;
    const tick = window.setInterval(() => {
      const sec = Math.round((Date.now() - t0) / 1000);
      thinkingEl.innerHTML = '<div class="chat-meta">Thinking over ' + ctxTok + " codebase fork (" + sec + "s)...</div>";
    }, 1000);

    try {
      const r = await fetch("/api/tornus/discuss", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: clean, liveState: collectLiveSnapshot() }),
      });
      const data = await r.json();
      if (!r.ok) {
        thinkingEl.innerHTML = '<div class="chat-text" style="color:#feb2b2;">' + escapeHtml(data.error || "Discussion error") + "</div>";
      } else {
        if (data.status) renderStatus(data.status);
        if (data.state) renderCoCreationMessages(data.state);
      }
    } catch (err) {
      thinkingEl.innerHTML = '<div class="chat-text" style="color:#feb2b2;">' + escapeHtml(String(err)) + "</div>";
    } finally {
      window.clearInterval(tick);
      busy = false;
      sendBtn.disabled = false;
      if (chatSendBtn) chatSendBtn.disabled = false;
      if (chatCard.classList.contains("open") && chatInput) {
        chatInput.focus();
      } else {
        promptInput.focus();
      }
    }
  }

  function handlePrimarySubmit() {
    stopVoiceDictation();
    const val = promptInput.value;
    if (hudMode === "discuss") {
      void submitDiscussion(val);
    } else {
      void submitInstruction(val);
    }
  }

  sendBtn.addEventListener("click", handlePrimarySubmit);
  if (chatSendBtn && chatInput) {
    chatSendBtn.addEventListener("click", () => void submitDiscussion(chatInput.value));
    chatInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void submitDiscussion(chatInput.value);
      } else if (e.key === "Escape") {
        if (listening) {
          stopVoiceDictation();
        } else {
          chatCard.classList.remove("open");
        }
      }
    });
  }
  modeBtn.addEventListener("click", () => setHudMode(hudMode === "discuss" ? "shape" : "discuss"));
  clearInputBtn.addEventListener("click", () => {
    promptInput.value = "";
    speechBaseText = "";
    speechFinalText = "";
    syncClearBtn();
    promptInput.focus();
  });
  promptInput.addEventListener("input", syncClearBtn);
  promptInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handlePrimarySubmit();
    } else if (e.key === "Escape") {
      if (listening) {
        stopVoiceDictation();
      } else {
        planCard.classList.remove("open");
        chatCard.classList.remove("open");
      }
    }
  });

  chatToggleBtn.addEventListener("click", async () => {
    const opening = !chatCard.classList.contains("open");
    chatCard.classList.toggle("open", opening);
    if (opening) {
      planCard.classList.remove("open");
      setHudMode("discuss");
      try {
        const r = await fetch("/api/tornus/discuss");
        if (r.ok) {
          const d = await r.json();
          if (d.state) renderCoCreationMessages(d.state);
        }
      } catch {}
      promptInput.focus();
    }
  });
  chatCloseBtn.addEventListener("click", () => chatCard.classList.remove("open"));
  chatBuildFromChatBtn.addEventListener("click", () => {
    if (busy) return;
    const turns = (lastCoCreationState && Array.isArray(lastCoCreationState.turns)) ? lastCoCreationState.turns : [];
    const lastWithReady = [...turns].reverse().find((t) => t.role === "assistant" && t.readyToBuildPrompt);
    const typedExtra = promptInput.value.trim();
    const basePrompt = lastWithReady
      ? lastWithReady.readyToBuildPrompt
      : "Build the feature we just designed in our Co-Creation conversation, following all agreed details.";
    const combined = typedExtra ? basePrompt + " (" + typedExtra + ")" : basePrompt;
    if (typedExtra) {
      promptInput.value = "";
      syncClearBtn();
    }
    setHudMode("shape");
    chatCard.classList.remove("open");
    void submitInstruction(combined);
  });
  chatClearBtn.addEventListener("click", async () => {
    try {
      const r = await fetch("/api/tornus/discuss/clear", { method: "POST" });
      if (r.ok) {
        const d = await r.json();
        if (d.state) renderCoCreationMessages(d.state);
      }
    } catch {}
  });

  planReviewBtn.addEventListener("click", () => {
    planReviewEnabled = !planReviewEnabled;
    planReviewBtn.textContent = planReviewEnabled ? "Plan Review: On" : "Plan Review: Off";
    planReviewBtn.style.borderColor = planReviewEnabled ? "rgba(99, 179, 237, 0.65)" : "";
  });
  planCloseBtn.addEventListener("click", () => {
    stopVoiceDictation();
    planCard.classList.remove("open");
    if (pendingReviewPlan && !promptInput.value.trim()) {
      promptInput.value = pendingReviewPlan.instruction;
      syncClearBtn();
      promptInput.focus();
    }
    pendingReviewPlan = null;
  });
  planSceneModeBtn.addEventListener("click", () => {
    if (!pendingReviewPlan) return;
    pendingReviewPlan.sceneIntent =
      pendingReviewPlan.sceneIntent === "replace_world" ? "additive" : "replace_world";
    renderPlanReviewCard();
  });
  planApproveBtn.addEventListener("click", () => {
    stopVoiceDictation();
    if (!pendingReviewPlan) return;
    const plan = pendingReviewPlan;
    const extraNote = planNotesInput.value.trim();
    planNotesInput.value = "";
    pendingReviewPlan = null;
    planCard.classList.remove("open");
    const finalInstruction = extraNote ? plan.instruction + " (User review note: " + extraNote + ")" : plan.instruction;
    const finalStages = extraNote
      ? plan.stages.map((s) => ({
          title: s.title,
          goal: s.goal,
          brief: (s.brief || s.goal || "") + "\\nUSER OVERRIDE (takes precedence over stage defaults above): " + extraNote,
        }))
      : plan.stages;
    void submitInstruction(finalInstruction, {
      skipClarify: true,
      skipPlanReview: true,
      approvedPlan: {
        title: plan.title,
        stages: finalStages,
        sceneIntent: plan.sceneIntent,
        grounding: plan.grounding || undefined,
      },
    });
  });
  planDiscussBtn.addEventListener("click", () => {
    stopVoiceDictation();
    if (!pendingReviewPlan) return;
    const plan = pendingReviewPlan;
    const extraNote = planNotesInput.value.trim();
    planNotesInput.value = "";
    pendingReviewPlan = null;
    planCard.classList.remove("open");
    const outline = plan.stages.map((s, i) => "Stage " + (i + 1) + " (" + s.title + "): " + (s.brief || s.goal)).join("\\n");
    const q =
      'Let\\'s review this planned build for "' +
      plan.instruction +
      '" before coding:\\n' +
      outline +
      (extraNote ? "\\nMy note: " + extraNote : "\\nWhat trade-offs, missing details, or better alternatives should we consider?");
    void submitDiscussion(q);
  });

  primeBtn.addEventListener("click", () => {
    const force = Boolean(lastStatusSnapshot && lastStatusSnapshot.primed);
    void streamSsePost(
      "/api/tornus/prime",
      { force },
      force ? "Re-warming frozen Turn-1 context in Savant cache..." : "Priming frozen Turn-1 context in Savant cache..."
    );
  });

  let badgeTick = 0;
  let syncedExpiryTouchAt = 0;
  window.setInterval(() => {
    if (!busy && lastStatusSnapshot && lastStatusSnapshot.primed) {
      badgeTick++;
      const ttlMs = lastStatusSnapshot.cacheTtlMs || 300000;
      const touchAt = lastStatusSnapshot.lastCacheTouchAt || 0;
      const nearExpiry = touchAt > 0 && (ttlMs - Math.max(0, Date.now() - touchAt)) <= 25000;
      if (
        (lastStatusSnapshot.autoKeepWarm && badgeTick % 3 === 0) ||
        (nearExpiry && syncedExpiryTouchAt !== touchAt)
      ) {
        syncedExpiryTouchAt = touchAt;
        void refreshStatus();
      } else {
        updateCacheBadge(lastStatusSnapshot);
      }
    }
  }, 10000);

  window.setInterval(() => {
    if (MODE === "wrap") clampHiDpiCanvasBlowout();
    liftDockOccludedUi();
  }, 1000);

  if (MODE !== "world") {
    muteBtn.style.display = "none";
  }
  muteBtn.addEventListener("click", () => {
    const core = window.__TORNUS_CORE__;
    if (core && core.audio) {
      const nextMuted = !core.audio.isMuted();
      core.audio.setMuted(nextMuted);
      muteBtn.textContent = nextMuted ? "Audio: Off" : "Audio: On";
    } else if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  });

  keepWarmBtn.addEventListener("click", async () => {
    const nextAuto = !(lastStatusSnapshot && lastStatusSnapshot.autoKeepWarm);
    try {
      const r = await fetch("/api/tornus/keepwarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ auto: nextAuto }),
      });
      if (r.ok) renderStatus((await r.json()).status);
    } catch {}
  });

  autoSpecBtn.addEventListener("click", async () => {
    const nextEnabled = lastStatusSnapshot ? lastStatusSnapshot.autoSpec === false : true;
    try {
      const r = await fetch("/api/tornus/autospec", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (r.ok) renderStatus((await r.json()).status);
    } catch {}
  });

  clarifyToggleBtn.addEventListener("click", () => {
    smartClarifyEnabled = !smartClarifyEnabled;
    clarifyToggleBtn.textContent = smartClarifyEnabled ? "Smart Clarify: Auto" : "Smart Clarify: Off";
    clarifyToggleBtn.style.borderColor = smartClarifyEnabled ? "rgba(167, 139, 250, 0.7)" : "";
  });

  guardrailsBtn.addEventListener("click", async () => {
    const nextMode = lastStatusSnapshot && lastStatusSnapshot.guardrails === "relaxed" ? "auto" : "relaxed";
    try {
      const r = await fetch("/api/tornus/guardrails", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: nextMode }),
      });
      if (r.ok) renderStatus((await r.json()).status);
    } catch {}
  });

  function refreshFidelityHardwareSummary() {
    let liveSuffix = "";
    let liveFps = 0;
    try {
      const core = window.__TORNUS_CORE__;
      if (core && typeof core.getDiagnostics === "function") {
        const d = core.getDiagnostics();
        if (d && d.renderBudget) {
          const trisK = Math.round((d.renderBudget.triangles || 0) / 1000);
          liveFps = Math.round(d.fps || 0);
          liveSuffix = (liveFps > 0 ? " · Live: " + liveFps + " fps" : "") + (trisK > 0 ? ", ~" + trisK + "k tris" : "");
        }
      }
    } catch {}
    const activeProf = (lastStatusSnapshot && lastStatusSnapshot.fidelityProfile) || "balanced";
    let guidance = "";
    if (!detectedGpuInfo.isDedicated && liveFps > 0 && liveFps < 30 && activeProf !== "performance") {
      guidance = " · Tip: <30 fps on laptop GPU — try Fast (512px textures) for 60 fps";
    } else if (detectedGpuInfo.isDedicated) {
      guidance = " · Dedicated GPU ready for Ultra (2048px textures)";
    } else {
      guidance = " · Balanced (1024px textures) recommended for laptop GPUs";
    }
    fidelityHwLine.textContent = "Detected GPU: " + detectedGpuInfo.label + (detectedGpuInfo.isDedicated ? " (Dedicated GPU)" : " (Integrated / Laptop GPU)") + liveSuffix + guidance;
  }

  (async function detectClientGpu() {
    try {
      if (navigator.gpu && typeof navigator.gpu.requestAdapter === "function") {
        const adapter = await navigator.gpu.requestAdapter();
        const info = adapter && adapter.info ? adapter.info : null;
        const desc = [info && info.vendor, info && info.architecture, info && info.description].filter(Boolean).join(" ").trim();
        if (desc) {
          const isDedicated = /\b(rtx|gtx|radeon\s+rx|geforce|nvidia|quadro|arc\s+a|m[234]\s+(?:max|ultra))\b/i.test(desc);
          detectedGpuInfo = { label: desc.slice(0, 48), isDedicated };
        }
      }
    } catch {}
    refreshFidelityHardwareSummary();
  })();

  async function applyFidelityProfile(profile) {
    try {
      const r = await fetch("/api/tornus/fidelity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile }),
      });
      if (r.ok) {
        const data = await r.json();
        if (data.status) renderStatus(data.status);
        if (pendingReviewPlan && pendingReviewPlan.grounding && pendingReviewPlan.grounding.fidelity && data.spec) {
          pendingReviewPlan.grounding.fidelity.activeProfile = profile;
          pendingReviewPlan.grounding.fidelity.spec = data.spec;
          renderPlanReview();
        }
        refreshFidelityHardwareSummary();
      }
    } catch {}
  }

  fidelityBtn.addEventListener("click", () => {
    const opening = !fidelityCard.classList.contains("open");
    fidelityCard.classList.toggle("open", opening);
    if (opening) {
      fidelityCard.style.zIndex = String(++topPanelZ);
      refreshFidelityHardwareSummary();
    }
  });
  fidelityCloseBtn.addEventListener("click", () => fidelityCard.classList.remove("open"));
  fidelityOptBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = btn.getAttribute("data-fidelity");
      if (p) void applyFidelityProfile(p);
    });
  });

  clarifySkipBtn.addEventListener("click", () => {
    clarifyCard.classList.remove("open");
    if (pendingRawInstruction) {
      const raw = pendingRawInstruction;
      pendingRawInstruction = "";
      void submitInstruction(raw, { skipClarify: true });
    }
  });

  function toggleSpxfPanel() {
    const fab = lastStatusSnapshot?.fabric;
    if (!fab || !fab.specialistBanksCount) return;
    if (spxfPriming || fab.active) {
      const opening = !spxfCard.classList.contains("open");
      spxfCard.classList.toggle("open", opening);
      if (opening) {
        spxfCard.style.zIndex = String(++topPanelZ);
        syncSpxfStack();
        if (!chatCard.dataset.dragged) chatCard.classList.remove("open");
        if (!planCard.dataset.dragged) planCard.classList.remove("open");
        if (!drawer.dataset.dragged) drawer.classList.remove("open");
        renderSpxfPanel(lastStatusSnapshot);
        void refreshStatus();
        void refreshDroppedDatasets();
      }
      return;
    }
    void startSpxfPrime(false);
  }
  spxfBtn.addEventListener("click", toggleSpxfPanel);
  tokensPill.addEventListener("click", () => {
    if (lastStatusSnapshot?.fabric?.specialistBanksCount) toggleSpxfPanel();
  });
  drawerCloseBtn.addEventListener("click", () => drawer.classList.remove("open"));
  spxfCloseBtn.addEventListener("click", () => spxfCard.classList.remove("open"));

  async function refreshDroppedDatasets() {
    try {
      const r = await fetch("/api/tornus/datasets/");
      if (!r.ok) return;
      const data = await r.json();
      const all = [];
      for (const ds of (data.datasets || [])) {
        for (const f of (ds.files || [])) {
          all.push({ bankId: ds.bankId, name: f.name, url: f.url });
        }
      }
      if (!all.length) {
        spxfDatasetLinksEl.style.display = "none";
        spxfDatasetLinksEl.innerHTML = "";
        return;
      }
      spxfDatasetLinksEl.style.display = "flex";
      spxfDatasetLinksEl.innerHTML = all
        .map((item) => '<button type="button" class="spxf-dataset-chip" data-url="' + escapeHtml(item.url) + '" title="Click to copy runtime stream URL: ' + escapeHtml(item.url) + '">↳ ' + escapeHtml(item.name) + "</button>")
        .join("");
      spxfDatasetLinksEl.querySelectorAll(".spxf-dataset-chip").forEach((chip) => {
        chip.addEventListener("click", () => {
          const url = chip.getAttribute("data-url") || "";
          if (navigator.clipboard) void navigator.clipboard.writeText(url).catch(() => {});
          const prev = chip.textContent;
          chip.textContent = "Copied URL ✓";
          setTimeout(() => { chip.textContent = prev; }, 1200);
        });
      });
    } catch {}
  }

  function arrayBufferToBase64(ab) {
    const bytes = new Uint8Array(ab);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function isBinaryDatasetFilename(name) {
    return /\.(spz|ply|sog|rad|radc|lcc2|webp|glb|bin|zip)$/i.test(String(name || ""));
  }

  async function uploadDroppedDatasetFiles(fileList) {
    const arr = Array.from(fileList || []);
    if (!arr.length) return;
    spxfBrowseBtn.disabled = true;
    spxfDropStatusEl.textContent = "Mounting & priming " + arr.length + " file(s)…";
    try {
      const files = [];
      for (const f of arr) {
        const relName = (f.webkitRelativePath && f.webkitRelativePath.trim()) || f.name;
        if (isBinaryDatasetFilename(relName)) {
          const ab = await f.arrayBuffer();
          files.push({ name: f.name, relativePath: relName, content: arrayBufferToBase64(ab), encoding: "base64" });
        } else {
          const content = await f.text();
          files.push({ name: f.name, relativePath: relName, content, encoding: "utf8" });
        }
      }
      const firstStem = (arr[0].name || "dataset").replace(/\\.[^.]+$/, "").replace(/[_-]+/g, " ");
      const label = arr.length === 1 ? firstStem : firstStem + " (+" + (arr.length - 1) + ")";
      const resp = await fetch("/api/tornus/spxf/banks/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, files, autoPrime: true }),
      });
      const json = await resp.json();
      if (!resp.ok || !json.ok) {
        throw new Error(json.error || ("HTTP " + resp.status));
      }
      spxfDropStatusEl.textContent = "Mounted & primed: " + (json.bank?.label || label) + " ✓";
      if (json.status) {
        renderStatus(json.status);
        renderSpxfPanel(json.status);
      }
      await refreshDroppedDatasets();
    } catch (err) {
      spxfDropStatusEl.textContent = "Attach failed: " + (err && err.message ? err.message : String(err));
    } finally {
      spxfBrowseBtn.disabled = false;
      spxfFileInput.value = "";
    }
  }

  spxfBrowseBtn.addEventListener("click", () => spxfFileInput.click());
  spxfFileInput.addEventListener("change", (ev) => {
    void uploadDroppedDatasetFiles(ev.target && ev.target.files);
  });
  ["dragenter", "dragover"].forEach((evtName) => {
    spxfDropzoneEl.addEventListener(evtName, (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      spxfDropzoneEl.classList.add("dragover");
    });
  });
  ["dragleave", "drop"].forEach((evtName) => {
    spxfDropzoneEl.addEventListener(evtName, (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      spxfDropzoneEl.classList.remove("dragover");
    });
  });
  spxfDropzoneEl.addEventListener("drop", (ev) => {
    if (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files.length) {
      void uploadDroppedDatasetFiles(ev.dataTransfer.files);
    }
  });
  void refreshDroppedDatasets();
  spxfCancelBtn.addEventListener("click", () => {
    if (spxfAbortController) spxfAbortController.abort();
  });
  // Default Re-warm refreshes ONLY cooled/cold banks; Shift+click forces full re-warm of all banks
  spxfRewarmBtn.addEventListener("click", (ev) => void startSpxfPrime(Boolean(ev.shiftKey)));
  spxfDisableBtn.addEventListener("click", async () => {
    if (spxfPriming) return;
    try {
      const r = await fetch("/api/tornus/spxf/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active: false }),
      });
      if (r.ok) {
        const d = await r.json();
        spxfCard.classList.remove("open");
        if (d.status) renderStatus(d.status);
      }
    } catch {}
  });

  // Live 10s status refresh while SPxF panel is open so background keep-warm pings update donuts live
  setInterval(() => {
    if (spxfCard.classList.contains("open") && !spxfPriming) {
      void refreshStatus();
    }
  }, 10_000);

  primeFabricBtn.addEventListener("click", () => {
    drawer.classList.remove("open");
    void startSpxfPrime(false);
  });

  resetHudBtn.addEventListener("click", async () => {
    try {
      const r = await fetch("/api/tornus/hud-theme/reset", { method: "POST" });
      if (r.ok) {
        const data = await r.json();
        if (data.theme) applyHudTheme(data.theme);
        if (data.status) renderStatus(data.status);
      }
    } catch {}
  });

  function setHudMinimized(minimized) {
    telemetryBar.style.display = minimized ? "none" : "";
    dockEl.style.display = minimized ? "none" : "";
    if (minimized) {
      drawer.classList.remove("open");
      chatCard.classList.remove("open");
      planCard.classList.remove("open");
      spxfCard.classList.remove("open");
    }
    hudRestoreBtn.style.display = minimized ? "" : "none";
  }
  hudCollapseBtn.addEventListener("click", () => setHudMinimized(true));
  hudRestoreBtn.addEventListener("click", () => setHudMinimized(false));

  tierBtn.addEventListener("click", async () => {
    if (busy) return;
    const nextTier = currentTier === "content" ? "systems" : "content";
    try {
      const r = await fetch("/api/tornus/tier", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tier: nextTier }),
      });
      if (r.ok) {
        const data = await r.json();
        renderStatus(data.status);
      }
    } catch {
      // ignore
    }
  });

  saveBtn.addEventListener("click", async () => {
    if (busy) return;
    saveBtn.disabled = true;
    try {
      const r = await fetch("/api/tornus/checkpoint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = await r.json();
      if (r.ok) {
        renderStatus(data.status);
        startDonut(1000, "Checkpoint saved");
        finishDonut(
          true,
          "Checkpoint locked (" + (data.sha || "local") + ")",
          data.committed
            ? "Committed " + data.files.length + " file(s) to local git — live app is source of truth."
            : "Saved local snapshot of " + data.files.length + " file(s)."
        );
      }
    } catch {
      // ignore
    } finally {
      await refreshStatus();
    }
  });

  undoBtn.addEventListener("click", async () => {
    if (busy) return;
    const undoMarkMs = performance.now();
    try {
      const r = await fetch("/api/tornus/undo", { method: "POST" });
      if (r.ok) {
        const data = await r.json();
        renderStatus(data.status);
        if (Array.isArray(data?.revertedFiles) && data.revertedFiles.length > 0) {
          armWrapHmrDeliveryCheck(undoMarkMs, data.revertedFiles, "undo:" + (data.undoneId ?? Date.now()));
        }
      }
    } catch {
      // ignore
    }
  });

  exportHtmlBtn.addEventListener("click", async () => {
    if (busy) return;
    exportHtmlBtn.disabled = true;
    const prevLabel = exportHtmlBtn.textContent;
    exportHtmlBtn.textContent = "Packing…";
    const scenBtn = document.getElementById("tornus-scenario-switch-btn");
    const activeScenario =
      scenBtn && scenBtn.textContent && scenBtn.textContent.indexOf("Return") >= 0
        ? "dam"
        : "courtyard";
    startDonut(4000, "Bundling standalone <12 MB WebGPU HTML…", { deterministic: true });
    thoughtStream.textContent =
      "Bundling Three.js r188 WebGPU + TSL shaders + physics + gzipped CC0 assets into a single zero-server .html file…";
    try {
      const r = await fetch("/api/tornus/export-html", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario: activeScenario }),
      });
      const data = await r.json();
      if (!r.ok || !data || !data.html) {
        throw new Error((data && data.error) || "Export failed (HTTP " + r.status + ")");
      }
      const blob = new Blob([data.html], { type: "text/html;charset=utf-8" });
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = dlUrl;
      a.download = data.filename || "tornus-world.html";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(dlUrl), 10000);
      const mb = (Number(data.byteLength || 0) / (1024 * 1024)).toFixed(2);
      const embCount = Array.isArray(data.embeddedAssets) ? data.embeddedAssets.length : 0;
      finishDonut(
        true,
        "Exported " + (data.filename || "tornus-world.html") + " (" + mb + " MB)",
        "Zero-server standalone WebGPU file downloaded (" +
          mb +
          " MB < 12 MB cap · " +
          embCount +
          " embedded asset bundle" +
          (embCount === 1 ? "" : "s") +
          "). Open directly in any WebGPU browser."
      );
    } catch (err) {
      finishDonut(
        false,
        "HTML export failed",
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      exportHtmlBtn.disabled = false;
      exportHtmlBtn.textContent = prevLabel;
    }
  });

  drawerBtn.addEventListener("click", () => {
    drawer.classList.toggle("open");
    if (drawer.classList.contains("open")) void refreshStatus();
  });

  // Universal Web Speech API live voice capture shared across EVERY Tornus text field:
  // main Build/Shape bar, Co-Creation Fork chat input, Stage Plan Review stage briefs, and Plan Review notes.
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let listening = false;
  let speechBaseText = "";
  let speechFinalText = "";
  let activeVoiceTarget = null;
  let activeVoiceBtn = null;
  let activeVoiceSavedPlaceholder = "";
  let pendingVoiceSwitch = null;

  function restoreVoiceTargetPlaceholder(targetEl) {
    if (!targetEl) return;
    if (targetEl === promptInput) {
      targetEl.placeholder = hudMode === "discuss"
        ? "Ask about the codebase, Poly Haven/Wikimedia assets, or refine an idea..."
        : "Speak or type a live change to this running software...";
    } else if (activeVoiceSavedPlaceholder) {
      targetEl.placeholder = activeVoiceSavedPlaceholder;
    }
  }

  function stopVoiceDictation() {
    pendingVoiceSwitch = null;
    const prevTarget = activeVoiceTarget;
    const prevBtn = activeVoiceBtn;
    const wasListening = listening;
    listening = false;
    if (prevBtn) prevBtn.classList.remove("listening");
    restoreVoiceTargetPlaceholder(prevTarget);
    activeVoiceTarget = null;
    activeVoiceBtn = null;
    activeVoiceSavedPlaceholder = "";
    if (wasListening && recognition) {
      try {
        recognition.stop();
      } catch {}
    }
  }

  function startVoiceOnTarget(targetEl, btnEl) {
    if (!recognition || !targetEl || !btnEl) return;
    activeVoiceTarget = targetEl;
    activeVoiceBtn = btnEl;
    activeVoiceSavedPlaceholder = targetEl.placeholder || "";
    speechBaseText = (targetEl.value || "").trim();
    speechFinalText = "";
    listening = true;
    btnEl.classList.add("listening");
    targetEl.placeholder = "Listening... click mic again to stop & edit";
    targetEl.focus();
    try {
      recognition.start();
    } catch {
      listening = false;
      btnEl.classList.remove("listening");
      restoreVoiceTargetPlaceholder(targetEl);
      activeVoiceTarget = null;
      activeVoiceBtn = null;
    }
  }

  function toggleVoiceDictation(targetEl, btnEl) {
    if (!targetEl || !btnEl) return;
    if (!recognition) {
      targetEl.focus();
      targetEl.placeholder = "Voice API unavailable in this browser — type here...";
      return;
    }
    if (listening && activeVoiceTarget === targetEl) {
      // Stop recording ONLY — NEVER auto-submit! Leave cursor at end so user can review/edit.
      const doneTarget = targetEl;
      stopVoiceDictation();
      if (doneTarget === promptInput) {
        doneTarget.placeholder = hudMode === "discuss"
          ? "Review/edit your question, then press Enter or click Ask..."
          : "Review/edit your prompt, then press Enter or click Shape...";
        syncClearBtn();
      }
      doneTarget.focus();
      try {
        doneTarget.setSelectionRange(doneTarget.value.length, doneTarget.value.length);
      } catch {}
      return;
    }
    if (listening) {
      // Switching mic cleanly from another field: stop active stream and resume on the newly clicked target in onend.
      pendingVoiceSwitch = { target: targetEl, btn: btnEl };
      const prevBtn = activeVoiceBtn;
      const prevTarget = activeVoiceTarget;
      listening = false;
      if (prevBtn) prevBtn.classList.remove("listening");
      restoreVoiceTargetPlaceholder(prevTarget);
      activeVoiceTarget = null;
      activeVoiceBtn = null;
      try {
        recognition.stop();
      } catch {
        const next = pendingVoiceSwitch;
        pendingVoiceSwitch = null;
        if (next) startVoiceOnTarget(next.target, next.btn);
      }
      return;
    }
    startVoiceOnTarget(targetEl, btnEl);
  }

  if (SpeechRec) {
    recognition = new SpeechRec();
    recognition.lang = "en-US";
    recognition.interimResults = true;
    recognition.continuous = true;
    recognition.onresult = (ev) => {
      const targetEl = activeVoiceTarget;
      if (!targetEl) return;
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const piece = ev.results[i][0].transcript;
        if (ev.results[i].isFinal) {
          speechFinalText += (speechFinalText ? " " : "") + piece.trim();
        } else {
          interim += piece;
        }
      }
      const combined = [speechBaseText, speechFinalText, interim.trim()].filter(Boolean).join(" ").trim();
      targetEl.value = combined;
      targetEl.dispatchEvent(new Event("input", { bubbles: true }));
      if (targetEl === promptInput) syncClearBtn();
    };
    recognition.onend = () => {
      const nextSwitch = pendingVoiceSwitch;
      pendingVoiceSwitch = null;
      if (nextSwitch) {
        startVoiceOnTarget(nextSwitch.target, nextSwitch.btn);
        return;
      }
      const prevTarget = activeVoiceTarget;
      const prevBtn = activeVoiceBtn;
      const wasListening = listening;
      listening = false;
      if (prevBtn) prevBtn.classList.remove("listening");
      restoreVoiceTargetPlaceholder(prevTarget);
      activeVoiceTarget = null;
      activeVoiceBtn = null;
      activeVoiceSavedPlaceholder = "";
      if (wasListening && prevTarget) {
        prevTarget.focus();
        try {
          prevTarget.setSelectionRange(prevTarget.value.length, prevTarget.value.length);
        } catch {}
      }
    };
    recognition.onerror = () => {
      stopVoiceDictation();
    };
  }

  micBtn.addEventListener("click", () => toggleVoiceDictation(promptInput, micBtn));
  if (planNotesMicBtn && planNotesInput) {
    planNotesMicBtn.addEventListener("click", () => toggleVoiceDictation(planNotesInput, planNotesMicBtn));
    planNotesInput.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && listening) stopVoiceDictation();
    });
  }
  if (chatMicBtn && chatInput) {
    chatMicBtn.addEventListener("click", () => toggleVoiceDictation(chatInput, chatMicBtn));
  }

  // Universal live runtime error traps (Mode 1 World Core + ANY wrapped Mode 2 web app)
  window.addEventListener("tornus:runtime-error", (ev) => {
    const detail = ev.detail || {};
    recordRuntimeError(detail.moduleId || "world-module", detail.message || "Unknown module error");
  });

  window.addEventListener("error", (ev) => {
    const msg = ev.error && ev.error.message ? ev.error.message : ev.message;
    const loc = ev.filename ? ev.filename.split("/").pop() + ":" + ev.lineno : "";
    recordRuntimeError("window.error", msg, loc);
  });

  window.addEventListener("unhandledrejection", (ev) => {
    const reason = ev.reason;
    const msg = reason instanceof Error ? reason.message : String(reason || "Unhandled promise rejection");
    recordRuntimeError("unhandledrejection", msg);
  });

  const origConsoleError = console.error.bind(console);
  console.error = (...args) => {
    origConsoleError(...args);
    try {
      const text = args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : "")).filter(Boolean).join(" ");
      if (text && !text.startsWith("[Tornus module error")) {
        runtimeErrorLog.push({ timestamp: Date.now(), source: "console.error", message: text.slice(0, 260) });
        if (runtimeErrorLog.length > 10) runtimeErrorLog.shift();
      }
    } catch {
      // never break console.error
    }
  };

  fixErrBtn.addEventListener("click", () => {
    if (!lastRuntimeErr) return;
    errToast.classList.remove("show");
    void submitInstruction(
      "Fix this live runtime error (" +
        (lastRuntimeErr.moduleId || "runtime") +
        "): " +
        lastRuntimeErr.message +
        (lastRuntimeErr.file ? " at " + lastRuntimeErr.file : "")
    );
  });

  dismissErrBtn.addEventListener("click", () => errToast.classList.remove("show"));

  cancelBtn.addEventListener("click", () => {
    void fetch("/api/tornus/cancel", { method: "POST" }).catch(() => {});
    if (activeAbortController) {
      activeAbortController.abort();
    }
  });

  closeProgressBtn.addEventListener("click", () => {
    progressCard.classList.remove("active");
    syncSpxfStack();
  });

  // Closed-Loop Look-Dev Panel & Live Browser Render Probe Executor
  makePanelDraggable(lookdevCard, lookdevHdr);
  let lookdevRunning = false;
  let lookdevAbortController = null;
  let lookdevCurrentRunId = "";

  function refreshLookDevModulesList() {
    if (!lookdevModuleSelect) return;
    const prev = lookdevModuleSelect.value;
    const mods =
      window.__TORNUS_CORE__ && typeof window.__TORNUS_CORE__.getMountedModules === "function"
        ? window.__TORNUS_CORE__.getMountedModules()
        : [];
    lookdevModuleSelect.innerHTML =
      '<option value="">Whole Scene</option>' +
      mods
        .map((m) => '<option value="' + escapeHtml(m) + '">Asset Bench: ' + escapeHtml(m) + "</option>")
        .join("");
    if (prev && mods.includes(prev)) lookdevModuleSelect.value = prev;
  }

  async function refreshLookDevStatus() {
    try {
      const r = await fetch("/api/tornus/lookdev/status");
      if (!r.ok) return;
      const data = await r.json();
      if (data.visionCritic && lookdevCriticPill) {
        lookdevCriticPill.textContent = data.visionCritic.multimodalEnabled
          ? data.visionCritic.provider + " VLM"
          : "$0 Deterministic";
      }
    } catch {}
  }

  async function executeBrowserRenderProbe(spec) {
    const core = window.__TORNUS_CORE__;
    if (core && typeof core.captureRenderProbe === "function") {
      return await core.captureRenderProbe(spec || {});
    }
    // Generic Mode 2 fallback: capture largest visible canvas + DOM/runtime snapshot
    const t0 = performance.now();
    try {
      const canvases = Array.from(document.querySelectorAll("canvas")).filter((c) => {
        const rect = c.getBoundingClientRect();
        return rect.width >= 64 && rect.height >= 48 && c.width > 0 && c.height > 0;
      });
      canvases.sort((a, b) => b.width * b.height - a.width * a.height);
      const src = canvases[0];
      const w = Math.max(160, Math.min(640, Math.round((spec && spec.resolution && spec.resolution[0]) || 480)));
      const h = Math.max(100, Math.min(360, Math.round((spec && spec.resolution && spec.resolution[1]) || 270)));
      let imageBase64 = "";
      let rgbaBase64 = "";
      if (src) {
        const off = document.createElement("canvas");
        off.width = w;
        off.height = h;
        const ctx = off.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(src, 0, 0, w, h);
          const dataUrl = off.toDataURL("image/png");
          imageBase64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
          const bytes = ctx.getImageData(0, 0, w, h).data;
          let bin = "";
          for (let i = 0; i < bytes.length; i += 0x8000) {
            bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
          }
          rgbaBase64 = btoa(bin);
        }
      }
      return {
        ok: true,
        mode: (spec && spec.mode) || "viewport",
        width: w,
        height: h,
        imageBase64,
        rgbaBase64,
        mimeType: "image/png",
        renderMs: Math.round(performance.now() - t0),
        liveState: collectLiveSnapshot(),
      };
    } catch (err) {
      return {
        ok: false,
        mode: (spec && spec.mode) || "viewport",
        renderMs: Math.round(performance.now() - t0),
        liveState: collectLiveSnapshot(),
        error: err && err.message ? err.message : String(err),
      };
    }
  }

  function appendLookDevLogCard(html, cls) {
    if (!lookdevLogEl) return;
    const div = document.createElement("div");
    div.className = "lookdev-pass" + (cls ? " " + cls : "");
    div.innerHTML = html;
    lookdevLogEl.prepend(div);
  }

  async function startLookDevLoop(dryRun) {
    if (lookdevRunning || busy) return;
    lookdevRunning = true;
    lookdevAbortController = new AbortController();
    lookdevRunBtn.disabled = true;
    lookdevAuditBtn.disabled = true;
    lookdevCancelBtn.style.display = "";
    lookdevLogEl.innerHTML = "";
    lookdevCurrentRunId = "";
    const targetMod = (lookdevModuleSelect && lookdevModuleSelect.value) || "";
    const includeRef = Boolean(lookdevPtCheckbox && lookdevPtCheckbox.checked);
    const maxPasses = dryRun ? 0 : Math.max(1, Number(lookdevPassesSelect && lookdevPassesSelect.value) || 3);
    const goal = (lookdevGoalInput && lookdevGoalInput.value.trim()) || "";
    lookdevStatusText.textContent = dryRun
      ? "Capturing baseline probe & running deterministic/VLM audit..."
      : "Running Look-Dev loop (" + maxPasses + " passes max)...";

    try {
      const resp = await fetch("/api/tornus/lookdev/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          goal,
          maxPasses,
          mode: targetMod ? "turntable" : includeRef ? "pathtrace" : "viewport",
          includeReference: includeRef,
          targetModule: targetMod || undefined,
          dryRun: Boolean(dryRun),
        }),
        signal: lookdevAbortController.signal,
      });
      if (!resp.ok || !resp.body) {
        throw new Error("Look-Dev HTTP " + resp.status);
      }
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const chunks = buf.split("\\n\\n");
        buf = chunks.pop() || "";
        for (const chunk of chunks) {
          const dataLine = chunk
            .split("\\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trim())
            .join("");
          if (!dataLine) continue;
          let evt;
          try {
            evt = JSON.parse(dataLine);
          } catch {
            continue;
          }
          if (evt.type === "lookdev_start") {
            lookdevCurrentRunId = evt.runId || "";
            if (lookdevCriticPill) {
              lookdevCriticPill.textContent =
                evt.visionProvider === "deterministic-only" ? "$0 Deterministic" : evt.visionProvider + " VLM";
            }
          } else if (evt.type === "probe_request") {
            lookdevStatusText.textContent = "Capturing live GPU render probe...";
            const probeResult = await executeBrowserRenderProbe(evt.spec);
            await fetch("/api/tornus/lookdev/probe-reply", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ probeId: evt.probeId, result: probeResult }),
            }).catch(() => {});
          } else if (evt.type === "probe_done") {
            const imgFile = evt.comparisonStripFile || evt.imageFile || "";
            const refTag = evt.referenceDelta
              ? " · SSIM " + evt.referenceDelta.ssim.toFixed(3) + " · RMSE " + evt.referenceDelta.rmse.toFixed(3)
              : "";
            lookdevStatusText.textContent = "Pass " + evt.pass + " probe captured (" + evt.renderMs + "ms" + refTag + ")";
            if (imgFile && lookdevCurrentRunId) {
              const url =
                "/api/tornus/lookdev/artifacts/" +
                encodeURIComponent(lookdevCurrentRunId) +
                "/" +
                encodeURIComponent(imgFile);
              appendLookDevLogCard(
                '<div style="display:flex;justify-content:space-between;color:#93c5fd;"><strong>Pass ' +
                  evt.pass +
                  " Probe</strong><span>" +
                  evt.renderMs +
                  "ms" +
                  escapeHtml(refTag) +
                  '</span></div><img class="lookdev-thumb" src="' +
                  url +
                  '" alt="Look-Dev Probe" />'
              );
            }
          } else if (evt.type === "critique" && evt.ticket) {
            const t = evt.ticket;
            appendLookDevLogCard(
              '<div style="display:flex;justify-content:space-between;"><strong>Pass ' +
                evt.pass +
                ' Critique</strong><span style="color:#6ee7b7;font-weight:700;">' +
                t.score +
                "/100</span></div><div style='color:#cbd5e1;margin-top:3px;'>" +
                escapeHtml(t.summary || "") +
                "</div>"
            );
          } else if (evt.type === "pass_start") {
            lookdevStatusText.textContent = "Pass " + evt.pass + "/" + evt.maxPasses + ": Savant patching on warm cache...";
          } else if (evt.type === "pass_kept") {
            appendLookDevLogCard(
              '<strong style="color:#6ee7b7;">✔ Pass ' +
                evt.pass +
                " Kept (Best " +
                evt.bestScore +
                '/100)</strong><div style="color:#cbd5e1;margin-top:2px;">' +
                escapeHtml(evt.record && evt.record.reason ? evt.record.reason : "") +
                "</div>",
              "kept"
            );
          } else if (evt.type === "pass_reverted") {
            appendLookDevLogCard(
              '<strong style="color:#fcd34d;">↺ Pass ' +
                evt.pass +
                " Reverted (Kept Best " +
                evt.bestScore +
                '/100)</strong><div style="color:#cbd5e1;margin-top:2px;">' +
                escapeHtml(evt.record && evt.record.reason ? evt.record.reason : "") +
                "</div>",
              "reverted"
            );
          } else if (evt.type === "lookdev_done" && evt.report) {
            const rep = evt.report;
            lookdevStatusText.textContent =
              "Done: " +
              rep.baselineScore +
              " → " +
              rep.bestScore +
              "/100 (" +
              rep.passesKept +
              " kept, " +
              rep.passesReverted +
              " reverted · $" +
              Number(rep.totalUsd || 0).toFixed(4) +
              ")";
            if (evt.status) renderStatus(evt.status);
          } else if (evt.type === "lookdev_error") {
            lookdevStatusText.textContent = "Error: " + (evt.message || "Look-Dev failed");
          }
        }
      }
    } catch (err) {
      if (!lookdevAbortController || !lookdevAbortController.signal.aborted) {
        lookdevStatusText.textContent = "Error: " + (err && err.message ? err.message : String(err));
      } else {
        lookdevStatusText.textContent = "Look-Dev cancelled.";
      }
    } finally {
      lookdevRunning = false;
      lookdevAbortController = null;
      lookdevRunBtn.disabled = false;
      lookdevAuditBtn.disabled = false;
      lookdevCancelBtn.style.display = "none";
      void refreshStatus();
    }
  }

  if (lookdevBtn && lookdevCard) {
    lookdevBtn.addEventListener("click", () => {
      const opening = !lookdevCard.classList.contains("open");
      lookdevCard.classList.toggle("open", opening);
      if (opening) {
        lookdevCard.style.zIndex = String(++topPanelZ);
        refreshLookDevModulesList();
        void refreshLookDevStatus();
      }
    });
  }
  if (lookdevLogEl) {
    lookdevLogEl.addEventListener("click", (e) => {
      const target = e.target;
      if (target && target.classList && target.classList.contains("lookdev-thumb") && target.src) {
        window.open(target.src, "_blank");
      }
    });
  }
  if (lookdevCloseBtn) {
    lookdevCloseBtn.addEventListener("click", () => lookdevCard.classList.remove("open"));
  }
  if (lookdevAuditBtn) {
    lookdevAuditBtn.addEventListener("click", () => void startLookDevLoop(true));
  }
  if (lookdevRunBtn) {
    lookdevRunBtn.addEventListener("click", () => void startLookDevLoop(false));
  }
  if (lookdevCancelBtn) {
    lookdevCancelBtn.addEventListener("click", () => {
      void fetch("/api/tornus/lookdev/cancel", { method: "POST" }).catch(() => {});
      if (lookdevAbortController) lookdevAbortController.abort();
    });
  }

  void refreshStatus();
})();
`;
}
