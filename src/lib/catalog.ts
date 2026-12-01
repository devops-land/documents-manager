/* Model catalogs: OCR engines, metadata (WebLLM) models and search (embedding) models.
   Most models download from a configurable base URL (default: Hugging Face / the official MLC builds) and are
   cached on the device. The default OCR engine (PP-OCRv6 tiny) is also shipped under public/models/ and served
   with the app build — see scripts/fetch-bundled-models.mjs. Sizes are approximate download sizes. */

export type OcrKey = "ppocr-v6t" | "ppocr-v6m" | "paddleocr-vl";

/** Stable same-origin paths for models that ship with the static build (under public/models/). */
export interface BundledOnnxFiles {
  det: string;
  rec: string;
  yml: string;
}

export interface OcrEngine {
  key: OcrKey;
  name: string;
  emoji: string;
  kind: "onnx" | "vl";
  approx: string;
  bytes: number;
  badge?: string;
  laptopOnly?: boolean;
  note: string;
  /** When set, these same-origin URLs are preferred over Hugging Face (part of the app build). */
  bundled?: BundledOnnxFiles;
  /** Hugging Face repos + pinned revisions (det = text detector, rec = text recogniser). */
  det?: { repo: string; rev: string; sha256: string };
  rec?: { repo: string; rev: string; sha256: string; dictSize: number };
  /** DBPostProcess values from the detector's inference.yml. */
  db?: { thresh: number; boxThresh: number; unclip: number; maxCandidates: number };
  vl?: { repo: string; rev: string; maxTokens: number };
}

export const DEFAULT_OCR: OcrKey = "ppocr-v6t";

export const OCR_ENGINES: OcrEngine[] = [
  {
    key: "ppocr-v6t", name: "PP-OCRv6 tiny", emoji: "🪶", kind: "onnx", approx: "≈ 12 MB", bytes: 12_200_000, badge: "⭐ Default · bundled",
    note: "Smallest PaddleOCR model (49 languages incl. German and English; no Arabic, no Japanese). Fastest and lightest. Shipped with the app under /models/ppocr-v6t/.",
    bundled: { det: "/models/ppocr-v6t/det.onnx", rec: "/models/ppocr-v6t/rec.onnx", yml: "/models/ppocr-v6t/inference.yml" },
    det: { repo: "PaddlePaddle/PP-OCRv6_tiny_det_onnx", rev: "2ba1506c0380b8f0b03dd142459aac66d4421f6c", sha256: "193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8" },
    rec: { repo: "PaddlePaddle/PP-OCRv6_tiny_rec_onnx", rev: "2612ab37152ae0a677521bae4e1e3d4fb4cf7c30", sha256: "9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6", dictSize: 6904 },
    db: { thresh: 0.2, boxThresh: 0.4, unclip: 1.4, maxCandidates: 3000 },
  },
  {
    key: "ppocr-v6m", name: "PP-OCRv6 medium", emoji: "⚡", kind: "onnx", approx: "≈ 107 MB", bytes: 106_600_000,
    note: "PaddleOCR detector + reader for German, English and other Latin-script text (no Arabic). More accurate, slower.",
    det: { repo: "PaddlePaddle/PP-OCRv6_medium_det_onnx", rev: "61323801669c338b7891481ec7bac61ce31b576a", sha256: "eb13b44b25bb36f89528b68720af8a61d9cf381176107f465db1757b65d086e1" },
    rec: { repo: "PaddlePaddle/PP-OCRv6_medium_rec_onnx", rev: "50c7eacafc52fa7bcf4194e8cd08e46f8558504b", sha256: "9c09abf0957f7968c7586464b7397b84ad2387a0497a351af40e9acc71b673ba", dictSize: 18708 },
    db: { thresh: 0.2, boxThresh: 0.45, unclip: 1.4, maxCandidates: 3000 },
  },
  {
    key: "paddleocr-vl", name: "PaddleOCR-VL 1.6", emoji: "🧠", kind: "vl", approx: "≈ 1.9 GB", bytes: 2_038_286_862, badge: "💻 Desktop only", laptopOnly: true,
    note: "Vision-language OCR for 100+ languages incl. Arabic. Needs WebGPU with shader-f16. Big download, desktop only. If it fails, PP-OCRv6 tiny reads the rest.",
    vl: { repo: "glebkudr/PaddleOCR-VL-1.6-WebGPU", rev: "5219606297d00bbd23b2ec193271af0c0b427dfc", maxTokens: 512 },
  },
];

