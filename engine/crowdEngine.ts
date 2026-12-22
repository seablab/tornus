import type { SavantClient } from "./savantClient";
import type { SnapClient, SnapQuestionSpec } from "./snapClient";
import { normalizeTtsLanguage, pickVoiceForCharacter, type VoiceBlendWeight } from "./ttsEngine";

export interface CrowdPointOfInterest {
  id: string;
  label: string;
  kind?: string;
  position: [number, number, number];
}

export interface CrowdAgentState {
  id: string;
  name: string;
  role: string;
  persona: string;
  faction?: string;
  /** Numeric hierarchy rank (higher rank cues propagate to nearby same-faction subordinates). */
  rank?: number;
  /** Language tag for voice casting and optional spoken dialogue (e.g., "la", "cy", "en-us"). */
  language?: string;
  gender?: "male" | "female" | "neutral";
  position: [number, number, number];
  currentAction?: string;
  priorities?: string[];
  situation?: string;
  recentMemory?: string[];
  choices: string[];
}

export interface CrowdDecideBatchRequest {
  worldContext?: string;
  agents: CrowdAgentState[];
  pointsOfInterest?: CrowdPointOfInterest[];
  /** Max agents evaluated via live SubQ Snap per tick (remaining agents use calibrated local fallback). Default 24. */
  maxLiveSnapPerTick?: number;
  /** Softmax temperature for calibrated sampling (`0.25..2.0`, default `0.85`) preventing identical-role argmax cloning. */
  temperature?: number;
  /** Proximity radius in meters for neighbor, peer-dialogue, and officer-presence awareness (default `14`). */
  socialRadiusMeters?: number;
  /** Optional deterministic RNG seed for reproducible crowd tests and replay. */
  seed?: number;
  /** When true and dialogue client is configured, generate up to 2 short in-language lines for active speaking pairs. */
  generateDialogue?: boolean;
}

export interface CrowdAgentDecision {
  id: string;
  name: string;
  role: string;
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
  /** Optional spatial target point (e.g., paired social partner or matching point of interest). */
  targetPosition?: [number, number, number];
  targetAgentId?: string;
  targetPoiId?: string;
  /** True when this agent owns the active speaking floor in a social pair (prevents overlapping voices). */
  isSpeaker: boolean;
  /** Optional grounded line generated in the agent's language (when `generateDialogue: true`). */
  spokenLine?: string;
  language: string;
  voice: {
    primaryVoice: string;
    blend: VoiceBlendWeight[];
    speed: number;
    label: string;
  };
  /** Staggered seconds until this agent should next re-evaluate (eliminates robotic crowd lockstep). */
  nextDecisionInSec: number;
  fallback: boolean;
}

export interface CrowdDecideBatchResponse {
  ok: true;
  decisions: CrowdAgentDecision[];
  snapBatches: number;
  liveSnapAgents: number;
  fallbackAgents: number;
  totalInputTokens: number;
  estimatedUsd: number;
  latencyMs: number;
  model: string;
}

