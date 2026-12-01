#!/usr/bin/env node
/**
 * Download default models that ship with the static build into public/models/.
 * Run before `npm run build` / `npm run preview` (also wired as `npm run models:fetch` / prebuild).
 *
 * Bundled (not committed to git):
 *   - PP-OCRv6 tiny                         ≈ 12 MB   Apache-2.0
 *   - Granite Embedding 311M Multilingual R2 ≈ 298 MB  Apache-2.0 (IBM)
 *   - Qwen2.5 1.5B Instruct q4f16_1-MLC + wasm  ≈ 880 MB  Apache-2.0
 *
 * Other models still download on first use.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const modelsRoot = join(root, "public", "models");

const QWEN_ID = "Qwen2.5-1.5B-Instruct-q4f16_1-MLC";
const QWEN_WASM = "Qwen2-1.5B-Instruct-q4f16_1_cs1k-webgpu.wasm";
const GRANITE_HF = "onnx-community/granite-embedding-311m-multilingual-r2-ONNX";

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function sha256File(path) {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function fetchTo(path, url, sha256 = null) {
  if (await exists(path)) {
    if (!sha256 || (await sha256File(path)) === sha256) {
      console.log(`✓ ${path.slice(modelsRoot.length + 1)} (cached)`);
      return;
    }
    console.log(`↻ ${path.slice(modelsRoot.length + 1)} (checksum mismatch, re-fetching)`);
  } else {
    console.log(`↓ ${path.slice(modelsRoot.length + 1)}`);
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (sha256) {
    const got = createHash("sha256").update(buf).digest("hex");
    if (got !== sha256) throw new Error(`${path}: sha256 mismatch\n  expected ${sha256}\n  got      ${got}`);
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, buf);
  console.log(`  saved ${buf.length.toLocaleString()} bytes`);
}

async function hfTree(repo) {
  const url = `https://huggingface.co/api/models/${repo}/tree/main?recursive=true`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HF tree ${repo}: HTTP ${res.status}`);
  return (await res.json()).filter((f) => f.type === "file");
}

async function fetchHfFiles(repo, destRoot, { include, exclude } = {}) {
  const files = await hfTree(repo);
  for (const f of files) {
    if (exclude && exclude.test(f.path)) continue;
    if (include && !include.test(f.path)) continue;
    const url = `https://huggingface.co/${repo}/resolve/main/${f.path}`;
    await fetchTo(join(destRoot, f.path), url);
  }
}

/* ---------- PP-OCRv6 tiny ---------- */
console.log("\n== PP-OCRv6 tiny ==");
const ocrDir = join(modelsRoot, "ppocr-v6t");
await fetchTo(
  join(ocrDir, "det.onnx"),
  "https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_det_onnx/resolve/2ba1506c0380b8f0b03dd142459aac66d4421f6c/inference.onnx",
  "193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8",
);
await fetchTo(
  join(ocrDir, "rec.onnx"),
  "https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_rec_onnx/resolve/2612ab37152ae0a677521bae4e1e3d4fb4cf7c30/inference.onnx",
  "9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6",
);
await fetchTo(
  join(ocrDir, "inference.yml"),
  "https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_rec_onnx/resolve/2612ab37152ae0a677521bae4e1e3d4fb4cf7c30/inference.yml",
);

/* ---------- IBM Granite Embedding 311M (quantized / q8) ---------- */
console.log("\n== Granite Embedding 311M Multilingual R2 (q8) ==");
const graniteDir = join(modelsRoot, "hf", GRANITE_HF, "resolve", "main");
await fetchHfFiles(GRANITE_HF, graniteDir, {
  // Skip full-precision / alternate quant files; keep configs + tokenizer + quantized ONNX (~298 MB).
  exclude: /^onnx\/model(?!_quantized\b)/,
});

/* ---------- Qwen2.5 1.5B WebLLM + wasm ---------- */
console.log("\n== Qwen2.5 1.5B (WebLLM q4f16_1) ==");
const qwenDir = join(modelsRoot, "llm", QWEN_ID, "resolve", "main");
await fetchHfFiles(`mlc-ai/${QWEN_ID}`, qwenDir, {
  exclude: /^(\.gitattributes|README\.md)$/,
});
await fetchTo(
  join(modelsRoot, "llm", "libs", QWEN_WASM),
  `https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/main/web-llm-models/v0_2_87/base/${QWEN_WASM}`,
);

console.log(`\nBundled models ready under public/models/`);
console.log(`  OCR tiny, Granite Embedding 311M q8, ${QWEN_ID} + wasm`);
