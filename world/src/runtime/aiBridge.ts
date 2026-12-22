import type {
  GeoPlaceSnapshot,
  KnowledgeDigest,
  NpcSpeakResult,
  SnapDecisionResult,
  SnapMindActionRecord,
  SnapMindHandle,
  SnapMindOptions,
  TornusAiBridge,
  TornusGeoBridge,
} from "./types";

function hashStringSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

export function createSeededRng(seedInput: string | number): () => number {
  let state = typeof seedInput === "number" ? (seedInput >>> 0) || 1 : hashStringSeed(seedInput);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Sample a discrete action from SubQ Snap's calibrated probability distribution
 * rather than taking `argmax` (so crowds of NPCs spread across plausible behaviors naturally).
 */
export function sampleCalibratedChoice(
  probabilities: Record<string, number> | undefined,
  choices: readonly string[],
  rand01: number,
  mode: "sample" | "argmax" = "sample"
): { choice: string; probability: number } {
  const validChoices = choices.length > 0 ? choices : ["idle"];
  const weights: number[] = [];
  let sum = 0;

  for (const c of validChoices) {
    const raw = probabilities && typeof probabilities[c] === "number" ? probabilities[c] : 0;
    const w = Number.isFinite(raw) && raw > 0 ? raw : 0;
    weights.push(w);
    sum += w;
  }

  if (sum <= 1e-9) {
    const eq = 1 / validChoices.length;
    if (mode === "argmax") {
      return { choice: validChoices[0], probability: Number(eq.toFixed(4)) };
    }
    const clamped = Math.max(0, Math.min(0.999999, Number.isFinite(rand01) ? rand01 : 0));
    const idx = Math.min(validChoices.length - 1, Math.floor(clamped * validChoices.length));
    return { choice: validChoices[idx], probability: Number(eq.toFixed(4)) };
  }

  if (mode === "argmax") {
    let bestIdx = 0;
    for (let i = 1; i < weights.length; i++) {
      if (weights[i] > weights[bestIdx]) bestIdx = i;
    }
    return {
      choice: validChoices[bestIdx],
      probability: Number((weights[bestIdx] / sum).toFixed(4)),
    };
  }

  let roll = Math.max(0, Math.min(0.999999, Number.isFinite(rand01) ? rand01 : 0)) * sum;
  for (let i = 0; i < validChoices.length; i++) {
    roll -= weights[i];
    if (roll <= 0) {
      return {
        choice: validChoices[i],
        probability: Number((weights[i] / sum).toFixed(4)),
      };
    }
  }
  const last = validChoices.length - 1;
  return {
    choice: validChoices[last],
    probability: Number((weights[last] / sum).toFixed(4)),
  };
}

export function buildSnapMind(
  decideFn: TornusAiBridge["snapDecide"],
  opts: SnapMindOptions
): SnapMindHandle {
  const choices = opts.choices.length > 0 ? [...opts.choices] : ["idle"];
  const intervalSec = Math.max(0.25, (opts.intervalMs ?? 4200) / 1000);
  const jitterSec = Math.max(0, (opts.jitterMs ?? 1800) / 1000);
  const selectionMode = opts.selectionMode ?? "sample";
  const recentLimit = Math.max(1, Math.min(16, opts.recentLimit ?? 4));
  const rng = opts.rng ?? createSeededRng(opts.npcId);

  let currentPlan =
    opts.initialPlan && choices.includes(opts.initialPlan) ? opts.initialPlan : choices[0];
  const recent: SnapMindActionRecord[] = [];
  let clockSec = 0;
  // Stagger first poll across entities via seeded initial phase so crowds never burst at t=0
  let nextAtSec = rng() * Math.min(intervalSec, Math.max(0.2, jitterSec));
  let pending = false;
  let disposed = false;

  const formatSituationWithMemory = (baseSituation: string): string => {
    if (recent.length === 0) return baseSituation;
    const trail = recent.map((r) => r.choice).join(" -> ");
    return `${baseSituation} [Recent actions: ${trail}]`;
  };

  const runDecision = async (situation: string): Promise<string> => {
    if (disposed || pending) return currentPlan;
    pending = true;
    try {
      const res = await decideFn({
        npcId: opts.npcId,
        persona: opts.persona,
        situation: formatSituationWithMemory(situation),
        choices,
      });
      if (disposed) return currentPlan;
      if (res.fallback && (!res.probabilities || Object.keys(res.probabilities).length === 0)) {
        return currentPlan;
      }
      const picked = sampleCalibratedChoice(res.probabilities, choices, rng(), selectionMode);
      currentPlan = picked.choice;
      recent.push({
        atSec: Number(clockSec.toFixed(2)),
        choice: picked.choice,
        probability: picked.probability,
        fallback: Boolean(res.fallback),
      });
      while (recent.length > recentLimit) {
        recent.shift();
      }
      opts.onDecision?.(currentPlan, res);
      return currentPlan;
    } catch {
      // Retain previous valid plan on transient failures
      return currentPlan;
    } finally {
      pending = false;
    }
  };

  return {
    npcId: opts.npcId,
    getPlan: () => currentPlan,
    getRecent: () => [...recent],
    isPending: () => pending,
    tick(dtSec: number, situation: string): string {
      if (disposed) return currentPlan;
      clockSec += Math.max(0, Number.isFinite(dtSec) ? dtSec : 0);
      if (!pending && clockSec >= nextAtSec) {
        nextAtSec = clockSec + intervalSec + rng() * jitterSec;
        void runDecision(situation);
      }
      return currentPlan;
    },
    async decideNow(situation: string): Promise<string> {
      nextAtSec = clockSec + intervalSec + rng() * jitterSec;
      return runDecision(situation);
    },
    dispose() {
      disposed = true;
    },
  };
}

export function createGeoBridge(): TornusGeoBridge {
  const placeCache = new Map<string, GeoPlaceSnapshot>();

  return {
    async fetchPlace(query: string, radiusMeters = 180): Promise<GeoPlaceSnapshot> {
      const key = `${query.trim().toLowerCase()}:${Math.round(radiusMeters)}`;
      const hit = placeCache.get(key);
      if (hit) return hit;

      if (typeof window !== "undefined" && window.__TORNUS_STANDALONE__) {
        const offline: GeoPlaceSnapshot = {
          query,
          displayName: `${query} (offline standalone)`,
          centerLat: 0,
          centerLon: 0,
          radiusMeters,
          attribution: "Offline standalone fallback",
          buildings: [],
          roads: [],
          landmarks: [],
          cached: false,
          fetchedAt: new Date().toISOString(),
        };
        placeCache.set(key, offline);
        return offline;
      }

      const resp = await fetch(
        `/api/geo/place?q=${encodeURIComponent(query)}&radius=${encodeURIComponent(String(radiusMeters))}`
      );
      if (!resp.ok) {
        throw new Error(`Geo place fetch failed (${resp.status}): ${await resp.text()}`);
      }
      const data = (await resp.json()) as GeoPlaceSnapshot;
      placeCache.set(key, data);
      return data;
    },
  };
}

export function createAiBridge(): TornusAiBridge {
  const knowledgeCache = new Map<string, KnowledgeDigest>();
  let offlineTurnCounter = 0;

  return {
    async fetchKnowledge(topic: string): Promise<KnowledgeDigest> {
      const key = topic.trim().toLowerCase();
      const hit = knowledgeCache.get(key);
      if (hit) return hit;

      if (typeof window !== "undefined" && window.__TORNUS_STANDALONE__) {
        const offline: KnowledgeDigest = {
          topic,
          title: topic,
          summary: "",
          extract: "",
          keyFacts: [],
          sourceUrl: "",
          cached: false,
          fetchedAt: new Date().toISOString(),
        };
        knowledgeCache.set(key, offline);
        return offline;
      }

      const resp = await fetch(`/api/knowledge/fetch?topic=${encodeURIComponent(topic)}`);
      if (!resp.ok) {
        throw new Error(`Knowledge fetch failed (${resp.status}): ${await resp.text()}`);
      }
      const data = (await resp.json()) as KnowledgeDigest;
      knowledgeCache.set(key, data);
      return data;
    },

    async snapDecide(params: {
      npcId: string;
      persona: string;
      situation: string;
      choices: string[];
    }): Promise<SnapDecisionResult> {
      if (typeof window !== "undefined" && window.__TORNUS_STANDALONE__) {
        const choices = params.choices.length > 0 ? params.choices : ["idle"];
        const choice = choices[offlineTurnCounter++ % choices.length] ?? "idle";
        return {
          choice,
          probabilities: { [choice]: 1 },
          confidence: 1,
          latencyMs: 0,
          model: "standalone-offline",
          fallback: true,
        };
      }

      const resp = await fetch("/api/npc/decide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      if (!resp.ok) {
        const fallbackChoice = params.choices[0] ?? "idle";
        return {
          choice: fallbackChoice,
          probabilities: { [fallbackChoice]: 1 },
          confidence: 1,
          latencyMs: 0,
          model: "local-fallback",
          fallback: true,
        };
      }
      return (await resp.json()) as SnapDecisionResult;
    },

    async npcSpeak(params: {
      npcId: string;
      name: string;
      persona: string;
      knowledge?: string;
      situation: string;
      recentDialogue?: string[];
    }): Promise<NpcSpeakResult> {
      if (typeof window !== "undefined" && window.__TORNUS_STANDALONE__) {
        return {
          text: "...",
          latencyMs: 0,
          model: "standalone-offline",
        };
      }

      const resp = await fetch("/api/npc/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      if (!resp.ok) {
        return {
          text: "...",
          latencyMs: 0,
          model: "local-fallback",
        };
      }
      return (await resp.json()) as NpcSpeakResult;
    },

    async consultSpecialist(question: string) {
      if (typeof window !== "undefined" && window.__TORNUS_STANDALONE__) {
        return {
          answer: "Offline standalone export.",
          label: "standalone",
          elapsedMs: 0,
          cachePct: 0,
          available: false,
        };
      }

      const resp = await fetch("/api/tornus/specialist/consult", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question }),
      });
      if (!resp.ok) {
        return {
          answer: "No Brain-B Specialist corpus is currently attached (launch Tornus with --specialist <dir>).",
          label: "none",
          elapsedMs: 0,
          cachePct: 0,
          available: false,
        };
      }
      const data = (await resp.json()) as {
        answer?: string;
        label?: string;
        elapsedMs?: number;
        usage?: { cachePct?: number };
      };
      return {
        answer: String(data.answer ?? ""),
        label: String(data.label ?? "specialist"),
        elapsedMs: Number(data.elapsedMs ?? 0),
        cachePct: Number(data.usage?.cachePct ?? 0),
        available: true,
      };
    },

    createSnapMind(opts: SnapMindOptions): SnapMindHandle {
      return buildSnapMind((p) => this.snapDecide(p), opts);
    },
  };
}
