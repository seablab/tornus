import type {
  GeoPlaceSnapshot,
  KnowledgeDigest,
  NpcSpeakResult,
  SnapDecisionResult,
  TornusAiBridge,
  TornusGeoBridge,
} from "./types";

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
  };
}
