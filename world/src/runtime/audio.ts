import * as Tone from "tone";
import type { SpeakOptions, TornusAudio } from "./types";

export function createTornusAudio(): TornusAudio {
  let unlocked = false;
  let muted = false;
  let speaking = false;
  let activeEndCallbacks = new Set<() => void>();
  let synth: Tone.PolySynth | null = null;
  let impactSynth: Tone.MembraneSynth | null = null;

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
      void ensureAudio().then((ok) => {
        if (!ok || !synth) return;
        const now = Tone.now();
        synth.triggerAttackRelease("C5", "16n", now);
        synth.triggerAttackRelease("E5", "16n", now + 0.06);
        synth.triggerAttackRelease("G5", "8n", now + 0.12);
        synth.triggerAttackRelease("B5", "4n", now + 0.18);
      });
    },
    playBeep(freq = 660, duration = 0.12) {
      void ensureAudio().then((ok) => {
        if (!ok || !synth) return;
        synth.triggerAttackRelease(freq, duration);
      });
    },
    playImpact(strength = 0.8) {
      void ensureAudio().then((ok) => {
        if (!ok || !impactSynth) return;
        const clamped = Math.max(0.15, Math.min(1.0, strength));
        impactSynth.volume.value = -18 + clamped * 12;
        impactSynth.triggerAttackRelease(55 + clamped * 45, "8n");
      });
    },
    playChime(notes = ["D5", "F#5", "A5"]) {
      void ensureAudio().then((ok) => {
        if (!ok || !synth) return;
        const now = Tone.now();
        notes.forEach((n, i) => synth!.triggerAttackRelease(n, "8n", now + i * 0.07));
      });
    },
    speak(text: string, opts?: SpeakOptions): Promise<void> {
      const clean = String(text ?? "").trim();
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
