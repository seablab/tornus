/**
 * Zero-Copy Raw-WGSL Compute <-> Three.js r188 TSL Material Bridge (`runtime.gpu`).
 *
 * Adapted from `Zicore/swash` (`lab/three/bridge.ts`, `src/gpu/textures.ts`, `docs/notes/three-cookbook.md`),
 * MIT License — Copyright (c) 2026 Zicore.
 *
 * Key invariants:
 * 1. Raw WebGPU `GPUTexture`s (`r32float`, `rg16float`, `rgba16float`, `rgba8unorm`, depth, arrays) wrap
 *    into Three.js `ExternalTexture`s with zero pixel copies (`wrapRawTexture`).
 * 2. Ping-pong simulation fields (`createPingPongField`) allocate two `ExternalTexture` wrappers once and
 *    swap `uniformTexture.value` each step — 0 shader recompilations and 0 leaked bind groups across frames.
 * 3. Compute kernels (`createComputeKernel`) ALWAYS compile via `device.createComputePipelineAsync(...)`
 *    so Dawn compiles WGSL on worker threads instead of stalling the browser GPU-process compositor thread.
 * 4. Large WGSL surface shaders (`wgslShader`) take varyings as arguments and read named textures / uniform
 *    blocks as globals, sharing one linear sampler across up to 16 nearest-wrapped textures.
 */
import * as THREE from "three";
import { BufferNode, ExternalTexture, type Node, type WebGPURenderer } from "three/webgpu";
import { renderGroup, struct, uniformTexture, wgsl, wgslFn } from "three/tsl";

// Minimal structural WebGPU interfaces so TypeScript builds cleanly without requiring global `@webgpu/types`
export interface RawGpuTextureLike {
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly depthOrArrayLayers: number;
  readonly mipLevelCount: number;
  readonly format: string;
  createView(descriptor?: Record<string, unknown>): unknown;
  destroy(): void;
}

export interface RawGpuBufferLike {
  readonly label: string;
  readonly size: number;
  destroy(): void;
}

export interface RawGpuDeviceLike {
  createTexture(descriptor: Record<string, unknown>): RawGpuTextureLike;
  createBuffer(descriptor: Record<string, unknown>): RawGpuBufferLike;
  createSampler(descriptor?: Record<string, unknown>): unknown;
  createShaderModule(descriptor: { label?: string; code: string }): unknown;
  createComputePipelineAsync(descriptor: Record<string, unknown>): Promise<{
    getBindGroupLayout(index: number): unknown;
  }>;
  createBindGroup(descriptor: Record<string, unknown>): unknown;
  createCommandEncoder(descriptor?: { label?: string }): {
    beginComputePass(descriptor?: { label?: string }): {
      setPipeline(pipeline: unknown): void;
      setBindGroup(index: number, bindGroup: unknown): void;
      dispatchWorkgroups(x: number, y?: number, z?: number): void;
      end(): void;
    };
    finish(): unknown;
  };
  queue: {
    writeBuffer(buffer: RawGpuBufferLike, bufferOffset: number, data: ArrayBufferView): void;
    submit(commandBuffers: unknown[]): void;
    onSubmittedWorkDone(): Promise<void>;
  };
}

export type GpuFieldFormat =
  | "r32float"
  | "rg32float"
  | "rgba32float"
  | "r16float"
  | "rg16float"
  | "rgba16float"
  | "rgba8unorm"
  | "r8unorm";

export interface WrapRawTextureOptions {
  /** Use `"nearest"` on secondary textures so they consume 0 WebGPU sampler slots and share 1 linear sampler in WGSL! */
  filter?: "linear" | "nearest";
  wrap?: "clamp" | "repeat";
  anisotropy?: number;
}

