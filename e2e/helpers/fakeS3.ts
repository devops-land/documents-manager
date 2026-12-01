/* In-memory S3 for Playwright: intercepts SigV4 browser requests to a fixed endpoint. */
import type { Page, Route } from "@playwright/test";

export const FAKE_ENDPOINT = "https://s3.test.local";
export const FAKE_BUCKET = "docs-test";
export const FAKE_REGION = "auto";

export type FakeObject = { body: string | Uint8Array; contentType: string; etag: string };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, DELETE, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Expose-Headers": "ETag, etag",
  // App serves COEP require-corp; cross-origin S3 responses must opt in.
  "Cross-Origin-Resource-Policy": "cross-origin",
};

export class FakeBucket {
  objects = new Map<string, FakeObject>();

  put(key: string, body: string | Uint8Array | Buffer, contentType = "application/octet-stream") {
    const etag = `"etag-${this.objects.size + 1}-${key.length}"`;
    // Keep JSON as string so tests can read it back with json().
    const stored: string | Uint8Array =
      typeof body === "string" ? body
        : /json/i.test(contentType) ? Buffer.from(body).toString("utf8")
          : body instanceof Buffer ? new Uint8Array(body) : body;
    this.objects.set(key, { body: stored, contentType, etag });
    return etag;
  }

  seedMeta(docs: { id: string; title: string; sender?: string; date?: string; labels?: string[] }[]) {
    for (const d of docs) {
      const meta = {
        id: d.id,
        title: d.title,
        sender: d.sender || "",
        date: d.date || "",
        labels: d.labels || [],
        ocrPages: ["Sample OCR text for " + d.title],
        files: { pages: [] as string[] },
        pageCount: 1,
        createdAt: "2026-01-15T10:00:00.000Z",
        updatedAt: "2026-01-15T10:00:00.000Z",
      };
      this.put(`meta/${d.id}.json`, JSON.stringify(meta), "application/json; charset=utf-8");
    }
    this.put("state/user.json", JSON.stringify({ v: 1, trash: {}, purged: {}, read: [], pinned: [], archived: [], readUpTo: 0, updatedAt: new Date().toISOString() }), "application/json; charset=utf-8");
    this.put("config/labels.json", JSON.stringify({ v: 1, labels: { Finance: "💶", Housing: "🏠" }, updatedAt: new Date().toISOString() }), "application/json; charset=utf-8");
  }

  json(key: string): Record<string, unknown> | null {
    const o = this.objects.get(key);
    if (!o || typeof o.body !== "string") return null;
    try { return JSON.parse(o.body); } catch { return null; }
  }
}

function listXml(prefix: string, objects: Map<string, FakeObject>) {
  const contents = [...objects.entries()]
    .filter(([k]) => k.startsWith(prefix))
    .map(([k, o]) => `<Contents><Key>${escapeXml(k)}</Key><ETag>${o.etag}</ETag><Size>${typeof o.body === "string" ? o.body.length : o.body.byteLength}</Size></Contents>`)
    .join("");
  return `<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`;
}

function escapeXml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function objectKeyFromUrl(url: URL): { list: boolean; key: string } {
  // Path-style: https://s3.test.local/docs-test[/key]?list-type=2&prefix=
  const parts = url.pathname.replace(/^\/+/, "").split("/");
  const bucket = parts[0];
  if (bucket !== FAKE_BUCKET) return { list: false, key: "" };
  const key = parts.slice(1).map(decodeURIComponent).join("/");
  if (url.searchParams.has("list-type")) return { list: true, key: url.searchParams.get("prefix") || "" };
  return { list: false, key };
}

export async function installFakeS3(page: Page, bucket: FakeBucket) {
  await page.route((url) => url.href.startsWith(FAKE_ENDPOINT), async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method().toUpperCase();

    if (method === "OPTIONS") {
      return route.fulfill({ status: 204, body: "", headers: CORS });
    }

    const { list, key } = objectKeyFromUrl(url);

    if (method === "GET" && list) {
      const prefix = url.searchParams.get("prefix") || "";
      return route.fulfill({
        status: 200,
        contentType: "application/xml",
        body: listXml(prefix, bucket.objects),
        headers: CORS,
      });
    }

    if (method === "GET" || method === "HEAD") {
      const obj = bucket.objects.get(key);
      if (!obj) return route.fulfill({ status: 404, body: "NoSuchKey", headers: CORS });
      if (method === "HEAD") {
        return route.fulfill({
          status: 200,
          headers: { ...CORS, ETag: obj.etag, "Content-Type": obj.contentType },
          body: "",
        });
      }
      return route.fulfill({
        status: 200,
        contentType: obj.contentType,
        body: typeof obj.body === "string" ? obj.body : Buffer.from(obj.body),
        headers: { ...CORS, ETag: obj.etag },
      });
    }

    if (method === "PUT") {
      const headers = req.headers();
      const ifMatch = headers["if-match"]?.replace(/"/g, "");
      const ifNone = headers["if-none-match"];
      const existing = bucket.objects.get(key);
      if (ifNone === "*" && existing) {
        return route.fulfill({ status: 412, body: "Precondition Failed", headers: CORS });
      }
      if (ifMatch && (!existing || existing.etag.replace(/"/g, "") !== ifMatch)) {
        return route.fulfill({ status: 412, body: "Precondition Failed", headers: CORS });
      }
      const body = req.postDataBuffer() || Buffer.from("");
      const type = headers["content-type"] || "application/octet-stream";
      const etag = bucket.put(key, body, type);
      return route.fulfill({
        status: 200,
        body: "",
        headers: { ...CORS, ETag: etag },
      });
    }

    if (method === "DELETE") {
      bucket.objects.delete(key);
      return route.fulfill({ status: 204, body: "", headers: CORS });
    }

    return route.fulfill({ status: 405, body: "Method Not Allowed", headers: CORS });
  });
}
