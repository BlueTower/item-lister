import { describe, expect, it } from "vitest";
import { shouldAutoApply, summarizeSold } from "@/lib/sold-pricing";

const at = "2026-12-16T00:00:00.000Z";
const none = new Set<string>();

describe("bundle pricing", () => {
  it("adds up each item's own price instead of clamping to one item's comps", () => {
    const r = summarizeSold(
      {
        identified: "Apple 96W USB-C adapter + USB-C to MagSafe 3 cable (2 m)",
        confidence: 70,
        recommended_price: 20,
        items: [
          { name: "96W USB-C Power Adapter", recommended_price: 55 },
          { name: "USB-C to MagSafe 3 Cable", recommended_price: 30 },
        ],
        sources: [
          { title: "96W sealed", price: 52, kind: "sold", item: "96W USB-C Power Adapter" },
          { title: "96W new", price: 61, kind: "sold", item: "96W USB-C Power Adapter" },
          { title: "MagSafe 3 2m", price: 20, kind: "sold", item: "USB-C to MagSafe 3 Cable" },
          { title: "MagSafe 3 2m new", price: 34, kind: "sold", item: "usb-c to magsafe 3 cable" },
          { title: "bundle open box", price: 49.95, kind: "asking", item: "bundle" },
        ],
      },
      none,
      at,
    );
    expect(r.ok).toBe(true);
    expect(r.components?.map((c) => c.recommended)).toEqual([55, 30]);
    expect(r.recommended).toBe(85);
    expect(r.low).toBe(72);
    expect(r.high).toBe(95);
    expect(r.confidence).toBe(70);
    expect(shouldAutoApply(r)).toBe(true);
  });

  it("keeps each item's price inside that item's own comps", () => {
    const r = summarizeSold(
      {
        confidence: 80,
        items: [
          { name: "adapter", recommended_price: 200 },
          { name: "cable", recommended_price: 5 },
        ],
        sources: [
          { title: "a", price: 40, kind: "sold", item: "adapter" },
          { title: "b", price: 60, kind: "sold", item: "adapter" },
          { title: "c", price: 15, kind: "sold", item: "cable" },
          { title: "d", price: 25, kind: "sold", item: "cable" },
        ],
      },
      none,
      at,
    );
    expect(r.recommended).toBe(75);
  });

  it("never auto-applies when one item had no comps", () => {
    const r = summarizeSold(
      {
        confidence: 90,
        items: [
          { name: "adapter", recommended_price: 55 },
          { name: "cable", recommended_price: 30 },
        ],
        sources: [
          { title: "a", price: 52, kind: "sold", item: "adapter" },
          { title: "b", price: 58, kind: "sold", item: "adapter" },
        ],
      },
      none,
      at,
    );
    expect(r.recommended).toBe(85);
    expect(r.low).toBeUndefined();
    expect(shouldAutoApply(r)).toBe(false);
  });

  it("does not auto-apply a price clamped far below the model's own figure", () => {
    const r = summarizeSold(
      {
        confidence: 80,
        recommended_price: 70,
        sources: [
          { title: "cable", price: 6.56, kind: "sold" },
          { title: "cable", price: 20, kind: "sold" },
        ],
      },
      none,
      at,
    );
    expect(r.recommended).toBe(20);
    expect(shouldAutoApply(r)).toBe(false);
  });

  it("treats a single item as before", () => {
    const r = summarizeSold(
      {
        confidence: 80,
        recommended_price: 30,
        items: [],
        sources: [
          { title: "a", price: 28, kind: "sold" },
          { title: "b", price: 34, kind: "sold" },
        ],
      },
      none,
      at,
    );
    expect(r.components).toBeUndefined();
    expect(r.recommended).toBe(30);
  });
});
