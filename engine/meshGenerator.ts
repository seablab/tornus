import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AssetBridge } from "./assetBridge";
import { validateGlb20 } from "./characterCompiler";

export type Mesh3dProviderId = "local" | "tripo" | "meshy" | "hf-space";

export interface Mesh3dGenerateRequest {
  /** Concise physical description of the hero/organic object (e.g., "1st-century Roman lorica segmentata iron cuirass"). */
  prompt: string;
  /** Optional same-origin cached reference image URL (e.g. `/api/tornus/assets/files/wikimedia/...`) or `data:image/...` URI. */
  referenceImageUrl?: string;
  /** Semantic category for cache grouping & metadata (`"prop" | "foliage" | "armor" | "character" | "creature" | "vehicle"`). */
  category?: string;
  /** Optional explicit provider override (`"auto" | "local" | "tripo" | "meshy" | "hf-space"`). */
  provider?: Mesh3dProviderId | "auto";
  /** Target real-world height hint in meters (advisory metadata for host placement). */
  targetHeightMeters?: number;
}

export interface Mesh3dProviderStatus {
  configured: boolean;
  defaultProvider: Mesh3dProviderId | "none";
  availableProviders: Mesh3dProviderId[];
  setupHint: string;
}

export type Mesh3dGenerateResult =
  | {
      ok: true;
      configured: true;
      hash: string;
      glbUrl: string;
      diskPath: string;
      byteLength: number;
      provider: Mesh3dProviderId;
      cached: boolean;
      hasReferenceImage: boolean;
      latencyMs: number;
    }
  | {
      ok: false;
      configured: boolean;
      error: string;
      availableProviders: Mesh3dProviderId[];
      setupHint: string;
      fallbackSuggestion: string;
    };

export interface Mesh3dGeneratorOptions {
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  assets?: AssetBridge;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Tier-3 Pluggable Reference-to-3D Mesh Synthesis Engine (`engine/`):
 * Materializes real artist-grade, PBR-textured binary glTF 2.0 (`.glb`) meshes on demand for
 * bespoke organic/hero objects not present in Tier-2 open CC0 catalogs (Poly Haven, MakeHuman,
 * Smithsonian) — with ZERO custom asset hosting.
 *
 * Supported providers (configured purely via environment variables):
 * - `local`: `TORNUS_MESH3D_URL` (local open-weights GPU server: Hunyuan3D-2, TRELLIS, ComfyUI)
 * - `tripo`: `TRIPO_API_KEY` (Tripo3D v2 text-to-3D & image-to-3D)
 * - `meshy`: `MESHY_API_KEY` (Meshy text-to-3D & image-to-3D)
 * - `hf-space`: `TORNUS_MESH3D_HF_SPACE` (+ optional `HF_TOKEN`, e.g., `tencent/Hunyuan3D-2`)
 */
export class TornusMesh3dGenerator {
  private readonly cacheDir: string;
  private readonly fetchImpl: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;
  private readonly assets?: AssetBridge;

  constructor(rootDir: string, opts?: Mesh3dGeneratorOptions) {
    this.cacheDir = path.join(rootDir, ".tornus-cache", "assets", "generated-3d");
    this.fetchImpl = opts?.fetchImpl ?? fetch;
    this.env = opts?.env ?? process.env;
    this.assets = opts?.assets;
  }

  getStatus(): Mesh3dProviderStatus {
    const available: Mesh3dProviderId[] = [];
    if (this.env.TORNUS_MESH3D_URL?.trim()) available.push("local");
    if (this.env.TRIPO_API_KEY?.trim()) available.push("tripo");
    if (this.env.MESHY_API_KEY?.trim()) available.push("meshy");
    if (this.env.TORNUS_MESH3D_HF_SPACE?.trim()) available.push("hf-space");

    const explicit = String(this.env.TORNUS_MESH3D_PROVIDER ?? "auto").trim().toLowerCase() as Mesh3dProviderId | "auto";
    const defaultProvider: Mesh3dProviderId | "none" =
      explicit !== "auto" && available.includes(explicit)
        ? explicit
        : available[0] ?? "none";

    return {
      configured: available.length > 0,
      defaultProvider,
      availableProviders: available,
      setupHint:
        available.length > 0
          ? `Tier-3 Reference-to-3D active via ${defaultProvider} (${available.join(", ")}).`
          : "Configure any Tier-3 3D generator in .env: TORNUS_MESH3D_URL (local Hunyuan3D-2 / TRELLIS GPU server, $0), TRIPO_API_KEY, MESHY_API_KEY, or TORNUS_MESH3D_HF_SPACE.",
    };
  }

