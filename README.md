# Tornus

**Runtime-malleable software shaped live from inside the running program — powered by SubQ Savant's 4M-token context and SubQ Snap.**

> *Tornus* (Latin/Greek *tornos*): the lathe — the tool that shapes an object **while it is actively spinning**.

Today, repositories sit at the center of software and users sit downstream of frozen releases. When a running program carries its own 4M-token cached context, **the live experience becomes the source of truth**: the developer ships **Layer 1** (the invariants, engine, and capability rules that cannot break) frozen in cache, the user owns **Layer 2** as live clay reshaped in real time from inside the app, and **git becomes the backup ledger** via 1-click checkpoints.

And for smaller applications that don't fill 4M tokens on their own, Tornus uses the leftover window for **proactive expertise preloading** (`--knowledge`): load entire SDK source trees, platform documentation sets, or domain references into Layer 1 up front so the agent already holds the full space of what the software can become — no search loops, no guessing docs.

---

## Two Modes on One Engine

### Mode 1: Live 3D Malleable World (`npm run world`)
Walk around a sunlit 3D courtyard (`Three.js` + `Cannon-es` physics + `Tone.js` procedural audio) and speak changes directly into existence while the world keeps running:
- *"Add three swaying pine trees in front of me with soft shadows"*
- *"Switch to golden-hour sunset lighting with a Three.js Sky shader and warm sun glow"*
- *"Spawn Abraham Lincoln and a witty stand-up comedian in the courtyard, fetch Lincoln's real history via `fetchKnowledge`, wire their behavior through SubQ Snap, and have them debate each other with speech bubbles"*
- *"Make the courtyard pillars destructible with real Cannon-es physics and let me click anywhere to fire glowing cannonballs"*

Every edit writes and hot-swaps real TypeScript modules under `world/src/modules/*.ts` in a single pass — zero pre-canned cheat switches, zero full-page reloads, zero camera resets.

### Mode 2: Existing-App Wrap Mode (`npm run wrap -- <path-to-any-vite-app>`)
Point Tornus at **any** local Vite/web repository (up to 3.4M tokens). Tornus packs the codebase into Layer 2, optionally preloads entire SDKs, platform docs, or domain references into leftover Layer 1 context via `--knowledge`, injects its Shadow-DOM Voice + Radial Progress Donut + 1-click **Save** checkpoint HUD, and lets you talk buttons, sliders, filters, themes, and behaviors straight into your running app:

```bash
npm run wrap -- examples/demo-app
# or preload leftover Layer 1 context with full SDK/platform docs for a small app:
npm run wrap -- examples/demo-app --knowledge node_modules/tone/build/esm
# or point at any external Vite codebase on disk:
npm run wrap -- /path/to/your-vite-app --knowledge /path/to/sdk-docs
```

---

## Architecture: Stratified Context + Append-Only Delta Tape

```mermaid
flowchart LR
  User["User Voice / Text Inside Live App"] --> HUD["Floating Shadow-DOM HUD (Voice + Radial Donut)"]
  HUD --> Session["Tornus Append-Only Session Tape"]
  subgraph Turn1["Frozen Turn-1 Prefix (99.8%–99.99% KV Cached)"]
    L1["Layer 1: Engine Source, SDKs, Safety Rails, --knowledge (~1.66M tok)"]
    L2["Layer 2: Malleable App Base v0"]
  end
  Turn1 --> Session
  Session --> Savant["SubQ Savant (subq-savant-1.4, 4M Context)"]
  Savant --> Gate["Pre-Commit esbuild + TypeScript Semantic Verifier"]
  Gate -- "Error -> 1-Turn Warm Repair" --> Session
  Gate -- "Pass -> Atomic Write" --> HMR["Vite State-Preserving HMR (<150ms)"]
  HMR --> Runtime["Live App / 3D World + 18ms Watchdog + DOM/Scene Observer"]
  Runtime -- "Live Snapshot + Post-HMR Runtime Auto-Heal" --> Session
  Runtime <--> Snap["SubQ Snap (subq-snap-1.3, ~150ms NPC Decisions)"]
  Runtime <--> Pipelines["Wikipedia Knowledge + OpenStreetMap Geo"]
```

## How Tornus Uses SubQ Savant & SubQ Snap

