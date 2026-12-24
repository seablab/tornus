import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface VoiceBlendWeight {
  voice: string;
  weight: number;
}

export type SupportedTtsLanguage =
  | "en-us"
  | "en-gb"
  | "la"
  | "la-eccl"
  | "it"
  | "es"
  | "fr"
  | "pt"
  | "de"
  | "cy"
  | "ja"
  | "zh"
  | "hi";

export const SUPPORTED_TTS_LANGUAGES: readonly SupportedTtsLanguage[] = [
  "en-us",
  "en-gb",
  "la",
  "la-eccl",
  "it",
  "es",
  "fr",
  "pt",
  "de",
  "cy",
  "ja",
  "zh",
  "hi",
] as const;

export interface VisemeKeyframe {
  /** Timestamp in seconds from clip start. */
  t: number;
  /** Normalized overall RMS loudness `0..1`. */
  amplitude: number;
  /** Jaw open factor `0..1`. */
  jawOpen: number;
  /** Open vowel `/a, ɑ/` energy `0..1`. */
  aa: number;
  /** Spread high-formant vowel `/i, e/` energy `0..1`. */
  ee: number;
  /** Rounded low-formant vowel `/o, u/` energy `0..1`. */
  ou: number;
  /** True when frame energy exceeds voice-activity threshold. */
  speaking: boolean;
}

export interface VisemeTimeline {
  fps: number;
  durationSec: number;
  sampleRate: number;
  frames: VisemeKeyframe[];
}

export interface TtsSynthesizeRequest {
  text: string;
  voice?: string;
  voiceBlend?: VoiceBlendWeight[];
  voiceStyle?: string;
  character?: string;
  /** Language tag: `"en-us"`, `"en-gb"`, `"la"` (Classical Latin), `"la-eccl"`, `"it"`, `"es"`, `"fr"`, `"pt"`, `"de"`, `"cy"` (Welsh), etc. */
  language?: string;
  /** Optional explicit Kokoro-compatible IPA phoneme string (bypasses G2P for custom/constructed/historical languages). */
  phonemes?: string;
  rate?: number;
  /** Frame rate for engine-neutral lip-sync viseme timeline extraction (default `30` fps). */
  visemeFps?: number;
}

export interface TtsSynthesizeResult {
  hash: string;
  wavBuffer: Buffer;
  diskPath: string;
  audioUrl: string;
  visemesUrl: string;
  visemes: VisemeTimeline;
  provider: "kokoro" | "openai" | "elevenlabs" | "gemini";
  voiceLabel: string;
  language: string;
  phonemes?: string;
  sampleRate: number;
  durationSec: number;
  cached: boolean;
  latencyMs: number;
}

export interface KokoroVoiceInfo {
  id: string;
  name: string;
  language: "en-us" | "en-gb" | "it" | "es" | "fr" | "pt" | "hi" | "ja" | "zh";
  gender: "male" | "female";
  timbre: string;
}

export const KOKORO_VOICES: readonly KokoroVoiceInfo[] = [
  // American English (20)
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
  // British English (8)
  { id: "bf_emma", name: "Emma", language: "en-gb", gender: "female", timbre: "refined British female" },
  { id: "bf_isabella", name: "Isabella", language: "en-gb", gender: "female", timbre: "warm cultured British female" },
  { id: "bf_alice", name: "Alice", language: "en-gb", gender: "female", timbre: "bright British female" },
  { id: "bf_lily", name: "Lily", language: "en-gb", gender: "female", timbre: "gentle British female" },
  { id: "bm_george", name: "George", language: "en-gb", gender: "male", timbre: "dignified elder statesman baritone" },
  { id: "bm_fable", name: "Fable", language: "en-gb", gender: "male", timbre: "theatrical storyteller British male" },
  { id: "bm_lewis", name: "Lewis", language: "en-gb", gender: "male", timbre: "calm scholarly British male" },
  { id: "bm_daniel", name: "Daniel", language: "en-gb", gender: "male", timbre: "crisp authoritative British male" },
  // Italian / Latin-ready Romance voices (2)
  { id: "im_nicola", name: "Nicola", language: "it", gender: "male", timbre: "crisp resonant Italian/Latin male baritone" },
  { id: "if_sara", name: "Sara", language: "it", gender: "female", timbre: "clear expressive Italian/Latin female" },
  // Spanish (3)
  { id: "em_alex", name: "Alex", language: "es", gender: "male", timbre: "steady Spanish male" },
  { id: "em_santa", name: "Santa ES", language: "es", gender: "male", timbre: "deep theatrical Spanish male" },
  { id: "ef_dora", name: "Dora", language: "es", gender: "female", timbre: "bright Spanish female" },
  // French (1)
  { id: "ff_siwis", name: "Siwis", language: "fr", gender: "female", timbre: "articulate French female" },
  // Portuguese (3)
  { id: "pm_alex", name: "Alex PT", language: "pt", gender: "male", timbre: "steady Portuguese male" },
  { id: "pm_santa", name: "Santa PT", language: "pt", gender: "male", timbre: "deep Portuguese male" },
  { id: "pf_dora", name: "Dora PT", language: "pt", gender: "female", timbre: "warm Portuguese female" },
  // Hindi (4)
  { id: "hm_omega", name: "Omega", language: "hi", gender: "male", timbre: "deep Hindi male" },
  { id: "hm_psi", name: "Psi", language: "hi", gender: "male", timbre: "clear Hindi male" },
  { id: "hf_alpha", name: "Alpha", language: "hi", gender: "female", timbre: "bright Hindi female" },
  { id: "hf_beta", name: "Beta", language: "hi", gender: "female", timbre: "warm Hindi female" },
  // Japanese (5)
  { id: "jm_kumo", name: "Kumo", language: "ja", gender: "male", timbre: "measured Japanese male" },
  { id: "jf_alpha", name: "Alpha JA", language: "ja", gender: "female", timbre: "clear Japanese female" },
  { id: "jf_gongitsune", name: "Gongitsune", language: "ja", gender: "female", timbre: "storyteller Japanese female" },
  { id: "jf_nezumi", name: "Nezumi", language: "ja", gender: "female", timbre: "lively Japanese female" },
  { id: "jf_tebukuro", name: "Tebukuro", language: "ja", gender: "female", timbre: "soft Japanese female" },
  // Mandarin Chinese (8)
  { id: "zm_yunjian", name: "Yunjian", language: "zh", gender: "male", timbre: "strong Mandarin male" },
  { id: "zm_yunxi", name: "Yunxi", language: "zh", gender: "male", timbre: "clear Mandarin male" },
  { id: "zm_yunxia", name: "Yunxia", language: "zh", gender: "male", timbre: "lively Mandarin male" },
  { id: "zm_yunyang", name: "Yunyang", language: "zh", gender: "male", timbre: "authoritative Mandarin male" },
  { id: "zf_xiaobei", name: "Xiaobei", language: "zh", gender: "female", timbre: "warm Mandarin female" },
  { id: "zf_xiaoni", name: "Xiaoni", language: "zh", gender: "female", timbre: "bright Mandarin female" },
  { id: "zf_xiaoxiao", name: "Xiaoxiao", language: "zh", gender: "female", timbre: "expressive Mandarin female" },
  { id: "zf_xiaoyi", name: "Xiaoyi", language: "zh", gender: "female", timbre: "gentle Mandarin female" },
] as const;