export interface GpuPingPongFieldOptions {
  /** WGSL global identifier exposed to `wgslShader` (`name` for latest state, `${name}Before` for previous step). */
  name: string;
  width: number;
  height?: number;
  layers?: number;
  mips?: number;
  format?: GpuFieldFormat;
  /** Default `"linear"` on primary field; pass `"nearest"` to save sampler slots when sharing another linear sampler. */
  filter?: "linear" | "nearest";
  wrap?: "clamp" | "repeat";
  /** Include `RENDER_ATTACHMENT` usage bit in addition to `TEXTURE_BINDING | STORAGE_BINDING` (default false). */
  renderable?: boolean;
}

export interface GpuPingPongFieldHandle {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly format: GpuFieldFormat;
  readonly a: RawGpuTextureLike;
  readonly b: RawGpuTextureLike;
  /** Raw `GPUTexture` holding the latest completed state (bind as read input in compute). */
  readonly readTexture: RawGpuTextureLike;
  /** Raw `GPUTexture` to write the next simulation step into (`texture_storage_2d<..., write>`). */
  readonly writeTexture: RawGpuTextureLike;
  /** TSL `uniformTexture` node named `opts.name` pointing to `readTexture` (zero-copy, zero recompile on swap). */
  readonly nowNode: Node & { value: THREE.Texture };
  /** TSL `uniformTexture` node named `${opts.name}Before` pointing to the previous frame's texture. */
  readonly beforeNode: Node & { value: THREE.Texture };
  /** Flip `readTexture` <-> `writeTexture` after a compute pass writes into `writeTexture`. */
  swap(): void;
  /** Sync `nowNode.value` and `beforeNode.value` once per rendered frame before `renderer.render()`. */
  follow(stepped?: boolean): void;
  destroy(): void;
}

export type GpuKernelBindingResource =
  | RawGpuTextureLike
  | RawGpuBufferLike
  | { buffer: RawGpuBufferLike; offset?: number; size?: number }
  | { view: unknown };

export interface GpuComputeKernelOptions {
  label: string;
  /** Full WGSL compute module source containing `@compute @workgroup_size(...) fn <entryPoint>(...)`. */
  code: string;
  /** Entry point function name (defaults to first `@compute ... fn <name>` or `"main"`). */
  entryPoint?: string;
}

export interface GpuComputeKernelHandle {
  readonly label: string;
  readonly entryPoint: string;
  readonly bindingNames: ReadonlyArray<{ binding: number; name: string; isStorageTexture: boolean }>;
  /**
   * Encode and immediately submit one compute dispatch in JavaScript call order
   * (matching Three.js `WebGPURenderer`, where each `render()` is also one `queue.submit`).
   */
  dispatch(
    workgroupsX: number,
    workgroupsY: number,
    workgroupsZ: number,
    resources: Record<string, GpuKernelBindingResource>
  ): void;
}

export interface DamBreakSample1D {
  /** Position along channel in meters (`x = 0` is the initial dam gate). */
  x: number;
  /** Exact Ritter dry-bed analytic water depth $h(x, t) \ge 0$ in meters. */
  height: number;
  /** Exact Ritter dry-bed depth-averaged horizontal velocity $u(x, t) \ge 0$ in m/s. */
  velocity: number;
}