  /** Safely resolve a cached generated `.glb` file by strict hex hash (blocks path traversal). */
  resolveCachedGlb(fileName: string): { fullPath: string; size: number } | null {
    const clean = String(fileName || "").trim();
    if (!/^[a-f0-9]{16,40}\.glb$/i.test(clean)) {
      throw new Error("Invalid generated-3d GLB identifier.");
    }
    const fullPath = path.resolve(this.cacheDir, clean);
    if (!fullPath.startsWith(path.resolve(this.cacheDir) + path.sep)) {
      throw new Error("Path traversal rejected by Mesh3D Generator.");
    }
    if (!fs.existsSync(fullPath)) return null;
    const stat = fs.statSync(fullPath);
    return { fullPath, size: stat.size };
  }

  /** Resolve a same-origin cached reference image URL or data URI into raw bytes for Image-to-3D synthesis. */
  private loadReferenceImage(rawUrl?: string): { bytes: Buffer; mimeType: string; sha: string } | null {
    const clean = String(rawUrl ?? "").trim();
    if (!clean) return null;

    if (clean.startsWith("data:image/")) {
      const m = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(clean);
      if (!m) return null;
      const bytes = Buffer.from(m[2], "base64");
      return {
        bytes,
        mimeType: m[1].toLowerCase(),
        sha: crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 12),
      };
    }

