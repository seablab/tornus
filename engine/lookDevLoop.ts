import fs from "node:fs";
import path from "node:path";
import type {
  HostAdapter,
  RenderProbeCamera,
  RenderProbeMode,
  RenderProbeResult,
} from "./adapter";
import type { ReferenceDeltaMetrics } from "./referenceMetrics";
import type { MutationTurnRecord, SessionStatus, StreamEvent } from "./session";
import {
  enrichAndPersistProbe,
  VisionCriticClient,
  type LookDevCritiqueTicket,
} from "./visionCritic";

export interface LookDevSessionLike {
  getStatus(): SessionStatus;
  getHostAdapter(): HostAdapter;
  getRootDir(): string;
  getCapabilities?(): { renderer?: string; pathTracing?: boolean };
  /** Optional cached real-world reference photos from recent pre-build grounding for side-by-side VLM critique. */
  getLastReferencePhotoPaths?(): string[];
  prime?(onEvent?: (evt: StreamEvent) => void, signal?: AbortSignal): Promise<SessionStatus>;
  mutate(
    instruction: string,
    liveState: Record<string, unknown> | undefined,
    onEvent?: (evt: StreamEvent) => void,
    signal?: AbortSignal,
    opts?: {
      isAutoHeal?: boolean;
      isLookDevPass?: boolean;
      skipAutoSpec?: boolean;
    }
  ): Promise<MutationTurnRecord>;
  undo(): { undoneId: number; revertedFiles: string[]; status: SessionStatus };
}

export interface LookDevRunOptions {
  goal?: string;
  maxPasses?: number;
  targetScore?: number;
  mode?: RenderProbeMode;
  includeReference?: boolean;
  referenceSamples?: number;
  maxBounces?: number;
  targetModule?: string;
  camera?: RenderProbeCamera;
  resolution?: [number, number];
  /** Hard total USD ceiling (Savant + VLM critic combined) before stopping early. Default: $0.50. */
  maxUsd?: number;
  /** Score drop tolerance before treating a pass as a regression. Default: 2 points. */
  regressionTolerance?: number;
  /** Stop early after this many consecutive reverted passes. Default: 2. */
  maxConsecutiveReverts?: number;
  /** Milliseconds to wait after hot-swap before probing the updated live frame. Default: 700ms. */
  settleDelayMs?: number;
  /** Capture baseline probe & critique only ($0 Savant spend). */
  dryRun?: boolean;
  /** Optional explicit local paths to real-world reference photos for side-by-side fidelity critique. */
  referencePhotoPaths?: string[];
  /** Automatically frame tight hero close-up crops (head/armor & belt/feet) when characters exist in liveState (default true). */
  includeHeroCloseups?: boolean;
}

export interface KeepBestDecision {
  keep: boolean;
  reason: string;
}

export interface LookDevPassRecord {
  pass: number; // 0 = baseline, 1..N = refinement passes
  outcome: "baseline" | "kept" | "reverted" | "noop";
  reason: string;
  score: number;
  deterministicScore: number;
  visualScore: number | null;
  hasHardFailure: boolean;
  critique: LookDevCritiqueTicket;
  probe: {
    ok: boolean;
    mode: RenderProbeMode;
    renderMs: number;
    imagePath?: string;
    referenceImagePath?: string;
    comparisonStripPath?: string;
    referenceSamples?: number;
    pixelStats?: RenderProbeResult["pixelStats"];
    referenceDelta?: ReferenceDeltaMetrics;
    error?: string;
  };
  mutation?: {
    turnId: number;
    summary: string;
    filesChanged: string[];
    cachePct: number;
    elapsedMs: number;
    usd: number;
    reverted?: boolean;
  };
  elapsedMs: number;
}

export interface LookDevRunReport {
  runId: string;
  startedAt: string;
  finishedAt: string;
  outDir: string;
  goal: string;
  rendererKind: string;
  visionProvider: string;
  dryRun: boolean;
  baselineScore: number;
  bestScore: number;
  bestPass: number;
  finalScore: number;
  converged: boolean;
  stopReason: string;
  passesAttempted: number;
  passesKept: number;
  passesReverted: number;
  totalUsd: number;
  totalElapsedMs: number;
  passes: LookDevPassRecord[];
}

