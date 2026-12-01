/* Model catalogs: OCR engines, metadata (WebLLM) models and search (embedding) models.
   Weights download from the configured model host (default: Hugging Face) / WebLLM libs URL
   and are cached on the device. Sizes are approximate download sizes. */

export type OcrKey = "ppocr-v6t" | "ppocr-v6m" | "paddleocr-vl";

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
  /** Hugging Face-style repos + pinned revisions (det = text detector, rec = text recogniser). */
  det?: { repo: string; rev: string; sha256: string };
  rec?: { repo: string; rev: string; sha256: string; dictSize: number };
  /** DBPostProcess values from the detector's inference.yml. */
  db?: { thresh: number; boxThresh: number; unclip: number; maxCandidates: number };
  vl?: { repo: string; rev: string; maxTokens: number };
}

export const DEFAULT_OCR: OcrKey = "ppocr-v6t";

export const OCR_ENGINES: OcrEngine[] = [
  {
    key: "ppocr-v6t", name: "PP-OCRv6 tiny", emoji: "🪶", kind: "onnx", approx: "≈ 12 MB", bytes: 12_200_000, badge: "⭐ Default",
    note: "Smallest PaddleOCR model (49 languages incl. German and English; no Arabic, no Japanese). Fastest and lightest. Downloads from the model host on first use.",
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

type LlmCommon = {
  key: string;
  name: string;
  emoji: string;
  approx: string;
  bytes: number;
  ram: string;
  badge?: string;
  phoneRisk?: boolean;
  desktopOnly?: boolean;
  note: string;
};

/** WebLLM (Qwen) or transformers.js (Granite Nano) — both run on-device for filing-card fields. */
export type LlmModel = LlmCommon & (
  | {
      runtime: "webllm";
      /** WebLLM prebuilt model_id (q4f16_1); `f32` is the fallback for GPUs without shader-f16. */
      id: string;
      f32?: string;
    }
  | {
      runtime: "transformers";
      /** Hugging Face / onnx-community repo id for transformers.js text-generation. */
      hf: string;
      dtype: "q4f16" | "q4" | "fp16";
    }
);

export const DEFAULT_LLM = "granite-350m";
/** After a crash while generating, the app switches every metadata field to this model. */
export const SAFE_LLM = "granite-350m";

export const LLM_MODELS: LlmModel[] = [
  {
    key: "granite-350m", name: "Granite 4.0 350M", emoji: "🪨", runtime: "transformers",
    hf: "onnx-community/granite-4.0-350m-ONNX-web", dtype: "q4f16",
    approx: "≈ 334 MB", bytes: 350_484_597, ram: "4 GB RAM is enough", badge: "⭐ Default · Apache-2.0",
    note: "IBM Granite Nano via transformers.js (WebGPU, WASM fallback). Strong instruction following for a tiny download; good on phones.",
  },
  {
    key: "granite-1b", name: "Granite 4.0 1B", emoji: "🏔️", runtime: "transformers",
    hf: "onnx-community/granite-4.0-1b-ONNX-web", dtype: "q4f16",
    approx: "≈ 1.2 GB", bytes: 1_247_480_087, ram: "8 GB RAM recommended", phoneRisk: true,
    note: "Larger Granite Nano instruct model. Better at following tight title/from/date/label prompts; heavier download.",
  },
  { key: "qwen25-0.5b", name: "Qwen2.5 0.5B", emoji: "🌱", runtime: "webllm", id: "Qwen2.5-0.5B-Instruct-q4f16_1-MLC", f32: "Qwen2.5-0.5B-Instruct-q4f32_1-MLC", approx: "≈ 295 MB", bytes: 295_433_659, ram: "4 GB RAM is enough", note: "Smallest Qwen via WebLLM. Needs WebGPU." },
  { key: "qwen35-0.8b", name: "Qwen3.5 0.8B", emoji: "🆕", runtime: "webllm", id: "Qwen3.5-0.8B-q4f16_1-MLC", f32: "Qwen3.5-0.8B-q4f32_1-MLC", approx: "≈ 454 MB", bytes: 454_367_158, ram: "4–6 GB RAM", note: "Newest small Qwen via WebLLM, multilingual. Needs WebGPU." },
  { key: "qwen25-1.5b", name: "Qwen2.5 1.5B", emoji: "✨", runtime: "webllm", id: "Qwen2.5-1.5B-Instruct-q4f16_1-MLC", f32: "Qwen2.5-1.5B-Instruct-q4f32_1-MLC", approx: "≈ 887 MB", bytes: 886_511_609, ram: "6 GB RAM recommended", note: "Everyday Qwen via WebLLM (q4f16; q4f32 if the GPU needs it). Needs WebGPU." },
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
}

export const DEFAULT_SEARCH = "granite-311m";

export const SEARCH_MODELS: SearchModel[] = [
  {
    key: "granite-311m", name: "Granite Embedding 311M", emoji: "🪨",
    hf: "onnx-community/granite-embedding-311m-multilingual-r2-ONNX", dtype: "q8", dim: 768,
    pooling: "cls",
    // Granite is trained without E5/Gemma-style task prefixes.
    prefixQuery: "", prefixPassage: "",
    approx: "≈ 298 MB", bytes: 312_556_945, badge: "⭐ Default · Apache-2.0",
    note: "IBM Granite Embedding 311M Multilingual R2 (ONNX). Stronger multilingual meaning search. Apache-2.0; downloads from the model host on first use.",
    floor: 0.4,
  },
];

export const SEARCH_BY_KEY = Object.fromEntries(SEARCH_MODELS.map((m) => [m.key, m])) as Record<string, SearchModel>;
