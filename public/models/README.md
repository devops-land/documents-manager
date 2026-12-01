# Bundled models

Small default models that ship with the static build live here. They are **not** committed to git (binaries are large); fetch them before building:

```bash
npm run models:fetch
```

| Path | Model | License |
| --- | --- | --- |
| `ppocr-v6t/` | PP-OCRv6 tiny (det + rec + yml) | Apache-2.0 |
| `hf/onnx-community/embeddinggemma-300m-ONNX/` | EmbeddingGemma 300M (search, q4) | Gemma Terms of Use |
| `llm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC/` (+ `llm/libs/`) | Qwen2.5 1.5B metadata (when fetched) | Apache-2.0 |

Other models (more LLMs, PaddleOCR-VL, …) still download on first use from Hugging Face / MLC.
