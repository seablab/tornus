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
          "Add a dark/light theme toggle button in the top header and a real-time search filter bar",
          "Add priority filter pills and a clean Web Audio completion chime when moving a task to Done",
          "Add a keyboard shortcuts help modal triggered by pressing ?",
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
        top: 16px;
        right: 16px;
        display: flex;
        align-items: center;
        gap: 8px;
        background: rgba(11, 15, 23, 0.82);
        backdrop-filter: blur(16px);
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 14px;
        padding: 8px 12px;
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
      .donut-fg.done { stroke: #48bb78; }
      .donut-fg.warn { stroke: #f6ad55; }
      .donut-fg.err { stroke: #fc8181; }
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
        width: min(740px, calc(100vw - 28px));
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
        align-items: center;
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
      .prompt-input {
        flex: 1;
        background: transparent;
        border: none;
        outline: none;
        color: #ffffff;
        font-size: 14px;
        padding: 6px 4px;
      }
      .prompt-input::placeholder {
        color: rgba(226, 232, 240, 0.5);
      }
      .send-btn {
        background: linear-gradient(135deg, #4299e1, #3182ce);
        border: none;
        color: #ffffff;
        border-radius: 11px;
        padding: 9px 16px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        flex-shrink: 0;
        transition: filter 0.15s ease;
      }
      .send-btn:hover:not(:disabled) { filter: brightness(1.12); }
      .send-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    </style>

    <div class="telemetry-bar interactive">
      <div id="status-dot" class="brand-dot" title="Cache status"></div>
      <span id="tokens-pill" class="pill">Loading context...</span>
      <span id="cache-pill" class="pill amber">Cold</span>
      <span id="cost-pill" class="pill">$0.000</span>
      <button id="prime-btn" class="btn-sm" title="Warm Turn-1 prefix in Savant KV cache">Prime</button>
      <button id="mute-btn" class="btn-sm" title="Mute/unmute world audio and NPC speech">Audio: On</button>
      <button id="save-btn" class="btn-sm" disabled title="Save accepted live mutations as a local git checkpoint">Save</button>
      <button id="undo-btn" class="btn-sm" disabled title="Revert last live mutation">Undo</button>
      <button id="drawer-btn" class="btn-sm">Layers</button>
    </div>

    <div id="drawer" class="drawer interactive">
      <div>
        <h3>Stratified Context Architecture</h3>
        <div id="layers-content" class="layer-card"></div>
      </div>
      <div>
        <h3>Live Append-Only Mutation Tape</h3>
        <div id="history-content" style="display:flex;flex-direction:column;gap:8px;"></div>
      </div>
    </div>

    <div id="err-toast" class="err-toast interactive">
      <span id="err-text"></span>
      <button id="fix-err-btn" class="btn-sm">Auto-Fix</button>
      <button id="dismiss-err-btn" class="btn-sm">Dismiss</button>
    </div>

    <div id="progress-card" class="progress-card interactive">
      <div class="donut-wrap">
        <svg viewBox="0 0 64 64">
          <circle class="donut-bg" cx="32" cy="32" r="26"></circle>
          <circle id="donut-fg" class="donut-fg" cx="32" cy="32" r="26" stroke-dasharray="163.36" stroke-dashoffset="163.36"></circle>
        </svg>
        <div id="donut-center" class="donut-center">0s</div>
      </div>
      <div class="progress-body">
        <div class="progress-title">
          <span id="progress-phase">Working...</span>
          <div style="display:flex;align-items:center;gap:6px;">
            <span id="progress-eta" class="pill">~26s</span>
            <button id="cancel-btn" class="btn-sm" title="Cancel active request">Cancel</button>
            <button id="close-progress-btn" class="btn-sm" style="display:none;" title="Dismiss message">Close</button>
          </div>
        </div>
        <div id="thought-stream" class="thought-stream">Waiting for Savant stream...</div>
      </div>
    </div>

    <div class="dock interactive">
      <div id="chips" class="chips"></div>
      <div class="input-row">
        <button id="mic-btn" class="mic-btn" title="Hold or click to speak live mutation (Web Speech API)">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>
            <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
            <line x1="12" y1="19" x2="12" y2="23"></line>
            <line x1="8" y1="23" x2="16" y2="23"></line>
          </svg>
        </button>
        <input id="prompt-input" class="prompt-input" type="text" placeholder="Speak or type a live change to this running software..." />
        <button id="send-btn" class="send-btn">Shape</button>
      </div>
    </div>
  \`;

  const $ = (id) => shadow.getElementById(id);
  const statusDot = $("status-dot");
  const tokensPill = $("tokens-pill");
  const cachePill = $("cache-pill");
  const costPill = $("cost-pill");
  const primeBtn = $("prime-btn");
  const muteBtn = $("mute-btn");
  const saveBtn = $("save-btn");
  const undoBtn = $("undo-btn");
  const drawerBtn = $("drawer-btn");
  const drawer = $("drawer");
  const layersContent = $("layers-content");
  const historyContent = $("history-content");
  const progressCard = $("progress-card");
  const donutFg = $("donut-fg");
  const donutCenter = $("donut-center");
  const progressPhase = $("progress-phase");
  const progressEta = $("progress-eta");
  const cancelBtn = $("cancel-btn");
  const closeProgressBtn = $("close-progress-btn");
  const thoughtStream = $("thought-stream");
  const chipsEl = $("chips");
  const micBtn = $("mic-btn");
  const promptInput = $("prompt-input");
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

  QUICK_PROMPTS.forEach((p) => {
    const b = document.createElement("button");
    b.className = "chip";
    b.textContent = p.length > 54 ? p.slice(0, 52) + "…" : p;
    b.title = p;
    b.addEventListener("click", () => {
      promptInput.value = p;
      promptInput.focus();
    });
    chipsEl.appendChild(b);
  });

  function setDonutProgress(fraction, elapsedSec) {
    const clamped = Math.max(0.03, Math.min(1, fraction));
    donutFg.style.strokeDashoffset = String(CIRCUMFERENCE * (1 - clamped));
    donutCenter.textContent = elapsedSec.toFixed(1) + "s";
  }

  function startDonut(estMs, phaseLabel) {
    progressStart = performance.now();
    progressEstMs = Math.max(4000, estMs || 17000);
    donutFg.classList.remove("done", "warn", "err");
    cancelBtn.style.display = "";
    closeProgressBtn.style.display = "none";
    progressPhase.textContent = phaseLabel;
    progressEta.textContent = "est ~" + Math.round(progressEstMs / 1000) + "s";
    thoughtStream.textContent = "Sending append-only tail turn to SubQ Savant...";
    progressCard.classList.add("active");
    if (donutTimer) clearInterval(donutTimer);
    donutTimer = setInterval(() => {
      const elapsedMs = performance.now() - progressStart;
      // Smooth curve: linear up to 85% of ETA, then smooth asymptotic approach to 96%
      const ratio = elapsedMs / progressEstMs;
      const frac = ratio <= 0.85 ? ratio : 0.85 + 0.11 * (1 - Math.exp(-(ratio - 0.85) * 2.2));
      setDonutProgress(frac, elapsedMs / 1000);
    }, 100);
  }

  function finishDonut(ok, finalLabel, detail) {
    if (donutTimer) {
      clearInterval(donutTimer);
      donutTimer = null;
    }
    const elapsedSec = (performance.now() - progressStart) / 1000;
    donutFg.classList.remove("warn");
    donutFg.classList.toggle("done", ok);
    donutFg.classList.toggle("err", !ok);
    cancelBtn.style.display = "none";
    closeProgressBtn.style.display = ok ? "none" : "";
    setDonutProgress(1, elapsedSec);
    progressPhase.textContent = finalLabel;
    if (detail) thoughtStream.textContent = detail;
    if (ok) {
      setTimeout(() => {
        if (!busy) progressCard.classList.remove("active");
      }, 6500);
    }
  }

  function renderStatus(st) {
    if (!st) return;
    const tok = st.lastMeasuredPromptTokens || st.estContextTokens || 0;
    tokensPill.textContent = (tok / 1_000_000).toFixed(2) + "M tok · " + st.totalFiles + " files";
    statusDot.classList.toggle("primed", Boolean(st.primed));
    if (st.primed) {
      cachePill.textContent = st.lastCachePct > 0 ? st.lastCachePct.toFixed(2) + "% cached" : "Primed";
      cachePill.className = "pill green";
      primeBtn.style.display = "none";
    } else {
      cachePill.textContent = "Cold (click Prime)";
      cachePill.className = "pill amber";
      primeBtn.style.display = "";
    }
    costPill.textContent = "$" + Number(st.totalUsd || 0).toFixed(3);
    saveBtn.disabled = busy || !st.unsavedMutations;
    saveBtn.textContent = st.unsavedMutations ? "Save (" + st.unsavedMutations + ")" : "Save";
    undoBtn.disabled = busy || !st.totalMutations;

    const l1 = st.layers?.layer1_capability;
    const l2 = st.layers?.layer2_malleable;
    const ex = st.excludedStats;
    layersContent.innerHTML = \`
      <div class="layer-row"><span class="muted">Layer 0 (Excluded substrate)</span><span class="mono">0 tok (\${ex?.filesSkipped ?? 0} skipped)</span></div>
      <div class="layer-row"><span class="muted">Layer 1 (Frozen engine & SDK)</span><span class="mono">\${((l1?.estTokens ?? 0)/1e6).toFixed(2)}M tok (\${l1?.files ?? 0} files)</span></div>
      <div class="layer-row"><span class="muted">Layer 2 (Malleable app v0)</span><span class="mono">\${((l2?.estTokens ?? 0)/1e3).toFixed(1)}K tok (\${l2?.files ?? 0} files)</span></div>
      <div class="layer-row"><span class="muted">Turn-1 Prefix Hash</span><span class="mono">\${st.prefixHash}</span></div>
      <div class="layer-row"><span class="muted">Model / Snap</span><span class="mono">\${st.model} + \${st.snapModel}</span></div>
      <div class="layer-row"><span class="muted">Avg Warm Mutation</span><span class="mono">\${st.avgWarmMs ? (st.avgWarmMs/1000).toFixed(1) + "s" : "—"} · 0 grep turns</span></div>
      <div class="layer-row"><span class="muted">Layer-1 Safety Rails</span><span class="mono">18ms watchdog · 120 obj · 64 bodies · 8 timers</span></div>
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
              \${h.selfRepaired ? '<span style="color:#fbd38d;">auto-repaired</span>' : ''}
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
      if (r.ok) renderStatus(await r.json());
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
    startDonut(progressEstMs, defaultPhase);

    let reasoningBuf = "";
    activeAbortController = new AbortController();
    try {
      const resp = await fetch(url, {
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
          if (evt.type === "phase") {
            donutFg.classList.remove("warn");
            progressPhase.textContent = evt.message || evt.phase;
            if (evt.estimatedMs) {
              progressEstMs = evt.estimatedMs;
              progressEta.textContent = "est ~" + Math.round(evt.estimatedMs / 1000) + "s";
            }
          } else if (evt.type === "retry") {
            donutFg.classList.add("warn");
            progressPhase.textContent = "Upstream retry #" + evt.attempt + " (waiting " + Math.round((evt.waitMs || 2000) / 1000) + "s)...";
            thoughtStream.textContent = "Transient upstream issue (" + (evt.reason || "rate limit/timeout") + ") — retrying automatically...";
          } else if (evt.type === "reasoning") {
            reasoningBuf += evt.text;
            const tail = reasoningBuf.replace(/\\s+/g, " ").trim().slice(-140);
            thoughtStream.textContent = "Savant thinking: " + tail;
          } else if (evt.type === "content") {
            thoughtStream.textContent = "Streaming verified Tornus patch (" + evt.chars + " chars)...";
          } else if (evt.type === "repair") {
            donutFg.classList.add("warn");
            thoughtStream.textContent = "Verifier caught: " + String(evt.error || "validation issue").slice(0, 240);
          } else if (evt.type === "done") {
            finishedOk = true;
            renderStatus(evt.status);
            const rec = evt.record;
            const summaryLine = rec
              ? \`Hot-swapped \${rec.filesChanged.length} file(s) · \${rec.usage.cachePct.toFixed(2)}% cached · $\${rec.usage.estimatedUsd.toFixed(4)}\`
              : "Turn-1 prefix primed in Savant KV cache!";
            finishDonut(true, rec ? rec.spokenReply : "Cache Primed", summaryLine);
          } else if (evt.type === "error") {
            throw new Error(evt.message || "Mutation failed");
          }
        }
      }
      if (!finishedOk) {
        await refreshStatus();
        finishDonut(true, "Completed", "Live update applied.");
      }
    } catch (err) {
      const isAbort = err && err.name === "AbortError";
      finishDonut(false, isAbort ? "Cancelled" : "Mutation error", isAbort ? "Request cancelled by user." : (err instanceof Error ? err.message : String(err)));
    } finally {
      activeAbortController = null;
      busy = false;
      sendBtn.disabled = false;
      primeBtn.disabled = false;
      await refreshStatus();
    }
  }

  async function submitInstruction(text) {
    const clean = (text || "").trim();
    if (!clean || busy) return;
    promptInput.value = "";
    const liveState =
      typeof window.__TORNUS_WORLD_STATE__ === "function"
        ? window.__TORNUS_WORLD_STATE__()
        : { url: window.location.href, title: document.title };
    await streamSsePost(
      "/api/tornus/mutate",
      { instruction: clean, liveState },
      "Shaping live software via SubQ Savant..."
    );
  }

  sendBtn.addEventListener("click", () => void submitInstruction(promptInput.value));
  promptInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitInstruction(promptInput.value);
    }
  });

  primeBtn.addEventListener("click", () => {
    void streamSsePost("/api/tornus/prime", {}, "Priming frozen Turn-1 context in Savant cache...");
  });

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
    try {
      const r = await fetch("/api/tornus/undo", { method: "POST" });
      if (r.ok) {
        const data = await r.json();
        renderStatus(data.status);
      }
    } catch {
      // ignore
    }
  });

  drawerBtn.addEventListener("click", () => {
    drawer.classList.toggle("open");
    if (drawer.classList.contains("open")) void refreshStatus();
  });

  // Web Speech API live voice capture (continuous mode — click mic to start, click again or press Enter to send so natural pauses never cut you off!)
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let listening = false;
  let speechBaseText = "";
  let speechFinalText = "";
  if (SpeechRec) {
    recognition = new SpeechRec();
    recognition.lang = "en-US";
    recognition.interimResults = true;
    recognition.continuous = true;
    recognition.onresult = (ev) => {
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
      promptInput.value = combined;
    };
    recognition.onend = () => {
      const wasListening = listening;
      listening = false;
      micBtn.classList.remove("listening");
      promptInput.placeholder = "Speak or type a live change to this running software...";
      if (wasListening && promptInput.value.trim()) {
        promptInput.focus();
      }
    };
    recognition.onerror = () => {
      listening = false;
      micBtn.classList.remove("listening");
      promptInput.placeholder = "Speak or type a live change to this running software...";
    };
  }

  micBtn.addEventListener("click", () => {
    if (!recognition) {
      promptInput.focus();
      promptInput.placeholder = "Voice API unavailable in this browser — type your live change here...";
      return;
    }
    if (listening) {
      listening = false;
      micBtn.classList.remove("listening");
      recognition.stop();
      promptInput.placeholder = "Speak or type a live change to this running software...";
      if (promptInput.value.trim()) {
        void submitInstruction(promptInput.value.trim());
      }
    } else {
      speechBaseText = promptInput.value.trim();
      speechFinalText = "";
      listening = true;
      micBtn.classList.add("listening");
      promptInput.placeholder = "Listening... speak freely, click mic again (or press Enter) to send";
      recognition.start();
    }
  });

  // Catch live runtime module errors from Tornus World Core and offer 1-click Auto-Fix
  window.addEventListener("tornus:runtime-error", (ev) => {
    const detail = ev.detail || {};
    lastRuntimeErr = detail;
    errText.textContent = "Runtime error in " + (detail.moduleId || "module") + ": " + (detail.message || "");
    errToast.classList.add("show");
  });

  fixErrBtn.addEventListener("click", () => {
    if (!lastRuntimeErr) return;
    errToast.classList.remove("show");
    void submitInstruction(
      "Fix the runtime error in module '" +
        lastRuntimeErr.moduleId +
        "': " +
        lastRuntimeErr.message
    );
  });

  dismissErrBtn.addEventListener("click", () => errToast.classList.remove("show"));

  cancelBtn.addEventListener("click", () => {
    if (activeAbortController) {
      activeAbortController.abort();
    }
  });

  closeProgressBtn.addEventListener("click", () => {
    progressCard.classList.remove("active");
  });

  void refreshStatus();
})();
`;
}
