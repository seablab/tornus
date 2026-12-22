import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface VoiceBlendWeight {
  voice: string;
  weight: number;
}

export interface TtsSynthesizeRequest {
  text: string;
  voice?: string;
  voiceBlend?: VoiceBlendWeight[];
  voiceStyle?: string;
  character?: string;
  rate?: number;
}

export interface TtsSynthesizeResult {
  wavBuffer: Buffer;
  provider: "kokoro" | "openai" | "elevenlabs" | "gemini";
  voiceLabel: string;
  sampleRate: number;
  cached: boolean;
  latencyMs: number;
}

export interface KokoroVoiceInfo {
  id: string;
  name: string;
  language: "en-us" | "en-gb";
  gender: "male" | "female";
  timbre: string;
}

export const KOKORO_VOICES: readonly KokoroVoiceInfo[] = [
  { id: "af_heart", name: "Heart", language: "en-us", gender: "female", timbre: "warm expressive American female" },
  { id: "af_bella", name: "Bella", language: "en-us", gender: "female", timbre: "bright articulate American female" },
  { id: "af_nicole", name: "Nicole", language: "en-us", gender: "female", timbre: "soft intimate American female" },
  { id: "af_sarah", name: "Sarah", language: "en-us", gender: "female", timbre: "clear conversational American female" },
  { id: "af_aoede", name: "Aoede", language: "en-us", gender: "female", timbre: "poised lyrical American female" },
  { id: "af_kore", name: "Kore", language: "en-us", gender: "female", timbre: "confident crisp American female" },
  { id: "af_alloy", name: "Alloy", language: "en-us", gender: "female", timbre: "neutral studio American female" },
  { id: "af_nova", name: "Nova", language: "en-us", gender: "female", timbre: "energetic modern American female" },
  { id: "af_sky", name: "Sky", language: "en-us", gender: "female", timbre: "light airy American female" },
  { id: "af_river", name: "River", language: "en-us", gender: "female", timbre: "calm reflective American female" },
  { id: "af_jessica", name: "Jessica", language: "en-us", gender: "female", timbre: "casual American female" },
  { id: "am_michael", name: "Michael", language: "en-us", gender: "male", timbre: "warm steady American baritone" },
  { id: "am_fenrir", name: "Fenrir", language: "en-us", gender: "male", timbre: "deep resonant dramatic American male" },
  { id: "am_puck", name: "Puck", language: "en-us", gender: "male", timbre: "lively witty expressive American tenor" },
  { id: "am_adam", name: "Adam", language: "en-us", gender: "male", timbre: "deep gravelly American narrator" },
  { id: "am_onyx", name: "Onyx", language: "en-us", gender: "male", timbre: "rich low-pitched American bass" },
  { id: "am_echo", name: "Echo", language: "en-us", gender: "male", timbre: "smooth measured American male" },
  { id: "am_eric", name: "Eric", language: "en-us", gender: "male", timbre: "friendly approachable American male" },
  { id: "am_liam", name: "Liam", language: "en-us", gender: "male", timbre: "youthful crisp American male" },
  { id: "am_santa", name: "Santa", language: "en-us", gender: "male", timbre: "jolly older booming American male" },
  { id: "bf_emma", name: "Emma", language: "en-gb", gender: "female", timbre: "refined British female" },
  { id: "bf_isabella", name: "Isabella", language: "en-gb", gender: "female", timbre: "warm cultured British female" },
  { id: "bf_alice", name: "Alice", language: "en-gb", gender: "female", timbre: "bright British female" },
  { id: "bf_lily", name: "Lily", language: "en-gb", gender: "female", timbre: "gentle British female" },
  { id: "bm_george", name: "George", language: "en-gb", gender: "male", timbre: "dignified elder statesman baritone" },
  { id: "bm_fable", name: "Fable", language: "en-gb", gender: "male", timbre: "theatrical storyteller British male" },
  { id: "bm_lewis", name: "Lewis", language: "en-gb", gender: "male", timbre: "calm scholarly British male" },
  { id: "bm_daniel", name: "Daniel", language: "en-gb", gender: "male", timbre: "crisp authoritative British male" },
] as const;

const VALID_KOKORO_IDS = new Set<string>(KOKORO_VOICES.map((v) => v.id));

