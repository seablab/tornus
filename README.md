# Tornus

> **Seabrook Lab:** [lab.seabrook.co](https://lab.seabrook.co/) · **Project page:** [lab.seabrook.co/tornus](https://lab.seabrook.co/tornus/) · **Repository:** [github.com/seablab/tornus](https://github.com/seablab/tornus)

**Runtime-malleable software shaped live from inside the running program — powered by SubQ Savant's 4M-token context (scaled live to `9.60M` simultaneous hot tokens across 7 Prefix Banks in Excalidraw and `12.94M` verified hot tokens via Staged Prefix Fusion (`SPxF`)) and SubQ Snap System-1 routing.**

> *Tornus* (Latin/Greek *tornos*): the lathe — the tool that shapes an object **while it is actively spinning**.

## Tornus in Action (All Three Modes + `9.60M` `SPxF`)

![Tornus 3D Courtyard with Stage Plan Review](docs/assets/mode1-courtyard-plan-review.png)
*Live 3D starter courtyard (`1.71M` tokens primed in Turn 1): type a plain-English prompt (`"Recreate the Dam level from GoldenEye 007 faithfully"`) and inspect or edit the 3-stage plan before clicking **Approve & Build**.*

| Mode 1 · Live 3D Snap + Savant NPC Banter | Mode 1 · Live Genre Flip → 2D Isometric Courtyard RPG |
|---|---|
| ![Mode 1 3D Courtyard Abraham Lincoln and Max Quip](docs/assets/mode1-lincoln-max-snap.jpg)<br>*Live in-world Abraham Lincoln & Max Quip debating via `SubQ Snap` decision badges (`72%`/`87%`) + `SubQ Savant` dialogue* | ![Mode 1 2D Isometric Courtyard RPG](docs/assets/mode1-isometric-courtyard.jpg)<br>*Same live 3D courtyard flipped into a 2D pixel-art isometric adventure keeping Lincoln, the Comedian & patrolling robot* |
| **Mode 1 · Grounded 3D World Result (`1.73M` tok)** | **Mode 2 · Real Open-Source Excalidraw (`1.54M` tok)** |
| ![Mode 1 3D World Grounded Dam](docs/assets/mode1-3d-world-dam.png)<br>*Grounded 3D Dam crest built from the plan above with Poly Haven CC0 PBR/HDRI & mission HUD (`99.65%` cached · `$0.276`)* | ![Mode 2 Excalidraw Grounded Solar System](docs/assets/mode2-excalidraw-solar-system.png)<br>*Native Excalidraw Solar System gallery stamping real NASA Cassini imagery (`99.72%` cached · `$0.086`)* |
| **Mode 2 + `SPxF` · `9.59M` Hot Across `7/7` Prefix Banks** | **Mode 2 + `SPxF` · 4-Mode WebGL2 Optical Lens** |
| ![Mode 2 SPxF 7 Prefix Banks 9.59M Hot](docs/assets/mode2-spxf-7banks.png)<br>*One-click `SPxF` climbing to `9.59M` hot tokens across 7 disjoint prefix banks (`100.0%` cached on frozen banks)* | ![Mode 2 Excalidraw WebGL2 Black Hole Lens](docs/assets/mode2-excalidraw-webgl-lens.png)<br>*Live GPU Black Hole Gravity Warp, Prismatic Glass, Neon Blueprint & Liquid Ripple over plain sketches* |

![Mode 3 Live Python 3 TUI Hot-Reload](docs/assets/mode3-python-tui.png)
*Mode 3 (`tornus connect`): non-browser Python 3 orbital TUI hot-reloading 5× planet discs, magenta Comet & a docking ship via `py_compile` + `importlib.reload` (`tick=5815` preserved · `$0.003`).*

## Why Tornus Requires SubQ Savant's 4M Context (and SubQ Snap)

Today, repositories sit at the center of software and users sit downstream of frozen releases. **Tornus flips that model into software as clay:** you open a running 3D world or an existing open-source app like **Excalidraw**, speak or type a feature you wish existed, and watch real TypeScript compile, verify, and hot-swap live into the running program—with **no IDE, no manual git workflow, and no reload**.

**Why a short-context model with RAG or agentic grep loops cannot deliver this experience:**
1. **Whole-app + whole-SDK coherence in a single pass:** Tornus packs the entire application source *plus* full runtime SDK internals (`1.55M–1.73M` tokens across `743–1,093` files in a single Turn-1 prefix) so **SubQ Savant (`subq-savant-1.4`)** sees every React hook, state atom, canvas renderer, Three.js shader, Cannon-es physics body, and Tone.js synth API simultaneously—shipping `300–1,600`-line multi-file subsystems (like a live 2D Verlet cloth physics simulator or WebGL2 chromatic shader lens inside Excalidraw) in **1 single pass** with `0` grep/search loops.
2. **Sub-10s to sub-minute interactive economics via Stratified Prefix Caching:** Locking Layer 1 (frozen engine/SDKs) and Layer 2 (initial codebase) into an immutable Turn-1 prefix lets every live mutation append a tiny delta turn at **`99.5%–99.99%` KV cache reuse** (`8.5s` quick tweaks, `$0.02–$0.03`/turn). Any `1M`-ceiling dense model rejects these snapshots outright (`HTTP 400`).
3. **Dual-Process Speed with SubQ Snap (`subq-snap-1.3`):** Every user prompt hits Snap first in **`~115–200ms`** (`$0.000003`) to classify scope (`quick_tweak` vs `single_feature` vs `multi_system`), route Safe Malleable HUD edits (`0.94s`), dispatch optional multi-bank `SPxF` consults, and drive live in-world NPC decisions.
4. **Beyond 4M via Optional Staged Prefix Fusion (`SPxF`):** One click on the **`SPxF`** HUD button activates disjoint prefix residency across multiple isolated cached Prefix Banks—climbing live from `1.54M` to **`9.60M` simultaneously hot tokens across `7/7` prefix banks** on a single API key (with `12.94M` verified across 4 larger banks). The full empirical research program behind Tornus's multi-bank architecture is published as three companion preprints on Zenodo:
   - **Paper 1 — *The Inference Workspace: Measuring, Predicting, and Increasing Sustainable Capacity Beyond a Single Context Window*:** [10.5281/zenodo.25335403](https://doi.org/10.5281/zenodo.25335403)
   - **Paper 2 — *Staged Prefix Fusion: Constructing and Operating Multi-Bank Inference Workspaces Over Unmodified APIs*:** [10.5281/zenodo.25396207](https://doi.org/10.5281/zenodo.25396207)
   - **Paper 3 — *Answer Substitution in Multi-Agent Systems: Compiled Conclusions, Pre-Edit Retrieval, and Inline Provenance*:** [10.5281/zenodo.25397729](https://doi.org/10.5281/zenodo.25397729)

---

## Three Modes on One Engine

### Mode 1: Live 3D Malleable World (`npm run world`)
Walk around a sunlit 3D courtyard (`Three.js` + `Cannon-es` physics + `Tone.js` procedural audio) backed by **`1.69M` measured Savant tokens** (`1,091` files) and speak changes directly into existence while the world keeps running:
- *"Change the glowing sphere inside the courtyard rings to warm golden amber"* -> **`8.5s`** (`99.976%` cached · `$0.0171` · 118 reasoning tokens)
- *"Spawn a small wheeled companion robot in front of me that patrols around the courtyard and plays a cheerful Tone.js chime whenever I walk near it"* -> **`44.1s`** (`99.616%` cached · `$0.0189` · 0 reasoning tokens · 0 `tsc` errors)
- *"Spawn Abraham Lincoln and a witty stand-up comedian in the courtyard, fetch Lincoln's real history via `fetchKnowledge`, wire their behavior through SubQ Snap, and give me a voice-synced chat box to talk to both of them"*
- *"Place a spaceship with a cockpit on the ground near me so I can get in, fly into space, and warp across a scale solar system with Earth under the courtyard"*
- *"Move the Tornus prompt bar to the top, make the progress donut 35% bigger, and hide the cost pill"* -> **`0.94s`** (`$0.00016` via Safe Malleable HUD)

Every edit writes and hot-swaps real TypeScript modules under `world/src/modules/*.ts` in a single pass — zero pre-canned cheat switches, zero full-page reloads, zero camera resets.

### Mode 2: Existing-App Wrap Mode (`npm run wrap -- <dir> [--knowledge ...] [--specialist ...]`)
Point Tornus at **any** local Vite/web repository. Tornus classifies the app via its `tornus.json` Layer Manifest, optionally preloads entire SDKs/docs into leftover Layer 1 context (`--knowledge`) or attaches a second 3.66M-token Specialist Brain (`--specialist`), injects its Shadow-DOM Voice + Radial Donut + Live Tier Toggle + 1-click **Save** HUD, and hot-shapes the running app live:

```bash
npm run wrap -- examples/demo-app
# Preload Tone.js ESM source into leftover Layer 1 context (375 files, 317K tokens):
npm run wrap -- examples/demo-app --knowledge node_modules/tone/build/esm
# Attach a second independent Brain B Specialist stream (>5.3M combined live tokens!):
npm run world -- --specialist node_modules/three/examples/jsm/postprocessing,node_modules/tone/build/esm
```

### Mode 3: Non-Browser Runtime Mode (`npm run connect -- <dir>`)
Tornus is **not browser-only**. Any local program — Python TUI, game server, daemon, or native tool — becomes runtime-malleable by exposing two tiny local HTTP endpoints (`GET /state`, `POST /reload`) and a `tornus.json` manifest using `HttpHostAdapter`. Ships with a zero-dependency **Python 3 live orbital terminal simulation** (`examples/python-tui/`):

```bash
# Terminal 1: start the live Python orbital TUI (renders live ANSI orbits + HTTP control port)
python3 examples/python-tui/host.py

# Terminal 2: attach Tornus CLI over HttpHostAdapter (verifies via `python3 -m py_compile` + live `importlib.reload`)
npm run connect -- examples/python-tui
```

---

## Architecture: Dual-Process System-1/System-2 + Staged Prefix Fusion (`SPxF`)

```mermaid
flowchart LR
  User["User Voice / Text Inside Running Software"] --> Snap["SubQ Snap System-1 Router (~120ms, $0.000003)"]
  Snap -- "surface=hud_ui" --> HudTheme["Safe Malleable HUD (~0.9s, Undo/Reset, Recovery Plane Frozen)"]
  Snap -- "consultSpecialist=yes" --> FrozenBanks["SPxF Frozen Prefix Banks (up to 12.94M Staged Context Set, 99.99% cached)"]
  FrozenBanks -- "Cited [S####] FUSION_PACKET" --> Session["Tornus Mutable-Tail Tape + Latency Governor"]
  User --> Ground["Pre-Build Grounding Bridge (Wikipedia Blueprints + CC0/Wikimedia Pre-Fetch + Scene Intent)"]
  Ground --> PlanReview["Interactive Stage Plan Review & Rebased Companion Fork (Co-Creation Chat)"]
  PlanReview --> Session
  Snap -- "scope: quick_tweak / single_feature / multi_system" --> Session
  subgraph Turn1["Frozen Turn-1 Prefix (99.6%–99.996% KV Cached · Sequential [L1-####] / [L2-###] Tags)"]
    L1["Layer 1: Frozen Engine, SDKs, Safety Rails, --knowledge (~1.58M–1.70M tok)"]
    L2B["Layer 2B: Systems & Mechanics (Live Toggle, Zero Cache Bust)"]
    L2A["Layer 2A: Content, Tuning & UI (Always Open)"]
  end
  Turn1 --> Session
  Session --> BrainA["Brain A: SubQ Savant Mutable-Tail Architect (subq-savant-1.4, 4M Context)"]
  BrainA --> Gate["Pre-Commit Verifier (esbuild + In-Memory tsc --noEmit / Adapter verify.command)"]
  Gate -- "Error -> Surgical In-Memory Repair" --> Session
  Gate -- "Pass -> Atomic Write" --> Adapter["Runtime-Agnostic HostAdapter (ViteBrowserAdapter / Proxy / HttpHostAdapter)"]
  Adapter --> Runtime["Running App / 3D World / Python TUI (State-Preserving Hot-Reload)"]
  Runtime -- "Live Snapshot + Post-HMR Auto-Heal" --> Session
  Runtime <--> NpcSnap["SubQ Snap NPC Cortex (~150ms) + Wikipedia + OpenStreetMap + Asset Bridge"]
```

---

## Key Innovations Built Specifically for SubQ Savant & SubQ Snap

### 1. SubQ Snap as System-1 Router, Latency Governor, Intent Clarifier & Progressive Staged Planner (`engine/snapRouter.ts`, `engine/intentClarifier.ts`, `engine/intentExpander.ts`, `engine/session.ts`)
Every spoken/typed prompt first passes through **SubQ Snap (`subq-snap-1.3`, `/v1/systemone`)** in **`112–223ms`** for **`$0.000003–$0.000004`** (one multi-question call):
- **Surface Routing:** Classifies `content_2a`, `systems_2b`, or `hud_ui` (`99.96%` confidence on HUD requests, routing straight to Tornus's `0.94s` Safe Malleable HUD without touching the 1.70M-token code tape).
- **Multi-Bank `SPxF` Prefix Bank Dispatch:** Routes across `1..N` named `frozen` Prefix Banks (`none | bank_1 | bank_2 | ...`) — verified `3/3` at **`99.2%–99.8%` confidence in `178–213ms`**.
- **Smart Clarify Ambiguity Gate (opt-in):** Classifies `clear` vs `ambiguous` (`4/4` verified at `95%–100%` confidence across both World and Wrap modes). Broad prompts (`"Make this an RPG"`, `"Add analytics to my app"`) surface **3 clickable architectural options in `~3.2s` (`$0.0002`)** before writing code.
- **Universal Progressive Staged Builder & Stage Plan Review (`Auto-Spec: On`):** Expands concise high-concept requests across *any* app into **1–3 ordered, isolated, independently runnable stages** (`Foundation` → `Core Interaction` → `Polish/Finale`) shown inside a draggable **Stage Plan Review** card where users can inspect grounded references & cached asset thumbnails, toggle `Replace Starter (Undo restores)` vs `Additive`, edit stages, or jump into the **Rebased Companion Fork (`Chat`)** before clicking **Approve & Build**.
- **System-1 Latency Governor & Live Redacted-Reasoning Heartbeat:** Calibrates Savant's planning budget to task scope (`quick_tweak` -> `8.5s`; `single_feature` -> `44.1s`; controlled spaceship A/B -> **`-86.3%` reasoning tokens**), tracks SubQ's redacted `{"delta":{"reasoning":null}}` SSE heartbeats live in the HUD with bank attribution, and enforces a calibrated runaway-reasoning circuit breaker.

### 2. Optional Staged Prefix Fusion (`SPxF`) & Disjoint Prefix Residency — Scaling Past 4M Live (`engine/cacheFabric.ts`, `engine/specialist.ts`)
When a single 4M context window isn't enough, Tornus can optionally activate **Staged Prefix Fusion (`SPxF`)** via one click on the **`SPxF`** HUD button—staging multiple disjoint, byte-isolated **Prefix Banks** (`1` `mutable-tail` codebase bank + `N` read-only `frozen` reference/SDK banks) in parallel prefix residency under one API key, paced by a rolling-60s TPM scheduler, deadline keep-warms, Stage-1 zero-cost local index pre-checks, and `STATUS: ABSTAIN`-filtered typed `FUSION_PACKET` handoffs routed by SubQ Snap:
- **Live 7-Bank `SPxF` inside Excalidraw (`9.60M` hot tokens across `7/7` prefix banks):** Clicking **`SPxF`** spins up per-bank circular loading donuts as the live token counter climbs past Savant's `4M` native ceiling (`1.54M` mutable-tail Excalidraw bank + `6` frozen reference banks at `100.0%` verified cache hit). Verified live building a 4-mode 60fps WebGL2 **Optical Lens** (**Prismatic Glass**, **Black Hole Gravity Warp**, **Neon Blueprint**, **Liquid Ripple**) with a theme-matched light-mode control panel despite `node_modules/` occupying `0` tokens in Brain A.
- **Dual-Savant Live Code + SDK Pipeline (`5.36M` tokens) & 4-Bank Ceiling Proof (`12.94M` hot tokens):** Verified `5.36M` tokens (`99.996%` / `99.947%` cached) in 3D World and **`12.94M` simultaneous hot tokens** across 4 disjoint `3.1M–3.4M` Prefix Banks (`99.996%` aggregate hit rate, `4/4` midpoint retrievals in `10.0s–13.2s`, `0` evictions).
- *Companion research preprints (published on Zenodo):* [Paper 1 — The Inference Workspace](https://doi.org/10.5281/zenodo.25335403) · [Paper 2 — Staged Prefix Fusion](https://doi.org/10.5281/zenodo.25396207) · [Paper 3 — Answer Substitution in Multi-Agent Systems](https://doi.org/10.5281/zenodo.25397729).

### 3. Stratified Context & 4-Tier Declarative Layer Manifest (`tornus.json`, `engine/manifest.ts`, `engine/packer.ts`)
Any app declares four clean malleability tiers in `tornus.json`, stamped with deterministic sequential `[L1-0001]` / `[L2-001]` index IDs for fast long-context lookup:
- **Layer 0 — Excluded Substrate (`0` tokens):** GPU/WebGL drivers, bundler internals (`.vite`, `dist`), binary/WASM vendor libs (`three/examples/jsm/libs`, `9.3 MB`), minified bundles, lockfiles.
- **Layer 1 — Frozen Invariants & Capability Surface (Read-Only):** Core engine/runtime SDKs (`three/src`, curated `three/examples/jsm`, `cannon-es`, `tone`, `world/src/runtime/*`, or `host.py` in Python TUI) + optional `--knowledge` docs. Patcher hard-blocks writes.
- **Layer 2B — Systems & Mechanics (`systems` tier):** Core substrate, lighting/atmosphere pipelines, or app data stores (`environment.ts`, `lighting.ts`, `src/store.ts`, `simulation.py`). Locked in `Tier: 2A Only`, unlocked with 1 click (`Tier: 2A+2B`) with **zero KV cache bust** (`99.004%` measured cache hit right across a live `2A -> 2A+2B` flip!).
- **Layer 2A — Content, Tuning & UI (`content` tier):** Spawned entities, gameplay modules, themes, UI controls (`world/src/modules/**`, `src/main.ts`, `renderer.py`). Always open.

### 4. Ephemeral Keep-Warm Heartbeat & Immutable Turn-1 Delta Tape (`engine/session.ts`)
- **Multi-turn KV prefix boundary (`[system, user(frozen_turn_1), assistant(ack)]`):** Turn 1 stays byte-identical forever; edits append compact tail turns (`99.6%–99.996%` measured cache hits).
- **Ephemeral Keep-Warm Ping (`Keep-Warm: Auto`):** SubQ's KV cache stays hot for ~5 minutes of inactivity. Tornus offers an opt-in 3.5-minute read-only heartbeat (`max_tokens: 128`, **0 tape growth**, auto-pauses after 25 min user inactivity) verified live at **`6.8s` · `99.996%` cached · `$0.01695`** — 10x cheaper and 15x faster than cold re-prefill.
- **Safe Malleable HUD (`engine/hudTheme.ts`):** Users can reshape Tornus's own HUD chrome in plain English (dock position, accent palette, progress donut scale, telemetry pills, compact mode) in **`~0.9s`** with full Undo + 1-click **Reset HUD**, while the recovery plane (`patcher.ts`, `session.ts`, Undo/Cancel) stays frozen in Layer 1 so users can never brick their own controls.

### 5. Bounded Malleability, Layer-1 Asset Bridge & Pre-Commit Safety (`engine/patcher.ts`, `engine/assetBridge.ts`, `engine/adapter.ts`, `world/src/runtime/core.ts`)
- **Three-layer pre-commit verifier + In-Memory Surgical Self-Repair (`mergeSurgicalRepairPlan`):** `esbuild` syntax check (`<15ms`) + relative import validation + in-memory cached TypeScript semantic check (`tsc --noEmit`, `~410ms`, zero disk writes) OR custom `tornus.json` `verify.command`. When a large `create` candidate (>80 lines) fails verification on 1–2 lines, Tornus keeps it in memory and splices tiny `<<<REPLACE>>>` fixes instead of re-emitting 900+ lines.
- **Pre-Build Multi-Wiki, Visual-Palette & Asset Grounding Bridge (`engine/preBuildGrounding.ts`, `engine/knowledgePipeline.ts`, `engine/assetBridge.ts`, `world/src/runtime/core.ts`, `world/src/runtime/humanoid.ts`):** Before Stage 1 writes a line of code, `PreBuildGrounder` classifies `replace_world` vs `replace_feature` vs `additive`, pulls structural blueprints across SSRF-allowlisted MediaWiki sources (Wikipedia, StrategyWiki, Fandom, wiki.gg), samples 4-band pixel color & luminance palettes from fetched reference images, and pre-fetches verified CC0 **Poly Haven** (`875` PBR texture packs, `1,002` HDRIs, `522` GLTF models) and **Wikimedia Commons** bitmaps/SVGs into local same-origin zero-CORS disk cache (`1.0–4.5ms` warm hits). In 3D World mode, Layer 1 ships `scope.replaceStarterScene(...)` (100% Undo-reversible), `createCloudySkyDome()`, `createHazardStripeTexture()`, and articulated skeletal `runtime.createHumanoid(...)` + `runtime.createFirstPersonWeapon(...)` rigs.
- **Rebased Companion Fork (Co-Creation Chat) & Draggable Shadow-DOM HUD (`engine/session.ts`, `engine/hudInject.ts`):** Discuss architecture, inspect live Poly Haven/Wikimedia assets, or refine ideas on a lightweight ephemeral fork rebased off Brain A's warm prefix without polluting the Execution Tail; click **`Build from chat →`** to carry design memory cleanly into Stage Plan Review. All floating HUD windows (`SPxF`, `Layers`, `Chat`, `Plan Review`, `Progress`) are freely draggable and keyboard-isolated inside a closed Shadow DOM with editable voice transcripts and first-class `NOOP` cancellation.
- **Universal Performance Telemetry, `Guardrails: Auto / Lax` & Post-HMR Auto-Heal:** Every turn receives live browser telemetry (`performance`: `fps`, `domNodes`, `canvasCount`, `jsHeapMB`, `budgetStatus`, plus 3D `renderBudget` multi-pass counts, DOM layout overlap warnings, and runtime errors). Users can toggle **`Guardrails: Auto / Lax`** live in the Layers drawer with **zero KV cache bust** (`Auto` protects smooth FPS & watchdog rails; `Lax` lets power users push visual density/scale past FPS caps). A post-HMR watch window automatically heals live browser exceptions — verified live patching a cross-module Tone.js collision across *two* stacked files simultaneously in **`57.1s`** (`99.45%` cached, **`$0.0196`**).
- **Graceful Keep-Warm Handoff & Layer-1 Interactive Primitives (`world/src/runtime/core.ts`, `audio.ts`):** `awaitKeepWarmGracefully()` avoids TCP-abort `HTTP 429` concurrent-input overlaps; Shadow-DOM-safe input guard (`composedPath()`), auto-disposed `scope.isKeyDown` / `onKeyDown` / `onPointer*` / `onWheel` / `onContextMenu` / `addOverlay` / `onUpdate` / `setInterval` / `onCleanup`, spatial `runtime.screenToWorldRay` / `raycastGround` / `getEntityBounds`, monotonic Tone.js collision scheduling & `audio.speak` real `onStart`/`onEnd` hooks, logarithmic depth buffer, and zero-G EVA. In a controlled Before/After RTS stress test, these universal primitives cut raw manual listeners `5 -> 0`, achieved `9/9` spontaneous adoption, and cut Turn-2 code output `-82%` (`-107.4s` saved, `0` `tsc` errors).

---

## Verified Live Receipts & Pricing (`bench_receipts.json`)

All costs below are computed from verified published SubQ API rates (`subq-savant-1.4`: `$0.10/1M` uncached input, `$0.01/1M` cached input, `$0.50/1M` output including reasoning tokens; `subq-snap-1.3`: `$0.04/1M` input, `$0.00` output):

| Benchmark / Capability | Measured Tokens | Cache Hit | Wall Time | Verified Cost | Outcome |
|---|---:|---:|---:|---:|---|
| **SubQ Snap System-1 Router** (`6/6` routing suite) | `70–106` | — | **`0.11s–0.19s`** | **`$0.000003`** | `6/6` exact (`87%–100%` conf) |
| **Safe Malleable HUD** (top dock, amber, 1.35x donut, hide cost) | — | — | **`0.94s`** | **`$0.00016`** | Live SSE apply + Undo verified |
| **Ephemeral Keep-Warm Ping** (Mode 1 `1.69M` tok) | `1,694,385` | **`99.996%`** | **`6.8s`** | **`$0.01695`** | `0` tape growth · TTL refreshed |
| **Snap Fast-Path Quick Tweak** (Mode 1 `1.69M` tok) | `1,694,739` | **`99.976%`** | **`8.5s`** | **`$0.01713`** | `118` reasoning tok · 1st-try pass |
| **Snap Latency Governor — Companion Robot** (`1.70M` tok) | `1,704,985` | **`99.616%`** | **`44.1s`** (`10.7s` TTFT) | **`$0.01885`** | **`0` reasoning tok** · 0 `tsc` err |
| **Controlled Spaceship A/B (No Governor -> Snap Governor)** | `1,698,508` | **`99.837%`** | `179.6s` -> **`150.9s`** | `$0.0249` -> **`$0.0211`** | **`-86.3%` reasoning** (`11,175 -> 1,528`) |
| **Autonomous True-Scale Solar System** (zero `camera.far` hints) | `1,700,228` | **`99.706%`** | `375.9s` | **`$0.03331`** | Self-adjusted `camera.far` · 0 `tsc` err |
| **Dual-Savant >5.3M Proof** (`Brain A` + `Brain B`, `4,086` files) | **`5,357,069`** | **`99.996%` / `99.947%`** | **Brain B `21.2s`** (`117ms` Snap) | `$0.037` + `$0.021` | **+1.36M past 4M cap** · 0 `tsc` err |
| **`SPxF` 4-Bank Residency Proof** (4 disjoint `3.1–3.4M` banks) | **`12,939,888`** | **`99.996%`** | **`10.0s–13.2s`/hop** | **`$0.031–$0.034`/hop** | **`4/4` midpoint needles · 0 evictions** |
| **Live 7-Bank `SPxF` in Excalidraw** (`4-Mode WebGL2 Optical Lens`) | **`9,600,000`** (`7/7` banks) | **`100.0%`** (6 frozen) / **`99.89%`** (Brain A) | **2 stages** (`99.75%–99.89%` cached) | **`$0.03–$0.06`/stage** | **Prismatic Glass / Black Hole / Neon Blueprint / Liquid Ripple** · 0 brain-A `node_modules` |
| **Pre-Build Grounded GoldenEye Dam + Undo** (`replace_world`) | `1.71M–1.73M` | **`99.65%–99.81%`** | **`5.4m`** (3 stages) | **`$0.1028`** (3 stages) | **`18/18` HTTP 200 Poly Haven HDRI/PBR/GLTF** · 3-step Undo 100% restored · `0` err |
| **Pre-Build Grounded Excalidraw Solar System** (`wrap`) | `1.54M` | **`99.55%–99.83%`** | **`13.8s`** ground + `6.9m` | **`$0.0694`** (3 stages) | **2 Wiki refs + 4 cached NASA thumbs in Plan Review** · `0` repairs · `12/12` HTTP 200 |
| **3-Genre AAA Stress Test** (RTS + Street Racer + Action-RPG) | `1,695,694` | **`99.4%–99.97%`** | `120s–437s` | **`$0.022–$0.033`** | **`8/8` 1st-try `tsc` PASS (`655–1,605` lines)** · `9/9` Layer-1 adoption |
| **Smart Clarify + 3-Brain Fabric Routing** (`subq-snap-1.3`) | `36–95` | — | **`0.18s–0.22s`** (`3.2s` opts) | **`$0.000004` / `$0.0002`** | **`4/4` clarity (`95–100%`) · `3/3` bank routes (`99.2–99.8%`)** |
| **Layer-1 Asset Bridge (Plain-English PBR+HDRI+GLTF+Art)** | `1,703,118` | **`99.980%`** | `225.5s` (`1–4.5ms` asset hits) | **`$0.02363`** | **1st-try pass** · 4/4 loaders · `0` console err · `40/40` HTTP 200 |
| **6-Module Stacked Sanctuary → Black Hole + Auto-Heal** | `1.70M–1.75M` | **`99.45%–99.89%`** | `57.1s` cross-file auto-heal | **`$0.400` total** (`$0.0196` heal) | **`2,243` live lines** · surgical in-memory repair + 2-file auto-heal |
| **Progressive Staged Auto-Spec Planner** (World & Wrap) | — | — | **`4.1s`** (Linear 2D Kanban) | **`$0.00031–$0.00076`** | Clean 3-stage additive plans across 3D World & 2D React apps |
| **Mode 2 `wrap` on Excalidraw OSS Monorepo** (`6` live physics/EE/audio showcases) | `1,528,533` (`743` files) | **`99.53%–99.99%`** | `16.9s–292s` | **`$0.031`/turn avg** (`$1.12` / 36 turns) | **`8,245` live lines** (Verlet cloth, PSI plumbing, Ohm's-law circuits, rigid-body sketch physics) · `0` page err |
| **Mode 2 3-Brain Staged Prefix Fusion on Excalidraw** (`Brain A + 2 Specialist Banks`) | **`5,224,087`** (`2,022` files) | **`99.99%`** (Brain C) / **`99.88%`** (Brain A) | **Brain C `18.6s–28.3s`** (`148ms` Snap) | **`$0.174` total** (5 turns + 2 consults) | **+1.03M past 4M cap** · Live Web Audio Synth Patcher + FFT spectrogram + glowing cables · `0` page err |
| **Mode 2 `wrap --knowledge`** (`2A` -> live `2A+2B` tier flip) | `317,307` (`375` files) | **`99.87%` -> `99.00%`** | **`28.0s` / `28.1s`** | **`$0.0048` / `$0.0050`** | Zero cache bust across tier switch |
| **Mode 3 Non-Browser Python 3.14 TUI** (`HttpHostAdapter`) | — | warm | **`18.7s` / `40.3s`** | **`$0.0009` / `$0.0013`** | `py_compile` + live `importlib.reload` (state kept!) |
| **Lincoln + Max Quip Snap Debate** (Mode 1 `1.68M` tok) | `1,677,987` | **`99.754%`** | **`24.8s`** (`11.6s` TTFT) | **`$0.01870`** | Live Wikipedia + Snap + 3D speech bubbles |

*Why a 1M dense model or RAG coding loop can't match this:* `1.69M` tokens already exceeds every 1M dense model's hard input ceiling (`HTTP 400`), and Dual-Savant scales live cached working memory to **`5.36M` tokens** (`99.95%–99.996%` cached) with zero grep/search loops.

---

## Quick Start

```bash
git clone https://github.com/seablab/tornus.git
cd tornus
npm install
cp .env.example .env.local
# Edit .env.local and set SUBQ_API_KEY=<your key from console.subq.ai>
```

### Mode 1 — Live 3D Malleable World (`1.69M` tokens)
```bash
npm run world
# Opens http://localhost:5173
# Click "Prime" once (or enable Keep-Warm: Auto in Layers) and speak or type into the dock!
```

### Mode 2 — Wrap Any Existing Vite App (`--knowledge` / `--specialist`)
```bash
# Built-in Kanban demo app:
npm run wrap -- examples/demo-app --knowledge node_modules/tone/build/esm
# Opens http://localhost:5174 with the Shadow-DOM Voice & Radial-Donut HUD

# Or reproduce the Excalidraw demo (743 files, ~1.54M tok + 7-bank 9.60M SPxF):
git clone https://github.com/excalidraw/excalidraw.git ../excalidraw
(cd ../excalidraw && yarn install)
cp examples/excalidraw/tornus.json ../excalidraw/tornus.json
npm run wrap -- ../excalidraw
```

### Mode 3 — Connect to Any Non-Browser App (Python TUI Example)
```bash
# Terminal 1:
python3 examples/python-tui/host.py
# Terminal 2:
npm run connect -- examples/python-tui
```

### Inspect Layers, Run Tests & Benchmarks
```bash
npm run inspect
npm run inspect -- examples/demo-app --knowledge node_modules/tone/build/esm
npm run inspect -- examples/python-tui
npm test            # 35 unit tests covering packer, manifest, patcher, surgical repair, canvas self-blit guard, tsc gate, Snap, SPxF prefix banks & deadline keep-warm, PreBuildGrounding, Live Scene Inventory & continuity planner, reload-resilient multi-stage streaming, Post-HMR Visual Sanity Self-Heal, reversible replaceStarterScene & 2D takeover, Layer-1 humanoid/FP rigs, IntentClarifier, IntentExpander, AssetBridge, Guardrails, SavantClient circuit breaker, Co-Creation Fork, HUD, HttpHostAdapter, Layer-1 primitives
npm run typecheck   # 0 TypeScript errors
npm run bench -- --live
npm run playtest
```

---

## Third-Party Credits & License

Tornus is MIT licensed. Mode 1 bundles and credits the MIT-licensed open-source libraries [Three.js](https://threejs.org/), [cannon-es](https://pmndrs.github.io/cannon-es/), and [Tone.js](https://tonejs.github.io/) as its Layer 1 capability surface. Real-world geography data is fetched on demand from [OpenStreetMap](https://www.openstreetmap.org/copyright) (`© OpenStreetMap contributors`, ODbL), encyclopedic reference digests from [Wikipedia](https://www.wikipedia.org/) (CC BY-SA), and on-demand PBR textures, HDRI skies, GLTF 3D models, and open images via the Layer-1 Asset Bridge from [Poly Haven](https://polyhaven.com/) (CC0 1.0 Public Domain) and [Wikimedia Commons](https://commons.wikimedia.org/) (CC / Public Domain, with attribution preserved).
