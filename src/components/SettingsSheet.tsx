/* ⚙️ Settings: section chips at the top, compact cards, auto-save with a "✅ Saved" pill. */
import { useEffect, useState, type ReactNode } from "react";
import { Sheet } from "./Sheet";
import { ModelsCard } from "./ModelsCard";
import { DEFAULT_PROMPTS, PAGES_MAX, PAGES_MIN, updateSettings, useSavedAt, useSettings } from "../lib/settings";
import { LLM_MODELS, OCR_ENGINES, SEARCH_MODELS, type OcrKey } from "../lib/catalog";
import { META_FIELDS, type MetaField } from "../lib/types";
import { forgetKeys, lock, saveKeys, useVault } from "../lib/vault";
import { testConnection } from "../lib/store";
import { rebuildIndex, useIndexStatus } from "../search/vectors";
import { allDocs, ensureFull } from "../lib/docs";
import { userState } from "../lib/userstate";

const SECTIONS = [
  ["models", "🧠 Models"], ["ocr", "📝 OCR"], ["meta", "🧾 Metadata"], ["search", "🔍 Search"], ["storage", "☁️ Storage"], ["labels", "🏷️ Labels"], ["advanced", "🐞 Advanced"],
] as const;
type Section = (typeof SECTIONS)[number][0];
const FIELD: Record<MetaField, string> = { title: "📝 Title", from: "📨 From", date: "📅 Date", labels: "🏷️ Labels" };

export function SettingsSheet({ onClose, start }: { onClose: () => void; start?: Section }) {
  const savedAt = useSavedAt();
  const [sec, setSec] = useState<Section>(start || "models");
  const [pill, setPill] = useState(false);
  useEffect(() => {
    if (!savedAt) return;
    setPill(true);
    const t = setTimeout(() => setPill(false), 1500);
    return () => clearTimeout(t);
  }, [savedAt]);
  return (
    <Sheet wide title="⚙️ Settings" onClose={onClose} right={pill ? <span className="pill">✅ Saved</span> : null}>
      <div className="s-jump">
        {SECTIONS.map(([k, t]) => <button type="button" key={k} aria-pressed={sec === k} onClick={() => setSec(k)}>{t}</button>)}
      </div>
      {sec === "models" && <ModelsCard />}
      {sec === "ocr" && <OcrCard />}
      {sec === "meta" && <MetaCard />}
      {sec === "search" && <SearchCard />}
      {sec === "storage" && <SyncCard />}
      {sec === "labels" && <LabelsCard />}
      {sec === "advanced" && <AdvancedCard />}
    </Sheet>
  );
}

function Card({ title, children, help }: { title: string; children: ReactNode; help?: ReactNode }) {
  return (
    <div className="s-sec">
      <h3 className="s-h">{title}</h3>
      {children}
      {help && <details><summary>ℹ️ More info</summary><div className="s-hint">{help}</div></details>}
    </div>
  );
}

function OcrCard() {
  const s = useSettings();
  const pick = (dev: "phone" | "laptop") => (
    <select value={s.ocr[dev]} onChange={(e) => updateSettings((x) => ({ ocr: { ...x.ocr, [dev]: e.target.value as OcrKey } }))}>
      {OCR_ENGINES.filter((m) => dev === "laptop" || !m.laptopOnly).map((m) => <option key={m.key} value={m.key}>{m.emoji} {m.name} ({m.approx}){m.badge ? " · " + m.badge : ""}</option>)}
    </select>
  );
  return (
    <Card title="📝 OCR (reading the text)" help={<>
      {OCR_ENGINES.map((m) => <p key={m.key}><b>{m.emoji} {m.name}</b> — {m.note}</p>)}
      <p>If medium or PaddleOCR-VL fails, PP-OCRv6 tiny reads the rest. Pages are never rotated automatically.</p>
    </>}>
      <div className="dm-row"><label>📱 Phone</label>{pick("phone")}</div>
      <div className="dm-row"><label>💻 Desktop</label>{pick("laptop")}</div>
      <div className="dm-row"><label>📄 Pages to read</label>
        <input type="number" min={PAGES_MIN} max={PAGES_MAX} value={s.ocrPages} onChange={(e) => updateSettings(() => ({ ocrPages: Number(e.target.value) }))} />
      </div>
      <p className="s-hint">More pages = slower uploads. Also used by 🔁 Run OCR again and search.</p>
    </Card>
  );
}

