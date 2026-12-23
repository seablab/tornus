/**
 * Pure-Node Hardware-Adaptive Embedded Texture Budgeter (Zero External Dependencies).
 *
 * Prevents upstream 2K-4K artist PNGs (e.g., MakeHuman Community 34 MB `.mhclo` diffuse maps)
 * from blowing up compiled `.glb` payloads and saturating integrated laptop GPU VRAM on
 * `Fast` / `Balanced` profiles — preserving alpha channels (for hair cards) and renormalizing
 * tangent-space normal maps cleanly!
 */

import crypto from "node:crypto";
import { decodePng8Bit, encodePng8Bit } from "./assetBridge";
import type { CharacterLodLevel } from "./meshLod";
import type { FidelityProfile } from "./preBuildGrounding";

const downscaleMemo = new Map<string, { buffer: Buffer; resized: boolean; originalDims?: [number, number]; newDims?: [number, number] }>();

export interface EmbeddedTextureBudget {
  maxDiffuseDim: number;
  maxAuxDim: number;
  targetGlbMaxBytes: number;
}

/**
 * Hardware-adaptive texture resolution ceiling paired with each `FidelityProfile` and `CharacterLodLevel`.
 * - `performance` / `crowd`: 512px diffuse, 256px normal/ORM (~0.9-2.5 MB/character, 60 fps laptop friendly)
 * - `balanced` / `mid`: 1024px diffuse, 512px normal/ORM (~2.5-6 MB/character, crisp everyday detail)
 * - `cinematic` / `hero`: 2048px diffuse, 1024px normal/ORM (dedicated GPU / close-up look-dev)
 */
export function getTextureBudgetForProfile(
  profile: FidelityProfile = "balanced",
  lod: CharacterLodLevel = "hero"
): EmbeddedTextureBudget {
  if (profile === "performance" || lod === "crowd") {
    return {
      maxDiffuseDim: 512,
      maxAuxDim: 256,
      targetGlbMaxBytes: 6 * 1024 * 1024,
    };
  }
  if (profile === "cinematic" && lod === "hero") {
    return {
      maxDiffuseDim: 2048,
      maxAuxDim: 1024,
      targetGlbMaxBytes: 28 * 1024 * 1024,
    };
  }
  // Default `balanced` (or `mid` LOD under balanced/cinematic)
  return {
    maxDiffuseDim: lod === "mid" ? 512 : 1024,
    maxAuxDim: lod === "mid" ? 256 : 512,
    targetGlbMaxBytes: 16 * 1024 * 1024,
  };
}

/** Read PNG header dimensions cheaply in O(1) without decompressing IDAT. */
export function inspectPngDimensions(pngBuf: Buffer): { width: number; height: number } | null {
  if (!Buffer.isBuffer(pngBuf) || pngBuf.byteLength < 24) return null;
  if (
    pngBuf[0] !== 0x89 ||
    pngBuf[1] !== 0x50 ||
    pngBuf[2] !== 0x4e ||
    pngBuf[3] !== 0x47
  ) {
    return null;
  }
  const width = pngBuf.readUInt32BE(16);
  const height = pngBuf.readUInt32BE(20);
  if (width <= 0 || height <= 0 || width > 16384 || height > 16384) return null;
  return { width, height };
}

/**
 * Downscale an 8-bit PNG strictly when `max(width, height) > maxDim` using area-averaged box filtering.
 * - Preserves alpha masks cleanly (premultiplied alpha weighting prevents dark fringes on hair cards!).
 * - Optionally renormalizes RGB tangent-space normal maps so normal lighting stays physically crisp.
 * - Passes through unchanged if already within `maxDim`, if JPEG, or if an unsupported PNG bit-depth.
 */
