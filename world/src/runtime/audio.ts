import * as Tone from "tone";
import type {
  AudioFeelTelemetry,
  AudioLoopOptions,
  ComputedContactFoleyProfile,
  ContactFoleyOptions,
  SpeakOptions,
  TornusAudio,
} from "./types";

function foleyHash01(seed: number): number {
  let h = Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  h = Math.imul((h ^ (h >>> 13)) >>> 0, 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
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
    // Loaded sole/clamp damps the ring and shifts energy downward under pressure
    baseFreqHz *= 0.76 - 0.12 * pressure;
    decaySec *= Math.max(0.28, 0.72 - 0.42 * pressure);
    filterCutoffHz *= 0.62;
    noiseWeight *= 0.45;
  } else if (phase === "slip") {
    // Tangential scrape/scuff driven by slip velocity and normal load
    baseFreqHz *= 1.15 + 0.25 * slipNorm;
    decaySec = Math.min(0.42, 0.09 + 0.22 * slipNorm) * (1 + 0.09 * jitterA);
    filterCutoffHz *= 1.12 + 0.45 * slipNorm;
    membraneWeight *= 0.22;
    noiseWeight = Math.min(1, 0.55 + 0.45 * Math.max(0.2, slipNorm));
  } else if (phase === "release") {
    // Crisp unloading / toe-off / latch release
    baseFreqHz *= 1.24;
    decaySec *= 0.52;
    filterCutoffHz *= 1.08;
    membraneWeight *= 0.45;
    noiseWeight *= 0.7;
  }

  // Inverse-distance level rolloff + high-frequency air/obstruction absorption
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

export function createTornusAudio(): TornusAudio {
  let unlocked = false;
  let muted = false;
  let speaking = false;
  let activeEndCallbacks = new Set<() => void>();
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

  function flushPendingSpeech(): void {
    speaking = false;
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
      if (!synth) {
        synth = new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: "triangle" },
          envelope: { attack: 0.02, decay: 0.25, sustain: 0.1, release: 0.6 },
        }).toDestination();
        synth.volume.value = -14;
      }
      if (!impactSynth) {
        impactSynth = new Tone.MembraneSynth({
          pitchDecay: 0.06,
          octaves: 4,
          envelope: { attack: 0.005, decay: 0.28, sustain: 0.01, release: 0.4 },
        }).toDestination();
        impactSynth.volume.value = -10;
      }
      if (!foleyFilter) {
        foleyFilter = new Tone.Filter({
          type: "lowpass",
          frequency: 2200,
          Q: 1.1,
        }).toDestination();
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
          // Throttle simultaneous collision storms so monophonic MembraneSynth never throws or queues stale bangs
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
            foleyFilter.frequency.setValueAtTime(profile.filterCutoffHz, t);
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
    speak(text: string, opts?: SpeakOptions): Promise<void> {
      const clean = String(text ?? "").trim();
      if (clean) recordCue(`speech:${clean.slice(0, 20)}`);
      if (!clean || muted || typeof window === "undefined" || !("speechSynthesis" in window)) {
        try {
          opts?.onStart?.();
          opts?.onEnd?.();
        } catch {
          // Ignore
        }
        return Promise.resolve();
      }
      if (opts?.interrupt) {
        flushPendingSpeech();
      }
      return new Promise<void>((resolve) => {
        let settled = false;
        let safetyTimer: ReturnType<typeof setTimeout> | null = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (safetyTimer) {
            clearTimeout(safetyTimer);
            safetyTimer = null;
          }
          activeEndCallbacks.delete(finish);
          speaking = activeEndCallbacks.size > 0;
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
          utter.volume = 0.75;
          activeEndCallbacks.add(finish);
          utter.onstart = () => {
            speaking = true;
            try {
              opts?.onStart?.();
            } catch {
              // Ignore
            }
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
        speaking: this.isSpeaking(),
        voicesStarted,
        activeLoopCount: activeLoops.size,
        stackedNonSpatialLoops,
        recentCues: [...recentCues],
        warnings,
      };
    },
    setMuted(m: boolean) {
      muted = m;
      if (m) {
        flushPendingSpeech();
      }
    },
    isMuted() {
      return muted;
    },
  };
}
