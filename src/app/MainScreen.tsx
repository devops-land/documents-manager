/* Main document UI: sidebar, list, search, scan, settings. */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { DocThumbnail } from "../components/DocThumbnail";
import { CropEditor } from "../components/CropEditor";
import { DocView } from "../components/DocDetail";
import { SettingsSheet } from "../components/SettingsSheet";
import { addDocument, ensureFull, isUploading, reloadDocs, useDocs, useProgress } from "../lib/docs";
import { useActivity } from "../lib/hub";
import { crashNotice, useSettings } from "../lib/settings";
import { storageConfigured, useStore } from "../lib/store";
import { change, useUserState } from "../lib/userstate";
import { pullShared, watchShared } from "../lib/sharedsettings";
import { startBackgroundSync } from "../lib/prefetch";
import { search, type Hit } from "../search/search";
import { indexState, rebuildIndex, useIndexStatus } from "../search/vectors";
import type { DocMeta } from "../lib/types";
import { useVault } from "../lib/vault";
import { hl, iso, isPdfDoc, labelText, MONTHS, parseDate, shortDate, summaryOf } from "../ui";

export type Toast = (text: string, undo?: () => void) => void;

type View = "inbox" | "unread" | "pinned" | "archive" | "trash";
const VIEWS: Record<View, [string, string]> = { inbox: ["📂", "All Documents"], unread: ["🆕", "New"], pinned: ["⭐", "Pinned"], archive: ["🗄️", "Archive"], trash: ["🗑️", "Trash"] };
const DATE_PRESETS = [
  { id: "all", em: "🗂️", label: "Any time" }, { id: "month", em: "📅", label: "This month" }, { id: "3m", em: "🗓️", label: "Last 3 months" },
  { id: "year", em: "📆", label: "This year" }, { id: "custom", em: "✏️", label: "Custom range" },
];
const PAGE = 60;
const RK = "dm.recent";
const recentList = (): string[] => { try { return JSON.parse(localStorage.getItem(RK) || "[]").slice(0, 6); } catch { return []; } };
const docN = (d: DocMeta) => Number(d.legacy?.n) || 0;
const sortKey = (d: DocMeta) => d.date || iso(new Date(d.createdAt));

