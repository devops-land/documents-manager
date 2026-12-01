/* 📄 The document view, same layout as the original app: title (tap to rename), 📅 date and ✉️ sender (tap to change,
   🔄 to generate again), labels, ✨ summary, 📄 pages (loaded only now, then cached), 📝 text with "Find in document",
   and the action bar: ☆ Pin · 🗄️ Archive · ⬇️ PDF · 🔗 Share · ⋯ More. */
import { useEffect, useMemo, useState } from "react";
import { enqueue, ensureFull, regenerate, removeDoc, updateDoc } from "../lib/docs";
import { getBytes, getFile } from "../lib/files";
import { change } from "../lib/userstate";
import { updateSettings, useSettings } from "../lib/settings";
import type { DocMeta, MetaField } from "../lib/types";
import { hl, labelText, longDate, pageImages, shortIso, termsOf } from "../ui";
import type { Toast } from "../app/MainScreen";

interface Props {
  doc: DocMeta | null; trashed: boolean; trashAt?: string; pinned: boolean; archived: boolean; q: string;
  onClose: () => void; onStep: (d: number) => void; canPrev: boolean; canNext: boolean;
  onArchive: (id: string) => Promise<void>; toast: Toast; onScan: () => void; onManageLabels: () => void;
}

const tidy = (s: unknown) => String(s || "").replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").trim();
function textPages(d: DocMeta, en: boolean): string[] {
  if (!en) return d.ocrPages.map(tidy);
  const L = d.legacy || {};
  if (Array.isArray(L.translationPages) && L.translationPages.length) return (L.translationPages as unknown[]).map(tidy);
  return L.translation ? [tidy(L.translation)] : [];
}

