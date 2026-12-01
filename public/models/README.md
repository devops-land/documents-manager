# Bundled models

Small default models that ship with the static build live here. They are **not** committed to git (binaries are large); fetch them before building:

```bash
npm run models:fetch
```

| Path | Model | License |
| --- | --- | --- |
| `ppocr-v6t/` | PP-OCRv6 tiny (det + rec + yml) | Apache-2.0 |
| `hf/onnx-community/granite-embedding-311m-multilingual-r2-ONNX/` | IBM Granite Embedding 311M Multilingual R2 (search, q8 ONNX; upstream [`ibm-granite/…`](https://huggingface.co/ibm-granite/granite-embedding-311m-multilingual-r2)) | Apache-2.0 |
| `llm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC/` (+ `llm/libs/`) | Qwen2.5 1.5B metadata (when fetched) | Apache-2.0 |

Other models (more LLMs, PaddleOCR-VL, …) still download on first use from Hugging Face / MLC.
