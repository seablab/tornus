# Tornus Engineering Roadmap & Architectural Notes

Originally recorded **2026-12-10** after the first 3-stage GoldenEye Dam stress test (`session/2026-12-10-goldeneye-dam-3stage`), and updated **2026-12-12** after implementing, rigorously stress-testing, and live-verifying all three architectural upgrades plus live 5-bank **Staged Prefix Fusion (`SPxF`)**.

## Core Thesis

Tornus is not a 3D object generator. Its real value is **live runtime malleability inside rich, existing software**—wrapping real web apps (`tornus wrap`), local runtimes (`tornus connect`), or interactive 3D worlds (`tornus world`) so a user can reshape subsystems, mechanics, and workflows while the program keeps running, powered by **SubQ Savant + Snap** and multi-bank **Staged Prefix Fusion (`SPxF`)** over a **Staged Context Set**.

---

## Three Architectural Gaps — Implemented & Live-Verified (2026-12-12)

### 1. Pre-Build Knowledge & Reference Grounding Bridge — **SHIPPED & VERIFIED**
- **Previous Gap:** `engine/intentExpander.ts` expanded prompts like *"Recreate the Dam level from GoldenEye faithfully"* purely from LLM memory, while `engine/knowledgePipeline.ts` only ran *at runtime* when a World module explicitly called `runtime.ai.fetchKnowledge(...)`.
- **What Shipped:**
  - Upgraded `KnowledgePipeline.fetchReferenceBlueprint(topic, focus)` in [engine/knowledgePipeline.ts](engine/knowledgePipeline.ts) to query MediaWiki `action=parse&prop=sections`, score the top 2 domain/structural body sections (e.g., `[Gameplay]`, `[Design]`, `[Inner Solar System]`, `[Common orbital elements]`), fetch them cleanly via `action=parse&section=N&prop=text`, and strip wiki HTML/TOC noise—bypassing MediaWiki's silent ~1,200-char `prop=extracts` lead-only clamp.
  - Built `PreBuildGrounder` in [engine/preBuildGrounding.ts](engine/preBuildGrounding.ts) to run once before Stage 1 (cached in `TornusSession` for `0ms` reuse between Stage Plan Review and execution), emitting structured `sceneIntent`, a concrete `fidelityChecklist` (2–5 recognizable landmark/vantage/data invariants), Wikipedia blueprints, and pre-fetched visual assets in parallel with per-item timeouts.
  - Surfaced the grounding strip live inside the **Stage Plan Review** card (`#plan-card` in [engine/hudInject.ts](engine/hudInject.ts)) with Wikipedia reference chips, local cached asset thumbnails, and fidelity anchors before the user clicks **Approve & Build**.

### 2. Intent-Aware World Replacement vs. Additive Mutation — **SHIPPED & VERIFIED**
- **Previous Gap:** Additive stage rules left the starter courtyard, 8 pillars, floating orb, starter meadow, and spawn intact unless explicitly wiped—making full-level recreations feel bolted onto the starter room.
- **What Shipped:**
  - Added `scope.replaceStarterScene({ hideCourtyard, hideMeadow, hideSky, spawn, lookAt, walkRadius, getTerrainHeight })` in [world/src/runtime/core.ts](world/src/runtime/core.ts) and [world/src/runtime/types.ts](world/src/runtime/types.ts), coordinated with [world/src/modules/environment.ts](world/src/modules/environment.ts) (`starterSceneReplaced` + `__tornusCustomHdriBg`).
  - Cleanly hides the starter courtyard/orb/meadow, removes the 8 static pillar Cannon-es physics bodies, expands walk bounds & Zero-G thresholds (`Math.max(85, activeWalkRadius + 25)`), teleports the player to the exact vantage point, and **automatically restores 100% of starter geometry, physics, sky dome, and spawn on Undo** (`scope.onCleanup`).
  - Added a 1-click **`Mode: Replace Starter (Undo restores)` ↔ `Mode: Additive on Scene`** toggle in Stage Plan Review so the user always retains final override control, plus an additive-HDRI safeguard so additive prompts never overwrite the sky unless requested.
  - **Live Undo Proof:** Built all 3 GoldenEye Dam stages (`replace_world`), then clicked **Undo** 3 times in Chrome (`Save (3) → Save (2) → Save (1) → Save`) — 100% of Dam meshes/overlays tore down and the starter courtyard, 8 pillars, floating orb, green hills, sky dome, and original spawn restored with `0` console errors and `0` network errors.

### 3. External Asset & Module Ingestion Beyond Raw Primitives — **SHIPPED & VERIFIED**
- **Previous Gap:** Generating complex environments, textured materials, props, and visual boards purely from raw untextured primitives hit an artificial fidelity ceiling.
- **What Shipped:**
  - Added parallel `AssetBridge.preFetch()` with per-asset timeouts (`15s`), same-origin local preview thumbnails, Wikimedia SVG/vector support, and clean Wikimedia display-name sanitization in [engine/assetBridge.ts](engine/assetBridge.ts).
  - Upgraded [world/src/runtime/assetClient.ts](world/src/runtime/assetClient.ts) with exact-ID fast lookup (`resolveQueryOrId`) and automatic `starter_sky_dome` hide/restore when `loadHDRI({ setBackground: true })` runs.
  - Pre-fetched assets are downloaded to local same-origin disk cache **before Stage 1 starts coding**, and injected with exact IDs and zero-CORS `/api/tornus/assets/files/...` URLs into both Stage Planner and Brain A.

---

