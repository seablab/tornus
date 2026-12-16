import fs from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";
import ts from "typescript";
import { checkEditPermission, type MalleabilityTier, type TornusManifest } from "./manifest";

export interface PatchPolicy {
  manifest?: TornusManifest | null;
  activeTier?: MalleabilityTier;
}

export type PatchOp =
  | { op: "create"; path: string; content: string }
  | { op: "replace"; path: string; search: string; replace: string }
  | { op: "delete"; path: string };

export interface ParsedMutationPlan {
  summary: string;
  spokenReply: string;
  operations: PatchOp[];
}

export interface FileBackup {
  relPath: string;
  existed: boolean;
  previousContent: string | null;
}

export interface AppliedPatchResult {
  summary: string;
  spokenReply: string;
  filesChanged: string[];
  backups: FileBackup[];
  diffs: Array<{ path: string; op: string; preview: string }>;
}

const FORBIDDEN_SEGMENTS = new Set([".git", "node_modules", ".env", ".env.local", ".local.toml"]);

/**
 * Extract the structured mutation plan from Savant's output.
 * Supports BOTH:
 *  1) Zero-escaping Tornus block format (`SUMMARY:`, `SPOKEN:`, `<<<CREATE path>>>...<<<END>>>`, `<<<REPLACE path>>>...<<<WITH>>>...<<<END>>>`, `<<<DELETE path>>>`)
 *  2) Legacy JSON format (`{"summary","spoken_reply","operations":[...]}`) — bare, fenced, or embedded.
 */