export function DocView(p: Props) {
  const d = p.doc;
  const [more, setMore] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);
  const [edit, setEdit] = useState<"" | "title" | "date" | "sender">("");
  const [val, setVal] = useState("");
  const [busy, setBusy] = useState<MetaField | "">("");
  const [en, setEn] = useState(false);
  const [find, setFind] = useState("");
  const [findI, setFindI] = useState(0);
  const [textOpen, setTextOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const [viewer, setViewer] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [urls, setUrls] = useState<Record<number, string>>({});
  const [pdfN, setPdfN] = useState(0);
  const [err, setErr] = useState("");

  // 📄 the list only has the index row: read meta/<id>.json now (kept in memory for this session)
  useEffect(() => { if (d?.lite) void ensureFull(d.id).catch((e) => setErr((e as Error).message)); }, [d?.id, d?.lite]);
  useEffect(() => { setEdit(""); setFind(""); setFindI(0); setSel(0); setTextOpen(false); setEn(false); setViewer(null); setErr(""); setMore(false); }, [d?.id]);

  // 🖼️ page images: fetched now (from this device, the cache or the bucket), one by one
  const pages = d ? pageImages(d) : [];
  const pdf = d?.files.find((f) => f.kind === "pdf");
  useEffect(() => {
    if (!d) return;
    let stop = false; const made: string[] = [];
    setUrls({}); setPdfN(0);
    (async () => {
      for (let i = 0; i < pages.length && !stop; i++) {
        try { const u = URL.createObjectURL(await getFile(d, pages[i])); made.push(u); if (!stop) setUrls((x) => ({ ...x, [i]: u })); }
        catch (e) { if (!stop) setErr((e as Error).message); break; }
      }
      // a PDF without page images (yet): show its pages rendered here (memory only)
      if (!pages.length && pdf && !d.lite) {
        try {
          const { forEachPdfPage } = await import("../lib/pdf");
          await forEachPdfPage(await getBytes(d, pdf), 200, async (bmp, i, total) => {
            if (stop) { bmp.close(); throw new Error("closed"); }
            const c = new OffscreenCanvas(bmp.width, bmp.height); c.getContext("2d")!.drawImage(bmp, 0, 0); bmp.close();
            const u = URL.createObjectURL(await c.convertToBlob({ type: "image/jpeg", quality: 0.85 })); made.push(u);
            setPdfN(Math.min(total, 200)); setUrls((x) => ({ ...x, [i]: u }));
          });
        } catch (e) { if (!stop) setErr((e as Error).message); }
      }
    })();
    return () => { stop = true; made.forEach((u) => URL.revokeObjectURL(u)); };
  }, [d?.id, d?.files]);

  const ps = d ? textPages(d, en) : [];
  const terms = termsOf(find);
  const findRe = useMemo(() => (terms.length ? new RegExp("(" + terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")", "giu") : null), [find]);
  const hitCount = findRe ? ps.reduce((n, t) => n + (t.match(findRe)?.length || 0), 0) : 0;

  if (!d) {
    return (
    <section className="msg-pane" aria-label="Document" data-testid="doc-pane-empty">
      <div className="msg-scroll"><div className="placeholder"><div className="big">📄</div><p>Select a document to read it.</p><button type="button" className="btn scan-cta" onClick={p.onScan}>📷 Scan a document</button></div></div>
    </section>
    );
  }

  const editable = !p.trashed;
  const save = (f: MetaField, patch: Partial<DocMeta>) => updateDoc(d.id, { ...patch, metaBy: { ...(d.metaBy || {}), [f]: "" } });
  const again = async (f: MetaField) => { setBusy(f); try { await regenerate(d.id, f); } catch (e) { p.toast("❌ " + (e as Error).message); } finally { setBusy(""); } };
  const regen = (f: MetaField) => editable && <button type="button" className="rv-regen" title="Generate again" aria-label="Generate again" disabled={!!busy || !d.ocrPages.length} onClick={() => void again(f)}>{busy === f ? "⏳" : "🔄"}</button>;
  const openEdit = (k: "title" | "date" | "sender") => { if (!editable) return; setEdit(k); setVal(k === "title" ? d.title : k === "date" ? d.date : d.sender); };
  const saveEdit = async () => {
    if (edit === "title") { await save("title", { title: val.trim() }); p.toast(val.trim() === d.title ? "✏️ Same title, nothing changed" : "✏️ Renamed"); }
    if (edit === "date") await save("date", { date: val });
    if (edit === "sender") await save("from", { sender: val.trim() });
    setEdit("");
  };
  const box = (k: "title" | "date" | "sender", label: string) => edit === k && (
    <div className={"date-box" + (k === "title" ? " title-box" : "")}>
      <label className="db-l">{label}</label>
      <input type={k === "date" ? "date" : "text"} autoFocus value={val} maxLength={k === "title" ? 160 : 120} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void saveEdit()} />
      <div className="db-btns"><button type="button" className="btn ghost" onClick={() => setEdit("")}>Cancel</button><button type="button" className="btn" data-testid="doc-edit-save" onClick={() => void saveEdit()}>Save</button></div>
    </div>
  );
  const toggleLabel = (n: string) => save("labels", { labels: d.labels.includes(n) ? d.labels.filter((x) => x !== n) : [...d.labels, n] });
  const facts = Array.isArray(d.legacy?.facts) ? (d.legacy!.facts as { label: string; value: string }[]) : [];
  const summary = String(d.legacy?.summary || "");
  const notes = Array.isArray(d.legacy?.notes) ? (d.legacy!.notes as string[]) : [];
  const shown = pages.length || pdfN;            // page tiles we can show
  const np = pages.length || pdfN || d.pageCount || 1;
  const fileName = (String(d.legacy?.titleDe || "") || d.title || "Scan") + (pdf ? ".pdf" : "");

  const download = async () => {
    if (!pdf) return;
    try { const u = URL.createObjectURL(await getFile(d, pdf)); const a = document.createElement("a"); a.href = u; a.download = fileName; a.click(); setTimeout(() => URL.revokeObjectURL(u), 60_000); }
    catch (e) { p.toast("❌ " + (e as Error).message); }
  };
  const share = async () => {
    try {
      const f = pdf || pages[0];
      if (f && navigator.canShare) {
        const file = new File([await getFile(d, f)], pdf ? fileName : f.name, { type: f.type });
        if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: d.title }); return; }
      }
      await navigator.clipboard.writeText(d.title + (d.sender ? " · " + d.sender : ""));
      p.toast("📋 Copied");
    } catch (e) { if ((e as Error).name !== "AbortError") p.toast("❌ " + (e as Error).message); }
  };
  const copyText = async () => { await navigator.clipboard.writeText(ps.length > 1 ? ps.map((t, i) => `— Page ${i + 1} —\n${t}`).join("\n\n") : ps[0] || ""); p.toast("📋 Text copied"); };
  const openPage = (i: number) => {
    setSel(i);
    if (shown) { setViewer(i); setZoom(1); }
    else if (pdf) void getFile(d, pdf).then((b) => window.open(URL.createObjectURL(b), "_blank")).catch((e) => p.toast("❌ " + e.message));
  };

  let k = 0;
  const marked = (t: string) => {
    if (!findRe) return t;
    return t.split(findRe).map((part, i) => {
      if (!(i % 2)) return part;
      const n = k++;
      return <mark key={i} className={"f" + (n === findI ? " cur" : "")} data-k={n}>{part}</mark>;
    });
  };
  const goto = (i: number) => {
    if (!hitCount) return;
    const n = (i + hitCount) % hitCount; setFindI(n); setTextOpen(true);
    setTimeout(() => document.querySelector(`mark.f[data-k="${n}"]`)?.scrollIntoView({ block: "center" }), 30);
  };

  return (
    <section className="msg-pane" aria-label="Document" data-testid="doc-pane">
      <div className="msg-bar">
        <button type="button" className="back" onClick={p.onClose}>‹ <span>Documents</span></button>
        <div className="msg-nav">
          <button type="button" className="close-doc only-desktop" aria-label="Close the document (Esc)" title="Close (Esc)" onClick={p.onClose}>✕ Close</button>
          <button type="button" className="icon-btn" aria-label="Newer document" disabled={!p.canPrev} onClick={() => p.onStep(-1)}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 15l6-6 6 6" /></svg></button>
          <button type="button" className="icon-btn" aria-label="Older document" disabled={!p.canNext} onClick={() => p.onStep(1)}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg></button>
        </div>
      </div>
      <div className="msg-scroll">
        <article className="msg">
          {p.trashed && (
            <div className="trash-bar" role="status">
              <span>🗑️ In Trash since {shortIso(p.trashAt || "")}. Deleted forever on {shortIso(new Date(Date.parse(p.trashAt || "") + 30 * 864e5).toISOString())}.</span>
              <span className="tb-btns"><button type="button" className="btn" onClick={() => { void change({ op: "restore", id: d.id }); p.toast("♻️ Restored"); }}>♻️ Restore</button></span>
            </div>
          )}
          <header className="m-top">
            <div className="m-title-row">
              {editable
                ? <h1><button type="button" className="t-edit" aria-label={`Rename “${d.title}”`} title="Tap to rename" onClick={() => openEdit("title")}>{hl(d.title || "Untitled", p.q)} <span className="pen" aria-hidden="true">✏️</span></button></h1>
                : <h1>{hl(d.title || "Untitled", p.q)}</h1>}
              {d.legacy?.titleDe && d.legacy.titleDe !== d.title ? <p className="orig">{hl(String(d.legacy.titleDe), p.q)}</p> : null}
              {regen("title")}
            </div>
            {box("title", "✏️ Title")}
            <div className="m-meta">
              <span className="m-field"><button type="button" className="m-date" aria-label="Change the date" onClick={() => openEdit("date")}>📅 {d.date ? longDate(d.date) : "No date"} <span className="pen" aria-hidden="true">✏️</span></button>{regen("date")}</span>
              <span className="m-field">{editable
                ? <button type="button" className="m-date" aria-label="Change the sender" onClick={() => openEdit("sender")}>✉️ {hl(d.sender, p.q)} <span className="pen" aria-hidden="true">✏️</span></button>
                : <span>✉️ {hl(d.sender, p.q)}</span>}{regen("from")}</span>
            </div>
            {box("date", "📅 Document date")}
            {box("sender", "✉️ From")}
            <div className="tags">
              {d.labels.map((l) => <span key={l} className="tag">{labelText(l, d)}{editable && <button type="button" className="tag-x" aria-label={"Remove label " + l} onClick={() => void toggleLabel(l)}>✕</button>}</span>)}
              {editable && <button type="button" className="tag add" onClick={() => setLabelsOpen(true)}>➕ Label</button>}
              {regen("labels")}
            </div>
            {d.error && <p className="s-warn">⚠️ {d.error}</p>}
          </header>
          {(facts.length > 0 || summary) && (
            <section className="summary"><div className="ttl">✨ Summary</div>
              {summary && <p className="sum-text">{hl(summary, p.q)}</p>}
              {facts.length > 0 && <dl>{facts.map((f, i) => <div key={i} style={{ display: "contents" }}><dt>{f.label}</dt><dd>{hl(f.value, p.q)}</dd></div>)}</dl>}
            </section>
          )}
          {notes.length > 0 && <p className="notes">📝 {notes.join(" ")}</p>}
          <section className="pages-sec">
            <div className="sec-head"><span className="sec-t">📄 Pages</span><span className="pg-counter">Page {sel + 1} of {np}</span></div>
            <div className="strip">
              {Array.from({ length: shown || 1 }, (_, i) => (
                <button key={i} type="button" className={"pthumb" + (i === sel ? " sel" : "")} aria-label={"Open page " + (i + 1)} onClick={() => openPage(i)}>
                  {urls[i] ? <img alt="" decoding="async" src={urls[i]} /> : <span className="ph">{shown || pdf ? "⏳" : "📄"}</span>}<span className="pn">{i + 1}</span>
                </button>
              ))}
            </div>
            <div className="file-line">📎 {fileName} · {np}{np === 1 ? " page" : " pages"}{pdf ? " · PDF" : ""}</div>
            {err && <p className="s-warn">{err}</p>}
          </section>
          <section className="text-sec">
            <div className="sec-head"><span className="sec-t">📝 Text</span>
              <div className="seg" role="group" aria-label="Text language">
                <button type="button" aria-pressed={en} disabled={!textPages(d, true).some(Boolean)} onClick={() => setEn(true)}>English</button>
                <button type="button" aria-pressed={!en} onClick={() => setEn(false)}>Original</button>
              </div>
            </div>
            <div className="find" role="search"><span className="f-ic" aria-hidden="true">🔍</span>
              <input type="search" placeholder="Find in document" autoComplete="off" enterKeyHint="search" spellCheck={false} aria-label="Find in document" value={find}
                onChange={(e) => { setFind(e.target.value); setFindI(0); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); goto(findI + (e.shiftKey ? -1 : 1)); } }} />
              <span className="f-n">{terms.length ? (hitCount ? `${findI + 1} of ${hitCount}` : "0 of 0") : ""}</span>
              <button type="button" className="f-btn" aria-label="Previous match" disabled={!hitCount} onClick={() => goto(findI - 1)}>⌃</button>
              <button type="button" className="f-btn" aria-label="Next match" disabled={!hitCount} onClick={() => goto(findI + 1)}>⌄</button>
            </div>
            <div className={"text-wrap" + (textOpen ? "" : " collapsed")}>
              {ps.length ? ps.map((t, i) => {
                const pre = <pre className={"body" + (en ? "" : " orig-text")} dir="auto">{marked(t || (en ? "(no translation for this page)" : "(no text on this page)"))}</pre>;
                return ps.length > 1 ? <details key={i} className="pg" open={i === 0 || undefined}><summary>📄 Page {i + 1}</summary>{pre}</details> : <div key={i}>{pre}</div>;
              }) : <p className="body-note">{en ? "No translation yet." : d.status === "ready" || d.status === "error" ? "No text recognised." : "📖 Reading…"}</p>}
            </div>
            <button type="button" className="btn ghost more" onClick={() => setTextOpen(!textOpen)}>{textOpen ? "Show less" : "Show full text"}</button>
          </section>
        </article>
      </div>
      <nav className="actbar" aria-label="Document actions">
        <button type="button" data-testid="doc-pin" aria-pressed={p.pinned} disabled={p.trashed} onClick={() => void change({ op: p.pinned ? "unpin" : "pin", id: d.id })}><span className="ai">{p.pinned ? "⭐" : "☆"}</span><span className="al">{p.pinned ? "Pinned" : "Pin"}</span></button>
        <button type="button" data-testid="doc-archive" disabled={p.trashed} onClick={() => void p.onArchive(d.id)}><span className="ai">{p.archived ? "📂" : "🗄️"}</span><span className="al">{p.archived ? "Unarchive" : "Archive"}</span></button>
        <a href="#" className={pdf ? "" : "disabled"} onClick={(e) => { e.preventDefault(); void download(); }}><span className="ai">⬇️</span><span className="al">PDF</span></a>
        <button type="button" onClick={() => void share()}><span className="ai">🔗</span><span className="al">Share</span></button>
        <button type="button" data-testid="doc-more" aria-haspopup="dialog" onClick={() => setMore(true)}><span className="ai">⋯</span><span className="al">More</span></button>
      </nav>

      {more && (
        <div className="lsheet" role="dialog" aria-modal="true" onClick={(e) => e.target === e.currentTarget && setMore(false)}>
          <div className="lsheet-card more-card">
            <div className="lsheet-head"><h2>⋯ More</h2><button type="button" className="link-btn strong" onClick={() => setMore(false)}>Done</button></div>
            <div className="more-body">
              <button type="button" className="more-i" onClick={() => { setMore(false); void copyText(); }}><span className="ai">📋</span><span className="al">Copy text</span></button>
              <button type="button" className="more-i" disabled={p.trashed} onClick={() => { setMore(false); enqueue(d.id, "ocr"); p.toast("🔁 Reading it again…"); }}><span className="ai">🔁</span><span className="al">Run OCR again</span></button>
              {d.ocrPrev && <button type="button" className="more-i" onClick={() => { setMore(false); void updateDoc(d.id, { ocrPages: d.ocrPrev!, ocrPrev: d.ocrPages }); }}><span className="ai">↩️</span><span className="al">Back to the previous text</span></button>}
              <button type="button" className="more-i" disabled={p.trashed} onClick={() => { setMore(false); openEdit("title"); }}><span className="ai">✏️</span><span className="al">Rename</span></button>
              <button type="button" className="more-i danger" disabled={p.trashed} onClick={() => { setMore(false); setConfirmDel(true); }}><span className="ai">🗑️</span><span className="al">Delete…</span></button>
            </div>
          </div>
        </div>
      )}
      {confirmDel && (
        <div className="lsheet" role="alertdialog" aria-modal="true" onClick={(e) => e.target === e.currentTarget && setConfirmDel(false)}>
          <div className="lsheet-card confirm-card">
            <h2>Delete?</h2>
            <p>“{d.title || "Untitled"}” moves to 🗑️ Trash. It is deleted forever after 30 days.</p>
            <div className="confirm-btns"><button type="button" className="btn ghost" autoFocus onClick={() => setConfirmDel(false)}>Cancel</button>
              <button type="button" className="btn red" onClick={async () => { setConfirmDel(false); const id = d.id; await removeDoc(id); p.onClose(); p.toast("🗑️ Moved to Trash", () => void change({ op: "restore", id })); }}>Delete</button></div>
          </div>
        </div>
      )}
      {labelsOpen && <LabelsSheet d={d} onToggle={(n) => void toggleLabel(n)} onClose={() => setLabelsOpen(false)} onManage={p.onManageLabels} />}
      {viewer != null && (
        <div className="viewer" role="dialog" aria-modal="true" aria-label="Scan" onKeyDown={(e) => { if (e.key === "Escape") setViewer(null); if (e.key === "ArrowRight") setViewer(Math.min(shown - 1, viewer + 1)); if (e.key === "ArrowLeft") setViewer(Math.max(0, viewer - 1)); }} tabIndex={-1}>
          <div className="viewer-bar">
            <button type="button" className="v-btn" aria-label="Close" onClick={() => setViewer(null)}>✕</button>
            <span>{shown > 1 ? `Page ${viewer + 1} of ${shown}` : ""}</span>
            <div className="v-tools">
              <button type="button" className="v-btn" aria-label="Zoom out" onClick={() => setZoom(Math.max(1, zoom - 0.5))}>−</button>
              <button type="button" className="v-btn" aria-label="Zoom in" onClick={() => setZoom(Math.min(4, zoom + 0.5))}>+</button>
              {pdf && <a className="v-btn" aria-label="Download PDF" href="#" onClick={(e) => { e.preventDefault(); void download(); }}>⤓</a>}
            </div>
          </div>
          <div className={"viewer-stage" + (zoom > 1 ? " zoomed" : "")}>{urls[viewer] && <img src={urls[viewer]} alt={"Scan of " + d.title} style={{ width: zoom * 100 + "%", maxWidth: zoom > 1 ? "none" : "" }} />}</div>
          {viewer > 0 && <button type="button" className="v-arrow left" aria-label="Previous page" onClick={() => { setViewer(viewer - 1); setSel(viewer - 1); }}>‹</button>}
          {viewer < shown - 1 && <button type="button" className="v-arrow right" aria-label="Next page" onClick={() => { setViewer(viewer + 1); setSel(viewer + 1); }}>›</button>}
        </div>
      )}
    </section>
  );
}