const SOCIAL_ACTION_RE = /\b(chat|converse|talk|greet|hail|brief|report|order|salute|gossip|trade|barter|debate|speak|joke|command|inspect_troops)\b/i;
const URGENT_ACTION_RE = /\b(alert|alarm|salute|defend|sprint|charge|rally|halt|intercept)\b/i;

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0 || 0x9e3779b9;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function dist3(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Sample an action from a calibrated probability distribution with temperature scaling and
 * gentle repeat-decay so identical roles in a crowd diversify naturally without argmax cloning.
 */
export function sampleCalibratedChoice(params: {
  probabilities: Record<string, number>;
  choices: string[];
  temperature: number;
  recentAction?: string;
  rng: () => number;
}): { choice: string; confidence: number } {
  const temp = Math.max(0.2, Math.min(2.5, params.temperature || 0.85));
  const cleanChoices = params.choices.filter(Boolean);
  if (cleanChoices.length === 0) return { choice: "idle", confidence: 1 };

  const weights: Array<{ choice: string; w: number; rawP: number }> = [];
  let sumW = 0;
  for (const c of cleanChoices) {
    const rawP = Math.max(0.01, Number(params.probabilities[c] ?? 1 / cleanChoices.length));
    const repeatFactor = params.recentAction && params.recentAction === c && cleanChoices.length > 1 ? 0.62 : 1.0;
    const w = Math.pow(rawP * repeatFactor, 1 / temp);
    weights.push({ choice: c, w, rawP });
    sumW += w;
  }

  let r = params.rng() * (sumW || 1);
  for (const item of weights) {
    r -= item.w;
    if (r <= 0) {
      return { choice: item.choice, confidence: Number(item.rawP.toFixed(4)) };
    }
  }
  const last = weights[weights.length - 1];
  return { choice: last.choice, confidence: Number(last.rawP.toFixed(4)) };
}

/** Build a heuristic calibrated distribution offline when API key is unset or budget cap is reached. */
function computeLocalAgentProbabilities(
  agent: CrowdAgentState,
  contextSummary: string
): Record<string, number> {
  const choices = agent.choices.filter(Boolean);
  if (choices.length === 0) return { idle: 1 };

  const text = `${agent.role} ${agent.persona} ${(agent.priorities ?? []).join(" ")} ${agent.situation ?? ""} ${contextSummary}`.toLowerCase();
  const scores: number[] = [];
  let total = 0;
  for (let i = 0; i < choices.length; i++) {
    const c = choices[i];
    const tokens = c.toLowerCase().split(/[_\s-]+/).filter((t) => t.length >= 3);
    let score = 0.22;
    for (const tok of tokens) {
      if (text.includes(tok)) score += 0.28;
    }
    if (agent.currentAction && agent.currentAction === c) {
      score *= 0.72;
    }
    // Small role+id hash jitter so identical-persona agents spread smoothly
    const jitter = ((hashString(`${agent.id}:${c}`) % 100) / 100) * 0.14;
    score += jitter;
    scores.push(score);
    total += score;
  }
  const probs: Record<string, number> = {};
  for (let i = 0; i < choices.length; i++) {
    probs[choices[i]] = Number((scores[i] / (total || 1)).toFixed(4));
  }
  return probs;
}

/** Match an action choice name to the best matching Point of Interest (if any). */
function matchChoiceToPoi(
  choice: string,
  agentPos: [number, number, number],
  pois: CrowdPointOfInterest[]
): CrowdPointOfInterest | null {
  if (pois.length === 0) return null;
  const tokens = choice.toLowerCase().split(/[_\s-]+/).filter((t) => t.length >= 3);
  let best: CrowdPointOfInterest | null = null;
  let bestScore = 0;
  for (const poi of pois) {
    const hay = `${poi.id} ${poi.label} ${poi.kind ?? ""}`.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (hay.includes(tok)) score += 2.0;
    }
    if (score > 0) {
      const d = dist3(agentPos, poi.position);
      score += 1 / (1 + d * 0.04);
      if (score > bestScore) {
        bestScore = score;
        best = poi;
      }
    }
  }
  return best;
}

/**
 * Host-Agnostic Batched Snap Crowd Engine (`engine/`):
 * Drives 1–64 autonomous agentic NPCs in a single HTTP request by packing up to 8 agents per
 * SubQ Snap `/v1/systemone` multi-choice call, computing spatial neighborhood & command-hierarchy
 * cues, sampling calibrated non-cloned actions, coordinating social turn-taking, and casting
 * multilingual neural voices (including Classical Latin) for any host renderer.
 */
export class TornusCrowdEngine {
  constructor(
    private readonly snapClient: SnapClient,
    private readonly dialogueClient?: SavantClient
  ) {}

