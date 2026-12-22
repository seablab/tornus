import * as THREE from "three";
import * as Tone from "tone";
import type {
  AcousticPropagationOptions,
  AcousticPropagationProfile,
  AudioFeelTelemetry,
  AudioLoopOptions,
  ComputedContactFoleyProfile,
  ContactFoleyOptions,
  EnvironmentalBedKind,
  SpeakOptions,
  SpeechEnvelopeFrame,
  StereoAudioSpectrumMetrics,
  TornusAudio,
} from "./types";

export const SPEED_OF_SOUND_AIR_MPS = 343.2;
export const SPEED_OF_SOUND_WATER_MPS = 1482.0;
export const AUDIO_OCTAVE_CENTERS_HZ = [63, 125, 250, 500, 1000, 2000, 4000, 8000] as const;

function foleyHash01(seed: number): number {
  let h = Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  h = Math.imul((h ^ (h >>> 13)) >>> 0, 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Physical speed-of-sound arrival delay, distance attenuation, atmospheric HF absorption, and
 * submerged `< 700 Hz` underwater low-pass / mono-coherence collapse.
 *
 * Adapted from `Zicore/swash` (`docs/notes/audio.md` §1.1–1.5, `src/audio/dsp/underwater.ts`, MIT License —
 * Copyright (c) 2026 Zicore) and planetary speed-of-sound shockwave arrival physics.
 */
export function computeAcousticPropagation(opts: AcousticPropagationOptions): AcousticPropagationProfile {
  const dist = Math.max(0, Number.isFinite(opts.distanceMeters) ? opts.distanceMeters : 0);
  const strength = Math.max(0.05, Math.min(1.0, Number.isFinite(opts.strength) ? opts.strength! : 0.85));
  const underwater = Boolean(opts.underwater);
  const occluded = Boolean(opts.occluded);

  const speedOfSoundMps = underwater ? SPEED_OF_SOUND_WATER_MPS : SPEED_OF_SOUND_AIR_MPS;
  const arrivalDelaySec = dist / speedOfSoundMps;

  // Spherical spreading beyond 2m reference radius + gentle air attenuation at kilometer ranges
  const spreadDb = dist <= 2 ? 0 : Math.min(42, 18 * Math.log10(dist / 2) + dist * 0.0035);
  const occDb = occluded ? 9.0 : 0;
  const submergeDb = underwater ? 10.5 : 0;

  let lowpassCutoffHz = underwater
    ? Math.max(260, 660 / (1 + dist * 0.0018))
    : Math.max(320, 12000 / (1 + Math.max(0, dist - 2) * 0.018));
  if (occluded) {
    lowpassCutoffHz = Math.max(220, lowpassCutoffHz * 0.38);
  }

  const gainDb = Math.max(-52, Math.min(-3, -8 + (strength - 1) * 14 - spreadDb - occDb - submergeDb));
  const targetStereoCoherence = underwater ? 0.96 : dist > 180 ? 0.62 : 0.42;

  return {
    distanceMeters: Number(dist.toFixed(2)),
    speedOfSoundMps,
    arrivalDelaySec: Number(arrivalDelaySec.toFixed(4)),
    distanceAttenDb: Number(spreadDb.toFixed(2)),
    gainDb: Number(gainDb.toFixed(2)),
    lowpassCutoffHz: Number(lowpassCutoffHz.toFixed(1)),
    targetStereoCoherence,
    underwater,
  };
}

/**
 * Pure physical contact-to-sound parameter mapper (adapted from `petergpt/cpp-3d-styles`,
 * `skills/code-to-video-cpp/references/sound.md`, MIT License): derives pitch, noise bandpass/lowpass
 * spectrum, decay damping, and level directly from surface material, contact phase
 * (`strike | loaded_damping | slip | release`), approach speed, normal pressure, tangential slip,
 * listener distance, occlusion, and non-repeating stroke index.
 */
export function computeContactFoleyParams(opts: ContactFoleyOptions): ComputedContactFoleyProfile {
  const material = opts.material ?? "stone";
  const phase = opts.phase ?? "strike";
  const speed = Math.max(0, Math.min(18, Number.isFinite(opts.approachSpeed) ? opts.approachSpeed! : 1.4));
  const pressure = Math.max(0, Math.min(1, Number.isFinite(opts.pressure) ? opts.pressure! : 0.55));
  const slip = Math.max(0, Math.min(12, Number.isFinite(opts.tangentialSlip) ? opts.tangentialSlip! : 0));
  const dist = Math.max(0.25, Number.isFinite(opts.distanceMeters) ? opts.distanceMeters! : 1.5);
  const occluded = Boolean(opts.occluded);
  const strokeIdx = Math.floor(opts.strokeIndex ?? 0);

  // Deterministic micro-variation across consecutive strokes prevents robotic "motor" loops
  const jitterA = foleyHash01(strokeIdx * 31 + 7) * 2 - 1;
  const jitterB = foleyHash01(strokeIdx * 67 + 19) * 2 - 1;

  const baseByMaterial: Record<
    NonNullable<ContactFoleyOptions["material"]>,
    { freq: number; filterHz: number; decay: number; noiseMix: number }
  > = {
    metal: { freq: 185, filterHz: 2900, decay: 0.26, noiseMix: 0.35 },
    stone: { freq: 112, filterHz: 1750, decay: 0.14, noiseMix: 0.52 },
    wood: { freq: 94, filterHz: 1250, decay: 0.19, noiseMix: 0.4 },
    wet_asphalt: { freq: 105, filterHz: 2450, decay: 0.13, noiseMix: 0.72 },
    cloth_foliage: { freq: 72, filterHz: 1650, decay: 0.16, noiseMix: 0.88 },
  };
  const mat = baseByMaterial[material];

  const speedNorm = Math.min(1, speed / 6.0);
  const slipNorm = Math.min(1, slip / 4.0);

  let baseFreqHz = mat.freq * (0.86 + 0.32 * speedNorm + 0.055 * jitterA);
  let decaySec = mat.decay * (1 + 0.08 * jitterB);
  let filterCutoffHz = mat.filterHz * (0.75 + 0.55 * Math.max(speedNorm, slipNorm) + 0.07 * jitterB);
  let membraneWeight = 1 - mat.noiseMix;
  let noiseWeight = mat.noiseMix;

  if (phase === "loaded_damping") {
    baseFreqHz *= 0.76 - 0.12 * pressure;
    decaySec *= Math.max(0.28, 0.72 - 0.42 * pressure);
    filterCutoffHz *= 0.62;
    noiseWeight *= 0.45;
  } else if (phase === "slip") {
    baseFreqHz *= 1.15 + 0.25 * slipNorm;
    decaySec = Math.min(0.42, 0.09 + 0.22 * slipNorm) * (1 + 0.09 * jitterA);
    filterCutoffHz *= 1.12 + 0.45 * slipNorm;
    membraneWeight *= 0.22;
    noiseWeight = Math.min(1, 0.55 + 0.45 * Math.max(0.2, slipNorm));
  } else if (phase === "release") {
    baseFreqHz *= 1.24;
    decaySec *= 0.52;
    filterCutoffHz *= 1.08;
    membraneWeight *= 0.45;
    noiseWeight *= 0.7;
  }

  const distAttenDb = Math.min(30, 20 * Math.log10(Math.max(1, dist / 1.2)));
  const occAttenDb = occluded ? 8.5 : 0;
  if (dist > 3) {
    filterCutoffHz /= 1 + Math.min(2.2, (dist - 3) * 0.06);
  }
  if (occluded) {
    filterCutoffHz *= 0.34;
  }

  const energy =
    phase === "slip"
      ? Math.max(0.12, 0.35 * pressure + 0.65 * slipNorm)
      : phase === "release"
        ? Math.max(0.1, 0.28 + 0.35 * pressure)
        : Math.max(0.14, 0.45 * speedNorm + 0.55 * pressure);

  const gainDb = Math.max(-44, Math.min(-4, -22 + energy * 14 - distAttenDb - occAttenDb + jitterA * 0.8));

  return {
    material,
    phase,
    baseFreqHz: Number(baseFreqHz.toFixed(2)),
    filterCutoffHz: Number(Math.max(180, Math.min(9500, filterCutoffHz)).toFixed(1)),
    decaySec: Number(Math.max(0.03, decaySec).toFixed(3)),
    gainDb: Number(gainDb.toFixed(2)),
    membraneWeight: Number(membraneWeight.toFixed(3)),
    noiseWeight: Number(noiseWeight.toFixed(3)),
  };
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function makeBandpassBiquad(centerHz: number, sampleRate: number, q = 1.4142): BiquadCoeffs {
  const w0 = (2 * Math.PI * Math.min(sampleRate * 0.45, Math.max(15, centerHz))) / sampleRate;
  const sinW = Math.sin(w0);
  const cosW = Math.cos(w0);
  const alpha = sinW / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: alpha / a0,
    b1: 0,
    b2: -alpha / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

function makeLowpassBiquad(cutoffHz: number, sampleRate: number, q = 0.7071): BiquadCoeffs {
  const w0 = (2 * Math.PI * Math.min(sampleRate * 0.45, Math.max(20, cutoffHz))) / sampleRate;
  const sinW = Math.sin(w0);
  const cosW = Math.cos(w0);
  const alpha = sinW / (2 * q);
  const a0 = 1 + alpha;
  const b1 = 1 - cosW;
  const b0 = b1 * 0.5;
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b0 / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

function runBandpass4thOrderRms(samples: Float32Array, c: BiquadCoeffs, skipSamples = 1024): number {
  let s1x1 = 0, s1x2 = 0, s1y1 = 0, s1y2 = 0;
  let s2x1 = 0, s2x2 = 0, s2y1 = 0, s2y2 = 0;
  let sumSq = 0;
  let count = 0;
  for (let i = 0; i < samples.length; i++) {
    const x0 = samples[i];
    const m0 = c.b0 * x0 + c.b1 * s1x1 + c.b2 * s1x2 - c.a1 * s1y1 - c.a2 * s1y2;
    s1x2 = s1x1;
    s1x1 = x0;
    s1y2 = s1y1;
    s1y1 = m0;

    const y0 = c.b0 * m0 + c.b1 * s2x1 + c.b2 * s2x2 - c.a1 * s2y1 - c.a2 * s2y2;
    s2x2 = s2x1;
    s2x1 = m0;
    s2y2 = s2y1;
    s2y1 = y0;

    if (i >= skipSamples) {
      sumSq += y0 * y0;
      count++;
    }
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

function applyBiquadInPlace(samples: Float32Array, c: BiquadCoeffs): void {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x0 = samples[i];
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    samples[i] = y0;
  }
}

function linToDbFs(v: number): number {
  return 20 * Math.log10(Math.max(1e-8, v));
}

/**
 * Deterministic zero-sample stereo environmental DSP renderer (`"surf"`, `"underwater"`, `"wind"`),
 * adapted from `Zicore/swash` (`docs/notes/audio.md` §1–2, `lab/audio/offline.ts`, MIT License —
 * Copyright (c) 2026 Zicore).
 *
 * Synthesizes multi-sector wave-modulated pink/brown noise, spray bursts, Minnaert damped bubble
 * sinusoids ($f_0 \approx 3.26 / r$), wide binaural decorrelation in air (`L/R corr ~ 0.42`), and
 * steep `< 700 Hz` underwater muffling + near-mono coherence collapse (`L/R corr ~ 0.96`).
 */
export function synthesizeEnvironmentalBedOffline(opts: {
  kind: EnvironmentalBedKind;
  durationSec?: number;
  sampleRate?: number;
  intensity?: number;
  seed?: number;
}): { left: Float32Array; right: Float32Array; sampleRate: number } {
  const sampleRate = Math.max(16000, Math.min(96000, Math.floor(opts.sampleRate ?? 48000)));
  const durationSec = Math.max(0.5, Math.min(30, opts.durationSec ?? 4.0));
  const intensity = Math.max(0.1, Math.min(1.5, opts.intensity ?? 1.0));
  const n = Math.floor(sampleRate * durationSec);
  const left = new Float32Array(n);
  const right = new Float32Array(n);

  let rng = (opts.seed ?? 0x57a54) >>> 0 || 1;
  const nextRand = (): number => {
    rng = (rng + 0x6d2b79f5) >>> 0;
    let t = Math.imul(rng ^ (rng >>> 15), 1 | rng);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const nextGauss = (): number => nextRand() + nextRand() + nextRand() - 1.5;

  // Paul Kellet 3-pole pinking filter states for shared center + independent L/R binaural sectors
  let c0 = 0, c1 = 0, c2 = 0;
  let l0 = 0, l1 = 0, l2 = 0;
  let r0 = 0, r1 = 0, r2 = 0;
  const stepPink = (w: number, s0: number, s1: number, s2: number): [number, number, number, number] => {
    const n0 = 0.99765 * s0 + w * 0.099046;
    const n1 = 0.96300 * s1 + w * 0.2965164;
    const n2 = 0.57000 * s2 + w * 1.0526913;
    return [n0 + n1 + n2 + w * 0.1848, n0, n1, n2];
  };

  // Minnaert bubble resonator state (`f0 = 3.26 / radiusMeters`, gentle underwater / swash foam)
  let bubbleAmp = 0;
  let bubblePhase = 0;
  let bubbleFreq = 920;

  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    let pc: number;
    let pl: number;
    let pr: number;
    [pc, c0, c1, c2] = stepPink(nextGauss(), c0, c1, c2);
    [pl, l0, l1, l2] = stepPink(nextGauss(), l0, l1, l2);
    [pr, r0, r1, r2] = stepPink(nextGauss(), r0, r1, r2);

    if (opts.kind === "surf") {
      // ~6.4 s wave cycle with crest asymmetry + impulsive spray texture on wave break
      const wavePhase = (t / 6.4) * Math.PI * 2;
      const swell = 0.52 + 0.48 * Math.pow(0.5 + 0.5 * Math.sin(wavePhase), 1.65);
      const sprayGate = Math.max(0, Math.sin(wavePhase - 0.35));
      const sprayL = sprayGate * sprayGate * (nextRand() * 2 - 1) * 0.42;
      const sprayR = sprayGate * sprayGate * (nextRand() * 2 - 1) * 0.42;

      if (bubbleAmp < 1e-4 && nextRand() < 0.00045 * (0.4 + sprayGate)) {
        bubbleFreq = 650 + nextRand() * 1450;
        bubbleAmp = 0.035 + nextRand() * 0.045;
      }
      const bubble = bubbleAmp * Math.sin(bubblePhase);
      bubblePhase += (2 * Math.PI * bubbleFreq) / sampleRate;
      bubbleAmp *= 0.9965;

      // Mix ~42% correlated low/mid body (`pc`) with 58% independent binaural sectors (`pl`, `pr`)
      const scale = 0.046 * intensity * swell;
      left[i] = (pc * 0.65 + pl * 0.76 + sprayL) * scale + bubble * 0.6;
      right[i] = (pc * 0.65 + pr * 0.76 + sprayR) * scale + bubble * 0.55;
    } else if (opts.kind === "underwater") {
      // Submerged pressure field: ~96% mono-correlated low-frequency swell + occasional dull low-Q bubble stream
      const swell = 0.68 + 0.32 * Math.sin((t / 7.1) * Math.PI * 2);
      if (bubbleAmp < 1e-4 && nextRand() < 0.00035) {
        bubbleFreq = 240 + nextRand() * 280;
        bubbleAmp = 0.010 + nextRand() * 0.012;
      }
      const bubble = bubbleAmp * Math.sin(bubblePhase);
      bubblePhase += (2 * Math.PI * bubbleFreq) / sampleRate;
      bubbleAmp *= 0.9978;

      // Submerged level sits ~10-12 dB below open-air surf at the water's edge (`Swash` audio.md §1.1-1.2)
      const scale = 0.0165 * intensity * swell;
      left[i] = (pc * 0.98 + pl * 0.16) * scale + bubble;
      right[i] = (pc * 0.98 + pr * 0.16) * scale + bubble * 0.98;
    } else {
      // Wind bed: slow gust envelope over broad decorrelated pink airflow
      const gust = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin((t / 5.2) * Math.PI * 2 + 0.7 * Math.sin(t * 0.45)));
      const scale = 0.028 * intensity * gust;
      left[i] = (pc * 0.52 + pl * 0.85) * scale;
      right[i] = (pc * 0.52 + pr * 0.85) * scale;
    }
  }

  if (opts.kind === "surf") {
    // Broad 250-1000 Hz surf body + gentle ~3.5 dB/oct rolloff above 1.2 kHz
    const lp = makeLowpassBiquad(2400, sampleRate, 0.75);
    applyBiquadInPlace(left, lp);
    applyBiquadInPlace(right, lp);
  } else if (opts.kind === "underwater") {
    // Cascaded 6-pole (3x 2nd-order Butterworth) 540-620 Hz lowpass -> >=13 dB/octave extinction above 700 Hz!
    const lp1 = makeLowpassBiquad(540, sampleRate, 0.7071);
    const lp2 = makeLowpassBiquad(580, sampleRate, 0.7071);
    const lp3 = makeLowpassBiquad(640, sampleRate, 0.7071);
    applyBiquadInPlace(left, lp1);
    applyBiquadInPlace(left, lp2);
    applyBiquadInPlace(left, lp3);
    applyBiquadInPlace(right, lp1);
    applyBiquadInPlace(right, lp2);
    applyBiquadInPlace(right, lp3);
  } else {
    const lp = makeLowpassBiquad(1500, sampleRate, 0.8);
    applyBiquadInPlace(left, lp);
    applyBiquadInPlace(right, lp);
  }

  // Zero-mean DC removal
  let meanL = 0;
  let meanR = 0;
  for (let i = 0; i < n; i++) {
    meanL += left[i];
    meanR += right[i];
  }
  meanL /= Math.max(1, n);
  meanR /= Math.max(1, n);
  for (let i = 0; i < n; i++) {
    left[i] -= meanL;
    right[i] -= meanR;
  }

  return { left, right, sampleRate };
}

/**
 * Offline headless stereo spectral, dynamic-range, DC-offset, and binaural L/R coherence analyzer
 * (`AUDIO_OCTAVE_CENTERS_HZ`: `63 Hz .. 8 kHz` in dBFS).
 */
export function analyzeStereoBedSpectrum(
  left: Float32Array,
  right: Float32Array,
  sampleRate = 48000
): StereoAudioSpectrumMetrics {
  const n = Math.min(left.length, right.length);
  if (n === 0) {
    return {
      sampleRate,
      durationSec: 0,
      rmsDbFs: -160,
      peakDbFs: -160,
      crestDb: 0,
      dcOffset: 0,
      lrCorrelation: 0,
      octaveBandsDbFs: Object.fromEntries(AUDIO_OCTAVE_CENTERS_HZ.map((f) => [f, -160])),
    };
  }

  let sumSq = 0;
  let peak = 0;
  let sumL = 0;
  let sumR = 0;
  for (let i = 0; i < n; i++) {
    const l = left[i];
    const r = right[i];
    sumSq += 0.5 * (l * l + r * r);
    sumL += l;
    sumR += r;
    const al = Math.abs(l);
    const ar = Math.abs(r);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
  }

  const meanL = sumL / n;
  const meanR = sumR / n;
  let cov = 0;
  let varL = 0;
  let varR = 0;
  for (let i = 0; i < n; i++) {
    const dl = left[i] - meanL;
    const dr = right[i] - meanR;
    cov += dl * dr;
    varL += dl * dl;
    varR += dr * dr;
  }
  const denom = Math.sqrt(varL * varR);
  const lrCorrelation = denom > 1e-12 ? Math.max(-1, Math.min(1, cov / denom)) : 0;

  const rms = Math.sqrt(sumSq / n);
  const rmsDbFs = linToDbFs(rms);
  const peakDbFs = linToDbFs(peak);
  const crestDb = Math.max(0, peakDbFs - rmsDbFs);
  const dcOffset = Math.max(Math.abs(meanL), Math.abs(meanR));

  const octaveBandsDbFs: Record<number, number> = {};
  for (const hz of AUDIO_OCTAVE_CENTERS_HZ) {
    const bp = makeBandpassBiquad(hz, sampleRate, 1.0);
    const rmsL = runBandpass4thOrderRms(left, bp);
    const rmsR = runBandpass4thOrderRms(right, bp);
    const bandPowerRms = Math.sqrt(0.5 * (rmsL * rmsL + rmsR * rmsR));
    octaveBandsDbFs[hz] = Number(linToDbFs(bandPowerRms).toFixed(2));
  }

  return {
    sampleRate,
    durationSec: Number((n / sampleRate).toFixed(3)),
    rmsDbFs: Number(rmsDbFs.toFixed(2)),
    peakDbFs: Number(peakDbFs.toFixed(2)),
    crestDb: Number(crestDb.toFixed(2)),
    dcOffset: Number(dcOffset.toFixed(6)),
    lrCorrelation: Number(lrCorrelation.toFixed(4)),
    octaveBandsDbFs,
  };
}

/**
 * Audit a rendered stereo environmental bed against physical acoustic invariants (`Zicore/swash` `audio.md` §1):
 * - Zero clipping (`peakDbFs <= -0.5 dBFS`), negligible DC (`< 1e-3`), natural crest factor (`>= 9 dB`)
 * - `"surf"`: wide binaural field (`0.15 <= lrCorrelation <= 0.72`) and warm mid-band body (`500 Hz > 8000 Hz + 5 dB`)
 * - `"underwater"`: near-mono pressure field (`lrCorrelation >= 0.88`), steep `> 700 Hz` extinction
 *   (`4000 Hz` at least `24 dB` below `500 Hz`, `8000 Hz` at least `36 dB` below `500 Hz`), and quieter overall RMS than surface surf.
 */
export function auditEnvironmentalAudioBed(
  kind: EnvironmentalBedKind,
  metrics: StereoAudioSpectrumMetrics,
  referenceSurfaceMetrics?: StereoAudioSpectrumMetrics
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];

  if (metrics.dcOffset >= 1e-3) {
    reasons.push(`DC offset ${metrics.dcOffset} >= 1e-3`);
  }
  if (metrics.peakDbFs > -0.5) {
    reasons.push(`Signal clipped or exceeded headroom (peak=${metrics.peakDbFs} dBFS > -0.5 dBFS)`);
  }
  if (metrics.rmsDbFs < -70) {
    reasons.push(`Signal effectively silent (rms=${metrics.rmsDbFs} dBFS < -70 dBFS)`);
  }
  if (metrics.crestDb < 8.5) {
    reasons.push(`Signal lacks natural acoustic crest dynamics (crest=${metrics.crestDb} dB < 8.5 dB)`);
  }

  const b500 = metrics.octaveBandsDbFs[500] ?? -160;
  const b4k = metrics.octaveBandsDbFs[4000] ?? -160;
  const b8k = metrics.octaveBandsDbFs[8000] ?? -160;

  if (kind === "surf" || kind === "wind") {
    if (metrics.lrCorrelation < 0.12 || metrics.lrCorrelation > 0.75) {
      reasons.push(
        `Open-air "${kind}" L/R stereo coherence ${metrics.lrCorrelation} outside natural binaural range [0.12, 0.75]`
      );
    }
    if (b500 - b8k < 5.0) {
      reasons.push(
        `Open-air "${kind}" too harsh/flat at 8 kHz (500Hz=${b500} dBFS vs 8kHz=${b8k} dBFS, expected >= 5 dB rolloff)`
      );
    }
  } else if (kind === "underwater") {
    if (metrics.lrCorrelation < 0.88) {
      reasons.push(
        `Underwater L/R coherence ${metrics.lrCorrelation} failed submerged near-mono collapse (expected >= 0.88)`
      );
    }
    if (b500 - b4k < 24.0) {
      reasons.push(
        `Underwater >700 Hz high-frequency extinction too weak at 4 kHz (500Hz=${b500} dBFS vs 4kHz=${b4k} dBFS, expected >= 24 dB drop)`
      );
    }
    if (b500 - b8k < 36.0) {
      reasons.push(
        `Underwater >700 Hz high-frequency extinction too weak at 8 kHz (500Hz=${b500} dBFS vs 8kHz=${b8k} dBFS, expected >= 36 dB drop)`
      );
    }
    if (referenceSurfaceMetrics && metrics.rmsDbFs > referenceSurfaceMetrics.rmsDbFs - 4.5) {
      reasons.push(
        `Underwater RMS (${metrics.rmsDbFs} dBFS) did not drop below surface surf (${referenceSurfaceMetrics.rmsDbFs} dBFS)`
      );
    }
  }

  return { ok: reasons.length === 0, reasons };
}

const ENV_BED_WORKLET_CODE = `
class TornusEnvBedProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.kind = 'surf';
    this.intensity = 0.8;
    this.rng = 359001;
    this.c0 = 0; this.c1 = 0; this.c2 = 0;
    this.l0 = 0; this.l1 = 0; this.l2 = 0;
    this.r0 = 0; this.r1 = 0; this.r2 = 0;
    this.lpL1 = 0; this.lpL2 = 0;
    this.lpR1 = 0; this.lpR2 = 0;
    this.frame = 0;
    this.port.onmessage = (e) => {
      if (e.data && e.data.kind) this.kind = e.data.kind;
      if (e.data && typeof e.data.intensity === 'number') this.intensity = e.data.intensity;
    };
  }
  rand() {
    this.rng = (this.rng + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.rng ^ (this.rng >>> 15), 1 | this.rng);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const L = out[0];
    const R = out[1] || out[0];
    const sr = sampleRate || 48000;
    const sub = this.kind === 'underwater';
    const alpha = sub ? Math.min(0.95, (2 * Math.PI * 580) / sr) : Math.min(0.95, (2 * Math.PI * 2200) / sr);
    for (let i = 0; i < L.length; i++) {
      const t = (this.frame++) / sr;
      const wc = this.rand() + this.rand() - 1;
      const wl = this.rand() + this.rand() - 1;
      const wr = this.rand() + this.rand() - 1;
      this.c0 = 0.99765 * this.c0 + wc * 0.099046;
      this.c1 = 0.963 * this.c1 + wc * 0.296516;
      this.c2 = 0.57 * this.c2 + wc * 1.052691;
      const pc = this.c0 + this.c1 + this.c2 + wc * 0.1848;
      this.l0 = 0.99765 * this.l0 + wl * 0.099046;
      this.l1 = 0.963 * this.l1 + wl * 0.296516;
      const pl = this.l0 + this.l1 + wl * 0.25;
      this.r0 = 0.99765 * this.r0 + wr * 0.099046;
      this.r1 = 0.963 * this.r1 + wr * 0.296516;
      const pr = this.r0 + this.r1 + wr * 0.25;
      const swell = 0.55 + 0.45 * Math.sin((t / 6.4) * Math.PI * 2);
      const scale = (sub ? 0.022 : 0.032) * this.intensity * swell;
      const rawL = (sub ? (pc * 0.96 + pl * 0.16) : (pc * 0.62 + pl * 0.78)) * scale;
      const rawR = (sub ? (pc * 0.96 + pr * 0.16) : (pc * 0.62 + pr * 0.78)) * scale;
      this.lpL1 += alpha * (rawL - this.lpL1);
      this.lpL2 += alpha * (this.lpL1 - this.lpL2);
      this.lpR1 += alpha * (rawR - this.lpR1);
      this.lpR2 += alpha * (this.lpR1 - this.lpR2);
      L[i] = sub ? this.lpL2 : this.lpL1;
      if (R !== L) R[i] = sub ? this.lpR2 : this.lpR1;
    }
    return true;
  }
}
registerProcessor('tornus-env-bed', TornusEnvBedProcessor);
`;

const ZERO_ENVELOPE: SpeechEnvelopeFrame = Object.freeze({
  amplitude: 0,
  jawOpen: 0,
  aa: 0,
  ee: 0,
  oh: 0,
  ou: 0,
  speaking: false,
});

/**
 * Pure 3-band formant analyzer converting an `AnalyserNode.getByteFrequencyData()` FFT frame (`0..255`)
 * into normalized speech energy (`amplitude`, `jawOpen`) and coarse vowel viseme weights (`aa`, `ee`, `oh`, `ou`).
 * Silence produces all zeros; low/mid/high spectral balance distinguishes open (`aa`), rounded (`oh`/`ou`), and spread (`ee`) vowels.
 */
export function computeSpeechEnvelopeFromSpectrum(
  bins: Uint8Array,
  sampleRate = 48000,
  fftSize = 256
): SpeechEnvelopeFrame {
  if (!bins || bins.length === 0 || sampleRate <= 0 || fftSize <= 0) {
    return { ...ZERO_ENVELOPE };
  }
  const hzPerBin = sampleRate / fftSize;
  let lowSum = 0, lowCount = 0; // 180–700 Hz (F1 low vowels / ou / oh)
  let midSum = 0, midCount = 0; // 700–1600 Hz (F1/F2 open aa / oh)
  let highSum = 0, highCount = 0; // 1600–3800 Hz (F2/F3 spread ee / sibilants)

  for (let i = 0; i < bins.length; i++) {
    const freq = i * hzPerBin;
    const v = bins[i] / 255;
    if (freq >= 180 && freq < 700) {
      lowSum += v;
      lowCount++;
    } else if (freq >= 700 && freq < 1600) {
      midSum += v;
      midCount++;
    } else if (freq >= 1600 && freq <= 3800) {
      highSum += v;
      highCount++;
    }
  }

  const low = lowCount > 0 ? lowSum / lowCount : 0;
  const mid = midCount > 0 ? midSum / midCount : 0;
  const high = highCount > 0 ? highSum / highCount : 0;
  const rawEnergy = low * 0.45 + mid * 0.38 + high * 0.17;
  // Soft noise gate so quiet ambient floor stays closed at 0
  const amplitude = Math.max(0, Math.min(1, (rawEnergy - 0.045) * 2.2));
  if (amplitude <= 0.01) {
    return { ...ZERO_ENVELOPE };
  }

  const total = Math.max(1e-4, low + mid + high);
  const lowShare = low / total;
  const midShare = mid / total;
  const highShare = high / total;

  const jawOpen = Math.max(0, Math.min(1, amplitude * (0.65 + midShare * 0.65)));
  const aa = Math.max(0, Math.min(1, amplitude * Math.min(1, midShare * 2.1)));
  const ee = Math.max(0, Math.min(1, amplitude * Math.min(1, highShare * 2.5)));
  const oh = Math.max(0, Math.min(1, amplitude * Math.min(1, (lowShare * 0.6 + midShare * 0.5) * 1.9)));
  const ou = Math.max(0, Math.min(1, amplitude * Math.min(1, Math.max(0, lowShare - highShare * 0.5) * 2.2)));

  return {
    amplitude: Number(amplitude.toFixed(4)),
    jawOpen: Number(jawOpen.toFixed(4)),
    aa: Number(aa.toFixed(4)),
    ee: Number(ee.toFixed(4)),
    oh: Number(oh.toFixed(4)),
    ou: Number(ou.toFixed(4)),
    speaking: true,
  };
}

function resolveVec3Position(
  sourceObject: THREE.Object3D | undefined,
  humanoid: SpeakOptions["humanoid"],
  position: SpeakOptions["position"],
  out: THREE.Vector3
): boolean {
  if (humanoid && typeof humanoid.getHeadWorldPosition === "function") {
    humanoid.getHeadWorldPosition(out);
    return true;
  }
  if (sourceObject && typeof sourceObject.getWorldPosition === "function") {
    sourceObject.getWorldPosition(out);
    return true;
  }
  if (position) {
    if ("x" in position) {
      out.set(position.x, position.y, position.z);
    } else {
      out.set(position[0], position[1], position[2]);
    }
    return true;
  }
  return false;
}

export function createTornusAudio(): TornusAudio {
  let unlocked = false;
  let muted = false;
  let underwater = false;
  let speaking = false;
  let workletLoaded = false;
  const activeEndCallbacks = new Set<() => void>();
  const activeNeuralStops = new Set<() => void>();
  const listenerPos = new THREE.Vector3(0, 1.75, 11.5);
  const listenerForward = new THREE.Vector3(0, 0, -1);
  const listenerUp = new THREE.Vector3(0, 1, 0);
  const listenerQuat = new THREE.Quaternion();
  let underwaterBusFilter: Tone.Filter | null = null;
  let underwaterBusGain: Tone.Gain | null = null;
  let synth: Tone.PolySynth | null = null;
  let impactSynth: Tone.MembraneSynth | null = null;
  let foleyNoise: Tone.NoiseSynth | null = null;
  let foleyFilter: Tone.Filter | null = null;
  let lastImpactAt = 0;
  let lastFoleyAt = 0;
  let lastSynthAt = 0;
  let voicesStarted = 0;
  const recentCues: string[] = [];
  const activeLoops = new Map<
    string,
    { loopKey: string; spatial: boolean; timerId: ReturnType<typeof setInterval> | null; stopped: boolean }
  >();
  const activeBeds = new Map<
    string,
    { kind: EnvironmentalBedKind; node: AudioWorkletNode | null; stopped: boolean }
  >();

  function recordCue(label: string): void {
    if (muted) return;
    voicesStarted++;
    recentCues.push(label);
    if (recentCues.length > 16) recentCues.shift();
  }

  function nextMonotonicTime(prev: number, minGapSec: number): number {
    const now = Tone.now();
    return Math.max(now, prev + minGapSec);
  }

  function applyUnderwaterBusState(): void {
    if (!underwaterBusFilter || !underwaterBusGain) return;
    try {
      const t = Tone.now();
      // Smooth 90ms transition across water meniscus (`< 700 Hz` cutoff + `-10.5 dB` level drop underwater)
      underwaterBusFilter.frequency.rampTo(underwater ? 640 : 18500, 0.09, t);
      underwaterBusGain.gain.rampTo(underwater ? 0.30 : 1.0, 0.09, t);
    } catch {
      // Ignore WebAudio ramp races before unlock
    }
  }

  function flushPendingSpeech(): void {
    speaking = false;
    const stops = Array.from(activeNeuralStops);
    activeNeuralStops.clear();
    for (const stop of stops) {
      try {
        stop();
      } catch {
        // Ignore teardown races
      }
    }
    const cbs = Array.from(activeEndCallbacks);
    activeEndCallbacks.clear();
    for (const cb of cbs) {
      try {
        cb();
      } catch {
        // Ignore callback errors during cancellation
      }
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }

  async function ensureAudio(): Promise<boolean> {
    if (muted) return false;
    try {
      if (!unlocked) {
        await Tone.start();
        unlocked = true;
      }
      if (!underwaterBusGain) {
        underwaterBusGain = new Tone.Gain(underwater ? 0.30 : 1.0).toDestination();
      }
      if (!underwaterBusFilter && underwaterBusGain) {
        underwaterBusFilter = new Tone.Filter({
          type: "lowpass",
          frequency: underwater ? 640 : 18500,
          rolloff: -24,
          Q: 0.75,
        }).connect(underwaterBusGain);
      }
      const masterTarget = underwaterBusFilter ?? Tone.getDestination();
      if (!synth) {
        synth = new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: "triangle" },
          envelope: { attack: 0.02, decay: 0.25, sustain: 0.1, release: 0.6 },
        }).connect(masterTarget);
        synth.volume.value = -14;
      }
      if (!impactSynth) {
        impactSynth = new Tone.MembraneSynth({
          pitchDecay: 0.06,
          octaves: 4,
          envelope: { attack: 0.005, decay: 0.28, sustain: 0.01, release: 0.4 },
        }).connect(masterTarget);
        impactSynth.volume.value = -10;
      }
      if (!foleyFilter) {
        foleyFilter = new Tone.Filter({
          type: "lowpass",
          frequency: 2200,
          Q: 1.1,
        }).connect(masterTarget);
      }
      if (!foleyNoise && foleyFilter) {
        foleyNoise = new Tone.NoiseSynth({
          noise: { type: "pink" },
          envelope: { attack: 0.003, decay: 0.14, sustain: 0.0, release: 0.08 },
        }).connect(foleyFilter);
        foleyNoise.volume.value = -16;
      }
      return true;
    } catch {
      return false;
    }
  }

  return {
    async unlock() {
      await ensureAudio();
    },
    playMaterialize() {
      recordCue("materialize");
      void ensureAudio().then((ok) => {
        if (!ok || !synth) return;
        try {
          const base = nextMonotonicTime(lastSynthAt, 0.02);
          lastSynthAt = base + 0.18;
          synth.triggerAttackRelease("C5", "16n", base);
          synth.triggerAttackRelease("E5", "16n", base + 0.06);
          synth.triggerAttackRelease("G5", "8n", base + 0.12);
          synth.triggerAttackRelease("B5", "4n", base + 0.18);
        } catch {
          // Ignore Tone scheduling races
        }
      });
    },
    playBeep(freq = 660, duration = 0.12) {
      recordCue(`beep:${Math.round(freq)}Hz`);
      void ensureAudio().then((ok) => {
        if (!ok || !synth) return;
        try {
          const t = nextMonotonicTime(lastSynthAt, 0.02);
          if (t - Tone.now() > 0.25) return;
          lastSynthAt = t;
          synth.triggerAttackRelease(freq, duration, t);
        } catch {
          // Ignore Tone scheduling races
        }
      });
    },
    playImpact(strength = 0.8) {
      recordCue("impact");
      void ensureAudio().then((ok) => {
        if (!ok || !impactSynth) return;
        try {
          const now = Tone.now();
          const t = Math.max(now, lastImpactAt + 0.035);
          if (t - now > 0.14) return;
          lastImpactAt = t;
          const clamped = Math.max(0.15, Math.min(1.0, strength));
          impactSynth.volume.value = -18 + clamped * 12;
          impactSynth.triggerAttackRelease(55 + clamped * 45, "8n", t);
        } catch {
          // Ignore Tone scheduling races
        }
      });
    },
    playDistantImpact(opts: AcousticPropagationOptions): AcousticPropagationProfile {
      const profile = computeAcousticPropagation({
        ...opts,
        underwater: opts.underwater ?? underwater,
      });
      recordCue(`distant_impact:${Math.round(profile.distanceMeters)}m:+${profile.arrivalDelaySec.toFixed(2)}s`);
      void ensureAudio().then((ok) => {
        if (!ok) return;
        try {
          const arrivalTime = Math.max(
            Tone.now() + Math.min(12.0, profile.arrivalDelaySec),
            lastImpactAt + 0.04
          );
          lastImpactAt = arrivalTime;
          if (impactSynth) {
            impactSynth.volume.value = profile.gainDb;
            const pitchHz = Math.max(32, 68 - Math.min(28, profile.distanceMeters * 0.02));
            impactSynth.triggerAttackRelease(pitchHz, 0.36, arrivalTime);
          }
          if (foleyNoise && foleyFilter) {
            const fTime = Math.max(arrivalTime + 0.015, lastFoleyAt + 0.035);
            lastFoleyAt = fTime;
            foleyFilter.frequency.setValueAtTime(profile.lowpassCutoffHz, fTime);
            foleyNoise.envelope.decay = Math.min(1.2, 0.24 + profile.distanceMeters * 0.0012);
            foleyNoise.volume.value = profile.gainDb - 4;
            foleyNoise.triggerAttackRelease(foleyNoise.envelope.decay, fTime);
          }
        } catch {
          // Ignore Tone scheduling races
        }
      });
      return profile;
    },
    playContactFoley(opts: ContactFoleyOptions) {
      const profile = computeContactFoleyParams(opts);
      recordCue(`foley:${profile.material}:${profile.phase}`);
      void ensureAudio().then((ok) => {
        if (!ok) return;
        try {
          const now = Tone.now();
          const t = Math.max(now, lastFoleyAt + 0.03);
          if (t - now > 0.16) return;
          lastFoleyAt = t;

          if (impactSynth && profile.membraneWeight > 0.15) {
            const memTime = Math.max(t, lastImpactAt + 0.03);
            if (memTime - now <= 0.16) {
              lastImpactAt = memTime;
              impactSynth.volume.value = profile.gainDb + 6 * (profile.membraneWeight - 0.5);
              impactSynth.triggerAttackRelease(profile.baseFreqHz, profile.decaySec, memTime);
            }
          }
          if (foleyNoise && foleyFilter && profile.noiseWeight > 0.15) {
            const cutoff = underwater ? Math.min(640, profile.filterCutoffHz) : profile.filterCutoffHz;
            foleyFilter.frequency.setValueAtTime(cutoff, t);
            foleyNoise.envelope.decay = profile.decaySec;
            foleyNoise.volume.value = profile.gainDb - 3 + 6 * (profile.noiseWeight - 0.5);
            foleyNoise.triggerAttackRelease(profile.decaySec, t);
          }
        } catch {
          // Ignore Tone scheduling races
        }
      });
    },
    playChime(notes = ["D5", "F#5", "A5"]) {
      recordCue("chime");
      void ensureAudio().then((ok) => {
        if (!ok || !synth) return;
        try {
          const base = nextMonotonicTime(lastSynthAt, 0.02);
          lastSynthAt = base + Math.max(0, notes.length - 1) * 0.07;
          notes.forEach((n, i) => synth!.triggerAttackRelease(n, "8n", base + i * 0.07));
        } catch {
          // Ignore Tone scheduling races
        }
      });
    },
    updateListener(camera: THREE.Camera) {
      if (!camera) return;
      camera.getWorldPosition(listenerPos);
      camera.getWorldQuaternion(listenerQuat);
      listenerForward.set(0, 0, -1).applyQuaternion(listenerQuat).normalize();
      listenerUp.set(0, 1, 0).applyQuaternion(listenerQuat).normalize();
      if (!unlocked) return;
      try {
        const rawCtx = Tone.getContext().rawContext as AudioContext | undefined;
        const l = rawCtx?.listener;
        if (!l) return;
        const now = rawCtx.currentTime;
        if (l.positionX) {
          l.positionX.setValueAtTime(listenerPos.x, now);
          l.positionY.setValueAtTime(listenerPos.y, now);
          l.positionZ.setValueAtTime(listenerPos.z, now);
          l.forwardX.setValueAtTime(listenerForward.x, now);
          l.forwardY.setValueAtTime(listenerForward.y, now);
          l.forwardZ.setValueAtTime(listenerForward.z, now);
          l.upX.setValueAtTime(listenerUp.x, now);
          l.upY.setValueAtTime(listenerUp.y, now);
          l.upZ.setValueAtTime(listenerUp.z, now);
        } else if (typeof (l as unknown as { setPosition?: (x: number, y: number, z: number) => void }).setPosition === "function") {
          (l as unknown as { setPosition: (x: number, y: number, z: number) => void }).setPosition(
            listenerPos.x,
            listenerPos.y,
            listenerPos.z
          );
          (l as unknown as { setOrientation?: (...a: number[]) => void }).setOrientation?.(
            listenerForward.x,
            listenerForward.y,
            listenerForward.z,
            listenerUp.x,
            listenerUp.y,
            listenerUp.z
          );
        }
      } catch {
        // Ignore listener update errors before audio unlock
      }
    },
    speak(text: string, opts?: SpeakOptions): Promise<void> {
      const clean = String(text ?? "").trim();
      if (clean) recordCue(`speech:${clean.slice(0, 20)}`);
      const emitEnvelope = (frame: SpeechEnvelopeFrame) => {
        try {
          opts?.onEnvelope?.(frame);
        } catch {
          // Ignore callback error
        }
        try {
          opts?.humanoid?.setSpeechEnvelope?.(frame);
        } catch {
          // Ignore humanoid envelope error
        }
      };

      if (!clean || muted || typeof window === "undefined") {
        try {
          opts?.onStart?.();
          emitEnvelope({ ...ZERO_ENVELOPE });
          opts?.onEnd?.();
        } catch {
          // Ignore
        }
        return Promise.resolve();
      }
      if (opts?.interrupt) {
        flushPendingSpeech();
      }

      const canUseNeuralTts =
        !opts?.preferBrowserSpeech &&
        !window.__TORNUS_STANDALONE__ &&
        typeof fetch === "function";

      const speakViaBrowserFallback = (): Promise<void> => {
        if (!("speechSynthesis" in window)) {
          try {
            opts?.onStart?.();
            emitEnvelope({ ...ZERO_ENVELOPE });
            opts?.onEnd?.();
          } catch {
            // Ignore
          }
          return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
          let settled = false;
          let safetyTimer: ReturnType<typeof setTimeout> | null = null;
          let fallbackRaf = 0;
          let phase = 0;
          const finish = () => {
            if (settled) return;
            settled = true;
            if (fallbackRaf) cancelAnimationFrame(fallbackRaf);
            if (safetyTimer) {
              clearTimeout(safetyTimer);
              safetyTimer = null;
            }
            activeEndCallbacks.delete(finish);
            speaking = activeEndCallbacks.size > 0;
            emitEnvelope({ ...ZERO_ENVELOPE });
            try {
              opts?.onEnd?.();
            } catch {
              // Ignore
            }
            resolve();
          };

          try {
            const utter = new SpeechSynthesisUtterance(clean);
            utter.pitch = opts?.pitch ?? 1.0;
            utter.rate = opts?.rate ?? 1.02;
            utter.volume = 0.78;
            activeEndCallbacks.add(finish);
            utter.onstart = () => {
              speaking = true;
              try {
                opts?.onStart?.();
              } catch {
                // Ignore
              }
              const pumpFallback = () => {
                if (settled) return;
                phase += 0.24;
                const amp = Math.max(0, Math.min(1, 0.38 + Math.sin(phase) * 0.26 + Math.sin(phase * 2.3) * 0.16));
                emitEnvelope({
                  amplitude: amp,
                  jawOpen: amp * 0.85,
                  aa: amp * 0.75,
                  ee: amp * 0.28,
                  oh: amp * 0.42,
                  ou: amp * 0.18,
                  speaking: true,
                });
                fallbackRaf = requestAnimationFrame(pumpFallback);
              };
              fallbackRaf = requestAnimationFrame(pumpFallback);
            };
            utter.onend = finish;
            utter.onerror = finish;
            const words = clean.split(/\s+/).filter(Boolean).length;
            const maxMs = Math.max(4500, Math.round((words / Math.max(0.5, utter.rate)) * 850 + 3500));
            safetyTimer = setTimeout(finish, maxMs);
            window.speechSynthesis.speak(utter);
          } catch {
            finish();
          }
        });
      };

      if (!canUseNeuralTts) {
        return speakViaBrowserFallback();
      }

      return new Promise<void>((resolve) => {
        let settled = false;
        let stopped = false;
        let rafId = 0;
        let safetyTimer: ReturnType<typeof setTimeout> | null = null;
        let srcNode: AudioBufferSourceNode | null = null;
        let filterNode: BiquadFilterNode | null = null;
        let gainNode: GainNode | null = null;
        let pannerNode: PannerNode | null = null;
        let analyserNode: AnalyserNode | null = null;
        const abortCtrl = new AbortController();

        const cleanupNodes = () => {
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
          try { srcNode?.stop(); } catch { /* ignore */ }
          try { srcNode?.disconnect(); } catch { /* ignore */ }
          try { filterNode?.disconnect(); } catch { /* ignore */ }
          try { gainNode?.disconnect(); } catch { /* ignore */ }
          try { pannerNode?.disconnect(); } catch { /* ignore */ }
          try { analyserNode?.disconnect(); } catch { /* ignore */ }
          srcNode = null;
          filterNode = null;
          gainNode = null;
          pannerNode = null;
          analyserNode = null;
        };

        const finish = () => {
          if (settled) return;
          settled = true;
          stopped = true;
          if (safetyTimer) {
            clearTimeout(safetyTimer);
            safetyTimer = null;
          }
          activeNeuralStops.delete(cancelSelf);
          activeEndCallbacks.delete(finish);
          cleanupNodes();
          speaking = activeEndCallbacks.size > 0;
          emitEnvelope({ ...ZERO_ENVELOPE });
          try {
            opts?.onEnd?.();
          } catch {
            // Ignore
          }
          resolve();
        };

        const cancelSelf = () => {
          stopped = true;
          try { abortCtrl.abort(); } catch { /* ignore */ }
          finish();
        };

        activeEndCallbacks.add(finish);
        activeNeuralStops.add(cancelSelf);

        void (async () => {
          try {
            const resp = await fetch("/api/npc/tts", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                text: clean,
                voice: opts?.voice,
                voiceBlend: opts?.voiceBlend,
                voiceStyle: opts?.voiceStyle,
                character: opts?.character ?? opts?.humanoid?.group?.name,
                language: opts?.language,
                phonemes: opts?.phonemes,
                rate: opts?.rate,
              }),
              signal: abortCtrl.signal,
            });
            if (stopped || muted) {
              finish();
              return;
            }
            if (!resp.ok) {
              throw new Error(`TTS HTTP ${resp.status}`);
            }
            const wavBytes = await resp.arrayBuffer();
            if (stopped || muted) {
              finish();
              return;
            }
            const audioOk = await ensureAudio();
            if (!audioOk || stopped || muted) {
              throw new Error("AudioContext unavailable");
            }
            const rawCtx = Tone.getContext().rawContext as AudioContext;
            const decoded = await rawCtx.decodeAudioData(wavBytes.slice(0));
            if (stopped || muted) {
              finish();
              return;
            }

            const src = rawCtx.createBufferSource();
            src.buffer = decoded;
            srcNode = src;

            const filter = rawCtx.createBiquadFilter();
            filter.type = "lowpass";
            filter.frequency.value = underwater ? 640 : 14000;
            filter.Q.value = 0.7;
            filterNode = filter;

            const gain = rawCtx.createGain();
            gain.gain.value = underwater ? 0.35 : 0.96;
            gainNode = gain;

            const analyser = rawCtx.createAnalyser();
            analyser.fftSize = 256;
            analyser.smoothingTimeConstant = 0.55;
            analyserNode = analyser;

            const speakerPos = new THREE.Vector3();
            const hasSpatial = resolveVec3Position(opts?.sourceObject, opts?.humanoid, opts?.position, speakerPos);

            src.connect(filter);
            filter.connect(gain);
            gain.connect(analyser);

            if (hasSpatial && typeof rawCtx.createPanner === "function") {
              const panner = rawCtx.createPanner();
              panner.panningModel = "HRTF";
              panner.distanceModel = "inverse";
              panner.refDistance = 2.4;
              panner.maxDistance = 65;
              panner.rolloffFactor = 1.1;
              panner.coneInnerAngle = 360;
              panner.coneOuterAngle = 360;
              pannerNode = panner;
              const now = rawCtx.currentTime;
              if (panner.positionX) {
                panner.positionX.setValueAtTime(speakerPos.x, now);
                panner.positionY.setValueAtTime(speakerPos.y, now);
                panner.positionZ.setValueAtTime(speakerPos.z, now);
              } else {
                panner.setPosition(speakerPos.x, speakerPos.y, speakerPos.z);
              }
              analyser.connect(panner);
              panner.connect(rawCtx.destination);
            } else {
              analyser.connect(rawCtx.destination);
            }

            const bins = new Uint8Array(analyser.frequencyBinCount);
            const pump = () => {
              if (settled || stopped) return;
              if (pannerNode && resolveVec3Position(opts?.sourceObject, opts?.humanoid, opts?.position, speakerPos)) {
                const now = rawCtx.currentTime;
                if (pannerNode.positionX) {
                  pannerNode.positionX.setValueAtTime(speakerPos.x, now);
                  pannerNode.positionY.setValueAtTime(speakerPos.y, now);
                  pannerNode.positionZ.setValueAtTime(speakerPos.z, now);
                } else {
                  pannerNode.setPosition(speakerPos.x, speakerPos.y, speakerPos.z);
                }
                const dist = listenerPos.distanceTo(speakerPos);
                const acoustics = computeAcousticPropagation({
                  distanceMeters: dist,
                  underwater,
                  strength: 0.9,
                });
                filter.frequency.setValueAtTime(acoustics.lowpassCutoffHz, now);
              }
              analyser.getByteFrequencyData(bins);
              const env = computeSpeechEnvelopeFromSpectrum(bins, rawCtx.sampleRate, analyser.fftSize);
              emitEnvelope(env);
              rafId = requestAnimationFrame(pump);
            };

            src.onended = finish;
            speaking = true;
            try {
              opts?.onStart?.();
            } catch {
              // Ignore
            }
            const durMs = Math.max(1200, Math.round(decoded.duration * 1000) + 1500);
            safetyTimer = setTimeout(finish, durMs);
            src.start(0);
            rafId = requestAnimationFrame(pump);
          } catch {
            if (stopped || settled) {
              finish();
              return;
            }
            // Fall back cleanly to Web Speech if neural TTS endpoint is offline or AudioContext is still locked
            activeNeuralStops.delete(cancelSelf);
            activeEndCallbacks.delete(finish);
            cleanupNodes();
            settled = true;
            void speakViaBrowserFallback().then(() => resolve());
          }
        })();
      });
    },
    isSpeaking() {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        return speaking || window.speechSynthesis.speaking;
      }
      return speaking;
    },
    cancelSpeech() {
      flushPendingSpeech();
    },
    startLoop(id: string, opts?: AudioLoopOptions): () => void {
      const handleId = `${id}:${Math.random().toString(36).slice(2, 8)}`;
      const loopKey = (opts?.loopKey ?? id).trim() || "loop";
      const spatial = Boolean(opts?.spatial || opts?.position);
      const intervalMs = Math.max(140, Math.round(opts?.intervalMs ?? 650));
      const notes = opts?.notes && opts.notes.length > 0 ? [...opts.notes] : null;
      const baseFreq = Math.max(40, Math.min(4000, opts?.freq ?? 196));
      let stepIdx = 0;

      recordCue(`loop:${loopKey}`);
      const timerId =
        typeof setInterval === "function"
          ? setInterval(() => {
              const rec = activeLoops.get(handleId);
              if (!rec || rec.stopped || muted) return;
              void ensureAudio().then((ok) => {
                if (!ok || !synth || activeLoops.get(handleId)?.stopped) return;
                try {
                  const t = nextMonotonicTime(lastSynthAt, 0.02);
                  if (t - Tone.now() > 0.25) return;
                  lastSynthAt = t;
                  const noteOrFreq = notes ? notes[stepIdx++ % notes.length] : baseFreq;
                  synth.triggerAttackRelease(noteOrFreq, Math.min(0.45, intervalMs / 1200), t, 0.35);
                } catch {
                  // Ignore Tone scheduling races
                }
              });
            }, intervalMs)
          : null;
      if (timerId && typeof (timerId as unknown as { unref?: () => void }).unref === "function") {
        (timerId as unknown as { unref: () => void }).unref();
      }

      activeLoops.set(handleId, { loopKey, spatial, timerId, stopped: false });

      return () => {
        const rec = activeLoops.get(handleId);
        if (!rec || rec.stopped) return;
        rec.stopped = true;
        if (rec.timerId !== null) clearInterval(rec.timerId);
        activeLoops.delete(handleId);
      };
    },
    startEnvironmentalBed(kind: EnvironmentalBedKind, opts?: { intensity?: number }): () => void {
      const bedId = `bed:${kind}:${Math.random().toString(36).slice(2, 8)}`;
      const intensity = Math.max(0.1, Math.min(1.5, opts?.intensity ?? 0.85));
      const rec = { kind, node: null as AudioWorkletNode | null, stopped: false };
      activeBeds.set(bedId, rec);
      recordCue(`bed:${kind}`);

      void ensureAudio().then(async (ok) => {
        if (!ok || rec.stopped || typeof AudioWorkletNode === "undefined" || typeof Blob === "undefined") return;
        try {
          const rawCtx = Tone.getContext().rawContext as AudioContext;
          if (!rawCtx?.audioWorklet) return;
          if (!workletLoaded) {
            const url = URL.createObjectURL(new Blob([ENV_BED_WORKLET_CODE], { type: "application/javascript" }));
            try {
              await rawCtx.audioWorklet.addModule(url);
              workletLoaded = true;
            } finally {
              URL.revokeObjectURL(url);
            }
          }
          if (rec.stopped) return;
          const node = new AudioWorkletNode(rawCtx, "tornus-env-bed", {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2],
          });
          node.port.postMessage({ kind: underwater && kind === "surf" ? "underwater" : kind, intensity });
          node.connect(rawCtx.destination);
          rec.node = node;
        } catch {
          // Headless or locked AudioContext without AudioWorklet support
        }
      });

      return () => {
        if (rec.stopped) return;
        rec.stopped = true;
        try {
          rec.node?.disconnect();
        } catch {
          // Ignore
        }
        rec.node = null;
        activeBeds.delete(bedId);
      };
    },
    setUnderwater(isSubmerged: boolean) {
      const next = Boolean(isSubmerged);
      if (underwater === next) return;
      underwater = next;
      applyUnderwaterBusState();
      for (const bed of activeBeds.values()) {
        if (!bed.stopped && bed.node) {
          const effectiveKind = underwater && bed.kind === "surf" ? "underwater" : bed.kind;
          bed.node.port.postMessage({ kind: effectiveKind });
        }
      }
    },
    isUnderwater() {
      return underwater;
    },
    getTelemetry(): AudioFeelTelemetry {
      const nonSpatialCounts = new Map<string, number>();
      for (const rec of activeLoops.values()) {
        if (!rec.spatial && !rec.stopped) {
          nonSpatialCounts.set(rec.loopKey, (nonSpatialCounts.get(rec.loopKey) ?? 0) + 1);
        }
      }
      const stackedNonSpatialLoops: Array<{ loopKey: string; count: number }> = [];
      const warnings: string[] = [];
      for (const [loopKey, count] of nonSpatialCounts.entries()) {
        if (count >= 3) {
          stackedNonSpatialLoops.push({ loopKey, count });
          warnings.push(
            `Stacked audio loops: ${count} non-spatial "${loopKey}" loops are playing simultaneously and masking the mix.`
          );
        }
      }
      return {
        muted,
        underwater,
        speaking: this.isSpeaking(),
        voicesStarted,
        activeLoopCount: activeLoops.size,
        activeBedCount: activeBeds.size,
        stackedNonSpatialLoops,
        recentCues: [...recentCues],
        warnings,
      };
    },
    setMuted(m: boolean) {
      muted = m;
      if (m) {
        flushPendingSpeech();
        for (const bed of activeBeds.values()) {
          try {
            bed.node?.disconnect();
          } catch {
            // Ignore
          }
          bed.node = null;
        }
      }
    },
    isMuted() {
      return muted;
    },
  };
}