export function MainScreen() {
  const docs = useDocs();
  const settings = useSettings();
  const act = useActivity();
  const prog = useProgress();
  const sync = useStore();
  const vault = useVault();
  const us = useUserState();
  const [view, setView] = useState<View>("inbox");
  const [labels, setLabels] = useState<string[]>([]);
  const [preset, setPreset] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [q, setQ] = useState("");
  const [qIn, setQIn] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [idxState, setIdxState] = useState<"ready" | "rebuild" | "busy">("ready");
  const [searchErr, setSearchErr] = useState("");
  const [tick, setTick] = useState(0);
  const idx = useIndexStatus();
  const [cur, setCur] = useState<string | null>(() => decodeURIComponent(location.hash.slice(1)) || null);
  const [drawer, setDrawer] = useState(false);
  const [settingsAt, setSettingsAt] = useState<"" | "models" | "labels" | "storage">("");
  const [pick, setPick] = useState(false);
  const [crop, setCrop] = useState<File[] | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [recentOpen, setRecentOpen] = useState(false);
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const [notice, setNotice] = useState(crashNotice);
  const [drop, setDrop] = useState(false);
  const fileIn = useRef<HTMLInputElement>(null);
  const camIn = useRef<HTMLInputElement>(null);
  const toastT = useRef(0);

  const showToast: Toast = (text, undo) => {
    setToast({ text, undo }); clearTimeout(toastT.current);
    toastT.current = window.setTimeout(() => setToast(null), undo ? 6000 : 2500);
  };

  // #<id> = the open document (browser back closes it)
  useEffect(() => {
    const f = () => setCur(decodeURIComponent(location.hash.slice(1)) || null);
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  const open = (id: string | null) => { if (id) location.hash = encodeURIComponent(id); else history.replaceState(null, "", location.pathname + location.search); setCur(id); };

  // ⚙️ shared settings + ⬇️ models + 🧠 search index in the background (never block the list UI)
  useEffect(() => {
    const stop = watchShared();
    startBackgroundSync(); // start immediately with whatever settings we have locally
    if (vault.unlocked && storageConfigured()) {
      void pullShared()
        .catch(() => false)
        .finally(() => startBackgroundSync()); // again if the bucket changed model picks
    }
    return () => stop();
  }, [vault.unlocked, settings.s3.endpoint, settings.s3.bucket, settings.s3.prefix]);
  useEffect(() => {
    startBackgroundSync();
  }, [settings.ocr.phone, settings.ocr.laptop, settings.searchModel, JSON.stringify(settings.metaModels)]);

  // 🔄 document list from the bucket (search index also refreshes inside loadAll; UI stays usable)
  useEffect(() => {
    if (!vault.unlocked || !storageConfigured()) return;
    void reloadDocs();
  }, [vault.unlocked, settings.s3.endpoint, settings.s3.bucket, settings.s3.prefix]);

  const sets = useMemo(() => ({ trash: new Set(Object.keys(us.trash)), purged: new Set(Object.keys(us.purged)), pinned: new Set(us.pinned), archived: new Set(us.archived), read: new Set(us.read) }), [us]);
  const isUnread = (d: DocMeta) => docN(d) > us.readUpTo && !sets.read.has(d.id);
  // Keep rows in the processing strip until the bucket upload finishes — otherwise a huge doc leaves
  // "Organising…", gets date-filtered/sorted away, and looks like it vanished during the long upload.
  const filed = useMemo(() => docs.filter((d) => !d.deleted && !sets.purged.has(d.id) && (d.status === "ready" || d.status === "error") && !isUploading(d)), [docs, sets]);
  const processing = useMemo(() => docs.filter((d) => !d.deleted && (!(d.status === "ready" || d.status === "error") || isUploading(d))), [docs]);
  const live = useMemo(() => filed.filter((d) => !sets.trash.has(d.id)), [filed, sets]);

  // 🔎 search (debounced)
  useEffect(() => { const t = setTimeout(() => setQ(qIn), 250); return () => clearTimeout(t); }, [qIn]);
  useEffect(() => {
    if (!q.trim()) { setHits(null); return; }
    let stop = false;
    setHits(null);
    setSearchErr("");
    void indexState().then(setIdxState);
    void search(q, view === "trash" ? filed.filter((d) => sets.trash.has(d.id)) : live).then((h) => { if (!stop) setHits(h); }).catch((e) => { if (!stop) { setHits([]); setSearchErr(String(e?.message || e)); } });
    return () => { stop = true; };
  }, [q, live, filed, view, sets, tick, idx.count]);
  useEffect(() => setLimit(PAGE), [q, view, labels, preset, from, to]);

  const range = useMemo(() => {
    const now = new Date();
    if (preset === "month") return { from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: "" };
    if (preset === "3m") return { from: iso(new Date(now.getFullYear(), now.getMonth() - 3, now.getDate())), to: "" };
    if (preset === "year") return { from: iso(new Date(now.getFullYear(), 0, 1)), to: "" };
    if (preset === "custom") return { from, to };
    return { from: "", to: "" };
  }, [preset, from, to]);

  const searching = !!q.trim();
  const items = useMemo(() => {
    const base: { d: DocMeta; snippet?: string; sem?: boolean }[] = hits
      ? hits.map((h) => ({ d: h.doc, snippet: h.snippet, sem: h.how === "meaning" }))
      : searching ? [] : (view === "trash" ? filed.filter((d) => sets.trash.has(d.id)) : live).slice().sort((a, b) => sortKey(b).localeCompare(sortKey(a)) || b.createdAt - a.createdAt).map((d) => ({ d }));
    const out = base.filter(({ d }) => {
      if (view === "trash") return sets.trash.has(d.id);
      if (sets.trash.has(d.id)) return false;
      if (view === "pinned" && !sets.pinned.has(d.id)) return false;
      if (view === "archive" && !sets.archived.has(d.id)) return false;
      if (view === "unread" && (sets.archived.has(d.id) || !isUnread(d))) return false;
      if (view === "inbox" && !searching && sets.archived.has(d.id)) return false;
      if (labels.length && !labels.every((l) => d.labels.includes(l))) return false;
      if (range.from && (!d.date || d.date < range.from)) return false;
      if (range.to && (!d.date || d.date > range.to)) return false;
      return true;
    });
    if (view === "inbox" && !searching && sets.pinned.size) return [...out.filter((x) => sets.pinned.has(x.d.id)), ...out.filter((x) => !sets.pinned.has(x.d.id))];
    return out;
  }, [hits, live, filed, view, labels, range, sets, searching, us.readUpTo]);

  const counts = useMemo(() => ({
    unread: live.filter((d) => !sets.archived.has(d.id) && isUnread(d)).length,
    pinned: live.filter((d) => sets.pinned.has(d.id)).length,
    archived: live.filter((d) => sets.archived.has(d.id)).length,
    trash: filed.filter((d) => sets.trash.has(d.id)).length,
  }), [live, filed, sets, us.readUpTo]);
  const labelCounts = useMemo(() => { const m = new Map<string, number>(); for (const d of live) for (const l of d.labels) m.set(l, (m.get(l) || 0) + 1); return m; }, [live]);

  const current = cur ? docs.find((d) => d.id === cur) || null : null;
  useEffect(() => { if (current && isUnread(current)) void change({ op: "read", id: current.id }); }, [current?.id]);
  const at = current ? items.findIndex((x) => x.d.id === current.id) : -1;
  const step = (dir: number) => { const n = items[at + dir]; if (n) open(n.d.id); };

  const onFiles = async (list: FileList | File[] | null) => {
    if (!list || !list.length) return;
    setPick(false);
    const all = Array.from(list);
    for (const pdf of all.filter((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name))) await addDocument([{ blob: pdf, name: "original.pdf", kind: "pdf" }]);
    const imgs = all.filter((f) => f.type.startsWith("image/"));
    if (imgs.length) setCrop(imgs);
  };

  // ⌨️ keyboard: / search, j k next/previous, e archive, s pin, Esc close
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") { e.preventDefault(); document.getElementById("q")?.focus(); }
      else if (e.key === "j") { if (current) step(1); else if (items[0]) open(items[0].d.id); }
      else if (e.key === "k") step(-1);
      else if (e.key === "Escape" && current) open(null);
      else if (e.key === "e" && current) void toggleArchive(current.id);
      else if (e.key === "s" && current) void change({ op: sets.pinned.has(current.id) ? "unpin" : "pin", id: current.id });
    };
    addEventListener("keydown", f);
    return () => removeEventListener("keydown", f);
  });

  const toggleArchive = async (id: string) => {
    const a = sets.archived.has(id);
    await change({ op: a ? "unarchive" : "archive", id });
    showToast(a ? "📂 Moved back to All Documents" : "🗄️ Archived", () => void change({ op: a ? "archive" : "unarchive", id }));
  };

  const vt = VIEWS[view][0] + " " + VIEWS[view][1];
  const title = labels.length ? labels.map((l) => labelText(l)).join(" + ") + (view !== "inbox" ? " · " + vt : "") : searching && view === "inbox" ? "🔎 Search" : vt;
  const filtersActive = !!(q.trim() || preset !== "all" || labels.length);
  const clearFilters = () => { setQIn(""); setQ(""); setPreset("all"); setLabels([]); setView("inbox"); };
  const afterFilter = () => { if (!matchMedia("(min-width: 900px)").matches) setDrawer(false); };
  const folder = (em: string, name: string, n: number | null, pressed: boolean, onClick: () => void, extra = "") => (
    <button key={name} type="button" className={"folder" + extra} aria-pressed={pressed} onClick={onClick}>
      <span className="em">{em}</span><span className="name">{name}</span>{n ? <span className="n">{n}</span> : null}
    </button>
  );
  const vb = (v: View, n: number | null) => folder(VIEWS[v][0], VIEWS[v][1], n, view === v && !labels.length, () => { setView(v); setLabels([]); afterFilter(); }, v === "inbox" && counts.unread ? " has-unread" : "");
  const shownLabels = [...settings.labels.filter((l) => labelCounts.has(l.name) || labels.includes(l.name)),
    ...[...labelCounts.keys()].filter((n) => !settings.labels.some((l) => l.name === n)).map((n) => ({ name: n, emoji: labelText(n).split(" ")[0] }))];
  const chips: [string, string, boolean, () => void][] = [
    ["view-unread", "🆕 New" + (counts.unread ? " " + counts.unread : ""), view === "unread", () => setView(view === "unread" ? "inbox" : "unread")],
    ["view-pinned", "⭐ Pinned", view === "pinned", () => setView(view === "pinned" ? "inbox" : "pinned")],
    ["year", "📅 This year", preset === "year", () => setPreset(preset === "year" ? "all" : "year")],
    ...[...labelCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([l]) => ["l:" + l, labelText(l), labels.includes(l), () => setLabels(labels.includes(l) ? labels.filter((x) => x !== l) : [...labels, l])] as [string, string, boolean, () => void]),
  ];

  let lastGroup: string | null = null;
  const groupOf = (d: DocMeta) => {
    if (searching) return null;
    if (view === "inbox" && sets.pinned.has(d.id)) return "⭐ Pinned";
    const dt = parseDate(d.date); return dt ? MONTHS[dt.getMonth()] + " " + dt.getFullYear() : "No date";
  };
  const more = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = more.current; if (!el) return;
    const o = new IntersectionObserver((es) => es[0].isIntersecting && setLimit((n) => n + PAGE), { rootMargin: "600px" });
    o.observe(el); return () => o.disconnect();
  }, [items.length, limit]);

  const recent = recentList();
  const saveRecent = (v: string) => { v = v.trim(); if (v.length < 2) return; const l = recentList().filter((x) => x.toLowerCase() !== v.toLowerCase()); l.unshift(v); try { localStorage.setItem(RK, JSON.stringify(l.slice(0, 6))); } catch { /* full */ } };
  const locked = vault.hasVault && !vault.unlocked;

  return (
    <div onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDrop(true); } }} onDragLeave={(e) => { if (!e.relatedTarget) setDrop(false); }}
      onDrop={(e) => { e.preventDefault(); setDrop(false); void onFiles(e.dataTransfer.files); }} style={{ height: "100%" }}>
      <div className={"shell" + (drawer ? " drawer-open" : "") + (current ? " reading has-actbar" : "")} id="shell" data-testid="app-shell">
        <aside className="sidebar" aria-label="Folders">
          <div className="side-head"><span className="brand">📂 Documents</span><button type="button" className="icon-btn only-mobile" aria-label="Close menu" onClick={() => setDrawer(false)}>✕</button></div>
          <nav className="folders">
            {vb("inbox", counts.unread || null)}{vb("pinned", counts.pinned)}{vb("archive", counts.archived)}{vb("trash", counts.trash)}
            <div className="side-section">Labels</div>
            {shownLabels.map((l) => folder(l.emoji, l.name, labelCounts.get(l.name) || null, labels.includes(l.name), () => { setLabels(labels.includes(l.name) ? labels.filter((x) => x !== l.name) : [...labels, l.name]); afterFilter(); }))}
            {folder("🏷️", "Manage labels", null, false, () => setSettingsAt("labels"), " manage-labels")}
          </nav>
          <div className="side-section">When</div>
          <nav className="folders">{DATE_PRESETS.map((p) => folder(p.em, p.label, null, preset === p.id, () => { setPreset(p.id); if (p.id !== "custom") afterFilter(); }))}</nav>
          <div className={"custom" + (preset === "custom" ? " open" : "")}>
            <label>From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
          <div className="side-section">Safety</div>
          <nav className="folders">
            {folder("☁️", "Storage", null, false, () => setSettingsAt("storage"))}
            {folder("⚙️", "Settings", null, false, () => setSettingsAt("models"))}
          </nav>
        </aside>
        <div className="scrim" onClick={() => setDrawer(false)} />

        <section className="list-pane" aria-label="Documents">
          <header className="list-head">
            <div className="list-title-row">
              <button type="button" className="icon-btn only-mobile" aria-label="Open folders" onClick={() => setDrawer(true)}>
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
              </button>
              <div className="list-title">
                <h1>{title}</h1>
                <div className="count-row">
                  <span className="count">{items.length + (items.length === 1 ? " document" : " documents") + (view === "inbox" && counts.unread ? " · " + counts.unread + " new" : "")}</span>
                  {counts.unread > 0 && <button type="button" className="link-btn" onClick={() => void change({ op: "readAll", id: "", n: Math.max(0, ...live.map(docN)) })}>✓ Mark all as read</button>}
                  {storageConfigured() && vault.unlocked && <button type="button" className="link-btn" disabled={sync.running} onClick={() => void reloadDocs()}>{sync.running ? sync.text || "🔄 Loading…" : "🔄 Refresh"}</button>}
                </div>
              </div>
            </div>
            <div className="search">
              <svg className="s-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l5 5" /></svg>
              <input type="search" id="q" placeholder="Search documents" autoComplete="off" enterKeyHint="search" spellCheck={false} aria-label="Search" value={qIn}
                onChange={(e) => setQIn(e.target.value)} onFocus={() => setRecentOpen(true)} onBlur={() => { setRecentOpen(false); saveRecent(qIn); }}
                onKeyDown={(e) => { if (e.key === "Enter") { setQ(qIn); saveRecent(qIn); (e.target as HTMLInputElement).blur(); } }} />
              {recentOpen && !qIn.trim() && recent.length > 0 && (
                <div className="recent" role="listbox" aria-label="Recent searches" onMouseDown={(e) => e.preventDefault()}>
                  <div className="recent-h"><span>🕘 Recent</span><button type="button" className="link-btn" onClick={() => { localStorage.removeItem(RK); setRecentOpen(false); }}>Clear</button></div>
                  {recent.map((r) => <button key={r} type="button" className="recent-i" role="option" onClick={() => { setQIn(r); setQ(r); setRecentOpen(false); }}>{r}</button>)}
                </div>
              )}
            </div>
            <div className="chips" role="toolbar" aria-label="Quick filters">
              {chips.map(([k, t, on, fn]) => <button key={k} type="button" className="chip" aria-pressed={on} onClick={fn}>{t}</button>)}
            </div>
            <div className="active-filters">
              {preset !== "all" && <button type="button" className="af" onClick={() => setPreset("all")}>{DATE_PRESETS.find((p) => p.id === preset)!.em + " " + DATE_PRESETS.find((p) => p.id === preset)!.label} <span className="x">✕</span></button>}
              {labels.map((l) => <button key={l} type="button" className="af only-mobile" onClick={() => setLabels(labels.filter((x) => x !== l))}>{labelText(l)} <span className="x">✕</span></button>)}
              {filtersActive && <button type="button" className="af clear" onClick={clearFilters}>Clear all</button>}
            </div>
            {act.banner && (
              <button type="button" className="ai-load" onClick={() => setSettingsAt("models")}>
                <span className="ai-load-bar" aria-hidden="true"><span style={{ width: (act.pct ?? 0) + "%" }} /></span>
                <span className="ai-load-text">{act.paused ? `⏸️ Waiting for models to finish downloading… (${act.queued} file${act.queued === 1 ? "" : "s"} queued)` : act.banner}</span>
              </button>
            )}
          </header>
          {notice && <div className="offline" role="status" onClick={() => setNotice("")}>{notice} ✕</div>}
          {sync.error && !sync.running && <div className="offline" role="status" title={sync.error}>{sync.text} · {sync.error.split("\n")[0]}</div>}
          {processing.length > 0 && view === "inbox" && (
            <section className="processing" aria-label="Processing">
              {processing.map((d) => {
                const body = (
                  <>
                    <DocThumbnail d={d} />
                    <span className="main">
                      <span className="top"><span className="from">{d.sender || (isPdfDoc(d) ? "📄 PDF" : "Scanned " + new Date(d.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))}</span><span className="date">{(() => { const n = Math.max(d.pageCount || 0, d.files.filter((f) => f.kind === "image").length, 1); return n + (n === 1 ? " page" : " pages"); })()}</span></span>
                      {d.title ? <span className="subj">{d.title}</span> : null}
                      <span className={"badge" + (d.status === "queued" ? " wait" : isUploading(d) ? " ready" : "")} role="status" aria-live="polite">{prog[d.id] || (d.status === "queued" ? (act.paused ? "⏸️ Waiting for models to finish downloading…" : "⏳ Waiting to be read on this device") : d.status === "reading" ? "📖 Reading…" : isUploading(d) ? "☁️ Uploading…" : "🧾 Organising…")}</span>
                    </span>
                  </>
                );
                return isUploading(d) || d.title
                  ? <button key={d.id} type="button" className="proc-row local-ai" onClick={() => open(d.id)}>{body}</button>
                  : <div key={d.id} className="proc-row local-ai">{body}</div>;
              })}
            </section>
          )}
          <div className="rows" role="list">
            {items.slice(0, limit).map(({ d, snippet, sem }) => {
              const g = groupOf(d);
              const head = g && g !== lastGroup ? <div className="mhead" role="presentation">{g}</div> : null;
              lastGroup = g;
              const pinned = sets.pinned.has(d.id), archived = sets.archived.has(d.id), unread = isUnread(d);
              const preview = snippet && searching ? snippet : summaryOf(d);
              return (
                <Fragment key={d.id}>
                  {head}
                  <a className={"row" + (unread ? " unread" : "")} href={"#" + encodeURIComponent(d.id)} role="listitem" aria-current={current?.id === d.id}
                    onClick={(e) => { e.preventDefault(); open(d.id); }}>
                    <DocThumbnail d={d} />
                    <span className="main">
                      <span className="top">{unread && <span className="dot" aria-label="New" />}<span className="from">{hl(d.sender, q)}</span>{pinned && <span className="star" aria-label="Pinned">⭐</span>}<span className="date">{shortDate(d.date)}</span></span>
                      <span className="subj" style={{ display: "block" }}>{hl(d.title || "Untitled", q)}{d.legacy?.needsReview ? <> <span className="review">Needs review</span></> : null}</span>
                      {preview && <span className="prev">{hl(preview, q)}</span>}
                      <span className="tags">📎 {sem && <span className="tag sem">🧠 Similar meaning</span>}{archived && <span className="tag">🗄️ Archived</span>}{d.labels.map((l) => <span key={l} className="tag">{labelText(l, d)}</span>)}</span>
                    </span>
                    {view !== "trash" && <button type="button" className="row-act" aria-label={archived ? "Move back to 📂 All Documents" : "Archive"} title={archived ? "Move back to 📂 All Documents" : "Archive"}
                      onClick={(e) => { e.preventDefault(); e.stopPropagation(); void toggleArchive(d.id); }}>{archived ? "📂" : "🗄️"}</button>}
                  </a>
                </Fragment>
              );
            })}
          </div>
          {items.length > 0 && <div className="loadmore" ref={more}>{limit < items.length ? "Loading more…" : "That's everything."}</div>}
          {!items.length && (
            <div className="empty" data-testid="empty-state">
              <div className="big">{view === "trash" ? "🗑️" : "📭"}</div>
              <h2>No documents found</h2>
              {searching && hits === null ? <p>{act.downloading ? act.banner : "🧠 Searching…"}</p> : searching && idxState !== "ready" ? <p>{idx.busy || "🧠 Meaning search needs the search index for the selected model."}</p> : searchErr ? <p>⚠️ {searchErr}</p> : null}
              {searching && idxState === "rebuild" && !idx.busy && <button type="button" className="btn" onClick={() => { void rebuildIndex(live, (d) => ensureFull(d.id)).then((n) => { showToast(`✅ Search index rebuilt · ${n} documents`); setTick((x) => x + 1); }).catch((e) => showToast("❌ " + e.message)); }}>🔁 Rebuild search index</button>}
              <p>{docs.length ? "Try another word, or clear the filters." : sync.running ? "🔄 Loading your documents…" : storageConfigured() ? "Scan a document, or 🔄 Refresh." : "Set up ☁️ Storage in ⚙️ Settings, then scan a document."}</p>
              {filtersActive && <button type="button" className="btn" onClick={clearFilters}>Clear filters</button>}
              <button type="button" className="btn scan-cta" onClick={() => setPick(true)}>📷 Scan a document</button>
            </div>
          )}
        </section>

        <div className="splitter" aria-hidden="true"><span className="grip" /></div>
        <DocView doc={current} trashed={!!current && sets.trash.has(current.id)} trashAt={current ? us.trash[current.id]?.at : undefined}
          pinned={!!current && sets.pinned.has(current.id)} archived={!!current && sets.archived.has(current.id)} q={q}
          onClose={() => open(null)} onStep={step} canPrev={at > 0} canNext={at >= 0 && at < items.length - 1}
          onArchive={toggleArchive} toast={showToast} onScan={() => setPick(true)} onManageLabels={() => setSettingsAt("labels")} />
      </div>

      <button type="button" className="fab" aria-label="Add a document: scan or upload a PDF" data-testid="open-scan" onClick={() => setPick(true)}>📷<span className="fab-l">Scan</span></button>
      <button type="button" className="fab-set" aria-label="Settings" data-testid="open-settings" title="Settings" onClick={() => setSettingsAt("models")}>⚙️</button>
      <input ref={fileIn} type="file" hidden multiple accept="image/*,application/pdf,.pdf" onChange={(e) => { void onFiles(e.target.files); e.target.value = ""; }} />
      <input ref={camIn} type="file" hidden accept="image/*" capture="environment" onChange={(e) => { void onFiles(e.target.files); e.target.value = ""; }} />

      {pick && (
        <div className="lsheet" role="dialog" aria-modal="true" aria-labelledby="pick-title" onClick={(e) => e.target === e.currentTarget && setPick(false)}>
          <div className="lsheet-card pick-card">
            <div className="lsheet-head"><h2 id="pick-title">➕ Add a document</h2><button type="button" className="link-btn strong" onClick={() => setPick(false)}>Cancel</button></div>
            <div className="pick-body">
              <button type="button" className="pick-btn cam" onClick={() => camIn.current?.click()}>📷<span>Scan with camera<small>Snap one or more pages</small></span></button>
              <button type="button" className="pick-btn file" onClick={() => fileIn.current?.click()}>📄<span>Upload PDF / file<small>PDFs or photos from Files · each PDF = one document</small></span></button>
            </div>
          </div>
        </div>
      )}
      {drop && <div className="drop"><span>📂 Drop PDFs or photos to add them to All Documents<small>Each PDF becomes its own document</small></span></div>}
      {locked && <div className="authbar" role="alert"><span>🔒 Locked · unlock to load and save your documents.</span><span className="auth-btns"><button type="button" className="btn" onClick={() => location.reload()}>🔓 Unlock</button></span></div>}
      {toast && <div className="toast" role="status" aria-live="polite"><span>{toast.text}</span>{toast.undo && <button type="button" onClick={() => { const f = toast.undo!; setToast(null); f(); }}>Undo</button>}</div>}

      {crop && <div className="dm-full"><CropEditor files={crop} onCancel={() => setCrop(null)} onDone={async (pages) => {
        setCrop(null);
        await addDocument(pages.map((blob, i) => ({ blob, name: `page-${i + 1}.${blob.type === "image/webp" ? "webp" : "jpg"}`, kind: "image" as const })));
        showToast("📖 Reading it on this device…");
      }} /></div>}
      {settingsAt && <SettingsSheet start={settingsAt} onClose={() => setSettingsAt("")} />}
    </div>
  );
}

