import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { estimateSavantUsd, type TornusConfig } from "./config";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface SavantUsage {
  promptTokens: number;
  cachedTokens: number;
  cachePct: number;
  completionTokens: number;
  reasoningTokens: number;
  estimatedUsd: number;
}

export interface SavantStreamCallbacks {
  onPhase?: (phase: "connecting" | "prefilling" | "reasoning" | "streaming") => void;
  onReasoningDelta?: (chunk: string, elapsedMs: number) => void;
  onReasoningProgress?: (reasoningTokens: number, elapsedMs: number) => void;
  onContentDelta?: (chunk: string, elapsedMs: number) => void;
  onRetry?: (attempt: number, reason: string, waitMs: number) => void;
}

export interface SavantCallResult {
  content: string;
  reasoning: string;
  finishReason: string;
  model: string;
  usage: SavantUsage;
  ttftMs: number | null;
  firstContentMs: number | null;
  elapsedMs: number;
  attempts: number;
}

export class SavantApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly retryAfterSec?: number
  ) {
    super(`HTTP ${status} (${code}): ${message}`);
  }
}

const TRANSIENT_STATUSES = new Set([0, 408, 429, 502, 503, 504]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SavantClient {
  private readonly caPem?: Buffer;

  constructor(private readonly cfg: TornusConfig) {
    if (cfg.caFile && fs.existsSync(cfg.caFile)) {
      this.caPem = fs.readFileSync(cfg.caFile);
    }
  }

  get config(): TornusConfig {
    return this.cfg;
  }

  async chatStream(
    messages: ChatMessage[],
    opts?: {
      model?: string;
      maxTokens?: number;
      reasoningEffort?: "low" | "high" | "max";
      /** Client-side circuit breaker: abort runaway reasoning if reasoning chunks exceed this ceiling before any content token arrives. */
      maxReasoningTokens?: number;
      runName?: string;
      timeoutMs?: number;
      maxRetries?: number;
      signal?: AbortSignal;
      callbacks?: SavantStreamCallbacks;
    }
  ): Promise<SavantCallResult> {
    if (!this.cfg.apiKey) {
      throw new SavantApiError(
        401,
        "missing_api_key",
        "SUBQ_API_KEY is not configured. Get a key at https://console.subq.ai, add SUBQ_API_KEY=... to .env.local (or re-run Start-Tornus.bat on Windows), and restart Tornus."
      );
    }

    const model = opts?.model ?? this.cfg.savantModel;
    const maxTokens = opts?.maxTokens ?? this.cfg.maxTokens;
    const reasoningEffort = opts?.reasoningEffort ?? this.cfg.reasoningEffort;
    const timeoutMs = opts?.timeoutMs ?? 240_000;
    const maxRetries = opts?.maxRetries ?? 4;

    const payload: Record<string, unknown> = {
      model,
      messages,
      max_tokens: maxTokens,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (model.startsWith("subq-savant")) {
      payload.reasoning_effort = reasoningEffort;
    }

    let attempt = 0;
    while (true) {
      if (opts?.signal?.aborted) {
        throw new SavantApiError(499, "aborted", "Request cancelled by user.");
      }
      attempt++;
      try {
        return await this.executeStreamOnce(payload, {
          runName: opts?.runName,
          timeoutMs,
          maxReasoningTokens: opts?.maxReasoningTokens,
          signal: opts?.signal,
          callbacks: opts?.callbacks,
          attempts: attempt,
        });
      } catch (err) {
        if (opts?.signal?.aborted || (err instanceof SavantApiError && err.code === "aborted")) {
          throw new SavantApiError(499, "aborted", "Request cancelled by user.");
        }
        if (err instanceof SavantApiError && err.code === "reasoning_budget_exceeded") {
          throw err;
        }
        const apiErr =
          err instanceof SavantApiError
            ? err
            : new SavantApiError(0, "network_error", err instanceof Error ? err.message : String(err));
        const isTransient =
          TRANSIENT_STATUSES.has(apiErr.status) ||
          apiErr.message.toLowerCase().includes("rate limit") ||
          apiErr.message.toLowerCase().includes("too many requests");
        if (!isTransient || attempt > maxRetries) {
          throw apiErr;
        }
        const isTpmRateLimit =
          apiErr.status === 429 ||
          apiErr.message.toLowerCase().includes("tokens per minute") ||
          apiErr.message.toLowerCase().includes("rate limit");
        const waitMs =
          apiErr.retryAfterSec !== undefined
            ? Math.min(apiErr.retryAfterSec * 1000, 65_000)
            : isTpmRateLimit
              ? Math.min(20_000 + (attempt - 1) * 14_000, 62_000) + Math.floor(Math.random() * 1_500)
              : Math.min(2000 * 2 ** (attempt - 1), 25_000) + Math.floor(Math.random() * 800);
        opts?.callbacks?.onRetry?.(attempt, apiErr.message, waitMs);
        await sleep(waitMs);
      }
    }
  }

  private executeStreamOnce(
    payload: Record<string, unknown>,
    opts: {
      runName?: string;
      timeoutMs: number;
      maxReasoningTokens?: number;
      signal?: AbortSignal;
      callbacks?: SavantStreamCallbacks;
      attempts: number;
    }
  ): Promise<SavantCallResult> {
    return new Promise((resolve, reject) => {
      const targetUrl = new URL(`${this.cfg.baseUrl}/v1/chat/completions`);
      const bodyStr = JSON.stringify(payload);
      const headers: Record<string, string | number> = {
        Authorization: `Bearer ${this.cfg.apiKey}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
        "Content-Length": Buffer.byteLength(bodyStr),
      };
      if (opts.runName && this.cfg.runHeader) {
        headers[this.cfg.runHeader] = opts.runName.slice(0, 128);
      }

      const isHttps = targetUrl.protocol === "https:";
      const transport = isHttps ? https : http;
      const t0 = performance.now();
      opts.callbacks?.onPhase?.("connecting");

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
          const status = res.statusCode ?? 0;
          const ctype = String(res.headers["content-type"] ?? "").toLowerCase();

          if (status < 200 || status >= 300) {
            const chunks: Buffer[] = [];
            res.on("data", (c) => chunks.push(Buffer.from(c)));
            res.on("end", () => {
              const raw = Buffer.concat(chunks).toString("utf-8");
              let code = "http_error";
              let message = raw.slice(0, 400);
              try {
                const parsed = JSON.parse(raw);
                const err = parsed?.error ?? parsed?.detail;
                if (err && typeof err === "object") {
                  code = String(err.code ?? err.type ?? err.error_type ?? code);
                  message = String(err.message ?? message);
                }
              } catch {
                // Keep raw text
              }
              const raHeader = res.headers["retry-after"];
              const retryAfter = raHeader ? Number(raHeader) : undefined;
              reject(
                new SavantApiError(
                  status,
                  code,
                  message,
                  Number.isFinite(retryAfter) ? retryAfter : undefined
                )
              );
            });
            return;
          }

          opts.callbacks?.onPhase?.("prefilling");

          // Non-SSE fallback JSON handling
          if (!ctype.includes("text/event-stream")) {
            const chunks: Buffer[] = [];
            res.on("data", (c) => chunks.push(Buffer.from(c)));
            res.on("end", () => {
              try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
                const choice = parsed?.choices?.[0] ?? {};
                const msg = choice?.message ?? {};
                const elapsedMs = Math.round(performance.now() - t0);
                const usage = normalizeUsage(parsed?.usage);
                resolve({
                  content: String(msg.content ?? ""),
                  reasoning: String(msg.reasoning_content ?? msg.reasoning ?? ""),
                  finishReason: String(choice.finish_reason ?? "stop"),
                  model: String(parsed?.model ?? payload.model),
                  usage,
                  ttftMs: elapsedMs,
                  firstContentMs: elapsedMs,
                  elapsedMs,
                  attempts: opts.attempts,
                });
              } catch (e) {
                reject(e);
              }
            });
            return;
          }

          const contentParts: string[] = [];
          const reasoningParts: string[] = [];
          let finishReason = "stop";
          let returnedModel = String(payload.model);
          let rawUsage: Record<string, unknown> = {};
          let ttftMs: number | null = null;
          let firstContentMs: number | null = null;
          let inReasoning = false;
          let inContent = false;
          let liveReasoningChunks = 0;
          let lastProgressEmit = 0;
          let lineBuf = "";
          let dataLines: string[] = [];
          let streamError: SavantApiError | null = null;
          let reasoningAborted = false;

          const consumeEvent = (rawData: string) => {
            const trimmed = rawData.trim();
            if (!trimmed || trimmed === "[DONE]") return;
            let chunk: Record<string, unknown>;
            try {
              chunk = JSON.parse(trimmed);
            } catch {
              return;
            }
            if (chunk.error && !chunk.choices) {
              const err = chunk.error as Record<string, unknown>;
              streamError = new SavantApiError(
                200,
                String(err.code ?? "stream_error"),
                String(err.message ?? "upstream stream error")
              );
              return;
            }
            if (typeof chunk.model === "string") returnedModel = chunk.model;
            if (chunk.usage && typeof chunk.usage === "object") {
              rawUsage = chunk.usage as Record<string, unknown>;
            }
            const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
            if (choices.length === 0) return;
            const c0 = choices[0] as Record<string, unknown>;
            if (typeof c0.finish_reason === "string") finishReason = c0.finish_reason;
            const delta = (c0.delta ?? {}) as Record<string, unknown>;
            const nowMs = Math.round(performance.now() - t0);

            const rc = delta.reasoning_content ?? delta.reasoning;
            const hasRedactedReasoning =
              !inContent &&
              (("reasoning" in delta && delta.reasoning === null) ||
                ("reasoning_content" in delta && delta.reasoning_content === null));
            if ((typeof rc === "string" && rc.length > 0) || hasRedactedReasoning) {
              if (ttftMs === null) ttftMs = nowMs;
              if (!inReasoning) {
                inReasoning = true;
                opts.callbacks?.onPhase?.("reasoning");
              }
              liveReasoningChunks++;
              if (typeof rc === "string" && rc.length > 0) {
                reasoningParts.push(rc);
                opts.callbacks?.onReasoningDelta?.(rc, nowMs);
              }
              if (liveReasoningChunks === 1 || liveReasoningChunks - lastProgressEmit >= 25) {
                lastProgressEmit = liveReasoningChunks;
                opts.callbacks?.onReasoningProgress?.(liveReasoningChunks, nowMs);
              }
              if (
                opts.maxReasoningTokens &&
                opts.maxReasoningTokens > 0 &&
                !inContent &&
                liveReasoningChunks >= opts.maxReasoningTokens
              ) {
                reasoningAborted = true;
                cleanupSignal();
                const breakerErr = new SavantApiError(
                  499,
                  "reasoning_budget_exceeded",
                  `Runaway reasoning circuit breaker tripped after ${liveReasoningChunks.toLocaleString()} reasoning steps with 0 code tokens emitted (${(nowMs / 1000).toFixed(1)}s).`
                );
                req.destroy(breakerErr);
                return;
              }
            }

            const cc = delta.content;
            if (typeof cc === "string" && cc.length > 0) {
              if (ttftMs === null) ttftMs = nowMs;
              if (firstContentMs === null) firstContentMs = nowMs;
              if (!inContent) {
                inContent = true;
                opts.callbacks?.onPhase?.("streaming");
              }
              contentParts.push(cc);
              opts.callbacks?.onContentDelta?.(cc, nowMs);
            }
          };

          res.setEncoding("utf-8");
          res.on("data", (chunk: string) => {
            if (reasoningAborted) return;
            lineBuf += chunk;
            const lines = lineBuf.split(/\r?\n/);
            lineBuf = lines.pop() ?? "";
            for (const line of lines) {
              if (reasoningAborted) return;
              if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trimStart());
              } else if (line === "" && dataLines.length > 0) {
                consumeEvent(dataLines.join("\n"));
                dataLines = [];
              }
            }
          });

          res.on("end", () => {
            if (reasoningAborted) return;
            if (lineBuf.startsWith("data:")) {
              dataLines.push(lineBuf.slice(5).trimStart());
            }
            if (dataLines.length > 0) {
              consumeEvent(dataLines.join("\n"));
            }
            if (streamError) {
              reject(streamError);
              return;
            }
            const elapsedMs = Math.round(performance.now() - t0);
            resolve({
              content: contentParts.join(""),
              reasoning: reasoningParts.join(""),
              finishReason,
              model: returnedModel,
              usage: normalizeUsage(rawUsage),
              ttftMs,
              firstContentMs,
              elapsedMs,
              attempts: opts.attempts,
            });
          });

          res.on("error", (err) => {
            reject(new SavantApiError(0, "stream_read_error", err.message));
          });
        }
      );

      const onAbort = () => {
        req.destroy(new SavantApiError(499, "aborted", "Request cancelled by user."));
      };
      if (opts.signal) {
        if (opts.signal.aborted) {
          onAbort();
          return;
        }
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }
      const cleanupSignal = () => {
        opts.signal?.removeEventListener("abort", onAbort);
      };

      req.setTimeout(opts.timeoutMs, () => {
        cleanupSignal();
        req.destroy(new SavantApiError(408, "timeout", `Request timed out after ${opts.timeoutMs}ms`));
      });

      req.on("error", (err) => {
        cleanupSignal();
        if (err instanceof SavantApiError) {
          reject(err);
        } else {
          reject(new SavantApiError(0, "network_error", err.message));
        }
      });

      req.on("close", cleanupSignal);

      req.write(bodyStr);
      req.end();
    });
  }
}

function normalizeUsage(raw: Record<string, unknown> | undefined): SavantUsage {
  const promptTokens = Number(raw?.prompt_tokens ?? 0) || 0;
  const completionTokens = Number(raw?.completion_tokens ?? 0) || 0;
  const ptd = (raw?.prompt_tokens_details ?? {}) as Record<string, unknown>;
  const ctd = (raw?.completion_tokens_details ?? {}) as Record<string, unknown>;
  const cachedTokens = Number(ptd.cached_tokens ?? 0) || 0;
  const reasoningTokens = Number(ctd.reasoning_tokens ?? 0) || 0;
  const cachePct = promptTokens > 0 ? Number(((100 * cachedTokens) / promptTokens).toFixed(3)) : 0;
  const estimatedUsd = Number(
    estimateSavantUsd({ promptTokens, cachedTokens, completionTokens }).toFixed(5)
  );
  return {
    promptTokens,
    cachedTokens,
    cachePct,
    completionTokens,
    reasoningTokens,
    estimatedUsd,
  };
}
