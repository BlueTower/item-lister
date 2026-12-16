import { NextRequest, NextResponse } from "next/server";
import { guardApiRequest } from "@/lib/api-guard";
import { parseListing } from "@/lib/validation";
import { staticCategory } from "@/lib/ebay/publish";
import { buildEbayDraftCsv, type DraftCsvItem } from "@/lib/ebay-draft-csv";

// Builds the Seller Hub draft-listings CSV. No eBay API call: the seller
// downloads the file and uploads it in Seller Hub > Reports > Uploads, where
// each row becomes an unpublished draft.

const MAX_ITEMS = 500;

export async function POST(req: NextRequest) {
  const denied = guardApiRequest(req);
  if (denied) return denied;

  let body: { items?: { sku?: string; listing?: unknown; photoUrls?: unknown }[] };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid request." },
      { status: 400 },
    );
  }
  const raw = Array.isArray(body.items) ? body.items.slice(0, MAX_ITEMS) : [];
  const items: DraftCsvItem[] = [];
  const skipped: string[] = [];
  for (const it of raw) {
    const sku = String(it?.sku || "").trim();
    try {
      const listing = parseListing(it?.listing);
      const photoUrls = Array.isArray(it?.photoUrls)
        ? it.photoUrls.filter((u): u is string => typeof u === "string")
        : [];
      items.push({ sku, listing, photoUrls, categoryId: staticCategory(listing) });
    } catch {
      skipped.push(sku || "(no SKU)");
    }
  }
  if (!items.length)
    return NextResponse.json(
      { ok: false, error: "No finished listings to export." },
      { status: 400 },
    );
  return NextResponse.json({ ok: true, csv: buildEbayDraftCsv(items), skipped });
}
