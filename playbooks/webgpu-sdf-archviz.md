# Tornus Capability Playbook: WebGPU + 3D SDF Global Illumination + TSL Archviz & Outdoor Realism

Use this playbook whenever building or upgrading 3D interiors (bathrooms, rooms, galleries, bunkers, configurators) or large outdoor worlds (courtyards, dams, towns, valleys) in Tornus Mode 1 (`world`) or wrapped `three/webgpu` apps.

## 1. Layer-1 Three.js r188 WebGPU HDR RenderPipeline (`runtime.graphics`)
Tornus Mode 1 renders on `three@0.188.0` through `THREE.WebGPURenderer` + `RenderPipeline`:
- Compact 8-bit Opaque Pre-Pass + BRDF-integrated `GTAONode` (`builtinAOContext`, attenuating indirect ambient diffuse light physically without dimming direct sun highlights)
- `r188` physical Schlick-Fresnel `SSRNode` screen-space reflections with 1-cycle matte early-out
- Screen-space shadow-raymarched volumetric Tyndall light shafts (`GodraysNode` + `bilateralBlur` + `depthAwareBlend`)
- Continuous above/below-water camera medium (`registerWaterVolume`, switching automatically to Beer-Lambert underwater wavelength extinction, wave refraction & sun caustics when `camera.position.y < level`)
- `AgXToneMapping` and mipmap highlight `BloomNode`.
- Select the right exposure & bounce preset for the space:
  - `runtime.graphics.setPreset("interior-archviz")` — exposes for indoor rooms so exterior windows blow out naturally (+3 EV) with soft mullion bloom, strong local SSR, and volumetric window shafts.
  - `runtime.graphics.setPreset("outdoor-daylight" | "outdoor-golden" | "outdoor-overcast" | "twilight")` — calibrated outdoor sky/ground bounce & Tyndall god-rays.
- For large outdoor worlds (> 50 m), attach 3-cascade WebGPU shadows + Cascade-0 volumetric god-rays onto a `scope`-mounted `DirectionalLight` (after adding the light to a parent `THREE.Group`):
  ```ts
  const csm = runtime.graphics.attachCascadedShadows(sun, { cascades: 3, maxFar: 260 });
  scope.onCleanup(() => csm.dispose());
  ```
- Never use raw GLSL `THREE.ShaderMaterial` on `WebGPURenderer`; compose pure TypeScript TSL (`import { Fn, uv, vec3, mix, smoothstep } from "three/tsl"`) on `MeshPhysicalNodeMaterial` (`from "three/webgpu"`), which `tsc` verifies in <100 ms. Upstream Three.js `r188` WebGPU + TSL documentation is mounted in Tornus's `three_audio_types` `SPxF` bank (`playbooks/three-r188-llms-full.txt`).

## 2. 3D Signed Distance Field GI, Soft Shadows & Portal Masking (`runtime.sdf` & `scope`)
- Register architectural solids (columns, tubs, plinths, walls, parapets) and CSG window/doorway cutouts (`op: "subtract"`) so TSL surfaces receive volumetric 3D crevice AO, damp contact weathering, and soft penumbras:
  ```ts
  scope.addSdfShape({ kind: "cylinder", center: [px, 2.2, pz], radius: 0.44, halfHeight: 2.2 });
  ```
- For enclosed rooms or concrete bunkers, ALWAYS register an analytical interior portal zone so outdoor sky light does not leak through solid roofs and instead pours realistically through the window/doorway opening:
  ```ts
  scope.addInteriorZone({
    id: "bathroom_shell",
    min: [-3.2, 0, -2.6],
    max: [3.2, 2.9, 2.6],
    portalCenter: [0, 1.55, -2.6],
    portalHalf: [1.1, 0.75, 0.25],
    portalNormal: [0, 0, 1],
  });
  ```

## 3. TSL Procedural SDF Materials & Handmade Imperfection (`runtime.materials`)
Avoid flat hex boxes or single 1K textures stretched over 100 m:
- **Handmade Ceramic / Zellige / Mosaic Tiles ("Fatte a mano"):**
  `runtime.materials.createSdfTileMaterial({ baseColor: "#1d5b44", groutColor: "#d6d0c4", pattern: "subway" | "herringbone" | "hex" | "square" | "vertical", surface: "glossy" | "satin" | "matte", density: 5.5, groutWidth: 0.042, handmade: 0.72 })` — gives razor-sharp 2D SDF joints, pillowed glaze bevels, per-tile angular tilt wobble (shattering bright window reflections across tiles), and `clearcoat: 1.0`.
- **Brutalist Poured Concrete & Wet SSR Puddles:**
  `runtime.materials.createPouredConcreteMaterial({ baseColor: "#8e8c84", panelSize: [2.6, 1.3], weathering: 0.5, puddles: 0.42, albedoMap, normalMap })` — non-repeating dual-scale concrete with 2D SDF shuttering seams, tie-rod holes, runoff streaks, and `roughness: 0.035` standing puddles reflecting towers and sky via SSR.
- **Dressed Ashlar / Radial Courtyard Limestone:**
  `runtime.materials.createDressedStoneMaterial({ radialCourtyard: true, polish: 0.28, weathering: 0.38, albedoMap, normalMap })`.
- **Refractive, Caustic, Underwater-Capable Physical Water & Non-Repeating Terrain:**
  `runtime.materials.createPhysicalWaterMaterial({ deepColor, shallowColor, absorptionDepth, refractionStrength, causticsIntensity })` uses `viewportSharedTexture` + `viewportDepthTexture` for foreground-guarded underwater bed refraction, Beer-Lambert depth absorption, dual-phase projected caustics, shoreline contact foam, and a double-sided Snell's window from below; pair navigable rivers/lakes/pools with `scope.onCleanup(runtime.graphics.registerWaterVolume({ id, level, bounds, deepColor, shallowColor }))` for seamless above/below-water camera transitions, alongside `runtime.materials.createStochasticTerrainMaterial(...)`.