function MetaCard() {
  const s = useSettings();
  const [open, setOpen] = useState<MetaField | "">("");
  return (
    <Card title="🧾 Metadata extraction" help={<>
      <p>Each field uses its own model, on every device. Only one model is in memory at a time, and only the models you pick are downloaded.</p>
      {LLM_MODELS.map((m) => <p key={m.key}><b>{m.emoji} {m.name}</b> ({m.approx}, {m.ram}) — {m.note}</p>)}
      <p>The models read only this document's text, never other documents. A field stays empty when the model gives no answer.</p>
    </>}>
      {META_FIELDS.map((f) => (
        <div key={f}>
          <div className="dm-row">
            <label>{FIELD[f]}</label>
            <select value={s.metaModels[f]} onChange={(e) => updateSettings((x) => ({ metaModels: { ...x.metaModels, [f]: e.target.value } }))}>
              {LLM_MODELS.map((m) => <option key={m.key} value={m.key}>{m.emoji} {m.name} ({m.approx}){m.badge ? " · " + m.badge : ""}</option>)}
            </select>
          </div>
        </div>
      ))}
      <PromptEditor field={open || "labels"} onField={setOpen} />
      <div className="dm-row"><label>📄 Pages for metadata</label>
        <input type="number" min={PAGES_MIN} max={PAGES_MAX} value={s.metaPages} onChange={(e) => updateSettings(() => ({ metaPages: Number(e.target.value) }))} />
      </div>
      <p className="s-hint">Never more than 📄 Pages to read ({s.ocrPages}). The models hold ≈ 3,400 characters (≈ 1,500 on phones); text beyond that is cut.</p>
      <div className="dm-row"><label>🙋 Your name(s)</label>
        <input placeholder="e.g. Jane Doe, J. Doe" value={s.recipientNames} onChange={(e) => updateSettings(() => ({ recipientNames: e.target.value }))} />
      </div>
      <p className="s-hint">Stays on this device. 📨 From never answers with these names (you are the recipient).</p>
    </Card>
  );
}

function SearchCard() {
  const m = SEARCH_MODELS[0];
  return (
    <Card title="🔍 Search" help={<p>Search finds documents by meaning (🧠 embeddings). The model is IBM Granite Embedding 311M Multilingual R2 (Apache-2.0). The index is <code>index/search-embeddings.bin</code> in the bucket, shared with other devices; documents added here join it when they are saved. Rebuild the index if you previously used another embedding model.</p>}>
      <div className="dm-row"><label>🧠 Model</label>
        <span className="s-hint" style={{ margin: 0 }}>{m.emoji} {m.name} ({m.approx}) · Apache-2.0 · downloads from the model host</span>
      </div>
      <RebuildRow />
    </Card>
  );
}

function RebuildRow() {
  const st = useIndexStatus();
  const [msg, setMsg] = useState("");
  const go = async () => {
    setMsg("");
    const trash = userState().trash;
    try { const n = await rebuildIndex(allDocs().filter((d) => !d.deleted && !trash[d.id] && (d.status === "ready" || d.status === "error")), (d) => ensureFull(d.id)); setMsg(`✅ Rebuilt · ${n} documents`); }
    catch (e) { setMsg("❌ " + (e as Error).message); }
  };
  return (
    <>
      <p className="s-hint">{st.count ? `🧠 Index: ${st.count} documents · ${st.model}${st.updatedAt ? " · " + new Date(st.updatedAt).toLocaleString() : ""}` : "🧠 No search index on this device yet (🔄 Sync, or rebuild it)."}</p>
      <div className="dm-row">
        <button type="button" className="btn" disabled={!!st.busy} onClick={() => void go()}>{st.busy || "🔁 Rebuild search index"}</button>
      </div>
      <p className="s-hint">Reads every document with Granite Embedding 311M on this device and saves a new index to the bucket. {msg || st.error}</p>
    </>
  );
}

