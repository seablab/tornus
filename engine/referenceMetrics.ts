import zlib from "node:zlib";

export interface ReferenceDeltaMetrics {
  width: number;
  height: number;
  /** Mean absolute perceptual sRGB channel delta in `[0, 1]`. */
  mae: number;
  /** Root-mean-square perceptual sRGB channel delta in `[0, 1]`. */
  rmse: number;
  /** 95th-percentile per-pixel RGB absolute error in `[0, 1]`. */
  p95: number;
  /** Peak signal-to-noise ratio in dB (`-20 * log10(rmse)`), capped at `99.0` for identical frames. */
  psnrDb: number;
  /** Windowed 8x8 luminance Structural Similarity Index (`[-1, 1]`, `1.0` = identical). */
  ssim: number;
  meanCandidateLuminance: number;
  meanReferenceLuminance: number;
}

export interface ReferenceGateVerdict {
  ok: boolean;
  reasons: string[];
}

/**
 * Compute verifiable perceptual delta metrics between a fast real-time candidate RGBA8 frame
 * and a converged unbiased path-traced reference RGBA8 frame of identical dimensions.
 */
export function computeReferenceDelta(
  candidateRgba: Uint8Array | Uint8ClampedArray,
  referenceRgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): ReferenceDeltaMetrics {
  const totalPixels = width * height;
  if (totalPixels <= 0) {
    throw new Error(`Invalid image dimensions ${width}x${height}`);
  }
  if (candidateRgba.length < totalPixels * 4 || referenceRgba.length < totalPixels * 4) {
    throw new Error(
      `RGBA buffer length mismatch for ${width}x${height}: got ${candidateRgba.length} and ${referenceRgba.length}`
    );
  }

  const pixelErrors = new Float32Array(totalPixels);
  const candLum = new Float32Array(totalPixels);
  const refLum = new Float32Array(totalPixels);

  let sumAbs = 0;
  let sumSq = 0;
  let sumCandL = 0;
  let sumRefL = 0;

  for (let p = 0; p < totalPixels; p++) {
    const idx = p * 4;
    const cr = candidateRgba[idx]! / 255;
    const cg = candidateRgba[idx + 1]! / 255;
    const cb = candidateRgba[idx + 2]! / 255;

    const rr = referenceRgba[idx]! / 255;
    const rg = referenceRgba[idx + 1]! / 255;
    const rb = referenceRgba[idx + 2]! / 255;

    const dr = Math.abs(cr - rr);
    const dg = Math.abs(cg - rg);
    const db = Math.abs(cb - rb);

    const pixMae = (dr + dg + db) / 3;
    pixelErrors[p] = pixMae;
    sumAbs += dr + dg + db;
    sumSq += dr * dr + dg * dg + db * db;

    const cl = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
    const rl = 0.2126 * rr + 0.7152 * rg + 0.0722 * rb;
    candLum[p] = cl;
    refLum[p] = rl;
    sumCandL += cl;
    sumRefL += rl;
  }

  const mae = sumAbs / (totalPixels * 3);
  const rmse = Math.sqrt(sumSq / (totalPixels * 3));
  const psnrDb = rmse <= 1e-6 ? 99.0 : Math.min(99.0, -20 * Math.log10(rmse));

  const sortedErrors = Float32Array.from(pixelErrors).sort();
  const p95 = sortedErrors[Math.min(totalPixels - 1, Math.floor(totalPixels * 0.95))] ?? 0;

  // Non-overlapping / stride-4 8x8 windowed luminance SSIM (Wang et al. 2004, C1=0.01^2, C2=0.03^2)
  const C1 = 0.0001;
  const C2 = 0.0009;
  const win = Math.min(8, width, height);
  const stride = Math.max(1, Math.floor(win / 2));
  let ssimSum = 0;
  let ssimCount = 0;

  for (let y0 = 0; y0 <= height - win; y0 += stride) {
    for (let x0 = 0; x0 <= width - win; x0 += stride) {
      let mx = 0;
      let my = 0;
      const n = win * win;
      for (let dy = 0; dy < win; dy++) {
        const row = (y0 + dy) * width + x0;
        for (let dx = 0; dx < win; dx++) {
          mx += candLum[row + dx]!;
          my += refLum[row + dx]!;
        }
      }
      mx /= n;
      my /= n;

      let vx = 0;
      let vy = 0;
      let cov = 0;
      for (let dy = 0; dy < win; dy++) {
        const row = (y0 + dy) * width + x0;
        for (let dx = 0; dx < win; dx++) {
          const ax = candLum[row + dx]! - mx;
          const ay = refLum[row + dx]! - my;
          vx += ax * ax;
          vy += ay * ay;
          cov += ax * ay;
        }
      }
      const denomN = Math.max(1, n - 1);
      vx /= denomN;
      vy /= denomN;
      cov /= denomN;

      const num = (2 * mx * my + C1) * (2 * cov + C2);
      const den = (mx * mx + my * my + C1) * (vx + vy + C2);
      ssimSum += den > 0 ? num / den : 1;
      ssimCount++;
    }
  }

  const ssim = ssimCount > 0 ? ssimSum / ssimCount : 1.0;

  return {
    width,
    height,
    mae: Number(mae.toFixed(5)),
    rmse: Number(rmse.toFixed(5)),
    p95: Number(p95.toFixed(5)),
    psnrDb: Number(psnrDb.toFixed(2)),
    ssim: Number(ssim.toFixed(5)),
    meanCandidateLuminance: Number(((sumCandL / totalPixels) * 255).toFixed(2)),
    meanReferenceLuminance: Number(((sumRefL / totalPixels) * 255).toFixed(2)),
  };
}

