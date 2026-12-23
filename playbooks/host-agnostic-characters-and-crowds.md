# Host-Agnostic Living Characters, Multilingual Voice & Batched Snap Crowds (`SPxF` Playbook)

Tornus exposes a single renderer-independent HTTP + standard-format contract across **Mode 1 (`world`)**, **Mode 2 (`wrap` / `proxyWrap` — Three.js, custom WebGPU like `mote`, Babylon, PlayCanvas)**, and **Mode 3 (`connect --api-port` — Blender, Unreal, Godot, Python)**. Never build per-renderer hacks or crude box-figure humans when these universal primitives exist.

## 1. Compile Standard Rigged `.glb` Characters (`POST /api/tornus/character/compile`)

Compiles any character specification in pure Node into a cached, spec-compliant **binary glTF 2.0 (`.glb`)** built directly on **MakeHuman CC0 sculpted human anatomy** (13,380-vertex base mesh + morph targets + real body-conformal cloth shells with smooth snapped hems, ZERO pinched math tubes) and auto-enriched when online/cached with **Tier-2 MakeHuman Community CC0** UV skins, sculpted hair, `.mhclo` garments, and real sculpted boots. Includes a canonical 23-bone skeleton (`Root`, `pelvis`, `spine_01..03`, `neck_01`, `head`, `clavicle_*`, `upperarm_*`, `lowerarm_*`, `hand_*`, `thigh_*`, `calf_*`, `foot_*`, `ball_*`), embedded PBR PNG diffuse/normal textures (feet strictly flush at `y = 0`, relaxed standing bind pose so even non-skinning instanced glTF loaders look natural immediately!), and embedded looping glTF `animations` (`idle`, `walk`, `run`, `talk`, `salute`, `sit`).

```ts
const centurion = await fetch("/api/tornus/character/compile", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    name: "Centurion Marcus",
    role: "Roman Centurion",
    gender: "male",
    heightMeters: 1.82,
    garment: "armor",          // "armor" | "tunic" | "robe" | "frock_coat" | "suit_jacket" | "blazer" | "uniform" | "casual"
    headgear: "crest_helmet",  // "crest_helmet" | "galea" | "helmet" | "stovepipe" | "fedora" | "hood" | "none"
    primaryColor: "#8e939a",
    secondaryColor: "#8b2323",
    accentColor: "#c89b3c",
    language: "la",            // Classical Latin voice casting
    animations: ["idle", "walk", "talk", "salute"],
  }),
}).then((r) => r.json());

// Universal outputs:
// - centurion.glbUrl          -> "/api/tornus/character/glb/<hash>.glb" (same-origin HTTP for web/WebGPU engines)
// - centurion.diskPath        -> "/abs/path/.tornus-cache/characters/<hash>.glb" (direct file import for Blender/Unreal/Godot)
// - centurion.voice           -> { primaryVoice, blend, speed, label, language }
// - centurion.referencePhotos -> live Wikipedia/Wikimedia reference images fetched dynamically for the role/era (zero hardcoding!)
// - centurion.fidelityAudit   -> { passed, genderMorphApplied, appliedMorphTargets, shoulderToHipRatio, hasRigidArmorGeometry, hasDrapedSkirt, footwearArchitecture, maxFootGroundGapMeters, anachronismBlocked, issues }
```

### Universal Composable `outfitSpec` (Zero Domain Hardcoding)

For ANY historical period, profession, or genre (Roman, samurai, Napoleonic, Victorian, modern, sci-fi), compose physical 3D clothing/armor primitives explicitly via `outfitSpec` (or let Tornus derive era-safe defaults from `role` + `garment` + `headgear` + dynamic Wikipedia visual references):

- `torso`: `"layered_banded_armor"` | `"plate_cuirass"` | `"tunic"` | `"robe"` | `"tailored_jacket"` | `"frock_coat"` | `"shirt"`
- `lower`: `"draped_skirt"` (continuous pleated A-line skirt — never thigh-hugging shorts) | `"long_robe"` | `"tailored_trousers"`
- `belt`: `"none"` | `"simple"` | `"studded_apron"` | `"sash"`
- `sidearm`: `"none"` | `"scabbard_left"` | `"scabbard_right"`
- `cloak`: `"none"` | `"shoulder_cloak"`
- `shinGuards`: `"none"` | `"contoured_greaves"`
- `footwear`: `"strapped_sandals"` | `"flat_shoes"` | `"tall_boots"` | `"barefoot"` (all grounded flush at `y = 0` with counter-rotated flat ankles; anachronistic modern boots and tiptoe high heels are automatically rejected on pre-modern/flat rigs!)
- `headgear`: `{ style: "flared_helmet" | "domed_helmet" | "wide_brim_hat" | "stovepipe" | "cap" | "hood" | "none", neckGuard?, cheekGuards?, browVisor?, crest?: "none" | "transverse_arch" | "longitudinal_arch" | "plume", color?, trimColor?, crestColor? }`

