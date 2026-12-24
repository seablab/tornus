<div align="center">

# Tornus

**Runtime-malleable software shaped live from inside the running program.**

Powered by [Subquadratic](https://subq.ai)'s **SubQ Savant** (4M-token context, scaled live to `9.60M` hot tokens across 7 prefix banks via `SPxF`) and **SubQ Snap**.

<p>
  <a href="https://lab.seabrook.co/tornus/"><img src="https://img.shields.io/badge/Project_Page-lab.seabrook.co%2Ftornus-1d4ed8?style=flat-square" alt="Project Page"></a>
  <a href="https://lab.seabrook.co/"><img src="https://img.shields.io/badge/Seabrook_Lab-lab.seabrook.co-0f172a?style=flat-square" alt="Seabrook Lab"></a>
  <img src="https://img.shields.io/badge/Platforms-macOS_%7C_Windows_%7C_Linux-334155?style=flat-square" alt="macOS, Windows, Linux">
  <img src="https://img.shields.io/badge/Node.js-20%2B-16a34a?style=flat-square" alt="Node.js 20+">
  <a href="https://github.com/seablab/tornus/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/seablab/tornus/ci.yml?branch=main&style=flat-square&label=CI%20%28103%20tests%29" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License"></a>
</p>

<p>
  <a href="#how-a-live-turn-works">How a Live Turn Works</a> &middot;
  <a href="#see-it-in-action">See It in Action</a> &middot;
  <a href="#get-running-in-3-minutes">Get Running in 3 Minutes</a> &middot;
  <a href="docs/WRAPPING-YOUR-APP.md">Wrap Your Own App</a> &middot;
  <a href="#three-modes-on-one-engine">Three Modes</a> &middot;
  <a href="#how-it-works">How It Works</a> &middot;
  <a href="#staged-prefix-fusion-spxf--companion-papers">SPxF Papers</a> &middot;
  <a href="#verified-live-receipts">Receipts</a>
</p>

</div>

> ***Tornus*** *(Latin/Greek `tornos`): the lathe, the tool that shapes an object **while it is actively spinning**.*

Normally when you use a piece of software, you are stuck with whatever features the developer thought to ship. Even with AI coding tools, changing an app still means leaving it, opening an IDE, waiting on an agent to grep through files, rebuilding, restarting the server, and losing whatever you were doing.

**Tornus puts the model inside the running program instead.** It packs an entire app plus the full source of its underlying libraries (`1.5M` to `1.7M` tokens) into one frozen Turn-1 prefix in SubQ Savant's 4M-token KV cache. When you speak or type a change, SubQ Snap routes the request in ~150ms, Savant writes a single-pass patch at `99.6%` to `99.99%` cache reuse (usually `$0.02` to `$0.05` a turn), an in-memory TypeScript or Python verifier checks it before it touches disk, and the running app hot-swaps itself without reloading.

---

## How a Live Turn Works

> [!NOTE]
> **Prerequisites:** Running Tornus locally requires **Node.js 24 LTS** (20+ works for Tornus; 24 LTS also runs the Caernarfon GIS showcase) and a **[Subquadratic API key](https://console.subq.ai)** (`SUBQ_API_KEY`—one key powers both `subq-savant-1.4` and `subq-snap-1.3`; a typical play session costs `$0.20` to `$0.40`). **No Git needed**—on Windows you can download the ZIP and double-click `Start-Tornus.bat`. See [Get Running in 3 Minutes](#get-running-in-3-minutes).

Launch your app with Tornus attached and click **`Prime`** once to load the whole codebase into SubQ Savant's prefix cache. From there, stay inside the running program and ask for changes in plain English by voice or text. Small tweaks skip planning and hot-swap in ~8 to 10 seconds; bigger multi-part features follow this three-step loop on the exact same live Excalidraw drawing:

<table>
  <tr>
    <td width="34%" valign="top">
      <strong>1. Ask in the bottom bar &amp; review the plan</strong><br><br>
      Type or dictate what you want into the floating bottom prompt bar (microphone, <code>Build</code> mode, send). For larger features, Tornus lays out an editable stage plan right over your live canvas so you can adjust steps, click <b>Discuss Plan First</b>, or click <b>Approve &amp; Build</b>.
    </td>
    <td width="66%">
      <img src="docs/assets/walkthrough-1-ask-plan.jpg" alt="Step 1: Tornus bottom prompt bar with plain-English request and editable 2-stage plan card over live Excalidraw" width="100%">
    </td>
  </tr>
  <tr>
    <td width="34%" valign="top">
      <strong>2. Watch Tornus route, think &amp; hot-swap live</strong><br><br>
      SubQ Snap routes the request in ~150–240ms and hands it to Savant. The live progress card tracks <code>Route → Think → Code → Verify</code> while checking every patch with <code>esbuild</code> and in-memory <code>tsc</code>. Notice Stage 1 (<b>Live GPU Lens Engine</b>) has already hot-swapped onto the canvas and is rainbow-refracting the sketch while Stage 2 is still thinking underneath.
    </td>
    <td width="66%">
      <img src="docs/assets/walkthrough-2-think-hotswap.jpg" alt="Step 2: Live progress card with Snap badge, phase ring, and Stage 1 rainbow lens already refracting the canvas while Stage 2 builds" width="100%">
    </td>
  </tr>
  <tr>
    <td width="34%" valign="top">
      <strong>3. Use it immediately — zero reload, 1-click Undo</strong><br><br>
      Once verification passes, the progress card closes and the finished <b>Optical lens</b> sidebar docks on the right edge on the exact same untouched drawing, with zero page reload. Keep building on top of it on the next turn, hit <b>Save</b> to commit locally, or click <b>Undo</b> to revert in one click.
    </td>
    <td width="66%">
      <img src="docs/assets/walkthrough-3-live-result.png" alt="Step 3: Finished WebGL2 Optical Lens control panel docked in Excalidraw with Neon Blueprint active on the same drawing" width="100%">
    </td>
  </tr>
</table>

---

## See It in Action

### Mode 1 · Empty Courtyard → Live Snap/Savant Cast → 2D Isometric Flip

<p align="center">
  <img src="docs/assets/mode1-starter-courtyard.png" alt="Step 1: Tornus Mode 1 empty sunlit starter courtyard with floating orb and Cache Primed indicator" width="100%">
  <br>
  <em><b>1. Starter Courtyard (<code>1.62M</code> tok primed in <code>38.1s</code>):</b> Where Mode 1 starts—a sunlit travertine courtyard, Doric colonnade, and emerald zellige orb basin with the whole Three.js / Cannon-es / Tone.js codebase warm in Savant's prefix cache. (Screenshot refreshed on Tornus's upgraded WebGPU + SDF renderer; HUD shows <code>$0.000</code> cold rather than the original prime run.)</em>
</p>

> **↓ Prompt 1 spoken into the empty courtyard** (`99.7%–99.8%` cached · `$0.043` across 2 stages):
> *"Spawn Abraham Lincoln and a witty stand-up comedian in the courtyard. Have them wander around naturally on a relaxed walk-and-talk, talking out loud with comfortable pauses between lines, reacting to each other live using Lincoln's real history, and give me a small chat box so I can jump into their conversation. Use SubQ Snap for their live decision-making (where to move, what to react to, how to respond) and SubQ Savant to generate their dialogue in character, aware of each other and their surroundings."*

<p align="center">
  <img src="docs/assets/mode1-lincoln-max-snap.jpg" alt="Step 2: Mode 1 3D Courtyard Abraham Lincoln and Mara Quip conversing live with Snap behavioral states and Savant dialogue while Stage 2 streams" width="100%">
  <br>
  <em><b>2. Live 3D Courtyard (<code>SNAP</code> + Savant Banter):</b> Parametric MakeHuman Abraham Lincoln and Mara Quip spawn into the courtyard and debate live—driven by real-time overhead <code>SNAP</code> behavioral states (<code>pause and chat</code> / <code>gesture while telling a story</code>) and scene-aware Savant dialogue while Stage 2 (<code>Jump-In Chat Box</code>) streams in live over the running world.</em>
</p>

> **↓ Prompt 2 spoken into the running 3D world** (`99.7%–99.99%` cached · `$0.061` across 3 stages):
> *"Reimagine this whole courtyard as a classic 2D pixel-art isometric point-and-click adventure game—like Fallout 2's tactile brass interface meets Monkey Island's point-and-click verbs and overhead dialogue. Ditch the 3D view completely and keep everything and everyone already here alive and wandering naturally inside the 2D world. Keep all character behavior and mechanics, just transfer it to the new world seamlessly."*

<p align="center">
  <img src="docs/assets/mode1-isometric-courtyard.jpg" alt="Step 3: Mode 1 2D Pixel-Art Isometric Courtyard RPG" width="100%">
  <br>
  <em><b>3. Live 2D Isometric Adventure (Zero Reload):</b> The exact same courtyard—all 8 pillars, the glowing orb, Lincoln, the Comedian, and the patrolling robot—hot-swapped live into a 2D pixel-art canvas with point-and-click verbs (<code>WALK TO</code>, <code>TALK TO</code>, <code>LOOK AT</code>, <code>USE</code>). Clicking <b>Undo</b> snaps straight back to 3D.</em>
</p>

### Mode 1 · Full World Replacement — GoldenEye 007 Dam

<p align="center">
  <img src="docs/assets/mode1-courtyard-plan-review.png" alt="Before: Tornus 3D Courtyard with GoldenEye 007 Dam 3-stage Plan Review card" width="100%">
  <br>
  <em><b>Before (Stage Plan Review, <code>1.71M</code> tok primed):</b> Asking <code>"Recreate the Dam level from GoldenEye 007 faithfully"</code> opens an editable 3-stage plan with <code>Mode: Replace Starter (Undo restores)</code> before clicking <b>Approve &amp; Build (3)</b>.</em>
</p>

> **↓ `Approve & Build (3)`** (`99.65%–99.81%` cached · `18/18` Poly Haven CC0 PBR/HDRI/GLTF loads · `$0.103` build / `$0.276` incl. prime · 3-step **Undo** restores the starter courtyard cleanly).

<p align="center">
  <img src="docs/assets/mode1-3d-world-dam.png" alt="After: Mode 1 Grounded 3D GoldenEye Dam Result" width="82%">
  <br>
  <em><b>After (Grounded 3D Dam Result, <code>1.73M</code> tok):</b> Shuttered concrete dam crest with wet SSR puddles, spillway towers, Poly Haven CC0 crates/barrels and alpine HDRI sky, patrolling guards, stealth mechanics, and mission HUD. (Visuals refreshed on Tornus's upgraded WebGPU + SDF renderer, so the HUD shows <code>$0.000</code> cold; build costs above are from the original live run in <code>bench_receipts.json</code>.)</em>
</p>

### Mode 2 · Real Open-Source Excalidraw (`1.56M` tok → `9.59M` `SPxF`)

> **↓ Prompt 1 spoken inside unmodified Excalidraw** (`99.5%–99.9%` cached · `$0.072` across 2 stages):
> *"Let me turn any rectangle I draw on the canvas into a simulated hanging fabric that I can grab, stretch, and rip apart right on the canvas, with sliders for thickness, weight, and tear strength plus a color heatmap showing where it's straining."*

<p align="center">
  <img src="docs/assets/mode2-excalidraw-fabric-tear.gif" alt="Mode 2 Excalidraw Live Fabric Tearing and Strain Heatmap" width="88%">
  <br>
  <em><b>1. Verlet Fabric &amp; Strain Heatmap (<code>1.56M</code> tok, <code>100.0%</code> cached):</b> Grab any converted rectangle to stretch, watch the red strain heatmap bloom around the grab point and pins, rip holes through the mesh, and slide tear strength down live.</em>
</p>

> **↓ Prompt 2 in the same live session, zero reload** (`99.64%` cached · `$0.039`):
> *"Make every other shape and line I draw on the canvas solid so the fabric and any torn scraps bounce off, drape over, and pile onto whatever I sketch underneath."*

<p align="center">
  <img src="docs/assets/mode2-excalidraw-fabric-collisions.gif" alt="Mode 2 Excalidraw Fabric Collisions on Drawn Stroke" width="88%">
  <br>
  <em><b>2. Torn Cloth Colliding With Hand-Drawn Ink:</b> Sketch a wavy line underneath with Excalidraw's normal pen tool, drop tear strength, and the hanging fabric rips off its pins to catch and pile onto the drawn stroke.</em>
</p>

<p align="center">
  <img src="docs/assets/mode2-spxf-7banks.png" alt="Mode 2 SPxF 7 Prefix Banks 9.59M Hot" width="100%">
  <br>
  <em><b>Toggle <code>SPxF</code> (<code>9.59M</code> hot tokens across <code>7/7</code> prefix banks):</b> One click warms 6 frozen reference/type banks beside Excalidraw on a single API key (<code>100.0%</code> cached on all 6 frozen banks) before asking for GPU shaders.</em>
</p>

> **↓ Prompt 3 with 7-bank `SPxF` active** (`99.5%–99.9%` cached · `$0.054` across 2 stages):
> *"Add a draggable live GPU optical lens using real browser WebGL shaders that I can glide over my drawings, with 4 bold visual modes made for simple sketches: (1) Prismatic Glass that bends lines and splits them into vivid rainbow edges, (2) Black Hole Gravity Warp that curves straight lines into glowing arcs around a dark core, (3) Neon Blueprint that turns the white paper inside the lens into deep midnight navy with glowing cyan and magenta neon outlines and a subtle grid, and (4) Liquid Ripple with animated shimmering water waves—plus sliders for rainbow spread, distortion, and lens size, and a tiny badge showing which external reference bank citations were used."*

<p align="center">
  <img src="docs/assets/mode2-excalidraw-webgl-lens.gif" alt="Mode 2 Excalidraw Live 4-Mode WebGL2 Optical Lens" width="88%">
  <br>
  <em><b>3. Live 4-Mode WebGL2 Optical Lens:</b> Prismatic Glass, Liquid Ripple, and Black Hole Gravity Warp shaders bending both Excalidraw sketches and the fallen fabric pile from Prompts 1 &amp; 2 in real time.</em>
</p>

<p align="center">
  <img src="docs/assets/mode3-python-tui.png" alt="Mode 3 Live Python 3 TUI Hot-Reload" width="100%">
  <br>
  <em><b>Mode 3 (<code>tornus connect</code>, non-browser Python 3 TUI):</b> Hot-reloading 5&times; multi-character planet discs, a magenta Comet, and a docking spaceship via <code>py_compile</code> + <code>importlib.reload</code> with <code>tick=5815</code> preserved (<code>$0.003</code>).</em>
</p>

### Showcase · Caernarfon & *Segontium* 4-Era GIS Temporal Twin (`mote.gs` × Tornus + Dynamic `SPxF`)

I built this showcase independently, taking inspiration from Peter Seabrook's [Esri Innovation Program](https://storymaps.arcgis.com/collections/63785929b75b4c7aa854e2bdea771397) entry, [*The Temporal Twin: Driving Unity with GIS – A Proof of Concept*](https://storymaps.arcgis.com/stories/10405931cb234bd084fd76af5e2cde65) (University of Maryland MSGIS, 2026), which demonstrated driving a spatially accurate 3D game engine directly from ArcGIS layers across the Eryri / Dinorwig landscape.

To test Tornus's generalized **Geo + Urban Layout + AAA 3D stack** (`GeoPipeline` with AWS Terrarium elevation, automated DEM spike cleaning, open Copernicus Sentinel-2 & NASA Blue Marble imagery, pure-Node Overture Maps PMTiles building polygons merged with OpenStreetMap, `UrbanLayout` 2D spatial conflict resolution and party/street wall tagging, Whole-Planet Earth global manifests, AmbientCG/Poly Haven CC0 asset packs, standby WebGPU/GIS playbooks, and Runtime Dynamic `SPxF` `.geojson`/`.gpx` mounting), I wrapped [`@3merillon/mote`](https://github.com/3merillon/mote) into a 1:1 scale 4-era temporal twin of **Caernarfon and Roman *Segontium* (North Wales)** — full demo repository at [**`seablab/mote-caernarfon`**](https://github.com/seablab/mote-caernarfon) and interactive click-to-switch era gallery at [**`lab.seabrook.co/tornus/#caernarfon`**](https://lab.seabrook.co/tornus/#caernarfon):

<p align="center">
  <img src="docs/assets/caernarfon-4era-timelapse.gif" alt="Locked-camera aerial timelapse clicking through 200 AD Roman, 1315 AD Medieval, 1890 Victorian, and 2026 Modern Caernarfon and Segontium" width="100%">
  <br>
  <em><b>One locked aerial camera (`SH 4747 6191`), 1,826 years on click:</b> Switching live between <code>200 AD Roman</code> (hilltop <em>Segontium</em> fort on the right), <code>1315 AD Medieval</code> (Caernarfon Castle &amp; town walls on the left), <code>1890 Victorian</code> (Slate Quay, Victoria Dock &amp; narrow-gauge railway), and <code>2026 Modern</code> (2,789 conflict-free OSM + Overture Maps buildings &amp; full UK street network) — try the interactive click-to-switch version at <a href="https://lab.seabrook.co/tornus/#caernarfon">lab.seabrook.co/tornus/#caernarfon</a>.</em>
</p>

| 560 km Orbit · Whole-Planet Earth | 14.5 km Regional · Menai Strait & Anglesey |
|---|---|
| ![Whole-Planet Earth British Isles Orbit](docs/assets/caernarfon-earth-orbit.jpg)<br>*Seamless 6,371 km-radius Earth sphere with Ireland, Great Britain, Irish Sea & unified planetary ocean shading (`35 fps`).* | ![14.5 km Menai Strait Anglesey and Snowdonia](docs/assets/caernarfon-regional-menai.jpg)<br>*64 × 64 km North Wales DEM & satellite layer covering Anglesey, Menai Strait, Ynys Llanddwyn & Snowdonia (`34 fps`).* |
| **2026 Modern · Caernarfon City Aerial & Street Network** | **Street-Level · Procedural Asphalt, Curbs & Sidewalks** |
| ![2026 Modern Caernarfon City Aerial and Road Network](docs/assets/caernarfon-2026-castle.jpg)<br>*2,789 conflict-free OSM + Overture Maps buildings (`UrbanLayout` spatial resolver), full 3D UK asphalt streets, roundabouts & flagstone sidewalks over 1.0 m Wales LiDAR.* | ![Street-Level UK Asphalt Highway Curbs and Flagstone Sidewalks](docs/assets/caernarfon-2026-street-roads.jpg)<br>*Continuous 9-vertex road ribbons with weathered British tarmac, tire wear, dashed lane lines, double-yellows, raised granite kerbstones & flagstone sidewalks.* |
| **1890 · Victorian Slate Port (Castle Walk)** | **1315 AD · Edwardian Caernarfon (plus 200 AD Roman)** |
| ![1890 Victorian Slate Port Castle Walk](docs/assets/caernarfon-1890-victorian.jpg)<br>*North-Bank Slate Quay, rigged Poly Haven `glTF 2.0` slate schooner, Pont yr Aber, sash-windowed Victorian town & SSR water reflections.* | ![1315 AD Medieval Caernarfon Castle and Borough](docs/assets/caernarfon-1315-medieval.jpg)<br>*Edwardian Castle, surveyed town walls, half-timbered burgage borough, stone bridge & despiked Anglesey coastline.* |

---

## Get Running in 3 Minutes

Works natively on **macOS**, **Windows**, and **Linux**.

### 1. Prerequisites

| Requirement | Where to get it | Notes |
|---|---|---|
| **Node.js 24 LTS** *(required; 20+ works for Tornus)* | [nodejs.org](https://nodejs.org/) (pick the **LTS** installer) | Includes `npm`. On Windows, click through the installer with defaults. Installing 24 LTS covers both Tornus and `mote-caernarfon`. |
| **A Subquadratic API key** *(required for live AI editing)* | [console.subq.ai](https://console.subq.ai) | Sign in, add a few dollars of credit (a full play session is typically `$0.20` to `$0.40`), and generate one API key. That single `SUBQ_API_KEY` powers both **SubQ Savant** (`subq-savant-1.4`) and **SubQ Snap** (`subq-snap-1.3`). *Without a key, the 3D world still launches so you can explore offline, switch to the GoldenEye Dam scenario, toggle `Alt+R` path tracing, and export HTML, while the HUD shows `No API Key (offline)` until you add one.* |
| **Chrome or Edge** *(recommended)* | — | Recommended for full WebGPU rendering (including Mode 1's path-traced reference toggle) and the built-in voice microphone button. Typing works in any browser. |
| **Git** *(optional)* | [git-scm.com](https://git-scm.com/downloads) | Not required if you download the ZIP. When present, clicking **Save** creates local git commits; without Git, **Save** writes local checkpoints to `.tornus-sessions/` automatically. |
| **Python 3** *(optional)* | [python.org](https://www.python.org/downloads/) | Only needed if you want to try Mode 3's Python terminal demo. |

**Why Subquadratic specifically?** Tornus is built and tested for Subquadratic's **SubQ Savant** (`4M`-token context with automatic prefix caching at `$0.01/1M` cached input) and **SubQ Snap** (`/v1/systemone` fast routing). Other providers are not currently tested or supported—whole-app Turn-1 prefixes (`1.5M` to `3.4M` tokens) exceed most other models' context windows and do not support Snap routing.

### 2. Fastest Way on Windows (No Git or Terminal Needed — Download & Double-Click)

1. Install [**Node.js 24 LTS**](https://nodejs.org/) (if not already installed).
2. [**Download Tornus (ZIP)**](https://github.com/seablab/tornus/archive/refs/heads/main.zip) (or click the green **`<> Code`** button at the top of this page → **Download ZIP**).
3. Right-click the downloaded `.zip` file → **Extract All**, then open the extracted `tornus-main` folder.
4. Double-click **`Start-Tornus.bat`**:
   - On first run, it automatically installs Tornus's packages (`~20–60s`).
   - It prompts you right in the window to paste your **`SUBQ_API_KEY`** from [console.subq.ai](https://console.subq.ai) and saves `.env.local` for you cleanly (or press **Enter** to explore the 3D world offline first).
   - It launches Tornus and opens **`http://localhost:5173`** in your browser automatically. Jump straight to [Step 5](#5-your-first-5-minutes-inside-tornus)!

### 3. Command-Line / Git Setup (macOS, Linux, or Windows PowerShell)

Open your terminal (**Terminal** on Mac, **PowerShell** on Windows) and run:

```bash
git clone https://github.com/seablab/tornus.git
cd tornus
npm install
```

Create a local `.env.local` file from the template (git ignores `.env.local`, so your key stays strictly on your machine):

**macOS / Linux:**
```bash
cp .env.example .env.local
```

**Windows (PowerShell):**
```powershell
Copy-Item .env.example .env.local
```

Open `.env.local` in any text editor (TextEdit, Notepad, VS Code) and replace `your_subq_api_key_here` with your real key from [console.subq.ai](https://console.subq.ai):

```env
SUBQ_API_KEY=paste_your_real_subq_key_here
```

Save the file. Leave all the `#` commented lines as-is for the default setup—Tornus works out of the box with just `SUBQ_API_KEY` (local zero-key Kokoro-82M neural TTS and `$0` deterministic Look-Dev auditing are built in; uncomment the optional lines later only if you want VLM art direction via Gemini/OpenAI/Anthropic, cloud TTS, or Tier-3 3D mesh generation).

### 4. Launch the Live 3D World

```bash
npm run world
```

Open **[http://localhost:5173](http://localhost:5173)** in **Chrome or Edge** (recommended for full WebGPU rendering and the microphone button; typing works in any browser).

### 5. Your first 5 minutes inside Tornus

1. **Click `Prime` once** in the top-right Tornus bar. This loads the entire 3D world plus Three.js, Cannon-es, and Tone.js (`~1.81M` tokens) into SubQ Savant's prefix cache once (`~35` to `55` seconds, `~$0.18`). Wait until the pill turns green (`Primed · ready`).
2. **Try a fast tweak first** (type or click the mic in the bottom bar):
   ```text
   Make the glowing floating orb in the center warm golden amber.
   ```
   SubQ Snap routes this as a quick tweak and hot-swaps it in ~8–10 seconds (`~$0.02`) without resetting your camera.
3. **Push harder:**
   ```text
   Spawn Abraham Lincoln and a witty stand-up comedian in the courtyard. Have them wander around and talk out loud using Lincoln's real history, and give me a small chat box so I can join in.
   ```
4. **Go wild (flip the whole genre):**
   ```text
   Reimagine this whole courtyard as a classic 2D pixel-art isometric point-and-click adventure game, keeping everyone already here alive inside the 2D world.
   ```
5. **Explore the HUD controls:**
   - **`Undo`** / **`Save`**: `Undo` instantly reverts the last change on disk and in the live scene (even snapping a 2D isometric takeover back to 3D); `Save` commits accepted edits to your local git history (never pushes).
   - **`Detail: Balanced`**: Switch live between **`Fast · 60 fps`**, **`Balanced`** (default for laptops), and **`Ultra · High Detail`** with a live GPU forecast and zero KV-cache reset.
   - **`Look-Dev`**: Open the closed-loop visual refiner for a free **`1-Shot Audit ($0)`** or multi-pass **`Run Polish`** with Keep-Best auto-undo (optionally comparing against the WebGPU path-tracer oracle or a VLM key in `.env.local`).
   - **`Export HTML`**: Packages the live Mode 1 3D WebGPU world and cached assets into a single `<12 MB` standalone `.html` file you can open or share with no server.
   - **`SPxF`**: Optional toggle to warm extra disjoint prefix banks beyond 4M tokens (see [SPxF](#staged-prefix-fusion-spxf--companion-papers)).
   - **`Chat`** / **`Audio: On`**: `Chat` opens a Co-Creation Fork drawer to brainstorm before building; `Audio: On` mutes/unmutes Tone.js foley and local zero-key Kokoro-82M neural NPC voices.
   - **`Layers` → `Keep-Warm` & `Guardrails`**: SubQ's KV cache stays hot for ~5 minutes of inactivity—turn on `Keep-Warm: Auto` if you pause between prompts (pings every 3.5 min for `~$0.018`, auto-pauses after 25 min idle). `Guardrails` switches between FPS-protective `Auto` and `Lax` lab mode.
   - **Mode 1 bottom controls tray:** Click **`Scenario: GoldenEye Dam`** to jump straight into the built-in Dam scenario (and back to the Courtyard), or **`Renderer: Real-Time WebGPU`** (`Alt+R`) to compare against a 256 spp WebGPU path-traced reference frame.

> [!TIP]
> **What does this cost?** At published SubQ API rates (`$0.10/1M` cold input, `$0.01/1M` cached input, `$0.50/1M` output), priming Mode 1 once costs `~$0.18`, and each subsequent live edit hits `99.6%` to `99.99%` prefix cache reuse for roughly **`$0.02` to `$0.05`**. The live dollar counter in the HUD tracks your session spend in real time.

<details>
<summary><b>Troubleshooting &amp; Common Questions</b></summary>

- **`node` or `npm` is not recognized:** Install Node.js 20+ LTS from [nodejs.org](https://nodejs.org/), close your terminal, open a fresh terminal window, and run `node -v` to confirm.
- **`SUBQ_API_KEY is not configured`:** Make sure the file is named exactly `.env.local` (not `.env.local.txt` on Windows/Notepad) in the root `tornus/` folder, contains `SUBQ_API_KEY=...` with no extra quotes or spaces, and restart `npm run world`.
- **Port 5173 (or 5174) is already in use:** Tornus automatically picks the next free port (e.g., `5174` or `5175`). Open the exact `Local: http://localhost:...` URL printed in your terminal.
- **Microphone button doesn't respond:** Browser voice dictation uses the Web Speech API, which works best in Chrome or Edge on `http://localhost` once you allow microphone access. Typing in the bar works in every browser.
- **Can I reset the 3D world back to the clean starter courtyard?** Click **`Undo`** repeatedly in the HUD, or stop the server (`Ctrl+C`) and run `git checkout -- world/src/modules/` (and delete any newly created files in `world/src/modules/`).

</details>

---

## Three Modes on One Engine

| Mode | Command | What it shapes | Turn-1 Prefix | Verifier & Reload |
|---|---|---|---|---|
| **Mode 1 · 3D World** | `npm run world` | Built-in Three.js r188 WebGPU + Cannon-es + Tone.js 3D sandbox (`http://localhost:5173`) | `~1.81M` tok (`823` files) | `esbuild` + in-memory `tsc` + Vite HMR |
| **Mode 2 · Wrap App** | `npm run wrap -- <dir>` | Any existing Vite/React web app (`http://localhost:5174`), including Excalidraw | Up to `3.4M` tok + optional `SPxF` | `esbuild` + in-memory `tsc` + Vite / Proxy HMR |
| **Mode 3 · Connect** | `npm run connect -- <dir>` | Non-browser runtimes (Python TUIs, daemons, game servers, local tools) | Full app source | Custom `verify.command` + `POST /reload` |

### Mode 2: Wrap your own app (or any existing web app)

**Wrap any local web app right now (zero changes to your repo):**

```bash
# 1. Preview your layer breakdown & token budget offline first (free):
npm run inspect -- /path/to/your-app

# 2a. Simple Vite / React / TypeScript app:
npm run wrap -- /path/to/your-app

# 2b. Next.js, Webpack, Astro, or custom Vite monorepo (Proxy Wrap):
npm run wrap -- /path/to/your-app --proxy http://127.0.0.1:3000 --dev-cmd "npm run dev -- --port 3000"
```

Then open **[http://localhost:5174](http://localhost:5174)**, click **`Prime`** once, and speak or type changes inside your running app.

> **Full walkthrough:** See **[`docs/WRAPPING-YOUR-APP.md`](docs/WRAPPING-YOUR-APP.md)** for the complete step-by-step guide to wrapping your own web app, authoring a `tornus.json` manifest (`layer0`–`layer2a`, Proxy HMR, `--knowledge`, `SPxF` banks, 3D capabilities), and connecting non-browser apps in Mode 3.

**Or try the built-in Kanban demo app right away** (optionally preloading Tone.js into Layer 1 context):

```bash
npm run wrap -- examples/demo-app --knowledge node_modules/tone/build/esm
```

Then open **[http://localhost:5174](http://localhost:5174)**, click **Prime**, and ask it to add dark mode, sound effects, keyboard shortcuts, or custom views.

**Or reproduce the Excalidraw demo (`743` files, `~1.54M` tok + 7-bank `9.60M` `SPxF`):**

Requires [Yarn](https://yarnpkg.com/) (`npm install -g yarn`) to install Excalidraw's workspace dependencies.

```bash
# Run from inside your tornus/ directory:
git clone https://github.com/excalidraw/excalidraw.git ../excalidraw
cd ../excalidraw && yarn install && cd ../tornus

# Copy Tornus's ready-made Excalidraw manifest (macOS / Linux):
cp examples/excalidraw/tornus.json ../excalidraw/tornus.json
# Windows PowerShell: Copy-Item examples/excalidraw/tornus.json ../excalidraw/tornus.json

npm run wrap -- ../excalidraw
```

Open **[http://localhost:5174](http://localhost:5174)**, click **Prime**, draw a rectangle, and try:
- *"Let me turn any rectangle I draw on the canvas into a piece of real hanging fabric that I can grab, stretch, and rip apart right on the canvas, with sliders for thickness, weight, and tear strength plus a color heatmap."*
- Follow up: *"Make every other shape and line I draw on the canvas solid so the fabric and any torn scraps bounce off and pile onto whatever I sketch underneath."*
- Or click **`SPxF`** to warm all `7/7` prefix banks (`9.60M` hot tokens) and ask for a 4-mode live GPU WebGL optical lens over your drawings.

### Mode 3: Connect to a non-browser app (Python 3 TUI or Unity Editor)

Any local program becomes runtime-malleable by exposing two tiny loopback endpoints (`GET /state` and `POST /reload`) and a `tornus.json` manifest using `HttpHostAdapter`. Tornus ships with a zero-dependency Python 3 orbital simulation in `examples/python-tui/` and a ready-to-drop **Unity Editor** starter kit in [`examples/unity/`](examples/unity/README.md) (`TornusBridge.cs` + `tornus.json` + walkthrough):

```bash
# Terminal 1: start the live Python orbital TUI (use `python` on Windows if `python3` isn't aliased)
python3 examples/python-tui/host.py

# Terminal 2: attach Tornus CLI
npm run connect -- examples/python-tui
```

At the `tornus>` prompt, try:
```text
Add a fourth orbiting body named Comet with symbol C in bright magenta on a wider orbit of radius 17.
```
Watch Tornus verify `simulation.py` and `renderer.py` with `python3 -m py_compile` and trigger in-process `importlib.reload` while the terminal keeps animating and `tick=` climbs uninterrupted.

---

## How It Works

### Why 4M context + prefix caching changes the loop

Short-context models with RAG or agentic grep loops have to search file-by-file, burn round trips guessing where state lives, and still miss library internals. Tornus relies on four properties of **SubQ Savant (`4M` context)** and **SubQ Snap**:

1. **Whole-app + whole-SDK visibility in Turn 1:** Packing the target codebase alongside its full runtime libraries (`1.55M` to `1.73M` tokens in one immutable Turn-1 prefix) lets Savant read every hook, state store, shader, physics body, and audio API at once and ship `300` to `1,600`-line subsystems in a single pass with zero grep loops.
2. **Stratified 4-tier context (`tornus.json`):** A declarative manifest splits any project into **Layer 0** (excluded build/binary noise, `0` tokens), **Layer 1** (frozen engine + SDKs, read-only), **Layer 2B** (core systems/mechanics, toggleable live in the HUD with zero KV cache bust), and **Layer 2A** (content and UI, always open).
3. **Dual-process speed with SubQ Snap:** Every prompt hits Snap first (`~115–200ms`, `$0.000003`) to classify scope (`quick_tweak` vs `single_feature` vs `multi_system`), route Safe Malleable HUD tweaks (`0.94s`), dispatch `SPxF` bank lookups, and drive live in-world NPC decisions.
4. **Pre-commit verification before disk:** Every patch passes `esbuild` syntax/import checks plus an in-memory cached `tsc --noEmit` check (or the app's `verify.command`) before touching disk. If verification catches an issue, Tornus splices a surgical in-memory repair (`mergeSurgicalRepairPlan`) instead of re-streaming unchanged code.

```mermaid
flowchart LR
  User["User Voice / Text Inside Running Software"] --> Snap["SubQ Snap Router (~150ms)"]
  Snap -- "surface=hud_ui" --> HudTheme["Safe Malleable HUD (~0.9s + Undo)"]
  Snap -- "consult bank" --> FrozenBanks["SPxF Frozen Prefix Banks (up to 9.6M–12.9M hot)"]
  FrozenBanks -- "Cited [S####] Brief" --> Session["Mutable-Tail Tape + Stage Planner"]
  User --> Ground["Pre-Build Grounding (Wiki Blueprints + CC0 Assets)"]
  Ground --> PlanReview["Interactive Stage Plan Review & Chat Fork"]
  PlanReview --> Session
  Snap -- "scope: tweak / feature / multi-system" --> Session
  subgraph Turn1["Frozen Turn-1 Prefix (99.6%–99.99% KV Cached)"]
    L1["Layer 1: Frozen Engine & Full SDKs"]
    L2B["Layer 2B: Systems (Live Toggle, 0 Cache Bust)"]
    L2A["Layer 2A: Content & UI (Always Open)"]
  end
  Turn1 --> Session
  Session --> BrainA["Brain A: SubQ Savant (4M Context)"]
  BrainA --> Gate["Pre-Commit Gate (esbuild + tsc / py_compile)"]
  Gate -- "Error -> In-Memory Surgical Repair" --> Session
  Gate -- "Pass -> Atomic Write" --> Adapter["HostAdapter (Vite / Proxy / HTTP)"]
  Adapter --> Runtime["Running 3D World / Web App / Python TUI"]
  Runtime -- "Live Telemetry + Post-HMR Auto-Heal" --> Session
```

---

## Staged Prefix Fusion (`SPxF`) & Companion Papers

When a single 4M-token window is not enough, clicking **`SPxF`** in the Tornus HUD activates **Staged Prefix Fusion**: staging multiple disjoint, byte-isolated Prefix Banks (`1` `mutable-tail` codebase bank + `N` read-only `frozen` reference/SDK banks) in parallel prefix residency on a single API key, paced by a rolling-60s TPM scheduler, deadline keep-warms, offline IDF symbol indexing, and `STATUS: ABSTAIN`-filtered candidate packets (`CLAIM / SOURCE [S####] / EXCERPT`).

- **In Mode 1 (`tornus world`):** 4 frozen banks (`TypeScript & Web APIs`, `Three.js r188 TSL Docs & Types`, `Tornus Engine & Docs`, and `10 built-in 3D/WebGPU/GIS/Character Playbooks`) stand by beside Brain A.
- **In Mode 2 (`examples/excalidraw/tornus.json`):** 6 frozen banks stand by beside Excalidraw (`9.60M` hot tokens across `7/7` banks, verified at `100.0%` cache hit across all 6 frozen banks).
- **Custom apps:** Declare `"spxf": { "banks": [...] }` in any app's `tornus.json`, or attach folders ad-hoc via `--specialist <dir1,dir2>`.

The empirical research program behind Tornus's multi-bank architecture is published as three companion preprints on Zenodo:

| Paper | Title | DOI |
|---|---|---|
| **Paper 1** | *The Inference Workspace: Measuring, Predicting, and Increasing Sustainable Capacity Beyond a Single Context Window* | [10.5281/zenodo.25335403](https://doi.org/10.5281/zenodo.25335403) |
| **Paper 2** | *Staged Prefix Fusion: Constructing and Operating Multi-Bank Inference Workspaces Over Unmodified APIs* | [10.5281/zenodo.25396207](https://doi.org/10.5281/zenodo.25396207) |
| **Paper 3** | *Answer Substitution in Multi-Agent Systems: Compiled Conclusions, Pre-Edit Retrieval, and Inline Provenance* | [10.5281/zenodo.25397729](https://doi.org/10.5281/zenodo.25397729) |

---

## Verified Live Receipts

All costs below are computed from published SubQ API rates (`subq-savant-1.4`: `$0.10/1M` cold input, `$0.01/1M` cached input, `$0.50/1M` output including reasoning; `subq-snap-1.3`: `$0.04/1M` input, `$0.00` output). Raw JSON receipts live in [`bench_receipts.json`](bench_receipts.json) and [`playtest_receipts.json`](playtest_receipts.json).

### Highlights

| Capability | Measured Tokens | Cache Hit | Wall Time | Verified Cost | Outcome |
|---|---:|---:|---:|---:|---|
| **SubQ Snap System-1 Router** (`6/6`) | `70–106` | — | **`0.11s–0.19s`** | **`$0.000003`** | `6/6` exact (`87%–100%` conf) |
| **Snap Fast-Path Quick Tweak** (Mode 1) | `1,694,739` | **`99.976%`** | **`8.5s`** | **`$0.0171`** | 1st-try pass, `0` reload |
| **Lincoln + Max Quip Live Debate** (Mode 1) | `1,677,987` | **`99.754%`** | **`24.8s`** | **`$0.0187`** | Wikipedia + Snap + 3D speech |
| **Grounded GoldenEye Dam + 3-Step Undo** | `1.71M–1.73M` | **`99.65%–99.81%`** | **`5.4m`** (3 stages) | **`$0.1028`** | `18/18` Poly Haven CC0 loads · clean Undo |
| **Excalidraw OSS Wrap** (36 live turns) | `1,528,533` (`743` files) | **`99.53%–99.99%`** | `16.9s–292s` | **`$0.031`/turn avg** | `8,245` live lines (cloth, plumbing, circuits) |
| **Live 7-Bank `SPxF` in Excalidraw** | **`9,600,000`** (`7/7` banks) | **`100.0%`** (frozen) / **`99.89%`** | **2 stages** | **`$0.03–$0.06`/stage** | 4-mode GPU Optical Lens · `0` Brain-A `node_modules` |
| **`SPxF` 4-Bank Ceiling Proof** | **`12,939,888`** | **`99.996%`** | **`10.0s–13.2s`/hop** | **`$0.031–$0.034`/hop** | `4/4` midpoint needles · `0` evictions |
| **Mode 3 Python 3 TUI Hot-Reload** | `3,616` | warm | **`18.7s`–`40.3s`** | **`$0.0009`–`$0.0031`** | `py_compile` + `importlib.reload`, tick preserved |

<details>
<summary><b>Full 22-Row Benchmark Ledger (<code>bench_receipts.json</code>)</b></summary>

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
| **Mode 3 Non-Browser Python 3.14 TUI** (`HttpHostAdapter`) | `3,616` | warm | **`18.7s` / `40.3s`** | **`$0.0009` / `$0.0013`** | `py_compile` + live `importlib.reload` (state kept!) |
| **Lincoln + Max Quip Snap Debate** (Mode 1 `1.68M` tok) | `1,677,987` | **`99.754%`** | **`24.8s`** (`11.6s` TTFT) | **`$0.01870`** | Live Wikipedia + Snap + 3D speech bubbles |

</details>

<details>
<summary><b>Engineering Deep Dive (Snap Cascade, Grounding Bridge, Surgical Repair &amp; Layer-1 Primitives)</b></summary>

1. **SubQ Snap System-1 Cascade (`engine/snapRouter.ts`, `engine/intentClarifier.ts`, `engine/intentExpander.ts`, `engine/session.ts`):** One multi-question `/v1/systemone` call (~115–220ms) classifies `content_2a` / `systems_2b` / `hud_ui`, scope (`quick_tweak` / `single_feature` / `multi_system`), clarity, and `SPxF` bank routing. Confidence >= `90%` triggers fast-paths (`8.5s` tweaks, `0.94s` Safe Malleable HUD edits); lower confidence escalates cleanly to Savant. Multi-stage requests run an asymmetric reasoning profile: deep reasoning on Foundational Stage 1, `low`-effort fast wiring on dependent Stage 2+ and compact single-feature tools.
2. **Pre-Build Grounding & CC0 Asset Bridge (`engine/preBuildGrounding.ts`, `engine/knowledgePipeline.ts`, `engine/assetBridge.ts`):** Classifies `replace_world` vs `replace_feature` vs `additive`, pulls deep structural MediaWiki sections across allowlisted wikis, and pre-fetches CC0 Poly Haven (PBR materials, HDRIs, GLTF models) and Wikimedia Commons images into a local same-origin zero-CORS disk cache (`1.0–4.5ms` warm hits).
3. **Interactive Stage Plan Review & Rebased Companion Fork (`engine/hudInject.ts`, `engine/session.ts`):** Surfaces editable 1–3 stage plans with voice dictation on every text surface, `Replace Starter (Undo restores)` toggling, and an ephemeral Co-Creation Chat fork rebased off Brain A's warm prefix that carries design context cleanly into builds without polluting the Execution Tail.
4. **Three-Layer Pre-Commit Gate, Surgical Repair & Post-HMR Auto-Heal (`engine/patcher.ts`, `engine/adapter.ts`):** Validates syntax, relative imports, static canvas self-blits, and cached in-memory TypeScript semantics (or custom `verify.command`) before touching disk. Failed candidates stay in memory so Savant emits tiny `<<<REPLACE>>>` patches instead of re-streaming entire files. A post-HMR watch window catches live browser exceptions and visual occlusions and self-heals automatically.
5. **Managed Layer-1 World Runtime (`world/src/runtime/core.ts`, `splats.ts`, `gpuBridge.ts`, `foliage.ts`, `stateStore.ts`, `aiBridge.ts`, `graphics.ts`, `feelDiagnostics.ts`, `engine/domCritic.ts`):** Provides auto-disposed `scope.*` hooks (`onUpdate`, `addObject`, `addBody`, `addOverlay`, `addWorldLabel`, `useState`, `useSharedState`, `createSnapMind`, `registerAction`, `createRenderSurface`, `loadSplat`, `createProceduralSplats`, `streamSplats`, `registerCharacterFeel`, `replaceStarterScene`), lazy-loaded 3D Gaussian Splatting (`Gaussian-Splat-Lite` v2.0 on `Three.js r188` WebGPU with GPU radix sort, live `TSL`/`WGSL` modifiers, `SplatEditSdf` carving, `SplatCapture` PMREM reflections, and `.spz`/`.ply`/`.sog`/`.rad` dataset streaming), zero-copy raw-WGSL ↔ TSL compute bridges, HMR-surviving live runtime state + deterministic fixed-`dt` `runtime.step()`, calibrated SubQ Snap crowd minds, volumetric TSL wind foliage + RGB motif mask bakers, offscreen `ViewCamera` minimap/monitor/mirror targets, adaptive mobile touch controls + closed-loop DRS, and multi-channel spatial/character-feel/audio/DOM critics.

</details>

---

## Project Layout & Developer Commands

```text
tornus/
├── cli/                  # CLI entry points (`world`, `wrap`, `connect`, `lookdev`, `inspect`, `bench`, `export-html`)
├── engine/               # Core session tape, Snap router, SPxF cache fabric, Look-Dev, TTS, Character GLB, HUD injector
├── playbooks/            # Built-in standby SPxF playbooks (WebGPU/TSL, 3DGS, WGSL, GIS, foliage, characters, foley)
├── world/                # Mode 1 live 3D WebGPU sandbox (Three.js r188 + Cannon-es + Tone.js + Kokoro TTS)
├── examples/
│   ├── demo-app/         # Mode 2 built-in Vite Kanban wrap target
│   ├── excalidraw/       # Ready-made Excalidraw manifest (Proxy HMR + 7-bank 9.60M SPxF)
│   ├── python-tui/       # Mode 3 non-browser Python 3 orbital TUI (`HttpHostAdapter`)
│   └── unity/            # Mode 3 Unity Editor starter kit (`TornusBridge.cs`, `tornus.json`, walkthrough)
├── docs/                 # GitHub Pages site (`lab.seabrook.co/tornus/`), screenshots, and `WRAPPING-YOUR-APP.md` guide
├── tests/                # 103 offline unit tests (packer, manifest, patcher, tsc gate, SPxF, Snap, geo, Look-Dev, characters)
├── Start-Tornus.bat      # Windows double-click launcher (installs packages, prompts for API key, opens browser)
├── tornus.json           # Mode 1 stratified layer & 4-bank SPxF manifest
└── .env.example          # Starter config template (copy to `.env.local` and paste `SUBQ_API_KEY`)
```

```bash
# Inspect exact file/token layer budgets offline (no API key needed):
npm run inspect
npm run inspect -- examples/demo-app --knowledge node_modules/tone/build/esm
npm run inspect -- examples/python-tui

# Verify everything locally:
npm test              # 103/103 unit tests (offline, ~7s)
npm run typecheck     # 0 TypeScript errors

# Additional built-in tools:
npm run lookdev -- --dry-run      # $0 deterministic Look-Dev audit of Mode 1 via headless Chrome CDP
npm run export-html               # Bundle Mode 1 into a single <12 MB standalone .html file

# Optional live API verification benchmarks (uses your SUBQ_API_KEY):
npm run bench -- --live
npm run playtest
```

---

## Credits & License

Tornus is **MIT licensed** ([`LICENSE`](LICENSE)).

Mode 1 bundles and credits the MIT-licensed open-source libraries [Three.js](https://threejs.org/), [cannon-es](https://pmndrs.github.io/cannon-es/), and [Tone.js](https://tonejs.github.io/) as its Layer 1 capability surface. Optional on-demand grounding and assets credit [OpenStreetMap](https://www.openstreetmap.org/copyright) (`© OpenStreetMap contributors`, ODbL), [Overture Maps Foundation](https://overturemaps.org/) (CDLA-Permissive-2.0 / ODbL), Copernicus Sentinel-2 (EU Copernicus Open Data / [EOX Sentinel-2 cloudless 2016](https://s2maps.eu/) CC BY 4.0), [NASA Blue Marble Next Generation](https://visibleearth.nasa.gov/) (Public Domain), [Wikipedia](https://www.wikipedia.org/) (CC BY-SA), [Poly Haven](https://polyhaven.com/) (CC0 1.0 Public Domain), [ambientCG](https://ambientcg.com/) (CC0 1.0 Public Domain), [Painted Worlds](https://huggingface.co/datasets/KennethFal/PaintedWorlds-Materials) by KennethFal (Apache-2.0, style-gated stylized PBR), and [Wikimedia Commons](https://commons.wikimedia.org/) (CC / Public Domain, with attribution preserved).