export interface TornusGpuBridge {
  /** Access Three.js's underlying WebGPU `GPUDevice` once `runtime.graphics.isReady()` is true (`null` before init). */
  getDevice(): RawGpuDeviceLike | null;
  /** Wrap any raw `GPUTexture` into a Three.js `ExternalTexture` without copying pixels. */
  wrapRawTexture(gpuTexture: RawGpuTextureLike, opts?: WrapRawTextureOptions): THREE.Texture;
  /** Extract the underlying raw `GPUTexture` owned by a rendered Three.js `Texture` / `RenderTarget`. */
  unwrapThreeTexture(texture: THREE.Texture): RawGpuTextureLike | null;
  /** Allocate a GPU storage/sampled ping-pong texture pair wired directly to named TSL `uniformTexture` globals. */
  createPingPongField(opts: GpuPingPongFieldOptions): GpuPingPongFieldHandle;
  /** Allocate and write a raw uniform or storage `GPUBuffer` for compute kernels. */
  createBuffer(label: string, dataOrByteLength: ArrayBufferView | number, usage?: "uniform" | "storage"): RawGpuBufferLike;
  /** Write typed-array data into a raw `GPUBuffer` (`device.queue.writeBuffer`). */
  writeBuffer(buffer: RawGpuBufferLike, data: ArrayBufferView, byteOffset?: number): void;
  /** Compile a WGSL compute kernel asynchronously (`createComputePipelineAsync`) with automatic `@group(0)` name binding. */
  createComputeKernel(opts: GpuComputeKernelOptions): Promise<GpuComputeKernelHandle>;
  /** Deduplicated plain-WGSL library node (`structs`, constants, helper functions emitted once per material). */
  wgslLibrary(code: string): Node;
  /** Turn a WGSL function (`fn name(...) -> ...`) into a TSL callable node that can read `uses` globals by name. */
  wgslShader(
    code: string,
    uses?: ReadonlyArray<Node | Node[]>
  ): (args?: Record<string, unknown>) => Node & { toVar(): Node; get(member: string): Node };
  /** Bind a Three.js `Texture` to a fixed WGSL global identifier (`name` + `name_sampler` when linear). */
  namedTexture(name: string, texture: THREE.Texture): Node & { value: THREE.Texture };
  /** Bind a `Float32Array`-backed WGSL `struct` as a named uniform buffer (`name.value[0].field` in WGSL). */
  namedUniformBlock(name: string, structName: string, wgslStructDecl: string, data: Float32Array): Node[];
  /** Declare a named WGSL return `struct` so `wgslShader` can return multiple outputs (`colour`, `normal`, `motion`). */
  wgslResultStruct(name: string, members: Record<string, string>): Node;
  /**
   * Exact 1D Ritter (1892) ideal dry-bed shallow-water dam-break analytic solution for `/lab/` verification
   * of GPU shallow-water / flood / shockwave compute kernels against closed-form continuum mechanics.
   */
  analyticDamBreak1D(xMeters: number, tSec: number, hLeftMeters: number, gravity?: number): DamBreakSample1D;
}

const GPU_TEXTURE_USAGE = {
  COPY_SRC: 0x01,
  COPY_DST: 0x02,
  TEXTURE_BINDING: 0x04,
  STORAGE_BINDING: 0x08,
  RENDER_ATTACHMENT: 0x10,
} as const;

const GPU_BUFFER_USAGE = {
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
} as const;

const THREE_FORMAT_TYPE: Record<GpuFieldFormat, [number, THREE.TextureDataType]> = {
  r32float: [THREE.RedFormat, THREE.FloatType],
  rg32float: [THREE.RGFormat, THREE.FloatType],
  rgba32float: [THREE.RGBAFormat, THREE.FloatType],
  r16float: [THREE.RedFormat, THREE.HalfFloatType],
  rg16float: [THREE.RGFormat, THREE.HalfFloatType],
  rgba16float: [THREE.RGBAFormat, THREE.HalfFloatType],
  rgba8unorm: [THREE.RGBAFormat, THREE.UnsignedByteType],
  r8unorm: [THREE.RedFormat, THREE.UnsignedByteType],
};

/**
 * Parse `@group(0) @binding(N) var... name : type` declarations from WGSL compute source
 * so callers bind resources cleanly by variable name.
 */
export function parseWgslGroup0Bindings(
  code: string
): Array<{ binding: number; name: string; isStorageTexture: boolean }> {
  // Strip single-line and block comments so commented-out bindings are never matched
  const stripped = code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const re = /@group\(\s*0\s*\)\s*@binding\(\s*(\d+)\s*\)\s*var(?:\s*<[^>]+>)?\s+([A-Za-z_]\w*)\s*:\s*([^;]+);/g;
  const out: Array<{ binding: number; name: string; isStorageTexture: boolean }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    const binding = Number(m[1]);
    const name = m[2]!;
    const typeDecl = m[3]!.trim();
    out.push({
      binding,
      name,
      isStorageTexture: typeDecl.startsWith("texture_storage_"),
    });
  }
  out.sort((a, b) => a.binding - b.binding);
  return out;
}

