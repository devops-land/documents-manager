import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const isolationHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

/** Bundled weights live under /models/. Vite's SPA fallback would otherwise return index.html
 *  (200 + HTML) for optional files transformers.js probes — which then fails with
 *  `Unexpected token '<', "<!doctype "... is not valid JSON`.
 *  Run BEFORE Vite's static/SPA middleware: real files pass through; missing ones 404. */
function modelsMust404(): Plugin {
  const guard = (rootDir: string) => (req: { url?: string }, res: { statusCode: number; setHeader: (k: string, v: string) => void; end: (s: string) => void }, next: () => void) => {
    const urlPath = decodeURIComponent((req.url || "").split("?")[0] || "");
    if (!urlPath.startsWith("/models/")) return next();
    const filePath = join(rootDir, urlPath.slice(1));
    try {
      if (existsSync(filePath) && statSync(filePath).isFile()) return next();
    } catch { /* 404 below */ }
    res.statusCode = 404;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end("Not found");
  };
  return {
    name: "models-must-404",
    configureServer(server) {
      server.middlewares.use(guard(join(server.config.root, "public")));
    },
    configurePreviewServer(server) {
      server.middlewares.use(guard(join(server.config.root, server.config.build.outDir)));
    },
  };
}

export default defineConfig({
  plugins: [react(), modelsMust404()],
  server: { port: 5173, headers: isolationHeaders },
  preview: { headers: isolationHeaders },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["onnxruntime-web", "@mlc-ai/web-llm"] },
  build: { target: "es2022", chunkSizeWarningLimit: 8000 },
});