export function parseMutationPlan(rawText: string): ParsedMutationPlan {
  const trimmed = rawText.trim();

  // 1. Prefer zero-escaping Tornus block format when present
  if (trimmed.includes("<<<CREATE ") || trimmed.includes("<<<REPLACE ") || trimmed.includes("<<<DELETE ")) {
    const ops: PatchOp[] = [];
    const summaryMatch = trimmed.match(/^SUMMARY:\s*(.+)$/m);
    const spokenMatch = trimmed.match(/^SPOKEN:\s*(.+)$/m);

    // Match standalone <<<DELETE path>>> cleanly WITHOUT swallowing subsequent <<<CREATE/REPLACE>>> blocks!
    // Tolerates accidental extra '>' (e.g. '>>>>') so a stray '>' never leaks into line 1 of the file body.
    const blockRe =
      /<<<DELETE\s+([^\n>]+)>>>+(?:[ \t]*\r?\n<<<END>>>+)?|<<<(CREATE|REPLACE)\s+([^\n>]+)>>>+([\s\S]*?)(?:<<<END>>>+|$)/g;
    let bm: RegExpExecArray | null;
    while ((bm = blockRe.exec(trimmed)) !== null) {
      if (bm[1]) {
        const delPath = bm[1].trim().replace(/^\/+/, "");
        if (delPath) ops.push({ op: "delete", path: delPath });
        continue;
      }

      const kind = bm[2];
      const relPath = (bm[3] ?? "").trim().replace(/^\/+/, "");
      const body = bm[4] ?? "";
      if (!relPath) continue;

      // Require explicit <<<END>>> terminator for CREATE/REPLACE so truncated output is rejected cleanly
      if (!/<<<END>>>+$/.test(bm[0])) {
        throw new Error(`Truncated ${kind} block for ${relPath} (missing <<<END>>> terminator).`);
      }
      const cleanBody = body.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
      if (kind === "CREATE") {
        ops.push({ op: "create", path: relPath, content: cleanBody + "\n" });
      } else if (kind === "REPLACE") {
        const sepIdx = cleanBody.indexOf("<<<WITH>>>");
        if (sepIdx === -1) {
          throw new Error(`Malformed REPLACE block for ${relPath}: missing <<<WITH>>> separator.`);
        }
        const search = cleanBody.slice(0, sepIdx).replace(/\r?\n$/, "");
        const replace = cleanBody.slice(sepIdx + "<<<WITH>>>".length).replace(/^\r?\n/, "");
        ops.push({ op: "replace", path: relPath, search, replace });
      }
    }

    if (ops.length > 0) {
      return {
        summary: summaryMatch?.[1]?.trim() || "Applied live mutation.",
        spokenReply: spokenMatch?.[1]?.trim() || summaryMatch?.[1]?.trim() || "Done.",
        operations: ops,
      };
    }
  }

  // 1b. Explicit <<<NOOP>>> or clean SUMMARY:/SPOKEN: with zero attempted CREATE/REPLACE/DELETE blocks
  // lets Savant honor "never mind / don't do anything" or answer pure questions without fabricating dummy edits.
  {
    const summaryMatch = trimmed.match(/^SUMMARY:\s*(.+)$/m);
    const spokenMatch = trimmed.match(/^SPOKEN:\s*(.+)$/m);
    const hasNoopMarker = /<<<NOOP>>>/i.test(trimmed);
    const attemptedEditBlock = /<<<(?:CREATE|REPLACE|DELETE)\s+/i.test(trimmed);
    if ((hasNoopMarker || (summaryMatch && spokenMatch)) && !attemptedEditBlock) {
      return {
        summary: summaryMatch?.[1]?.trim() || "No file changes requested.",
        spokenReply: spokenMatch?.[1]?.trim() || summaryMatch?.[1]?.trim() || "No changes made.",
        operations: [],
      };
    }
  }

  // 2. JSON fallback (bare JSON, fenced JSON, or balanced JSON object)
  const candidates: string[] = [];
  if (trimmed) candidates.push(trimmed);

  // Extract fenced ```json ... ``` blocks
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = fenceRe.exec(rawText)) !== null) {
    if (m[1]?.trim()) candidates.push(m[1].trim());
  }

  // Extract balanced JSON objects from raw text (preferring the last complete object)
  const balanced = extractBalancedJsonObjects(rawText);
  for (let i = balanced.length - 1; i >= 0; i--) {
    candidates.push(balanced[i]);
  }

  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand);
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.operations)) {
        const ops: PatchOp[] = [];
        for (const rawOp of parsed.operations) {
          if (!rawOp || typeof rawOp !== "object") continue;
          const opType = String(rawOp.op ?? "").toLowerCase();
          const relPath = String(rawOp.path ?? "").trim().replace(/^\/+/, "");
          if (!relPath) continue;
          if (opType === "create" || opType === "write") {
            ops.push({ op: "create", path: relPath, content: String(rawOp.content ?? "") });
          } else if (opType === "replace" || opType === "edit") {
            ops.push({
              op: "replace",
              path: relPath,
              search: String(rawOp.search ?? ""),
              replace: String(rawOp.replace ?? ""),
            });
          } else if (opType === "delete" || opType === "remove") {
            ops.push({ op: "delete", path: relPath });
          }
        }
        return {
          summary: String(parsed.summary ?? "Applied live mutation."),
          spokenReply: String(parsed.spoken_reply ?? parsed.spokenReply ?? parsed.summary ?? "Done."),
          operations: ops,
        };
      }
    } catch {
      // Try next candidate
    }
  }

  throw new Error(
    `Could not parse a valid JSON mutation plan with an "operations" array. Raw tail: ${trimmed.slice(-260)}`
  );
}

/**
 * Merge a tiny surgical self-repair plan (e.g. a 5-line <<<REPLACE>>> fix) directly onto
 * an in-memory failed candidate plan from Attempt #1 so Savant never has to re-emit a 900-line
 * file from scratch just to fix a 1-line TypeScript or syntax catch!
 */
