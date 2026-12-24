import fs from "node:fs";
import path from "node:path";
import type {
  RenderProbePixelStats,
  RenderProbeResult,
} from "./adapter";
import type { VisionCriticConfig } from "./config";
import {
  buildThreePanelComparisonRgba,
  computeReferenceDelta,
  encodeRgbaPng,
  type ReferenceDeltaMetrics,
} from "./referenceMetrics";

export type LookDevDefectSeverity = "critical" | "major" | "minor";

export type LookDevDefectCategory =
  | "capture"
  | "exposure"
  | "contrast"
  | "reference_alignment"
  | "runtime_error"
  | "spatial"
  | "kinematics"
  | "character_feel"
  | "organic_fidelity"
  | "costume_fidelity"
  | "audio"
  | "performance"
  | "dom_layout"
  | "visual_craft"
  | "composition"
  | "materials"
  | "lighting";

export interface OrganicProxyFlag {
  name: string;
  subjectKind: "human" | "tree_foliage" | "animal_creature" | "sculpted_organic";
  primitiveTypes: string[];
  meshCount: number;
  reason: string;
}

export interface OrganicAuditInputNode {
  name: string;
  primitiveTypes?: string[];
  meshCount?: number;
  hasSkinnedMesh?: boolean;
  hasSculptedMesh?: boolean;
  maxVertexCount?: number;
  source?: string;
}

const PRIMITIVE_GEOM_TYPES = new Set([
  "CylinderGeometry",
  "ConeGeometry",
  "SphereGeometry",
  "CapsuleGeometry",
  "BoxGeometry",
  "IcosahedronGeometry",
  "DodecahedronGeometry",
  "OctahedronGeometry",
  "TorusGeometry",
]);

const ORGANIC_NODE_HUMAN_RE =
  /(?:^|[\s_-])(human|humanoid|person|npc|guard|soldier|legionary|centurion|knight|villager|citizen|civilian|merchant|comedian|lincoln|character|avatar|crowd)(?:$|[\s_-\d])/i;
const ORGANIC_NODE_TREE_RE =
  /(?:^|[\s_-])(tree|olive|oak|pine|birch|cypress|willow|palm|bush|shrub|hedge|foliage|sapling)(?:$|[\s_-\d])/i;
const ORGANIC_NODE_CREATURE_RE =
  /(?:^|[\s_-])(horse|warhorse|dog|wolf|deer|stag|bear|lion|eagle|bird|dragon|creature|monster|animal|sheep|ox|whale)(?:$|[\s_-\d])/i;
const ORGANIC_NODE_SCULPTED_RE =
  /(?:^|[\s_-])(statue|bust|sculpture|gargoyle|amphora|relic)(?:$|[\s_-\d])/i;

/**
 * Engine-agnostic deterministic organic-proxy auditor.
 * Catches crude primitive-only meshes (CylinderGeometry/ConeGeometry/SphereGeometry/CapsuleGeometry/BoxGeometry)
 * masquerading as humans, trees/shrubs, animals, or sculpted organic artifacts, while giving clean passes to
 * real MakeHuman skinned meshes, Layer-1 `runtime.foliage` curved-branch trees, Tier-2 CC0 `.gltf`/`.glb` scans,
 * and Tier-3 Reference-to-3D meshes.
 */
export function auditOrganicProxyNodes(nodes: OrganicAuditInputNode[]): OrganicProxyFlag[] {
  const flags: OrganicProxyFlag[] = [];
  for (const node of nodes) {
    const name = String(node.name ?? "").trim();
    if (!name) continue;
    const src = String(node.source ?? "").toLowerCase();
    if (
      node.hasSkinnedMesh ||
      node.hasSculptedMesh ||
      src === "makehuman" ||
      src === "foliage" ||
      src === "gltf" ||
      src === "glb" ||
      src === "mesh3d"
    ) {
      continue;
    }

    let subjectKind: OrganicProxyFlag["subjectKind"] | null = null;
    if (ORGANIC_NODE_HUMAN_RE.test(name)) subjectKind = "human";
    else if (ORGANIC_NODE_TREE_RE.test(name)) subjectKind = "tree_foliage";
    else if (ORGANIC_NODE_CREATURE_RE.test(name)) subjectKind = "animal_creature";
    else if (ORGANIC_NODE_SCULPTED_RE.test(name)) subjectKind = "sculpted_organic";
    if (!subjectKind) continue;

    const prims = (node.primitiveTypes ?? []).filter((t) => PRIMITIVE_GEOM_TYPES.has(t));
    const uniquePrims = Array.from(new Set(prims));
    const meshCount = Math.max(node.meshCount ?? 0, prims.length);
    const maxVerts = node.maxVertexCount ?? 0;

    if (uniquePrims.length > 0 && maxVerts < 400) {
      flags.push({
        name,
        subjectKind,
        primitiveTypes: uniquePrims,
        meshCount,
        reason:
          subjectKind === "human"
            ? `Human subject "${name}" is built from raw primitives (${uniquePrims.join(", ")}) instead of a sculpted MakeHuman/glTF mesh.`
            : subjectKind === "tree_foliage"
              ? `Botanical subject "${name}" uses raw primitive geometry (${uniquePrims.join(", ")}) instead of Layer-1 curved-branch foliage or a scanned CC0 model.`
              : `Organic/sculpted subject "${name}" uses raw primitive geometry (${uniquePrims.join(", ")}) instead of a Tier-2 CC0 scan or Tier-3 Reference-to-3D mesh.`,
      });
    }
  }
  return flags;
}

export interface LookDevDefect {
  severity: LookDevDefectSeverity;
  category: LookDevDefectCategory;
  message: string;
  suggestedFix: string;
  targetHint?: string;
}

export interface DeterministicAuditResult {
  score: number; // 0..100
  hasHardFailure: boolean;
  defects: LookDevDefect[];
  summary: string;
}

export interface LookDevCritiqueTicket {
  pass: number;
  score: number; // 0..100 composite
  deterministicScore: number;
  visualScore: number | null;
  hasHardFailure: boolean;
  visionProvider: string; // "deterministic-only" | "gemini" | "openai" | "anthropic" | "openai-compatible"
  visionModel?: string;
  summary: string;
  defects: LookDevDefect[];
  converged: boolean;
  compactPatchBrief: string;
  estimatedUsd: number;
  elapsedMs: number;
}

/** Maximum character length of the compact Look-Dev ticket injected into Savant's warm KV tail. */
export const MAX_COMPACT_PATCH_BRIEF_CHARS = 1_550;

/**
 * Compute quantitative RGB, luminance, dynamic-range clipping, saturation, and chromatic ratios
 * from an RGBA8 pixel buffer (pure JS, zero native image dependencies).
 */
