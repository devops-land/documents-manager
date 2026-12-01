import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const root = path.dirname(fileURLToPath(import.meta.url));

const isolationHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "credentialless",
};

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, headers: isolationHeaders },
  preview: { headers: isolationHeaders },
  worker: { format: "es" },
  // PP-OCR needs the WebGPU build, but the default bundle copies the ~26 MiB asyncify WASM
  // into dist/ (over Cloudflare Pages' 25 MiB limit). Point only this entry at the extern-wasm
  // build; the worker loads asyncify from jsDelivr. Leave transformers.js' nested ORT alone.
  resolve: {
    alias: {
      "onnxruntime-web/webgpu": path.resolve(root, "node_modules/onnxruntime-web/dist/ort.webgpu.min.mjs"),
    },
  },
  optimizeDeps: { exclude: ["onnxruntime-web", "@mlc-ai/web-llm"] },
  build: { target: "es2022", chunkSizeWarningLimit: 8000 },
});