function fnv1aHash(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * Encode mono Float32 PCM samples (`-1..1`) into a standard 16-bit PCM RIFF WAVE Buffer.
 * Pure-Node zero-dependency encoder so browser `AudioContext.decodeAudioData` decodes reliably everywhere.
 */
export function encodePcmFloat32ToWav(samples: Float32Array, sampleRate = 24000): Buffer {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);

  buf.write("RIFF", 0, 4, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, 4, "ascii");
  buf.write("fmt ", 12, 4, "ascii");
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write("data", 36, 4, "ascii");
  buf.writeUInt32LE(dataBytes, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const raw = samples[i];
    const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    buf.writeInt16LE(clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), offset);
    offset += 2;
  }
  return buf;
}

/**
 * Linearly blend multiple Kokoro 256-dim voice style vectors (`Float32Array` rows) using normalized positive weights.
 * Throws if inputs are empty or mismatched length so bad style tensors never silently corrupt inference.
 */
export function blendVoiceStyleVectors(
  entries: ReadonlyArray<{ vector: Float32Array; weight: number }>
): Float32Array {
  const valid = entries.filter((e) => e.vector.length > 0 && Number.isFinite(e.weight) && e.weight > 0);
  if (valid.length === 0) {
    throw new Error("blendVoiceStyleVectors requires at least one entry with positive finite weight.");
  }
  const len = valid[0].vector.length;
  let totalWeight = 0;
  for (const item of valid) {
    if (item.vector.length !== len) {
      throw new Error(`Voice style vector length mismatch: expected ${len}, got ${item.vector.length}.`);
    }
    totalWeight += item.weight;
  }
  const out = new Float32Array(len);
  for (const item of valid) {
    const w = item.weight / totalWeight;
    const vec = item.vector;
    for (let i = 0; i < len; i++) {
      out[i] += vec[i] * w;
    }
  }
  return out;
}

/**
 * Deterministically cast a character name / persona description into a distinct Kokoro voice or style blend
 * so multiple NPCs in the same scene automatically sound recognizably different with zero manual configuration.
 */
