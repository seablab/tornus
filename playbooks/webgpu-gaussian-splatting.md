# Tornus Capability Playbook: 3D Gaussian Splatting (`3DGS`) on Three.js r188 WebGPU + TSL

Use this playbook when loading real-world photogrammetry / drone / phone / LiDAR 3D Gaussian Splatting captures (`.spz`, `.ply`, `.sog`, `.rad`, `.lcc2`), synthesizing volumetric/point-cloud splats from typed arrays, or deforming, carving, recoloring, ray-picking, and reflecting 3DGS captures alongside Tornus's PBR meshes, Cannon-es physics, and `GeoPipeline` GIS terrain via `runtime.splats` (`gaussian-splat-lite@2.0.0`, Apache-2.0).

## 1. Architecture & RenderPipeline Contract (Zero Overhead Until Used)

- **Lazy on-demand initialization:** `runtime.splats` (and module-scoped `scope.loadSplat`, `scope.createProceduralSplats`, `scope.streamSplats`) adds **0 ms startup cost** and **0 bytes** to zero-splat `< 12 MB` standalone `.html` exports. The WebGPU compute projection, subgroup-accelerated radix sort, and inline Rust/`libwebp` WASM worker initialize only on the first splat call.
- **Keep native WebGPU sorted mode (`stochastic: false`):** Tornus's `TornusGraphicsRig` runs an 8-bit opaque `prePass` (`prePass.transparent = false`, writing `normalView` + Fresnel `metalness` MRT) followed by a single-target linear-HDR `scenePass`. Native WebGPU sorted splats (`transparent: true, depthTest: true, depthWrite: false`) automatically skip `prePass` (preventing billboard quads from polluting `GTAO`/`SSR` normals), sort synchronously on the GPU every frame with zero CPU readback, and blend in linear HDR depth-tested against opaque PBR meshes.
- **Interaction with water & path-traced Reference Mode (`Alt+R`):**
  - Because sorted splats draw in the transparent pass (`depthWrite: false`), `viewportSharedTexture` refractive water and screen-space `GTAO`/`SSR`/`Godrays` read opaque triangle/SDF depth rather than semi-transparent splat wisps. Place solid proxy colliders/meshes beneath grounded splat scans when you want contact shadows or physics collision.
  - `TornusReferenceRenderer` (`three-gpu-pathtracer`) traces triangle BVHs and automatically skips `GaussianSplatRenderer` and `SplatMesh` nodes (`__tornusIgnoreReference = true`).

## 2. Loading Real Captures & Runtime-Dropped `/api/tornus/datasets/` Files

Any `.spz`, `.ply`, `.sog`, `.rad`, or `.lcc2` dropped into Tornus's `SPxF` drawer is stored byte-exact under `.tornus-datasets/<bankId>/`, indexed via `_3dgs_manifest.md` into a frozen `SPxF` bank, served with HTTP `206 Range` streaming at `/api/tornus/datasets/<bankId>/<file>`, and automatically packed offline into `< 12 MB` standalone `.html` exports when referenced in module code.

```ts
import * as THREE from "three";
import type { TornusRuntime, ModuleScope } from "../runtime/types";

export async function mount(runtime: TornusRuntime, scope: ModuleScope) {
  // Always use `scope.loadSplat` inside modules so HMR hot-swaps & Undo dispose GPU storage cleanly!
  const scan = await scope.loadSplat({
    url: "/api/tornus/datasets/courtyard_scan/statue.spz",
    position: [0, 0.05, -2.5],
    rotation: [0, Math.PI, 0],
    scale: 1.0,
    maxSh: 3,
  });

  // Accurate world-space 3D bounds work automatically in `getEntityBounds` and `inspectSpatial()`
  const bounds = scan.getWorldBounds();
  scope.addWorldLabel(scan.mesh, `Captured Scan · ${scan.numSplats.toLocaleString()} splats`, {
    offset: [0, bounds.max.y - bounds.min.y + 0.35, 0],
  });
}
```

## 3. Procedural Splat Clouds (`scope.createProceduralSplats`)

Synthesize anisotropic volumetric clouds, nebula filaments, LiDAR scans, architectural point clouds, mist, or energy fields directly from `Float32Array` buffers (`centers` `[3*N]`, optional `scales` `[3*N]`, `colors` `[3*N]`, `quaternions` `[4*N]` XYZW, `opacities` `[N]`). `runtime.splats.buildBinaryPly(arrays)` can also serialize procedural arrays into standard Inria 3DGS binary `.ply` bytes.

