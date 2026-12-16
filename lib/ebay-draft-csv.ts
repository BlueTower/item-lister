import type { ListingResult } from "@/lib/types";

// eBay Seller Hub "draft listings" bulk-upload file (Seller Hub > Reports >
// Uploads). Each row becomes an unpublished draft in the seller's eBay account;
// nothing goes live until the seller opens the draft and lists it. This is the
// stopgap for when the eBay API keys aren't available: no API calls, no
// browser automation, the seller uploads the file themselves.
//
// Layout matches eBay's eBay-draft-listings-template_US (Version 0.0.2): four
// #INFO rows, then the Action(...) header row, then one "Draft" row per item.

export const EBAY_DRAFT_HEADER = [
  "Action(SiteID=US|Country=US|Currency=USD|Version=1193|CC=UTF-8)",
  "Custom label (SKU)",
  "Category ID",
  "Title",
  "UPC",
  "Start price",
  "Quantity",
  "Item photo URL",
  "Condition ID",
  "Description",
  "Format",
  "C:Brand",
] as const;

const INFO_ROWS: string[][] = [
  ["#INFO", "Version=0.0.2", "Template= eBay-draft-listings-template_US"],
  [
    "#INFO Action and Category ID are required fields. 1) Set Action to Draft 2) Please find the category ID for your listings here: https://pages.ebay.com/sellerinformation/news/categorychanges.html",
  ],
  [
    "#INFO After you've successfully uploaded your draft from the Seller Hub Reports tab, complete your drafts to active listings here: https://www.ebay.com/sh/lst/drafts",
  ],
  ["#INFO"],
];

// Seller Hub Reports takes at most 12 photo URLs per listing.
export const MAX_CSV_PHOTOS = 12;

export interface DraftCsvItem {
  sku: string;
  listing: ListingResult;
  photoUrls: string[];
  categoryId: string;
}

function cell(value: unknown): string {
  const s = value == null ? "" : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function row(values: unknown[]): string {
  const padded = [...values];
  while (padded.length < EBAY_DRAFT_HEADER.length) padded.push("");
  return padded.map(cell).join(",");
}

// Numeric eBay condition ID from the listing's condition grade. Only IDs that
// almost every category accepts: any used grade maps to 3000 ("Used" /
// "Pre-owned"), which the seller can refine on the draft.
export function conditionIdFor(listing: ListingResult): string {
  const c = `${listing.ebay_condition || ""} ${listing.condition || ""}`
    .toUpperCase()
    .replace(/['’]/g, "")
    .replace(/[^A-Z0-9]+/g, "_");
  if (/FOR_PARTS|NOT_WORKING/.test(c)) return "7000";
  if (/NEW_WITH_DEFECTS/.test(c)) return "1750";
  if (/NEW_(NO|WITHOUT)_(TAGS|BOX)|NEW_OTHER|OPEN_BOX/.test(c)) return "1500";
  if (/(^|_)(NEW|NWT|NEW_WITH_TAGS|NEW_WITH_BOX)(_|$)/.test(c) && !/LIKE_NEW/.test(c))
    return "1000";
  return "3000";
}

function priceFor(listing: ListingResult): string {
  const raw = listing.suggested_price;
  const n = typeof raw === "string" ? parseFloat(raw.replace(/[^0-9.]/g, "")) : raw;
  return n === undefined || !Number.isFinite(n) || n <= 0 ? "" : n.toFixed(2);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// eBay renders the description as HTML, so keep the paragraph breaks.
export function descriptionHtml(listing: ListingResult): string {
  const parts = [listing.description || ""];
  const notes = (listing.condition_notes || "").trim();
  if (notes && !(listing.description || "").includes(notes))
    parts.push(`Condition: ${notes}`);
  return parts
    .join("\n\n")
    .trim()
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function brandFor(listing: ListingResult): string {
  const b = (listing.brand || listing.item_specifics?.Brand || "").trim();
  return /^(unbranded|unknown|n\/?a|none|see )/i.test(b) ? "" : b;
}

// Only https URLs ending in an image extension; eBay rejects anything else.
export function cleanPhotoUrls(urls: string[]): string[] {
  return urls
    .filter((u) => /^https:\/\/[^\s|]+\.(jpe?g|png|webp)$/i.test(u))
    .slice(0, MAX_CSV_PHOTOS);
}

export function buildEbayDraftCsv(items: DraftCsvItem[]): string {
  const lines = INFO_ROWS.map(row);
  lines.push(EBAY_DRAFT_HEADER.map(cell).join(","));
  for (const item of items) {
    const l = item.listing;
    lines.push(
      row([
        "Draft",
        item.sku.slice(0, 50),
        item.categoryId,
        (l.title || "").slice(0, 80),
        "",
        priceFor(l),
        1,
        cleanPhotoUrls(item.photoUrls).join("|"),
        conditionIdFor(l),
        descriptionHtml(l),
        "FixedPrice",
        brandFor(l),
      ]),
    );
  }
  // UTF-8 is declared in the Action header (CC=UTF-8). No BOM, so the first
  // cell stays a clean "#INFO".
  return lines.join("\r\n") + "\r\n";
}
