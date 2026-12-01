import { describe, expect, it } from "vitest";
import { fromStored, ID_RE, toStored } from "../../src/lib/storageformat";
import type { DocMeta } from "../../src/lib/types";

describe("ID_RE", () => {
  it("accepts stable document ids", () => {
    expect(ID_RE.test("m1abc2d-x7k3")).toBe(true);
    expect(ID_RE.test("doc-electricity")).toBe(true);
  });

  it("rejects empty or unsafe ids", () => {
    expect(ID_RE.test("")).toBe(false);
    expect(ID_RE.test("-bad")).toBe(false);
    expect(ID_RE.test("Has Caps")).toBe(false);
  });
});

describe("fromStored / toStored", () => {
  it("round-trips core fields and preserves unknown legacy keys", () => {
    const stored = {
      id: "doc-1",
      title: "Electricity bill",
      sender: "City Power",
      date: "2026-03-01",
      labels: ["Finance"],
      ocrPages: ["page one"],
      files: { pages: ["files/doc-1/page-1.webp"] },
      pageCount: 1,
      createdAt: "2026-03-02T10:00:00.000Z",
      updatedAt: "2026-03-02T10:05:00.000Z",
      customNote: "keep me",
    };
    const doc = fromStored(stored, new Map([["files/doc-1/page-1.webp", 1200]]));
    expect(doc.title).toBe("Electricity bill");
    expect(doc.sender).toBe("City Power");
    expect(doc.date).toBe("2026-03-01");
    expect(doc.files[0]?.name).toBe("page-1.webp");
    expect(doc.legacy?.customNote).toBe("keep me");

    const back = toStored(doc, () => "💶");
    expect(back.title).toBe("Electricity bill");
    expect(back.customNote).toBe("keep me");
    expect(back.dateLabel).toBe("1 March 2026");
  });

  it("maps old single ocr string to ocrPages", () => {
    const doc = fromStored({ id: "a", ocr: "whole text", files: {} }, new Map());
    expect(doc.ocrPages).toEqual(["whole text"]);
  });

  it("writes empty date without inventing a label", () => {
    const d: DocMeta = {
      id: "x",
      createdAt: Date.parse("2026-01-01T00:00:00.000Z"),
      updatedAt: Date.parse("2026-01-01T00:00:00.000Z"),
      title: "Untitled",
      sender: "",
      date: "",
      labels: [],
      files: [],
      ocrPages: [],
      status: "ready",
    };
    expect(toStored(d, () => "🏷️").dateLabel).toBe("");
  });
});