    if (clean.startsWith("/api/tornus/assets/files/") && this.assets) {
      const rel = clean.slice("/api/tornus/assets/files/".length);
      const file = this.assets.resolveCachedFile(rel);
      if (file && file.contentType.startsWith("image/") && fs.existsSync(file.fullPath)) {
        const bytes = fs.readFileSync(file.fullPath);
        return {
          bytes,
          mimeType: file.contentType.split(";")[0].trim(),
          sha: crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 12),
        };
      }
    }
    return null;
  }

  /** Validate downloaded bytes as spec-compliant GLB 2.0 (rejecting HTML errors or empty shells). */
  private validateAndPersistGlb(glb: Buffer, hash: string, meta: Record<string, unknown>): string {
    const check = validateGlb20(glb);
    // Allow static (non-skinned) hero props from Tier-3 generators cleanly — check header, JSON, BIN & meshes!
    const structuralErrors = check.errors.filter((e) => e !== "No skins present");
    if (structuralErrors.length > 0) {
      throw new Error(`Tier-3 generator returned invalid GLB 2.0: ${structuralErrors.join("; ")}`);
    }
    fs.mkdirSync(this.cacheDir, { recursive: true });
    const diskPath = path.join(this.cacheDir, `${hash}.glb`);
    const tmp = `${diskPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, glb);
    fs.renameSync(tmp, diskPath);
    fs.writeFileSync(path.join(this.cacheDir, `${hash}.meta.json`), JSON.stringify(meta, null, 2), "utf-8");
    return diskPath;
  }

  private async runLocalProvider(
    req: Mesh3dGenerateRequest,
    refImg: { bytes: Buffer; mimeType: string } | null
  ): Promise<Buffer> {
    const endpoint = this.env.TORNUS_MESH3D_URL!.trim();
    const parsed = new URL(endpoint);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("TORNUS_MESH3D_URL must use http:// or https://");
    }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.env.TORNUS_MESH3D_TOKEN?.trim()) {
      headers.Authorization = `Bearer ${this.env.TORNUS_MESH3D_TOKEN.trim()}`;
    }
    const resp = await this.fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt: req.prompt,
        category: req.category ?? "prop",
        targetHeightMeters: req.targetHeightMeters,
        format: "glb",
        ...(refImg
          ? {
              imageBase64: refImg.bytes.toString("base64"),
              imageMimeType: refImg.mimeType,
            }
          : {}),
      }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!resp.ok) {
      throw new Error(`Local Mesh3D endpoint returned HTTP ${resp.status}`);
    }
    const ctype = String(resp.headers.get("content-type") ?? "").toLowerCase();
    if (ctype.includes("application/json")) {
      const data = (await resp.json()) as { glbBase64?: string; glbUrl?: string };
      if (data.glbBase64) {
        return Buffer.from(data.glbBase64.replace(/^data:[^,]+,/, ""), "base64");
      }
      if (data.glbUrl) {
        const dl = await this.fetchImpl(data.glbUrl, { signal: AbortSignal.timeout(60_000) });
        if (!dl.ok) throw new Error(`Failed to fetch GLB from local Mesh3D URL (${dl.status})`);
        return Buffer.from(await dl.arrayBuffer());
      }
      throw new Error("Local Mesh3D JSON response contained neither glbBase64 nor glbUrl.");
    }
    return Buffer.from(await resp.arrayBuffer());
  }

  private async runTripoProvider(
    req: Mesh3dGenerateRequest,
    refImg: { bytes: Buffer; mimeType: string } | null
  ): Promise<Buffer> {
    const apiKey = this.env.TRIPO_API_KEY!.trim();
    const base = "https://api.tripo3d.ai/v2/openapi";
    let taskPayload: Record<string, unknown> = {
      type: "text_to_model",
      prompt: req.prompt,
    };

    if (refImg) {
      const ext = refImg.mimeType.includes("png") ? "png" : "jpg";
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(refImg.bytes)], { type: refImg.mimeType }), `ref.${ext}`);
      const up = await this.fetchImpl(`${base}/upload`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(30_000),
      });
      if (up.ok) {
        const upJson = (await up.json()) as { data?: { image_token?: string } };
        if (upJson.data?.image_token) {
          taskPayload = {
            type: "image_to_model",
            file: { type: ext, file_token: upJson.data.image_token },
          };
        }
      }
    }

    const createResp = await this.fetchImpl(`${base}/task`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(taskPayload),
      signal: AbortSignal.timeout(30_000),
    });
    if (!createResp.ok) throw new Error(`Tripo3D task creation failed (HTTP ${createResp.status})`);
    const createJson = (await createResp.json()) as { data?: { task_id?: string } };
    const taskId = createJson.data?.task_id;
    if (!taskId) throw new Error("Tripo3D returned no task_id");

    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      await sleep(2_500);
      const poll = await this.fetchImpl(`${base}/task/${encodeURIComponent(taskId)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(20_000),
      });
      if (!poll.ok) continue;
      const pj = (await poll.json()) as {
        data?: { status?: string; output?: { model?: string; pbr_model?: string } };
      };
      const st = pj.data?.status;
      if (st === "success") {
        const modelUrl = pj.data?.output?.pbr_model || pj.data?.output?.model;
        if (!modelUrl) throw new Error("Tripo3D succeeded without a model URL");
        const dl = await this.fetchImpl(modelUrl, { signal: AbortSignal.timeout(60_000) });
        if (!dl.ok) throw new Error(`Tripo3D GLB download failed (HTTP ${dl.status})`);
        return Buffer.from(await dl.arrayBuffer());
      }
      if (st === "failed" || st === "cancelled") {
        throw new Error(`Tripo3D task ${st}`);
      }
    }
    throw new Error("Tripo3D generation timed out after 180s");
  }

  private async runMeshyProvider(
    req: Mesh3dGenerateRequest,
    refImg: { bytes: Buffer; mimeType: string } | null
  ): Promise<Buffer> {
    const apiKey = this.env.MESHY_API_KEY!.trim();
    const isImg = Boolean(refImg);
    const endpoint = isImg
      ? "https://api.meshy.ai/openapi/v1/image-to-3d"
      : "https://api.meshy.ai/openapi/v2/text-to-3d";
    const body = isImg
      ? {
          image_url: `data:${refImg!.mimeType};base64,${refImg!.bytes.toString("base64")}`,
          enable_pbr: true,
        }
      : {
          mode: "preview",
          prompt: req.prompt,
          art_style: "realistic",
        };

    const createResp = await this.fetchImpl(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!createResp.ok) throw new Error(`Meshy task creation failed (HTTP ${createResp.status})`);
    const createJson = (await createResp.json()) as { result?: string };
    const taskId = createJson.result;
    if (!taskId) throw new Error("Meshy returned no task ID");

    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      await sleep(3_000);
      const poll = await this.fetchImpl(`${endpoint}/${encodeURIComponent(taskId)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(20_000),
      });
      if (!poll.ok) continue;
      const pj = (await poll.json()) as { status?: string; model_urls?: { glb?: string } };
      if (pj.status === "SUCCEEDED" && pj.model_urls?.glb) {
        const dl = await this.fetchImpl(pj.model_urls.glb, { signal: AbortSignal.timeout(60_000) });
        if (!dl.ok) throw new Error(`Meshy GLB download failed (HTTP ${dl.status})`);
        return Buffer.from(await dl.arrayBuffer());
      }
      if (pj.status === "FAILED" || pj.status === "EXPIRED") {
        throw new Error(`Meshy task ${pj.status}`);
      }
    }
    throw new Error("Meshy generation timed out after 180s");
  }

  private async runHfSpaceProvider(
    req: Mesh3dGenerateRequest,
    refImg: { bytes: Buffer; mimeType: string } | null
  ): Promise<Buffer> {
    const rawSpace = this.env.TORNUS_MESH3D_HF_SPACE!.trim();
    const baseUrl = rawSpace.startsWith("https://")
      ? rawSpace.replace(/\/+$/, "")
      : `https://${rawSpace.replace(/\//g, "-").toLowerCase()}.hf.space`;
    const apiName = (this.env.TORNUS_MESH3D_HF_ENDPOINT ?? "/shape_generation").trim();
    const cleanEp = apiName.startsWith("/") ? apiName : `/${apiName}`;
    const authHeaders: Record<string, string> = {};
    if (this.env.HF_TOKEN?.trim()) authHeaders.Authorization = `Bearer ${this.env.HF_TOKEN.trim()}`;

    // 1. Detect Gradio 5 (`/gradio_api/...`) vs Gradio 4 (`/...`) mount & upload reference image properly as FileData
    let apiPrefix = "/gradio_api";
    let uploadedFileData: Record<string, unknown> | null = null;
    if (refImg) {
      const ext = refImg.mimeType.includes("png") ? "png" : "jpg";
      const makeForm = () => {
        const form = new FormData();
        form.append("files", new Blob([new Uint8Array(refImg.bytes)], { type: refImg.mimeType }), `ref.${ext}`);
        return form;
      };
      let upResp = await this.fetchImpl(`${baseUrl}/gradio_api/upload`, {
        method: "POST",
        headers: authHeaders,
        body: makeForm(),
        signal: AbortSignal.timeout(25_000),
      });
      if (upResp.status === 404) {
        apiPrefix = "";
        upResp = await this.fetchImpl(`${baseUrl}/upload`, {
          method: "POST",
          headers: authHeaders,
          body: makeForm(),
          signal: AbortSignal.timeout(25_000),
        });
      }
      if (upResp.ok) {
        const upPaths = (await upResp.json()) as string[];
        if (Array.isArray(upPaths) && upPaths[0]) {
          uploadedFileData = {
            path: upPaths[0],
            orig_name: `ref.${ext}`,
            mime_type: refImg.mimeType,
            meta: { _type: "gradio.FileData" },
          };
        }
      }
    }

    // 2. Inspect Gradio `/info` schema when available to bind image/caption parameters with exact endpoint defaults
    let dataArgs: unknown[] = uploadedFileData
      ? [uploadedFileData]
      : [req.prompt];
    try {
      const infoResp = await this.fetchImpl(`${baseUrl}${apiPrefix}/info`, {
        headers: authHeaders,
        signal: AbortSignal.timeout(8_000),
      });
      if (infoResp.ok) {
        const info = (await infoResp.json()) as {
          named_endpoints?: Record<string, { parameters?: Array<{ parameter_name?: string; component?: string; parameter_default?: unknown }> }>;
        };
        const spec = info.named_endpoints?.[cleanEp];
        if (spec?.parameters && spec.parameters.length > 0) {
          let imgBound = false;
          let txtBound = false;
          dataArgs = spec.parameters.map((p) => {
            const name = String(p.parameter_name ?? "").toLowerCase();
            const comp = String(p.component ?? "").toLowerCase();
            if (!imgBound && uploadedFileData && (comp === "image" || name === "image" || name === "input")) {
              imgBound = true;
              return uploadedFileData;
            }
            if (!txtBound && (comp === "textbox" || name === "caption" || name === "prompt")) {
              txtBound = true;
              return req.prompt;
            }
            return p.parameter_default ?? null;
          });
        }
      }
    } catch {
      // Fall back to direct positional arguments for custom/mock Gradio endpoints
    }

    const callHeaders: Record<string, string> = { "Content-Type": "application/json", ...authHeaders };
    const initResp = await this.fetchImpl(`${baseUrl}${apiPrefix}/call${cleanEp}`, {
      method: "POST",
      headers: callHeaders,
      body: JSON.stringify({ data: dataArgs }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!initResp.ok) throw new Error(`HF Space Gradio call failed (HTTP ${initResp.status})`);
    const { event_id } = (await initResp.json()) as { event_id?: string };
    if (!event_id) throw new Error("HF Space returned no Gradio event_id");

    const sseResp = await this.fetchImpl(
      `${baseUrl}${apiPrefix}/call${cleanEp}/${encodeURIComponent(event_id)}`,
      { headers: authHeaders, signal: AbortSignal.timeout(180_000) }
    );
    if (!sseResp.ok) throw new Error(`HF Space SSE stream failed (HTTP ${sseResp.status})`);
    const sseText = await sseResp.text();
    const urlMatch = /"url"\s*:\s*"(https?:\/\/[^"]+\.glb[^"]*)"/i.exec(sseText);
    if (!urlMatch) throw new Error("HF Space Gradio output contained no .glb URL (ensure HF_TOKEN is set for ZeroGPU Spaces)");
    const dl = await this.fetchImpl(urlMatch[1], { headers: authHeaders, signal: AbortSignal.timeout(60_000) });
    if (!dl.ok) throw new Error(`HF Space GLB download failed (HTTP ${dl.status})`);
    return Buffer.from(await dl.arrayBuffer());
  }

  /**
   * Generate (or return cached) binary glTF 2.0 `.glb` for a bespoke organic/hero asset from text
   * and/or a pre-fetched Wikimedia reference image. Never silently fabricates fake primitive cylinders.
   */
  async generate(req: Mesh3dGenerateRequest): Promise<Mesh3dGenerateResult> {
    const t0 = performance.now();
    const prompt = String(req.prompt ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
    if (!prompt) {
      return {
        ok: false,
        configured: this.getStatus().configured,
        error: "Provide a non-empty `prompt` describing the 3D asset to generate.",
        availableProviders: this.getStatus().availableProviders,
        setupHint: this.getStatus().setupHint,
        fallbackSuggestion: "Search Tier-2 CC0 libraries via /api/tornus/assets/search first.",
      };
    }

    const status = this.getStatus();
    const chosen: Mesh3dProviderId | "none" =
      req.provider && req.provider !== "auto"
        ? status.availableProviders.includes(req.provider)
          ? req.provider
          : "none"
        : status.defaultProvider;

    if (chosen === "none") {
      return {
        ok: false,
        configured: false,
        error: "No Tier-3 Reference-to-3D generator is configured.",
        availableProviders: status.availableProviders,
        setupHint: status.setupHint,
        fallbackSuggestion:
          "Use Tier-2 open CC0 catalogs (/api/tornus/assets/search with provider=polyhaven|smithsonian|makehuman) or set TORNUS_MESH3D_URL / TRIPO_API_KEY / MESHY_API_KEY in .env.",
      };
    }

    const refImg = this.loadReferenceImage(req.referenceImageUrl);
    const cacheKey = JSON.stringify({
      v: 1,
      provider: chosen,
      prompt: prompt.toLowerCase(),
      category: (req.category ?? "prop").toLowerCase(),
      refSha: refImg?.sha ?? "",
    });
    const hash = crypto.createHash("sha256").update(cacheKey).digest("hex").slice(0, 24);
    const diskPath = path.join(this.cacheDir, `${hash}.glb`);

    if (fs.existsSync(diskPath)) {
      const stat = fs.statSync(diskPath);
      return {
        ok: true,
        configured: true,
        hash,
        glbUrl: `/api/tornus/assets/generated-3d/${hash}.glb`,
        diskPath,
        byteLength: stat.size,
        provider: chosen,
        cached: true,
        hasReferenceImage: Boolean(refImg),
        latencyMs: Math.round(performance.now() - t0),
      };
    }

    try {
      let glbBuf: Buffer;
      if (chosen === "local") glbBuf = await this.runLocalProvider(req, refImg);
      else if (chosen === "tripo") glbBuf = await this.runTripoProvider(req, refImg);
      else if (chosen === "meshy") glbBuf = await this.runMeshyProvider(req, refImg);
      else glbBuf = await this.runHfSpaceProvider(req, refImg);

      const savedPath = this.validateAndPersistGlb(glbBuf, hash, {
        prompt,
        provider: chosen,
        category: req.category ?? "prop",
        hasReferenceImage: Boolean(refImg),
        createdAt: new Date().toISOString(),
      });

      return {
        ok: true,
        configured: true,
        hash,
        glbUrl: `/api/tornus/assets/generated-3d/${hash}.glb`,
        diskPath: savedPath,
        byteLength: glbBuf.byteLength,
        provider: chosen,
        cached: false,
        hasReferenceImage: Boolean(refImg),
        latencyMs: Math.round(performance.now() - t0),
      };
    } catch (err) {
      return {
        ok: false,
        configured: true,
        error: err instanceof Error ? err.message : String(err),
        availableProviders: status.availableProviders,
        setupHint: status.setupHint,
        fallbackSuggestion: "Retry or resolve an open CC0 scan from Poly Haven or Smithsonian 3D.",
      };
    }
  }
}
