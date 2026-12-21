import path from "node:path";
import { defineConfig } from "vite";
import { tornusVitePlugin } from "./engine/vitePlugin";

const repoRoot = path.resolve(__dirname);

export default defineConfig({
  root: path.join(repoRoot, "world"),
  resolve: {
    alias: [
      {
        find: /^three$/,
        replacement: path.join(repoRoot, "node_modules/three/build/three.webgpu.js"),
      },
    ],
  },
  server: {
    port: 5173,
    strictPort: false,
    fs: {
      allow: [repoRoot],
    },
  },
  plugins: [
    tornusVitePlugin({
      mode: "world",
      repoRoot,
    }),
  ],
});
