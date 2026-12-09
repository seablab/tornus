import * as Tone from "tone";
import type { TornusAudio } from "./types";

export function createTornusAudio(): TornusAudio {
  let unlocked = false;
  let muted = false;
  let synth: Tone.PolySynth | null = null;
  let impactSynth: Tone.MembraneSynth | null = null;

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
    speak(text: string, opts?: { pitch?: number; rate?: number }) {
      if (muted || typeof window === "undefined" || !("speechSynthesis" in window)) return;
      try {
        const utter = new SpeechSynthesisUtterance(text);
        utter.pitch = opts?.pitch ?? 1.0;
        utter.rate = opts?.rate ?? 1.02;
        utter.volume = 0.75;
        window.speechSynthesis.speak(utter);
      } catch {
        // Ignore TTS unavailability in headless browsers
      }
    },
    setMuted(m: boolean) {
      muted = m;
      if (m && typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    },
    isMuted() {
      return muted;
    },
  };
}