export function mergeSurgicalRepairPlan(
  originalPlan: ParsedMutationPlan,
  repairPlan: ParsedMutationPlan,
  rootDir?: string,
  allowedPrefix = "",
  policy?: PatchPolicy
): ParsedMutationPlan {
  // Drop any Attempt-1 ops targeting disallowed/typo'd paths so a corrected repair path never replays a broken path.
  const ops: PatchOp[] = originalPlan.operations
    .filter((o) => {
      if (!rootDir || (!policy && !allowedPrefix)) return true;
      try {
        assertSafePath(rootDir, allowedPrefix, o.path, policy);
        return true;
      } catch {
        return false;
      }
    })
    .map((o) => ({ ...o }));

  for (const rop of repairPlan.operations) {
    if (rop.op === "create") {
      // Full rewrite of this path supersedes prior staged ops for the same path
      for (let i = ops.length - 1; i >= 0; i--) {
        if (ops[i].path === rop.path) ops.splice(i, 1);
      }
      ops.push({ ...rop });
    } else if (rop.op === "delete") {
      for (let i = ops.length - 1; i >= 0; i--) {
        if (ops[i].path === rop.path) ops.splice(i, 1);
      }
      ops.push({ ...rop });
    } else if (rop.op === "replace") {
      // If originalPlan staged a brand-new `create` for this path in memory, patch it directly in memory!
      const createIdx = ops.findIndex((o) => o.op === "create" && o.path === rop.path);
      if (createIdx >= 0) {
        const target = ops[createIdx] as { op: "create"; path: string; content: string };
        const normSearch = rop.search.replace(/\r\n/g, "\n");
        const normContent = target.content.replace(/\r\n/g, "\n");
        const normReplace = rop.replace.replace(/\r\n/g, "\n");
        const idx = normContent.indexOf(normSearch);
        if (idx !== -1) {
          target.content =
            normContent.slice(0, idx) + normReplace + normContent.slice(idx + normSearch.length);
        } else {
          // Whitespace-tolerant fallback: match a unique trimmed line sequence so minor indentation drift never kills surgical self-repair
          const origLines = normContent.split("\n");
          const searchLines = normSearch.split("\n").map((l) => l.trim());
          const n = searchLines.length;
          const matchStarts: number[] = [];
          if (n > 0 && searchLines.some((l) => l.length > 0)) {
            for (let i = 0; i <= origLines.length - n; i++) {
              let matched = true;
              for (let j = 0; j < n; j++) {
                if (origLines[i + j].trim() !== searchLines[j]) {
                  matched = false;
                  break;
                }
              }
              if (matched) matchStarts.push(i);
            }
          }
          if (matchStarts.length === 1) {
            const start = matchStarts[0];
            target.content = [
              ...origLines.slice(0, start),
              normReplace,
              ...origLines.slice(start + n),
            ].join("\n");
          } else {
            const hint = formatClosestAnchorHint(normContent, normSearch, rop.path);
            throw new Error(
              `Surgical repair REPLACE anchor not found in in-memory candidate for "${rop.path}".${hint}`
            );
          }
        }
      } else {
        // Reconcile against any prior staged `replace` ops targeting the same disk file so a broken
        // or superseded Attempt-1 `replace` never replays ahead of the repaired `replace`!
        const priorReplaceIndices: number[] = [];
        for (let i = 0; i < ops.length; i++) {
          if (ops[i].op === "replace" && ops[i].path === rop.path) {
            priorReplaceIndices.push(i);
          }
        }
        if (priorReplaceIndices.length > 0 && rootDir) {
          const normRel = path.posix.normalize(rop.path.replace(/\\/g, "/"));
          const abs = path.resolve(rootDir, normRel);
          if (
            (abs.startsWith(path.resolve(rootDir) + path.sep) || abs === path.resolve(rootDir)) &&
            fs.existsSync(abs)
          ) {
            const diskText = fs.readFileSync(abs, "utf-8");
            let simulated = diskText;
            const dropIndices = new Set<number>();
            const validPrior: Array<{ idx: number; op: { op: "replace"; path: string; search: string; replace: string } }> = [];
            for (const idx of priorReplaceIndices) {
              const prevOp = ops[idx] as { op: "replace"; path: string; search: string; replace: string };
              try {
                simulated = applyReplaceText(simulated, prevOp.search, prevOp.replace, rop.path);
                validPrior.push({ idx, op: prevOp });
              } catch {
                dropIndices.add(idx);
              }
            }
            if (!doesReplaceMatchText(simulated, rop, rop.path) && doesReplaceMatchText(diskText, rop, rop.path)) {
              for (const { idx, op: prevOp } of validPrior) {
                try {
                  const afterSingle = applyReplaceText(diskText, prevOp.search, prevOp.replace, rop.path);
                  if (!doesReplaceMatchText(afterSingle, rop, rop.path)) {
                    dropIndices.add(idx);
                  }
                } catch {
                  dropIndices.add(idx);
                }
              }
            }
            if (dropIndices.size > 0) {
              for (let i = ops.length - 1; i >= 0; i--) {
                if (dropIndices.has(i)) ops.splice(i, 1);
              }
            }
          }
        }
        ops.push({ ...rop });
      }
    }
  }

  return {
    summary: repairPlan.summary || originalPlan.summary,
    spokenReply: originalPlan.spokenReply || repairPlan.spokenReply,
    operations: ops,
  };
}

