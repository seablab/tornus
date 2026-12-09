import { getOrCreateCore } from "./runtime/core";
import type { WorldModule } from "./runtime/types";

type ModuleExport = { default?: WorldModule } & Record<string, unknown>;

const canvas = document.getElementById("world-canvas") as HTMLCanvasElement;
const core = getOrCreateCore(canvas);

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

const initialModules = import.meta.glob<ModuleExport>("./modules/*.ts", { eager: true });

declare global {
  interface Window {
    __TORNUS_MODULE_REFS__?: Map<string, WorldModule>;
  }
}

const prevRefs = (window.__TORNUS_MODULE_REFS__ ??= new Map<string, WorldModule>());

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

  // Remove any modules whose files were deleted or undone
  for (const existingId of core.getMountedModules()) {
    if (!incomingIds.has(existingId)) {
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
}

// Mount initial world modules (runs on initial boot and on glob-level HMR updates when new files are created/deleted)
void syncModules(initialModules, Boolean(import.meta.hot?.data?.booted));

if (import.meta.hot) {
  import.meta.hot.data.booted = true;
  import.meta.hot.accept();
}
