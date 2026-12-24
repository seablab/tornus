# Wrapping Your Own App with Tornus

You do not need to modify an existing codebase to make it live-malleable. Tornus wraps around local web apps (Vite, React, Next.js, Webpack, Astro, SvelteKit, monorepos) and non-browser programs (Python TUIs, daemons, local services) from the outside, packs the codebase into SubQ Savant's prefix cache, verifies every edit before it touches disk, and hot-swaps changes while the app stays running.

## Prerequisites

Before wrapping an app, make sure you have:

- **A Subquadratic API key (required):** Create an account at [console.subq.ai](https://console.subq.ai), add a few dollars of credit (a typical session costs `$0.20` to `$0.40`), and paste your key into `tornus/.env.local` as `SUBQ_API_KEY=...`. One key powers both **SubQ Savant** (`subq-savant-1.4`) and **SubQ Snap** (`subq-snap-1.3`). Tornus is built and tested specifically for Subquadratic—other providers are not currently tested or supported because Turn-1 whole-app prefixes (`1.5M–3.4M` tokens) exceed most other context windows and do not support Snap routing.
- **Node.js 24 LTS (20+ works for Tornus):** Download the Tornus ZIP (no Git required—double-click `Start-Tornus.bat` on Windows) or clone Tornus and run `npm install` (see [Get Running in 3 Minutes](../README.md#get-running-in-3-minutes)). Git is optional.
- **Chrome or Edge** *(recommended)* for full WebGPU support and the voice microphone button in the HUD (typing works in any browser).
- **Optional keys (not required to start):** `.env.example` also documents optional overrides in `tornus/.env.local` for VLM-assisted Look-Dev (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or a local OpenAI-compatible VLM), cloud TTS (`TORNUS_TTS_PROVIDER=openai`), and Tier-3 Reference-to-3D mesh generation (`TORNUS_MESH3D_URL`, `TRIPO_API_KEY`, `MESHY_API_KEY`, or `TORNUS_MESH3D_HF_SPACE`). By default, Tornus uses local zero-key Kokoro-82M neural TTS and `$0` deterministic Look-Dev checks.

Before experimenting on a real project, create a throwaway git branch in the target repo so your live changes stay isolated:

```bash
cd /path/to/your-app
git checkout -b tornus-play
```

Tornus never pushes to git. Inside the live HUD, **`Undo`** reverts edits on disk immediately and **`Save`** creates a local commit when you want to keep something.

---

## Pick Your Path

| What you are wrapping | Recommended mode | Needs `tornus.json`? |
|---|---|---|
| Simple Vite / React / TypeScript app (`index.html` + `src/`) | **Direct Vite wrap** (`npm run wrap -- <dir>`) | Optional |
| App with its own dev server (Next.js, Webpack, Astro, Remix, CRA, or a custom Vite monorepo like Excalidraw) | **Proxy wrap** (`npm run wrap -- <dir> --proxy <url>`) | Optional (recommended for monorepos) |
| Non-browser app (Python script, terminal UI, local server, game engine) | **Mode 3 Connect** (`npm run connect -- <dir>`) | Yes (`verify` + `http` adapter) |

---

## Step 1: Preview Your Context Budget Offline (Free)

Run `inspect` from inside your `tornus/` folder before spending any API credits:

```bash
npm run inspect -- /path/to/your-app
```

This scans the target folder locally in about a second and prints the exact file counts, token budget, and estimated cold/warm SubQ cost:

```text
=== TORNUS STRATIFIED CONTEXT INSPECTION (WRAP) ===
Root:             /path/to/your-app
Manifest:         none (auto heuristics)
Total Packed:     142 files · 0.68 MB · ~195,000 tokens
Layer 0 Skipped:  28 files (1.40 MB) -> 0 tokens
Layer 1 Frozen:   9 files · ~12,400 tokens
Layer 2B Systems: 0 files · ~0 tokens
Layer 2A Content: 133 files · ~182,600 tokens
Est. Cold Prime:  $0.0199 (once at boot)
Est. Warm Edit:   $0.0024 per live mutation (99.9%+ cached, 0 grep turns)
```

**What to look for:**
- Aim for **`Total Packed` under `~3.0M–3.4M` tokens** (wrap mode caps Turn 1 at `3.4M` by default to leave comfortable working room inside SubQ Savant's `4M` context window).
- Without a `tornus.json`, Tornus automatically skips `node_modules/`, `.git/`, `dist/`, `build/`, binaries, lockfiles, and files over `400 KB`, freezes `package.json`, `tsconfig*`, `vite.config*`, `*.d.ts`, and `*.md` in Layer 1, and leaves your source files open in Layer 2A.
- If a large repo hits the `3.4M` cap because of tests, translations, sample fixtures, or docs, add a `tornus.json` in Step 3 to exclude those folders cleanly.

---

## Step 2: Wrap Any Web App Immediately (Zero Config)

### Option A: Simple Vite app (Tornus serves it directly)

From inside your `tornus/` directory:

```bash
npm run wrap -- /path/to/your-app
```

Open **[http://localhost:5174](http://localhost:5174)** in Chrome or Edge, click **`Prime`** once in the Tornus bar, wait for the green **`Primed · ready`** pill, and start speaking or typing changes into the floating bottom prompt bar.

### Option B: Any framework or custom dev server (Proxy Wrap)

If your app uses Next.js, Webpack, Astro, Remix, SvelteKit, Create React App, or custom Vite plugins/aliases that only work when launched by the app's own dev script, use **Proxy Wrap**. Tornus runs a lightweight reverse proxy on `http://localhost:5174`, injects the floating Shadow-DOM HUD into the HTML response, forwards HMR WebSockets straight through, and leaves your app's own build pipeline untouched.

**Way 1 — Attach to a dev server you already started (e.g. on port `3000`):**

```bash
# Terminal 1: start your app normally
cd /path/to/your-app && npm run dev

# Terminal 2 (inside tornus/): proxy it on http://localhost:5174
npm run wrap -- /path/to/your-app --proxy http://127.0.0.1:3000
```

**Way 2 — Let Tornus start and stop your app's dev server automatically:**

```bash
npm run wrap -- /path/to/your-app \
  --proxy http://127.0.0.1:3000 \
  --dev-cmd "npm run dev -- --port 3000"
```

If the dev command needs to run inside a monorepo subdirectory (like `apps/web` or `excalidraw-app`), add `--dev-cwd apps/web`.

Then open **[http://localhost:5174](http://localhost:5174)** (always use Tornus's port `5174`, not the raw upstream port `3000`, so the Tornus HUD is injected), click **`Prime`** once, and start asking for changes.

---

## Step 3: Add a `tornus.json` Manifest (Recommended for Real Projects)

Once you know the app wraps cleanly, drop a `tornus.json` file in the root of your target project. This gives you four things:

1. **Cleaner token budgets** by excluding tests, locales, and generated files in `layer0_exclude`.
2. **Hard edit guardrails** so Savant can read your configs and core utilities in `layer1_frozen` (at 100% cache hit) without ever being allowed to modify them.
3. **One-click `Content Only` vs `Systems (2A+2B)` tier toggling** live in the HUD with zero KV cache invalidation.
4. **One-command launches** (`npm run wrap -- /path/to/your-app`) without having to remember `--proxy`, `--dev-cmd`, `--knowledge`, or `SPxF` flags.

### Starter `tornus.json` for a proxied web app (Next.js, custom Vite, monorepo)

Save as `/path/to/your-app/tornus.json`:

```json
{
  "name": "my-app",
  "description": "Short description of what this app does",
  "mode": "wrap",
  "defaultTier": "systems",
  "layers": {
    "layer0_exclude": [
      "node_modules/**",
      "dist/**",
      "build/**",
      ".next/**",
      ".vite/**",
      "**/__tests__/**",
      "**/*.test.*",
      "**/*.spec.*",
      "public/**"
    ],
    "layer1_frozen": [
      "package.json",
      "tsconfig.json",
      "vite.config.ts",
      "next.config.*",
      "tornus.json",
      "src/lib/**"
    ],
    "layer2b_systems": [
      "src/store/**",
      "src/engine/**",
      "src/api/**"
    ],
    "layer2a_content": [
      "src/**"
    ]
  },
  "adapter": {
    "type": "proxy",
    "targetUrl": "http://127.0.0.1:3000",
    "devCommand": "npm run dev -- --port 3000"
  }
}
```

For a simple Vite app that Tornus serves directly, replace the `"adapter"` block with `{ "type": "vite" }` (or omit `"adapter"` entirely).

### How layer matching works

Tornus evaluates every file in strict priority order—**strictest boundary wins**:

`layer0_exclude` → `layer1_frozen` → `layer2b_systems` → `layer2a_content`

Because strictest wins, you can safely put `"src/**"` in `layer2a_content` while carving out `"src/lib/**"` in `layer1_frozen` (read-only) and `"src/store/**"` in `layer2b_systems` (editable only when `Tier: 2A+2B` is active). Any file not matched by any rule falls back to `layer2a_content` (except config/type/markdown files, which stay frozen in Layer 1).

Re-run `npm run inspect -- /path/to/your-app` after editing `tornus.json` to verify every layer count and token estimate immediately.

### Optional power features in `tornus.json`

- **Preload SDK or library source into Layer 1 (`knowledge`):**
  If your app is small (e.g. `200K` tokens) and uses libraries like Tone.js, Three.js, or D3, preload their source right into leftover Layer 1 headroom so Savant never hallucinates API signatures:
  ```json
  "knowledge": [
    "node_modules/tone/build/esm"
  ]
  ```
  Or pass ad-hoc on the CLI: `npm run wrap -- /path/to/your-app --knowledge node_modules/tone/build/esm`.

- **Scale past 4M tokens with Staged Prefix Fusion (`spxf.banks`):**
  For large monorepos or big reference docs/types that would exceed a single 4M context window, declare read-only standby banks in `tornus.json` (each up to `~1.4M–3.4M` tokens):
  ```json
  "spxf": {
    "banks": [
      {
        "id": "web_ts",
        "label": "Web Platform & TS",
        "paths": ["node_modules/typescript/lib", "node_modules/@types/react"],
        "maxTokens": 1400000
      }
    ]
  }
  ```
  Banks stay completely free in standby until you click **`SPxF`** in the HUD. You can also mount Tornus's built-in domain playbooks via virtual paths like `"tornus://playbooks/webgpu-aaa-pbr-gltf"` or `"tornus://playbooks/real-world-gis-terrain"` (see [`tornus.json`](../tornus.json) for all 10 built-in playbooks). See [`examples/excalidraw/tornus.json`](../examples/excalidraw/tornus.json) for a full 7-bank (`9.60M` hot tokens) working example, or attach folders ad-hoc via `--specialist <dir1,dir2>`.

- **3D / WebGL / WebGPU asset, character & terrain hooks (`capabilities`):**
  Tornus auto-detects Three.js, Babylon.js, and WebGPU from `package.json`, or you can declare capabilities explicitly to enable automatic CC0 Poly Haven/ambientCG PBR/GLTF, real-world DEM/GIS grounding, rigged `.glb` characters, multilingual Kokoro TTS, batched Snap crowds, and path-traced Look-Dev oracles (for browser renderers as well as `"unity"`, `"blender"`, `"unreal"`, or `"godot"` hosts):
  ```json
  "capabilities": {
    "renderer": "threejs",
    "pbrTextures": true,
    "gltfModels": true,
    "gpuInstancing": true,
    "foliageScatter": true,
    "realTerrainDem": true,
    "characterGlb": true,
    "npcCrowd": true,
    "multilingualTts": true,
    "pathTracing": true,
    "assetApiHint": "Use our loadTexture(url) helper in src/assets.ts"
  }
  ```

- **Closed-loop Look-Dev defaults (`lookdev` & `adapter.probeUrl`):**
  Configure default pass count, target score, USD cap, optional path-tracer oracle, and vision critic provider right in `tornus.json` (and set `"adapter": { "probeUrl": "http://127.0.0.1:8765/probe" }` for non-browser hosts like Blender/Unreal/Godot):
  ```json
  "lookdev": {
    "maxPasses": 3,
    "targetScore": 88,
    "usePathTraceOracle": false,
    "maxUsd": 0.50,
    "visionProvider": "auto"
  }
  ```

---

## Step 4: Connect a Non-Browser App (Python, TUI, Local Server — Mode 3)

Tornus is not limited to web apps. Any local program can become live-malleable via **`HttpHostAdapter`** by doing two tiny things:

1. **Expose two loopback HTTP endpoints on `127.0.0.1`:**
   - **`GET /state`** — returns a JSON snapshot of what your running program is currently doing (counters, entities, recent errors, frame preview) so Savant can see live runtime state.
   - **`POST /reload`** — receives `{"filesChanged": ["simulation.py"]}`, reloads the updated modules inside your running process (for example via Python's `importlib.reload(...)`) while keeping your live state dictionary intact, and returns `{"ok": true}` (or HTTP `500` with `{"ok": false, "error": "..."}` if reload fails).
   - *(Optional for 3D engines)* **`POST /probe`** (`adapter.probeUrl`) — renders a live viewport (and optional path-traced reference) frame for Tornus's closed-loop Look-Dev refiner. You can also pass `--api-port 5175` to `connect` to expose Tornus's host-agnostic Character GLB, Multilingual Kokoro TTS, Batched Snap Crowd, and CC0 Asset HTTP APIs locally to native engines (Blender, Unreal, Godot, Python).

2. **Add a `tornus.json` with a pre-commit `verify.command`:**

```json
{
  "name": "my-python-app",
  "mode": "generic",
  "defaultTier": "systems",
  "layers": {
    "layer0_exclude": ["__pycache__/**", "*.pyc", ".venv/**"],
    "layer1_frozen": ["host.py", "tornus.json"],
    "layer2b_systems": ["simulation.py"],
    "layer2a_content": ["renderer.py"]
  },
  "verify": {
    "command": "python3 -m py_compile simulation.py renderer.py",
    "timeoutMs": 10000
  },
  "adapter": {
    "type": "http",
    "stateUrl": "http://127.0.0.1:8765/state",
    "reloadUrl": "http://127.0.0.1:8765/reload"
  }
}
```

Then start your program in Terminal 1 and attach Tornus in Terminal 2:

```bash
npm run connect -- /path/to/my-python-app
```

At the `tornus>` prompt, type any plain-English change (or use `/state`, `/audit`, `/lookdev [passes] [goal]`, `/tier content`, `/tier systems`, `/undo`, `/save`, `/quit`). For scripted or single-shot edits, pass `--once "Add a status bar showing FPS"`.

See [`examples/python-tui/host.py`](../examples/python-tui/host.py) (~160 lines, stdlib-only Python) and [`examples/python-tui/tornus.json`](../examples/python-tui/tornus.json) for a complete Python reference, or [`examples/unity/README.md`](../examples/unity/README.md) for a ready-to-drop **Unity Editor** walkthrough (`TornusBridge.cs` + `tornus.json`, including mounting the ArcGIS Maps SDK for Unity via `SPxF`).

---

## CLI Flags Quick Reference

```bash
# Check layer breakdown and estimated USD cost offline (no API key required):
npm run inspect -- <target-dir> [--knowledge <dir1,dir2>] [--max-tokens 3400000]

# Mode 2 — Wrap a web app:
npm run wrap -- <target-dir> \
  [--port 5174] \
  [--proxy http://127.0.0.1:3000] \
  [--dev-cmd "npm run dev -- --port 3000"] \
  [--dev-cwd <subdir>] \
  [--tier content|systems] \
  [--knowledge <dir1,dir2>] \
  [--specialist <dir1,dir2>] \
  [--max-tokens 3400000]

# Mode 3 — Connect to a non-browser runtime:
npm run connect -- <target-dir> \
  [--tier content|systems] \
  [--knowledge <dir1,dir2>] \
  [--specialist <dir1,dir2>] \
  [--api-port 5175] \
  [--once "<prompt>"] \
  [--lookdev 3 --goal "<art direction>" --pathtrace --dry-run]

# Standalone Closed-Loop Look-Dev (Mode 1 via headless Chrome CDP, or any HttpHostAdapter target):
npm run lookdev -- [target-dir] \
  [--passes 3] [--target-score 88] [--goal "<art direction>"] \
  [--pathtrace] [--samples 32] [--max-usd 0.50] [--dry-run]

# Package Mode 1 into a single <12 MB zero-server standalone .html file:
npm run export-html -- [--out tornus-world.html] [--scenario courtyard|dam]
```

---

## Common Troubleshooting

- **Blank page or plugin/import error on `http://localhost:5174` with direct wrap:**
  Your app relies on custom Vite plugins, path aliases, Next.js, or Webpack. Switch to **Proxy Wrap** (`--proxy` + `--dev-cmd`, or `"adapter": { "type": "proxy", ... }` in `tornus.json`) so your app's own dev server handles bundling while Tornus proxies it and injects the HUD.
- **Tornus says files were skipped or `Total Packed` hit `3.4M` tokens:**
  Run `npm run inspect -- /path/to/your-app`, add a `tornus.json`, and exclude tests, locales, docs, fixtures, or generated assets under `layer0_exclude`. If you still want Savant to consult large docs/types without crowding Turn 1, move them into `spxf.banks`.
- **Tornus refused to edit a file I wanted changed:**
  Check whether the path matched `layer1_frozen` (never editable) or `layer2b_systems` while the HUD is switched to `Content Only`. Click the `Tier` pill in the HUD to toggle `2A+2B`, or move the path to `layer2a_content` / `layer2b_systems` in `tornus.json`.
- **Edits write to disk cleanly, but the browser does not hot-reload:**
  Make sure you opened Tornus's URL (`http://localhost:5174`), not the upstream dev port directly, and that your app's own dev server has HMR/Fast Refresh enabled. On macOS with Node 22+, Tornus's proxy wrapper automatically preloads a watch compatibility shim for older Vite 4/5 and Webpack watchers.
- **Want to inspect working examples first?**
  Compare all three bundled manifests side by side:
  - [`examples/demo-app/tornus.json`](../examples/demo-app/tornus.json) — Minimal Vite app
  - [`examples/excalidraw/tornus.json`](../examples/excalidraw/tornus.json) — Real open-source monorepo with Proxy HMR + 7-bank `9.60M` `SPxF`
  - [`examples/python-tui/tornus.json`](../examples/python-tui/tornus.json) — Non-browser Python 3 TUI with `py_compile` + `HttpHostAdapter`
  - [`examples/unity/`](../examples/unity/README.md) — Unity Editor drop-in bridge (`TornusBridge.cs` + `tornus.json` + step-by-step walkthrough)
