import { describe, expect, it } from "vitest";
import {
  applySellerConditionRule,
  notedNewness,
  stripNewClaims,
} from "@/lib/seller-condition";
import { defaultEbayCondition } from "@/lib/listing-defaults";
import type { ListingResult } from "@/lib/types";

const listing = (over: Partial<ListingResult> = {}): ListingResult => ({
  title: "Sony WH-1000XM4 Headphones Black",
  description: "",
  condition: "EXCELLENT",
  condition_notes: "",
  ...over,
});

describe("notedNewness", () => {
  it("finds new in the seller's words", () => {
    expect(notedNewness("new")).toBe("new");
    expect(notedNewness("New, works great")).toBe("new");
    expect(notedNewness("brand new never used")).toBe("new");
    expect(notedNewness("it's new.")).toBe("new");
    expect(notedNewness("condition: new")).toBe("new");
    expect(notedNewness("NWT size M")).toBe("sealed");
    expect(notedNewness("new in box")).toBe("sealed");
    expect(notedNewness("Factory sealed")).toBe("sealed");
    expect(notedNewness("new with tags")).toBe("sealed");
    expect(notedNewness("unopened")).toBe("sealed");
    expect(notedNewness("NWOT")).toBe("other");
    expect(notedNewness("new without tags")).toBe("other");
    expect(notedNewness("open box, all accessories")).toBe("other");
  });
  it("does not read used wording as new", () => {
    expect(notedNewness("")).toBeNull();
    expect(notedNewness(undefined)).toBeNull();
    expect(notedNewness("like new")).toBeNull();
    expect(notedNewness("Like-new condition")).toBeNull();
    expect(notedNewness("not new, light wear")).toBeNull();
    expect(notedNewness("isn't new")).toBeNull();
    expect(notedNewness("almost new")).toBeNull();
    expect(notedNewness("new battery installed, tested works")).toBeNull();
    expect(notedNewness("not sealed")).toBeNull();
    expect(notedNewness("renewed")).toBeNull();
    expect(notedNewness("tested, works. 64gb")).toBeNull();
  });
});

describe("applySellerConditionRule", () => {
  it("lists an item as used when there are no notes, whatever the photos showed", () => {
    for (const grade of ["NEW_WITH_TAGS", "NEW_NO_TAGS", "NEW_WITH_DEFECTS"]) {
      const l = listing({ condition: grade });
      applySellerConditionRule(l, "");
      expect(l.condition).toBe("EXCELLENT");
      expect(l.condition_notes).toContain("do not say the item is new");
    }
  });
  it("lists as used when the notes don't say new", () => {
    const l = listing({
      condition: "NEW_WITH_TAGS",
      condition_notes: "Tags on.",
    });
    applySellerConditionRule(l, "like new, tested works");
    expect(l.condition).toBe("EXCELLENT");
    expect(l.condition_notes).toMatch(/^Tags on\. Listed as used/);
  });
  it("removes new claims from the title when it downgrades", () => {
    const l = listing({
      title: "NWT Nike Dri-FIT Running Shirt Mens M Black",
      condition: "NEW_WITH_TAGS",
    });
    applySellerConditionRule(l, "");
    expect(l.title).toBe("Nike Dri-FIT Running Shirt Mens M Black");
  });
  it("keeps the model's used grade and title when notes don't say new", () => {
    const l = listing({ condition: "FAIR" });
    applySellerConditionRule(l, "scratches on the band");
    expect(l.condition).toBe("FAIR");
    expect(l.title).toBe("Sony WH-1000XM4 Headphones Black");
    expect(l.condition_notes).toBe("");
  });
  it("defaults a missing grade to used", () => {
    const l = listing({ condition: undefined });
    applySellerConditionRule(l, "");
    expect(l.condition).toBe("EXCELLENT");
  });
  it("never changes for parts or not working", () => {
    const a = listing({ condition: "FOR_PARTS_OR_NOT_WORKING" });
    applySellerConditionRule(a, "new in box but does not power on");
    expect(a.condition).toBe("FOR_PARTS_OR_NOT_WORKING");
    const b = listing({ condition: "FOR_PARTS_OR_NOT_WORKING" });
    applySellerConditionRule(b, "");
    expect(b.condition).toBe("FOR_PARTS_OR_NOT_WORKING");
  });
  it("keeps a new grade when the notes say new", () => {
    const l = listing({ condition: "NEW_WITH_DEFECTS" });
    applySellerConditionRule(l, "sealed, box is dented");
    expect(l.condition).toBe("NEW_WITH_DEFECTS");
  });
  it("upgrades a used grade when the notes say new", () => {
    const a = listing({ condition: "EXCELLENT" });
    applySellerConditionRule(a, "New");
    expect(a.condition).toBe("NEW_WITH_TAGS");
    expect(a.condition_notes).toContain("notes say the item is new");
    const b = listing({ condition: "GOOD" });
    applySellerConditionRule(b, "NWOT");
    expect(b.condition).toBe("NEW_NO_TAGS");
  });
  it("maps the used default to eBay's used condition for the category", () => {
    const l = listing({ condition: "NEW_WITH_TAGS" });
    applySellerConditionRule(l, "");
    // General categories: Used (3000). Clothing: Pre-owned Excellent (2990).
    expect(
      defaultEbayCondition(l.condition, ["NEW", "USED_EXCELLENT", "USED_GOOD"]),
    ).toBe("USED_EXCELLENT");
    expect(
      defaultEbayCondition(l.condition, [
        "NEW",
        "PRE_OWNED_EXCELLENT",
        "USED_EXCELLENT",
      ]),
    ).toBe("PRE_OWNED_EXCELLENT");
  });
});

describe("stripNewClaims", () => {
  it("removes condition claims and keeps the rest", () => {
    expect(stripNewClaims("New LEGO Star Wars 75192 Sealed")).toBe(
      "LEGO Star Wars 75192",
    );
    expect(stripNewClaims("Apple AirPods Pro 2 Brand New in Box")).toBe(
      "Apple AirPods Pro 2",
    );
    expect(stripNewClaims("New Nike Air Max 90")).toBe("Nike Air Max 90");
    expect(stripNewClaims("NWOT Patagonia Fleece Jacket")).toBe(
      "Patagonia Fleece Jacket",
    );
  });
  it("keeps names that start with New", () => {
    expect(stripNewClaims("New Balance 990v5 Mens 10")).toBe(
      "New Balance 990v5 Mens 10",
    );
    expect(stripNewClaims("New Era 59FIFTY New York Yankees Cap")).toBe(
      "New Era 59FIFTY New York Yankees Cap",
    );
  });
});