export const OCR_BY_KEY = Object.fromEntries(OCR_ENGINES.map((m) => [m.key, m])) as Record<OcrKey, OcrEngine>;

export interface LlmModel {
  key: string;
  name: string;
  emoji: string;
  /** WebLLM prebuilt model_id (q4f16_1); `f32` is the fallback for GPUs without shader-f16. */
  id: string;
  f32?: string;
  approx: string;
  bytes: number;
  ram: string;
  badge?: string;
  phoneRisk?: boolean;
  desktopOnly?: boolean;
  note: string;
  /** When true, weights + wasm ship under public/models/llm/ (see scripts/fetch-bundled-models.mjs). */
  bundled?: boolean;
}

export const DEFAULT_LLM = "qwen25-1.5b";
/** After a crash while generating, the app switches every metadata field to this model. */
export const SAFE_LLM = "qwen25-0.5b";

export const LLM_MODELS: LlmModel[] = [
  { key: "qwen25-0.5b", name: "Qwen2.5 0.5B", emoji: "🌱", id: "Qwen2.5-0.5B-Instruct-q4f16_1-MLC", f32: "Qwen2.5-0.5B-Instruct-q4f32_1-MLC", approx: "≈ 295 MB", bytes: 295_433_659, ram: "4 GB RAM is enough", note: "Smallest and fastest. The safe choice on phones." },
  { key: "qwen35-0.8b", name: "Qwen3.5 0.8B", emoji: "🆕", id: "Qwen3.5-0.8B-q4f16_1-MLC", f32: "Qwen3.5-0.8B-q4f32_1-MLC", approx: "≈ 454 MB", bytes: 454_367_158, ram: "4–6 GB RAM", note: "Newest small Qwen, multilingual. Small download." },
  { key: "qwen25-1.5b", name: "Qwen2.5 1.5B", emoji: "✨", id: "Qwen2.5-1.5B-Instruct-q4f16_1-MLC", f32: "Qwen2.5-1.5B-Instruct-q4f32_1-MLC", approx: "≈ 887 MB", bytes: 886_511_609, ram: "6 GB RAM recommended", badge: "⭐ Default · bundled", note: "A good everyday choice. Shipped with the app under /models/llm/ (q4f16; q4f32 still downloads if the GPU needs it).", bundled: true },
];

export const LLM_BY_KEY = Object.fromEntries(LLM_MODELS.map((m) => [m.key, m])) as Record<string, LlmModel>;

export interface SearchModel {
  key: string;
  name: string;
  emoji: string;
  hf: string;
  dtype: "q4" | "q8" | "fp32";
  dim: number;
  /** transformers.js feature-extraction pooling (Granite uses CLS). */
  pooling: "mean" | "cls";
  prefixQuery: string;
  prefixPassage: string;
  approx: string;
  bytes: number;
  badge?: string;
  note: string;
  /** Similarity score that counts as a match (model-specific). */
  floor: number;
  /** When true, weights ship under public/models/hf/<hf>/ (same-origin mirror). */
  bundled?: boolean;
}

export const DEFAULT_SEARCH = "granite-311m";

export const SEARCH_MODELS: SearchModel[] = [
  {
    key: "granite-311m", name: "Granite Embedding 311M", emoji: "🪨",
    hf: "onnx-community/granite-embedding-311m-multilingual-r2-ONNX", dtype: "q8", dim: 768,
    pooling: "cls",
    // Granite is trained without E5/Gemma-style task prefixes.
    prefixQuery: "", prefixPassage: "",
    approx: "≈ 298 MB", bytes: 312_556_945, badge: "⭐ Bundled · Apache-2.0",
    note: "IBM Granite Embedding 311M Multilingual R2 (ONNX). Stronger multilingual meaning search. Apache-2.0; shipped under /models/hf/.",
    floor: 0.4, bundled: true,
  },
];

export const SEARCH_BY_KEY = Object.fromEntries(SEARCH_MODELS.map((m) => [m.key, m])) as Record<string, SearchModel>;