  async decideBatch(req: CrowdDecideBatchRequest): Promise<CrowdDecideBatchResponse> {
    const t0 = performance.now();
    const rawAgents = Array.isArray(req.agents) ? req.agents.slice(0, 64) : [];
    const pois = Array.isArray(req.pointsOfInterest) ? req.pointsOfInterest.slice(0, 48) : [];
    const socialRadius = Math.max(2, Math.min(80, Number(req.socialRadiusMeters ?? 14) || 14));
    const temperature = Math.max(0.2, Math.min(2.5, Number(req.temperature ?? 0.85) || 0.85));
    const maxLive = Math.max(0, Math.min(64, Number(req.maxLiveSnapPerTick ?? 24) || 24));
    const rng = req.seed !== undefined ? createSeededRng(req.seed) : () => Math.random();

    if (rawAgents.length === 0) {
      return {
        ok: true,
        decisions: [],
        snapBatches: 0,
        liveSnapAgents: 0,
        fallbackAgents: 0,
        totalInputTokens: 0,
        estimatedUsd: 0,
        latencyMs: 0,
        model: "none",
      };
    }

    // 1. Precompute spatial neighborhood, officer cues, and nearest POIs for every agent
    const neighborMap = new Map<
      string,
      Array<{ agent: CrowdAgentState; dist: number; isOfficer: boolean }>
    >();
    const contextMap = new Map<string, string>();

    for (const a of rawAgents) {
      const neighbors: Array<{ agent: CrowdAgentState; dist: number; isOfficer: boolean }> = [];
      for (const b of rawAgents) {
        if (a.id === b.id) continue;
        const d = dist3(a.position, b.position);
        if (d <= socialRadius) {
          const sameFaction = !a.faction || !b.faction || a.faction === b.faction;
          const isOfficer = sameFaction && (b.rank ?? 0) > (a.rank ?? 0);
          neighbors.push({ agent: b, dist: d, isOfficer });
        }
      }
      neighbors.sort((x, y) => Number(y.isOfficer) - Number(x.isOfficer) || x.dist - y.dist);
      neighborMap.set(a.id, neighbors);

      const nearParts: string[] = [];
      for (const n of neighbors.slice(0, 3)) {
        const tag = n.isOfficer ? "OFFICER" : "peer";
        nearParts.push(
          `${n.agent.name} (${tag}, ${n.agent.role}, ${n.dist.toFixed(1)}m, doing:${n.agent.currentAction ?? "idle"})`
        );
      }
      const nearPois = pois
        .map((p) => ({ p, d: dist3(a.position, p.position) }))
        .sort((x, y) => x.d - y.d)
        .slice(0, 2)
        .map((x) => `${x.p.label} (${x.d.toFixed(0)}m)`);

      const summary = [
        a.priorities?.length ? `Priorities: ${a.priorities.join(", ")}.` : "",
        a.situation ? `Situation: ${a.situation}.` : "",
        nearParts.length ? `Nearby: ${nearParts.join("; ")}.` : "Alone on post.",
        nearPois.length ? `Landmarks: ${nearPois.join(", ")}.` : "",
        a.recentMemory?.length ? `Recent: ${a.recentMemory.slice(-3).join(" -> ")}.` : "",
      ]
        .filter(Boolean)
        .join(" ");
      contextMap.set(a.id, summary);
    }

    // 2. Pack up to 8 agents per SubQ Snap classifyMulti call (up to 3 chunks in parallel!)
    const CHUNK_SIZE = 8;
    const liveAgents = rawAgents.slice(0, maxLive);
    const overflowAgents = rawAgents.slice(maxLive);
    const chunks: CrowdAgentState[][] = [];
    for (let i = 0; i < liveAgents.length; i += CHUNK_SIZE) {
      chunks.push(liveAgents.slice(i, i + CHUNK_SIZE));
    }

    const probResults = new Map<string, { probabilities: Record<string, number>; fallback: boolean }>();
    let totalInputTokens = 0;
    let estimatedUsd = 0;
    let model = "local-fallback";
    let snapBatches = 0;
    let liveSnapAgents = 0;
    let fallbackAgents = 0;

    // Run chunks with bounded concurrency (3 parallel Snap calls max)
    const runChunk = async (chunk: CrowdAgentState[]) => {
      const stateLines: string[] = [];
      if (req.worldContext?.trim()) {
        stateLines.push(`WORLD_CONTEXT: ${req.worldContext.trim().slice(0, 400)}`);
      }
      const questions: Record<string, SnapQuestionSpec> = {};

      for (let i = 0; i < chunk.length; i++) {
        const a = chunk[i];
        const qKey = `a_${i}`;
        const cleanChoices = (a.choices?.length ? a.choices : ["idle"]).map((c) => c.trim()).filter(Boolean);
        stateLines.push(
          `[${qKey}] ${a.name} | role=${a.role} | faction=${a.faction ?? "neutral"} | rank=${a.rank ?? 0} | persona=${a.persona.slice(0, 180)} | ${contextMap.get(a.id) ?? ""}`
        );
        const criteria: Record<string, string> = {};
        for (const c of cleanChoices) {
          criteria[c] = c.replace(/_/g, " ");
        }
        questions[qKey] = {
          instructions: `Choose the single most believable, in-character next action for ${a.name} (${a.role}) given their priorities, rank, and immediate neighbors.`,
          criteria,
        };
      }

      const reply = await this.snapClient.classifyMulti({
        state: stateLines.join("\n"),
        questions,
        runName: "tornus_snap_crowd_batch",
        timeoutMs: 14_000,
      });

      snapBatches += 1;
      totalInputTokens += reply.inputTokens;
      estimatedUsd += reply.estimatedUsd;
      if (!reply.fallback && reply.model) model = reply.model;

      for (let i = 0; i < chunk.length; i++) {
        const a = chunk[i];
        const qKey = `a_${i}`;
        const ans = reply.answers[qKey];
        if (!reply.fallback && ans && Object.keys(ans.probabilities).length > 0) {
          probResults.set(a.id, { probabilities: ans.probabilities, fallback: false });
          liveSnapAgents += 1;
        } else {
          probResults.set(a.id, {
            probabilities: computeLocalAgentProbabilities(a, contextMap.get(a.id) ?? ""),
            fallback: true,
          });
          fallbackAgents += 1;
        }
      }
    };

    for (let i = 0; i < chunks.length; i += 3) {
      await Promise.all(chunks.slice(i, i + 3).map(runChunk));
    }
    for (const a of overflowAgents) {
      probResults.set(a.id, {
        probabilities: computeLocalAgentProbabilities(a, contextMap.get(a.id) ?? ""),
        fallback: true,
      });
      fallbackAgents += 1;
    }

    // 3. Calibrated sampling + Voice casting + Staggered dwell + Social pairing
    const decisions: CrowdAgentDecision[] = [];
    const decisionById = new Map<string, CrowdAgentDecision>();

    for (const a of rawAgents) {
      const res = probResults.get(a.id)!;
      const cleanChoices = (a.choices?.length ? a.choices : ["idle"]).map((c) => c.trim()).filter(Boolean);
      const sampled = sampleCalibratedChoice({
        probabilities: res.probabilities,
        choices: cleanChoices,
        temperature,
        recentAction: a.currentAction,
        rng,
      });

      const language = normalizeTtsLanguage(a.language);
      const cast = pickVoiceForCharacter({
        character: `${a.name} ${a.role}`,
        voiceStyle: `${a.gender ?? ""} ${a.role} ${a.persona.slice(0, 80)}`.trim(),
        language,
      });

      const isUrgent = URGENT_ACTION_RE.test(sampled.choice);
      const baseDwell = isUrgent ? 3.5 : 5.5;
      const jitterDwell = rng() * (isUrgent ? 2.5 : 6.0);

      const matchedPoi = matchChoiceToPoi(sampled.choice, a.position, pois);

      const dec: CrowdAgentDecision = {
        id: a.id,
        name: a.name,
        role: a.role,
        choice: sampled.choice,
        confidence: sampled.confidence,
        probabilities: res.probabilities,
        ...(matchedPoi ? { targetPoiId: matchedPoi.id, targetPosition: matchedPoi.position } : {}),
        isSpeaker: false,
        language,
        voice: {
          primaryVoice: cast.primaryVoice,
          blend: cast.blend,
          speed: cast.speed,
          label: cast.label,
        },
        nextDecisionInSec: Number((baseDwell + jitterDwell).toFixed(2)),
        fallback: res.fallback,
      };
      decisions.push(dec);
      decisionById.set(a.id, dec);
    }

    // 4. Social pairing & turn-taking arbiter (prevents overlapping speakers in a crowd!)
    const pairedIds = new Set<string>();
    const speakingPairs: Array<{ speaker: CrowdAgentState; listener: CrowdAgentState; dec: CrowdAgentDecision }> = [];

    for (const a of rawAgents) {
      if (pairedIds.has(a.id)) continue;
      const decA = decisionById.get(a.id)!;
      if (!SOCIAL_ACTION_RE.test(decA.choice)) continue;
      const neighbors = neighborMap.get(a.id) ?? [];
      if (neighbors.length === 0) continue;

      // Prefer a nearby officer if saluting/reporting, or an unpaired nearby peer who also wants to converse
      const wantsOfficer = /\b(salute|report)\b/i.test(decA.choice);
      const bestNeighbor =
        neighbors.find((n) => (wantsOfficer ? n.isOfficer : !pairedIds.has(n.agent.id))) ?? neighbors[0];
      if (!bestNeighbor) continue;

      const partner = bestNeighbor.agent;
      const decB = decisionById.get(partner.id);
      decA.targetAgentId = partner.id;
      decA.targetPosition = partner.position;
      decA.isSpeaker = true;
      pairedIds.add(a.id);

      if (decB && !pairedIds.has(partner.id) && SOCIAL_ACTION_RE.test(decB.choice)) {
        decB.targetAgentId = a.id;
        decB.targetPosition = a.position;
        decB.isSpeaker = false; // listener yields the floor on this tick!
        pairedIds.add(partner.id);
      }
      speakingPairs.push({ speaker: a, listener: partner, dec: decA });
    }

    // 5. Optional brief in-language dialogue generation for up to 2 active speakers per batch
    if (req.generateDialogue && this.dialogueClient && speakingPairs.length > 0) {
      const toSpeak = speakingPairs.slice(0, 2);
      await Promise.all(
        toSpeak.map(async ({ speaker, listener, dec }) => {
          try {
            const langPrompt =
              dec.language === "la" || dec.language === "la-eccl"
                ? "Respond strictly in natural, concise Classical Latin (1 short sentence, max 16 words, no English translation or parentheses)."
                : dec.language === "cy"
                  ? "Respond strictly in natural, concise Welsh (1 short sentence, max 16 words, no English translation)."
                  : dec.language.startsWith("en")
                    ? "Respond in 1 brief, vivid in-character sentence (max 18 words)."
                    : `Respond strictly in ${dec.language} (1 short natural sentence, max 16 words, no translation).`;
            const reply = await this.dialogueClient!.chatStream(
              [
                {
                  role: "system",
                  content: `You are ${speaker.name} (${speaker.role}). Persona: ${speaker.persona}. ${langPrompt} Plain dialogue text only, no quotes, no stage directions.`,
                },
                {
                  role: "user",
                  content: `World: ${req.worldContext ?? "living scene"}\nAction: ${dec.choice}\nAddressing: ${listener.name} (${listener.role}, doing: ${listener.currentAction ?? "idle"}).`,
                },
              ],
              { maxTokens: 256, reasoningEffort: "low", runName: "tornus_crowd_dialogue", timeoutMs: 20_000 }
            );
            const cleaned = reply.content.replace(/^["'“”]+|["'“”]+$/g, "").trim();
            if (cleaned) dec.spokenLine = cleaned;
          } catch {
            // Leave spokenLine undefined cleanly if LLM dialogue is unavailable
          }
        })
      );
    }

    return {
      ok: true,
      decisions,
      snapBatches,
      liveSnapAgents,
      fallbackAgents,
      totalInputTokens,
      estimatedUsd: Number(estimatedUsd.toFixed(6)),
      latencyMs: Math.round(performance.now() - t0),
      model,
    };
  }
}