function SyncCard() {
  const s = useSettings();
  const v = useVault();
  const [keyId, setKeyId] = useState("");
  const [secret, setSecret] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [msg, setMsg] = useState("");
  const set = (k: keyof typeof s.s3, val: string | boolean | number) => updateSettings((x) => ({ s3: { ...x.s3, [k]: val } }));
  const cryptoOk = () => typeof crypto !== "undefined" && !!crypto.subtle;
  const noCrypto = "⚠️ This page is not a secure address, so the browser blocks encryption. Open it as https://… or http://localhost:5173 (not a LAN IP like http://192.168…).";
  const save = async () => {
    setMsg("");
    if (!keyId.trim()) return setMsg("⚠️ Enter the access key ID first.");
    if (!secret.trim()) return setMsg("⚠️ Enter the secret key first.");
    if (!pw) return setMsg("⚠️ Enter a password first (it encrypts the keys).");
    if (pw.length < 8) return setMsg("⚠️ The password needs at least 8 characters.");
    if (!pw2) return setMsg("⚠️ Repeat the password in the Repeat field.");
    if (pw !== pw2) return setMsg("⚠️ The two passwords do not match.");
    if (!cryptoOk()) return setMsg(noCrypto);
    setMsg("⏳ Encrypting and saving…");
    try { await saveKeys({ accessKeyId: keyId, secretAccessKey: secret }, pw); setKeyId(""); setSecret(""); setPw(""); setPw2(""); setMsg("✅ Saved. Keys are encrypted on this device. Tap ✅ Test to check the connection."); }
    catch (e) { setMsg("❌ Could not save the keys: " + ((e as Error)?.message || String(e))); }
  };
  const test = async () => {
    setMsg("");
    if (!s.s3.endpoint.trim()) return setMsg("⚠️ Enter the endpoint first, e.g. https://<account-id>.r2.cloudflarestorage.com");
    try { new URL(s.s3.endpoint.trim()); } catch { return setMsg("⚠️ The endpoint must be a full address starting with https://"); }
    if (!s.s3.bucket.trim()) return setMsg("⚠️ Enter the bucket name first.");
    if (!v.hasVault) return setMsg("⚠️ Save your keys first (fill in the key fields and a password, then 💾 Save keys).");
    if (!v.unlocked) return setMsg("⚠️ The keys are locked. Reload the app and unlock it with your password.");
    setMsg("⏳ Testing…");
    try { await testConnection(); setMsg("✅ Connected"); }
    catch (e) {
      const m = (e as Error)?.message || String(e);
      const cors = /fetch|network|load failed|cors/i.test(m) ? " — The browser could not reach the bucket. This is usually a missing CORS rule: allow this page's address (" + location.origin + ") with GET, PUT, DELETE, HEAD and expose ETag (see README). Also check the endpoint and Path-style setting." : "";
      setMsg("❌ " + m + cors);
    }
  };
  return (
    <Card title="☁️ Storage (S3-compatible)" help={<>
      <p>Works with any S3-compatible service: AWS S3, Cloudflare R2, MinIO, Backblaze B2, Wasabi… The bucket needs a CORS rule for this app's address (see README).</p>
      <p>Use a key that can only read and write this one bucket. The keys are encrypted with your password (PBKDF2 + AES-GCM) and stored only in this browser. The app asks for the password on every open and locks after 15 minutes idle.</p>
      <p>Documents are read from and saved to the bucket directly; nothing is stored on this device. Use 🔄 Refresh to load changes made elsewhere.</p>
    </>}>
      <div className="dm-row"><label>🌐 Endpoint</label><input data-testid="s3-endpoint" placeholder="https://<account>.r2.cloudflarestorage.com" value={s.s3.endpoint} onChange={(e) => set("endpoint", e.target.value)} /></div>
      <div className="dm-row"><label>🪣 Bucket</label><input data-testid="s3-bucket" value={s.s3.bucket} onChange={(e) => set("bucket", e.target.value)} /></div>
      <div className="dm-row"><label>🗺️ Region</label><input data-testid="s3-region" placeholder="auto" value={s.s3.region} onChange={(e) => set("region", e.target.value)} /></div>
      <div className="dm-row"><label>📂 Folder (optional)</label><input data-testid="s3-prefix" placeholder="documents" value={s.s3.prefix} onChange={(e) => set("prefix", e.target.value)} /></div>
      <div className="dm-row"><label>Path-style URLs</label><input data-testid="s3-path-style" type="checkbox" style={{ flex: "none", width: 22 }} checked={s.s3.pathStyle} onChange={(e) => set("pathStyle", e.target.checked)} /></div>
      <h3 style={{ marginTop: 14 }}>🔑 Keys {v.hasVault && <span className="pill">saved {v.keyIdHint} · {v.unlocked ? "🔓 unlocked" : "🔒 locked"}</span>}</h3>
      <div className="dm-row"><label>Access key ID</label><input data-testid="s3-access-key" autoComplete="off" value={keyId} onChange={(e) => setKeyId(e.target.value)} /></div>
      <div className="dm-row"><label>Secret key</label><input data-testid="s3-secret-key" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} /></div>
      <div className="dm-row"><label>🔒 Password</label><input data-testid="s3-password" type="password" autoComplete="new-password" placeholder="at least 8 characters" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
      <div className="dm-row"><label>Repeat</label><input data-testid="s3-password-repeat" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></div>
      <div className="dm-row" style={{ flexWrap: "wrap" }}>
        <button type="button" className="btn" data-testid="s3-save-keys" onClick={() => void save()}>💾 Save keys</button>
        <button type="button" className="btn ghost" data-testid="s3-test" onClick={() => void test()}>✅ Test</button>
        {v.unlocked && <button className="btn ghost" onClick={lock}>🔒 Lock now</button>}
        {v.hasVault && <button className="btn danger" onClick={() => confirm("Remove the saved keys from this device?") && void forgetKeys()}>🗑️ Remove keys</button>}
      </div>
      {msg && <p role="status" data-testid="s3-status" style={{ fontWeight: 600, color: msg.startsWith("✅") ? "var(--ok)" : msg.startsWith("⏳") ? "var(--muted)" : "var(--bad)" }}>{msg}</p>}
    </Card>
  );
}