export function computePixelStatsFromRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): RenderProbePixelStats {
  const totalPixels = Math.max(1, width * height);
  if (rgba.length < totalPixels * 4) {
    throw new Error(
      `RGBA buffer too short for ${width}x${height}: got ${rgba.length} bytes, need ${totalPixels * 4}`
    );
  }

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumLum = 0;
  let sumLumSq = 0;
  let nonBlack = 0;
  let clippedHighlights = 0;
  let crushedShadows = 0;
  let exactZeros = 0;
  let sumSat = 0;

  for (let p = 0; p < totalPixels; p++) {
    const idx = p * 4;
    const r = rgba[idx]!;
    const g = rgba[idx + 1]!;
    const b = rgba[idx + 2]!;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;

    sumR += r;
    sumG += g;
    sumB += b;
    sumLum += lum;
    sumLumSq += lum * lum;

    if (r > 3 || g > 3 || b > 3) nonBlack++;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    if (maxC === 0) exactZeros++;
    if (maxC >= 250) clippedHighlights++;
    if (lum <= 6) crushedShadows++;
    if (maxC > 0) sumSat += (maxC - minC) / maxC;
  }

  const meanR = sumR / totalPixels;
  const meanG = sumG / totalPixels;
  const meanB = sumB / totalPixels;
  const meanLuminance = sumLum / totalPixels;
  const variance = Math.max(0, sumLumSq / totalPixels - meanLuminance * meanLuminance);
  const luminanceStdDev = Math.sqrt(variance);
  const blueToRedRatio = meanB / Math.max(1, meanR);
  const nonBlackPct = (nonBlack / totalPixels) * 100;
  const clippedHighlightPct = (clippedHighlights / totalPixels) * 100;
  const crushedShadowPct = (crushedShadows / totalPixels) * 100;
  const exactZeroPct = (exactZeros / totalPixels) * 100;
  const saturationMean = sumSat / totalPixels;

  // Detect contiguous exact-zero `(0,0,0)` dead-shader / dropped-buffer silhouette islands inside lit frames
  let largestBlackHoleIslandPct = 0;
  if (exactZeros >= 8 && exactZeroPct < 55 && meanLuminance >= 24 && width >= 8 && height >= 8) {
    const visited = new Uint8Array(totalPixels);
    const queue = new Int32Array(totalPixels);
    for (let start = 0; start < totalPixels; start++) {
      if (visited[start]) continue;
      const s4 = start * 4;
      if ((rgba[s4]! | rgba[s4 + 1]! | rgba[s4 + 2]!) !== 0) continue;

      let head = 0;
      let tail = 0;
      visited[start] = 1;
      queue[tail++] = start;

      let count = 0;
      let topEdge = 0;
      let botEdge = 0;
      let leftEdge = 0;
      let rightEdge = 0;
      let perimLumSum = 0;
      let perimCount = 0;

      while (head < tail) {
        const cur = queue[head++]!;
        count++;
        const cy = Math.floor(cur / width);
        const cx = cur - cy * width;
        if (cy === 0) topEdge++;
        if (cy === height - 1) botEdge++;
        if (cx === 0) leftEdge++;
        if (cx === width - 1) rightEdge++;

        const neighbors = [
          cx > 0 ? cur - 1 : -1,
          cx + 1 < width ? cur + 1 : -1,
          cy > 0 ? cur - width : -1,
          cy + 1 < height ? cur + width : -1,
        ];
        for (let k = 0; k < 4; k++) {
          const nb = neighbors[k]!;
          if (nb < 0) continue;
          const n4 = nb * 4;
          const nr = rgba[n4]!;
          const ng = rgba[n4 + 1]!;
          const nbCol = rgba[n4 + 2]!;
          if ((nr | ng | nbCol) === 0) {
            if (!visited[nb]) {
              visited[nb] = 1;
              queue[tail++] = nb;
            }
          } else {
            perimLumSum += 0.2126 * nr + 0.7152 * ng + 0.0722 * nbCol;
            perimCount++;
          }
        }
      }

      const islandPct = (count / totalPixels) * 100;
      const spansFullBorder =
        topEdge > width * 0.65 ||
        botEdge > width * 0.65 ||
        leftEdge > height * 0.65 ||
        rightEdge > height * 0.65;
      const perimMeanLum = perimCount > 0 ? perimLumSum / perimCount : 0;

      if (!spansFullBorder && perimCount >= 8 && perimMeanLum >= 32 && islandPct > largestBlackHoleIslandPct) {
        largestBlackHoleIslandPct = islandPct;
      }
    }
  }

  return {
    width,
    height,
    meanR: Number(meanR.toFixed(2)),
    meanG: Number(meanG.toFixed(2)),
    meanB: Number(meanB.toFixed(2)),
    meanLuminance: Number(meanLuminance.toFixed(2)),
    luminanceStdDev: Number(luminanceStdDev.toFixed(2)),
    blueToRedRatio: Number(blueToRedRatio.toFixed(4)),
    nonBlackPct: Number(nonBlackPct.toFixed(2)),
    clippedHighlightPct: Number(clippedHighlightPct.toFixed(2)),
    crushedShadowPct: Number(crushedShadowPct.toFixed(2)),
    saturationMean: Number(saturationMean.toFixed(4)),
    exactZeroPct: Number(exactZeroPct.toFixed(3)),
    largestBlackHoleIslandPct: Number(largestBlackHoleIslandPct.toFixed(3)),
  };
}

/**
 * Persist probe PNGs (and optional paired path-traced reference + 3-panel perceptual delta heatmap)
 * into `outDir`, computing server-side `pixelStats` and `referenceDelta` whenever raw RGBA buffers
 * are attached.
 */
export function enrichAndPersistProbe(
  probe: RenderProbeResult,
  outDir: string,
  filePrefix: string
): RenderProbeResult {
  fs.mkdirSync(outDir, { recursive: true });
  const enriched: RenderProbeResult = { ...probe };

  const ext = probe.mimeType === "image/jpeg" ? "jpg" : "png";
  if (probe.imageBase64 && !probe.imagePath) {
    const cleanB64 = probe.imageBase64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "");
    const imgPath = path.join(outDir, `${filePrefix}-viewport.${ext}`);
    fs.writeFileSync(imgPath, Buffer.from(cleanB64, "base64"));
    enriched.imagePath = imgPath;
    enriched.imageBase64 = cleanB64;
  }

  if (probe.referenceImageBase64 && !probe.referenceImagePath) {
    const cleanRefB64 = probe.referenceImageBase64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "");
    const refPath = path.join(outDir, `${filePrefix}-reference.png`);
    fs.writeFileSync(refPath, Buffer.from(cleanRefB64, "base64"));
    enriched.referenceImagePath = refPath;
    enriched.referenceImageBase64 = cleanRefB64;
  }

  let primaryRgba: Uint8Array | null = null;
  let refRgba: Uint8Array | null = null;
  const w = probe.width ?? probe.pixelStats?.width ?? 0;
  const h = probe.height ?? probe.pixelStats?.height ?? 0;

  if (probe.rgbaBase64 && w > 0 && h > 0) {
    const buf = new Uint8Array(Buffer.from(probe.rgbaBase64, "base64"));
    if (buf.length >= w * h * 4) {
      primaryRgba = buf;
      if (!enriched.pixelStats) {
        enriched.pixelStats = computePixelStatsFromRgba(buf, w, h);
      }
      if (!enriched.imagePath) {
        const pngBuf = encodeRgbaPng(buf, w, h);
        const imgPath = path.join(outDir, `${filePrefix}-viewport.png`);
        fs.writeFileSync(imgPath, pngBuf);
        enriched.imagePath = imgPath;
        enriched.imageBase64 = pngBuf.toString("base64");
        enriched.mimeType = "image/png";
      }
    }
  }

  if (probe.referenceRgbaBase64 && w > 0 && h > 0) {
    const buf = new Uint8Array(Buffer.from(probe.referenceRgbaBase64, "base64"));
    if (buf.length >= w * h * 4) {
      refRgba = buf;
      if (!enriched.referenceImagePath) {
        const refPng = encodeRgbaPng(buf, w, h);
        const refPath = path.join(outDir, `${filePrefix}-reference.png`);
        fs.writeFileSync(refPath, refPng);
        enriched.referenceImagePath = refPath;
        enriched.referenceImageBase64 = refPng.toString("base64");
      }
    }
  }

  if (primaryRgba && refRgba && w > 0 && h > 0) {
    if (!enriched.referenceDelta) {
      enriched.referenceDelta = computeReferenceDelta(primaryRgba, refRgba, w, h);
    }
    if (!enriched.comparisonStripPath) {
      const strip = buildThreePanelComparisonRgba(primaryRgba, refRgba, w, h, 2.5);
      const stripPath = path.join(outDir, `${filePrefix}-comparison-strip.png`);
      fs.writeFileSync(stripPath, encodeRgbaPng(strip.rgba, strip.width, strip.height));
      enriched.comparisonStripPath = stripPath;
    }
  }

  return enriched;
}