export function pickVoiceForCharacter(req: {
  voice?: string;
  voiceBlend?: VoiceBlendWeight[];
  voiceStyle?: string;
  character?: string;
  rate?: number;
}): { primaryVoice: string; blend: VoiceBlendWeight[]; speed: number; label: string } {
  const requestedSpeed = Number.isFinite(req.rate) ? Math.max(0.65, Math.min(1.5, req.rate!)) : undefined;

  if (Array.isArray(req.voiceBlend) && req.voiceBlend.length > 0) {
    const cleanBlend = req.voiceBlend
      .map((b) => ({ voice: String(b.voice || "").trim().toLowerCase(), weight: Number(b.weight) }))
      .filter((b) => VALID_KOKORO_IDS.has(b.voice) && Number.isFinite(b.weight) && b.weight > 0);
    if (cleanBlend.length > 0) {
      return {
        primaryVoice: cleanBlend[0].voice,
        blend: cleanBlend,
        speed: requestedSpeed ?? 1.0,
        label: cleanBlend.map((b) => `${b.voice}:${b.weight.toFixed(2)}`).join("+"),
      };
    }
  }

  const direct = String(req.voice ?? "").trim().toLowerCase();
  if (direct && VALID_KOKORO_IDS.has(direct)) {
    return {
      primaryVoice: direct,
      blend: [{ voice: direct, weight: 1 }],
      speed: requestedSpeed ?? 1.0,
      label: direct,
    };
  }

  const hint = `${req.character ?? ""} ${req.voiceStyle ?? ""} ${req.voice ?? ""}`.toLowerCase();

  // Character-aware semantic casting so iconic historical / theatrical personas land with fitting vocal character
  if (/\blincoln\b|\bpresident\b|\bstatesman\b|\bold\s+man\b|\belder\b/.test(hint)) {
    return {
      primaryVoice: "am_michael",
      blend: [
        { voice: "am_michael", weight: 0.62 },
        { voice: "bm_george", weight: 0.38 },
      ],
      speed: requestedSpeed ?? 0.93,
      label: "am_michael:0.62+bm_george:0.38",
    };
  }
  if (/\bcomedian\b|\bcomic\b|\bstand[- ]?up\b|\bwitty\b|\bquip\b|\bjester\b/.test(hint)) {
    return {
      primaryVoice: "am_puck",
      blend: [
        { voice: "am_puck", weight: 0.78 },
        { voice: "am_eric", weight: 0.22 },
      ],
      speed: requestedSpeed ?? 1.07,
      label: "am_puck:0.78+am_eric:0.22",
    };
  }

  const wantsBritish = /\bbritish\b|\benglish\b|\blondon\b|\bvictorian\b|\bmedieval\b|\bshakespeare\b|\bqueen\b|\bking\b|\blord\b|\blady\b|\bbutler\b/.test(hint);
  const wantsFemale = /\bfemale\b|\bwoman\b|\bgirl\b|\blady\b|\bqueen\b|\bmother\b|\bsister\b|\bactress\b|\bmarie\b|\bcleopatra\b|\bada\b|\bamelia\b|\bsarah\b|\bemma\b|\belizabeth\b/.test(hint);
  const wantsMale = /\bmale\b|\bman\b|\bboy\b|\bguard\b|\bsoldier\b|\bking\b|\bprofessor\b|\bfather\b|\bbrother\b|\bdoctor\b|\bknight\b|\brobot\b/.test(hint);
  const wantsDeep = /\bdeep\b|\bbaritone\b|\bbass\b|\bgravell?y\b|\bbooming\b|\bcommander\b|\bgeneral\b|\bvillain\b/.test(hint);

  let pool: string[];
  if (wantsFemale && !wantsMale) {
    pool = wantsBritish ? ["bf_emma", "bf_isabella", "bf_alice"] : ["af_heart", "af_bella", "af_sarah", "af_aoede", "af_kore"];
  } else if (wantsDeep) {
    pool = wantsBritish ? ["bm_george", "bm_daniel"] : ["am_fenrir", "am_onyx", "am_adam", "am_michael"];
  } else if (wantsMale) {
    pool = wantsBritish ? ["bm_fable", "bm_george", "bm_lewis", "bm_daniel"] : ["am_michael", "am_puck", "am_fenrir", "am_eric", "am_echo"];
  } else {
    pool = ["af_heart", "am_michael", "af_bella", "am_puck", "bm_george", "bf_emma", "am_fenrir", "af_sarah"];
  }

  const picked = pool[fnv1aHash(hint.trim() || "default") % pool.length];
  return {
    primaryVoice: picked,
    blend: [{ voice: picked, weight: 1 }],
    speed: requestedSpeed ?? 1.0,
    label: picked,
  };
}

interface KokoroInstanceLike {
  model: (inputs: Record<string, unknown>) => Promise<{ waveform: { data: Float32Array } }>;
  tokenizer: (phonemes: string, opts?: { truncation?: boolean }) => { input_ids: { dims: number[] } };
  generate: (text: string, opts?: { voice?: string; speed?: number }) => Promise<{ audio: Float32Array; sampling_rate: number }>;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

/**
 * Local-first Neural TTS Engine for Tornus Mode 1/2:
 * - Zero custom hosting: lazily loads Apache-2.0 `kokoro-js` (`onnx-community/Kokoro-82M-v1.0-ONNX` q8)
 *   straight from Hugging Face's public hub into local cache on first speech synthesis call.
 * - Supports 28 bundled voices + continuous 256-dim style-tensor voice blending (`voiceBlend`).
 * - Optional cloud override (`OPENAI_API_KEY` or `ELEVENLABS_API_KEY` if explicitly configured via env).
 * - Disk-caches synthesized WAV files in `<cacheRoot>/.tornus-cache/tts/` for instant zero-latency replays.
 */
export class TornusTtsEngine {
  private readonly cacheDir: string;
  private readonly voiceVectorCache = new Map<string, Float32Array>();
  private kokoroPromise: Promise<KokoroInstanceLike> | null = null;
  private transformersTensorCtor: (new (dtype: string, data: Float32Array, dims: number[]) => unknown) | null = null;
  private phonemizeFn: ((text: string, lang: string) => Promise<string[]>) | null = null;
  private serializeQueue: Promise<void> = Promise.resolve();

  constructor(rootDir: string) {
    this.cacheDir = path.join(rootDir, ".tornus-cache", "tts");
  }

  listVoices(): readonly KokoroVoiceInfo[] {
    return KOKORO_VOICES;
  }