export function downscalePngIfOversized(
  imgBuf: Buffer,
  maxDim: number,
  opts?: { renormalizeNormals?: boolean }
): { buffer: Buffer; resized: boolean; originalDims?: [number, number]; newDims?: [number, number] } {
  const safeMax = Math.max(64, Math.round(maxDim));
  const dims = inspectPngDimensions(imgBuf);
  if (!dims) return { buffer: imgBuf, resized: false };
  if (dims.width <= safeMax && dims.height <= safeMax) {
    return { buffer: imgBuf, resized: false, originalDims: [dims.width, dims.height], newDims: [dims.width, dims.height] };
  }

  const memoKey = `${safeMax}:${opts?.renormalizeNormals ? 1 : 0}:${crypto.createHash("sha256").update(imgBuf).digest("hex").slice(0, 20)}`;
  const cached = downscaleMemo.get(memoKey);
  if (cached) return cached;

  const decoded = decodePng8Bit(imgBuf);
  if (!decoded) return { buffer: imgBuf, resized: false, originalDims: [dims.width, dims.height] };

  const { width: srcW, height: srcH, colorType, bpp, pixels: src } = decoded;
  const scale = safeMax / Math.max(srcW, srcH);
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));
  const dst = new Uint8Array(dstW * dstH * bpp);

  const ratioX = srcW / dstW;
  const ratioY = srcH / dstH;
  const isNormal = Boolean(opts?.renormalizeNormals && bpp >= 3);

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = Math.floor(dy * ratioY);
    const sy1 = Math.min(srcH, Math.max(sy0 + 1, Math.ceil((dy + 1) * ratioY)));
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = Math.floor(dx * ratioX);
      const sx1 = Math.min(srcW, Math.max(sx0 + 1, Math.ceil((dx + 1) * ratioX)));

      let c0 = 0, c1 = 0, c2 = 0, c3 = 0;
      let count = 0;
      let alphaWeightSum = 0;

      for (let sy = sy0; sy < sy1; sy++) {
        const rowOff = sy * srcW * bpp;
        for (let sx = sx0; sx < sx1; sx++) {
          const p = rowOff + sx * bpp;
          if (bpp === 4 && !isNormal) {
            const a = src[p + 3];
            c3 += a;
            if (a > 0) {
              c0 += src[p] * a;
              c1 += src[p + 1] * a;
              c2 += src[p + 2] * a;
              alphaWeightSum += a;
            }
          } else {
            c0 += src[p];
            if (bpp >= 3) {
              c1 += src[p + 1];
              c2 += src[p + 2];
            }
            if (bpp === 4) c3 += src[p + 3];
          }
          count++;
        }
      }

      const outOff = (dy * dstW + dx) * bpp;
      const inv = count > 0 ? 1 / count : 1;

      if (isNormal) {
        let nx = (c0 * inv) / 127.5 - 1;
        let ny = (c1 * inv) / 127.5 - 1;
        let nz = (c2 * inv) / 127.5 - 1;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len;
        ny /= len;
        nz /= len;
        dst[outOff] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
        dst[outOff + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
        dst[outOff + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
        if (bpp === 4) dst[outOff + 3] = Math.max(0, Math.min(255, Math.round(c3 * inv)));
      } else if (bpp === 4) {
        const avgA = Math.round(c3 * inv);
        dst[outOff + 3] = Math.max(0, Math.min(255, avgA));
        if (alphaWeightSum > 0) {
          dst[outOff] = Math.max(0, Math.min(255, Math.round(c0 / alphaWeightSum)));
          dst[outOff + 1] = Math.max(0, Math.min(255, Math.round(c1 / alphaWeightSum)));
          dst[outOff + 2] = Math.max(0, Math.min(255, Math.round(c2 / alphaWeightSum)));
        }
      } else if (bpp === 3) {
        dst[outOff] = Math.max(0, Math.min(255, Math.round(c0 * inv)));
        dst[outOff + 1] = Math.max(0, Math.min(255, Math.round(c1 * inv)));
        dst[outOff + 2] = Math.max(0, Math.min(255, Math.round(c2 * inv)));
      } else {
        dst[outOff] = Math.max(0, Math.min(255, Math.round(c0 * inv)));
      }
    }
  }

  const outBuf = encodePng8Bit(dstW, dstH, colorType, dst);
  const result = {
    buffer: outBuf.byteLength < imgBuf.byteLength ? outBuf : imgBuf,
    resized: outBuf.byteLength < imgBuf.byteLength,
    originalDims: [srcW, srcH] as [number, number],
    newDims: [dstW, dstH] as [number, number],
  };
  if (downscaleMemo.size > 64) downscaleMemo.clear();
  downscaleMemo.set(memoKey, result);
  return result;
}