/**
 * Exact 1D Ritter (1892) dry-bed shallow-water dam-break solution on $x \in (-\infty, \infty)$:
 * Initial state at $t = 0$: still water of depth $h_L > 0$ for $x \le 0$, dry bed ($h = 0$) for $x > 0$.
 * Rarefaction fan spans $-c_0 t \le x \le 2 c_0 t$ where $c_0 = \sqrt{g h_L}$:
 *   - Upstream ($x \le -c_0 t$): $h = h_L$, $u = 0$
 *   - Fan ($-c_0 t < x < 2 c_0 t$): $h = \frac{1}{9g}(2 c_0 - x/t)^2$, $u = \frac{2}{3}(c_0 + x/t)$
 *   - Dry front ($x \ge 2 c_0 t$): $h = 0$, $u = 0$
 */
export function analyticDamBreak1D(
  xMeters: number,
  tSec: number,
  hLeftMeters: number,
  gravity = 9.81
): DamBreakSample1D {
  const hL = Math.max(0, hLeftMeters);
  const g = Math.max(1e-6, gravity);
  if (hL === 0) return { x: xMeters, height: 0, velocity: 0 };
  if (tSec <= 1e-7) {
    return { x: xMeters, height: xMeters <= 0 ? hL : 0, velocity: 0 };
  }
  const c0 = Math.sqrt(g * hL);
  const xi = xMeters / tSec;
  if (xi <= -c0) {
    return { x: xMeters, height: hL, velocity: 0 };
  }
  if (xi >= 2 * c0) {
    return { x: xMeters, height: 0, velocity: 0 };
  }
  const c = (2 * c0 - xi) / 3;
  const height = (c * c) / g;
  const velocity = (2 / 3) * (c0 + xi);
  return { x: xMeters, height, velocity };
}

export function wrapRawGpuTexture(gpuTexture: RawGpuTextureLike, opts: WrapRawTextureOptions = {}): THREE.Texture {
  const ext = new ExternalTexture(gpuTexture as never) as unknown as THREE.Texture;
  const ft = THREE_FORMAT_TYPE[gpuTexture.format as GpuFieldFormat];
  if (ft) {
    ext.format = ft[0] as THREE.PixelFormat;
    ext.type = ft[1];
  }
  const isDepth = gpuTexture.format.startsWith("depth");
  if (isDepth) {
    Object.assign(ext, { isDepthTexture: true, compareFunction: null });
  }
  if ((gpuTexture.depthOrArrayLayers ?? 1) > 1) {
    Object.assign(ext, { isArrayTexture: true });
  }
  const useLinear = !isDepth && (opts.filter ?? "linear") === "linear";
  ext.magFilter = useLinear ? THREE.LinearFilter : THREE.NearestFilter;
  ext.minFilter = useLinear
    ? (gpuTexture.mipLevelCount ?? 1) > 1
      ? THREE.LinearMipmapLinearFilter
      : THREE.LinearFilter
    : THREE.NearestFilter;
  const wrapMode = opts.wrap === "repeat" ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  ext.wrapS = wrapMode;
  ext.wrapT = wrapMode;
  if (opts.anisotropy && opts.anisotropy > 1) {
    ext.anisotropy = opts.anisotropy;
  }
  ext.generateMipmaps = false;
  ext.flipY = false;
  ext.name = gpuTexture.label || "raw_gpu_texture";
  (ext as unknown as { image: { width: number; height: number } }).image = {
    width: gpuTexture.width,
    height: gpuTexture.height,
  };
  ext.needsUpdate = true;
  return ext;
}

function toBindGroupEntryResource(res: GpuKernelBindingResource): unknown {
  if (res && typeof res === "object") {
    if ("createView" in res && typeof res.createView === "function") {
      return res.createView();
    }
    if ("view" in res && res.view) {
      return res.view;
    }
    if ("buffer" in res && res.buffer) {
      return res;
    }
    if ("size" in res && "destroy" in res) {
      return { buffer: res };
    }
  }
  throw new Error("Invalid WebGPU compute kernel binding resource");
}

