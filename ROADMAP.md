# Tornus Engineering Roadmap & Architectural Notes

Recorded **2026-12-10** after the live 3-stage GoldenEye Dam stress test (`session/2026-12-10-goldeneye-dam-3stage`: `1,251` generated TypeScript lines across 3 stages, `3/3` first-try compiles with `0` self-repairs, `99.69%–99.999%` KV cache hits, `$0.0655` total).

## Core Thesis

Tornus is not a 3D object generator. Its real value is **live runtime malleability inside rich, existing software**—wrapping real web apps (`tornus wrap`), local runtimes (`tornus connect`), or complex game/simulation worlds so a user can reshape subsystems, mechanics, and workflows while the program keeps running, powered by SubQ Savant + Snap and multi-brain **Staged Prefix Fusion** (`KvCacheFabric`).

---

## Three Architectural Gaps Exposed by the 3-Stage Stress Test

### 1. Pre-Build Knowledge & Reference Grounding Bridge
- **Observation:** [engine/intentExpander.ts](engine/intentExpander.ts) expanded *"Recreate the Dam level from GoldenEye faithfully"* purely from LLM memory. Meanwhile, [engine/knowledgePipeline.ts](engine/knowledgePipeline.ts) currently only fetches Wikipedia digests *at runtime* when a running World module explicitly calls `runtime.ai.fetchKnowledge(...)`. Without external design/spatial grounding, the model improvised generic tropes instead of matching the real level's layout, spawn point, and progression.
- **Upgrade:** Upgrade the Knowledge/Reference Bridge so `Auto-Spec` (or an upstream reference pass before Stage 1) pulls concrete domain blueprints—walkthroughs, spatial layouts, architecture docs, or target-app UI/API references—whenever a user asks for fidelity to an existing work or system, across both `world` and `wrap` modes.

### 2. Intent-Aware World Replacement vs. Additive Mutation
- **Observation:** [engine/session.ts](engine/session.ts) instructs Stage 1 to create one new additive module, leaving existing starter modules (`courtyardCenterpiece.ts`, `environment.ts`) and player spawn intact. Unless the user explicitly asks to wipe the starter scene, additive bias blends new mechanics into the starter courtyard.
- **Upgrade:** Teach `IntentExpander` + `TornusSession` to distinguish **additive feature drops** (keep existing state) from **full-scene / full-app conversions** (cleanly disable or replace starter environment/content modules and relocate spawn/camera/root state to match user intent, while preserving 1-click Undo and git checkpoint recovery).

### 3. External Module & Asset Ingestion Beyond Raw Primitives
- **Observation:** Even with perfect spatial blueprints, generating complex characters, weapons, and domain visuals purely from raw Three.js `BoxGeometry` / procedural code hits an artificial fidelity wall.
- **Upgrade:** Expand [engine/assetBridge.ts](engine/assetBridge.ts) and `--knowledge` / `--specialist` ingestion so Tornus can pull richer pre-built open-source modules, rigged/low-poly 3D meshes, UI component packages, and target-ecosystem libraries directly into the runtime rather than re-synthesizing everything from bare primitives.

---

## Immediate Competition Sprint (Through December 15, 2026)

1. **Non-3D `tornus wrap` Showcase:** Wrap a widely recognized, open-source non-3D application with rich baseline functionality and shape new live subsystems on top of it.
2. **Multi-Brain Staged Prefix Fusion Showcase:** Demonstrate **Disjoint Prefix Residency + Context Pool** (`KvCacheFabric` / `--specialist` + Snap dispatch) live across multiple multi-million-token streams.
3. **Demo Video & Public Submission:** Record live end-to-end footage across Modes 1–3, finalize docs/receipts, and publish cleanly.
