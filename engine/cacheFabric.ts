import type { TornusConfig } from "./config";
import { SpecialistBrain, type SpecialistConsultResult, type SpecialistStatus } from "./specialist";

export interface FabricBankSpec {
  id: string;
  label: string;
  paths: string[];
  maxTokens?: number;
  maxFileBytes?: number;
}

export interface FabricBankSummary {
  id: string;
  label: string;
  status: SpecialistStatus;
  idleSec: number | null;
  needsKeepWarm: boolean;
}

export interface CacheFabricStatus {
  enabled: boolean;
  totalBrains: number; // Brain A + Specialist Banks
  specialistBanksCount: number;
  combinedContextPoolTokens: number;
  rolling60sInputTokens: number;
  tpmLimitTokensPerMin: number;
  tpmUtilizationPct: number;
  deterministicKeepWarmMin: number;
  cachedTokenTpmWeightAlpha: number;
  sustainablePoolTokensAlpha1: number;
  sustainablePoolTokensAlpha01: number;
  banks: FabricBankSummary[];
}

interface TpmSample {
  at: number;
  tokens: number;
}

/**
 * First-Class Software-Layer KV Cache Fabric / Context Pool (`C_sustainable = min(M_pool, K_max * W, (1 - u) * T_TPM * tau_keep / alpha)`).
 * Manages 1..N independent cached SpecialistBrain streams alongside Brain A (the live codebase),
 * enforces rolling-60s Input TPM awareness (empirically measured 4M–5M tok/min at alpha = 1.0 on subq-savant-1.4),
 * and exposes multi-bank Snap System-1 routing targets + preemptible keep-warm scheduling.
 */
export class KvCacheFabric {
  private readonly banks = new Map<string, { id: string; brain: SpecialistBrain }>();
  private readonly tpmLedger: TpmSample[] = [];
  private readonly tpmLimitPerMin: number;
  private readonly safeKeepWarmMin = 4.25; // Safely inside empirically measured <= 5.0m deterministic survival zone
  private readonly alpha = 1.0; // Empirically verified cached-token TPM weight on subq-savant-1.4
  private readonly reserveWorkFraction = 0.35;

  constructor(
    cfg: TornusConfig,
    specsOrBrains: Array<FabricBankSpec | { id?: string; brain: SpecialistBrain }>,
    opts?: { tpmLimitPerMin?: number }
  ) {
    this.tpmLimitPerMin = opts?.tpmLimitPerMin ?? 4_500_000;
    specsOrBrains.forEach((item, idx) => {
      if ("brain" in item) {
        const id = sanitizeBankId(item.id || `bank_${idx + 1}`);
        this.banks.set(id, { id, brain: item.brain });
      } else {
        const id = sanitizeBankId(item.id || `bank_${idx + 1}`);
        const brain = new SpecialistBrain(cfg, item.paths, {
          label: item.label,
          maxTokens: item.maxTokens,
          maxFileBytes: item.maxFileBytes,
        });
        this.banks.set(id, { id, brain });
      }
    });
  }

