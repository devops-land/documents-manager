/* ⭐ 🗄️ 🆕 🗑️ Per-user state shared with the original server version: state/user.json
     { v: 1, readUpTo, read: [id], pinned: [id], archived: [id], trash: {id: {at, labels}}, purged: {…}, updatedAt }
   Changes show right away and are written with a conditional PUT (If-Match), re-reading on conflict, so changes
   from other devices are merged, not lost. Nothing is kept on the device: the state is read from the bucket on unlock / 🔄 Refresh. */
import { useSyncExternalStore } from "react";
import { s3 } from "./files";

export interface UserState {
  readUpTo: number; read: string[]; pinned: string[]; archived: string[];
  trash: Record<string, { at: string; labels?: string[] }>; purged: Record<string, unknown>;
}
export type Op = { op: "pin" | "unpin" | "read" | "unread" | "archive" | "unarchive" | "trash" | "restore" | "readAll"; id: string; labels?: string[]; at?: string; n?: number };

const EMPTY: UserState = { readUpTo: 0, read: [], pinned: [], archived: [], trash: {}, purged: {} };
let st: UserState = EMPTY;
let pending: Op[] = [];
const ls = new Set<() => void>();
const emit = () => { st = { ...st }; ls.forEach((f) => f()); };
export const useUserState = () => useSyncExternalStore((f) => { ls.add(f); return () => ls.delete(f); }, () => st);
export const userState = () => st;

function clean(o: any): UserState {
  const ids = (a: unknown) => (Array.isArray(a) ? a.filter((x) => typeof x === "string") : []);
  return { readUpTo: Number.isInteger(o?.readUpTo) ? o.readUpTo : 0, read: ids(o?.read), pinned: ids(o?.pinned), archived: ids(o?.archived),
    trash: o?.trash && typeof o.trash === "object" ? o.trash : {}, purged: o?.purged && typeof o.purged === "object" ? o.purged : {} };
}
function apply(o: any, x: Op): any {
  const add = (k: string) => { o[k] = [...new Set([...(o[k] || []), x.id])]; };
  const del = (k: string) => { o[k] = (o[k] || []).filter((i: string) => i !== x.id); };
  if (x.op === "pin") add("pinned"); if (x.op === "unpin") del("pinned");
  if (x.op === "read") add("read"); if (x.op === "unread") del("read");
  if (x.op === "archive") add("archived"); if (x.op === "unarchive") del("archived");
  if (x.op === "trash") { o.trash = { ...(o.trash || {}), [x.id]: { at: x.at || new Date().toISOString(), labels: x.labels || [] } }; del("pinned"); }
  if (x.op === "restore") { const t = { ...(o.trash || {}) }; delete t[x.id]; o.trash = t; }
  if (x.op === "readAll") { o.readUpTo = Math.max(o.readUpTo || 0, x.n || 0); o.read = []; }
  return o;
}

export async function change(x: Op) {
  if (x.op === "trash" || x.op === "restore") x.at = x.at || new Date().toISOString();
  pending.push(x);
  st = clean(apply({ ...st }, x));
  emit();
  await flush().catch(() => {});
}

let flushing: Promise<void> | null = null;
/** Write pending changes (if any) and read the latest state. */
export function flush(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    const c = s3(); if (!c) return;
    const key = `${c.prefix}state/user.json`;
    for (let i = 0; i < 6; i++) {
      const cur = await c.getMaybe(key, true, i > 0);
      let o: any = {};
      try { o = cur ? JSON.parse(cur.text) : {}; } catch { o = {}; }
      const ops = pending.slice();
      if (ops.length) {
        for (const x of ops) apply(o, x);
        const next = { v: 1, ...o, updatedAt: new Date().toISOString() };
        if (!(await c.putIf(key, JSON.stringify(next), "application/json; charset=utf-8", cur?.etag || ""))) continue;
        pending = pending.slice(ops.length);
      }
      st = clean(o);
      for (const x of pending) st = clean(apply({ ...st }, x));
      emit();
      return;
    }
    throw new Error("could not save ⭐/🗄️/🗑️ changes (state/user.json kept changing); trying again later");
  })().finally(() => { flushing = null; });
  return flushing;
}