export type LookDevStreamEvent =
  | {
      type: "lookdev_start";
      runId: string;
      goal: string;
      maxPasses: number;
      targetScore: number;
      mode: RenderProbeMode;
      includeReference: boolean;
      targetModule?: string;
      visionProvider: string;
      dryRun: boolean;
    }
  | { type: "probe_start"; pass: number; mode: RenderProbeMode; includeReference: boolean; targetModule?: string }
  | {
      type: "probe_done";
      pass: number;
      ok: boolean;
      renderMs: number;
      imageFile?: string;
      referenceFile?: string;
      comparisonStripFile?: string;
      referenceDelta?: ReferenceDeltaMetrics;
      error?: string;
    }
  | { type: "critique"; pass: number; ticket: LookDevCritiqueTicket }
  | { type: "pass_start"; pass: number; maxPasses: number; briefPreview: string }
  | { type: "mutation_event"; pass: number; event: StreamEvent }
  | { type: "pass_kept"; pass: number; record: LookDevPassRecord; bestScore: number }
  | { type: "pass_reverted"; pass: number; record: LookDevPassRecord; bestScore: number; revertedFiles: string[] }
  | { type: "lookdev_done"; report: LookDevRunReport; status: SessionStatus }
  | { type: "lookdev_error"; message: string };

/**
 * Pure Keep-Best checkpoint gate comparing a candidate Look-Dev pass against the current best checkpoint.
 */
export function evaluateKeepBestDecision(params: {
  bestTicket: LookDevCritiqueTicket;
  bestReferenceDelta?: ReferenceDeltaMetrics;
  candidateTicket: LookDevCritiqueTicket;
  candidateReferenceDelta?: ReferenceDeltaMetrics;
  filesChangedCount: number;
  regressionTolerance?: number;
}): KeepBestDecision {
  const tol = Math.max(0, params.regressionTolerance ?? 2);
  const best = params.bestTicket;
  const cand = params.candidateTicket;

  if (cand.hasHardFailure && !best.hasHardFailure) {
    return {
      keep: false,
      reason: `Introduced hard failure (${cand.defects[0]?.message || "blank/error frame"}).`,
    };
  }
  if (!cand.hasHardFailure && best.hasHardFailure) {
    return {
      keep: true,
      reason: `Resolved baseline hard failure (score ${best.score} -> ${cand.score}).`,
    };
  }

  // Guard against real-time lighting/shader regression relative to path-traced ground truth
  if (params.bestReferenceDelta && params.candidateReferenceDelta) {
    const ssimDrop = params.bestReferenceDelta.ssim - params.candidateReferenceDelta.ssim;
    const rmseRise = params.candidateReferenceDelta.rmse - params.bestReferenceDelta.rmse;
    if (ssimDrop > 0.08 && rmseRise > 0.05) {
      return {
        keep: false,
        reason: `Path-traced reference alignment regressed (SSIM ${params.bestReferenceDelta.ssim.toFixed(3)} -> ${params.candidateReferenceDelta.ssim.toFixed(3)}, RMSE ${params.bestReferenceDelta.rmse.toFixed(3)} -> ${params.candidateReferenceDelta.rmse.toFixed(3)}).`,
      };
    }
  }

  if (cand.score > best.score) {
    return {
      keep: true,
      reason: `Quality score improved (${best.score} -> ${cand.score}).`,
    };
  }

  const bestSevere = best.defects.filter((d) => d.severity === "critical" || d.severity === "major").length;
  const candSevere = cand.defects.filter((d) => d.severity === "critical" || d.severity === "major").length;
  if (cand.score >= best.score - tol && candSevere < bestSevere) {
    return {
      keep: true,
      reason: `Reduced severe defects (${bestSevere} -> ${candSevere}) within score tolerance (${best.score} -> ${cand.score}).`,
    };
  }

  if (cand.score >= best.score && params.filesChangedCount > 0 && candSevere <= bestSevere) {
    return {
      keep: true,
      reason: `Maintained quality score (${cand.score}/100) with surgical refinement.`,
    };
  }

  return {
    keep: false,
    reason: `Quality score regressed (${best.score} -> ${cand.score}); reverting to best checkpoint.`,
  };
}

