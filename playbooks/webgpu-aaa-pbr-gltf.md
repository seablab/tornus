# Tornus Capability Playbook: WebGPU AAA PBR, glTF 2.0 & Instanced Foliage

Use this playbook when upgrading or extending a wrapped custom WebGPU / WebGL 3D engine (such as `mote.gs`) to deliver photorealistic materials, real scanned 3D models, dense instanced vegetation, and grounded lighting via Tornus's Layer-1 Asset Bridge.

## 1. Declaring Capabilities in `tornus.json`
```json
"capabilities": {
  "renderer": "webgpu-custom",
  "pbrTextures": true,
  "gltfModels": true,
  "gpuInstancing": true,
  "foliageScatter": true,
  "realTerrainDem": true,
  "assetApiHint": "Fetch CC0 PBR packs & glTF models from /api/tornus/assets/pack or /api/tornus/assets/resolve (Poly Haven + AmbientCG CC0 photographed PBR by default; pass provider='paintedworlds' for stylized/hand-painted fantasy & sci-fi 1K PBR)."
}
```
When `pbrTextures` or `gltfModels` are `true`, Tornus's `PreBuildGrounder` automatically pre-fetches polycount-safe (`<= 150,000` tris) CC0 assets (or style-gated **Painted Worlds** Apache-2.0 stylized 1K PBR materials when the prompt calls for a hand-painted, stylized, fantasy-magic, or alien-biome aesthetic) and hands exact same-origin URLs (`diffuse`, `normal`, `roughness`, `ao`, `metalness`, `gltf`) to Brain A.

## 2. Fetching Real Photographed PBR Maps & glTF Models in One Call
Call `POST /api/tornus/assets/pack` with a named array of materials and models:
```ts
const pack = await fetch('/api/tornus/assets/pack', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    items: [
      { key: 'grass', kind: 'texture', id: 'leafy_grass', resolution: '1k' },
      { key: 'limestone', kind: 'texture', id: 'castle_brick_02_white', resolution: '1k' },
      { key: 'ship', kind: 'model', id: 'dutch_ship_medium', resolution: '1k' },
      { key: 'fern', kind: 'model', id: 'fern_02', resolution: '1k' }
    ]
  })
}).then(r => r.json());
```
Every returned URL (`/api/tornus/assets/files/...`) is local, disk-cached, and CORS-free.

## 3. WebGPU 8-Storage-Buffer Budget Rule (Use `texture_2d_array<f32>`)
Never burn storage buffers on textures! Pack all photographic terrain & architectural PBR materials into three mipmapped `texture_2d_array<f32>` textures (`pbr_albedo` `rgba8unorm-srgb`, `pbr_normal` `rgba8unorm`, `pbr_arm` `rgba8unorm` packing AO=R, Roughness=G, Metallic=B). That puts 12–64 photographed 1K/2K PBR materials into **3 texture bindings + 1 sampler** with zero storage-buffer overhead.
- Generate mipmaps on GPU or via offscreen canvas pyramid (`1024 -> 512 -> ... -> 1`) so distant masonry and grass never shimmer.
- Perturb world-space normals via per-face tangent basis `(T, B, N)` from `pbr_normal.xyz * 2.0 - 1.0`.

## 4. GPU Instancing + Alpha-Cutout Foliage Cards (`@location(4..8)`)
Never transform thousands of tree/grass/prop vertices on the CPU every frame:
- Keep unique static mesh vertex/index buffers on the GPU once (`positions, normals, uvs, tangents`).
- Upload one compact **per-instance buffer** (`64 bytes` per instance: relative world translation `vec3f` + uniform scale `f32`, local tangent rotation quaternion or basis + yaw/wind phase + tint).
- For dense trees & grass:
  - Combine gnarled UV-mapped bark trunks with **alpha-tested leaf-sprig cards** (`alpha < 0.45 => discard`) and subtle sunlit subsurface translucency (`pow(max(dot(-view, sun), 0.0), 3.0)`).
  - Scatter 20,000–60,000 curved 3D grass/bracken/reed blades in an 80–120 m ring around the camera, fading smoothly into the photographic ground PBR texture at distance.

## 5. Grounding Passes That Sell Realism
- **Screen-Space Contact AO:** Sample nearby depth pixels (`terrain_pic.a` / depth buffer) in a small 6–8 tap spiral to darken wall-to-ground crevices, under-hull waterlines, and rock seats.
- **Estuary/Lake Reflections:** Blend grazing Fresnel sky-cloud reflections with a fast screen-space vertical reflection tap (`terrain_pic` / opaque scene buffer) perturbed by capillary wave normals.
- **Layered Procedural Clouds:** Mix multi-octave domain-warped cumulus clouds into the sky dome and project gentle soft moving cloud shadows across distant terrain.