const VALID_KOKORO_IDS = new Set<string>(KOKORO_VOICES.map((v) => v.id));

/** Verified Kokoro-82M v1.0 IPA token alphabet (checked against onnx-community/Kokoro-82M-v1.0-ONNX tokenizer.json). */
const KOKORO_IPA_VOCAB = new Set(
  Array.from(
    `$ ;:,.!?—…"()“”\u0303ʣʥʦʨᵝꭧAIOQSTWYᵊabcdefhijklmnopqrstuvwxyzɑɐɒæβɔɕçɖðʤəɚɛɜɟɡɥɨɪʝɯɰŋɳɲɴøɸθœɹɾɻʁɽʂʃʈʧʊʋʌɣɤχʎʒʔˈˌːʰʲ↓→↗↘ᵻ`
  )
);

function fnv1aHash(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** Normalize user-supplied language strings (e.g., "Classical Latin", "latin", "la", "Welsh", "it-IT") into canonical codes. */
export function normalizeTtsLanguage(raw?: string): SupportedTtsLanguage {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s || s === "en" || s === "en-us" || s === "english" || s === "american") return "en-us";
  if (s === "en-gb" || s === "british" || s === "uk") return "en-gb";
  if (s === "la-eccl" || s === "ecclesiastical latin" || s === "church latin") return "la-eccl";
  if (s === "la" || s === "lat" || s === "latin" || s === "classical latin" || s === "la-class") return "la";
  if (s.startsWith("it") || s === "italian") return "it";
  if (s.startsWith("es") || s === "spanish") return "es";
  if (s.startsWith("fr") || s === "french") return "fr";
  if (s.startsWith("pt") || s === "portuguese") return "pt";
  if (s.startsWith("de") || s === "german") return "de";
  if (s.startsWith("cy") || s === "welsh" || s === "brythonic" || s === "cymraeg") return "cy";
  if (s.startsWith("ja") || s === "japanese") return "ja";
  if (s.startsWith("zh") || s === "chinese" || s === "mandarin") return "zh";
  if (s.startsWith("hi") || s === "hindi") return "hi";
  return "en-us";
}