function extractBalancedJsonObjects(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start >= 0) {
          out.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return out;
}

function assertSafePath(
  rootDir: string,
  allowedPrefix: string,
  relPath: string,
  policy?: PatchPolicy
): string {
  const normalized = path.posix.normalize(relPath.replace(/\\/g, "/"));
  if (normalized.startsWith("..") || path.isAbsolute(normalized)) {
    throw new Error(`Unsafe path outside repository root: ${relPath}`);
  }
  const parts = normalized.split("/");
  for (const seg of parts) {
    if (FORBIDDEN_SEGMENTS.has(seg)) {
      throw new Error(`Forbidden target path segment "${seg}" in ${relPath}`);
    }
  }
  if (policy?.manifest) {
    const perm = checkEditPermission(normalized, policy.manifest, policy.activeTier ?? "systems");
    if (!perm.allowed) {
      throw new Error(perm.reason ?? `Path "${relPath}" is not editable under tornus.json.`);
    }
  } else if (allowedPrefix && !normalized.startsWith(allowedPrefix)) {
    throw new Error(`Path "${relPath}" is outside editable Layer 2 prefix "${allowedPrefix}"`);
  }
  const abs = path.resolve(rootDir, normalized);
  const absRoot = path.resolve(rootDir);
  if (!abs.startsWith(absRoot + path.sep) && abs !== absRoot) {
    throw new Error(`Path escape rejected: ${relPath}`);
  }
  return abs;
}

function doesReplaceMatchText(
  original: string,
  op: { search: string; replace: string },
  relPath: string
): boolean {
  try {
    applyReplaceText(original, op.search, op.replace, relPath);
    return true;
  } catch {
    return false;
  }
}

