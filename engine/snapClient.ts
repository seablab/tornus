import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import type { TornusConfig } from "./config";

export interface SnapChoiceResponse {
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
  latencyMs: number;
  model: string;
  fallback: boolean;
}

/**
 * Calibrated behavioral decision client using SubQ Snap (/v1/systemone).
 * Falls back cleanly to a lightweight heuristic if Snap is not enabled on the user's API key.
 */
export class SnapClient {
  private readonly caPem?: Buffer;

  constructor(private readonly cfg: TornusConfig) {
    if (cfg.caFile && fs.existsSync(cfg.caFile)) {
      this.caPem = fs.readFileSync(cfg.caFile);
    }
  }

  async decide(params: {
    npcId: string;
    persona: string;
    situation: string;
    choices: string[];
  }): Promise<SnapChoiceResponse> {
    const cleanChoices = params.choices.map((c) => c.trim()).filter(Boolean);
    if (cleanChoices.length === 0) {
      return {
        choice: "idle",
        probabilities: { idle: 1 },
        confidence: 1,
        latencyMs: 0,
        model: "none",
        fallback: true,
      };
    }

    if (!this.cfg.apiKey) {
      return localFallback(cleanChoices, params.situation);
    }

    const criteria: Record<string, string> = {};
    for (const c of cleanChoices) {
      criteria[c] = c.replace(/_/g, " ");
    }

    const state = [
      `NPC_ID: ${params.npcId}`,
      `PERSONA: ${params.persona}`,
      `CURRENT_WORLD_SITUATION: ${params.situation}`,
    ].join("\n\n");

    const body = {
      model: this.cfg.snapModel,
      state,
      questions: {
        action: {
          type: "choice",
          instructions:
            "Select the single most believable, in-character next behavioral action for this NPC given their persona and the immediate situation.",
          criteria,
        },
      },
    };

    const t0 = performance.now();
    try {
      const reply = await this.postJson("/v1/systemone", body, 20_000);
      const latencyMs = Math.round(performance.now() - t0);
      const ans = reply?.answers?.action;
      if (!ans || typeof ans.choice !== "string") {
        return localFallback(cleanChoices, params.situation);
      }
      const probsRaw = (ans.probabilities ?? {}) as Record<string, number>;
      const probabilities: Record<string, number> = {};
      for (const [k, v] of Object.entries(probsRaw)) {
        probabilities[k] = Number(Number(v).toFixed(4));
      }
      const confidence = Number((probabilities[ans.choice] ?? 1).toFixed(4));
      return {
        choice: ans.choice,
        probabilities,
        confidence,
        latencyMs,
        model: String(reply?.model ?? this.cfg.snapModel),
        fallback: false,
      };
    } catch {
      return localFallback(cleanChoices, params.situation);
    }
  }

  private postJson(endpointPath: string, body: unknown, timeoutMs: number): Promise<any> {
    return new Promise((resolve, reject) => {
      const targetUrl = new URL(`${this.cfg.baseUrl}${endpointPath}`);
      const isHttps = targetUrl.protocol === "https:";
      const transport = isHttps ? https : http;
      const bodyStr = JSON.stringify(body);

      const headers: Record<string, string | number> = {
        Authorization: `Bearer ${this.cfg.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "Content-Length": Buffer.byteLength(bodyStr),
      };
      if (this.cfg.runHeader) {
        headers[this.cfg.runHeader] = "tornus_snap_npc";
      }

      const req = transport.request(
        {
          protocol: targetUrl.protocol,
          hostname: targetUrl.hostname,
          port: targetUrl.port || (isHttps ? 443 : 80),
          path: `${targetUrl.pathname}${targetUrl.search}`,
          method: "POST",
          headers,
          ca: isHttps ? this.caPem : undefined,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(Buffer.from(c)));
          res.on("end", () => {
            const raw = Buffer.concat(chunks).toString("utf-8");
            if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
              reject(new Error(`HTTP ${res.statusCode}: ${raw.slice(0, 200)}`));
              return;
            }
            try {
              resolve(JSON.parse(raw));
            } catch (err) {
              reject(err);
            }
          });
        }
      );

      req.setTimeout(timeoutMs, () => req.destroy(new Error("Snap timeout")));
      req.on("error", reject);
      req.write(bodyStr);
      req.end();
    });
  }
}

function localFallback(choices: string[], situation: string): SnapChoiceResponse {
  const low = situation.toLowerCase();
  let chosen = choices[0];
  for (const c of choices) {
    const tokens = c.toLowerCase().split(/[_\s-]+/);
    if (tokens.some((t) => t.length > 3 && low.includes(t))) {
      chosen = c;
      break;
    }
  }
  const probabilities: Record<string, number> = {};
  const rest = choices.length > 1 ? 0.35 / (choices.length - 1) : 0;
  for (const c of choices) {
    probabilities[c] = Number((c === chosen ? 0.65 : rest).toFixed(3));
  }
  return {
    choice: chosen,
    probabilities,
    confidence: 0.65,
    latencyMs: 1,
    model: "local-fallback",
    fallback: true,
  };
}