function LabelsSheet({ d, onToggle, onClose, onManage }: { d: DocMeta; onToggle: (n: string) => void; onClose: () => void; onManage: () => void }) {
  const s = useSettings();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("🏷️");
  const EMOJIS = ["🏷️", "💶", "🏠", "🏥", "🚗", "🧾", "🏦", "📚", "💼", "🛡️", "⚡", "📱", "✈️", "👪", "🐾", "🎓"];
  const create = () => {
    const n = name.trim(); if (!n) return;
    if (!s.labels.some((l) => l.name.toLowerCase() === n.toLowerCase())) updateSettings((x) => ({ labels: [...x.labels, { name: n, emoji }] }));
    onToggle(n); setCreating(false); setName("");
  };
  return (
    <div className="lsheet" role="dialog" aria-modal="true" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="lsheet-card">
        <div className="lsheet-head"><h2>🏷️ Labels for this document</h2><button type="button" className="link-btn strong" onClick={onClose}>Done</button></div>
        <div className="lsheet-body">
          {creating ? (
            <div className="lform">
              <input type="text" maxLength={30} placeholder="New label name" autoComplete="off" enterKeyHint="done" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && create()} />
              <div className="egrid">{EMOJIS.map((x) => <button key={x} type="button" className="eb" aria-pressed={x === emoji} onClick={() => setEmoji(x)}>{x}</button>)}</div>
              <div className="lform-btns"><button type="button" className="btn ghost" onClick={() => setCreating(false)}>Cancel</button><button type="button" className="btn" onClick={create}>Create</button></div>
            </div>
          ) : <button type="button" className="lrow new" onClick={() => setCreating(true)}>➕ Create new label</button>}
          {s.labels.map((l) => {
            const on = d.labels.includes(l.name);
            return <button key={l.name} type="button" className={"lrow" + (on ? " on" : "")} aria-pressed={on} onClick={() => onToggle(l.name)}><span className="le">{l.emoji}</span><span className="ln">{l.name}</span><span className="lc" /><span className="lchk">{on ? "✓" : ""}</span></button>;
          })}
          <button type="button" className="lrow new" onClick={() => { onClose(); onManage(); }}>🏷️ Manage labels</button>
        </div>
      </div>
    </div>
  );
}