### 1. Stratified Context & Declarative Layer Manifest (`tornus.json`, `engine/manifest.ts`, `engine/packer.ts`)
Rather than dumping raw files indiscriminately, Tornus stratifies any application into **four declarative layers** (defined in each app's `tornus.json` manifest) so every token in Savant's 4M window earns its keep and users can choose how deeply to reshape the running program:
- **Layer 0 — Opaque Substrate (`0` tokens, excluded):** WebGL drivers, bundler internals (`.vite`, `dist`), binary/WASM vendor libs (`three/examples/jsm/libs`, `9.3 MB`), minified bundles (`three/build`), lockfiles. Nothing the user asks for modifies WebGL itself.
- **Layer 1 — Frozen Invariants & Capability Surface (`1,086` files · `~1.66M` measured Savant tokens, read-only in Turn 1):** Complete readable source code of `three/src/` + curated `three/examples/jsm/`, `cannon-es` 3D physics, `tone` procedural WebAudio instruments/effects, and the Tornus Runtime SDK (`world/src/runtime/*`) — or any `--knowledge` SDK/docs preloaded in Mode 2. Savant reads all of it to wire real APIs cleanly, while the patcher hard-blocks edits to it.
- **Layer 2B — Systems & Mechanics (`systems` tier):** Core world substrate, lighting/atmosphere pipelines, or application data schemas (e.g. `world/src/modules/environment.ts`, `lighting.ts`, or `examples/demo-app/src/store.ts`). Locked when playing in `2A: Content` mode, unlocked live with 1 click (`Tier: 2A+2B`) with **zero KV cache bust**.
- **Layer 2A — Content, Tuning & UI (`content` tier):** Everyday gameplay modules, spawned entities, UI controls, themes, and parameters (`world/src/modules/**`, `src/main.ts`, `src/styles.css`). Always open in Layer 2.

### 1b. Runtime-Agnostic Host Adapter Protocol (`engine/adapter.ts`)
Tornus's core engine is decoupled from Vite and browsers behind a 3-method `HostAdapter` interface: `snapshot()` (pull live runtime state/errors), `verify()` (optional language-specific pre-commit command such as `python3 -m py_compile` or `cargo check`), and `reload(changedFiles)` (signal in-process hot-reload). Ships with both `ViteBrowserAdapter` (for Mode 1 & Mode 2 web apps) and `HttpHostAdapter` (`GET stateUrl` + `POST reloadUrl` over local HTTP for non-browser apps, desktop tools, or game engines).

### 2. Multi-Turn Boundary + Append-Only Delta Tape (`engine/session.ts`)
Savant's KV prefix cache requires a clean multi-turn message boundary (`[system, user(frozen_turn_1), assistant(ack)]`) — stuffing the corpus into `system` or a single `user` turn yields `0%` cache hits. Furthermore, re-packing modified files into Turn 1 would bust the cache on every edit.

Tornus keeps **Turn 1 byte-for-byte immutable** and appends each spoken mutation + surgical JSON diff as a compact tail turn:
- Savant caches both Turn 1 **and** prior delta turns on 128-token blocks (`99.91%–99.99%` measured cache hits).
- Always configures `reasoning_effort: "low"` and `max_tokens: 32768` (avoiding `max_tokens = 2048` reasoning starvation or truncation on large multi-file patches).
- **Three-layer pre-commit verifier (`engine/patcher.ts`):** Every staged file passes `esbuild` syntax checking (`<15ms`), relative import verification, AND an in-memory cached TypeScript semantic type-check (`~410ms`, zero disk writes) catching undefined symbols or wrong API calls BEFORE anything touches disk or Vite HMR. Any caught error triggers an automatic 1-turn warm-cached self-repair.
- **Instant 1-click Undo:** Reverts exact pre-patch backups on disk (triggering HMR removal) and pops the tail turn off the message tape — keeping Turn 1..N-1 hot in cache.

### 3. Live Multi-Product Synergy: Savant + Snap + Knowledge & Geography Pipelines
- **SubQ Savant (`subq-savant-1.4`)** acts as the **1.67M-token live code architect** (and character dialogue voice).
- **SubQ Snap (`subq-snap-1.3`, `/v1/systemone`)** acts as the **140–300ms calibrated NPC decision cortex** (`runtime.ai.snapDecide`), returning calibrated choice probabilities rendered live above each NPC's head (`SNAP: crack a joke (95%)`, `SNAP: inspect_glowing_phenomenon_scientifically (99.0%)`).
- **Live Knowledge Pipeline (`engine/knowledgePipeline.ts`):** `runtime.ai.fetchKnowledge(topic)` hydrates real encyclopedic facts from Wikipedia on demand (cached locally in `.tornus-cache/knowledge/`).
- **Live Real-World Geography Pipeline (`engine/geoPipeline.ts`):** `runtime.geo.fetchPlace(place, radiusMeters)` fetches real building footprints, heights, road centerlines, and named landmarks in local meters via OpenStreetMap Nominatim + `api.openstreetmap.org/api/0.6/map.json` (strictly rate-limited, bounded `<= 220m` radius, cached locally in `.tornus-cache/geo/`, attributed `© OpenStreetMap contributors (ODbL)`).

### 4. Bounded Malleability: Layer-1 Safety Rails (`world/src/runtime/core.ts`)
Users reshape Layer 2 freely without being able to crash the substrate:
- **Path & sandbox isolation:** Browser tab sandbox + strict Layer-2 path prefix enforcement (blocks `.env`, `.git`, `node_modules`, and `engine/`).
- **Three-layer pre-commit compile & TypeScript semantic gate:** Broken syntax, unresolved imports, undefined variables (`TS2304`), and mismatched API calls never touch disk; failed candidates trigger automatic 1-turn warm-cached self-repair.
- **Universal Live Runtime Introspection & Post-HMR Self-Healing (`engine/hudInject.ts`, `world/src/runtime/core.ts`):** Every mutation receives live telemetry from the running browser in **both Mode 1 and Mode 2**—visible DOM controls, headings, fixed-overlay overlap/overflow warnings, active scene lights/objects/duplicate warnings, and uncaught errors. A 2.6-second post-HMR watch window traps any new runtime exception or unhandled promise rejection and automatically runs one warm-cached self-heal turn with the real stack trace.
- **Per-module resource quotas & scoped lifecycle:** Max `120` top-level objects, `64` physics bodies, and `8` managed timers (`scope.setInterval`, min `50ms`), plus closure-safe `scope.onUpdate()` callbacks — all auto-disposed on hot-swap or Undo (including automatic `speechSynthesis.cancel()` and vehicle `setCameraOverride()` release).
- **Logarithmic-depth planetary scale & seamless EVA:** `2,000,000m` far clip plane, smooth surface-to-space sky/fog/lighting handoff, and automatic zero-G EVA when exiting a spacecraft in orbit.
- **18ms frame-time watchdog:** Automatically suspends any module whose `update()` exceeds `18ms` for `12` consecutive frames (or throws `5` consecutive runtime errors) and surfaces a 1-click **Auto-Fix** prompt.
- **Native FPS Pointer-Lock (`F` key):** Seamless toggle between HUD cursor mode and native center-crosshair FPS mouse-look (`runtime.getAimRay()`).

---

## Live Verified Receipts (`npm run bench -- --live` & Live Courtyard Session)

Measured live on December 9, 2026 against the full `1,091`-file (`5.39 MB`) World Mode Stratified Context (`bench_receipts.json` and `.tornus-sessions/receipts.jsonl`):

| Step | Measured Tokens | Cache Hit | Wall Time | Est. Marginal Cost | Result |
|---|---:|---:|---:|---:|---|
| Live Knowledge Fetch (`Abraham Lincoln` / `Marie Curie`) | — | fresh fetch | `0.39s` | `$0.0000` | 8 real facts hydrated & cached |
| Live SubQ Snap NPC Decision (`subq-snap-1.3`) | — | — | `0.14s–0.30s` | — | `99.0%–99.4%` calibrated decisions |
| Live OpenStreetMap Place (`Hyattsville` / `Embarcadero SF`) | — | fresh fetch | `~0.9s` | `$0.0000` | `80` / `28` real footprints + `65` streets |
| Cold Prime (Frozen Turn 1, once at boot) | `1,665,798` | `0.00%` | `57.4s` | `$0.1666` | Prefix warmed (`a8d957fad22b66a7`) |
| **Live Mutation** (create 144-line patrolling robot + Tone.js beeps) | `1,667,460` | **`99.915%`** | `22.3s` (`9.3s` TTFT) | **`$0.0177`** | 1st-try pass · 0 grep turns |
| **Live Mutation** (create 222-line Abraham Lincoln + Max Quip Snap debate) | `1,677,987` | **`99.754%`** | `24.8s` (`11.6s` TTFT) | **`$0.0187`** | 1st-try pass · 0 grep turns |
| **Live Mutation** (287-line interruptible dual-NPC chat + controls) | `1,685,629` | **`99.803%`** | `20.2s` (`6.4s` TTFT) | **`$0.0186`** | 1st-try pass · 0 grep turns |
| **Live Voice Debug** (silence auto-debate loop in `lincolnDebate.ts`) | `1,689,342` | **`99.773%`** | **`10.6s`** (`9.1s` TTFT) | **`$0.0175`** | 1st-try pass · 0 grep turns |
| **Live Voice Debug** (diagnose & fix queued `speechSynthesis` post-HMR) | `1,690,280` | **`99.937%`** | **`16.5s`** (`12.8s` TTFT) | **`$0.0178`** | 1st-try pass · 0 grep turns |
| **Live Mutation** (329-line speech-synced voice chat with mic) | `1,691,649` | **`99.917%`** | `30.7s` (`14.3s` TTFT) | **`$0.0192`** | 1st-try pass · 0 grep turns |
| **Plain-English Starship** (386-line cockpit ship, FTL drive, beacon, recall) | `1,672,531` | **`99.980%`** | `254.5s` | **`$0.0246`** | 1st-try pass · 0 `tsc` errors · zero API hints |
| **Plain-English Solar System** (430-line Earth, Sun `PointLight`, 8 planets, rings, warp) | `1,677,214` | **`99.716%`** | `212.3s` | **`$0.0239`** | 1st-try pass · 0 `tsc` errors · zero API hints |
| **Instant Undo & Git Checkpoint** | — | preserves prefix | `< 0.01s` | `$0.0000` | Disk restored / committed locally |

### Isolated Automated Playtest Suite (`npm run playtest` -> `playtest_receipts.json`)

| Suite & Turn | Cache Hit | Wall Time (TTFT) | Est. Cost | First-Try Pass | Notes |
|---|---:|---:|---:|---|---|
| **Mode 1 (`1.67M` tok) · Turn 1** (Pines + `Sky.js` golden-hour sunset) | **`99.987%`** | `66.4s` (`47.5s`) | `$0.0190` | Yes | Multi-file (`pineTrees.ts` + `lighting.ts`) |
| **Mode 1 (`1.67M` tok) · Turn 2** (Lincoln + Marie Curie Snap debate) | **`99.869%`** | `32.1s` (`14.8s`) | `$0.0178` | Yes | Live `fetchKnowledge` + `snapDecide` + `scope.setInterval` |
| **Mode 1 (`1.67M` tok) · Turn 3** (FPS crosshair physics orb launcher) | **`99.881%`** | `33.5s` (`14.9s`) | `$0.0178` | Yes | `runtime.getAimRay()` + Cannon-es + Tone.js |
| **Mode 1 (`1.67M` tok) · Turn 4** (Cross-module Snap reaction to orbs) | **`99.888%`** | `54.7s` (`28.3s`) | `$0.0183` | Yes | **`npx tsc --noEmit`: 0 errors after all 4 stacked turns** |
| **Mode 2 (`wrap --knowledge`) · Turn 1** (Dark/Light toggle + search) | **`99.716%`** | `109.8s` (`80.1s`) | `$0.0049` | Yes | 84 preloaded Tone.js files in Layer 1 + 4-file Kanban app |
| **Mode 2 (`wrap --knowledge`) · Turn 2** (Priority filters + audio chime) | **`95.690%`** | `50.3s` (`15.2s`) | `$0.0032` | Yes | Clean Undo restored all files byte-for-byte |

*Why a 1M dense model or RAG coding loop can't match this:* `1,665,798` tokens exceeds every 1M dense model's hard input ceiling (`HTTP 400`), and a small-context agent must burn 10–25 sequential grep/read/fix turns (2–6 minutes) to inspect Three.js internals, shader uniforms, physics bindings, and runtime contracts before touching code.

---

## Quick Start

```bash
git clone <repo-url> tornus
cd tornus
npm install
cp .env.example .env.local
# Edit .env.local and set SUBQ_API_KEY=<your key from console.subq.ai>
```

### Run Mode 1 — Live 3D Malleable World
```bash
npm run world
# Opens http://localhost:5173
# Click "Prime" once (or speak/type straight into the bottom dock)
```

### Run Mode 2 — Wrap Any Existing Vite App
```bash
npm run wrap -- examples/demo-app
# Opens http://localhost:5174 with the floating Tornus Voice & Radial-Donut HUD
```

### Inspect Context Layers, Automated Playtesting & Tests
```bash
npm run inspect
npm run inspect -- examples/demo-app --knowledge node_modules/tone/build/esm
npm test
npm run typecheck
npm run bench -- --live
npm run playtest        # Runs isolated sandbox stress-test across Mode 1 + Mode 2
```

---

## Third-Party Credits & License

Tornus is MIT licensed. Mode 1 bundles and credits the MIT-licensed open-source libraries [Three.js](https://threejs.org/), [cannon-es](https://pmndrs.github.io/cannon-es/), and [Tone.js](https://tonejs.github.io/) as its Layer 1 capability surface. Real-world geography data is fetched on demand from [OpenStreetMap](https://www.openstreetmap.org/copyright) (`© OpenStreetMap contributors`, ODbL), and encyclopedic reference digests from [Wikipedia](https://www.wikipedia.org/) (CC BY-SA).
