import { conditionGrade, isClothing, isGradedMedia } from "@/lib/categories";
import { notedNewness } from "@/lib/seller-condition";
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
  // Not "Start price": eBay's help page says that, but the template eBay hands
  // out says "Price", and an unknown header leaves the draft with no price.
  "Price",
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

function row(values: unknown[], width: number): string {
  const padded = [...values];
  while (padded.length < width) padded.push("");
  return padded.map(cell).join(",");
}

// Numeric eBay condition ID from the listing's condition grade. Only IDs that
// almost every category accepts: any used grade maps to 3000 ("Used" /
// "Pre-owned"), which the seller can refine on the draft. Books, music, movies
// and games have their own scale with no "Used".
const MEDIA_CONDITION_IDS: Record<string, string> = {
  NEW_WITH_TAGS: "1000",
  NEW_NO_TAGS: "2750",
  VERY_GOOD: "4000",
  GOOD: "5000",
  FAIR: "6000",
};
export function conditionIdFor(listing: ListingResult): string {
  if (isGradedMedia(listing.category))
    // Blank (the seller picks on the draft) when the scale has no match.
    return (
      MEDIA_CONDITION_IDS[
        conditionGrade(listing.category, listing.condition)
      ] ?? ""
    );
  const c = `${listing.ebay_condition || ""} ${listing.condition || ""}`
    .toUpperCase()
    .replace(/['’]/g, "")
    .replace(/[^A-Z0-9]+/g, "_");
  if (/FOR_PARTS|NOT_WORKING/.test(c)) return "7000";
  if (/NEW_WITH_DEFECTS/.test(c)) return "1750";
  if (/NEW_(NO|WITHOUT)_(TAGS|BOX)|NEW_OTHER|OPEN_BOX/.test(c)) return "1500";
  if (
    /(^|_)(NEW|NWT|NEW_WITH_TAGS|NEW_WITH_BOX)(_|$)/.test(c) &&
    !/LIKE_NEW/.test(c)
  )
    return "1000";
  return "3000";
}

function priceFor(listing: ListingResult): string {
  const raw = listing.suggested_price;
  const n =
    typeof raw === "string" ? parseFloat(raw.replace(/[^0-9.]/g, "")) : raw;
  return n === undefined || !Number.isFinite(n) || n <= 0 ? "" : n.toFixed(2);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// The condition notes without sentences that call a used item new, so the
// description never contradicts the condition on the draft.
const NEW_CONDITION_IDS = new Set(["1000", "1500", "1750"]);
function conditionNotesFor(listing: ListingResult): string {
  const notes = (listing.condition_notes || "").trim();
  if (NEW_CONDITION_IDS.has(conditionIdFor(listing))) return notes;
  return notes
    .split(/(?<=[.!?])\s+/)
    .filter(
      (s) =>
        !notedNewness(s) && !/\b(unused|never (used|read|worn))\b/i.test(s),
    )
    .join(" ");
}

// eBay renders the description as HTML, so keep the paragraph breaks.
export function descriptionHtml(listing: ListingResult): string {
  const parts = [listing.description || ""];
  const notes = conditionNotesFor(listing);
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

// eBay caps a specific's value at 65 characters.
const MAX_SPECIFIC = 65;

// Item specifics as { name: value }, minus the ones with their own column.
export function specificsFor(listing: ListingResult): Record<string, string> {
  const out: Record<string, string> = {};
  const clothing = isClothing(listing.category);
  const add = (rawName: string, rawValue: unknown) => {
    let name = rawName.replace(/[*\r\n]/g, "").trim();
    if (listing.category === "book" && /^title$/i.test(name))
      name = "Book Title";
    const value = String(rawValue ?? "")
      .split("|")
      .map((v) => v.trim().slice(0, MAX_SPECIFIC).trim())
      .filter(Boolean)
      .join("|");
    if (!name || !value || name.startsWith("---")) return;
    if (/^(brand|upc|condition)$/i.test(name)) return;
    if (!clothing && /^(department|size type)$/i.test(name)) return;
    if (Object.keys(out).some((k) => k.toLowerCase() === name.toLowerCase()))
      return;
    out[name] = value;
  };
  for (const [k, v] of Object.entries(listing.item_specifics ?? {})) add(k, v);
  if (clothing) {
    if (!out["US Shoe Size"]) add("Size", listing.size);
    if (listing.category?.startsWith("womens_")) add("Department", "Women");
    if (listing.category?.startsWith("mens_")) add("Department", "Men");
  }
  const color = listing.color;
  add("Color", Array.isArray(color) ? color.join("|") : color);
  add("Material", listing.material);
  return out;
}

function upcFor(listing: ListingResult): string {
  const digits = (listing.item_specifics?.UPC ?? "").replace(/[\s-]/g, "");
  return /^\d{12}$/.test(digits) ? digits : "";
}

// Only https URLs ending in an image extension; eBay rejects anything else.
export function cleanPhotoUrls(urls: string[]): string[] {
  return urls
    .filter((u) => /^https:\/\/[^\s|]+\.(jpe?g|png|webp)$/i.test(u))
    .slice(0, MAX_CSV_PHOTOS);
}

export function buildEbayDraftCsv(items: DraftCsvItem[]): string {
  const specifics = items.map((i) => specificsFor(i.listing));
  // Same specific in different letter case shares one column.
  const names = new Map<string, string>();
  for (const s of specifics)
    for (const k of Object.keys(s))
      if (!names.has(k.toLowerCase())) names.set(k.toLowerCase(), k);
  const columns = [...names.keys()];
  const header = [
    ...EBAY_DRAFT_HEADER,
    ...columns.map((k) => `C:${names.get(k)}`),
  ];
  const lines = INFO_ROWS.map((r) => row(r, header.length));
  lines.push(row(header, header.length));
  for (const [i, item] of items.entries()) {
    const l = item.listing;
    const own = new Map(
      Object.entries(specifics[i]).map(([k, v]) => [k.toLowerCase(), v]),
    );
    lines.push(
      row(
        [
          "Draft",
          item.sku.slice(0, 50),
          item.categoryId,
          (l.title || "").slice(0, 80),
          upcFor(l),
          priceFor(l),
          1,
          cleanPhotoUrls(item.photoUrls).join("|"),
          conditionIdFor(l),
          descriptionHtml(l),
          "FixedPrice",
          brandFor(l),
          ...columns.map((k) => own.get(k) ?? ""),
        ],
        header.length,
      ),
    );
  }
  // UTF-8 is declared in the Action header (CC=UTF-8). No BOM, so the first
  // cell stays a clean "#INFO".
  return lines.join("\r\n") + "\r\n";
}