**Reference-Paired Fidelity Gate & Honest Provenance:** `VisionCriticClient.critique()` automatically accepts `referencePhotoPaths` alongside rendered frames and checks `world.characterFidelity` deterministically — capping critical `costume_fidelity` defects (`<= 58`). Every compiled character reports honest `fidelityAudit.assetProvenance` (`tier2_cc0_artist_mesh | tier3_reference_to_3d | xpbd_simulated_cloth | rigid_anatomical_shell | procedural_placeholder`), `clothBakedVertices`, and `lod`.

### Universal Object Realism, XPBD Cloth Physics & LOD Resource Model (All Non-Polygonal Objects)

Tornus enforces one universal rule across **every** non-polygonal object (clothing, armor, banners, curtains, humans, trees, animals, furniture, props, vehicles): **never fake sculpted or draped shapes with math tubes.**

- **Build-Time Realism (0 ms/frame runtime penalty):**
  - **Artist CC0 `.mhclo` garments first:** Modern tailored suits, blazers, loafers (`1324`, `1733`, `1741`, `1732`), ancient bronze greaves (`52`), capes (`2128`), and hair (`1669`) auto-resolve and barycentrically fit to any morphed body.
  - **XPBD compile-time cloth drape:** Skirts, tunics, capes, and banners settle under real gravity (`-9.81 m/s²`) against an anatomical 10-capsule body collider before baking into `.glb` — delivering natural folds and zero clipping even on `Fast` mode.
  - **Rigid-body mounting for hard gear:** Torso cuirasses sample the morphed body contour with carved open armholes and rigid spine mounting; shoulder pauldrons rigid-bind 100% to `upperarm_l`/`upperarm_r` around the measured deltoid axis so arms never clip in any pose.
- **Distance-Budgeted Runtime Scaling (`Fast / Balanced / Ultra`):**
  - `Fast` (`performance`): Silhouette-preserving mesh decimation (`lod: "mid"`, ~48% tris) + baked XPBD rest drape (`0` live cloth sims).
  - `Balanced` (`balanced`): `lod: "hero"` + live XPBD cloth sway (`runtime.cloth.createDrapedBanner` / `runtime.cloth.registerClothMesh`) on the nearest `3` rigs within `12 m` (<0.4 ms/frame).
  - `Ultra` (`cinematic`): `lod: "hero"` + `2K` PBR + live XPBD cloth on the nearest `8` rigs within `24 m` + heavy CC0 scans & Tier-3 Reference-to-3D.

- **Custom WebGPU / `mote`:** pass `centurion.glbUrl` directly into the host's glTF loader (`loadGltfModel`) and instance across crowds by role/archetype.
- **Blender Mode 3:** `bpy.ops.import_scene.gltf(filepath=centurion["diskPath"])`.
- **Three.js / Babylon / Godot / Unreal:** load `centurion.glbUrl` or `centurion.diskPath` directly with standard glTF 2.0 skinning and animation clips.

## 2. Batched SubQ Snap Autonomous Crowds (`POST /api/npc/decide-batch`)

Drive 1–64 autonomous personas (e.g., an entire Roman fort garrison of centurions, optiones, legionaries, smiths, and merchants) in **one batched HTTP request** backed by multi-question SubQ Snap (`/v1/systemone`) calls:
- Packs up to 8 agents per Snap request (3 parallel chunks = 24 live agents in ~250–350 ms).
- Applies calibrated temperature sampling + repeat decay so 15 identical-role legionaries diversify organically across duties instead of cloning identically.
- Automatically computes spatial neighborhood & rank hierarchy cues (e.g., subordinates within `socialRadiusMeters` notice a nearby higher-rank `centurion` and naturally salute/report).
- Arbitrates social pairs (`isSpeaker: true` vs listener) so nearby conversationalists face each other and never talk over one another, and returns staggered `nextDecisionInSec` dwell timers.

```ts
const batch = await fetch("/api/npc/decide-batch", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    worldContext: "Roman auxiliary fort at Segontium, rain lifting before watch change",
    socialRadiusMeters: 14,
    temperature: 0.85,
    generateDialogue: true,
    pointsOfInterest: [
      { id: "west_gate", label: "West Gatehouse", kind: "gate", position: [-42, 0, 12] },
      { id: "principia", label: "Principia Headquarters", kind: "hq", position: [0, 0, 0] },
    ],
    agents: [
      {
        id: "centurion_1",
        name: "Marcus Valerius",
        role: "centurion",
        faction: "rome",
        rank: 3,
        language: "la",
        persona: "Stern veteran of the XX Valeria Victrix keeping watch discipline sharp.",
        position: [-38, 0, 10],
        priorities: ["inspect_gate", "brief_troops", "maintain_discipline"],
        choices: ["inspect_gate", "patrol_rampart", "brief_troops", "consult_principia"],
      },
      {
        id: "legionary_1",
        name: "Gaius Rufus",
        role: "legionary",
        faction: "rome",
        rank: 1,
        language: "la",
        persona: "Young auxiliary soldier tired of Welsh rain but loyal to his centurion.",
        position: [-40, 0, 11],
        priorities: ["salute_officer", "guard_gate", "chat_with_comrade"],
        choices: ["salute_officer", "guard_gate", "patrol_rampart", "chat_with_comrade", "sharpen_gladius"],
      },
    ],
  }),
}).then((r) => r.json());
```