export function createTornusGpuBridge(renderer: WebGPURenderer): TornusGpuBridge {
  const wgslLibCache = new Map<string, Node>();

  function getDevice(): RawGpuDeviceLike | null {
    const backend = (renderer as unknown as { backend?: { device?: RawGpuDeviceLike | null } }).backend;
    return backend?.device ?? null;
  }

  function requireDevice(): RawGpuDeviceLike {
    const dev = getDevice();
    if (!dev) {
      throw new Error("WebGPU device is not initialized yet — await runtime.graphics.whenReady() first.");
    }
    return dev;
  }

  function wgslLibrary(code: string): Node {
    let cached = wgslLibCache.get(code);
    if (!cached) {
      cached = wgsl(code) as unknown as Node;
      wgslLibCache.set(code, cached);
    }
    return cached;
  }

  function namedTexture(name: string, texture: THREE.Texture): Node & { value: THREE.Texture } {
    return (uniformTexture(texture) as unknown as { setName(n: string): Node & { value: THREE.Texture } }).setName(
      name
    );
  }

  return {
    getDevice,
    wrapRawTexture: wrapRawGpuTexture,
    unwrapThreeTexture(texture: THREE.Texture): RawGpuTextureLike | null {
      const backend = (renderer as unknown as {
        backend?: { get?: (t: THREE.Texture) => { texture?: RawGpuTextureLike } | undefined };
      }).backend;
      return backend?.get?.(texture)?.texture ?? null;
    },
    createPingPongField(opts: GpuPingPongFieldOptions): GpuPingPongFieldHandle {
      const device = requireDevice();
      const width = Math.max(1, Math.floor(opts.width));
      const height = Math.max(1, Math.floor(opts.height ?? opts.width));
      const layers = Math.max(1, Math.floor(opts.layers ?? 1));
      const mips = Math.max(1, Math.floor(opts.mips ?? 1));
      const format: GpuFieldFormat = opts.format ?? "rgba16float";

      let usage =
        GPU_TEXTURE_USAGE.TEXTURE_BINDING |
        GPU_TEXTURE_USAGE.STORAGE_BINDING |
        GPU_TEXTURE_USAGE.COPY_SRC |
        GPU_TEXTURE_USAGE.COPY_DST;
      if (opts.renderable) {
        usage |= GPU_TEXTURE_USAGE.RENDER_ATTACHMENT;
      }

      const a = device.createTexture({
        label: `${opts.name}.a`,
        size: [width, height, layers],
        format,
        mipLevelCount: mips,
        usage,
      });
      const b = device.createTexture({
        label: `${opts.name}.b`,
        size: [width, height, layers],
        format,
        mipLevelCount: mips,
        usage,
      });

      const sides: [THREE.Texture, THREE.Texture] = [
        wrapRawGpuTexture(a, { filter: opts.filter ?? "linear", wrap: opts.wrap ?? "clamp" }),
        wrapRawGpuTexture(b, { filter: opts.filter ?? "linear", wrap: opts.wrap ?? "clamp" }),
      ];

      const nowNode = namedTexture(opts.name, sides[0]);
      const beforeNode = namedTexture(`${opts.name}Before`, sides[1]);
      let flipped = false;
      let destroyed = false;

      return {
        name: opts.name,
        width,
        height,
        format,
        a,
        b,
        get readTexture() {
          return flipped ? b : a;
        },
        get writeTexture() {
          return flipped ? a : b;
        },
        nowNode,
        beforeNode,
        swap() {
          flipped = !flipped;
        },
        follow(stepped = true) {
          const readIdx = flipped ? 1 : 0;
          nowNode.value = sides[readIdx];
          beforeNode.value = sides[stepped ? 1 - readIdx : readIdx];
        },
        destroy() {
          if (destroyed) return;
          destroyed = true;
          sides[0].dispose();
          sides[1].dispose();
          a.destroy();
          b.destroy();
        },
      };
    },
    createBuffer(label: string, dataOrByteLength: ArrayBufferView | number, kind: "uniform" | "storage" = "uniform") {
      const device = requireDevice();
      const rawByteLen = typeof dataOrByteLength === "number" ? dataOrByteLength : dataOrByteLength.byteLength;
      // Align uniform/storage buffers cleanly to 16 bytes
      const alignedSize = Math.max(16, Math.ceil(rawByteLen / 16) * 16);
      const usage =
        (kind === "storage" ? GPU_BUFFER_USAGE.STORAGE : GPU_BUFFER_USAGE.UNIFORM) |
        GPU_BUFFER_USAGE.COPY_DST |
        GPU_BUFFER_USAGE.COPY_SRC;
      const buf = device.createBuffer({ label, size: alignedSize, usage });
      if (typeof dataOrByteLength !== "number") {
        device.queue.writeBuffer(buf, 0, dataOrByteLength);
      }
      return buf;
    },
    writeBuffer(buffer: RawGpuBufferLike, data: ArrayBufferView, byteOffset = 0) {
      const device = requireDevice();
      device.queue.writeBuffer(buffer, byteOffset, data);
    },
    async createComputeKernel(opts: GpuComputeKernelOptions): Promise<GpuComputeKernelHandle> {
      const device = requireDevice();
      const entryMatch = /@compute\b[\s\S]*?\bfn\s+([A-Za-z_]\w*)/.exec(opts.code);
      const entryPoint = opts.entryPoint ?? entryMatch?.[1] ?? "main";
      const bindingNames = parseWgslGroup0Bindings(opts.code);
      const module = device.createShaderModule({ label: opts.label, code: opts.code });
      // Asynchronous compilation keeps Dawn's GPU-process compositor thread responsive
      const pipeline = await device.createComputePipelineAsync({
        label: opts.label,
        layout: "auto",
        compute: { module, entryPoint },
      });

      return {
        label: opts.label,
        entryPoint,
        bindingNames,
        dispatch(wx: number, wy = 1, wz = 1, resources: Record<string, GpuKernelBindingResource> = {}) {
          const enc = device.createCommandEncoder({ label: `${opts.label}:dispatch` });
          const pass = enc.beginComputePass({ label: opts.label });
          pass.setPipeline(pipeline);
          if (bindingNames.length > 0) {
            const entries = bindingNames.map((b) => {
              const res = resources[b.name];
              if (!res) {
                throw new Error(`Compute kernel "${opts.label}" missing binding "${b.name}" (@binding(${b.binding}))`);
              }
              return { binding: b.binding, resource: toBindGroupEntryResource(res) };
            });
            const bindGroup = device.createBindGroup({
              label: `${opts.label}:bg0`,
              layout: pipeline.getBindGroupLayout(0),
              entries,
            });
            pass.setBindGroup(0, bindGroup);
          }
          pass.dispatchWorkgroups(Math.max(1, Math.floor(wx)), Math.max(1, Math.floor(wy)), Math.max(1, Math.floor(wz)));
          pass.end();
          device.queue.submit([enc.finish()]);
        },
      };
    },
    wgslLibrary,
    wgslShader(code: string, uses: ReadonlyArray<Node | Node[]> = []) {
      const flatUses = uses.flat();
      return wgslFn(code, flatUses as never) as unknown as (
        args?: Record<string, unknown>
      ) => Node & { toVar(): Node; get(member: string): Node };
    },
    namedTexture,
    namedUniformBlock(name: string, structName: string, wgslStructDecl: string, data: Float32Array): Node[] {
      const lib = wgslLibrary(wgslStructDecl);
      const bufNode = (new BufferNode(data, structName as never, 1) as unknown as {
        setName(n: string): { setGroup(g: unknown): Node };
      })
        .setName(name)
        .setGroup(renderGroup);
      return [lib, bufNode];
    },
    wgslResultStruct(name: string, members: Record<string, string>): Node {
      return struct(members as never, name) as unknown as Node;
    },
    analyticDamBreak1D,
  };
}
