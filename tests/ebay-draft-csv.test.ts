import { expect, it } from "vitest";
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
