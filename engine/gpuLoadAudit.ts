/**
 * Headless Real-GPU WebGPU VRAM, Pipeline-Compilation, and TDR-Submit Telemetry Auditor.
 *
 * Adapted from `Zicore/swash` (`tools/gpu-load.js` and `docs/notes/gpu-load.md`),
 * MIT License — Copyright (c) 2026 Zicore.
 *
 * Inject `GPU_LOAD_INIT_SCRIPT` via CDP `Page.addScriptToEvaluateOnNewDocument` before navigating
 * so every `createBuffer`, `createTexture`, `createShaderModule`, `create*Pipeline*`, `queue.submit`,
 * `uncapturederror`, and `device.lost` event is measured from frame 0.
 */

export interface GpuLargeAllocation {
  kind: string;
  label: string;
  mb: number;
}

export interface GpuLoadTelemetryReport {
  adapterRequestedAtMs: number | null;
  aliveBytes: number;
  peakBytes: number;
  aliveMb: number;
  peakMb: number;
  buffers: number;
  textures: number;
  shaderModules: number;
  wgslBytes: number;
  wgslKb: number;
  syncPipelines: number;
  asyncPipelines: number;
  submits: number;
  longestSubmitMs: number;
  longestSubmitFrom: string;
  largeAllocations: GpuLargeAllocation[];
  deviceLost: boolean;
  deviceLostReason: string | null;
  uncapturedErrors: string[];
}

export interface GpuLoadHealthBudgets {
  /** Maximum peak GPU buffer + texture memory in MiB before flagging runaway VRAM risk (default 1400 MiB). */
  maxPeakVramMb?: number;
  /**
   * Maximum single `queue.submit` -> `onSubmittedWorkDone` GPU wall duration in ms before flagging
   * Windows TDR (~2000 ms) / Dawn GPU-process watchdog risk (default 1500 ms).
   */
  maxSingleSubmitMs?: number;
  /** Require non-zero intercepted textures, shaders & pipelines so a broken hook never silently passes (default true). */
  requireNonEmptyCapture?: boolean;
}

const FORMAT_TEXEL_BYTES: Record<string, number> = {
  r8unorm: 1,
  r8snorm: 1,
  r8uint: 1,
  r8sint: 1,
  stencil8: 1,
  rg8unorm: 2,
  rg8snorm: 2,
  rg8uint: 2,
  rg8sint: 2,
  r16float: 2,
  r16uint: 2,
  r16sint: 2,
  r16unorm: 2,
  depth16unorm: 2,
  rgba8unorm: 4,
  "rgba8unorm-srgb": 4,
  bgra8unorm: 4,
  "bgra8unorm-srgb": 4,
  rgba8snorm: 4,
  rgba8uint: 4,
  rgba8sint: 4,
  rg16float: 4,
  rg16uint: 4,
  rg16sint: 4,
  r32float: 4,
  r32uint: 4,
  r32sint: 4,
  rg11b10ufloat: 4,
  rgb10a2unorm: 4,
  rgb9e5ufloat: 4,
  depth24plus: 4,
  "depth24plus-stencil8": 4,
  depth32float: 4,
  rg32float: 8,
  rg32uint: 8,
  rg32sint: 8,
  rgba16float: 8,
  rgba16uint: 8,
  rgba16sint: 8,
  rgba16unorm: 8,
  "depth32float-stencil8": 8,
  rgba32float: 16,
  rgba32uint: 16,
  rgba32sint: 16,
};

export function texelBytesForGpuFormat(format: string): number {
  const exact = FORMAT_TEXEL_BYTES[format];
  if (exact !== undefined) return exact;
  if (/^(bc[1-7]|etc2|eac|astc)/.test(format)) {
    // 4x4 block formats: 8 bytes/block (0.5 B/px) for BC1/BC4/ETC2-RGB8/EAC-R11, 16 bytes/block (1.0 B/px) for BC2/3/5/6/7 & ASTC 4x4
    return /^(bc[14]|etc2-rgb8|eac-r11)/.test(format) ? 0.5 : 1;
  }
  return 4;
}

export function computeGpuTextureBytes(desc: {
  size: readonly number[] | { width: number; height?: number; depthOrArrayLayers?: number };
  format: string;
  mipLevelCount?: number;
  sampleCount?: number;
  dimension?: "1d" | "2d" | "3d";
}): number {
  const s = desc.size;
  const [w, h, l] = Array.isArray(s)
    ? [s[0] ?? 1, s[1] ?? 1, s[2] ?? 1]
    : [
        (s as { width: number }).width ?? 1,
        (s as { height?: number }).height ?? 1,
        (s as { depthOrArrayLayers?: number }).depthOrArrayLayers ?? 1,
      ];
  const mips = Math.max(1, desc.mipLevelCount ?? 1);
  const bpp = texelBytesForGpuFormat(desc.format);
  let bytes = 0;
  for (let m = 0; m < mips; m++) {
    const mw = Math.max(1, w >> m);
    const mh = Math.max(1, h >> m);
    const ml = desc.dimension === "3d" ? Math.max(1, l >> m) : Math.max(1, l);
    bytes += mw * mh * ml * bpp;
  }
  return Math.ceil(bytes * Math.max(1, desc.sampleCount ?? 1));
}