/** Filter any IPA string down to characters accepted natively by Kokoro-82M's tokenizer. */
export function sanitizeKokoroIpa(ipa: string): string {
  let out = "";
  for (const ch of ipa) {
    if (ch === "g") out += "ɡ"; // ASCII g -> IPA script ɡ
    else if (KOKORO_IPA_VOCAB.has(ch)) out += ch;
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Insert Latin primary stress (`ˈ`) on penultimate (heavy or 2-syllable) or antepenultimate vowel nucleus. */
function markLatinStress(wordIpa: string): string {
  const nuclei: Array<{ start: number; end: number; heavy: boolean }> = [];
  const vowelRe = /(?:aɪ|ɔɪ|aʊ|eʊ|[aeiouɛɔ]ː?)/g;
  let m: RegExpExecArray | null;
  while ((m = vowelRe.exec(wordIpa)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    const isLong = m[0].length > 1;
    // Count consonants before next vowel to detect heavy closed syllable
    let cCount = 0;
    let p = end;
    while (p < wordIpa.length && !/[aeiouɛɔ]/.test(wordIpa[p])) {
      if (/[pbtdkɡfvszʃʒmnŋɲɾrjlwhxʧʤʦʣ]/.test(wordIpa[p])) cCount++;
      p++;
    }
    nuclei.push({ start, end, heavy: isLong || cCount >= 2 });
  }
  if (nuclei.length < 2) return wordIpa;
  const targetIdx =
    nuclei.length === 2 ? 0 : nuclei[nuclei.length - 2].heavy ? nuclei.length - 2 : nuclei.length - 3;
  const pos = Math.max(0, nuclei[targetIdx].start);
  return `${wordIpa.slice(0, pos)}ˈ${wordIpa.slice(pos)}`;
}

function transcribeLatinWord(rawWord: string, ecclesiastical: boolean): string {
  const w = rawWord
    .toLowerCase()
    .replace(/æ/g, "ae")
    .replace(/œ/g, "oe");
  let out = "";
  let i = 0;
  const isVowel = (ch: string | undefined) => Boolean(ch && /[aeiouyāēīōūăĕĭŏŭ]/.test(ch));

  while (i < w.length) {
    const ch = w[i];
    const next = w[i + 1] ?? "";
    const pair = ch + next;

    // Macrons (long vowels)
    if (ch === "ā") { out += "aː"; i++; continue; }
    if (ch === "ē") { out += "eː"; i++; continue; }
    if (ch === "ī") { out += "iː"; i++; continue; }
    if (ch === "ō") { out += "oː"; i++; continue; }
    if (ch === "ū") { out += "uː"; i++; continue; }

    // Diphthongs
    if (pair === "ae") { out += ecclesiastical ? "ɛ" : "aɪ"; i += 2; continue; }
    if (pair === "oe") { out += ecclesiastical ? "ɛ" : "ɔɪ"; i += 2; continue; }
    if (pair === "au") { out += "aʊ"; i += 2; continue; }
    if (pair === "eu") { out += "eʊ"; i += 2; continue; }

    // Digraphs
    if (pair === "qu") { out += "kw"; i += 2; continue; }
    if (pair === "gu" && isVowel(w[i + 2])) { out += "ɡw"; i += 2; continue; }
    if (pair === "ph") { out += ecclesiastical ? "f" : "pʰ"; i += 2; continue; }
    if (pair === "th") { out += ecclesiastical ? "t" : "tʰ"; i += 2; continue; }
    if (pair === "ch") { out += ecclesiastical ? "k" : "kʰ"; i += 2; continue; }
    if (pair === "gn") { out += ecclesiastical ? "ɲ" : "ŋn"; i += 2; continue; }
    if (ecclesiastical && pair === "sc" && (w[i + 2] === "e" || w[i + 2] === "i" || w[i + 2] === "y")) {
      out += "ʃ"; i += 2; continue;
    }
    if (ecclesiastical && pair === "ti" && isVowel(w[i + 2]) && w[i - 1] !== "s" && w[i - 1] !== "t" && w[i - 1] !== "x") {
      out += "ʦi"; i += 2; continue;
    }

    // Consonants & single vowels
    if (ch === "c") {
      const front = next === "e" || next === "i" || next === "y" || w.slice(i + 1, i + 3) === "ae" || w.slice(i + 1, i + 3) === "oe";
      out += ecclesiastical && front ? "ʧ" : "k";
      i++;
      continue;
    }
    if (ch === "g") {
      const front = next === "e" || next === "i" || next === "y";
      out += ecclesiastical && front ? "ʤ" : "ɡ";
      i++;
      continue;
    }
    if (ch === "v") { out += ecclesiastical ? "v" : "w"; i++; continue; }
    if (ch === "j" || (ch === "i" && i === 0 && isVowel(next))) { out += "j"; i++; continue; }
    if (ch === "x") { out += "ks"; i++; continue; }
    if (ch === "z") { out += "ʣ"; i++; continue; }
    if (ch === "r") { out += "ɾ"; i++; continue; }
    if (ch === "h") { if (!ecclesiastical) out += "h"; i++; continue; }
    if (ch === "n" && (next === "c" || next === "g" || next === "q")) { out += "ŋ"; i++; continue; }
    if (ch === "y") { out += "y"; i++; continue; }
    if (/[abdefiklmnopstuw]/.test(ch)) { out += ch; i++; continue; }
    i++;
  }
  return markLatinStress(out);
}

function transcribeRomanceOrCelticWord(rawWord: string, lang: SupportedTtsLanguage): string {
  const w = rawWord.toLowerCase();
  let out = "";
  let i = 0;

  if (lang === "it") {
    while (i < w.length) {
      const c = w[i];
      const n = w[i + 1] ?? "";
      const p = c + n;
      if (p === "ch") { out += "k"; i += 2; continue; }
      if (p === "gh") { out += "ɡ"; i += 2; continue; }
      if (w.slice(i, i + 3) === "gli") { out += "ʎi"; i += 3; continue; }
      if (p === "gn") { out += "ɲ"; i += 2; continue; }
      if (w.slice(i, i + 3) === "sci" || w.slice(i, i + 3) === "sce") { out += "ʃ" + w[i + 2]; i += 3; continue; }
      if (p === "qu") { out += "kw"; i += 2; continue; }
      if (c === "c" && (n === "e" || n === "i")) { out += "ʧ"; i++; continue; }
      if (c === "g" && (n === "e" || n === "i")) { out += "ʤ"; i++; continue; }
      if (c === "c") { out += "k"; i++; continue; }
      if (c === "g") { out += "ɡ"; i++; continue; }
      if (c === "z") { out += "ʦ"; i++; continue; }
      if (c === "r") { out += "ɾ"; i++; continue; }
      if (c === "h") { i++; continue; }
      if (c === "à") { out += "ˈa"; i++; continue; }
      if (c === "è" || c === "é") { out += "ˈɛ"; i++; continue; }
      if (c === "ì") { out += "ˈi"; i++; continue; }
      if (c === "ò" || c === "ó") { out += "ˈɔ"; i++; continue; }
      if (c === "ù") { out += "ˈu"; i++; continue; }
      if (/[abdefiklmnopstuvw]/.test(c)) out += c;
      i++;
    }
    return out;
  }

  if (lang === "es" || lang === "pt") {
    while (i < w.length) {
      const c = w[i];
      const n = w[i + 1] ?? "";
      const p = c + n;
      if (p === "ch") { out += lang === "pt" ? "ʃ" : "ʧ"; i += 2; continue; }
      if (p === "ll") { out += "j"; i += 2; continue; }
      if (p === "lh") { out += "ʎ"; i += 2; continue; }
      if (p === "nh" || c === "ñ") { out += "ɲ"; i += c === "ñ" ? 1 : 2; continue; }
      if (p === "qu") { out += "k"; i += 2; continue; }
      if (p === "rr") { out += "r"; i += 2; continue; }
      if (c === "c" && (n === "e" || n === "i")) { out += "s"; i++; continue; }
      if (c === "c") { out += "k"; i++; continue; }
      if (c === "j" || (lang === "es" && c === "g" && (n === "e" || n === "i"))) { out += lang === "pt" ? "ʒ" : "x"; i++; continue; }
      if (c === "g") { out += "ɡ"; i++; continue; }
      if (c === "h") { i++; continue; }
      if (c === "r") { out += "ɾ"; i++; continue; }
      if (c === "á" || c === "ã") { out += "ˈa"; i++; continue; }
      if (c === "é" || c === "ê") { out += "ˈe"; i++; continue; }
      if (c === "í") { out += "ˈi"; i++; continue; }
      if (c === "ó" || c === "õ") { out += "ˈo"; i++; continue; }
      if (c === "ú") { out += "ˈu"; i++; continue; }
      if (c === "ç") { out += "s"; i++; continue; }
      if (/[abdefiklmnopstuvwz]/.test(c)) out += c;
      i++;
    }
    return out;
  }

  if (lang === "fr") {
    while (i < w.length) {
      const c = w[i];
      const n = w[i + 1] ?? "";
      const tri = w.slice(i, i + 3);
      const p = c + n;
      if (tri === "eau") { out += "o"; i += 3; continue; }
      if (p === "au") { out += "o"; i += 2; continue; }
      if (p === "ou") { out += "u"; i += 2; continue; }
      if (p === "oi") { out += "wa"; i += 2; continue; }
      if (p === "ch") { out += "ʃ"; i += 2; continue; }
      if (p === "gn") { out += "ɲ"; i += 2; continue; }
      if (p === "qu") { out += "k"; i += 2; continue; }
      if (p === "eu" || p === "œu") { out += "ø"; i += 2; continue; }
      if ((p === "on" || p === "om") && !/[aeiouy]/.test(w[i + 2] ?? "")) { out += "ɔ\u0303"; i += 2; continue; }
      if ((p === "an" || p === "am" || p === "en" || p === "em") && !/[aeiouy]/.test(w[i + 2] ?? "")) { out += "ɑ\u0303"; i += 2; continue; }
      if ((p === "in" || p === "im") && !/[aeiouy]/.test(w[i + 2] ?? "")) { out += "ɛ\u0303"; i += 2; continue; }
      if (c === "r") { out += "ʁ"; i++; continue; }
      if (c === "u") { out += "y"; i++; continue; }
      if (c === "j") { out += "ʒ"; i++; continue; }
      if (c === "c" && (n === "e" || n === "i" || n === "y")) { out += "s"; i++; continue; }
      if (c === "ç") { out += "s"; i++; continue; }
      if (c === "c") { out += "k"; i++; continue; }
      if (c === "g" && (n === "e" || n === "i")) { out += "ʒ"; i++; continue; }
      if (c === "g") { out += "ɡ"; i++; continue; }
      if (c === "é") { out += "e"; i++; continue; }
      if (c === "è" || c === "ê") { out += "ɛ"; i++; continue; }
      if (c === "à" || c === "â") { out += "a"; i++; continue; }
      if (c === "ô") { out += "o"; i++; continue; }
      if (c === "h") { i++; continue; }
      // Silent final French e/s/t/d/x/z on multi-letter words
      if (i === w.length - 1 && w.length > 2 && /[estdxz]/.test(c)) { i++; continue; }
      if (/[abdefiklmnopstvwz]/.test(c)) out += c;
      i++;
    }
    return out;
  }

  if (lang === "de") {
    while (i < w.length) {
      const c = w[i];
      const n = w[i + 1] ?? "";
      const p = c + n;
      if (w.slice(i, i + 3) === "sch") { out += "ʃ"; i += 3; continue; }
      if (p === "ch") { out += "x"; i += 2; continue; }
      if (p === "ei" || p === "ai") { out += "aɪ"; i += 2; continue; }
      if (p === "eu" || p === "äu") { out += "ɔɪ"; i += 2; continue; }
      if (p === "ie") { out += "iː"; i += 2; continue; }
      if (p === "au") { out += "aʊ"; i += 2; continue; }
      if (p === "qu") { out += "kv"; i += 2; continue; }
      if (c === "z") { out += "ʦ"; i++; continue; }
      if (c === "w") { out += "v"; i++; continue; }
      if (c === "v") { out += "f"; i++; continue; }
      if (c === "j") { out += "j"; i++; continue; }
      if (c === "g") { out += "ɡ"; i++; continue; }
      if (c === "c") { out += "k"; i++; continue; }
      if (c === "r") { out += "ʁ"; i++; continue; }
      if (c === "ü") { out += "y"; i++; continue; }
      if (c === "ö") { out += "ø"; i++; continue; }
      if (c === "ä") { out += "ɛ"; i++; continue; }
      if (c === "ß") { out += "s"; i++; continue; }
      if (/[abdefhiklmnopstu]/.test(c)) out += c;
      i++;
    }
    return out;
  }

  if (lang === "cy") {
    // Welsh / Brythonic orthography (authentic local speech in Roman Britain / Caernarfon)
    while (i < w.length) {
      const c = w[i];
      const n = w[i + 1] ?? "";
      const p = c + n;
      if (p === "dd") { out += "ð"; i += 2; continue; }
      if (p === "th") { out += "θ"; i += 2; continue; }
      if (p === "ch") { out += "x"; i += 2; continue; }
      if (p === "ff" || p === "ph") { out += "f"; i += 2; continue; }
      if (p === "ll") { out += "l"; i += 2; continue; }
      if (p === "rh") { out += "r"; i += 2; continue; }
      if (p === "ng") { out += "ŋ"; i += 2; continue; }
      if (p === "ae" || p === "ai" || p === "au") { out += "aɪ"; i += 2; continue; }
      if (p === "oe" || p === "oi") { out += "ɔɪ"; i += 2; continue; }
      if (c === "f") { out += "v"; i++; continue; }
      if (c === "c") { out += "k"; i++; continue; }
      if (c === "g") { out += "ɡ"; i++; continue; }
      if (c === "r") { out += "ɾ"; i++; continue; }
      if (c === "w") { out += "u"; i++; continue; }
      if (c === "y") { out += i === w.length - 1 ? "ɪ" : "ə"; i++; continue; }
      if (c === "â") { out += "aː"; i++; continue; }
      if (c === "ê") { out += "eː"; i++; continue; }
      if (c === "î") { out += "iː"; i++; continue; }
      if (c === "ô") { out += "oː"; i++; continue; }
      if (c === "û" || c === "ŵ") { out += "uː"; i++; continue; }
      if (/[abdehiklmnopstuv]/.test(c)) out += c;
      i++;
    }
    return out;
  }

  return w;
}

/**
 * Deterministic multilingual grapheme-to-IPA converter targeting Kokoro-82M's verified IPA vocabulary.
 * Supports Classical Latin (`la`), Ecclesiastical Latin (`la-eccl`), Italian (`it`), Spanish (`es`),
 * French (`fr`), Portuguese (`pt`), German (`de`), and Welsh/Brythonic (`cy`).
 */
export function textToKokoroIpa(text: string, rawLanguage: string): string {
  const lang = normalizeTtsLanguage(rawLanguage);
  const tokens = text
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .match(/[\p{L}\p{M}]+|[.,!?;:—…-]+/gu);
  if (!tokens || tokens.length === 0) return "";

  const out: string[] = [];
  for (const tok of tokens) {
    if (/^[.,!?;:—…-]+$/.test(tok)) {
      if (out.length > 0) out[out.length - 1] += tok[0];
      else out.push(tok[0]);
      continue;
    }
    let ipa = tok;
    if (lang === "la" || lang === "la-eccl") {
      ipa = transcribeLatinWord(tok, lang === "la-eccl");
    } else if (lang === "it" || lang === "es" || lang === "pt" || lang === "fr" || lang === "de" || lang === "cy") {
      ipa = transcribeRomanceOrCelticWord(tok, lang);
    }
    const clean = sanitizeKokoroIpa(ipa);
    if (clean) out.push(clean);
  }
  return out.join(" ").trim();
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

/** Goertzel single-frequency normalized magnitude probe for fast pure-Node formant analysis. */
function goertzelMagnitude(
  samples: Float32Array,
  start: number,
  len: number,
  freqHz: number,
  sampleRate: number
): number {
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < len; i++) {
    // Hann window reduces spectral leakage across formant bands
    const win = 0.5 * (1 - Math.cos((2 * Math.PI * i) / Math.max(1, len - 1)));
    s0 = samples[start + i] * win + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const power = Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
  return Math.sqrt(power) / Math.max(1, len * 0.5);
}

/**
 * Extract an engine-neutral timestamped lip-sync viseme timeline (`t, amplitude, jawOpen, aa, ee, ou, speaking`)
 * directly from any 16-bit PCM RIFF WAV Buffer in pure Node (no WebAudio / browser required).
 * Any host renderer (Blender, Unreal, Godot, mote WebGPU, Three.js) can drive mouth shapes directly from this JSON.
 */
export function extractVisemeTimelineFromWav(wavBuffer: Buffer, fps = 30): VisemeTimeline {
  const safeFps = Math.max(10, Math.min(60, Math.round(fps || 30)));
  if (!Buffer.isBuffer(wavBuffer) || wavBuffer.byteLength < 44 || wavBuffer.subarray(0, 4).toString("ascii") !== "RIFF") {
    return { fps: safeFps, durationSec: 0, sampleRate: 24000, frames: [] };
  }

  let sampleRate = 24000;
  let numChannels = 1;
  let bitsPerSample = 16;
  let dataStart = 44;
  let dataBytes = Math.max(0, wavBuffer.byteLength - 44);

  // Walk RIFF chunks so non-44-byte WAV headers (e.g. cloud TTS providers) decode cleanly too
  let off = 12;
  while (off + 8 <= wavBuffer.byteLength) {
    const id = wavBuffer.subarray(off, off + 4).toString("ascii");
    const size = wavBuffer.readUInt32LE(off + 4);
    if (id === "fmt " && off + 24 <= wavBuffer.byteLength) {
      numChannels = Math.max(1, wavBuffer.readUInt16LE(off + 10));
      sampleRate = Math.max(8000, wavBuffer.readUInt32LE(off + 12));
      bitsPerSample = wavBuffer.readUInt16LE(off + 22) || 16;
    } else if (id === "data") {
      dataStart = off + 8;
      dataBytes = Math.min(size, wavBuffer.byteLength - dataStart);
      break;
    }
    off += 8 + size + (size % 2);
  }

  const bytesPerFrame = Math.max(2, numChannels * Math.max(1, Math.floor(bitsPerSample / 8)));
  const totalSamples = Math.floor(dataBytes / bytesPerFrame);
  if (totalSamples <= 0) {
    return { fps: safeFps, durationSec: 0, sampleRate, frames: [] };
  }

  const mono = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    const pos = dataStart + i * bytesPerFrame;
    if (pos + 1 < wavBuffer.byteLength) {
      mono[i] = wavBuffer.readInt16LE(pos) / 32768;
    }
  }

  const durationSec = Number((totalSamples / sampleRate).toFixed(3));
  const hop = Math.max(1, Math.round(sampleRate / safeFps));
  const winLen = Math.min(totalSamples, Math.max(256, Math.round(sampleRate * 0.04)));
  const frames: VisemeKeyframe[] = [];

  for (let start = 0; start < totalSamples; start += hop) {
    const len = Math.min(winLen, totalSamples - start);
    if (len < 32) break;
    let sumSq = 0;
    for (let k = 0; k < len; k++) {
      const s = mono[start + k];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / len);
    const amplitude = Math.min(1, rms * 3.8);
    const speaking = amplitude > 0.045;

    let ou = 0;
    let aa = 0;
    let ee = 0;
    let jawOpen = 0;

    if (speaking) {
      const lowE =
        (goertzelMagnitude(mono, start, len, 260, sampleRate) +
          goertzelMagnitude(mono, start, len, 440, sampleRate) +
          goertzelMagnitude(mono, start, len, 580, sampleRate)) /
        3;
      const midE =
        (goertzelMagnitude(mono, start, len, 880, sampleRate) +
          goertzelMagnitude(mono, start, len, 1180, sampleRate) +
          goertzelMagnitude(mono, start, len, 1520, sampleRate)) /
        3;
      const highE =
        (goertzelMagnitude(mono, start, len, 2250, sampleRate) +
          goertzelMagnitude(mono, start, len, 2900, sampleRate) +
          goertzelMagnitude(mono, start, len, 3600, sampleRate)) /
        3;

      const totalE = lowE + midE + highE + 1e-6;
      ou = Math.min(1, (lowE / totalE) * amplitude * 1.65);
      aa = Math.min(1, (midE / totalE) * amplitude * 1.9);
      ee = Math.min(1, (highE / totalE) * amplitude * 1.85);
      jawOpen = Math.min(1, amplitude * 0.55 + aa * 0.55);
    }

    frames.push({
      t: Number((start / sampleRate).toFixed(3)),
      amplitude: Number(amplitude.toFixed(3)),
      jawOpen: Number(jawOpen.toFixed(3)),
      aa: Number(aa.toFixed(3)),
      ee: Number(ee.toFixed(3)),
      ou: Number(ou.toFixed(3)),
      speaking,
    });
  }

  return { fps: safeFps, durationSec, sampleRate, frames };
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
 * Deterministically cast a character name / persona / language into a distinct Kokoro voice or style blend
 * so multiple NPCs in the same scene automatically sound recognizably different with zero manual configuration.
 */
export function pickVoiceForCharacter(req: {
  voice?: string;
  voiceBlend?: VoiceBlendWeight[];
  voiceStyle?: string;
  character?: string;
  language?: string;
  rate?: number;
}): { primaryVoice: string; blend: VoiceBlendWeight[]; speed: number; label: string; language: SupportedTtsLanguage } {
  const requestedSpeed = Number.isFinite(req.rate) ? Math.max(0.65, Math.min(1.5, req.rate!)) : undefined;
  const language = normalizeTtsLanguage(req.language);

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
        language,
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
      language,
    };
  }

  const hint = `${req.character ?? ""} ${req.voiceStyle ?? ""} ${req.voice ?? ""}`.toLowerCase();
  const wantsFemale = /\bfemale\b|\bwoman\b|\bgirl\b|\blady\b|\bqueen\b|\bmother\b|\bsister\b|\bactress\b|\bmarie\b|\bcleopatra\b|\bada\b|\bamelia\b|\bsarah\b|\bemma\b|\belizabeth\b|\bmatron\b|\bpriestess\b|\bjulia\b|\bclaudia\b|\blivia\b|\bmara\b/.test(hint);
  const wantsMale = /\bmale\b|\bman\b|\bboy\b|\bguard\b|\bsoldier\b|\bking\b|\bprofessor\b|\bfather\b|\bbrother\b|\bdoctor\b|\bknight\b|\brobot\b|\bcenturion\b|\blegionary\b|\boptio\b|\bsenator\b|\btribune\b/.test(hint);
  const wantsDeep = /\bdeep\b|\bbaritone\b|\bbass\b|\bgravell?y\b|\bbooming\b|\bcommander\b|\bgeneral\b|\bvillain\b|\bcenturion\b|\btribune\b|\blegate\b/.test(hint);

  // Language-native & Classical Latin casting
  if (language === "la" || language === "la-eccl" || language === "it") {
    if (wantsFemale && !wantsMale) {
      return {
        primaryVoice: "if_sara",
        blend: [
          { voice: "if_sara", weight: 0.78 },
          { voice: "bf_isabella", weight: 0.22 },
        ],
        speed: requestedSpeed ?? 0.96,
        label: "if_sara:0.78+bf_isabella:0.22",
        language,
      };
    }
    const partnerPool = wantsDeep ? ["am_fenrir", "bm_george", "am_onyx"] : ["bm_daniel", "am_michael", "bm_lewis", "am_echo"];
    const partner = partnerPool[fnv1aHash(hint.trim() || "roman") % partnerPool.length];
    const nicolaW = wantsDeep ? 0.62 : 0.72;
    const partnerW = Number((1 - nicolaW).toFixed(2));
    return {
      primaryVoice: "im_nicola",
      blend: [
        { voice: "im_nicola", weight: nicolaW },
        { voice: partner, weight: partnerW },
      ],
      speed: requestedSpeed ?? (wantsDeep ? 0.92 : 0.96),
      label: `im_nicola:${nicolaW.toFixed(2)}+${partner}:${partnerW.toFixed(2)}`,
      language,
    };
  }
  if (language === "es") {
    const picked = wantsFemale && !wantsMale ? "ef_dora" : wantsDeep ? "em_santa" : "em_alex";
    return { primaryVoice: picked, blend: [{ voice: picked, weight: 1 }], speed: requestedSpeed ?? 1.0, label: picked, language };
  }
  if (language === "fr") {
    if (!wantsFemale && wantsMale) {
      return {
        primaryVoice: "ff_siwis",
        blend: [{ voice: "ff_siwis", weight: 0.55 }, { voice: "bm_lewis", weight: 0.45 }],
        speed: requestedSpeed ?? 0.98,
        label: "ff_siwis:0.55+bm_lewis:0.45",
        language,
      };
    }
    return { primaryVoice: "ff_siwis", blend: [{ voice: "ff_siwis", weight: 1 }], speed: requestedSpeed ?? 1.0, label: "ff_siwis", language };
  }
  if (language === "pt") {
    const picked = wantsFemale && !wantsMale ? "pf_dora" : wantsDeep ? "pm_santa" : "pm_alex";
    return { primaryVoice: picked, blend: [{ voice: picked, weight: 1 }], speed: requestedSpeed ?? 1.0, label: picked, language };
  }
  if (language === "cy") {
    const pool = wantsFemale && !wantsMale ? ["bf_emma", "bf_isabella", "bf_lily"] : ["bm_george", "bm_lewis", "bm_fable"];
    const picked = pool[fnv1aHash(hint.trim() || "cymraeg") % pool.length];
    return { primaryVoice: picked, blend: [{ voice: picked, weight: 1 }], speed: requestedSpeed ?? 0.96, label: picked, language };
  }
  if (language === "ja") {
    const picked = wantsFemale && !wantsMale ? "jf_alpha" : "jm_kumo";
    return { primaryVoice: picked, blend: [{ voice: picked, weight: 1 }], speed: requestedSpeed ?? 1.0, label: picked, language };
  }
  if (language === "zh") {
    const picked = wantsFemale && !wantsMale ? "zf_xiaoxiao" : "zm_yunxi";
    return { primaryVoice: picked, blend: [{ voice: picked, weight: 1 }], speed: requestedSpeed ?? 1.0, label: picked, language };
  }
  if (language === "hi") {
    const picked = wantsFemale && !wantsMale ? "hf_alpha" : "hm_omega";
    return { primaryVoice: picked, blend: [{ voice: picked, weight: 1 }], speed: requestedSpeed ?? 1.0, label: picked, language };
  }

  // Character-aware English semantic casting
  if (/\blincoln\b|\bpresident\b|\bstatesman\b|\bold\s+man\b|\belder\b/.test(hint)) {
    return {
      primaryVoice: "am_michael",
      blend: [
        { voice: "am_michael", weight: 0.62 },
        { voice: "bm_george", weight: 0.38 },
      ],
      speed: requestedSpeed ?? 0.93,
      label: "am_michael:0.62+bm_george:0.38",
      language,
    };
  }
  if (/\bcomedian\b|\bcomic\b|\bstand[- ]?up\b|\bwitty\b|\bquip\b|\bjester\b/.test(hint)) {
    if (wantsFemale) {
      return {
        primaryVoice: "af_bella",
        blend: [
          { voice: "af_bella", weight: 0.72 },
          { voice: "af_nova", weight: 0.28 },
        ],
        speed: requestedSpeed ?? 1.06,
        label: "af_bella:0.72+af_nova:0.28",
        language,
      };
    }
    return {
      primaryVoice: "am_puck",
      blend: [
        { voice: "am_puck", weight: 0.78 },
        { voice: "am_eric", weight: 0.22 },
      ],
      speed: requestedSpeed ?? 1.07,
      label: "am_puck:0.78+am_eric:0.22",
      language,
    };
  }

  const wantsBritish =
    language === "en-gb" ||
    /\bbritish\b|\benglish\b|\blondon\b|\bvictorian\b|\bmedieval\b|\bshakespeare\b|\bqueen\b|\bking\b|\blord\b|\blady\b|\bbutler\b/.test(hint);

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
    language,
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
 * Local-first Multilingual Neural TTS Engine for Tornus Mode 1, 2 & 3:
 * - Zero custom hosting: lazily loads Apache-2.0 `kokoro-js` (`onnx-community/Kokoro-82M-v1.0-ONNX` q8)
 *   straight from Hugging Face's public hub into local cache on first speech synthesis call.
 * - Supports all 54 bundled Kokoro voices + continuous 256-dim style-tensor blending (`voiceBlend`).
 * - Supports Classical & Ecclesiastical Latin (`la`, `la-eccl`), Italian, Spanish, French, Portuguese,
 *   German, Welsh/Brythonic (`cy`), and direct IPA passthrough (`phonemes`).
 * - Computes & caches engine-neutral timestamped lip-sync viseme timelines (`.visemes.json`) right beside each `.wav`.
 */
export interface TornusTtsEngineOptions {
  env?: NodeJS.ProcessEnv;
}

export class TornusTtsEngine {
  private readonly cacheDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly voiceVectorCache = new Map<string, Float32Array>();
  private kokoroPromise: Promise<KokoroInstanceLike> | null = null;
  private transformersTensorCtor: (new (dtype: string, data: Float32Array, dims: number[]) => unknown) | null = null;
  private phonemizeFn: ((text: string, lang: string) => Promise<string[]>) | null = null;
  private serializeQueue: Promise<void> = Promise.resolve();

  constructor(rootDir: string, opts?: TornusTtsEngineOptions) {
    this.cacheDir = path.join(rootDir, ".tornus-cache", "tts");
    this.env = opts?.env ?? process.env;
  }

  listVoices(): readonly KokoroVoiceInfo[] {
    return KOKORO_VOICES;
  }

  listLanguages(): readonly SupportedTtsLanguage[] {
    return SUPPORTED_TTS_LANGUAGES;
  }

  /** Safely resolve a cached `.wav` or `.visemes.json` file by strict hex hash (blocks path traversal). */
  resolveCachedFile(fileName: string): { fullPath: string; contentType: string; size: number } | null {
    const clean = String(fileName || "").trim();
    const isWav = /^[a-f0-9]{16,40}\.wav$/i.test(clean);
    const isViseme = /^[a-f0-9]{16,40}\.visemes\.json$/i.test(clean);
    if (!isWav && !isViseme) {
      throw new Error("Invalid cached TTS asset identifier.");
    }
    const fullPath = path.resolve(this.cacheDir, clean);
    if (!fullPath.startsWith(path.resolve(this.cacheDir) + path.sep)) {
      throw new Error("Path traversal rejected by TTS Engine.");
    }
    if (!fs.existsSync(fullPath)) return null;
    const stat = fs.statSync(fullPath);
    return {
      fullPath,
      contentType: isWav ? "audio/wav" : "application/json; charset=utf-8",
      size: stat.size,
    };
  }

  private computeHash(key: string): string {
    return crypto.createHash("sha256").update(key).digest("hex").slice(0, 24);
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
    cast: { primaryVoice: string; blend: VoiceBlendWeight[]; speed: number; language: SupportedTtsLanguage },
    explicitPhonemes?: string
  ): Promise<{ wavBuffer: Buffer; sampleRate: number; phonemes?: string }> {
    const tts = await this.ensureKokoro();
    const isEnglish = cast.language === "en-us" || cast.language === "en-gb";
    const useDirectIpa = Boolean(explicitPhonemes?.trim()) || !isEnglish || cast.blend.length > 1;

    // Fast path for single standard English voice: delegate directly to kokoro-js built-in pipeline
    if (!useDirectIpa || !this.transformersTensorCtor) {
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

    // Direct ONNX IPA + style-vector blending path (supports Latin, Romance, Welsh, custom IPA & voice blends!)
    let phonemes = "";
    if (explicitPhonemes?.trim()) {
      phonemes = sanitizeKokoroIpa(explicitPhonemes);
    } else if (!isEnglish) {
      phonemes = textToKokoroIpa(text, cast.language);
    } else if (this.phonemizeFn) {
      const langCode = cast.language === "en-gb" || cast.primaryVoice.startsWith("b") ? "en" : "en-us";
      const cleaned = text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
      const ipaParts = await this.phonemizeFn(cleaned, langCode);
      phonemes = sanitizeKokoroIpa(
        ipaParts
          .join(" ")
          .replace(/ʲ/g, "j")
          .replace(/r/g, "ɹ")
          .replace(/x/g, "k")
          .replace(/ɬ/g, "l")
      );
    }

    const { input_ids } = tts.tokenizer(phonemes || text, { truncation: true });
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
      phonemes: phonemes || undefined,
    };
  }

  private async tryCloudTts(
    text: string,
    cast: { primaryVoice: string; speed: number; label: string }
  ): Promise<{ wavBuffer: Buffer; provider: "openai" | "elevenlabs"; sampleRate: number } | null> {
    const mode = (this.env.TORNUS_TTS_PROVIDER ?? "auto").trim().toLowerCase();
    if (mode === "kokoro") return null;

    const openaiKey = this.env.OPENAI_API_KEY?.trim();
    if (openaiKey && (mode === "openai" || (mode === "auto" && this.env.TORNUS_PREFER_CLOUD_TTS === "1"))) {
      const voiceMap: Record<string, string> = {
        am_michael: "onyx",
        am_fenrir: "onyx",
        im_nicola: "onyx",
        bm_george: "echo",
        am_puck: "ash",
        af_heart: "coral",
        af_bella: "nova",
        if_sara: "nova",
        bf_emma: "shimmer",
      };
      const resp = await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${openaiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: this.env.TORNUS_OPENAI_TTS_MODEL?.trim() || "gpt-4o-mini-tts",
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
   * Synthesize spoken text into a 16-bit PCM WAV Buffer + engine-neutral viseme timeline JSON
   * with disk caching and serialized ONNX execution.
   */
  async synthesize(req: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
    const t0 = performance.now();
    const cleanText = String(req.text ?? "").replace(/\s+/g, " ").trim().slice(0, 650);
    const cleanPhonemes = typeof req.phonemes === "string" ? req.phonemes.trim().slice(0, 800) : "";
    if (!cleanText && !cleanPhonemes) {
      throw new Error("TTS text or phonemes must be non-empty.");
    }

    const cast = pickVoiceForCharacter(req);
    const visemeFps = Math.max(10, Math.min(60, Math.round(req.visemeFps ?? 30)));
    const providerHint = (this.env.TORNUS_TTS_PROVIDER ?? "auto").trim().toLowerCase();
    const cacheKey = JSON.stringify({
      v: 2,
      providerHint,
      text: cleanText,
      phonemes: cleanPhonemes,
      language: cast.language,
      label: cast.label,
      speed: Number(cast.speed.toFixed(2)),
    });
    const hash = this.computeHash(cacheKey);
    const wavPath = path.join(this.cacheDir, `${hash}.wav`);
    const visemePath = path.join(this.cacheDir, `${hash}.visemes.json`);

    const buildResult = (
      wavBuffer: Buffer,
      visemes: VisemeTimeline,
      provider: TtsSynthesizeResult["provider"],
      cached: boolean,
      phonemes?: string
    ): TtsSynthesizeResult => ({
      hash,
      wavBuffer,
      diskPath: wavPath,
      audioUrl: `/api/npc/tts/cache/${hash}.wav`,
      visemesUrl: `/api/npc/tts/cache/${hash}.visemes.json`,
      visemes,
      provider,
      voiceLabel: cast.label,
      language: cast.language,
      ...(phonemes ? { phonemes } : {}),
      sampleRate: visemes.sampleRate || 24000,
      durationSec: visemes.durationSec,
      cached,
      latencyMs: Math.round(performance.now() - t0),
    });

    const loadCached = (): TtsSynthesizeResult | null => {
      if (!fs.existsSync(wavPath)) return null;
      const wavBuffer = fs.readFileSync(wavPath);
      let visemes: VisemeTimeline | null = null;
      if (fs.existsSync(visemePath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(visemePath, "utf-8")) as VisemeTimeline;
          if (parsed && Array.isArray(parsed.frames) && parsed.fps === visemeFps) {
            visemes = parsed;
          }
        } catch {
          visemes = null;
        }
      }
      if (!visemes) {
        visemes = extractVisemeTimelineFromWav(wavBuffer, visemeFps);
        fs.mkdirSync(this.cacheDir, { recursive: true });
        fs.writeFileSync(visemePath, JSON.stringify(visemes), "utf-8");
      }
      return buildResult(wavBuffer, visemes, "kokoro", true, cleanPhonemes || undefined);
    };

    const hit = loadCached();
    if (hit) return hit;

    // Serialize ONNX synthesis calls so parallel NPC lines never contend on native threads
    let result!: TtsSynthesizeResult;
    const run = this.serializeQueue.then(async () => {
      const hitAgain = loadCached();
      if (hitAgain) {
        result = hitAgain;
        return;
      }

      const cloud = !cleanPhonemes ? await this.tryCloudTts(cleanText, cast).catch(() => null) : null;
      if (cloud) {
        fs.mkdirSync(this.cacheDir, { recursive: true });
        fs.writeFileSync(wavPath, cloud.wavBuffer);
        const visemes = extractVisemeTimelineFromWav(cloud.wavBuffer, visemeFps);
        fs.writeFileSync(visemePath, JSON.stringify(visemes), "utf-8");
        result = buildResult(cloud.wavBuffer, visemes, cloud.provider, false);
        return;
      }

      const local = await this.synthesizeWithKokoro(cleanText, cast, cleanPhonemes || undefined);
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(wavPath, local.wavBuffer);
      const visemes = extractVisemeTimelineFromWav(local.wavBuffer, visemeFps);
      fs.writeFileSync(visemePath, JSON.stringify(visemes), "utf-8");
      result = buildResult(local.wavBuffer, visemes, "kokoro", false, local.phonemes);
    });

    this.serializeQueue = run.catch(() => undefined);
    await run;
    return result;
  }
}
