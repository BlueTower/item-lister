import type { AspectMeta } from "./ebay/taxonomy";
import type { AiUsage } from "./ai-usage";
import type { ShippingSelection } from "./validation";
// Shape of a generated listing. Mirrors the JSON the model returns in the
// Python script's analyze_photos(), plus the routed profile.

export interface ListingResult {
  title: string;
  category?: string;
  category_hint?: string;
  category_id?: string;
  ebay_condition?: string;
  evidence?: Record<string, number[]>;
  // Confidence (60–100) for specifics the AI estimated rather than read off a label.
  estimates?: Record<string, number>;
  brand?: string;
  item_type?: string;
  color?: string[] | string;
  size?: string;
  material?: string;
  condition?: string;
  condition_notes?: string;
  measurements?: string;
  description: string;
  suggested_price?: number | string;
  search_terms?: string[];
  seo_keywords?: string[];
  key_features?: string[];
  item_specifics?: Record<string, string>;
  item_profile?: string;
}

export interface AnalyzeRequestBody {
  // Browser-resized JPEG data URLs or raw base64 strings.
  images: { mediaType: string; data: string }[];
  profile: string;
  // Optional model overrides; server falls back to its defaults when omitted.
  analysisModel?: string;
  routerModel?: string;
  // Thinking effort for the listing step on Claude 5.x models ("low" | "medium").
  analysisEffort?: string;
  // Free-text notes the seller typed for this item (condition, testing,
  // what's included). First-hand evidence alongside the photos.
  notes?: string;
}

export interface AnalyzeResponse {
  ok: boolean;
  listing?: ListingResult;
  error?: string;
}

export interface SortResponse {
  ok: boolean;
  groups?: { name: string; photoIndices: number[] }[];
  orphanIndices?: number[];
  error?: string;
}

// ── Client-side working model for the bulk flow ──────────────────────────────

export interface Photo {
  id: string;
  previewUrl: string;
  mediaType: string;
  original?: Blob;
  uploadData?: string;
  analysisSelected?: boolean;
  data: string; // base64, no prefix
}

export type ItemStatus = "idle" | "writing" | "done" | "error";

// "drafted" = the inventory item and an UNPUBLISHED offer exist in the seller's
// eBay account; nothing is live until the seller publishes it.
export type PostStatus = "idle" | "posting" | "drafted" | "posted" | "error";

// Sold-price research from a Claude web search (see lib/services/sold-research.ts).
export interface SoldSource {
  title: string;
  price: number;
  kind: "sold" | "asking";
  date?: string;
  condition?: string;
  // Only kept when the URL was actually returned by the web search.
  url?: string;
  // For a bundle: which item in the listing this source prices, or "bundle"
  // for a comp of the whole set.
  item?: string;
}
// One item of a multi-item listing, priced on its own.
export interface SoldComponent {
  name: string;
  soldCount: number;
  askingCount: number;
  low?: number;
  high?: number;
  recommended?: number;
}
export interface SoldResearch {
  ok: boolean;
  checkedAt: string;
  identified?: string;
  summary?: string;
  confidence: number;
  soldCount: number;
  askingCount: number;
  low?: number;
  high?: number;
  median?: number;
  // Suggested list price from the research (before any storewide markup).
  recommended?: number;
  // recommended with PRICE_MARKUP_PERCENT applied; absent when no markup.
  listPrice?: number;
  sources: SoldSource[];
  // Present when the listing is a bundle: each item priced separately and
  // recommended is their total.
  components?: SoldComponent[];
  error?: string;
}

// Market price check from active eBay comps (see lib/ebay/comps.ts). Advisory:
// shown beside the AI's estimate so the seller prices with real data in view.
export interface CompsSummary {
  ok: boolean;
  sources?: {
    id: string;
    title: string;
    url: string;
    price: number;
    shipping?: number;
    total?: number;
    condition: string;
  }[];
  checkedAt?: string;
  matchBasis?: string;
  query: string;
  count: number;
  median?: number;
  trimmedMean?: number;
  low?: number;
  high?: number;
  confidence: number;
  basis: string;
  // Median with the deployment's PRICE_MARKUP_PERCENT applied — what the
  // "use median" button should set. Absent when no markup is configured.
  listPrice?: number;
}

export interface ItemGroup {
  cloudBatchId?: string;
  id: string;
  sku: string; // bin reference, e.g. "K75-A"
  name: string;
  photoIds: string[];
  listing?: ListingResult;
  status: ItemStatus;
  error?: string;
  analysisPhotoIds?: string[];
  preparation?: PreparedCategory;
  preparationError?: string;
  usage?: AiUsage[];
  compsStatus?: "loading" | "unavailable" | "ready" | "stale";
  shipping?: Partial<ShippingSelection>;
  imageUrls?: string[];
  uploadedPhotoIds?: string[];
  // Public Vercel Blob links for the eBay draft CSV (photos auto-delete after
  // 30 days), and which photos / when they were hosted.
  hostedPhotoUrls?: string[];
  hostedPhotoIds?: string[];
  hostedAt?: number;
  publicationAttemptSku?: string;
  evidencePhotoIds?: string[];
  // Market price check (fetched right after the listing is written)
  comps?: CompsSummary;
  // Quick-capture extras: the seller's typed notes, the sold-price research,
  // and whether to stage an eBay draft automatically once the item is ready.
  sellerNotes?: string;
  soldResearch?: SoldResearch;
  soldStatus?: "loading" | "ready" | "unavailable";
  autoDraft?: boolean;
  // "Save to product list": when it was first saved to the server list, and
  // the permanent photo links stored with it (re-used while photos match).
  savedAt?: number;
  savedPhotoIds?: string[];
  savedPhotoUrls?: string[];
  saveStatus?: "saving" | "saved" | "error";
  saveError?: string;
  // Unpublished eBay offer created by "Save as eBay draft".
  offerId?: string;
  // eBay posting state (Phase 2)
  postStatus?: PostStatus;
  listingId?: string;
  postError?: string;
  // Non-fatal quality warnings from the last publish (e.g. schema unavailable)
  postWarnings?: string[];
}

export interface PreparedCategory {
  suggestions?: import("./ebay/taxonomy").CategorySuggestion[];
  categoryId: string;
  categoryName: string;
  aspects: AspectMeta[];
  conditions: { value: string; label: string }[];
  expiresAt: number;
  signature: string;
  issues: string[];
}
