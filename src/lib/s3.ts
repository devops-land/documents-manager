/* ☁️ Minimal S3 client for the browser (SigV4 via aws4fetch). Works with AWS S3, Cloudflare R2, MinIO, Backblaze B2,
   Wasabi and other S3-compatible services. The bucket must allow CORS from the app's origin (see README). */
import { AwsClient } from "aws4fetch";
import type { S3Keys } from "./vault";

export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  pathStyle: boolean;
}

export interface ListedObject {
  key: string;
  etag: string;
  size: number;
}

/** ETag without quotes or a weak W/ prefix (put back as a strong, quoted ETag in If-Match). */
export const cleanEtag = (e: string | null | undefined) => String(e || "").trim().replace(/^W\//i, "").replace(/"/g, "");

export class S3 {
  private aws: AwsClient;
  private base: string;
  readonly prefix: string;

  constructor(cfg: S3Config, keys: S3Keys) {
    const ep = new URL(cfg.endpoint.trim());
    if (ep.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(ep.hostname)) throw new Error("The S3 endpoint must use https.");
    const bucket = cfg.bucket.trim();
    if (!bucket) throw new Error("Bucket name is missing.");
    const root = ep.origin + ep.pathname.replace(/\/+$/, "");
    this.base = cfg.pathStyle ? `${root}/${encodeURIComponent(bucket)}` : `${ep.protocol}//${bucket}.${ep.host}${ep.pathname.replace(/\/+$/, "")}`;
    this.aws = new AwsClient({ accessKeyId: keys.accessKeyId, secretAccessKey: keys.secretAccessKey, service: "s3", region: cfg.region.trim() || "auto" });
    const p = cfg.prefix.trim().replace(/^\/+|\/+$/g, "");
    this.prefix = p ? p + "/" : "";
  }

  private url(key: string) {
    return this.base + "/" + key.split("/").map(encodeURIComponent).join("/");
  }

  private async send(method: string, url: string, body?: BodyInit, type?: string, extra?: Record<string, string>, allow: number[] = []): Promise<Response> {
    const headers: Record<string, string> = { ...(extra || {}) };
    if (type) headers["content-type"] = type;
    let r: Response;
    try {
      // no-store: shared JSON (labels, state, settings) must never come from the browser's HTTP cache, or its ETag is stale
      r = await this.aws.fetch(url, { method, body, headers, cache: "no-store" });
    } catch (e) {
      throw new Error(`${method} failed: ${(e as Error).message}. Check the bucket's CORS rule (see README).`);
    }
    if (!r.ok && !(method === "DELETE" && r.status === 404) && !allow.includes(r.status)) {
      const text = (await r.text().catch(() => "")).slice(0, 300);
      throw new Error(`${method} ${new URL(url).pathname}: HTTP ${r.status} ${text}`);
    }
    return r;
  }

  async list(prefix: string): Promise<ListedObject[]> {
    const out: ListedObject[] = [];
    let token = "";
    for (;;) {
      const q = new URLSearchParams({ "list-type": "2", prefix });
      if (token) q.set("continuation-token", token);
      const r = await this.send("GET", `${this.base}/?${q}`);
      const xml = new DOMParser().parseFromString(await r.text(), "application/xml");
      for (const c of Array.from(xml.getElementsByTagName("Contents"))) {
        const get = (t: string) => c.getElementsByTagName(t)[0]?.textContent || "";
        out.push({ key: get("Key"), etag: cleanEtag(get("ETag")), size: Number(get("Size")) || 0 });
      }
      const truncated = xml.getElementsByTagName("IsTruncated")[0]?.textContent === "true";
      token = xml.getElementsByTagName("NextContinuationToken")[0]?.textContent || "";
      if (!truncated || !token) break;
    }
    return out;
  }

  /** GET as a streaming Response; null when the object does not exist. */
  async open(key: string): Promise<Response | null> {
    const r = await this.send("GET", this.url(key), undefined, undefined, undefined, [404]);
    if (r.status === 404) { await r.body?.cancel().catch(() => {}); return null; }
    return r;
  }

  async get(key: string): Promise<Blob> {
    return (await this.send("GET", this.url(key))).blob();
  }

  /** Returns the new ETag (needs `ETag` in the bucket's CORS ExposeHeaders). */
  async put(key: string, body: Blob | string, type: string): Promise<string> {
    const r = await this.send("PUT", this.url(key), body, type);
    return cleanEtag(r.headers.get("etag"));
  }

  /** GET that returns null for a missing object, plus the ETag (for read-modify-write of shared JSON). */
  async getMaybe(key: string, needEtag = true, fromList = false): Promise<{ text: string; etag: string } | null> {
    const r = await this.send("GET", this.url(key), undefined, undefined, undefined, [404]);
    if (r.status === 404) return null;
    const text = await r.text();
    const raw = r.headers.get("etag") || "";
    let etag = cleanEtag(raw);
    // Use the ETag from a listing when the GET's is not usable for a conditional PUT:
    // - missing: the bucket's CORS rule does not expose it (the PUT would send "If-None-Match: *" → always 412);
    // - weak (W/"…"): the response was compressed on the way (Cloudflare does this for larger JSON such as
    //   index/fresh.json). If-Match uses strong comparison, so a weak ETag never matches → always 412;
    // - fromList: a retry after a 412, in case a proxy changed the header in any other way.
    if ((!etag || fromList || /^W\//i.test(raw.trim())) && needEtag) etag = (await this.list(key)).find((o) => o.key === key)?.etag || etag;
    return { text, etag };
  }

  /** Conditional PUT: only if the object still has `etag` (or does not exist yet when etag is ""). False on conflict. */
  async putIf(key: string, body: Blob | string, type: string, etag: string): Promise<boolean> {
    const cond: Record<string, string> = etag ? { "if-match": `"${etag}"` } : { "if-none-match": "*" };
    const r = await this.send("PUT", this.url(key), body, type, cond, [412]);
    return r.status !== 412;
  }

  async del(key: string): Promise<void> {
    await this.send("DELETE", this.url(key));
  }
}
