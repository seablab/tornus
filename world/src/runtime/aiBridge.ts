import type { KnowledgeDigest, NpcSpeakResult, SnapDecisionResult, TornusAiBridge } from "./types";

export function createAiBridge(): TornusAiBridge {
  const knowledgeCache = new Map<string, KnowledgeDigest>();

  return {
    async fetchKnowledge(topic: string): Promise<KnowledgeDigest> {
      const key = topic.trim().toLowerCase();
      const hit = knowledgeCache.get(key);
      if (hit) return hit;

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
  };
}