export function evaluateGpuLoadHealth(
  report: GpuLoadTelemetryReport,
  budgets?: GpuLoadHealthBudgets
): { ok: boolean; reasons: string[] } {
  const maxPeakVramMb = budgets?.maxPeakVramMb ?? 1400;
  const maxSingleSubmitMs = budgets?.maxSingleSubmitMs ?? 1500;
  const requireNonEmpty = budgets?.requireNonEmptyCapture ?? true;
  const reasons: string[] = [];

  if (requireNonEmpty) {
    if (report.textures <= 0 || report.shaderModules <= 0 || report.syncPipelines + report.asyncPipelines <= 0) {
      reasons.push(
        `GPU telemetry captured zero WebGPU resources/pipelines (textures=${report.textures}, modules=${report.shaderModules}, pipelines=${
          report.syncPipelines + report.asyncPipelines
        }) — hook missed device initialization`
      );
    }
  }

  if (report.deviceLost) {
    reasons.push(`WebGPU device lost during session (reason=${report.deviceLostReason ?? "unknown"})`);
  }

  if (report.uncapturedErrors.length > 0) {
    reasons.push(`WebGPU uncaptured device error(s): ${report.uncapturedErrors.slice(0, 3).join(" | ")}`);
  }

  if (report.peakMb > maxPeakVramMb) {
    reasons.push(
      `Peak WebGPU buffer+texture memory ${report.peakMb.toFixed(1)} MiB exceeded budget ${maxPeakVramMb} MiB`
    );
  }

  if (report.longestSubmitMs > maxSingleSubmitMs) {
    reasons.push(
      `Single GPU submission took ${report.longestSubmitMs.toFixed(1)} ms (> ${maxSingleSubmitMs} ms Windows TDR risk) at ${
        report.longestSubmitFrom || "unknown"
      }`
    );
  }

  return { ok: reasons.length === 0, reasons };
}

/**
 * Browser-side pre-navigation init script (`Page.addScriptToEvaluateOnNewDocument`) recording
 * live/peak WebGPU memory, sync vs. async pipeline compiles, and `queue.submit` durations.
 */