export function evaluateReferenceAlignment(
  metrics: ReferenceDeltaMetrics,
  opts?: { maxRmse?: number; minSsim?: number; minReferenceLuminance?: number; maxReferenceLuminance?: number }
): ReferenceGateVerdict {
  const maxRmse = opts?.maxRmse ?? 0.34;
  const minSsim = opts?.minSsim ?? 0.32;
  const minRefLum = opts?.minReferenceLuminance ?? 10;
  const maxRefLum = opts?.maxReferenceLuminance ?? 245;
  const reasons: string[] = [];

  if (metrics.meanReferenceLuminance < minRefLum) {
    reasons.push(
      `reference frame too dark / unconverged (meanReferenceLuminance=${metrics.meanReferenceLuminance} < ${minRefLum})`
    );
  }
  if (metrics.meanReferenceLuminance > maxRefLum) {
    reasons.push(
      `reference frame blown out (meanReferenceLuminance=${metrics.meanReferenceLuminance} > ${maxRefLum})`
    );
  }
  if (metrics.meanCandidateLuminance < 8 || metrics.meanCandidateLuminance > 246) {
    reasons.push(`candidate real-time frame invalid luminance (${metrics.meanCandidateLuminance})`);
  }
  if (metrics.rmse > maxRmse) {
    reasons.push(`real-time vs reference RMSE too high (${metrics.rmse} > ${maxRmse})`);
  }
  if (metrics.ssim < minSsim) {
    reasons.push(`real-time vs reference SSIM too low (${metrics.ssim} < ${minSsim})`);
  }

  return { ok: reasons.length === 0, reasons };
}

/**
 * Mandatory failing controls for the `(frame_ms, reference_delta)` scorer:
 * verifies zero-error identity, rejects black/blown-white candidate or reference frames,
 * and proves monotonic sensitivity to lighting/contrast corruption.
 */
export function verifyReferenceFailingControls(): void {
  const w = 32;
  const h = 32;
  const ref = new Uint8Array(w * h * 4);
  const close = new Uint8Array(w * h * 4);
  const degraded = new Uint8Array(w * h * 4);
  const black = new Uint8Array(w * h * 4);
  const white = new Uint8Array(w * h * 4);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const checker = ((x >> 2) + (y >> 2)) % 2 === 0 ? 185 : 72;
      const gradR = Math.round((x / w) * 80);
      const r = Math.min(245, checker + gradR);
      const g = Math.min(245, Math.round(checker * 0.92 + (y / h) * 45));
      const b = Math.min(245, Math.round(checker * 0.8 + 25));

      ref[i] = r;
      ref[i + 1] = g;
      ref[i + 2] = b;
      ref[i + 3] = 255;

      // Close real-time approximation (~4-8/255 error)
      close[i] = Math.max(0, r - 6);
      close[i + 1] = Math.max(0, g - 5);
      close[i + 2] = Math.min(255, b + 5);
      close[i + 3] = 255;

      // Degraded flat/unshaded approximation (loses local contrast & shifts brightness)
      degraded[i] = 115;
      degraded[i + 1] = 112;
      degraded[i + 2] = 110;
      degraded[i + 3] = 255;

      black[i + 3] = 255;
      white[i] = 255;
      white[i + 1] = 255;
      white[i + 2] = 255;
      white[i + 3] = 255;
    }
  }

  // Control 1: Identity
  const ident = computeReferenceDelta(ref, ref, w, h);
  if (ident.mae !== 0 || ident.rmse !== 0 || ident.ssim < 0.9999) {
    throw new Error(`FAILING CONTROL 1 VIOLATION: identical frames scored ${JSON.stringify(ident)}`);
  }

  // Control 2: Blank black candidate must fail alignment gate
  const blackDelta = computeReferenceDelta(black, ref, w, h);
  if (evaluateReferenceAlignment(blackDelta).ok) {
    throw new Error("FAILING CONTROL 2 VIOLATION: blank black candidate passed evaluateReferenceAlignment()");
  }

  // Control 3: Blown-out white candidate must fail alignment gate
  const whiteDelta = computeReferenceDelta(white, ref, w, h);
  if (evaluateReferenceAlignment(whiteDelta).ok) {
    throw new Error("FAILING CONTROL 3 VIOLATION: blown-out white candidate passed evaluateReferenceAlignment()");
  }

  // Control 4: Blank black reference (e.g. broken path-tracer kernel) must fail alignment gate
  const brokenRefDelta = computeReferenceDelta(close, black, w, h);
  if (evaluateReferenceAlignment(brokenRefDelta).ok) {
    throw new Error("FAILING CONTROL 4 VIOLATION: black broken reference passed evaluateReferenceAlignment()");
  }

  // Control 5: Close shaded frame must beat flat degraded frame on both RMSE and SSIM
  const closeMetrics = computeReferenceDelta(close, ref, w, h);
  const degradedMetrics = computeReferenceDelta(degraded, ref, w, h);
  if (!(closeMetrics.rmse < degradedMetrics.rmse && closeMetrics.ssim > degradedMetrics.ssim)) {
    throw new Error(
      `FAILING CONTROL 5 VIOLATION: close frame (${JSON.stringify(closeMetrics)}) did not beat degraded frame (${JSON.stringify(degradedMetrics)})`
    );
  }
}

