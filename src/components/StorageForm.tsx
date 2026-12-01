/* Shared S3 bucket + keys form for first-run Setup and Settings → Storage. */
import { useState, type ReactNode } from "react";
import { S3 } from "../lib/s3";
import { updateSettings, useSettings } from "../lib/settings";
import { forgetKeys, lock, saveKeys, useVault } from "../lib/vault";
import { testConnection } from "../lib/store";

const noCrypto =
  "⚠️ This page is not a secure address, so the browser blocks encryption. Open it as https://… or http://localhost:5173 (not a LAN IP like http://192.168…).";

const cryptoOk = () => typeof crypto !== "undefined" && !!crypto.subtle;

function corsHint(message: string): string {
  return /fetch|network|load failed|cors/i.test(message)
    ? " — The browser could not reach the bucket. This is usually a missing CORS rule: allow this page's address (" +
        location.origin +
        ") with GET, PUT, DELETE, HEAD and expose ETag (see README). Also check the endpoint and Path-style setting."
    : "";
}

export type StorageFormMode = "settings" | "setup";

export function StorageForm({
  mode = "settings",
  onReady,
  help,
}: {
  mode?: StorageFormMode;
  /** Called after keys are saved and the connection test succeeds (setup flow). */
  onReady?: () => void;
  help?: ReactNode;
}) {
  const s = useSettings();
  const v = useVault();
  const [keyId, setKeyId] = useState("");
  const [secret, setSecret] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const setup = mode === "setup";

  const set = (k: keyof typeof s.s3, val: string | boolean | number) =>
    updateSettings((x) => ({ s3: { ...x.s3, [k]: val } }));

  const validateKeys = (): string | null => {
    if (!keyId.trim()) return "⚠️ Enter the access key ID first.";
    if (!secret.trim()) return "⚠️ Enter the secret key first.";
    if (!pw) return "⚠️ Enter a password first (it encrypts the keys).";
    if (pw.length < 8) return "⚠️ The password needs at least 8 characters.";
    if (!pw2) return "⚠️ Repeat the password in the Repeat field.";
    if (pw !== pw2) return "⚠️ The two passwords do not match.";
    if (!cryptoOk()) return noCrypto;
    return null;
  };

  const validateBucket = (): string | null => {
    if (!s.s3.endpoint.trim())
      return "⚠️ Enter the endpoint first, e.g. https://<account-id>.r2.cloudflarestorage.com";
    try {
      new URL(s.s3.endpoint.trim());
    } catch {
      return "⚠️ The endpoint must be a full address starting with https://";
    }
    if (!s.s3.bucket.trim()) return "⚠️ Enter the bucket name first.";
    return null;
  };

  const save = async (): Promise<boolean> => {
    setMsg("");
    const err = validateKeys();
    if (err) {
      setMsg(err);
      return false;
    }
    setMsg("⏳ Encrypting and saving…");
    try {
      await saveKeys({ accessKeyId: keyId, secretAccessKey: secret }, pw);
      setKeyId("");
      setSecret("");
      setPw("");
      setPw2("");
      setMsg(
        setup
          ? "✅ Keys saved."
          : "✅ Saved. Keys are encrypted on this device. Tap ✅ Test to check the connection."
      );
      return true;
    } catch (e) {
      setMsg("❌ Could not save the keys: " + ((e as Error)?.message || String(e)));
      return false;
    }
  };

  const test = async (): Promise<boolean> => {
    setMsg("");
    const bucketErr = validateBucket();
    if (bucketErr) {
      setMsg(bucketErr);
      return false;
    }
    if (!v.hasVault) {
      setMsg("⚠️ Save your keys first (fill in the key fields and a password, then 💾 Save keys).");
      return false;
    }
    if (!v.unlocked) {
      setMsg("⚠️ The keys are locked. Reload the app and unlock it with your password.");
      return false;
    }
    setMsg("⏳ Testing…");
    try {
      await testConnection();
      setMsg("✅ Connected");
      return true;
    } catch (e) {
      const m = (e as Error)?.message || String(e);
      setMsg("❌ " + m + corsHint(m));
      return false;
    }
  };

  /** Setup primary action: validate, test with the form keys, then encrypt and save. */
  const saveAndContinue = async () => {
    setBusy(true);
    try {
      const bucketErr = validateBucket();
      if (bucketErr) {
        setMsg(bucketErr);
        return;
      }
      const keyErr = validateKeys();
      if (keyErr) {
        setMsg(keyErr);
        return;
      }
      setMsg("⏳ Testing…");
      try {
        const client = new S3(s.s3, { accessKeyId: keyId.trim(), secretAccessKey: secret.trim() });
        await client.list(`${client.prefix}meta/`);
      } catch (e) {
        const m = (e as Error)?.message || String(e);
        setMsg("❌ " + m + corsHint(m));
        return;
      }
      setMsg("⏳ Encrypting and saving…");
      try {
        await saveKeys({ accessKeyId: keyId, secretAccessKey: secret }, pw);
        setKeyId("");
        setSecret("");
        setPw("");
        setPw2("");
        setMsg("✅ Connected");
        onReady?.();
      } catch (e) {
        setMsg("❌ Could not save the keys: " + ((e as Error)?.message || String(e)));
      }
    } finally {
      setBusy(false);
    }
  };

  const fields = (
    <>
      <div className="dm-row">
        <label>🌐 Endpoint</label>
        <input
          data-testid="s3-endpoint"
          placeholder="https://<account>.r2.cloudflarestorage.com"
          value={s.s3.endpoint}
          onChange={(e) => set("endpoint", e.target.value)}
        />
      </div>
      <div className="dm-row">
        <label>🪣 Bucket</label>
        <input data-testid="s3-bucket" value={s.s3.bucket} onChange={(e) => set("bucket", e.target.value)} />
      </div>
      <div className="dm-row">
        <label>🗺️ Region</label>
        <input
          data-testid="s3-region"
          placeholder="auto"
          value={s.s3.region}
          onChange={(e) => set("region", e.target.value)}
        />
      </div>
      <div className="dm-row">
        <label>📂 Folder (optional)</label>
        <input
          data-testid="s3-prefix"
          placeholder="documents"
          value={s.s3.prefix}
          onChange={(e) => set("prefix", e.target.value)}
        />
      </div>
      <div className="dm-row">
        <label>Path-style URLs</label>
        <input
          data-testid="s3-path-style"
          type="checkbox"
          style={{ flex: "none", width: 22 }}
          checked={s.s3.pathStyle}
          onChange={(e) => set("pathStyle", e.target.checked)}
        />
      </div>
      <h3 style={{ marginTop: 14, marginLeft: 14, marginRight: 14 }}>
        🔑 Keys{" "}
        {v.hasVault && (
          <span className="pill">
            saved {v.keyIdHint} · {v.unlocked ? "🔓 unlocked" : "🔒 locked"}
          </span>
        )}
      </h3>
      <div className="dm-row">
        <label>Access key ID</label>
        <input
          data-testid="s3-access-key"
          autoComplete="off"
          value={keyId}
          onChange={(e) => setKeyId(e.target.value)}
        />
      </div>
      <div className="dm-row">
        <label>Secret key</label>
        <input
          data-testid="s3-secret-key"
          type="password"
          autoComplete="off"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
        />
      </div>
      <div className="dm-row">
        <label>🔒 Password</label>
        <input
          data-testid="s3-password"
          type="password"
          autoComplete="new-password"
          placeholder="at least 8 characters"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
        />
      </div>
      <div className="dm-row">
        <label>Repeat</label>
        <input
          data-testid="s3-password-repeat"
          type="password"
          autoComplete="new-password"
          value={pw2}
          onChange={(e) => setPw2(e.target.value)}
        />
      </div>
      <div className="dm-row" style={{ flexWrap: "wrap" }}>
        {setup ? (
          <button
            type="button"
            className="btn"
            data-testid="s3-save-keys"
            disabled={busy}
            onClick={() => void saveAndContinue()}
          >
            {busy ? "⏳ Working…" : "💾 Save and continue"}
          </button>
        ) : (
          <>
            <button type="button" className="btn" data-testid="s3-save-keys" onClick={() => void save()}>
              💾 Save keys
            </button>
            <button type="button" className="btn ghost" data-testid="s3-test" onClick={() => void test()}>
              ✅ Test
            </button>
            {v.unlocked && (
              <button className="btn ghost" onClick={lock}>
                🔒 Lock now
              </button>
            )}
            {v.hasVault && (
              <button
                className="btn danger"
                onClick={() => confirm("Remove the saved keys from this device?") && void forgetKeys()}
              >
                🗑️ Remove keys
              </button>
            )}
          </>
        )}
      </div>
      {msg && (
        <p
          role="status"
          data-testid="s3-status"
          className="s-hint"
          style={{
            fontWeight: 600,
            color: msg.startsWith("✅") ? "var(--ok)" : msg.startsWith("⏳") ? "var(--muted)" : "var(--bad)",
          }}
        >
          {msg}
        </p>
      )}
    </>
  );

  if (setup) return fields;

  return (
    <div className="s-sec">
      <h3 className="s-h">☁️ Storage (S3-compatible)</h3>
      {fields}
      {help && (
        <details>
          <summary>ℹ️ More info</summary>
          <div className="s-hint">{help}</div>
        </details>
      )}
    </div>
  );
}
