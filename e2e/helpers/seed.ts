/* Seed IndexedDB settings + encrypted vault for e2e (low PBKDF2 iterations for speed). */
import type { Page } from "@playwright/test";
import { FAKE_BUCKET, FAKE_ENDPOINT, FAKE_REGION } from "./fakeS3";

const DB = "documents-manager";
const TEST_PASSWORD = "test-password-123";
const TEST_ACCESS = "AKIA_TEST_KEY_0001";
const TEST_SECRET = "test-secret-key-value";

export { TEST_PASSWORD };

async function openKv(page: Page) {
  return page.evaluate(async (dbName) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(dbName, 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains("kv")) d.createObjectStore("kv");
        if (!d.objectStoreNames.contains("docs")) d.createObjectStore("docs", { keyPath: "id" });
        if (!d.objectStoreNames.contains("files")) d.createObjectStore("files");
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    return dbName;
  }, DB);
}

export async function seedStorageSettings(page: Page) {
  await openKv(page);
  await page.evaluate(async ({ dbName, endpoint, bucket, region }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(dbName, 1);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const settings = {
      ocr: { phone: "ppocr-v6t", laptop: "ppocr-v6t" },
      ocrPages: 5,
      // Keep LLM/search keys valid but e2e blocks their downloads; OCR uses the bundled tiny engine.
      metaModels: { title: "qwen25-0.5b", from: "qwen25-0.5b", date: "qwen25-0.5b", labels: "qwen25-0.5b" },
      metaPages: 5,
      prompts: { title: "", from: "", date: "", labels: "" },
      labels: [{ name: "Finance", emoji: "💶" }],
      recipientNames: "",
      searchModel: "granite-311m",
      s3: { endpoint, region, bucket, prefix: "", pathStyle: true },
      sources: { huggingFace: "https://huggingface.co", webllmLibs: "https://example.invalid/libs" },
      debug: false,
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put(settings, "settings");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }, { dbName: DB, endpoint: FAKE_ENDPOINT, bucket: FAKE_BUCKET, region: FAKE_REGION });
}

export async function seedVault(page: Page, password = TEST_PASSWORD) {
  await openKv(page);
  await page.evaluate(async ({ dbName, password, accessKeyId, secretAccessKey }) => {
    const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const iterations = 1000; // fast for tests; production uses 600_000
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations },
      base,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt"],
    );
    const data = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        key,
        new TextEncoder().encode(JSON.stringify({ accessKeyId, secretAccessKey })),
      ),
    );
    const sealed = {
      v: 1,
      kdf: "PBKDF2-SHA256",
      iterations,
      salt: b64(salt),
      iv: b64(iv),
      data: b64(data),
      keyIdHint: "…" + accessKeyId.slice(-4),
    };
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(dbName, 1);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put(sealed, "vault");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }, { dbName: DB, password, accessKeyId: TEST_ACCESS, secretAccessKey: TEST_SECRET });
}

/** Block Hugging Face / MLC model downloads so e2e stays offline for AI assets. */
export async function blockModelDownloads(page: Page) {
  await page.route(/huggingface\.co|hf\.co|mlc-ai|raw\.githubusercontent\.com\/mlc-ai/, (route) =>
    route.fulfill({ status: 503, body: "blocked in e2e" }),
  );
}