## Live Verification Summary (2026-12-12)

1. **Mode 1 (`world`) Grounded GoldenEye Dam (`session/2026-12-12-goldeneye-dam-grounded`):**
   - `1,426` lines across 3 stages (`goldeneyeDam.ts`, `damStealth.ts`, `damFacility.ts`) in `5.4 min` total, `99.65%–99.81%` cached, **`$0.1028`** total build cost (`$0.276` incl. cold prime), `0` console/network errors.
   - Spawned player directly on the textured concrete dam crest overlooking the spillway towers, alpine mountains, watchtower, patrolling guards, and facility gate — loading **`18/18` HTTP 200** real Poly Haven CC0 files (`fouriesburg_mountain_cloudy` HDRI, `concrete` 4-map PBR, `rusty_metal_sheet` 4-map PBR, `Barrel_01` GLTF + `.bin` + PBR maps).
2. **Mode 2 (`wrap` on Excalidraw) Grounded Solar System Explorer (`showcase/excalidraw-grounded-solar-system`):**
   - `13.8s` Pre-Build Grounding (`$0.00043`) surfaced `2` Wikipedia blueprints (`Solar System`, `Orbital elements`) + `4` cached NASA Wikimedia images (`Earth`, `Mars`, `Jupiter`, `Saturn`) with live thumbnails in Stage Plan Review.
   - `1,260` lines across 3 stages in `6.9 min`, `99.55%–99.83%` cached, **`$0.0694`** build cost, `0` self-repairs, `0` `tsc` errors, `12/12` HTTP 200 local Wikimedia image loads, stamping real Cassini/Juno/NASA imagery directly onto the live Excalidraw canvas.
3. **Mode 2 Live 5-Bank `SPxF` on Excalidraw (`showcase/excalidraw-spxf-shader-ballistics-fabric`):**
   - One-click **`SPxF`** button warmed **`8.72M` simultaneous hot tokens** across `5/5` Prefix Banks (`1.58M` `mutable-tail` + `0.79M`, `1.98M`, `2.14M`, `2.20M` `frozen`) with real-time circular loading donuts, in-flight `4.0M` ITPM reservation, `135s` multi-bank keep-warm pacing, and graceful keep-warm handoff (`awaitKeepWarmGracefully()`).
   - Built a 60fps WebGL2 chromatic-dispersion **Shader Lens** (`Glass` / `Thermal` / `CRT` / `Emboss`) consulting the `1.98M` `Web Platform & React` frozen bank (`99.984%` / `99.995%` cached, `$0.021`/hop) and rendering verified cross-bank citations (`[S0106]`, `[S0014]`) despite `node_modules/` occupying `0` tokens in Brain A.

---

## Shipped Since 2026-12-12 (Updated 2026-12-23)

The stretch goals below have since been built, unit-tested (`101/101` offline tests), and merged into `main`:

1. **Dynamic Multi-Bank `SPxF` & GIS Pipeline — SHIPPED:** Added runtime drag-and-drop `SPxF` mounting for `.geojson` / `.gpx` / reference corpora, `GeoPipeline` (AWS Terrarium DEM + open NASA Blue Marble & Copernicus Sentinel-2 imagery + pure-Node Overture Maps PMTiles building polygons), `UrbanLayout` spatial conflict resolution, and the 10 built-in `tornus://playbooks/*` standby banks—demonstrated in the 4-era Caernarfon & *Segontium* Temporal Twin (`seablab/mote-caernarfon`).
2. **Host-Agnostic Living Characters, Voice & Real-Mesh Asset Bridges — SHIPPED:** Built the clean-room MakeHuman + `.mhclo` parametric character compiler (`engine/characterCompiler.ts`, `world/src/runtime/humanCompiler.ts`), XPBD cloth physics (`world/src/runtime/clothPhysics.ts`), early 3-view maquette spot-check gate (`engine/maquetteGate.ts`), CMU MoCap BVH retargeting, local zero-key Kokoro-82M multilingual/Latin neural TTS + visemes (`engine/ttsEngine.ts`), batched Snap crowd engine (`engine/crowdEngine.ts`), zero-key Objaverse/Poly Haven/ambientCG/Smithsonian/Painted Worlds asset bridges, and pluggable Tier-3 Reference-to-3D mesh generation (`engine/meshGenerator.ts`).
3. **Engine-Agnostic Closed-Loop Look-Dev & WebGPU Runtime Upgrades — SHIPPED:** Upgraded Mode 1 to Three.js r188 `WebGPURenderer` with TSL/SDF shaders, lazy 3D Gaussian Splatting (`gaussian-splat-lite`), raw-WGSL compute bridges, live 256 spp WebGPU path-tracer reference mode (`Alt+R`), closed-loop Look-Dev refinement with Keep-Best rollback (`npm run lookdev` + HUD `Look-Dev` panel + `adapter.probeUrl`), user-controlled `Fast` / `Balanced` / `Ultra` detail profiles, and `<12 MB` single-file standalone HTML export (`npm run export-html`).

## Remaining / Stretch Opportunities

1. **Additional Reference Showcase Repos:** Package more self-contained wrapped app examples (beyond Excalidraw, `mote-caernarfon`, and the Python TUI) including a live Blender/Godot `HttpHostAdapter` + `probeUrl` template.
2. **End-to-End Walkthrough Video:** Record a narrated walkthrough covering Mode 1 (`world` + `Detail` / `Look-Dev` / `Export HTML`), Mode 2 (`wrap` + `SPxF`), and Mode 3 (`connect` + `--api-port`).
