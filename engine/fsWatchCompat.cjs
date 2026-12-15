"use strict";

// macOS + Node 22+/24+ compatibility shim for wrapped dev servers:
// Legacy fsevents@2.3.x bindings loaded by chokidar v3 (Vite 4/5, Webpack, etc.)
// can silently emit zero filesystem events under Node 24, leaving the dev server's
// in-memory module graph permanently stale. Failing the optional `fsevents` load
// lets chokidar fall back cleanly to Node's native `fs.watch` for reliable HMR.
const Module = require("node:module");
const origLoad = Module._load;

Module._load = function tornusFsWatchCompatLoad(request, parent, isMain) {
  if (
    request === "fsevents" ||
    (typeof request === "string" &&
      (request.endsWith("/fsevents") || request.endsWith("\\fsevents")))
  ) {
    const err = new Error(
      "Cannot find module 'fsevents' (disabled by Tornus macOS/Node watch compatibility shim)"
    );
    err.code = "MODULE_NOT_FOUND";
    throw err;
  }
  return origLoad.apply(this, arguments);
};
