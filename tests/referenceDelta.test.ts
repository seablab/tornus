import assert from "node:assert/strict";
import test from "node:test";
import {
  buildThreePanelComparisonRgba,
  computeReferenceDelta,
  encodeRgbaPng,
  evaluateReferenceAlignment,
  verifyReferenceFailingControls,
} from "../engine/referenceMetrics";

test("referenceMetrics: mandatory failing controls pass and reject invalid/corrupted frames", () => {
  verifyReferenceFailingControls();
});

test("referenceMetrics: progressive convergence toward reference strictly lowers RMSE and raises SSIM", () => {
  const w = 24;
  const h = 24;
  const ref = new Uint8Array(w * h * 4);
  const tierDirect = new Uint8Array(w * h * 4);
  const tierHigh = new Uint8Array(w * h * 4);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const lit = Math.round(55 + 150 * ((x + y) / (w + h)));
      const creviceAo = x < 4 || y < 4 ? 0.52 : 1.0;
      const refVal = Math.round(lit * creviceAo);

      ref[i] = refVal;
      ref[i + 1] = Math.round(refVal * 0.94);
      ref[i + 2] = Math.round(refVal * 0.88);
      ref[i + 3] = 255;

      // Direct unoccluded pass misses crevice AO entirely
      tierDirect[i] = lit;
      tierDirect[i + 1] = Math.round(lit * 0.94);
      tierDirect[i + 2] = Math.round(lit * 0.88);
      tierDirect[i + 3] = 255;

      // High real-time pass approximates crevice AO closely
      const approxAo = x < 4 || y < 4 ? 0.58 : 1.0;
      const highVal = Math.round(lit * approxAo);
      tierHigh[i] = highVal;
      tierHigh[i + 1] = Math.round(highVal * 0.94);
      tierHigh[i + 2] = Math.round(highVal * 0.88);
      tierHigh[i + 3] = 255;
    }
  }

  const mDirect = computeReferenceDelta(tierDirect, ref, w, h);
  const mHigh = computeReferenceDelta(tierHigh, ref, w, h);

  assert.ok(mHigh.rmse < mDirect.rmse, `expected high RMSE (${mHigh.rmse}) < direct RMSE (${mDirect.rmse})`);
  assert.ok(mHigh.ssim > mDirect.ssim, `expected high SSIM (${mHigh.ssim}) > direct SSIM (${mDirect.ssim})`);
  assert.equal(evaluateReferenceAlignment(mHigh).ok, true);
});

test("referenceMetrics: 3-panel comparison compositor and pure-Node PNG encoder emit valid PNG", () => {
  const w = 16;
  const h = 12;
  const a = new Uint8Array(w * h * 4).fill(120);
  const b = new Uint8Array(w * h * 4).fill(140);
  const panel = buildThreePanelComparisonRgba(a, b, w, h);
  assert.equal(panel.width, w * 3 + 4);
  assert.equal(panel.height, h);

  const png = encodeRgbaPng(panel.rgba, panel.width, panel.height);
  // RFC 2083 8-byte PNG signature
  assert.deepEqual(Array.from(png.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.subarray(12, 16).toString("ascii"), "IHDR");
  assert.equal(png.readUInt32BE(16), panel.width);
  assert.equal(png.readUInt32BE(20), panel.height);
});