## 3. Multilingual / Classical Latin Neural Voice + Engine-Neutral Viseme JSON (`POST /api/npc/tts`)

Local-first Apache-2.0 Kokoro-82M synthesis (54 bundled voices + 256-dim style blending) with deterministic IPA transcription for **Classical Latin (`la`)**, **Ecclesiastical Latin (`la-eccl`)**, **Welsh/Brythonic (`cy`)**, **Italian (`it`)**, **Spanish (`es`)**, **French (`fr`)**, **Portuguese (`pt`)**, **German (`de`)**, **English (`en-us`, `en-gb`)**, or direct raw IPA via `phonemes`:

```ts
const speech = await fetch("/api/npc/tts", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    text: "Salve, centurio! Cohortem ad vallum duc!",
    character: "Marcus Valerius Centurion",
    language: "la",
    format: "json", // returns audioUrl + diskPath + 30 fps timestamped viseme JSON!
  }),
}).then((r) => r.json());

// speech.audioUrl      -> "/api/npc/tts/cache/<hash>.wav"
// speech.visemesUrl    -> "/api/npc/tts/cache/<hash>.visemes.json"
// speech.visemes.frames -> [{ t, amplitude, jawOpen, aa, ee, ou, speaking }, ...]
```

For in-character spoken lines in any language, pass `language` to `POST /api/npc/speak`:
```ts
const line = await fetch("/api/npc/speak", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    name: "Marcus Valerius",
    persona: "Veteran Roman centurion inspecting the western gate.",
    language: "la",
    situation: "A legionary salutes as rain clears over the fort walls.",
  }),
}).then((r) => r.json());
```

## 4. Geometry-Class Asset Routing: Tier-2 Open CC0 & Tier-3 Reference-to-3D

Match geometry strategy to subject class — **zero custom asset hosting required**:

- **Architectural / structural geometry** (forts, walls, plazas, roads, dams, terrain): engine polygons + real photographed PBR materials (`POST /api/tornus/assets/resolve`, Poly Haven + AmbientCG CC0).
- **Tier-2 Open CC0 / Creative Commons Scanned & Community Assets (Zero API Keys, Zero Self-Hosting):**
  - **Objaverse Open 3D Archive (798,000+ Creative Commons artist PBR `.glb` models, zero API key):** `GET /api/tornus/assets/search?q=roman+helmet&kind=model&provider=objaverse&maxPolycount=40000` or `POST /api/tornus/assets/resolve` with `{ query, kind: "model", provider: "objaverse" }`. Also automatically supplements `provider: "auto"` 3D model searches when Poly Haven lacks a match, and automatically mounts sculpted PBR helmets & sidearms onto character skeleton bones via `engine/glbRigMount.ts`!
  - **Poly Haven & AmbientCG CC0:** `GET /api/tornus/assets/search?q=shrub&kind=model&maxPolycount=150000` (enforce `maxPolycount <= 150000` for laptop GPU safety; use Layer-1 `runtime.foliage.createTree` for full trees + light Poly Haven shrubs/ferns/rocks).
  - **Smithsonian Open Access 3D CC0:** `GET /api/tornus/assets/search?q=roman+bust&kind=model&provider=smithsonian` or `POST /api/tornus/assets/resolve` with `{ query, kind: "model", provider: "smithsonian" }` for zero-auth CC0 museum `.glb` scans (statues, busts, pottery, relics, fossils).
  - **MakeHuman Community CC0 (SFW-filtered `.mhclo` / UV skins / hair / footwear):** `GET /api/tornus/character/community/search?q=boots&type=clothes` and `POST /api/tornus/character/community/resolve` with `{ id }`, or pass `communityAssets: { skinId, hairId, clothesIds }` directly into `POST /api/tornus/character/compile`.
- **Tier-3 Pluggable Reference-to-3D Mesh Generation** (for bespoke sculpted animals, creatures, period armor, or vehicles absent from Tier-2 catalogs):
  - Check availability first: `GET /api/tornus/assets/generate-3d/status` (auto-detects `TORNUS_MESH3D_URL` local Hunyuan3D-2/TRELLIS GPU server, `TRIPO_API_KEY`, `MESHY_API_KEY`, or `TORNUS_MESH3D_HF_SPACE`).
  - Generate validated, cached `.glb` meshes on the fly:
    ```ts
    const mesh = await fetch("/api/tornus/assets/generate-3d", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "Roman imperial galea bronze helmet with crimson crest, museum replica",
        referenceImageUrl: "/api/tornus/assets/files/wikimedia/roman_galea.jpg",
      }),
    }).then((r) => r.json());
    // Returns { ok, configured, glbUrl, diskPath, cached } — never fabricates a crude cylinder fallback!
    ```