function asArray<T = unknown>(val: unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : [];
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

/**
 * Engine-agnostic deterministic quality scorer ($0, offline-capable).
 * Audits pixel sanity, path-traced reference alignment (WebGPUPathTracer / Cycles / Unreal Path Tracer),
 * runtime errors, spatial grounding, kinematics, character feel, audio, performance, and DOM UI layout.
 */
export function evaluateDeterministicProbe(
  probe: RenderProbeResult,
  opts?: { targetModule?: string }
): DeterministicAuditResult {
  const defects: LookDevDefect[] = [];
  let score = 100;
  let hasHardFailure = false;

  const penalize = (points: number, defect: LookDevDefect, hard = false) => {
    score = Math.max(0, score - points);
    defects.push(defect);
    if (hard) hasHardFailure = true;
  };

  if (!probe.ok) {
    penalize(
      100,
      {
        severity: "critical",
        category: "capture",
        message: `Render probe failed: ${probe.error || "unknown capture error"}`,
        suggestedFix: "Ensure the live runtime renders a valid frame without throwing exceptions.",
        targetHint: opts?.targetModule,
      },
      true
    );
    return {
      score: 0,
      hasHardFailure: true,
      defects,
      summary: `Probe failed (${probe.error || "capture error"}).`,
    };
  }

  // 1. Quantitative pixel sanity
  const px = probe.pixelStats;
  if (px) {
    if (px.meanLuminance < 8 || px.nonBlackPct < 55) {
      penalize(
        65,
        {
          severity: "critical",
          category: "exposure",
          message: `Rendered frame is pitch-black or blank (meanLuminance=${px.meanLuminance}, nonBlack=${px.nonBlackPct}%).`,
          suggestedFix:
            "Check camera orientation/near-clip, ensure primary sun/environment lighting is visible and non-zero, and verify no opaque mesh or overlay blocks the camera.",
          targetHint: opts?.targetModule,
        },
        true
      );
    } else if (px.meanLuminance > 246) {
      penalize(
        60,
        {
          severity: "critical",
          category: "exposure",
          message: `Rendered frame is blown out to flat white (meanLuminance=${px.meanLuminance}).`,
          suggestedFix:
            "Lower light intensities, tone-mapping exposure, or emissive/bloom multipliers so highlights retain surface detail.",
          targetHint: opts?.targetModule,
        },
        true
      );
    } else {
      if (px.luminanceStdDev < 10) {
        penalize(28, {
          severity: "major",
          category: "contrast",
          message: `Frame lacks visual contrast / depth separation (luminanceStdDev=${px.luminanceStdDev} < 10).`,
          suggestedFix:
            "Strengthen directional key-to-fill lighting ratio, add castShadow/receiveShadow depth, and vary PBR roughness/albedo across foreground and background surfaces.",
          targetHint: opts?.targetModule,
        });
      } else if (px.luminanceStdDev < 18) {
        penalize(10, {
          severity: "minor",
          category: "contrast",
          message: `Frame contrast is somewhat flat (luminanceStdDev=${px.luminanceStdDev}).`,
          suggestedFix:
            "Introduce stronger directional sunlight/rim light and darker contact shadows/AO to separate silhouettes.",
          targetHint: opts?.targetModule,
        });
      }

      if (typeof px.clippedHighlightPct === "number" && px.clippedHighlightPct > 28) {
        penalize(14, {
          severity: "major",
          category: "exposure",
          message: `${px.clippedHighlightPct.toFixed(1)}% of pixels are clipped highlights (>=250).`,
          suggestedFix:
            "Reduce sun intensity, specular glare, or bloom threshold/strength so lit surfaces preserve texture.",
          targetHint: opts?.targetModule,
        });
      }
      if (typeof px.crushedShadowPct === "number" && px.crushedShadowPct > 55 && px.meanLuminance < 38) {
        penalize(14, {
          severity: "major",
          category: "exposure",
          message: `${px.crushedShadowPct.toFixed(1)}% of frame is crushed black shadow (meanLuminance=${px.meanLuminance}).`,
          suggestedFix:
            "Raise hemisphere/sky fill light or indirect bounce so shadow regions remain legible.",
          targetHint: opts?.targetModule,
        });
      }
      if (
        typeof px.largestBlackHoleIslandPct === "number" &&
        px.largestBlackHoleIslandPct >= 0.35 &&
        px.meanLuminance >= 28
      ) {
        const isCriticalHole = px.largestBlackHoleIslandPct >= 2.0;
        penalize(isCriticalHole ? 26 : 16, {
          severity: isCriticalHole ? "critical" : "major",
          category: "materials",
          message: `Contiguous exact-zero (0,0,0) black-hole silhouette (${px.largestBlackHoleIslandPct.toFixed(
            2
          )}% of lit frame) — likely broken shader/TSL node, NaN normal, or dropped GPU buffer.`,
          suggestedFix:
            "Inspect meshes rendering pitch-black (0,0,0): ensure custom TSL normalNode transforms to view space without NaN division, textures have valid loaded data, and materials receive scene lighting.",
          targetHint: opts?.targetModule,
        });
      }
    }
  }

  // 2. Path-traced reference oracle alignment (WebGPUPathTracer / Cycles / Unreal Path Tracer)
  const ref: ReferenceDeltaMetrics | undefined = probe.referenceDelta;
  if (ref) {
    if (ref.meanReferenceLuminance < 10 || ref.meanReferenceLuminance > 245) {
      penalize(30, {
        severity: "major",
        category: "reference_alignment",
        message: `Path-traced reference oracle looks unconverged or invalid (meanRefLum=${ref.meanReferenceLuminance}).`,
        suggestedFix:
          "Verify physical light intensities, HDRI/sky background, and valid PBR materials (avoid unlit/broken custom materials).",
        targetHint: opts?.targetModule,
      });
    } else {
      if (ref.rmse > 0.34) {
        penalize(24, {
          severity: "major",
          category: "reference_alignment",
          message: `Real-time render diverges heavily from path-traced reference (RMSE=${ref.rmse.toFixed(3)}, SSIM=${ref.ssim.toFixed(3)}).`,
          suggestedFix:
            "Align real-time material roughness/metalness, shadow bias, environment intensity, and indirect fill with physical light transport.",
          targetHint: opts?.targetModule,
        });
      } else if (ref.rmse > 0.22) {
        penalize(12, {
          severity: "minor",
          category: "reference_alignment",
          message: `Moderate real-time vs path-traced lighting divergence (RMSE=${ref.rmse.toFixed(3)}, SSIM=${ref.ssim.toFixed(3)}).`,
          suggestedFix:
            "Tune ambient/hemisphere fill, roughness response, and contact AO to better match multi-bounce path-traced lighting.",
          targetHint: opts?.targetModule,
        });
      } else if (ref.rmse > 0.14) {
        penalize(4, {
          severity: "minor",
          category: "reference_alignment",
          message: `Subtle real-time vs path-traced delta remains (RMSE=${ref.rmse.toFixed(3)}, SSIM=${ref.ssim.toFixed(3)}).`,
          suggestedFix: "Fine-tune bounce fill and material specular roughness for closer path-traced parity.",
          targetHint: opts?.targetModule,
        });
      }

      if (ref.ssim < 0.32) {
        penalize(22, {
          severity: "major",
          category: "reference_alignment",
          message: `Structural similarity against path-traced reference is very low (SSIM=${ref.ssim.toFixed(3)} < 0.32).`,
          suggestedFix:
            "Check shadow casters, normal maps, transparency/alpha sorting, and view-space normal orientation so real-time geometry matches path-traced shading.",
          targetHint: opts?.targetModule,
        });
      } else if (ref.ssim < 0.58) {
        penalize(10, {
          severity: "minor",
          category: "reference_alignment",
          message: `Structural similarity vs path-traced reference can be tighter (SSIM=${ref.ssim.toFixed(3)}).`,
          suggestedFix:
            "Improve shadow crispness, local AO/roughness variation, and normal detail so real-time shading matches the reference structure.",
          targetHint: opts?.targetModule,
        });
      }

      const lumDiff = ref.meanCandidateLuminance - ref.meanReferenceLuminance;
      if (Math.abs(lumDiff) > 34) {
        const dir = lumDiff < 0 ? "darker" : "brighter";
        penalize(12, {
          severity: "major",
          category: "lighting",
          message: `Real-time view is ${Math.abs(lumDiff).toFixed(0)} luminance units ${dir} than path-traced reference (RT=${ref.meanCandidateLuminance} vs Ref=${ref.meanReferenceLuminance}).`,
          suggestedFix:
            lumDiff < 0
              ? "Increase hemisphere/environment fill or physical light intensity to match ground-truth indirect bounce."
              : "Reduce over-bright ambient/hemisphere fill or overly high albedo values (>0.85) to match physical path-traced exposure.",
          targetHint: opts?.targetModule,
        });
      }
    }
  }

  // 3. Live runtime diagnostics (Three.js Mode 1, Mode 2 wrap, or Mode 3 Blender/Unreal HTTP state)
  const state = asRecord(probe.liveState);
  if (state) {
    const world = asRecord(state.world);
    const dom = asRecord(state.dom);
    const perf = asRecord(state.performance);

    const runtimeErrors = [
      ...asArray<unknown>(state.runtimeErrors).map((e) =>
        typeof e === "string" ? e : String(asRecord(e)?.message ?? JSON.stringify(e))
      ),
      ...asArray<unknown>(world?.errors).map((e) =>
        typeof e === "string" ? e : String(asRecord(e)?.message ?? JSON.stringify(e))
      ),
    ].filter(Boolean);

    if (runtimeErrors.length > 0) {
      const penalty = Math.min(50, runtimeErrors.length * 25);
      penalize(
        penalty,
        {
          severity: "critical",
          category: "runtime_error",
          message: `${runtimeErrors.length} live runtime error(s): ${runtimeErrors.slice(0, 2).join(" | ").slice(0, 220)}`,
          suggestedFix: "Fix the thrown runtime exception(s) cleanly before any aesthetic tuning.",
          targetHint: opts?.targetModule,
        },
        true
      );
    }

    // Spatial grounding & camera sanity
    const spatial = asRecord(world?.spatial);
    if (spatial) {
      const camSanity = asRecord(spatial.cameraSanity);
      if (camSanity && camSanity.nearPlaneClear === false) {
        penalize(
          22,
          {
            severity: "critical",
            category: "spatial",
            message: `Camera near-plane clipping into geometry (clearance=${String(camSanity.clearanceMeters ?? "?")}m).`,
            suggestedFix: "Move camera/spawn clear of intersecting walls or obstacles so the near plane is unobstructed.",
            targetHint: opts?.targetModule,
          },
          true
        );
      }
      const entities = asArray<Record<string, unknown>>(spatial.entities);
      const floating = entities.filter((e) => e?.support === "floating");
      if (floating.length > 0) {
        penalize(Math.min(20, floating.length * 8), {
          severity: "major",
          category: "spatial",
          message: `${floating.length} grounded entity/entities appear floating: ${floating
            .slice(0, 3)
            .map((e) => String(e.name ?? "entity"))
            .join(", ")}.`,
          suggestedFix: "Seat entity bases flush on `runtime.getTerrainHeight(x, z)` or supporting surface bounds.",
          targetHint: opts?.targetModule,
        });
      }
      const occluded = entities.filter((e) => e?.sightlineClear === false && e?.occludedBy);
      if (occluded.length > 0) {
        penalize(10, {
          severity: "major",
          category: "composition",
          message: `Focal subject "${String(occluded[0]?.name ?? "target")}" is occluded by "${String(occluded[0]?.occludedBy)}".`,
          suggestedFix: "Clear sightline between camera and hero subject or reposition obstructing prop.",
          targetHint: opts?.targetModule,
        });
      }
      const overlaps = asArray<Record<string, unknown>>(spatial.overlaps);
      if (overlaps.length > 0) {
        penalize(Math.min(14, overlaps.length * 6), {
          severity: "minor",
          category: "spatial",
          message: `${overlaps.length} solid mesh overlap(s) detected (e.g. ${String(overlaps[0]?.a ?? "")} <-> ${String(overlaps[0]?.b ?? "")}).`,
          suggestedFix: "Separate interpenetrating meshes using real world bounding boxes.",
          targetHint: opts?.targetModule,
        });
      }
    }

    // Rigid kinematics bone-stretch check
    const kinematics = asRecord(world?.kinematics);
    if (kinematics) {
      const kinWarnings = asArray<string>(kinematics.warnings);
      const stretched = asArray<Record<string, unknown>>(kinematics.chains).filter(
        (c) => c?.passed === false
      );
      if (stretched.length > 0 || kinWarnings.length > 0) {
        penalize(16, {
          severity: "major",
          category: "kinematics",
          message:
            kinWarnings[0] ||
            `${stretched.length} articulated bone chain(s) exceeded rigid link-length drift tolerance.`,
          suggestedFix:
            "Drive articulated limbs via hierarchical pivot rotations or `runtime.kinematics.solveRigidChainPositions` instead of endpoint position lerping.",
          targetHint: opts?.targetModule,
        });
      }
    }

    // Character feel diagnostics
    const feel = asRecord(world?.feel);
    if (feel) {
      const feelWarnings = asArray<string>(feel.warnings);
      if (feelWarnings.length > 0) {
        penalize(12, {
          severity: "major",
          category: "character_feel",
          message: `Character motion defect: ${feelWarnings.slice(0, 2).join(" | ").slice(0, 180)}`,
          suggestedFix: "Lock planted foot speed to locomotion speed and keep walk/talk/idle animations orthogonal.",
          targetHint: opts?.targetModule,
        });
      }
    }

    // Organic & anatomical fidelity gate (blocks primitive cylinder/capsule/sphere proxies on organic subjects)
    const organicAudit = asRecord(world?.organicAudit);
    if (organicAudit) {
      const preFlagged = asArray<OrganicProxyFlag>(organicAudit.flags);
      const rawNodes = asArray<OrganicAuditInputNode>(organicAudit.nodes);
      const computedFlags = rawNodes.length > 0 ? auditOrganicProxyNodes(rawNodes) : [];
      const flags = [...preFlagged, ...computedFlags];
      const extraWarnings = asArray<string>(organicAudit.warnings);

      const humanProxies = flags.filter((f) => f.subjectKind === "human");
      const botanicalProxies = flags.filter((f) => f.subjectKind === "tree_foliage");
      const otherOrganicProxies = flags.filter(
        (f) => f.subjectKind !== "human" && f.subjectKind !== "tree_foliage"
      );

      if (humanProxies.length > 0) {
        penalize(26, {
          severity: "critical",
          category: "organic_fidelity",
          message:
            humanProxies[0]!.reason ||
            `${humanProxies.length} human character(s) built from crude geometric primitives instead of sculpted MakeHuman/glTF meshes.`,
          suggestedFix:
            "Replace primitive human proxies with Layer-1 `runtime.createHumanoid(...)` or `POST /api/tornus/character/compile` (MakeHuman CC0 body-conformal + `.mhclo` + UV skin).",
          targetHint: humanProxies[0]!.name || opts?.targetModule,
        });
      }
      if (botanicalProxies.length > 0) {
        penalize(18, {
          severity: "major",
          category: "organic_fidelity",
          message:
            botanicalProxies[0]!.reason ||
            `${botanicalProxies.length} tree/foliage object(s) built from cylinder sticks or sphere/cone lollipops.`,
          suggestedFix:
            "Replace primitive trees/shrubs with Layer-1 `runtime.foliage.createTree({ species, height, lod: 2 })` and lightweight scanned Poly Haven CC0 shrubs (`maxPolycount <= 150000`).",
          targetHint: botanicalProxies[0]!.name || opts?.targetModule,
        });
      }
      if (otherOrganicProxies.length > 0) {
        penalize(16, {
          severity: "major",
          category: "organic_fidelity",
          message:
            otherOrganicProxies[0]!.reason ||
            `${otherOrganicProxies.length} organic/sculpted hero subject(s) built from crude primitives.`,
          suggestedFix:
            "Resolve a real Tier-2 CC0 scan (Poly Haven / Smithsonian `provider: 'smithsonian'`) or generate a sculpted GLB via Tier-3 `POST /api/tornus/assets/generate-3d`.",
          targetHint: otherOrganicProxies[0]!.name || opts?.targetModule,
        });
      } else if (flags.length === 0 && extraWarnings.length > 0) {
        penalize(16, {
          severity: "major",
          category: "organic_fidelity",
          message: `Organic fidelity warning: ${extraWarnings[0]!.slice(0, 180)}`,
          suggestedFix:
            "Replace primitive organic proxies with MakeHuman CC0, Layer-1 `runtime.foliage`, Tier-2 CC0 scans, or Tier-3 `generate-3d`.",
          targetHint: opts?.targetModule,
        });
      }
    }

    // Deterministic Character Anatomy & Costume Fidelity Audit (catches missing sex morphs, painted-on armor, split shorts, lifted feet, anachronisms)
    const charFidelity = asArray<Record<string, unknown>>(world?.characterFidelity);
    if (charFidelity.length > 0) {
      const failedChars = charFidelity.filter((c) => c?.passed === false);
      if (failedChars.length > 0) {
        const firstIssues = asArray<string>(failedChars[0]?.issues);
        penalize(30, {
          severity: "critical",
          category: "costume_fidelity",
          message:
            firstIssues[0] ||
            `${failedChars.length} compiled character(s) failed anatomical/costume fidelity audit.`,
          suggestedFix:
            "Apply real MakeHuman gender morph targets, rigid 3D physical armor plates, continuous draped tunic skirts, flat-soled era-accurate footwear, and era-compatible community assets.",
          targetHint: String(failedChars[0]?.name ?? opts?.targetModule ?? "character"),
        });
      }
    }
    // Audio feel diagnostics
    const audioFeel = asRecord(world?.audioFeel);
    if (audioFeel) {
      const audioWarnings = asArray<string>(audioFeel.warnings);
      if (audioWarnings.length > 0) {
        penalize(7, {
          severity: "minor",
          category: "audio",
          message: `Audio mix warning: ${audioWarnings[0].slice(0, 160)}`,
          suggestedFix: "Deduplicate stacked loops and route emitters through spatialized 3D audio.",
          targetHint: opts?.targetModule,
        });
      }
    }

    // Performance & instancing hygiene
    const perfWhy = asRecord(world?.performanceWhy);
    const fps = typeof perf?.fps === "number" ? perf.fps : undefined;
    const budgetStatus = String(perf?.budgetStatus ?? "");
    if (budgetStatus === "strained" || (typeof fps === "number" && fps > 0 && fps < 18)) {
      penalize(12, {
        severity: "major",
        category: "performance",
        message: `Live performance is strained (fps=${fps ?? "?"}, budgetStatus=${budgetStatus || "strained"}).`,
        suggestedFix:
          "Merge repeated static meshes into InstancedMesh, share cached materials, and avoid stacking redundant full-screen passes.",
        targetHint: opts?.targetModule,
      });
    } else if (perfWhy) {
      const instancing = asArray<Record<string, unknown>>(perfWhy.instancingCandidates);
      if (instancing.length > 0) {
        penalize(5, {
          severity: "minor",
          category: "performance",
          message: `Repeated static draw calls detected (${instancing.length} instancing candidate group(s)).`,
          suggestedFix: "Batch identical repeated props/foliage into `THREE.InstancedMesh` sharing one material.",
          targetHint: opts?.targetModule,
        });
      }
    }

    // DOM / Overlay UI Critic
    if (dom) {
      const uiFindings = asArray<Record<string, unknown>>(dom.uiCritic);
      if (uiFindings.length > 0) {
        const severeUi = uiFindings.filter((f) =>
          ["ui-modal-trap", "ui-chrome-collision", "ui-offscreen-control"].includes(String(f.code ?? ""))
        );
        if (severeUi.length > 0) {
          penalize(14, {
            severity: "major",
            category: "dom_layout",
            message: `UI layout defect (${String(severeUi[0]?.code)}): ${String(severeUi[0]?.message ?? "").slice(0, 160)}`,
            suggestedFix:
              "Position custom overlays inside `--tornus-chrome-top-inset` / `--tornus-chrome-bottom-inset` safe zones and keep controls interactive.",
          });
        } else {
          penalize(Math.min(12, uiFindings.length * 6), {
            severity: "minor",
            category: "dom_layout",
            message: `UI polish issue (${String(uiFindings[0]?.code)}): ${String(uiFindings[0]?.message ?? "").slice(0, 160)}`,
            suggestedFix: "Prevent text overflow, control overlaps, and low-contrast labels in overlay panels.",
          });
        }
      }
    }
  }

  // Sort defects by severity (critical -> major -> minor)
  const sevRank: Record<LookDevDefectSeverity, number> = { critical: 0, major: 1, minor: 2 };
  defects.sort((a, b) => sevRank[a.severity] - sevRank[b.severity]);

  const summary =
    defects.length === 0
      ? `Clean deterministic probe (score ${score}/100${ref ? `, SSIM=${ref.ssim.toFixed(3)}, RMSE=${ref.rmse.toFixed(3)}` : ""}).`
      : `Deterministic score ${score}/100 with ${defects.length} issue(s): top is [${defects[0]!.severity}/${defects[0]!.category}] ${defects[0]!.message}`;

  return {
    score,
    hasHardFailure,
    defects: defects.slice(0, 8),
    summary,
  };
}

/**
 * Compile a compact, strictly length-bounded Look-Dev Ticket (~150-300 tokens) to append
 * to SubQ Savant's warm KV tail without invalidating Turn-1 prefix residency.
 */
export function buildCompactPatchBrief(params: {
  pass: number;
  maxPasses: number;
  score: number;
  targetScore: number;
  goal?: string;
  targetModule?: string;
  rendererKind?: string;
  defects: LookDevDefect[];
  summary: string;
  priorRegressionNote?: string;
  referenceDelta?: ReferenceDeltaMetrics;
}): string {
  const headerLines = [
    `LOOK-DEV POLISH PASS ${params.pass}/${params.maxPasses} (score=${params.score}/100, target=${params.targetScore}/100, renderer=${params.rendererKind || "threejs"}):`,
    params.goal ? `GOAL: ${params.goal.trim().slice(0, 220)}` : "",
    params.targetModule ? `FOCUS MODULE (Asset Bench): ${params.targetModule}` : "",
    params.referenceDelta
      ? `PATH-TRACE ORACLE: RMSE=${params.referenceDelta.rmse.toFixed(3)}, SSIM=${params.referenceDelta.ssim.toFixed(3)}, RT_lum=${params.referenceDelta.meanCandidateLuminance} vs Ref_lum=${params.referenceDelta.meanReferenceLuminance}`
      : "",
    params.priorRegressionNote
      ? `REVERTED PREVIOUS ATTEMPT — DO NOT REPEAT: ${params.priorRegressionNote.slice(0, 220)}`
      : "",
    `CRITIQUE SUMMARY: ${params.summary.slice(0, 240)}`,
  ].filter(Boolean);

  const defectLines = params.defects.slice(0, 4).map((d, i) => {
    const hint = d.targetHint ? ` [${d.targetHint}]` : "";
    return `${i + 1}. (${d.severity}/${d.category}${hint}) ${d.message.slice(0, 140)} -> FIX: ${d.suggestedFix.slice(0, 150)}`;
  });

  const footer =
    defectLines.length > 0
      ? "INSTRUCTIONS: Make targeted surgical edits (<<<REPLACE>>> preferred on large files) to fix the numbered defects above without breaking existing scene structure, camera controls, or FPS."
      : "INSTRUCTIONS: Make one focused surgical visual-craft upgrade toward the GOAL (richer PBR material depth, silhouette/lighting contrast, or organic detail) without breaking existing scene structure or FPS.";

  const combined = [...headerLines, ...(defectLines.length ? ["DEFECTS:", ...defectLines] : []), footer].join("\n");
  if (combined.length <= MAX_COMPACT_PATCH_BRIEF_CHARS) {
    return combined;
  }
  return `${combined.slice(0, MAX_COMPACT_PATCH_BRIEF_CHARS - 16)}\n...${footer.slice(0, 12)}`;
}

export interface ParsedVlmCritique {
  visualScore: number;
  summary: string;
  defects: LookDevDefect[];
}

const VALID_CATEGORIES = new Set<LookDevDefectCategory>([
  "capture",
  "exposure",
  "contrast",
  "reference_alignment",
  "runtime_error",
  "spatial",
  "kinematics",
  "character_feel",
  "organic_fidelity",
  "costume_fidelity",
  "audio",
  "performance",
  "dom_layout",
  "visual_craft",
  "composition",
  "materials",
  "lighting",
]);

/** Parse a VLM's JSON critique response cleanly, tolerating markdown fences and partial fields. */
export function parseVisionCriticJson(raw: string): ParsedVlmCritique | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;

  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    const rawScore = Number(obj.visualScore ?? obj.score);
    if (!Number.isFinite(rawScore)) return null;
    const visualScore = Math.max(0, Math.min(100, Math.round(rawScore)));
    const summary =
      typeof obj.summary === "string" && obj.summary.trim()
        ? obj.summary.trim().slice(0, 320)
        : `Visual critique scored ${visualScore}/100.`;

    const rawDefects = Array.isArray(obj.defects) ? obj.defects : [];
    const defects: LookDevDefect[] = [];
    for (const item of rawDefects.slice(0, 5)) {
      const rec = asRecord(item);
      if (!rec) continue;
      const rawSev = String(rec.severity ?? "minor").toLowerCase();
      const severity: LookDevDefectSeverity =
        rawSev === "critical" || rawSev === "major" ? rawSev : "minor";
      const rawCat = String(rec.category ?? "visual_craft").toLowerCase() as LookDevDefectCategory;
      const category: LookDevDefectCategory = VALID_CATEGORIES.has(rawCat) ? rawCat : "visual_craft";
      const message = String(rec.message ?? "").trim().slice(0, 180);
      const suggestedFix = String(rec.suggestedFix ?? rec.fix ?? "").trim().slice(0, 200);
      if (!message) continue;
      defects.push({
        severity,
        category,
        message,
        suggestedFix: suggestedFix || "Refine the affected shader, lighting, or geometry parameter.",
        ...(typeof rec.targetHint === "string" && rec.targetHint.trim()
          ? { targetHint: rec.targetHint.trim().slice(0, 64) }
          : {}),
      });
    }

    return { visualScore, summary, defects };
  } catch {
    return null;
  }
}

