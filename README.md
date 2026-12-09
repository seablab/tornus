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

## How Tornus Uses SubQ Savant & SubQ Snap

### 1. Stratified Context Architecture (`engine/packer.ts`)
Rather than dumping raw files indiscriminately, Tornus stratifies the workspace into three layers so every token in Savant's 4M window earns its keep:
- **Layer 0 — Opaque Substrate (`0` tokens, excluded):** WebGL drivers, bundler internals (`.vite`, `dist`), binary/WASM vendor libs (`three/examples/jsm/libs`, `9.3 MB`), minified bundles (`three/build`), lockfiles. Nothing the user asks for modifies WebGL itself.
- **Layer 1 — Frozen Capability Surface (`1,086` files · `~1.66M` measured Savant tokens, frozen forever in Turn 1):** Complete readable source code of `three/src/` + curated `three/examples/jsm/` (`objects/Sky`, `Water`, `postprocessing`, `shaders`, `controls`, `geometries`, `lights`, `modifiers`, `utils`), `cannon-es` 3D physics, `tone` procedural WebAudio instruments/effects, and the Tornus Runtime SDK (`world/src/runtime/*`). Because Savant sees the exact installed engine source, it wires real shader uniforms, physics colliders, audio synths, and AI bridges cleanly in one pass without hallucinating APIs.
- **Layer 2 — Malleable Live Application (`world/src/modules/*`, or target repo `src/*`):** Frozen at base `v0` in Turn 1 and evolved cleanly without ever busting the base prefix.

### 2. Multi-Turn Boundary + Append-Only Delta Tape (`engine/session.ts`)
Savant's KV prefix cache requires a clean multi-turn message boundary (`[system, user(frozen_turn_1), assistant(ack)]`) — stuffing the corpus into `system` or a single `user` turn yields `0%` cache hits. Furthermore, re-packing modified files into Turn 1 would bust the cache on every edit.

Tornus keeps **Turn 1 byte-for-byte immutable** and appends each spoken mutation + surgical JSON diff as a compact tail turn:
- Savant caches both Turn 1 **and** prior delta turns on 128-token blocks (`99.91%–99.99%` measured cache hits).
- Always configures `reasoning_effort: "low"` and `max_tokens: 8192` (avoiding `max_tokens = 2048` reasoning starvation).
- **Pre-commit `esbuild` compile + import gate (`engine/patcher.ts`):** Every created/modified file is parsed and import-checked in `< 15 ms` before touching disk. If an error is caught, disk stays untouched and Tornus runs an automatic 1-turn warm-cached self-repair.
- **Instant 1-click Undo:** Reverts exact pre-patch backups on disk (triggering HMR removal) and pops the tail turn off the message tape — keeping Turn 1..N-1 hot in cache.

### 3. Live Multi-Product Synergy: Savant + Snap + Knowledge Pipeline
- **SubQ Savant (`subq-savant-1.4`)** acts as the **1.67M-token live code architect** (and optional character dialogue voice).
- **SubQ Snap (`subq-snap-1.3`, `/v1/systemone`)** acts as the **sub-300ms calibrated NPC decision cortex** (`runtime.ai.snapDecide`), returning calibrated choice probabilities rendered live above each NPC's head (`SNAP: take_cover_and_check_bystanders (99.4%)`).
- **Live Knowledge Pipeline (`engine/knowledgePipeline.ts`):** `runtime.ai.fetchKnowledge(topic)` hydrates real encyclopedic facts from Wikipedia on demand (cached locally in `.tornus-cache/knowledge/`) so spoken historical NPCs ground their dialogue and Snap decisions in real facts.

---

## Live Verified Receipts (`npm run bench -- --live`)

Measured live on December 9, 2026 against the full `1,091`-file (`5.39 MB`) World Mode Stratified Context (`bench_receipts.json`):

| Step | Measured Tokens | Cache Hit | Wall Time | Est. Marginal Cost | Result |
|---|---:|---:|---:|---:|---|
| Live Knowledge Fetch (`Abraham Lincoln`) | — | fresh fetch | `0.39s` | `$0.0000` | 8 key facts hydrated & cached |
| Live SubQ Snap NPC Decision (`subq-snap-1.3`) | — | — | `0.30s` | — | `take_cover_and_check_bystanders` (**`99.39%`** conf) |
| Cold Prime (Frozen Turn 1, once at boot) | `1,665,798` | `0.00%` | ~`55s` | `$0.1666` | Prefix warmed (`a8d957fad22b66a7`) |
| **Live Mutation #1** (create levitating crystal + PointLight + Tone.js chime) | `1,665,952` | **`99.990%`** (`1,665,792`) | `27.2s` | **`$0.0174`** | 1st-try `esbuild` pass · 0 grep turns |
| **Live Mutation #2** (add orbiting fireflies + live speed slider control) | `1,667,462` | **`99.908%`** (`1,665,920`) | `32.7s` | **`$0.0176`** | 1st-try `esbuild` pass · 0 grep turns |
| **Instant Undo (×2)** | — | preserves prefix | `< 0.01s` | `$0.0000` | Disk restored byte-for-byte |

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

### Inspect Context Layers & Run Deterministic Tests
```bash
npm run inspect
npm run inspect -- examples/demo-app
npm test
npm run typecheck
npm run bench -- --live
```

---

## Third-Party Credits & License

Tornus is MIT licensed. Mode 1 bundles and credits the MIT-licensed open-source libraries [Three.js](https://threejs.org/), [cannon-es](https://pmndrs.github.io/cannon-es/), and [Tone.js](https://tonejs.github.io/) as its Layer 1 capability surface.