function LabelsCard() {
  const s = useSettings();
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("🏷️");
  return (
    <Card title="🏷️ Labels" help={<p>The 🏷️ Labels model only picks from this list (1 to 3 per document). It never invents new labels.</p>}>
      <div className="chips">
        {s.labels.map((l) => <button key={l.name} className="chip" title="Remove" onClick={() => confirm(`Remove the label "${l.name}"?`) && updateSettings((x) => ({ labels: x.labels.filter((y) => y.name !== l.name) }))}>{l.emoji} {l.name} ✕</button>)}
      </div>
      <div className="dm-row">
        <input style={{ maxWidth: 60 }} value={emoji} onChange={(e) => setEmoji(e.target.value)} />
        <input placeholder="New label" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn ghost" disabled={!name.trim() || s.labels.some((l) => l.name.toLowerCase() === name.trim().toLowerCase())}
          onClick={() => { updateSettings((x) => ({ labels: [...x.labels, { name: name.trim(), emoji: emoji || "🏷️" }] })); setName(""); }}>➕ Add</button>
      </div>
    </Card>
  );
}

/** ✏️ One prompt at a time (field chips), showing the prompt in use: the one in the bucket's settings.json
    (titlePrompt / fromPrompt / datePrompt / labelsPrompt, shared with every device and the original app) or the default. */