export const GPU_LOAD_INIT_SCRIPT = `(() => {
  if (typeof navigator === 'undefined' || !('gpu' in navigator) || window.__TORNUS_GPU_LOAD__) return;
  const BYTES = ${JSON.stringify(FORMAT_TEXEL_BYTES)};
  const texelBytes = (fmt) => BYTES[fmt] ?? (/^(bc[1-7]|etc2|eac|astc)/.test(fmt) ? (/^(bc[14]|etc2-rgb8|eac-r11)/.test(fmt) ? 0.5 : 1) : 4);
  const sizeOf = (d) => {
    const s = d && d.size ? d.size : [1, 1, 1];
    const [w, h, l] = Array.isArray(s) ? [s[0] ?? 1, s[1] ?? 1, s[2] ?? 1] : [s.width ?? 1, s.height ?? 1, s.depthOrArrayLayers ?? 1];
    let bytes = 0;
    const mips = Math.max(1, (d && d.mipLevelCount) || 1);
    for (let m = 0; m < mips; m++) {
      const mw = Math.max(1, w >> m), mh = Math.max(1, h >> m);
      const ml = (d && d.dimension === '3d') ? Math.max(1, l >> m) : Math.max(1, l);
      bytes += mw * mh * ml * texelBytes((d && d.format) || 'rgba8unorm');
    }
    return Math.ceil(bytes * Math.max(1, (d && d.sampleCount) || 1));
  };
  const caller = () => {
    const lines = (new Error().stack || '').split('\\n').slice(3);
    const own = lines.find((l) => /\\/(world|src|engine)\\//.test(l) && !/three/.test(l)) || lines[0] || '';
    return own.replace(/^\\s*at\\s*/, '').replace(/https?:\\/\\/[^/]+\\//, '').replace(/\\?[^:]*/, '').slice(0, 120);
  };
  const st = {
    adapterAt: null,
    aliveBytes: 0,
    peakBytes: 0,
    buffers: 0,
    textures: 0,
    shaderModules: 0,
    wgslBytes: 0,
    syncPipelines: 0,
    asyncPipelines: 0,
    submits: 0,
    longestSubmitMs: 0,
    longestSubmitFrom: '',
    lastSubmitDoneAt: 0,
    largeAllocations: [],
    deviceLost: false,
    deviceLostReason: null,
    uncapturedErrors: [],
  };
  const track = (obj, bytes, label, kind) => {
    const b = Math.max(0, Number(bytes) || 0);
    st.aliveBytes += b;
    if (st.aliveBytes > st.peakBytes) st.peakBytes = st.aliveBytes;
    if (b >= 8 * 1024 * 1024 && st.largeAllocations.length < 32) {
      st.largeAllocations.push({ kind, label: String(label || ''), mb: +(b / (1024 * 1024)).toFixed(2) });
    }
    if (obj && typeof obj.destroy === 'function') {
      let freed = false;
      const origDestroy = obj.destroy.bind(obj);
      obj.destroy = () => {
        if (!freed) {
          freed = true;
          st.aliveBytes = Math.max(0, st.aliveBytes - b);
        }
        return origDestroy();
      };
    }
    return obj;
  };
  if (typeof GPU !== 'undefined' && GPU.prototype && GPU.prototype.requestAdapter) {
    const origReqAdapter = GPU.prototype.requestAdapter;
    GPU.prototype.requestAdapter = async function (opts) {
      if (st.adapterAt === null) st.adapterAt = +performance.now().toFixed(1);
      const adapter = await origReqAdapter.call(this, opts);
      if (adapter && typeof adapter.requestDevice === 'function' && !adapter.__tornusHooked) {
        adapter.__tornusHooked = true;
        const origReqDevice = adapter.requestDevice.bind(adapter);
        adapter.requestDevice = async (desc) => {
          const dev = await origReqDevice(desc);
          if (dev) {
            if (typeof dev.addEventListener === 'function') {
              dev.addEventListener('uncapturederror', (e) => {
                const msg = e && e.error && e.error.message ? String(e.error.message) : 'unknown uncaptured WebGPU error';
                if (st.uncapturedErrors.length < 16) st.uncapturedErrors.push(msg);
              });
            }
            if (dev.lost && typeof dev.lost.then === 'function') {
              dev.lost.then((info) => {
                const reason = String((info && info.reason) || 'unknown');
                if (reason !== 'destroyed') {
                  st.deviceLost = true;
                  st.deviceLostReason = reason;
                }
              }).catch(() => {});
            }
          }
          return dev;
        };
      }
      return adapter;
    };
  }
  if (typeof GPUDevice !== 'undefined' && GPUDevice.prototype) {
    const D = GPUDevice.prototype;
    const origCreateBuffer = D.createBuffer;
    D.createBuffer = function (d) {
      st.buffers++;
      return track(origCreateBuffer.call(this, d), d && d.size, (d && d.label) || caller(), 'buffer');
    };
    const origCreateTexture = D.createTexture;
    D.createTexture = function (d) {
      st.textures++;
      return track(origCreateTexture.call(this, d), sizeOf(d), (d && d.label) || caller(), 'texture:' + ((d && d.format) || 'unknown'));
    };
    const origCreateShader = D.createShaderModule;
    D.createShaderModule = function (d) {
      st.shaderModules++;
      st.wgslBytes += (d && d.code ? String(d.code).length : 0);
      return origCreateShader.call(this, d);
    };
    for (const fnName of ['createComputePipeline', 'createRenderPipeline', 'createComputePipelineAsync', 'createRenderPipelineAsync']) {
      if (typeof D[fnName] === 'function') {
        const orig = D[fnName];
        const isAsync = fnName.endsWith('Async');
        D[fnName] = function (d) {
          if (isAsync) st.asyncPipelines++; else st.syncPipelines++;
          return orig.call(this, d);
        };
      }
    }
  }
  if (typeof GPUQueue !== 'undefined' && GPUQueue.prototype && typeof GPUQueue.prototype.submit === 'function') {
    const origSubmit = GPUQueue.prototype.submit;
    GPUQueue.prototype.submit = function (cmdBuffers) {
      st.submits++;
      const at = performance.now();
      const from = caller();
      const res = origSubmit.call(this, cmdBuffers);
      if (typeof this.onSubmittedWorkDone === 'function') {
        this.onSubmittedWorkDone().then(() => {
          const now = performance.now();
          const dur = +(now - Math.max(at, st.lastSubmitDoneAt)).toFixed(2);
          st.lastSubmitDoneAt = now;
          if (dur > st.longestSubmitMs) {
            st.longestSubmitMs = dur;
            st.longestSubmitFrom = from;
          }
        }).catch(() => {});
      }
      return res;
    };
  }
  window.__TORNUS_GPU_LOAD__ = {
    report() {
      return {
        adapterRequestedAtMs: st.adapterAt,
        aliveBytes: st.aliveBytes,
        peakBytes: st.peakBytes,
        aliveMb: +(st.aliveBytes / (1024 * 1024)).toFixed(2),
        peakMb: +(st.peakBytes / (1024 * 1024)).toFixed(2),
        buffers: st.buffers,
        textures: st.textures,
        shaderModules: st.shaderModules,
        wgslBytes: st.wgslBytes,
        wgslKb: +(st.wgslBytes / 1024).toFixed(1),
        syncPipelines: st.syncPipelines,
        asyncPipelines: st.asyncPipelines,
        submits: st.submits,
        longestSubmitMs: st.longestSubmitMs,
        longestSubmitFrom: st.longestSubmitFrom,
        largeAllocations: st.largeAllocations.slice(),
        deviceLost: st.deviceLost,
        deviceLostReason: st.deviceLostReason,
        uncapturedErrors: st.uncapturedErrors.slice(),
      };
    }
  };
})();`;