function heatmapRamp(tRaw: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, tRaw));
  if (t < 0.25) {
    const u = t / 0.25;
    return [Math.round(10 + u * 18), Math.round(14 + u * 130), Math.round(42 + u * 165)];
  }
  if (t < 0.5) {
    const u = (t - 0.25) / 0.25;
    return [Math.round(28 + u * 110), Math.round(144 + u * 88), Math.round(207 - u * 120)];
  }
  if (t < 0.75) {
    const u = (t - 0.5) / 0.25;
    return [Math.round(138 + u * 112), Math.round(232 - u * 86), Math.round(87 - u * 65)];
  }
  const u = (t - 0.75) / 0.25;
  return [250, Math.round(146 - u * 105), Math.round(22 + u * 195)];
}

/**
 * Build a 3-panel side-by-side RGBA8 strip (`Real-Time WebGPU | Path-Traced Reference | Error Heatmap`)
 * matching `mote`'s `splats | exact | diff` visual diagnostic convention.
 */
export function buildThreePanelComparisonRgba(
  realtimeRgba: Uint8Array | Uint8ClampedArray,
  referenceRgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  amplify = 2.5
): { rgba: Uint8Array; width: number; height: number } {
  const gap = 2;
  const outWidth = width * 3 + gap * 2;
  const out = new Uint8Array(outWidth * height * 4);

  // Fill 2px separator bars with subtle slate border
  for (let y = 0; y < height; y++) {
    for (const sepX of [width, width + 1, width * 2 + gap, width * 2 + gap + 1]) {
      const o = (y * outWidth + sepX) * 4;
      out[o] = 235;
      out[o + 1] = 240;
      out[o + 2] = 248;
      out[o + 3] = 255;
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4;
      const cr = realtimeRgba[src]!;
      const cg = realtimeRgba[src + 1]!;
      const cb = realtimeRgba[src + 2]!;
      const rr = referenceRgba[src]!;
      const rg = referenceRgba[src + 1]!;
      const rb = referenceRgba[src + 2]!;

      // Panel 1: Real-Time WebGPU
      const dst1 = (y * outWidth + x) * 4;
      out[dst1] = cr;
      out[dst1 + 1] = cg;
      out[dst1 + 2] = cb;
      out[dst1 + 3] = 255;

      // Panel 2: Converged Path-Traced Reference
      const dst2 = (y * outWidth + width + gap + x) * 4;
      out[dst2] = rr;
      out[dst2 + 1] = rg;
      out[dst2 + 2] = rb;
      out[dst2 + 3] = 255;

      // Panel 3: Amplified perceptual RGB delta heatmap
      const err = ((Math.abs(cr - rr) + Math.abs(cg - rg) + Math.abs(cb - rb)) / (3 * 255)) * amplify;
      const [hr, hg, hb] = heatmapRamp(err);
      const dst3 = (y * outWidth + (width + gap) * 2 + x) * 4;
      out[dst3] = hr;
      out[dst3 + 1] = hg;
      out[dst3 + 2] = hb;
      out[dst3 + 3] = 255;
    }
  }

  return { rgba: out, width: outWidth, height };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "ascii");
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  out.writeUInt32BE(crc, 8 + data.length);
  return out;
}

/** Zero-dependency pure-Node RGBA8 PNG encoder (`node:zlib` only). */
export function encodeRgbaPng(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOut = y * (stride + 1);
    raw[rowOut] = 0; // Filter type 0 (None)
    const rowIn = y * stride;
    for (let i = 0; i < stride; i++) {
      raw[rowOut + 1 + i] = rgba[rowIn + i]!;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 6 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}
