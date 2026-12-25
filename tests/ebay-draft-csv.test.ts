import { expect, it } from "vitest";
import { conditionOptions } from "@/lib/categories";
import { draftIssues } from "@/lib/client-review";
import {
  buildEbayDraftCsv,
  cleanPhotoUrls,
  conditionIdFor,
  descriptionHtml,
  EBAY_DRAFT_HEADER,
} from "@/lib/ebay-draft-csv";
import { staticCategory } from "@/lib/ebay/publish";
import type { ListingResult } from "@/lib/types";

const listing = (patch: Partial<ListingResult> = {}): ListingResult => ({
  title: 'Vintage "Pyrex" Bowl, 2.5 qt',
  description: "Clean bowl.\n\nNo chips, light wear.",
  suggested_price: "24.5",
  condition: "used",
  brand: "Pyrex",
  category: "other",
  ...patch,
});

it("writes eBay's draft template layout with one Draft row per item", () => {
  const csv = buildEbayDraftCsv([
    {
      sku: "K75-A",
      listing: listing(),
      categoryId: "88433",
      photoUrls: [
        "https://x.public.blob.vercel-storage.com/a-1.jpg",
        "https://x.public.blob.vercel-storage.com/a-2.png",
      ],
    },
  ]);
  const lines = csv.trimEnd().split("\r\n");
  expect(lines[0]).toMatch(/^#INFO,Version=0\.0\.2,Template= eBay-draft-listings-template_US/);
  expect(lines.slice(0, 4).every((l) => l.startsWith("#INFO") || l.startsWith('"#INFO'))).toBe(true);
  expect(lines[4].split(",")[0]).toBe(EBAY_DRAFT_HEADER[0]);
  expect(lines[4].split(",").length).toBe(EBAY_DRAFT_HEADER.length);
  // The exact columns of the template eBay hands out.
  expect(lines[4].split(",").slice(1, 11)).toEqual([
    "Custom label (SKU)",
    "Category ID",
    "Title",
    "UPC",
    "Price",
    "Quantity",
    "Item photo URL",
    "Condition ID",
    "Description",
    "Format",
  ]);
  const row = lines[5];
  expect(row.startsWith("Draft,K75-A,88433,")).toBe(true);
  expect(row).toContain('"Vintage ""Pyrex"" Bowl, 2.5 qt"');
  expect(row).toContain(",24.50,1,");
  expect(row).toContain(
    "https://x.public.blob.vercel-storage.com/a-1.jpg|https://x.public.blob.vercel-storage.com/a-2.png",
  );
  expect(row).toContain(",3000,");
  expect(row).toContain(",FixedPrice,Pyrex");
  expect(csv.charCodeAt(0)).toBe("#".charCodeAt(0));
});

it("maps condition grades to IDs most categories accept", () => {
  expect(conditionIdFor(listing({ condition: "new_with_tags" }))).toBe("1000");
  expect(conditionIdFor(listing({ condition: "New without tags" }))).toBe("1500");
  expect(conditionIdFor(listing({ condition: "like new" }))).toBe("3000");
  expect(conditionIdFor(listing({ condition: "GOOD" }))).toBe("3000");
  expect(conditionIdFor(listing({ condition: "for parts or not working" }))).toBe("7000");
});

it("keeps only https image links, at most 12", () => {
  const urls = Array.from({ length: 15 }, (_, i) => `https://h.com/${i}.jpg`);
  expect(cleanPhotoUrls([...urls, "http://h.com/x.jpg", "https://h.com/x"]).length).toBe(12);
  expect(cleanPhotoUrls(["http://h.com/x.jpg", "https://h.com/x"])).toEqual([]);
});

it("turns the description into safe HTML paragraphs", () => {
  expect(descriptionHtml(listing({ description: "A <b>\nB\n\nC", condition_notes: "Small scuff" }))).toBe(
    "<p>A &lt;b&gt;<br>B</p><p>C</p><p>Condition: Small scuff</p>",
  );
});

it("falls back to the static category map without eBay keys", () => {
  expect(staticCategory(listing({ category: "womens_dress" }))).toBe("63861");
  expect(staticCategory(listing({ category_id: "12345" }))).toBe("12345");
});

const book = (patch: Partial<ListingResult> = {}) =>
  listing({
    title: "Charles Dickens Five Novels",
    category: "book",
    condition: "EXCELLENT",
    brand: "Barnes & Noble",
    item_specifics: {
      Author: "Charles Dickens",
      Title: "Five Novels",
      Topic: "Classics | Literature",
      Department: "Men",
    },
    ...patch,
  });

it("grades books on eBay's book scale, never Used or without tags", () => {
  expect(conditionIdFor(book())).toBe("4000");
  expect(conditionIdFor(book({ condition: "NEW_NO_TAGS" }))).toBe("2750");
  expect(conditionIdFor(book({ condition: "NEW_WITH_TAGS" }))).toBe("1000");
  expect(conditionIdFor(book({ condition: "FAIR" }))).toBe("6000");
  expect(
    conditionIdFor(book({ condition: "FOR_PARTS_OR_NOT_WORKING" })),
  ).toBe("");
  const labels = conditionOptions("book").map((c) => c.label).join();
  expect(labels).not.toMatch(/tags|pre-owned/i);
});

it("exports item specifics as columns, blank for items without them", () => {
  const items = [book(), listing({ category: "womens_top", size: "M" })];
  const lines = buildEbayDraftCsv(
    items.map((l, i) => ({
      sku: `S${i}`,
      listing: l,
      categoryId: staticCategory(l),
      photoUrls: [],
    })),
  )
    .trimEnd()
    .split("\r\n");
  const header = lines[4].split(",");
  const at = (line: string, name: string) => {
    const cells = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!;
    return cells[header.indexOf(name)].replace(/,$/, "");
  };
  expect(at(lines[5], "Category ID")).toBe("261186");
  expect(at(lines[5], "C:Author")).toBe("Charles Dickens");
  expect(at(lines[5], "C:Book Title")).toBe("Five Novels");
  expect(at(lines[5], "C:Topic")).toBe("Classics|Literature");
  expect(at(lines[5], "C:Department")).toBe("");
  expect(at(lines[6], "C:Author")).toBe("");
  expect(at(lines[6], "C:Size")).toBe("M");
  expect(at(lines[6], "C:Department")).toBe("Women");
});

it("needs no eBay category or policies when the item goes out by CSV", () => {
  const g = {
    id: "g",
    sku: "A-1",
    name: "Book",
    photoIds: ["p"],
    status: "done" as const,
    listing: book(),
  };
  expect(draftIssues(g, true)).toEqual([]);
  expect(draftIssues(g).length).toBeGreaterThan(0);
});

it("does not call an item new in the description when its condition is not new", () => {
  const notes = "Brand new and unused. Small crease on the back cover.";
  const used = descriptionHtml(
    book({ condition: "NEW_NO_TAGS", condition_notes: notes }),
  );
  expect(used).not.toMatch(/brand new/i);
  expect(used).toContain("Condition: Small crease on the back cover.");
  expect(
    descriptionHtml(book({ condition: "NEW_WITH_TAGS", condition_notes: notes })),
  ).toContain("Brand new and unused.");
  expect(
    descriptionHtml(book({ condition_notes: "Like new, light shelf wear." })),
  ).toContain("Like new, light shelf wear.");
});