export interface VisionCriticPromptInput {
  pass: number;
  maxPasses: number;
  targetScore: number;
  goal?: string;
  targetModule?: string;
  rendererKind?: string;
  priorRegressionNote?: string;
  /** Optional local paths to real external reference photos (e.g. Wikimedia museum/costume photos) for side-by-side fidelity critique. */
  referencePhotoPaths?: string[];
  /** Optional local paths to tight hero/character close-up render crops (head/armor/feet) for multi-scale inspection. */
  closeupImagePaths?: string[];
  probe: RenderProbeResult;
}

/**
 * Pluggable Vision Critic client.
 * - Always runs Tornus's $0 deterministic pixel + path-tracer + runtime diagnostics first.
 * - When a multimodal VLM provider is configured (`gemini`, `openai`, `anthropic`, or `openai-compatible`),
 *   sends ONLY the rendered image(s) + compact deterministic metrics and blends visual critique into a
 *   bounded Look-Dev Ticket for SubQ Savant's warm prefix cache.
 */
export class VisionCriticClient {
  private readonly config: VisionCriticConfig;

  constructor(
    config: VisionCriticConfig | undefined,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.config = config ?? {
      provider: "none",
      resolvedProvider: "none",
      apiKey: "",
      model: "",
    };
  }

  getStatus(): { provider: string; model: string; multimodalEnabled: boolean } {
    const enabled = this.config.resolvedProvider !== "none" && Boolean(this.config.apiKey || this.config.baseUrl);
    return {
      provider: enabled ? this.config.resolvedProvider : "deterministic-only",
      model: enabled ? this.config.model : "deterministic-v1",
      multimodalEnabled: enabled,
    };
  }