function summarizeProbeForRecord(probe: RenderProbeResult): LookDevPassRecord["probe"] {
  return {
    ok: probe.ok,
    mode: probe.mode,
    renderMs: probe.renderMs,
    ...(probe.imagePath ? { imagePath: probe.imagePath } : {}),
    ...(probe.referenceImagePath ? { referenceImagePath: probe.referenceImagePath } : {}),
    ...(probe.comparisonStripPath ? { comparisonStripPath: probe.comparisonStripPath } : {}),
    ...(typeof probe.referenceSamples === "number" ? { referenceSamples: probe.referenceSamples } : {}),
    ...(probe.pixelStats ? { pixelStats: probe.pixelStats } : {}),
    ...(probe.referenceDelta ? { referenceDelta: probe.referenceDelta } : {}),
    ...(probe.error ? { error: probe.error } : {}),
  };
}

function deriveHeroCloseupCameras(
  probe: RenderProbeResult
): Array<{ tag: string; camera: RenderProbeCamera }> {
  const ls = probe.liveState && typeof probe.liveState === "object" ? (probe.liveState as Record<string, any>) : null;
  const entities: any[] = Array.isArray(ls?.world?.spatial?.entities) ? ls.world.spatial.entities : [];
  if (entities.length === 0) return [];

  const HERO_RE =
    /\b(human|humanoid|character|centurion|legionary|legionnaire|soldier|knight|comedian|lincoln|guard|npc|hero|avatar)\b/i;

  const extractBox = (e: any): { cx: number; cz: number; minY: number; height: number } | null => {
    const b = e?.bounds ?? e?.aabb ?? null;
    if (b?.min && b?.max) {
      const minX = Number(b.min.x ?? b.min[0]);
      const maxX = Number(b.max.x ?? b.max[0]);
      const minY = Number(b.min.y ?? b.min[1]);
      const maxY = Number(b.max.y ?? b.max[1]);
      const minZ = Number(b.min.z ?? b.min[2]);
      const maxZ = Number(b.max.z ?? b.max[2]);
      if ([minX, maxX, minY, maxY, minZ, maxZ].every(Number.isFinite) && maxY - minY >= 0.9) {
        return { cx: (minX + maxX) * 0.5, cz: (minZ + maxZ) * 0.5, minY, height: maxY - minY };
      }
    }
    const p = e?.position ?? e?.center ?? null;
    if (p) {
      const cx = Number(p.x ?? p[0]);
      const cy = Number(p.y ?? p[1]);
      const cz = Number(p.z ?? p[2]);
      const h = Number(e?.height ?? e?.size?.y ?? 1.75);
      if ([cx, cy, cz, h].every(Number.isFinite) && h >= 0.9) {
        return { cx, cz, minY: Math.max(0, cy), height: h };
      }
    }
    return null;
  };

  let picked: { cx: number; cz: number; minY: number; height: number } | null = null;
  for (const e of entities) {
    const name = String(e?.name ?? "");
    const box = extractBox(e);
    if (!box) continue;
    if (HERO_RE.test(name)) {
      picked = box;
      break;
    }
    if (!picked && box.height >= 1.25 && box.height <= 2.35) {
      picked = box;
    }
  }
  if (!picked) return [];

  const { cx, cz, minY, height } = picked;
  return [
    {
      tag: "hero-upper",
      camera: {
        position: [Number((cx + 0.34).toFixed(3)), Number((minY + height * 0.78).toFixed(3)), Number((cz + 1.55).toFixed(3))],
        lookAt: [Number(cx.toFixed(3)), Number((minY + height * 0.74).toFixed(3)), Number(cz.toFixed(3))],
        fov: 32,
      },
    },
    {
      tag: "hero-lower",
      camera: {
        position: [Number((cx + 0.34).toFixed(3)), Number((minY + height * 0.34).toFixed(3)), Number((cz + 1.55).toFixed(3))],
        lookAt: [Number(cx.toFixed(3)), Number((minY + height * 0.30).toFixed(3)), Number(cz.toFixed(3))],
        fov: 32,
      },
    },
  ];
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Engine-Agnostic Closed-Loop Look-Dev Runner.
 *
 * Works identically over any HostAdapter implementing `renderProbe`:
 *   - Mode 1 Three.js (live browser WebGPU + WebGPUPathTracer oracle)
 *   - Mode 2 Wrapped web apps (live canvas + DOM critic)
 *   - Mode 3 External 3D engines (Blender Cycles/EEVEE, Unreal Lumen/Path Tracer via HttpHostAdapter)
 *
 * Keeps SubQ Savant at 99.8%+ prefix cache reuse by feeding ONLY a compact Look-Dev Ticket
 * per pass and automatically reverting any pass that regresses the best checkpoint via `session.undo()`.
 */
export class LookDevRunner {
  constructor(
    private readonly session: LookDevSessionLike,
    private readonly critic: VisionCriticClient
  ) {}

  async run(
    opts: LookDevRunOptions = {},
    onEvent?: (evt: LookDevStreamEvent) => void,
    signal?: AbortSignal
  ): Promise<LookDevRunReport> {
    const startedAtMs = Date.now();
    const startedAtIso = new Date(startedAtMs).toISOString();
    const runId = `lookdev-${startedAtIso.replace(/[:.]/g, "-").slice(0, 19)}-${Math.random().toString(36).slice(2, 6)}`;
    const outDir = path.join(this.session.getRootDir(), ".tornus-cache", "lookdev", runId);
    fs.mkdirSync(outDir, { recursive: true });

    const maxPasses = Math.max(0, Math.min(20, Math.round(opts.maxPasses ?? 3)));
    const targetScore = Math.max(1, Math.min(100, Math.round(opts.targetScore ?? 88)));
    const mode: RenderProbeMode = opts.mode ?? (opts.targetModule ? "turntable" : "viewport");
    const includeReference = Boolean(opts.includeReference || mode === "pathtrace");
    const referenceSamples = Math.max(4, Math.min(512, Math.round(opts.referenceSamples ?? 32)));
    const maxBounces = Math.max(1, Math.min(12, Math.round(opts.maxBounces ?? 4)));
    const maxUsd = Math.max(0.01, opts.maxUsd ?? 0.5);
    const regressionTolerance = Math.max(0, opts.regressionTolerance ?? 2);
    const maxConsecutiveReverts = Math.max(1, opts.maxConsecutiveReverts ?? 2);
    const settleDelayMs = Math.max(0, opts.settleDelayMs ?? 700);
    const dryRun = Boolean(opts.dryRun);
    const includeHeroCloseups = opts.includeHeroCloseups !== false;
    const goal = (opts.goal ?? "").trim();
    const rendererKind = this.session.getCapabilities?.().renderer ?? this.session.getHostAdapter().kind;
    const criticStatus = this.critic.getStatus();

    const activeReferencePhotoPaths = Array.from(
      new Set([
        ...(opts.referencePhotoPaths ?? []),
        ...(this.session.getLastReferencePhotoPaths?.() ?? []),
      ])
    )
      .filter((p) => typeof p === "string" && p.length > 0 && fs.existsSync(p))
      .slice(0, 3);

    const adapter = this.session.getHostAdapter();
    if (typeof adapter.renderProbe !== "function") {
      throw new Error(`Active host adapter "${adapter.id}" does not support renderProbe().`);
    }

    onEvent?.({
      type: "lookdev_start",
      runId,
      goal,
      maxPasses,
      targetScore,
      mode,
      includeReference,
      ...(opts.targetModule ? { targetModule: opts.targetModule } : {}),
      visionProvider: criticStatus.provider,
      dryRun,
    });

    const captureProbe = async (pass: number): Promise<RenderProbeResult> => {
      onEvent?.({
        type: "probe_start",
        pass,
        mode,
        includeReference,
        ...(opts.targetModule ? { targetModule: opts.targetModule } : {}),
      });
      const rawProbe = await adapter.renderProbe!(
        {
          mode,
          camera: opts.camera,
          targetModule: opts.targetModule,
          samples: referenceSamples,
          maxBounces,
          resolution: opts.resolution ?? [640, 360],
          includeReference,
          label: `pass-${pass}`,
        },
        signal
      );
      const enriched = enrichAndPersistProbe(rawProbe, outDir, `pass-${String(pass).padStart(2, "0")}`);
      onEvent?.({
        type: "probe_done",
        pass,
        ok: enriched.ok,
        renderMs: enriched.renderMs,
        ...(enriched.imagePath ? { imageFile: path.basename(enriched.imagePath) } : {}),
        ...(enriched.referenceImagePath ? { referenceFile: path.basename(enriched.referenceImagePath) } : {}),
        ...(enriched.comparisonStripPath ? { comparisonStripFile: path.basename(enriched.comparisonStripPath) } : {}),
        ...(enriched.referenceDelta ? { referenceDelta: enriched.referenceDelta } : {}),
        ...(enriched.error ? { error: enriched.error } : {}),
      });
      return enriched;
    };

    const captureHeroCloseups = async (pass: number, mainProbe: RenderProbeResult): Promise<string[]> => {
      if (!includeHeroCloseups || !mainProbe.ok || mode !== "viewport") return [];
      const cams = deriveHeroCloseupCameras(mainProbe);
      if (cams.length === 0) return [];
      const paths: string[] = [];
      for (const item of cams) {
        if (signal?.aborted) break;
        try {
          const rawCrop = await adapter.renderProbe!(
            {
              mode: "viewport",
              camera: item.camera,
              targetModule: opts.targetModule,
              resolution: [512, 512],
              includeReference: false,
              label: `pass-${pass}-${item.tag}`,
            },
            signal
          );
          const persisted = enrichAndPersistProbe(
            rawCrop,
            outDir,
            `pass-${String(pass).padStart(2, "0")}-${item.tag}`
          );
          if (persisted.ok && persisted.imagePath) {
            paths.push(persisted.imagePath);
          }
        } catch {
          // Non-fatal: hero close-up capture never blocks wide-shot critique
        }
      }
      return paths;
    };

    const passes: LookDevPassRecord[] = [];
    let totalUsd = 0;

    // Pass 0: Baseline render probe + auto-framed hero close-ups + reference-paired critique
    const baseT0 = Date.now();
    const baseProbe = await captureProbe(0);
    const baseCloseups = await captureHeroCloseups(0, baseProbe);
    const baseTicket = await this.critic.critique(
      {
        pass: 0,
        maxPasses,
        targetScore,
        goal,
        targetModule: opts.targetModule,
        rendererKind,
        ...(activeReferencePhotoPaths.length > 0 ? { referencePhotoPaths: activeReferencePhotoPaths } : {}),
        ...(baseCloseups.length > 0 ? { closeupImagePaths: baseCloseups } : {}),
        probe: baseProbe,
      },
      signal
    );
    totalUsd += baseTicket.estimatedUsd;
    onEvent?.({ type: "critique", pass: 0, ticket: baseTicket });

    let bestTicket = baseTicket;
    let bestProbe = baseProbe;
    let bestPass = 0;

    passes.push({
      pass: 0,
      outcome: "baseline",
      reason: baseTicket.summary,
      score: baseTicket.score,
      deterministicScore: baseTicket.deterministicScore,
      visualScore: baseTicket.visualScore,
      hasHardFailure: baseTicket.hasHardFailure,
      critique: baseTicket,
      probe: summarizeProbeForRecord(baseProbe),
      elapsedMs: Date.now() - baseT0,
    });

    let stopReason = "completed";
    let passesAttempted = 0;
    let passesKept = 0;
    let passesReverted = 0;
    let consecutiveReverts = 0;
    let priorRegressionNote: string | undefined;

    if (dryRun || maxPasses === 0) {
      stopReason = dryRun ? "dry_run_baseline_only" : "zero_passes_requested";
    } else if (!baseProbe.ok) {
      stopReason = `baseline_probe_failed: ${baseProbe.error || "capture error"}`;
    } else if (baseTicket.converged && !goal) {
      stopReason = `already_converged_at_baseline (${baseTicket.score}/${targetScore})`;
    } else {
      // Ensure Turn-1 prefix is primed before iterating passes
      if (!this.session.getStatus().primed && typeof this.session.prime === "function") {
        await this.session.prime(
          (evt) => onEvent?.({ type: "mutation_event", pass: 0, event: evt }),
          signal
        );
      }

      for (let pass = 1; pass <= maxPasses; pass++) {
        if (signal?.aborted) {
          stopReason = "cancelled";
          break;
        }
        if (totalUsd >= maxUsd) {
          stopReason = `budget_cap_reached ($${totalUsd.toFixed(4)} >= $${maxUsd.toFixed(2)})`;
          break;
        }

        passesAttempted++;
        const passT0 = Date.now();

        // Build fresh compact Look-Dev ticket from current best checkpoint + any prior reverted warning
        const ticketForBuild = await this.buildDirectiveTicket(
          pass,
          maxPasses,
          targetScore,
          goal,
          opts.targetModule,
          rendererKind,
          bestTicket,
          bestProbe,
          priorRegressionNote
        );

        onEvent?.({
          type: "pass_start",
          pass,
          maxPasses,
          briefPreview: ticketForBuild.slice(0, 260),
        });

        let mutRec: MutationTurnRecord;
        try {
          const liveState =
            bestProbe.liveState && typeof bestProbe.liveState === "object"
              ? (bestProbe.liveState as Record<string, unknown>)
              : undefined;
          mutRec = await this.session.mutate(
            ticketForBuild,
            liveState,
            (evt) => onEvent?.({ type: "mutation_event", pass, event: evt }),
            signal,
            { isLookDevPass: true, skipAutoSpec: true }
          );
          totalUsd += mutRec.usage.estimatedUsd;
        } catch (err) {
          stopReason = signal?.aborted
            ? "cancelled"
            : `mutation_failed_pass_${pass}: ${err instanceof Error ? err.message : String(err)}`;
          break;
        }

        if (mutRec.filesChanged.length === 0) {
          passes.push({
            pass,
            outcome: "noop",
            reason: `Builder emitted no file changes (${mutRec.summary}).`,
            score: bestTicket.score,
            deterministicScore: bestTicket.deterministicScore,
            visualScore: bestTicket.visualScore,
            hasHardFailure: bestTicket.hasHardFailure,
            critique: bestTicket,
            probe: summarizeProbeForRecord(bestProbe),
            mutation: {
              turnId: mutRec.id,
              summary: mutRec.summary,
              filesChanged: [],
              cachePct: mutRec.usage.cachePct,
              elapsedMs: mutRec.elapsedMs,
              usd: mutRec.usage.estimatedUsd,
            },
            elapsedMs: Date.now() - passT0,
          });
          stopReason = "builder_noop_converged";
          break;
        }

        // Brief settle pause so HMR / Blender / Unreal reloads cleanly before probing
        await sleepAbortable(settleDelayMs, signal);
        if (signal?.aborted) {
          stopReason = "cancelled";
          break;
        }

        const candProbe = await captureProbe(pass);
        const candCloseups = await captureHeroCloseups(pass, candProbe);
        const candTicket = await this.critic.critique(
          {
            pass,
            maxPasses,
            targetScore,
            goal,
            targetModule: opts.targetModule,
            rendererKind,
            ...(activeReferencePhotoPaths.length > 0 ? { referencePhotoPaths: activeReferencePhotoPaths } : {}),
            ...(candCloseups.length > 0 ? { closeupImagePaths: candCloseups } : {}),
            probe: candProbe,
          },
          signal
        );
        totalUsd += candTicket.estimatedUsd;
        onEvent?.({ type: "critique", pass, ticket: candTicket });

        const decision = evaluateKeepBestDecision({
          bestTicket,
          bestReferenceDelta: bestProbe.referenceDelta,
          candidateTicket: candTicket,
          candidateReferenceDelta: candProbe.referenceDelta,
          filesChangedCount: mutRec.filesChanged.length,
          regressionTolerance,
        });

        if (decision.keep) {
          passesKept++;
          consecutiveReverts = 0;
          priorRegressionNote = undefined;
          bestTicket = candTicket;
          bestProbe = candProbe;
          bestPass = pass;

          const passRecord: LookDevPassRecord = {
            pass,
            outcome: "kept",
            reason: decision.reason,
            score: candTicket.score,
            deterministicScore: candTicket.deterministicScore,
            visualScore: candTicket.visualScore,
            hasHardFailure: candTicket.hasHardFailure,
            critique: candTicket,
            probe: summarizeProbeForRecord(candProbe),
            mutation: {
              turnId: mutRec.id,
              summary: mutRec.summary,
              filesChanged: mutRec.filesChanged,
              cachePct: mutRec.usage.cachePct,
              elapsedMs: mutRec.elapsedMs,
              usd: mutRec.usage.estimatedUsd,
              reverted: false,
            },
            elapsedMs: Date.now() - passT0,
          };
          passes.push(passRecord);
          onEvent?.({ type: "pass_kept", pass, record: passRecord, bestScore: bestTicket.score });

          if (candTicket.converged) {
            stopReason = `converged_at_pass_${pass} (${candTicket.score}/${targetScore})`;
            break;
          }
        } else {
          passesReverted++;
          consecutiveReverts++;
          let revertedFiles: string[] = [];
          try {
            const undoRes = this.session.undo();
            revertedFiles = undoRes.revertedFiles;
          } catch {
            revertedFiles = [];
          }
          priorRegressionNote = `Pass ${pass} ("${mutRec.summary.slice(0, 90)}") was reverted: ${decision.reason}`;

          const passRecord: LookDevPassRecord = {
            pass,
            outcome: "reverted",
            reason: decision.reason,
            score: candTicket.score,
            deterministicScore: candTicket.deterministicScore,
            visualScore: candTicket.visualScore,
            hasHardFailure: candTicket.hasHardFailure,
            critique: candTicket,
            probe: summarizeProbeForRecord(candProbe),
            mutation: {
              turnId: mutRec.id,
              summary: mutRec.summary,
              filesChanged: mutRec.filesChanged,
              cachePct: mutRec.usage.cachePct,
              elapsedMs: mutRec.elapsedMs,
              usd: mutRec.usage.estimatedUsd,
              reverted: true,
            },
            elapsedMs: Date.now() - passT0,
          };
          passes.push(passRecord);
          onEvent?.({
            type: "pass_reverted",
            pass,
            record: passRecord,
            bestScore: bestTicket.score,
            revertedFiles,
          });

          if (consecutiveReverts >= maxConsecutiveReverts) {
            stopReason = `stopped_after_${consecutiveReverts}_consecutive_reverts`;
            break;
          }

          await sleepAbortable(Math.min(450, settleDelayMs), signal);
        }
      }
    }

    const finishedAtMs = Date.now();
    const report: LookDevRunReport = {
      runId,
      startedAt: startedAtIso,
      finishedAt: new Date(finishedAtMs).toISOString(),
      outDir,
      goal,
      rendererKind,
      visionProvider: criticStatus.provider,
      dryRun,
      baselineScore: baseTicket.score,
      bestScore: bestTicket.score,
      bestPass,
      finalScore: bestTicket.score,
      converged: bestTicket.converged,
      stopReason,
      passesAttempted,
      passesKept,
      passesReverted,
      totalUsd: Number(totalUsd.toFixed(5)),
      totalElapsedMs: finishedAtMs - startedAtMs,
      passes,
    };

    try {
      fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2), "utf-8");
    } catch {
      // Non-fatal report write
    }

    onEvent?.({ type: "lookdev_done", report, status: this.session.getStatus() });
    return report;
  }

  private async buildDirectiveTicket(
    pass: number,
    maxPasses: number,
    targetScore: number,
    goal: string,
    targetModule: string | undefined,
    rendererKind: string,
    bestTicket: LookDevCritiqueTicket,
    bestProbe: RenderProbeResult,
    priorRegressionNote?: string
  ): Promise<string> {
    const { buildCompactPatchBrief } = await import("./visionCritic");
    return buildCompactPatchBrief({
      pass,
      maxPasses,
      score: bestTicket.score,
      targetScore,
      goal,
      targetModule,
      rendererKind,
      defects: bestTicket.defects,
      summary: bestTicket.summary,
      priorRegressionNote,
      referenceDelta: bestProbe.referenceDelta,
    });
  }
}
