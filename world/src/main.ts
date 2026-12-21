import { getOrCreateCore } from "./runtime/core";
import { goldeneyeDamScenarioModule } from "./runtime/scenarios/goldeneyeDam";
import type { WorldModule } from "./runtime/types";

type ModuleExport = { default?: WorldModule } & Record<string, unknown>;

const canvas = document.getElementById("world-canvas") as HTMLCanvasElement;
const core = getOrCreateCore(canvas);

let activeScenarioId: string | null = null;

function extractWorldModule(path: string, mod: ModuleExport): WorldModule | null {
  if (mod.default && typeof mod.default.mount === "function") {
    return mod.default;
  }
  for (const val of Object.values(mod)) {
    if (val && typeof val === "object" && typeof (val as WorldModule).mount === "function") {
      return val as WorldModule;
    }
  }
  console.warn(`[Tornus] Module ${path} does not export a WorldModule with mount().`);
  return null;
}

function moduleIdFromPath(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.(ts|tsx|js|jsx)$/, "");
}

declare global {
  interface Window {
    __TORNUS_MODULE_REFS__?: Map<string, WorldModule>;
    __TORNUS_LOAD_SCENARIO__?: (name: "courtyard" | "dam") => Promise<void>;
    __TORNUS_PREBUNDLED_MODULES__?: Record<string, ModuleExport>;
  }
}

const globbedModules = import.meta.glob<ModuleExport>("./modules/*.ts", { eager: true });
const initialModules: Record<string, ModuleExport> =
  window.__TORNUS_PREBUNDLED_MODULES__ ?? globbedModules;

const prevRefs = (window.__TORNUS_MODULE_REFS__ ??= new Map<string, WorldModule>());

async function loadBuiltInScenario(name: "courtyard" | "dam"): Promise<void> {
  if (core.graphics.isReferenceMode()) {
    await core.graphics.setReferenceMode(false);
  }
  if (name === "dam") {
    if (activeScenarioId === "goldeneyeDam" && core.getMountedModules().includes("goldeneyeDam")) return;
    activeScenarioId = "goldeneyeDam";
    await core.mountOrSwap("goldeneyeDam", goldeneyeDamScenarioModule, false);
  } else {
    if (activeScenarioId) {
      const id = activeScenarioId;
      activeScenarioId = null;
      core.unmount(id);
    }
  }
  updateScenarioButton();
}

window.__TORNUS_LOAD_SCENARIO__ = loadBuiltInScenario;

function updateScenarioButton(): void {
  const btn = document.getElementById("tornus-scenario-switch-btn");
  if (btn) {
    btn.textContent =
      activeScenarioId === "goldeneyeDam" ? "Scenario: Return to Courtyard" : "Scenario: GoldenEye Dam";
  }
}

function ensureScenarioSwitchControl(): void {
  const tray = document.getElementById("world-controls-tray");
  if (!tray) return;

  if (!document.getElementById("tornus-reference-render-wrap")) {
    const refWrap = document.createElement("div");
    refWrap.id = "tornus-reference-render-wrap";
    refWrap.className = "tornus-world-control";
    const refBtn = document.createElement("button");
    refBtn.id = "tornus-reference-render-btn";
    refBtn.title = "Switch on the fly between Real-Time WebGPU and 256 spp WebGPU Path-Traced Reference (Alt+R)";
    refBtn.textContent = "Renderer: Real-Time WebGPU";
    refBtn.addEventListener("click", () => {
      void core.graphics.toggleReferenceMode({ maxSamples: 256 });
    });
    core.graphics.onReferenceStatusChange((st) => {
      if (!st.active) {
        refBtn.textContent = "Renderer: Real-Time WebGPU";
        refBtn.style.background = "";
        refBtn.style.borderColor = "";
        return;
      }
      refBtn.style.background = "rgba(245, 158, 11, 0.28)";
      refBtn.style.borderColor = "rgba(245, 158, 11, 0.65)";
      if (st.stage === "preparing" || st.stage === "compiling") {
        refBtn.textContent = `Reference: ${st.stage === "compiling" ? "Compiling WGSL…" : "Building BVH…"}`;
      } else if (st.stage === "complete") {
        refBtn.textContent = `Reference: ${st.samples} spp ✓ (Real-Time)`;
      } else {
        refBtn.textContent = `Reference: ${st.samples}/${st.maxSamples} spp`;
      }
    });
    window.addEventListener("keydown", (e) => {
      if (e.altKey && e.code === "KeyR") {
        e.preventDefault();
        void core.graphics.toggleReferenceMode({ maxSamples: 256 });
      }
    });
    refWrap.appendChild(refBtn);
    tray.prepend(refWrap);
  }

  if (document.getElementById("tornus-scenario-switch-wrap")) return;
  const wrap = document.createElement("div");
  wrap.id = "tornus-scenario-switch-wrap";
  wrap.className = "tornus-world-control";
  const btn = document.createElement("button");
  btn.id = "tornus-scenario-switch-btn";
  btn.addEventListener("click", () => {
    void core.audio.unlock();
    void loadBuiltInScenario(activeScenarioId === "goldeneyeDam" ? "courtyard" : "dam");
  });
  wrap.appendChild(btn);
  tray.prepend(wrap);
  updateScenarioButton();
}

async function syncModules(entries: Record<string, ModuleExport>, isHotSwap: boolean): Promise<void> {
  const incomingIds = new Set<string>();
  const resolved: Array<{ id: string; mod: WorldModule }> = [];

  for (const [path, exp] of Object.entries(entries)) {
    const id = moduleIdFromPath(path);
    const wm = extractWorldModule(path, exp);
    if (wm) {
      incomingIds.add(id);
      resolved.push({ id, mod: wm });
    }
  }

  // Remove any modules whose files were deleted or undone (preserving active built-in scenario)
  for (const existingId of core.getMountedModules()) {
    if (!incomingIds.has(existingId) && existingId !== activeScenarioId) {
      core.unmount(existingId);
      prevRefs.delete(existingId);
    }
  }

  resolved.sort((a, b) => (a.mod.order ?? 50) - (b.mod.order ?? 50));
  for (const { id, mod } of resolved) {
    // Only mount or hot-swap modules whose ES module instance actually changed
    if (prevRefs.get(id) === mod && core.getMountedModules().includes(id)) {
      continue;
    }
    prevRefs.set(id, mod);
    await core.mountOrSwap(id, mod, isHotSwap);
  }

  ensureScenarioSwitchControl();
  const params = new URLSearchParams(window.location.search);
  const requested = (
    params.get("scenario") ??
    params.get("scene") ??
    window.__TORNUS_DEFAULT_SCENARIO__ ??
    ""
  ).toLowerCase();
  if (!isHotSwap && (requested === "dam" || requested === "goldeneye")) {
    await loadBuiltInScenario("dam");
  }
}

export async function bootWorld(customEntries?: Record<string, ModuleExport>): Promise<void> {
  const entries = customEntries ?? window.__TORNUS_PREBUNDLED_MODULES__ ?? initialModules;
  await syncModules(entries, Boolean(import.meta.hot?.data?.booted));
}

// Mount initial world modules (runs on initial boot and on glob-level HMR updates when new files are created/deleted)
if (!window.__TORNUS_DEFER_BOOT__) {
  void bootWorld();
}

if (import.meta.hot) {
  import.meta.hot.data.booted = true;
  import.meta.hot.accept();
}