```ts
const N = 4000;
const centers = new Float32Array(N * 3);
const scales = new Float32Array(N * 3);
const colors = new Float32Array(N * 3);
const opacities = new Float32Array(N);

for (let i = 0; i < N; i++) {
  const t = (i / N) * Math.PI * 10;
  const r = 1.4 + 0.35 * Math.sin(t * 0.6);
  centers[i * 3] = Math.cos(t) * r;
  centers[i * 3 + 1] = 1.2 + (i / N) * 2.2;
  centers[i * 3 + 2] = Math.sin(t) * r;
  scales[i * 3] = 0.045;
  scales[i * 3 + 1] = 0.022;
  scales[i * 3 + 2] = 0.045;
  colors[i * 3] = 0.22 + 0.7 * (i / N);
  colors[i * 3 + 1] = 0.68;
  colors[i * 3 + 2] = 0.95;
  opacities[i] = 0.88;
}

const ribbon = await scope.createProceduralSplats(
  { centers, scales, colors, opacities },
  { name: "splat_helix", position: [0, 0, -2.2] }
);
```

## 4. Live `TSL` / `WGSL` Splat Modifiers (`setModifiers` + `setParameter`)

Never rebuild `Float32Array`s every frame to animate splats! Attach stacked `SplatModifier` programs in `three/tsl` or `wgsl` so deformation, wind sway, shockwaves, and chromatic shifts run on the GPU during projection without mutating model data. Use uniform type `"worldPosition"` for anchors in large GIS/ECEF worlds so coordinates stay camera-relative (`renderOrigin`).

```ts
await ribbon.setModifiers([
  {
    uniforms: {
      uTime: { type: "float", value: 0 },
      uAnchor: { type: "worldPosition", value: new THREE.Vector3(0, 1.5, -2.2) },
    },
    tsl: ({ center, color }, { uTime, uAnchor }) => {
      const rel = center.sub(uAnchor);
      const phase = rel.xz.length().mul(3.2).sub(uTime.mul(2.6));
      center.y.addAssign(phase.sin().mul(0.08));
      color.rgb.mulAssign(phase.cos().mul(0.15).add(1.0));
    },
  },
]);

scope.onUpdate((_dt, elapsed) => {
  ribbon.setParameter("uTime", elapsed);
});
```

## 5. Non-Destructive Spatial SDF Carving & Semantic Blind Edits

- **Spatial `addSdfEdit`:** Carve doorways, cross-section cutaways, portals, or soft spotlight tints using `sphere`, `box`, `plane`, `ellipsoid`, `cylinder`, `capsule`, or `infinite_cone` shapes (`rgbaBlendMode`: `"multiply_rgba" | "set_rgba" | "add_rgba"`).
- **Semantic `addBlindEdit`:** Filter, recolor, or hide segmented objects (`field: "object_id", value: 3, opacity: 0`) on SOG v3 models built with `npx --package gaussian-splat-lite gsl-build-sog scan.ply --sog-blind object_id`.

```ts
// Carve a soft-edged 1.2 x 2.0 x 0.8 m inspection window straight through a splat model
const cutout = ribbon.addSdfEdit({
  rgbaBlendMode: "multiply_rgba",
  softEdge: 0.08,
  shapes: [
    {
      type: "box",
      position: [0, 1.8, 0], // Local to `ribbon.mesh` (use `runtime.splats.addSceneSdfEdit` for world-space scene edits)
      scale: [0.6, 1.0, 0.4], // Half-extents for `box`
      radius: 0.05,
      opacity: 0,
    },
  ],
});
```

## 6. PBR Reflections (`captureEnvMap`), GPU Picking (`pick`), & Large-Scene Streaming (`streamSplats`)

- **Reflect splats onto Three.js PBR metals/glass:**
  ```ts
  await runtime.splats.captureEnvMap({
    worldCenter: [0, 1.6, -2.2],
    size: 256,
    hideObjects: [chromeOrb],
    applyTo: chromeOrb,
  });
  ```
- **Post-modifier, post-SDF GPU ray picking:** Unlike CPU `THREE.Raycaster`, `await runtime.splats.pick({ ray, pickOpacity: 0.3, includeSplat: true })` (or `pickScreen(e.clientX, e.clientY)`) evaluates live TSL deformations and skips splats hidden by `SplatEditSdf` / `SplatEditBlind` cutouts!
- **Multi-million-splat camera LOD streaming:** Convert heavy `.ply`/`.spz` scans offline via `npx --package gaussian-splat-lite gsl-build-sog city.ply` (or `gsl-build-rad`) and stream within a `2.5M` splat budget via `await scope.streamSplats({ format: "sog", url: "/api/tornus/datasets/city/lod-meta.json", splatBudget: 2_500_000 })`.