  async critique(input: VisionCriticPromptInput, signal?: AbortSignal): Promise<LookDevCritiqueTicket> {
    const t0 = performance.now();
    const deterministic = evaluateDeterministicProbe(input.probe, {
      targetModule: input.targetModule,
    });

    let visualScore: number | null = null;
    let visionProvider = "deterministic-only";
    let visionModel: string | undefined;
    let vlmDefects: LookDevDefect[] = [];
    let summary = deterministic.summary;
    let estimatedUsd = 0;

    const status = this.getStatus();
    const primaryImageB64 = this.loadProbeImageBase64(input.probe.imagePath, input.probe.imageBase64);
    const stripImageB64 = this.loadProbeImageBase64(input.probe.comparisonStripPath, undefined);

    if (status.multimodalEnabled && primaryImageB64 && input.probe.ok) {
      try {
        const prompt = this.buildVlmPrompt(input, deterministic);
        const images: Array<{ base64: string; mimeType: string; label: string }> = [
          {
            base64: primaryImageB64,
            mimeType: input.probe.mimeType === "image/jpeg" ? "image/jpeg" : "image/png",
            label: "Primary live render",
          },
        ];
        if (stripImageB64) {
          images.push({
            base64: stripImageB64,
            mimeType: "image/png",
            label: "3-panel Real-Time | Path-Traced Reference | Perceptual Delta Heatmap",
          });
        }
        for (const cropPath of (input.closeupImagePaths ?? []).slice(0, 2)) {
          const cropB64 = this.loadProbeImageBase64(cropPath, undefined);
          if (cropB64) {
            images.push({
              base64: cropB64,
              mimeType: cropPath.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg",
              label: `Tight hero close-up inspection (${path.basename(cropPath)})`,
            });
          }
        }
        for (const refPath of (input.referencePhotoPaths ?? []).slice(0, 2)) {
          const refB64 = this.loadProbeImageBase64(refPath, undefined);
          if (refB64) {
            images.push({
              base64: refB64,
              mimeType: refPath.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg",
              label: `Real-world reference photo (${path.basename(refPath)})`,
            });
          }
        }
        const rawVlm = await this.callVlm(prompt, images, signal);
        const parsed = parseVisionCriticJson(rawVlm.text);
        if (parsed) {
          visualScore = parsed.visualScore;
          visionProvider = this.config.resolvedProvider;
          visionModel = this.config.model;
          vlmDefects = parsed.defects;
          summary = parsed.summary;
          estimatedUsd = rawVlm.estimatedUsd;
        }
      } catch (err) {
        // Non-fatal: fall back cleanly to deterministic critique so look-dev never breaks on VLM errors
        summary = `${deterministic.summary} (VLM fallback: ${err instanceof Error ? err.message.slice(0, 80) : "unavailable"})`;
      }
    }

    // Merge defects: critical deterministic defects first, then VLM art-direction defects, then remaining deterministic
    const mergedDefects = [
      ...deterministic.defects.filter((d) => d.severity === "critical"),
      ...vlmDefects,
      ...deterministic.defects.filter((d) => d.severity !== "critical"),
    ].slice(0, 6);

    let compositeScore =
      visualScore !== null
        ? Math.round(deterministic.score * 0.45 + visualScore * 0.55)
        : deterministic.score;

    // Hard-failure guardrail: a VLM can never override a blank frame, crash, or near-plane wall clip
    if (deterministic.hasHardFailure) {
      compositeScore = Math.min(compositeScore, Math.min(45, deterministic.score));
    }

    // Organic & costume fidelity guardrail: a critical organic_fidelity or costume_fidelity defect
    // (wrong sex silhouette, painted-on armor, split shorts on tunics, anachronistic footwear, twisted feet,
    // cylinder stick trees) caps score and prevents premature convergence.
    const hasCriticalCostumeDefect = mergedDefects.some(
      (d) => d.category === "costume_fidelity" && d.severity === "critical"
    );
    const hasCriticalOrganicDefect = mergedDefects.some(
      (d) => d.category === "organic_fidelity" && d.severity === "critical"
    );
    if (hasCriticalCostumeDefect) {
      compositeScore = Math.min(compositeScore, 58);
    } else if (hasCriticalOrganicDefect) {
      compositeScore = Math.min(compositeScore, 62);
    }

    const hasCriticalOrMajor = mergedDefects.some(
      (d) => d.severity === "critical" || d.severity === "major"
    );
    const converged =
      !deterministic.hasHardFailure &&
      compositeScore >= input.targetScore &&
      !hasCriticalOrMajor;

    const compactPatchBrief = buildCompactPatchBrief({
      pass: input.pass,
      maxPasses: input.maxPasses,
      score: compositeScore,
      targetScore: input.targetScore,
      goal: input.goal,
      targetModule: input.targetModule,
      rendererKind: input.rendererKind,
      defects: mergedDefects,
      summary,
      priorRegressionNote: input.priorRegressionNote,
      referenceDelta: input.probe.referenceDelta,
    });

    return {
      pass: input.pass,
      score: compositeScore,
      deterministicScore: deterministic.score,
      visualScore,
      hasHardFailure: deterministic.hasHardFailure,
      visionProvider,
      ...(visionModel ? { visionModel } : {}),
      summary,
      defects: mergedDefects,
      converged,
      compactPatchBrief,
      estimatedUsd: Number(estimatedUsd.toFixed(5)),
      elapsedMs: Math.round(performance.now() - t0),
    };
  }