function formatClosestAnchorHint(original: string, search: string, relPath: string): string {
  const origLines = original.replace(/\r\n/g, "\n").split("\n");
  const needleLines = search
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length >= 4)
    .slice(0, 6);
  if (needleLines.length === 0 || origLines.length === 0) return "";

  const winSpan = Math.min(20, Math.max(8, needleLines.length + 4));
  let bestScore = 0;
  let bestStart = 0;

  for (let i = 0; i < origLines.length; i++) {
    const lineTrim = origLines[i].trim();
    if (!lineTrim) continue;
    const endIdx = Math.min(origLines.length, i + winSpan);
    let score = 0;
    for (const needle of needleLines) {
      for (let k = i; k < endIdx; k++) {
        const candidate = origLines[k].trim();
        if (candidate === needle) {
          score += k === i ? 3 : 2;
          break;
        }
        if (needle.length >= 12 && candidate.includes(needle.slice(0, 12))) {
          score += 1;
          break;
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestStart = i;
    }
  }

  if (bestScore < 2) return "";
  const start = Math.max(0, bestStart - 2);
  const end = Math.min(origLines.length, bestStart + Math.min(20, winSpan + 4));
  const numbered = origLines
    .slice(start, end)
    .map((line, idx) => `${start + idx + 1}: ${line}`)
    .join("\n")
    .slice(0, 1350);
  return `\nActual lines on disk in ${relPath} (lines ${start + 1}-${end}):\n${numbered}`;
}

/**
 * Exact search/replace with whitespace-trimmed line-block fallback if Savant slightly shifted indentation.
 */
function applyReplaceText(original: string, search: string, replacement: string, relPath: string): string {
  if (!search) {
    throw new Error(`Empty "search" block for replace operation on ${relPath}`);
  }
  const exactIdx = original.indexOf(search);
  if (exactIdx !== -1) {
    return original.slice(0, exactIdx) + replacement + original.slice(exactIdx + search.length);
  }

  // Fallback: match by trimmed non-empty line sequence
  const origLines = original.split("\n");
  const searchLines = search.split("\n").map((l) => l.trim());
  const n = searchLines.length;
  for (let i = 0; i <= origLines.length - n; i++) {
    let matched = true;
    for (let j = 0; j < n; j++) {
      if (origLines[i + j].trim() !== searchLines[j]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return [...origLines.slice(0, i), replacement, ...origLines.slice(i + n)].join("\n");
    }
  }

  const hint = formatClosestAnchorHint(original, search, relPath);
  throw new Error(
    `Replace anchor not found in ${relPath}. First 120 chars of search: ${JSON.stringify(search.slice(0, 120))}${hint}`
  );
}

/** Cached TypeScript programs & disk SourceFiles per repo root for sub-second semantic verification. */
const tsProgramCache = new Map<string, ts.Program>();
const diskSourceCache = new Map<string, { mtimeMs: number; size: number; sf: ts.SourceFile }>();

/**
 * In-memory TypeScript semantic check over staged files (zero disk writes!).
 * Catches undefined variables (TS2304), bad Three.js/Tornus API properties (TS2339),
 * wrong argument types, and broken imports BEFORE anything reaches Vite HMR.
 */
/**
 * Render a concise numbered line window around a syntax/TS error line inside a staged in-memory file
 * so surgical self-repair can immediately see the exact offending line (e.g. a stray `)` or bad type)
 * without guessing from memory.
 */
export function formatLineContext(content: string, line1Based: number, radius = 5): string {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (!Number.isFinite(line1Based) || line1Based < 1 || lines.length === 0) return "";
  const idx = Math.min(lines.length - 1, Math.max(0, Math.floor(line1Based) - 1));
  const start = Math.max(0, idx - radius);
  const end = Math.min(lines.length - 1, idx + radius);
  const out: string[] = [];
  for (let i = start; i <= end; i++) {
    const marker = i === idx ? ">>>" : "   ";
    out.push(`${marker} ${String(i + 1).padStart(4, " ")} | ${lines[i]}`);
  }
  return `\nContext around line ${idx + 1}:\n${out.join("\n")}`;
}

/**
 * Generalizable static Canvas 2D self-blit detector:
 * Catches the subtle rendering bug where code obtains `const c2d = buf.getContext("2d")`,
 * erases `buf` via `c2d.clearRect(...)`, and immediately blits `buf` back onto itself
 * via `c2d.drawImage(buf, ...)` — which produces a blank viewport with zero TypeScript errors.
 */
export function detectCanvasSelfBlitErrors(relPath: string, content: string): string[] {
  const errors: string[] = [];
  const ctxToCanvas = new Map<string, string>();
  const ctxBindRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*([A-Za-z_$][\w$]*)\.getContext\(\s*["']2d["']/g;
  let m: RegExpExecArray | null;
  while ((m = ctxBindRe.exec(content)) !== null) {
    ctxToCanvas.set(m[1], m[2]);
  }
  for (const [ctxVar, canvasVar] of ctxToCanvas.entries()) {
    const selfBlitRe = new RegExp(
      `\\b${ctxVar}\\.clearRect\\([^;\\n]*\\)\\s*;?[\\s\\S]{0,160}?\\b${ctxVar}\\.drawImage\\(\\s*${canvasVar}\\b`,
      "g"
    );
    const hit = selfBlitRe.exec(content);
    if (hit) {
      const lineNum = content.slice(0, hit.index).split(/\r?\n/).length;
      const snippet = formatLineContext(content, lineNum, 4);
      errors.push(
        `Canvas self-blit bug in ${relPath}:${lineNum}: "${ctxVar}.clearRect(...)" erases "${canvasVar}" right before "${ctxVar}.drawImage(${canvasVar}, ...)" draws the erased buffer onto itself! Keep a separate static background canvas (e.g. bgCanvas) or re-paint the background instead.${snippet}`
      );
    }
  }
  return errors;
}

function runTypeScriptSemanticCheck(
  rootDir: string,
  staged: Map<string, string | null>
): string[] {
  const absRoot = path.resolve(rootDir);
  const tsconfigPath = path.join(absRoot, "tsconfig.json");
  if (!fs.existsSync(tsconfigPath)) return [];

  const stagedTsAbs = new Map<string, string | null>();
  const stagedAllAbs = new Map<string, string | null>();
  const virtualDirs = new Set<string>();
  const virtualChildDirs = new Map<string, Set<string>>();
  let hasNonDeletedTs = false;
  for (const [relPath, content] of staged.entries()) {
    const abs = path.resolve(absRoot, relPath);
    stagedAllAbs.set(abs, content);
    if (content !== null) {
      let curDir = path.dirname(abs);
      while (curDir.startsWith(absRoot) && !virtualDirs.has(curDir)) {
        virtualDirs.add(curDir);
        const parent = path.dirname(curDir);
        if (parent !== curDir && parent.startsWith(absRoot)) {
          let children = virtualChildDirs.get(parent);
          if (!children) {
            children = new Set<string>();
            virtualChildDirs.set(parent, children);
          }
          children.add(path.basename(curDir));
        }
        if (curDir === absRoot) break;
        curDir = parent;
      }
    }
    const ext = path.extname(relPath).toLowerCase();
    if (ext === ".ts" || ext === ".tsx") {
      stagedTsAbs.set(abs, content);
      if (content !== null) hasNonDeletedTs = true;
    }
  }
  if (!hasNonDeletedTs) return [];

  const cfgFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  if (cfgFile.error) return [];
  const parsed = ts.parseJsonConfigFileContent(cfgFile.config, ts.sys, absRoot);
  const options: ts.CompilerOptions = {
    ...parsed.options,
    noEmit: true,
    skipLibCheck: true,
  };

  const rootSet = new Set<string>(parsed.fileNames.map((f) => path.resolve(f)));
  for (const [abs, content] of stagedTsAbs.entries()) {
    if (content === null) rootSet.delete(abs);
    else rootSet.add(abs);
  }
  const rootNames = Array.from(rootSet);

  const baseHost = ts.createCompilerHost(options);
  const host: ts.CompilerHost = {
    ...baseHost,
    getCurrentDirectory(): string {
      return absRoot;
    },
    fileExists(fileName: string): boolean {
      const abs = path.resolve(fileName);
      if (stagedAllAbs.has(abs)) return stagedAllAbs.get(abs) !== null;
      return baseHost.fileExists(fileName);
    },
    directoryExists(dirName: string): boolean {
      const abs = path.resolve(dirName);
      if (virtualDirs.has(abs)) return true;
      return baseHost.directoryExists ? baseHost.directoryExists(dirName) : fs.existsSync(abs);
    },
    getDirectories(dirPath: string): string[] {
      const abs = path.resolve(dirPath);
      const out = new Set<string>(
        baseHost.getDirectories && fs.existsSync(abs) ? baseHost.getDirectories(dirPath) : []
      );
      const extra = virtualChildDirs.get(abs);
      if (extra) {
        for (const child of extra) out.add(child);
      }
      return Array.from(out);
    },
    realpath(fileName: string): string {
      const abs = path.resolve(fileName);
      if (stagedAllAbs.has(abs) || virtualDirs.has(abs)) return abs;
      return baseHost.realpath ? baseHost.realpath(fileName) : abs;
    },
    readFile(fileName: string): string | undefined {
      const abs = path.resolve(fileName);
      if (stagedAllAbs.has(abs)) {
        const c = stagedAllAbs.get(abs);
        return c === null ? undefined : c;
      }
      return baseHost.readFile(fileName);
    },
    getSourceFile(fileName: string, languageVersionOrOptions: ts.ScriptTarget | ts.CreateSourceFileOptions): ts.SourceFile | undefined {
      const abs = path.resolve(fileName);
      if (stagedAllAbs.has(abs)) {
        const c = stagedAllAbs.get(abs);
        if (c === null || c === undefined) return undefined;
        return ts.createSourceFile(fileName, c, languageVersionOrOptions, true);
      }
      try {
        const stat = fs.statSync(abs);
        const cached = diskSourceCache.get(abs);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          return cached.sf;
        }
        const sf = baseHost.getSourceFile(fileName, languageVersionOrOptions);
        if (sf) {
          diskSourceCache.set(abs, { mtimeMs: stat.mtimeMs, size: stat.size, sf });
        }
        return sf;
      } catch {
        return baseHost.getSourceFile(fileName, languageVersionOrOptions);
      }
    },
  };

  // Avoid reusing oldProgram when new virtual subdirectories are staged so module resolution stays fresh
  const hasNewVirtualDir = Array.from(virtualDirs).some((d) => !fs.existsSync(d));
  const oldProgram = hasNewVirtualDir ? undefined : tsProgramCache.get(absRoot);
  const program = ts.createProgram(rootNames, options, host, oldProgram);

  const errors: string[] = [];
  for (const [abs, content] of stagedTsAbs.entries()) {
    if (content === null) continue;
    const sf = program.getSourceFile(abs);
    if (!sf) continue;
    const diags = ts.getPreEmitDiagnostics(program, sf);
    for (const d of diags) {
      if (d.category !== ts.DiagnosticCategory.Error) continue;
      const rel = path.relative(absRoot, abs).split(path.sep).join("/");
      const msg = ts.flattenDiagnosticMessageText(d.messageText, " ");
      if (d.file && d.start !== undefined) {
        const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
        const snippet = errors.length < 4 ? formatLineContext(content, line + 1, 3) : "";
        errors.push(`TypeScript error in ${rel}:${line + 1}:${character + 1} (TS${d.code}): ${msg}${snippet}`);
      } else {
        errors.push(`TypeScript error in ${rel} (TS${d.code}): ${msg}`);
      }
      if (errors.length >= 12) return errors;
    }
  }
  if (errors.length === 0 && !hasNewVirtualDir) {
    tsProgramCache.set(absRoot, program);
  }
  return errors;
}

/**
 * Pre-commit compile check via esbuild (<15ms) + relative import existence check +
 * cached in-memory TypeScript semantic type-checker (when tsconfig.json exists).
 * Guarantees broken syntax, undefined symbols, or bad API calls NEVER touch disk or crash Vite HMR.
 */
async function validateStagedFiles(
  rootDir: string,
  staged: Map<string, string | null>
): Promise<string[]> {
  const errors: string[] = [];
  let hasSyntaxError = false;

  for (const [relPath, content] of staged.entries()) {
    if (content === null) continue;
    const ext = path.extname(relPath).toLowerCase();
    const loaderMap: Record<string, esbuild.Loader> = {
      ".ts": "ts",
      ".tsx": "tsx",
      ".js": "js",
      ".jsx": "jsx",
      ".mjs": "js",
      ".css": "css",
      ".json": "json",
    };
    const loader = loaderMap[ext];
    if (!loader) continue;

    try {
      await esbuild.transform(content, {
        loader,
        sourcefile: relPath,
        target: "es2022",
      });
    } catch (err) {
      hasSyntaxError = true;
      const msg = err instanceof Error ? err.message : String(err);
      const lineMatch = msg.match(/:(\d+):\d+:/);
      const lineNum = lineMatch ? Number(lineMatch[1]) : 0;
      const snippet = lineNum > 0 ? formatLineContext(content, lineNum, 5) : "";
      errors.push(`Syntax/compile error in ${relPath}: ${msg}${snippet}`);
      continue;
    }

    // Verify relative ES imports resolve either in staged map or on disk
    if (loader === "ts" || loader === "tsx" || loader === "js" || loader === "jsx") {
      // Static Canvas 2D self-blit guard (catches clearing a buffer and blitting it onto itself!)
      errors.push(...detectCanvasSelfBlitErrors(relPath, content));

      const importRe = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;
      let im: RegExpExecArray | null;
      while ((im = importRe.exec(content)) !== null) {
        const spec = im[1].split(/[?#]/)[0];
        if (!spec) continue;
        const baseDir = path.posix.dirname(relPath);
        const resolved = path.posix.normalize(path.posix.join(baseDir, spec));
        const extTrimmed = resolved.replace(/\.(?:js|jsx|mjs)$/, "");
        const tryPaths = [
          resolved,
          `${resolved}.ts`,
          `${resolved}.tsx`,
          `${resolved}.js`,
          `${resolved}.jsx`,
          `${resolved}/index.ts`,
          `${resolved}/index.tsx`,
          `${resolved}/index.js`,
          `${resolved}/index.jsx`,
          ...(extTrimmed !== resolved ? [`${extTrimmed}.ts`, `${extTrimmed}.tsx`] : []),
        ];
        const exists = tryPaths.some((candidate) => {
          if (staged.has(candidate)) return staged.get(candidate) !== null;
          return fs.existsSync(path.resolve(rootDir, candidate));
        });
        if (!exists) {
          errors.push(`Unresolved relative import "${im[1]}" in ${relPath}`);
        }
      }
    }
  }

  // Run full TS semantic check whenever syntax parsed cleanly so Savant gets import + TS diagnostics together in 1 repair turn!
  if (!hasSyntaxError) {
    errors.push(...runTypeScriptSemanticCheck(rootDir, staged));
  }

  return errors;
}

/**
 * Stage, validate via esbuild, and atomically apply a mutation plan to disk.
 * Never leaves half-applied files if any validation check fails.
 */
export async function applyMutationPlan(
  rootDir: string,
  allowedPrefix: string,
  plan: ParsedMutationPlan,
  policy?: PatchPolicy
): Promise<AppliedPatchResult> {
  if (plan.operations.length === 0) {
    return {
      summary: plan.summary,
      spokenReply: plan.spokenReply,
      filesChanged: [],
      backups: [],
      diffs: [],
    };
  }

  const staged = new Map<string, string | null>();
  const backupsMap = new Map<string, FileBackup>();
  const diffs: Array<{ path: string; op: string; preview: string }> = [];

  for (const op of plan.operations) {
    const abs = assertSafePath(rootDir, allowedPrefix, op.path, policy);
    const rel = path.relative(rootDir, abs).split(path.sep).join("/");

    if (!backupsMap.has(rel)) {
      const existed = fs.existsSync(abs);
      backupsMap.set(rel, {
        relPath: rel,
        existed,
        previousContent: existed ? fs.readFileSync(abs, "utf-8") : null,
      });
    }

    const currentContent = staged.has(rel)
      ? staged.get(rel)
      : backupsMap.get(rel)!.previousContent;

    if (op.op === "create") {
      staged.set(rel, op.content);
      diffs.push({
        path: rel,
        op: backupsMap.get(rel)!.existed ? "overwrite" : "create",
        preview: `+ ${op.content.split("\n").length} lines (${op.content.length} chars)`,
      });
    } else if (op.op === "replace") {
      if (currentContent === null || currentContent === undefined) {
        throw new Error(`Cannot replace in non-existent file: ${rel}`);
      }
      const next = applyReplaceText(currentContent, op.search, op.replace, rel);
      staged.set(rel, next);
      diffs.push({
        path: rel,
        op: "replace",
        preview: `- ${op.search.split("\n").length}L -> + ${op.replace.split("\n").length}L`,
      });
    } else if (op.op === "delete") {
      staged.set(rel, null);
      diffs.push({
        path: rel,
        op: "delete",
        preview: `deleted`,
      });
    }
  }

  // Hard pre-commit compile & import check
  const validationErrors = await validateStagedFiles(rootDir, staged);
  if (validationErrors.length > 0) {
    throw new Error(`Pre-commit validation failed:\n${validationErrors.join("\n")}`);
  }

  // Commit atomically to disk
  const filesChanged: string[] = [];
  for (const [rel, content] of staged.entries()) {
    const abs = path.resolve(rootDir, rel);
    if (content === null) {
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
    } else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf-8");
    }
    filesChanged.push(rel);
  }

  return {
    summary: plan.summary,
    spokenReply: plan.spokenReply,
    filesChanged,
    backups: Array.from(backupsMap.values()),
    diffs,
  };
}

/** Restore exact disk state from a previous AppliedPatchResult backup. */
export function revertBackups(rootDir: string, backups: FileBackup[]): string[] {
  const reverted: string[] = [];
  for (const b of backups) {
    const abs = path.resolve(rootDir, b.relPath);
    if (b.existed && b.previousContent !== null) {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, b.previousContent, "utf-8");
    } else if (!b.existed && fs.existsSync(abs)) {
      fs.unlinkSync(abs);
    }
    reverted.push(b.relPath);
  }
  return reverted;
}
