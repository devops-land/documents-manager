import { describe, expect, it } from "vitest";
import { redact, sanitizeField } from "../../src/lib/privacy";

describe("redact", () => {
  it("hides IBANs in previews", () => {
    expect(redact("Pay to DE89 3704 0044 0532 0130 00 please")).toContain("IBAN ••••");
    expect(redact("Pay to DE89 3704 0044 0532 0130 00 please")).not.toMatch(/DE89/);
  });

  it("hides card numbers", () => {
    expect(redact("Card 4111 1111 1111 1111 charged")).toContain("•••• card");
  });

  it("leaves ordinary text alone", () => {
    expect(redact("Electricity bill for March")).toBe("Electricity bill for March");
  });
});

describe("sanitizeField", () => {
  it("strips IBANs and long digit runs from titles", () => {
    const out = sanitizeField("Invoice DE89370400440532013000 ref 123456789");
    expect(out).not.toMatch(/DE89/);
    expect(out).not.toMatch(/123456789/);
  });

  it("trims and caps length", () => {
    expect(sanitizeField("  Hello world  ")).toBe("Hello world");
    expect(sanitizeField("x".repeat(200)).length).toBeLessThanOrEqual(120);
  });
});
