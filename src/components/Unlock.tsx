/* 🔒 Shown on every open (and after 15 minutes idle) when S3 keys are saved. */
import { useState } from "react";
import { forgetKeys, unlock, useVault } from "../lib/vault";

export function Unlock() {
  const v = useVault();
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr("");
    try { await unlock(pw); setPw(""); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <div style={{ maxWidth: 420, margin: "0 auto", padding: "18vh 16px 0" }} data-testid="unlock-screen">
      <div className="s-sec">
        <h3 className="s-h">🔒 Documents Manager is locked</h3>
        <p className="s-hint">Enter your password to unlock your storage keys ({v.keyIdHint}). It locks again after 15 minutes without use.</p>
        <form onSubmit={go}>
          <div className="dm-row"><input type="password" autoFocus autoComplete="current-password" placeholder="Password" aria-label="Password" data-testid="unlock-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
          {err && <p style={{ color: "var(--bad)" }} data-testid="unlock-error">❌ {err}</p>}
          <div className="dm-row">
            <button className="btn" disabled={busy || !pw} type="submit" data-testid="unlock-submit">{busy ? "⏳ Unlocking…" : "🔓 Unlock"}</button>
          </div>
        </form>
        <details>
          <summary>Forgot the password?</summary>
          <p className="s-hint">The keys cannot be recovered. Remove them and add them again in ⚙️ Settings → ☁️ Storage. Your documents in the bucket are not affected.</p>
          <button className="btn danger" onClick={() => confirm("Remove the saved S3 keys from this device?") && void forgetKeys()}>🗑️ Remove saved keys</button>
        </details>
      </div>
    </div>
  );
}
