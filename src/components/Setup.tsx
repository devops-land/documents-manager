/* ☁️ First-run: welcome + storage setup before the main document UI. */
import { StorageForm } from "./StorageForm";

export function Setup() {
  return (
    <div
      style={{ maxWidth: 520, margin: "0 auto", padding: "10vh 16px 32px" }}
      data-testid="setup-screen"
    >
      <div className="s-sec">
        <h3 className="s-h">📂 Documents Manager</h3>
        <p className="s-hint" style={{ marginTop: 12 }}>
          Scan bills and letters in your browser. OCR and AI run on this device; files live in an
          S3-compatible bucket you control.
        </p>
        <details style={{ margin: "8px 14px 12px" }}>
          <summary>What you need beforehand</summary>
          <div className="s-hint">
            <p>1. An S3-compatible bucket (AWS S3, Cloudflare R2, MinIO, …).</p>
            <p>2. An access key that can only read and write that bucket.</p>
            <p>
              3. A CORS rule for this page ({location.origin}) allowing GET, PUT, DELETE, HEAD and
              exposing ETag — see the README.
            </p>
          </div>
        </details>
        <h3 className="s-h" style={{ borderTop: "1px solid var(--line)" }}>
          ☁️ Connect your storage
        </h3>
        <StorageForm mode="setup" />
      </div>
    </div>
  );
}