function PromptEditor({ field, onField }: { field: MetaField; onField: (f: MetaField) => void }) {
  const s = useSettings();
  const stored = s.prompts[field];
  const custom = !!stored.trim() && stored.trim() !== DEFAULT_PROMPTS[field].trim();
  const [draft, setDraft] = useState(stored || DEFAULT_PROMPTS[field]);
  const [editing, setEditing] = useState(false);
  // show the prompt in use; follow changes from the bucket unless the user is typing
  useEffect(() => { if (!editing) setDraft(stored || DEFAULT_PROMPTS[field]); }, [field, stored, editing]);
  const save = (v: string) => {
    setDraft(v);
    const t = v.slice(0, 2000);
    updateSettings((x) => ({ prompts: { ...x.prompts, [field]: !t.trim() || t.trim() === DEFAULT_PROMPTS[field].trim() ? "" : t } }));
  };
  return (
    <div className="s-prompt">
      <div className="s-prompt-head">
        <b>✏️ Prompt</b>
        <span className="pill">{custom ? "✳️ Custom" : "Default"}</span>
      </div>
      <div className="dm-row" style={{ flexWrap: "wrap", gap: 6 }}>
        {META_FIELDS.map((f) => <button key={f} type="button" className="chip" aria-pressed={f === field} onClick={() => { setEditing(false); onField(f); }}>{FIELD[f]}</button>)}
      </div>
      <textarea rows={6} style={{ width: "100%", boxSizing: "border-box" }} value={draft} onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} onChange={(e) => save(e.target.value)} aria-label={FIELD[field] + " prompt"} />
      <div className="dm-row">
        <span className="s-hint" style={{ flex: 1, margin: 0 }}>Saved in the bucket's settings.json for every device.{field === "labels" ? " The label list is added below the prompt." : ""}</span>
        {custom && <button type="button" className="btn ghost" onClick={() => { setEditing(false); save(""); setDraft(DEFAULT_PROMPTS[field]); }}>↩️ Default</button>}
      </div>
    </div>
  );
}

/** Drop the cached app shell (HTML/JS/CSS) and reload so a new deploy is used. Keeps downloaded AI models. */
async function refreshAppShell() {
  try {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => /^dm-shell/.test(k)).map((k) => caches.delete(k)));
    }
  } catch { /* still reload */ }
  location.reload();
}

function AdvancedCard() {
  const s = useSettings();
  const [upd, setUpd] = useState("");
  return (
    <Card title="🐞 Advanced" help={<p>Models download from Hugging Face / official WebLLM libs the first time they are needed and stay cached on this device (not in your document bucket). You can point these at a mirror if you prefer; CORS is enough with <code>COEP: credentialless</code>.</p>}>
      <div className="dm-row"><label>🤗 Model host</label><input value={s.sources.huggingFace} onChange={(e) => updateSettings((x) => ({ sources: { ...x.sources, huggingFace: e.target.value } }))} /></div>
      <div className="dm-row"><label>🧩 WebLLM libraries</label><input value={s.sources.webllmLibs} onChange={(e) => updateSettings((x) => ({ sources: { ...x.sources, webllmLibs: e.target.value } }))} /></div>
      <div className="dm-row" style={{ flexWrap: "wrap" }}>
        <button type="button" className="btn" data-testid="app-update" disabled={!!upd && upd.startsWith("⏳")} onClick={() => { setUpd("⏳ Updating…"); void refreshAppShell(); }}>🔄 Update app</button>
        <button type="button" className="btn ghost" onClick={() => updateSettings(() => ({ prompts: { title: "", from: "", date: "", labels: "" } }))}>↩️ Reset all prompts</button>
      </div>
      <p className="s-hint">Update app clears the offline shell cache and reloads (downloaded models stay). Use this if the page looks stuck on an old version.</p>
      {upd && <p role="status" style={{ fontWeight: 600 }}>{upd}</p>}
    </Card>
  );
}
