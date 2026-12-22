# Tornus Capability Playbook: Raw-WGSL Compute Simulations & Zero-Copy Three.js TSL Bridge

*(Adapted from [`Zicore/swash`](https://github.com/Zicore/swash), `docs/notes/three-cookbook.md`, `lab/three/bridge.ts`, and `docs/notes/gpu-load.md`, MIT License — Copyright (c) 2026 Zicore.)*

Use this playbook (`tornus://playbooks/webgpu-wgsl-compute-bridge`) whenever building GPU shallow-water waves, flood/tsunami surges, blast shockwaves, deformable sand/snow/mud heightfields, reaction-diffusion fields, or multi-thousand-cell fluid/fire advection inside Tornus Mode 1 (`world`, `Three.js r188` WebGPU).

---

## 1. The Zero-Copy Compute -> PBR Surface Architecture (`runtime.gpu`)

Never read simulation textures back to JavaScript (`mapAsync`) just to update a Three.js `DataTexture` or vertex buffer on the CPU, and never build 30-parameter TSL node graphs for grid PDEs:

1. **Allocate a ping-pong GPU storage field once (`runtime.gpu.createPingPongField`):**
   ```ts
   await runtime.graphics.whenReady();

   const waveField = runtime.gpu.createPingPongField({
     name: "waveState", // exposes `waveState` ( + `waveState_sampler`) and `waveStateBefore` in WGSL!
     width: 256,
     height: 256,
     format: "rgba16float", // .x = water depth h, .y = hu, .z = hv, .w = terrain bathy
     filter: "linear",
     wrap: "clamp",
   });
   scope.onCleanup(() => waveField.destroy());
   ```
2. **Compile WGSL compute kernels asynchronously (`runtime.gpu.createComputeKernel`):**
   Always use `await runtime.gpu.createComputeKernel(...)` (which calls `device.createComputePipelineAsync`). Synchronous `createComputePipeline` blocks Chrome/Edge's Dawn GPU-process main thread (the browser's own window compositor!) and triggers Windows TDR driver resets on heavy shaders:
   ```ts
   const simParams = new Float32Array([0.016, 9.81, 256, 0]); // 16-byte aligned uniformvec4
   const paramBuf = runtime.gpu.createBuffer("wave_params", simParams, "uniform");
   scope.onCleanup(() => paramBuf.destroy());

   const stepWaveKernel = await runtime.gpu.createComputeKernel({
     label: "shallow_water_step",
     code: /* wgsl */ `
       @group(0) @binding(0) var<uniform> params: vec4f;
       @group(0) @binding(1) var prevField: texture_2d<f32>;
       @group(0) @binding(2) var nextField: texture_storage_2d<rgba16float, write>;

       @compute @workgroup_size(8, 8, 1)
       fn main(@builtin(global_invocation_id) gid: vec3u) {
         let res = i32(params.z);
         if (i32(gid.x) >= res || i32(gid.y) >= res) { return; }
         let p = vec2i(gid.xy);
         let c = textureLoad(prevField, p, 0);
         let l = textureLoad(prevField, clamp(p + vec2i(-1, 0), vec2i(0), vec2i(res - 1)), 0);
         let r = textureLoad(prevField, clamp(p + vec2i( 1, 0), vec2i(0), vec2i(res - 1)), 0);
         let d = textureLoad(prevField, clamp(p + vec2i(0, -1), vec2i(0), vec2i(res - 1)), 0);
         let u = textureLoad(prevField, clamp(p + vec2i(0,  1), vec2i(0), vec2i(res - 1)), 0);
         let lap = (l.x + r.x + d.x + u.x - 4.0 * c.x);
         let vNext = (c.y + params.x * params.y * lap) * 0.996;
         let hNext = c.x + params.x * vNext;
         textureStore(nextField, p, vec4f(hNext, vNext, c.z, 1.0));
       }
     `,
   });
   ```
3. **Step compute & sync the Three.js `ExternalTexture` node with zero recompile:**
   Each `kernel.dispatch(...)` submits in JavaScript call order right before Three.js's render pass. Calling `waveField.swap()` and `waveField.follow()` updates `waveField.nowNode.value` in place without creating a single new pipeline or bind group:
   ```ts
   scope.onUpdate((dt) => {
     simParams[0] = Math.min(0.02, dt);
     runtime.gpu.writeBuffer(paramBuf, simParams);
     stepWaveKernel.dispatch(256 / 8, 256 / 8, 1, {
       params: paramBuf,
       prevField: waveField.readTexture,
       nextField: waveField.writeTexture,
     });
     waveField.swap();
     waveField.follow(true);
   });
   ```
4. **Read the live GPU field straight inside `MeshPhysicalNodeMaterial` via `runtime.gpu.wgslShader`:**
   Keep the WGSL function parameter list restricted to varyings (`uvCoord`, `worldPos`) and pass `[waveField.nowNode]` in `uses` so `waveState` and `waveState_sampler` are available as WGSL globals:
   ```ts
   const sampleWaveAlbedo = runtime.gpu.wgslShader(
     /* wgsl */ `
     fn eval_wave(uvCoord: vec2f) -> vec3f {
       let h = textureSampleLevel(waveState, waveState_sampler, uvCoord, 0.0).x;
       let foam = smoothstep(0.08, 0.28, abs(h));
       return mix(vec3f(0.05, 0.24, 0.34), vec3f(0.92, 0.96, 0.98), foam);
     }
   `,
     [waveField.nowNode]
   );

   waterMat.colorNode = sampleWaveAlbedo({ uvCoord: uv() });
   ```

---

## 2. Critical WebGPU & Three.js r188 Rules ("Traps at a Glance")

- **WebGPU 16-sampler-per-stage ceiling:** Every texture wrapped with `filter: "linear"` consumes one sampler slot (`name_sampler`), and WebGPU guarantees only `16` samplers per shader stage. Wrap your primary heightfield with `filter: "linear"` and wrap auxiliary fields (foam, sediment, velocity, masks) with `filter: "nearest"`; in WGSL you can still filter those auxiliary textures linearly through the primary sampler: `textureSampleLevel(foamTex, waveState_sampler, uvCoord, 0.0)`.
- **Reserved WGSL identifiers to avoid in `namedTexture` / `wgslShader`:** Never name a texture, attribute, or varying `object`, `render`, `output` (declared by Three.js) or WGSL reserved words (`filter`, `pass`, `patch`, `target`, `set`, `get`, `ref`, `type`, `shared`, `common`, `resource`, `smooth`, `layout`, `active`, `move`, `mod`).
- **Multiple-output WGSL functions require `.toVar()`:** When returning a `runtime.gpu.wgslResultStruct("SurfaceOut", { colour: "vec3", height: "float" })`, always call `.toVar()` on the shader invocation (`const out = shade({ uvCoord: uv() }).toVar()`) before reading `out.get("colour")` and `out.get("height")`, otherwise Three.js evaluates the entire WGSL function twice per pixel!
- **View-space `material.normalNode`:** When perturbing surface normals from a heightfield gradient `(dh/dx, dh/dz)` in world space, always transform the normalized world normal into camera view space via `transformNormalToView(worldN)` before assigning `mat.normalNode`.
- **Keep single GPU submissions short (`< 250 ms`) and pre-warm heavy materials:** Never queue 1,000+ heavy relaxation dispatches in one startup frame (slow laptop GPUs hit the ~2 s Windows TDR driver reset and lose the WebGPU device). Spread initial terrain/sand relaxation across a few frames or reasonable workgroup counts.

---

## 3. Isolated Analytic Verification (`/lab/` Pattern)

When implementing shallow-water waves, shockwaves, or continuum physics, verify your discretization constants (`g`, `dt`, grid spacing `dx`) against closed-form analytic solutions rather than eyeballing ripples alone:

- `runtime.gpu.analyticDamBreak1D(xMeters, tSec, hLeftMeters, gravity)` computes Ritter's exact 1D dry-bed shallow-water dam-break depth $h(x, t)$ and velocity $u(x, t)$ across the rarefaction fan $-c_0 t \le x \le 2 c_0 t$ ($c_0 = \sqrt{g h_L}$), giving an instant numerical sanity check on wave celerity and mass conservation.
