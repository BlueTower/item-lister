import type {
  CompsSummary,
  ItemGroup,
  ListingResult,
  SoldResearch,
} from "./types";
import type { ShippingSelection } from "./validation";

// "Save to product list": a copy of one item kept on the server (Vercel Blob),
// so it can be opened again later from any device (phone or computer) to
// review and fix. Photos are stored as permanent Blob links.

export interface SavedProduct {
  version: 1;
  // Same id as the workspace item it came from, so saving again updates it.
  id: string;
  savedAt: number; // first saved
  updatedAt: number; // last saved
  sku: string;
  name: string;
  sellerNotes?: string;
  listing?: ListingResult;
  soldResearch?: SoldResearch;
  comps?: CompsSummary;
  shipping?: Partial<ShippingSelection>;
  photoUrls: string[];
  // Small data: URL of the first photo for the list view.
  thumb?: string;
}

export const SAVED_PREFIX = "saved-products/items/";
export const SAVED_PHOTO_PREFIX = "saved-products/photos/";
// A product record (with its small thumbnail) stays far below this.
export const MAX_SAVED_PRODUCT_BYTES = 400_000;
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const BLOB_URL_RE = /^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\//i;

export const validProductId = (id: unknown): id is string =>
  typeof id === "string" && ID_RE.test(id);

/** Builds the record to store from a workspace item and its hosted photos. */
export function toSavedProduct(
  group: ItemGroup,
  photoUrls: string[],
  thumb: string | undefined,
  now = Date.now(),
): SavedProduct {
  return {
    version: 1,
    id: group.id,
    savedAt: group.savedAt ?? now,
    updatedAt: now,
    sku: group.sku,
    name: group.name,
    sellerNotes: group.sellerNotes,
    listing: group.listing,
    soldResearch: group.soldResearch,
    comps: group.comps,
    shipping: group.shipping,
    photoUrls,
    thumb: thumb?.startsWith("data:image/") ? thumb : undefined,
  };
}

/** Checks a record sent by the browser before it is stored. */
export function parseSavedProduct(input: unknown): SavedProduct | string {
  if (!input || typeof input !== "object") return "Missing product.";
  const p = input as Partial<SavedProduct>;
  if (!validProductId(p.id)) return "Invalid product id.";
  if (typeof p.sku !== "string" || !p.sku.trim()) return "Missing SKU.";
  if (
    !Array.isArray(p.photoUrls) ||
    p.photoUrls.length > 24 ||
    !p.photoUrls.every((u) => typeof u === "string" && BLOB_URL_RE.test(u))
  )
    return "Invalid photo links.";
  if (JSON.stringify(input).length > MAX_SAVED_PRODUCT_BYTES)
    return "This product is too large to save.";
  const now = Date.now();
  return {
    version: 1,
    id: p.id,
    savedAt: Number.isFinite(p.savedAt) ? (p.savedAt as number) : now,
    updatedAt: now,
    sku: p.sku.slice(0, 80),
    name: typeof p.name === "string" ? p.name.slice(0, 200) : "",
    sellerNotes:
      typeof p.sellerNotes === "string" ? p.sellerNotes.slice(0, 4000) : undefined,
    listing: p.listing && typeof p.listing === "object" ? p.listing : undefined,
    soldResearch:
      p.soldResearch && typeof p.soldResearch === "object"
        ? p.soldResearch
        : undefined,
    comps: p.comps && typeof p.comps === "object" ? p.comps : undefined,
    shipping: p.shipping && typeof p.shipping === "object" ? p.shipping : undefined,
    photoUrls: p.photoUrls,
    thumb:
      typeof p.thumb === "string" && p.thumb.startsWith("data:image/")
        ? p.thumb
        : undefined,
  };
}

/** Product id from a stored record's pathname (`<prefix><id>-<random>.json`). */
export function productIdFromPathname(pathname: string): string | null {
  if (!pathname.startsWith(SAVED_PREFIX) || !pathname.endsWith(".json"))
    return null;
  const name = pathname.slice(SAVED_PREFIX.length, -".json".length);
  // Records are written as <id>~<unique>.json; ids never contain "~".
  const id = name.split("~")[0];
  return validProductId(id) ? id : null;
}

/**
 * Every save writes a fresh record (unique link, so no stale CDN copy is ever
 * read). Returns the newest record per product, and the older ones to delete.
 */
export function newestRecords<
  B extends { pathname: string; uploadedAt: Date | string },
>(blobs: B[]): { latest: Map<string, B>; stale: B[] } {
  const latest = new Map<string, B>();
  const stale: B[] = [];
  const time = (b: B) => new Date(b.uploadedAt).getTime();
  for (const b of blobs) {
    const id = productIdFromPathname(b.pathname);
    if (!id) continue;
    const prev = latest.get(id);
    if (!prev) latest.set(id, b);
    else if (time(b) > time(prev)) {
      stale.push(prev);
      latest.set(id, b);
    } else stale.push(b);
  }
  return { latest, stale };
}

/** Workspace item rebuilt from a saved product, with freshly loaded photos. */
export function groupFromSavedProduct(
  product: SavedProduct,
  photoIds: string[],
  now = Date.now(),
): ItemGroup {
  const hosted = photoIds.slice(0, 12);
  return {
    id: product.id,
    sku: product.sku,
    name: product.name || product.listing?.title || product.sku,
    photoIds,
    listing: product.listing,
    status: product.listing ? "done" : "idle",
    sellerNotes: product.sellerNotes,
    soldResearch: product.soldResearch,
    soldStatus: product.soldResearch ? "ready" : undefined,
    comps: product.comps,
    shipping: product.shipping,
    // Saved photo links never expire, so the eBay CSV export can reuse them.
    hostedPhotoIds: hosted,
    hostedPhotoUrls: product.photoUrls.slice(0, hosted.length),
    hostedAt: now,
    savedAt: product.savedAt,
    savedPhotoIds: photoIds,
    savedPhotoUrls: product.photoUrls,
  };
}
