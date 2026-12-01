/* 💾 What this app keeps in the browser (IndexedDB): only the settings and the encrypted S3 keys (lib/vault.ts).
   Documents, their files and the search index are NOT stored on the device: they are read from the bucket when
   needed (lib/store.ts). AI models are cached separately by their libraries. */
const DB = "documents-manager";
const VERSION = 1;
let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      // "docs" / "files" are only kept so older versions' data can be cleared (cleanupOldData)
      if (!d.objectStoreNames.contains("docs")) d.createObjectStore("docs", { keyPath: "id" });
      if (!d.objectStoreNames.contains("files")) d.createObjectStore("files");
      if (!d.objectStoreNames.contains("kv")) d.createObjectStore("kv");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}
async function store(name: string, mode: IDBTransactionMode = "readonly") {
  return (await db()).transaction(name, mode).objectStore(name);
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  return (await req((await store("kv")).get(key))) as T | undefined;
}
export async function kvSet(key: string, value: unknown): Promise<void> {
  await req((await store("kv", "readwrite")).put(value, key));
}
export async function kvDelete(key: string): Promise<void> {
  await req((await store("kv", "readwrite")).delete(key));
}

export const loadSettingsFile = async () => (await kvGet<Record<string, unknown>>("settings")) || {};
export const saveSettingsFile = (s: unknown) => kvSet("settings", s);

/** Remove documents, files and caches that earlier versions (with local sync) kept on the device. */
export async function cleanupOldData() {
  try {
    await req((await store("docs", "readwrite")).clear());
    await req((await store("files", "readwrite")).clear());
    for (const k of ["syncState", "userState", "userStateOps", "vectors", "sharedBase", "kept"]) await kvDelete(k);
  } catch { /* nothing to clear */ }
  try { if ("caches" in self) for (const c of ["dm-files", "dm-thumbs"]) await caches.delete(c); } catch { /* ignore */ }
  // metadata models used to be kept in IndexedDB; they now live in Cache Storage (webllm/*): free the old copies
  try { for (const n of ["webllm/model", "webllm/config", "webllm/wasm"]) indexedDB.deleteDatabase(n); } catch { /* ignore */ }
}