  private loadProbeImageBase64(imagePath?: string, inlineBase64?: string): string | null {
    if (inlineBase64) {
      return inlineBase64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "");
    }
    if (imagePath && fs.existsSync(imagePath)) {
      return fs.readFileSync(imagePath).toString("base64");
    }
    return null;
  }

  private buildVlmPrompt(input: VisionCriticPromptInput, det: DeterministicAuditResult): string {
    return [
      `You are a senior 3D look-development & cinematography art director critiquing a live ${input.rendererKind || "3D"} render (Pass ${input.pass}/${input.maxPasses}).`,
      input.goal ? `ARTISTIC GOAL: ${input.goal}` : "ARTISTIC GOAL: Maximize photorealism, lighting depth, surface craft, clean composition, and zero geometry artifacts.",
      input.targetModule ? `ISOLATED ASSET BENCH TARGET: ${input.targetModule}` : "",
      `DETERMINISTIC TELEMETRY (score=${det.score}/100): ${det.summary}`,
      input.probe.referenceDelta
        ? `PATH-TRACED REFERENCE DELTA: RMSE=${input.probe.referenceDelta.rmse.toFixed(3)}, SSIM=${input.probe.referenceDelta.ssim.toFixed(3)}, RT_lum=${input.probe.referenceDelta.meanCandidateLuminance} vs Ref_lum=${input.probe.referenceDelta.meanReferenceLuminance}`
        : "",
      input.priorRegressionNote
        ? `NOTE — PREVIOUS REVERTED ATTEMPT: ${input.priorRegressionNote}`
        : "",
      `Inspect the attached image(s) critically for lighting, shading, PBR materials, silhouettes, floating/clipping artifacts, foliage/fur/organic realism, composition, and visual polish.`,
      `ORGANIC, ANATOMICAL & COSTUME FIDELITY GATE (CRITICAL): Structural geometry (buildings, walls, roads, plazas) belongs to architectural polygons + PBR textures, NOT organic subjects. Inspect every human, garment, piece of armor, headgear, footwear, animal, tree, and sculpted artifact ruthlessly against real-world reference standards (and any attached real-world reference photo):`,
      `- ANATOMY & SEX SILHOUETTE: Verify male characters actually read as masculine (broad shoulders, flat chest) and female characters read as feminine — flag any un-morphed wrong-sex silhouette as severity "critical", category "costume_fidelity".`,
      `- REAL LAYERED GARMENTS & ARMOR (NO BODY-PAINT OR BAD COSTUMES): Armor MUST read as rigid 3D physical plates/shoulder guards standing off the torso (NEVER painted-on skin/spandex!). Draped tunics/kilts/robes MUST read as continuous draped skirts (NEVER split thigh shorts!). Jackets MUST clear trouser waistbands with zero clipping. Footwear MUST match the era and sit flat on y=0 with level ankles (NEVER modern combat boots on ancient soldiers, NEVER twisted/tiptoe feet!). Headgear MUST match real reference anatomy (NEVER floating discs or disconnected shapes). Flag any costume/anachronism/clipping/foot failure as severity "critical", category "costume_fidelity".`,
      `- ORGANIC PROXIES: Flag pinched math-tube torsos, capsule people, or cylinder-stick/lollipop trees as severity "critical", category "organic_fidelity".`,
      `Return ONLY strict JSON (no markdown prose):`,
      `{`,
      `  "visualScore": <integer 0..100>,`,
      `  "summary": "<1-2 crisp sentences describing what works and the single biggest visual weakness>",`,
      `  "defects": [`,
      `    { "severity": "critical|major|minor", "category": "lighting|materials|composition|visual_craft|organic_fidelity|costume_fidelity|spatial|exposure|contrast", "message": "<specific visible defect>", "suggestedFix": "<concrete code/parameter/shader fix>", "targetHint": "<optional module/object name>" }`,
      `  ]`,
      `}`,
    ]
      .filter(Boolean)
      .join("\n");
  }

  private async callVlm(
    prompt: string,
    images: Array<{ base64: string; mimeType: string; label: string }>,
    signal?: AbortSignal
  ): Promise<{ text: string; estimatedUsd: number }> {
    const provider = this.config.resolvedProvider;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 45_000);
    const onAbort = () => ac.abort();
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      if (provider === "gemini") {
        const base = (this.config.baseUrl || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
        const url = `${base}/v1beta/models/${encodeURIComponent(this.config.model)}:generateContent?key=${encodeURIComponent(this.config.apiKey)}`;
        const parts: Array<Record<string, unknown>> = [{ text: prompt }];
        for (const img of images) {
          parts.push({ inline_data: { mime_type: img.mimeType, data: img.base64 } });
        }
        const resp = await this.fetchImpl(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts }],
            generationConfig: {
              temperature: 0.2,
              maxOutputTokens: 700,
              responseMimeType: "application/json",
            },
          }),
          signal: ac.signal,
        });
        if (!resp.ok) {
          throw new Error(`Gemini HTTP ${resp.status}`);
        }
        const json = (await resp.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
        return { text, estimatedUsd: 0.0012 };
      }

      if (provider === "anthropic") {
        const base = (this.config.baseUrl || "https://api.anthropic.com").replace(/\/+$/, "");
        const content: Array<Record<string, unknown>> = [];
        for (const img of images) {
          content.push({
            type: "image",
            source: { type: "base64", media_type: img.mimeType, data: img.base64 },
          });
        }
        content.push({ type: "text", text: prompt });
        const resp = await this.fetchImpl(`${base}/v1/messages`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": this.config.apiKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model: this.config.model,
            max_tokens: 700,
            temperature: 0.2,
            messages: [{ role: "user", content }],
          }),
          signal: ac.signal,
        });
        if (!resp.ok) {
          throw new Error(`Anthropic HTTP ${resp.status}`);
        }
        const json = (await resp.json()) as { content?: Array<{ text?: string }> };
        const text = json.content?.map((c) => c.text ?? "").join("") ?? "";
        return { text, estimatedUsd: 0.005 };
      }

      // OpenAI or OpenAI-compatible local/cloud VLM (Ollama, vLLM, OpenRouter, etc.)
      const base = (this.config.baseUrl || "https://api.openai.com").replace(/\/+$/, "");
      const endpoint = base.endsWith("/v1") ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
      const content: Array<Record<string, unknown>> = [{ type: "text", text: prompt }];
      for (const img of images) {
        content.push({
          type: "image_url",
          image_url: { url: `data:${img.mimeType};base64,${img.base64}`, detail: "low" },
        });
      }
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (this.config.apiKey) headers.Authorization = `Bearer ${this.config.apiKey}`;
      const resp = await this.fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: this.config.model,
          max_tokens: 700,
          temperature: 0.2,
          messages: [{ role: "user", content }],
        }),
        signal: ac.signal,
      });
      if (!resp.ok) {
        throw new Error(`OpenAI-compatible VLM HTTP ${resp.status}`);
      }
      const json = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = json.choices?.[0]?.message?.content ?? "";
      return { text, estimatedUsd: provider === "openai" ? 0.002 : 0 };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }
}