  private getCachePath(key: string): string {
    const hash = crypto.createHash("sha256").update(key).digest("hex").slice(0, 24);
    return path.join(this.cacheDir, `${hash}.wav`);
  }

  private loadBundledKokoroVoiceData(voiceId: string): Float32Array {
    const cached = this.voiceVectorCache.get(voiceId);
    if (cached) return cached;
    const binPath = path.resolve(REPO_ROOT, "node_modules", "kokoro-js", "voices", `${voiceId}.bin`);
    const buf = fs.readFileSync(binPath);
    const view = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
    const copy = new Float32Array(view);
    this.voiceVectorCache.set(voiceId, copy);
    return copy;
  }

  private async ensureKokoro(): Promise<KokoroInstanceLike> {
    if (this.kokoroPromise) return this.kokoroPromise;
    this.kokoroPromise = (async () => {
      const hfCacheDir = path.join(this.cacheDir, "models");
      fs.mkdirSync(hfCacheDir, { recursive: true });
      const transformersMod = (await import("@huggingface/transformers")) as unknown as {
        env: { cacheDir?: string; allowLocalModels?: boolean };
        Tensor: new (dtype: string, data: Float32Array, dims: number[]) => unknown;
      };
      if (transformersMod.env) {
        transformersMod.env.cacheDir = hfCacheDir;
      }
      this.transformersTensorCtor = transformersMod.Tensor;

      try {
        const phonMod = (await import("phonemizer")) as unknown as {
          phonemize?: (text: string, lang: string) => Promise<string[]>;
        };
        this.phonemizeFn = phonMod.phonemize ?? null;
      } catch {
        this.phonemizeFn = null;
      }

      const kokoroMod = (await import("kokoro-js")) as unknown as {
        KokoroTTS: {
          from_pretrained: (
            modelId: string,
            opts: { dtype: string; device: string }
          ) => Promise<KokoroInstanceLike>;
        };
      };
      return kokoroMod.KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {
        dtype: "q8",
        device: "cpu",
      });
    })().catch((err) => {
      this.kokoroPromise = null;
      throw err;
    });
    return this.kokoroPromise;
  }

  private async synthesizeWithKokoro(
    text: string,
    cast: { primaryVoice: string; blend: VoiceBlendWeight[]; speed: number }
  ): Promise<{ wavBuffer: Buffer; sampleRate: number }> {
    const tts = await this.ensureKokoro();

    // Fast path for single standard voice: delegate directly to kokoro-js built-in text normalizer & phonemizer
    if (cast.blend.length <= 1 || !this.transformersTensorCtor || !this.phonemizeFn) {
      const raw = await tts.generate(text, {
        voice: cast.primaryVoice,
        speed: cast.speed,
      });
      const sampleRate = raw.sampling_rate || 24000;
      return {
        wavBuffer: encodePcmFloat32ToWav(raw.audio, sampleRate),
        sampleRate,
      };
    }

    // Blended voice-vector path: interpolate bundled 510x256 Float32 style tensors and invoke the ONNX model directly
    const langCode = cast.primaryVoice.startsWith("b") ? "en" : "en-us";
    const cleaned = text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
    const ipaParts = await this.phonemizeFn(cleaned, langCode);
    const phonemes = ipaParts
      .join(" ")
      .replace(/ʲ/g, "j")
      .replace(/r/g, "ɹ")
      .replace(/x/g, "k")
      .replace(/ɬ/g, "l")
      .trim();

    const { input_ids } = tts.tokenizer(phonemes || cleaned, { truncation: true });
    const seqLen = input_ids.dims[input_ids.dims.length - 1] ?? 2;
    const rowIdx = Math.min(Math.max(seqLen - 2, 0), 509);
    const rowOffset = rowIdx * 256;

    const styleInputs = cast.blend.map((b) => {
      const full = this.loadBundledKokoroVoiceData(b.voice);
      return {
        vector: full.slice(rowOffset, rowOffset + 256),
        weight: b.weight,
      };
    });
    const blendedStyle = blendVoiceStyleVectors(styleInputs);
    const TensorCtor = this.transformersTensorCtor;
    const { waveform } = await tts.model({
      input_ids,
      style: new TensorCtor("float32", blendedStyle, [1, 256]),
      speed: new TensorCtor("float32", new Float32Array([cast.speed]), [1]),
    });
    return {
      wavBuffer: encodePcmFloat32ToWav(waveform.data, 24000),
      sampleRate: 24000,
    };
  }

