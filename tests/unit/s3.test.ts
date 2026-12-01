import { describe, expect, it } from "vitest";
import { cleanEtag, S3 } from "../../src/lib/s3";

describe("cleanEtag", () => {
  it("strips quotes and weak prefixes", () => {
    expect(cleanEtag('"abc"')).toBe("abc");
    expect(cleanEtag('W/"abc"')).toBe("abc");
    expect(cleanEtag("  abc  ")).toBe("abc");
  });
});

describe("S3 URL building", () => {
  const keys = { accessKeyId: "AKIA", secretAccessKey: "secret" };

  it("builds path-style bases", () => {
    const c = new S3(
      { endpoint: "https://s3.test.local", region: "auto", bucket: "docs", prefix: "mail", pathStyle: true },
      keys,
    );
    expect(c.prefix).toBe("mail/");
  });

  it("rejects non-https remote endpoints", () => {
    expect(
      () => new S3({ endpoint: "http://evil.example", region: "auto", bucket: "b", prefix: "", pathStyle: true }, keys),
    ).toThrow(/https/i);
  });

  it("allows http on localhost", () => {
    expect(
      () => new S3({ endpoint: "http://127.0.0.1:9000", region: "us-east-1", bucket: "b", prefix: "", pathStyle: true }, keys),
    ).not.toThrow();
  });
});