  /** Parse CLI `--specialist` entries supporting either `label=path1,path2` or plain `path1,path2`. */
  static parseSpecs(rawSpecs: string[], cwd = process.cwd()): FabricBankSpec[] {
    const out: FabricBankSpec[] = [];
    rawSpecs.forEach((raw, idx) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      const eq = trimmed.indexOf("=");
      let label: string;
      let pathListRaw: string;
      if (eq > 0 && !trimmed.slice(0, eq).includes("/") && !trimmed.slice(0, eq).includes("\\")) {
        label = trimmed.slice(0, eq).trim();
        pathListRaw = trimmed.slice(eq + 1).trim();
      } else {
        label = `Specialist Bank ${idx + 1}`;
        pathListRaw = trimmed;
      }
      const paths = pathListRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((p) => (p.startsWith("/") ? p : `${cwd.replace(/\/+$/, "")}/${p}`));
      if (paths.length === 0) return;
      const id = sanitizeBankId(eq > 0 ? label : `bank_${idx + 1}`);
      out.push({ id, label, paths });
    });
    return out;
  }

  hasBanks(): boolean {
    return this.banks.size > 0;
  }

  getBankDescriptors(): Array<{ id: string; label: string; estTokens: number; primed: boolean }> {
    return Array.from(this.banks.values()).map(({ id, brain }) => {
      const st = brain.getStatus();
      return {
        id,
        label: st.label,
        estTokens: st.lastMeasuredPromptTokens || st.estTokens,
        primed: st.primed,
      };
    });
  }

  getPrimaryBrain(): SpecialistBrain | null {
    const first = this.banks.values().next().value;
    return first ? first.brain : null;
  }

  getBank(id: string): SpecialistBrain | null {
    return this.banks.get(id)?.brain ?? null;
  }

  recordTokenUsage(tokens: number): void {
    const n = Math.max(0, Math.round(tokens));
    if (n <= 0) return;
    const now = Date.now();
    this.tpmLedger.push({ at: now, tokens: n });
    this.pruneLedger(now);
  }

  private pruneLedger(now = Date.now()): void {
    const cutoff = now - 60_000;
    while (this.tpmLedger.length > 0 && this.tpmLedger[0].at < cutoff) {
      this.tpmLedger.shift();
    }
  }

  getRolling60sInputTokens(): number {
    this.pruneLedger();
    return this.tpmLedger.reduce((sum, s) => sum + s.tokens, 0);
  }

  canFitInTpmBudget(tokens: number, maxFraction = 0.85): boolean {
    return this.getRolling60sInputTokens() + tokens <= this.tpmLimitPerMin * maxFraction;
  }

  getStatus(brainATokens = 0): CacheFabricStatus {
    const now = Date.now();
    const banks: FabricBankSummary[] = [];
    let specialistTokens = 0;

    for (const { id, brain } of this.banks.values()) {
      const st = brain.getStatus();
      const tok = st.lastMeasuredPromptTokens || st.estTokens;
      specialistTokens += tok;
      const idleSec = st.lastCacheTouchAt ? Math.max(0, Math.round((now - st.lastCacheTouchAt) / 1000)) : null;
      const needsKeepWarm = Boolean(st.primed && idleSec !== null && idleSec >= Math.round(this.safeKeepWarmMin * 60 * 0.82));
      banks.push({ id, label: st.label, status: st, idleSec, needsKeepWarm });
    }

    const rolling = this.getRolling60sInputTokens();
    const tpmUtilizationPct = Number(Math.min(100, (rolling / Math.max(1, this.tpmLimitPerMin)) * 100).toFixed(1));
    const sustainableAlpha1 = Math.round((1 - this.reserveWorkFraction) * this.tpmLimitPerMin * this.safeKeepWarmMin / this.alpha);
    const sustainableAlpha01 = Math.round(sustainableAlpha1 / 0.1);

    return {
      enabled: this.banks.size > 0,
      totalBrains: 1 + this.banks.size,
      specialistBanksCount: this.banks.size,
      combinedContextPoolTokens: brainATokens + specialistTokens,
      rolling60sInputTokens: rolling,
      tpmLimitTokensPerMin: this.tpmLimitPerMin,
      tpmUtilizationPct,
      deterministicKeepWarmMin: this.safeKeepWarmMin,
      cachedTokenTpmWeightAlpha: this.alpha,
      sustainablePoolTokensAlpha1: sustainableAlpha1,
      sustainablePoolTokensAlpha01: sustainableAlpha01,
      banks,
    };
  }

  getTotalUsd(): number {
    let total = 0;
    for (const { brain } of this.banks.values()) {
      total += brain.getStatus().totalUsd;
    }
    return Number(total.toFixed(5));
  }

  /**
   * Prime all attached specialist banks while obeying SubQ's empirical rolling 60s ITPM ceiling:
   * - Accounts for already-consumed rolling 60s tokens (e.g. Brain A prime) and ~1.25x code token density.
   * - If the combined estimated real tokens fit comfortably inside remaining 60s headroom, primes in parallel.
   * - Otherwise primes sequentially and waits cleanly for the rolling 60s TPM window to clear between banks.
   */
  async primeAll(signal?: AbortSignal): Promise<SpecialistStatus[]> {
    const list = Array.from(this.banks.values());
    if (list.length === 0) return [];
    const unprimed = list.filter((b) => !b.brain.getStatus().primed);
    if (unprimed.length === 0) return list.map((b) => b.brain.getStatus());

    const totalUnprimedRealEst = unprimed.reduce(
      (s, b) => s + Math.round(b.brain.getStatus().estTokens * 1.25),
      0
    );
    const rollingNow = this.getRolling60sInputTokens();
    const safeCap = Math.round(this.tpmLimitPerMin * 0.88);
    if (unprimed.length > 1 && rollingNow + totalUnprimedRealEst <= safeCap) {
      await Promise.all(
        unprimed.map(async (b) => {
          const st = await b.brain.prime(signal);
          this.recordTokenUsage(st.lastMeasuredPromptTokens);
        })
      );
      return list.map((b) => b.brain.getStatus());
    }

    for (const b of unprimed) {
      const bankRealEst = Math.round(b.brain.getStatus().estTokens * 1.25);
      // If priming this bank would exceed the rolling 60s ITPM cap, pause cleanly until older entries age out.
      while (!signal?.aborted) {
        const rolling = this.getRolling60sInputTokens();
        if (rolling === 0 || rolling + bankRealEst <= safeCap) break;
        const oldestAt = this.tpmLedger[0]?.at ?? Date.now();
        const waitMs = Math.max(1_500, Math.min(62_000, oldestAt + 61_000 - Date.now()));
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, waitMs);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(t);
              reject(new Error("Fabric priming cancelled."));
            },
            { once: true }
          );
        });
      }
      const st = await b.brain.prime(signal);
      this.recordTokenUsage(st.lastMeasuredPromptTokens);
    }
    return list.map((b) => b.brain.getStatus());
  }

  async consult(question: string, bankId?: string, signal?: AbortSignal): Promise<SpecialistConsultResult & { bankId: string }> {
    const entry = bankId ? this.banks.get(bankId) : this.banks.values().next().value;
    if (!entry) {
      throw new Error(bankId ? `Specialist bank "${bankId}" not found in KV Cache Fabric.` : "No Specialist banks attached to KV Cache Fabric.");
    }
    const res = await entry.brain.consult(question, signal);
    this.recordTokenUsage(res.usage.promptTokens);
    return { ...res, bankId: entry.id };
  }

  /**
   * TPM-aware keep-warm sweep: refreshes at most ONE stale primed bank per tick if rolling 60s TPM
   * has headroom, preventing 429 storms across multi-brain pools.
   */
  async keepWarmStalestBank(signal?: AbortSignal): Promise<{ bankId: string; cachePct: number; elapsedMs: number; usd: number } | null> {
    const now = Date.now();
    let stalest: { id: string; brain: SpecialistBrain; idleMs: number; tok: number } | null = null;
    for (const { id, brain } of this.banks.values()) {
      const st = brain.getStatus();
      if (!st.primed || st.busy || !st.lastCacheTouchAt) continue;
      const idleMs = now - st.lastCacheTouchAt;
      if (idleMs < 210_000) continue; // Only refresh after 3.5 minutes idle
      const tok = st.lastMeasuredPromptTokens || st.estTokens;
      if (!stalest || idleMs > stalest.idleMs) {
        stalest = { id, brain, idleMs, tok };
      }
    }
    if (!stalest) return null;
    if (!this.canFitInTpmBudget(stalest.tok, 0.85)) {
      return null; // Wait for rolling TPM window to clear instead of tripping 429
    }
    const ping = await stalest.brain.keepWarmPing(signal);
    this.recordTokenUsage(stalest.tok);
    return { bankId: stalest.id, ...ping };
  }
}

function sanitizeBankId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 28);
  return cleaned || "bank_1";
}