/**
 * Mandatory failing controls for the Look-Dev deterministic critic:
 * guarantees blank frames, blown-out frames, runtime errors, path-tracer divergence,
 * spatial/kinematic/DOM faults, and oversized prompt tickets are ALWAYS caught.
 */
export function verifyLookDevFailingControls(): void {
  const healthyProbe: RenderProbeResult = {
    ok: true,
    mode: "viewport",
    renderMs: 12,
    pixelStats: {
      width: 64,
      height: 64,
      meanR: 128,
      meanG: 122,
      meanB: 112,
      meanLuminance: 122.5,
      luminanceStdDev: 38.4,
      blueToRedRatio: 0.875,
      nonBlackPct: 99.5,
      clippedHighlightPct: 2.0,
      crushedShadowPct: 3.5,
      saturationMean: 0.28,
    },
    referenceDelta: {
      width: 64,
      height: 64,
      mae: 0.06,
      rmse: 0.08,
      p95: 0.14,
      psnrDb: 21.9,
      ssim: 0.88,
      meanCandidateLuminance: 122.5,
      meanReferenceLuminance: 125.0,
    },
    liveState: {
      performance: { fps: 60, budgetStatus: "healthy" },
      runtimeErrors: [],
      world: {
        errors: [],
        spatial: { cameraSanity: { nearPlaneClear: true, clearanceMeters: 4.5 }, entities: [], overlaps: [] },
        kinematics: { chains: [], warnings: [] },
        feel: { warnings: [] },
        audioFeel: { warnings: [] },
      },
      dom: { uiCritic: [] },
    },
  };

  const healthyAudit = evaluateDeterministicProbe(healthyProbe);
  if (healthyAudit.score < 95 || healthyAudit.hasHardFailure) {
    throw new Error(`FAILING CONTROL VIOLATION: healthy probe scored ${healthyAudit.score} (hardFailure=${healthyAudit.hasHardFailure})`);
  }

  // Control 1: Pitch-black blank frame
  const blackAudit = evaluateDeterministicProbe({
    ...healthyProbe,
    pixelStats: {
      ...healthyProbe.pixelStats!,
      meanR: 0,
      meanG: 0,
      meanB: 0,
      meanLuminance: 0,
      luminanceStdDev: 0,
      nonBlackPct: 0,
    },
  });
  if (!blackAudit.hasHardFailure || blackAudit.score >= 45) {
    throw new Error(`FAILING CONTROL 1 VIOLATION: blank black frame was not hard-rejected (score=${blackAudit.score})`);
  }

  // Control 2: Blown-out flat white frame
  const whiteAudit = evaluateDeterministicProbe({
    ...healthyProbe,
    pixelStats: {
      ...healthyProbe.pixelStats!,
      meanR: 255,
      meanG: 255,
      meanB: 255,
      meanLuminance: 255,
      luminanceStdDev: 0.2,
      clippedHighlightPct: 100,
    },
  });
  if (!whiteAudit.hasHardFailure || whiteAudit.score >= 45) {
    throw new Error(`FAILING CONTROL 2 VIOLATION: blown-out white frame was not hard-rejected (score=${whiteAudit.score})`);
  }

  // Control 3: Runtime error
  const errorAudit = evaluateDeterministicProbe({
    ...healthyProbe,
    liveState: {
      ...healthyProbe.liveState!,
      runtimeErrors: ["TypeError: Cannot read properties of undefined (reading 'position')"],
    },
  });
  if (!errorAudit.hasHardFailure || !errorAudit.defects.some((d) => d.category === "runtime_error")) {
    throw new Error("FAILING CONTROL 3 VIOLATION: runtime error was not flagged as hard failure");
  }

  // Control 4: Divergent path-traced reference alignment
  const divergentAudit = evaluateDeterministicProbe({
    ...healthyProbe,
    referenceDelta: {
      ...healthyProbe.referenceDelta!,
      rmse: 0.44,
      ssim: 0.21,
      meanCandidateLuminance: 60,
      meanReferenceLuminance: 138,
    },
  });
  if (divergentAudit.score >= healthyAudit.score - 35) {
    throw new Error(`FAILING CONTROL 4 VIOLATION: divergent path-tracer frame scored too high (${divergentAudit.score})`);
  }

  // Control 5: Spatial clipping + stretched kinematics + DOM modal trap
  const multiFaultAudit = evaluateDeterministicProbe({
    ...healthyProbe,
    liveState: {
      performance: { fps: 14, budgetStatus: "strained" },
      runtimeErrors: [],
      world: {
        errors: [],
        spatial: {
          cameraSanity: { nearPlaneClear: false, clearanceMeters: 0.04 },
          entities: [{ name: "statue", support: "floating", sightlineClear: false, occludedBy: "wall" }],
          overlaps: [{ a: "bench", b: "pillar" }],
        },
        kinematics: { chains: [{ id: "arm", passed: false }], warnings: ["arm stretched +18%"] },
        feel: { warnings: ["guard foot-skating"] },
        audioFeel: { warnings: ["3 stacked wind loops"] },
      },
      dom: { uiCritic: [{ code: "ui-modal-trap", message: "Full-screen modal without close button" }] },
    },
  });
  const foundCats = new Set(multiFaultAudit.defects.map((d) => d.category));
  for (const required of ["spatial", "kinematics", "character_feel", "dom_layout"] as const) {
    if (!foundCats.has(required)) {
      throw new Error(`FAILING CONTROL 5 VIOLATION: missing defect category "${required}"`);
    }
  }

  // Control 6: Compact patch brief stays strictly bounded for Savant KV tail hygiene
  const brief = buildCompactPatchBrief({
    pass: 1,
    maxPasses: 5,
    score: multiFaultAudit.score,
    targetScore: 88,
    goal: "A".repeat(400),
    defects: multiFaultAudit.defects,
    summary: "B".repeat(400),
    priorRegressionNote: "C".repeat(400),
    referenceDelta: healthyProbe.referenceDelta,
  });
  if (brief.length > MAX_COMPACT_PATCH_BRIEF_CHARS) {
    throw new Error(`FAILING CONTROL 6 VIOLATION: compact patch brief exceeded cap (${brief.length} > ${MAX_COMPACT_PATCH_BRIEF_CHARS})`);
  }

  // Control 7: Organic-proxy fidelity gate catches primitive capsule humans & cylinder stick trees
  const organicProxyAudit = evaluateDeterministicProbe({
    ...healthyProbe,
    liveState: {
      ...healthyProbe.liveState!,
      world: {
        ...(healthyProbe.liveState!.world as Record<string, unknown>),
        organicAudit: {
          nodes: [
            {
              name: "roman_guard_proxy",
              primitiveTypes: ["CapsuleGeometry", "SphereGeometry", "CylinderGeometry"],
              meshCount: 6,
              hasSkinnedMesh: false,
              hasSculptedMesh: false,
              maxVertexCount: 96,
            },
            {
              name: "courtyard_olive_tree_1",
              primitiveTypes: ["CylinderGeometry", "ConeGeometry"],
              meshCount: 5,
              hasSkinnedMesh: false,
              hasSculptedMesh: false,
              maxVertexCount: 64,
            },
          ],
        },
      },
    },
  });
  if (
    organicProxyAudit.score > 60 ||
    !organicProxyAudit.defects.some(
      (d) => d.category === "organic_fidelity" && d.severity === "critical"
    )
  ) {
    throw new Error(
      `FAILING CONTROL 7 VIOLATION: primitive organic proxies were not caught by organic_fidelity gate (score=${organicProxyAudit.score})`
    );
  }

  // Control 8: Contiguous exact-zero `(0,0,0)` dead-shader / dropped-GPU-buffer silhouette island inside a lit scene
  const holeW = 40;
  const holeH = 30;
  const litWithBlackHole = new Uint8Array(holeW * holeH * 4);
  for (let y = 0; y < holeH; y++) {
    for (let x = 0; x < holeW; x++) {
      const idx = (y * holeW + x) * 4;
      const inDeadMesh = x >= 16 && x < 24 && y >= 11 && y < 19; // 8x8 = 64 px = 5.33% dead (0,0,0) hole
      if (inDeadMesh) {
        litWithBlackHole[idx] = 0;
        litWithBlackHole[idx + 1] = 0;
        litWithBlackHole[idx + 2] = 0;
        litWithBlackHole[idx + 3] = 255;
      } else {
        litWithBlackHole[idx] = 118 + ((x * 7) % 35);
        litWithBlackHole[idx + 1] = 124 + ((y * 5) % 28);
        litWithBlackHole[idx + 2] = 104 + (((x + y) * 3) % 24);
        litWithBlackHole[idx + 3] = 255;
      }
    }
  }
  const holeStats = computePixelStatsFromRgba(litWithBlackHole, holeW, holeH);
  if ((holeStats.largestBlackHoleIslandPct ?? 0) < 5.0) {
    throw new Error(
      `FAILING CONTROL 8 VIOLATION: failed to measure 5.33% exact-zero black-hole island (got ${holeStats.largestBlackHoleIslandPct})`
    );
  }
  const blackHoleAudit = evaluateDeterministicProbe({
    ...healthyProbe,
    pixelStats: holeStats,
  });
  if (!blackHoleAudit.defects.some((d) => d.category === "materials" && d.message.includes("black-hole"))) {
    throw new Error("FAILING CONTROL 8 VIOLATION: contiguous exact-zero black-hole silhouette was not flagged");
  }
}