  private async tryCloudTts(
    text: string,
    cast: { primaryVoice: string; speed: number; label: string }
  ): Promise<{ wavBuffer: Buffer; provider: "openai" | "elevenlabs"; sampleRate: number } | null> {
    const mode = (process.env.TORNUS_TTS_PROVIDER ?? "auto").trim().toLowerCase();
    if (mode === "kokoro") return null;

    // Optional OpenAI TTS override (only when user explicitly configures OPENAI_API_KEY and enables cloud or auto+key)
    const openaiKey = process.env.OPENAI_API_KEY?.trim();
    if (openaiKey && (mode === "openai" || (mode === "auto" && process.env.TORNUS_PREFER_CLOUD_TTS === "1"))) {
      const voiceMap: Record<string, string> = {
        am_michael: "onyx",
        am_fenrir: "onyx",
        bm_george: "echo",
        am_puck: "ash",
        af_heart: "coral",
        af_bella: "nova",
        bf_emma: "shimmer",
      };
      const resp = await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${openaiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: process.env.TORNUS_OPENAI_TTS_MODEL?.trim() || "gpt-4o-mini-tts",
          voice: voiceMap[cast.primaryVoice] ?? "onyx",
          input: text,
          response_format: "wav",
          speed: cast.speed,
        }),
      });
      if (resp.ok) {
        const arr = Buffer.from(await resp.arrayBuffer());
        return { wavBuffer: arr, provider: "openai", sampleRate: 24000 };
      }
    }

    return null;
  }

  /**
   * Synthesize spoken text into a 16-bit PCM WAV Buffer with disk caching and serialized ONNX execution.
   */
  async synthesize(req: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
    const t0 = performance.now();
    const cleanText = String(req.text ?? "").replace(/\s+/g, " ").trim().slice(0, 650);
    if (!cleanText) {
      throw new Error("TTS text must be non-empty.");
    }

    const cast = pickVoiceForCharacter(req);
    const providerHint = (process.env.TORNUS_TTS_PROVIDER ?? "auto").trim().toLowerCase();
    const cacheKey = JSON.stringify({ v: 1, providerHint, text: cleanText, label: cast.label, speed: Number(cast.speed.toFixed(2)) });
    const cachePath = this.getCachePath(cacheKey);

    if (fs.existsSync(cachePath)) {
      const wavBuffer = fs.readFileSync(cachePath);
      return {
        wavBuffer,
        provider: "kokoro",
        voiceLabel: cast.label,
        sampleRate: 24000,
        cached: true,
        latencyMs: Math.round(performance.now() - t0),
      };
    }

    // Serialize ONNX synthesis calls so parallel NPC lines never contend on native threads
    let result!: TtsSynthesizeResult;
    const run = this.serializeQueue.then(async () => {
      if (fs.existsSync(cachePath)) {
        const wavBuffer = fs.readFileSync(cachePath);
        result = {
          wavBuffer,
          provider: "kokoro",
          voiceLabel: cast.label,
          sampleRate: 24000,
          cached: true,
          latencyMs: Math.round(performance.now() - t0),
        };
        return;
      }

      const cloud = await this.tryCloudTts(cleanText, cast).catch(() => null);
      if (cloud) {
        fs.mkdirSync(this.cacheDir, { recursive: true });
        fs.writeFileSync(cachePath, cloud.wavBuffer);
        result = {
          wavBuffer: cloud.wavBuffer,
          provider: cloud.provider,
          voiceLabel: cast.label,
          sampleRate: cloud.sampleRate,
          cached: false,
          latencyMs: Math.round(performance.now() - t0),
        };
        return;
      }

      const local = await this.synthesizeWithKokoro(cleanText, cast);
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(cachePath, local.wavBuffer);
      result = {
        wavBuffer: local.wavBuffer,
        provider: "kokoro",
        voiceLabel: cast.label,
        sampleRate: local.sampleRate,
        cached: false,
        latencyMs: Math.round(performance.now() - t0),
      };
    });

    this.serializeQueue = run.catch(() => undefined);
    await run;
    return result;
  }
}
