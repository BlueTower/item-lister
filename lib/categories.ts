import type { ListingResult } from "./types";

// Category groupings shared by the publish pipeline (server) and the review
// UI (client). Keys match the `category` values the analysis prompt returns.

export const APPAREL_CATEGORIES = new Set([
  "womens_top", "womens_dress", "womens_skirt", "womens_pants", "womens_coat",
  "womens_sweater", "womens_jeans", "womens_clothing", "womens_shoes", "mens_top",
  "mens_pants", "mens_coat", "mens_sweater", "mens_jeans", "mens_clothing",
  "mens_shoes", "scarf", "belt", "hat",
]);

export const PANTS_CATEGORIES = new Set([
  "womens_pants", "womens_jeans", "womens_skirt", "mens_pants", "mens_jeans",
]);

// Categories where eBay's size-standardization enforcement (July 2026) blocks
// or holds listings with missing or non-standard Size values.
export const SIZE_REQUIRED_CATEGORIES = new Set(
  [...APPAREL_CATEGORIES].filter((c) => !["scarf", "belt"].includes(c))
);

// Default eBay US category ID per category key. With no eBay API this is what
// the draft CSV uses, unless the seller typed an ID on the listing.
export const CATEGORY_MAP: Record<string, string> = {
  womens_top: "53159",
  womens_dress: "63861",
  womens_skirt: "63864",
  womens_pants: "63863",
  womens_coat: "63862",
  womens_sweater: "63866",
  womens_jeans: "11554",
  womens_clothing: "15724",
  womens_shoes: "3034",
  mens_top: "57991",
  mens_pants: "57989",
  mens_coat: "57988",
  mens_sweater: "11484",
  mens_jeans: "11483",
  mens_clothing: "1059",
  mens_shoes: "93427",
  handbag: "169291",
  wallet: "2996",
  jewelry: "281",
  scarf: "45238",
  belt: "2993",
  sunglasses: "79720",
  hat: "52365",
  accessory: "4250",
  doll: "22733",
  collectible: "1463",
  collector_plate: "1467",
  toy: "2550",
  home_decor: "10033",
  book: "261186",
  knife: "7313",
  sporting_goods: "159044",
  electronics: "293",
  camera: "625",
  audio: "293",
  video_game: "139973",
  media: "11232",
  vinyl_record: "176985",
  cd: "176984",
  dvd_bluray: "617",
  musical_instrument: "619",
  kitchenware: "20625",
  glassware: "50693",
  pottery_ceramics: "24",
  art: "550",
  craft: "14339",
  tool: "631",
  automotive: "6028",
  office: "25298",
  health_beauty: "26395",
  small_appliance: "20667",
  lighting: "20697",
  linens: "20444",
  holiday: "16086",
  board_game: "233",
  puzzle: "2613",
  plush: "2624",
  action_figure: "246",
  trading_card: "183050",
  sports_memorabilia: "64482",
  coin: "11116",
  stamp: "260",
  ephemera: "165800",
  other: "99",
};

export function staticCategory(listing: ListingResult): string {
  const explicit = (listing.category_id || "").toString().trim();
  const catKey = (listing.category || "other").toString();
  return explicit || CATEGORY_MAP[catKey] || CATEGORY_MAP.other;
}

export function categoryLabel(key: string): string {
  const words = key
    .replace(/^womens_/, "women's ")
    .replace(/^mens_/, "men's ")
    .replace(/^cd$/, "CD")
    .replace(/^dvd_bluray$/, "DVD / Blu-ray")
    .replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const FASHION_ACCESSORIES = new Set([
  "handbag", "wallet", "jewelry", "scarf", "belt", "sunglasses", "hat",
  "accessory",
]);
export function isClothing(category: string | undefined): boolean {
  const c = String(category ?? "").trim().toLowerCase();
  return /^(wo)?mens_/.test(c) || FASHION_ACCESSORIES.has(c);
}

// eBay grades these Brand New / Like New / Very Good / Good / Acceptable.
// They have no "Used", tags, or for-parts condition.
const GRADED_MEDIA = new Set([
  "book", "media", "vinyl_record", "cd", "dvd_bluray", "video_game",
]);
export function isGradedMedia(category: string | undefined): boolean {
  return GRADED_MEDIA.has(category ?? "");
}

interface ConditionOption {
  value: string;
  label: string;
}
const CLOTHING_CONDITIONS: ConditionOption[] = [
  { value: "NEW_WITH_TAGS", label: "New with tags" },
  { value: "NEW_NO_TAGS", label: "New without tags" },
  { value: "NEW_WITH_DEFECTS", label: "New with defects" },
  { value: "EXCELLENT", label: "Pre-owned · Excellent" },
  { value: "VERY_GOOD", label: "Pre-owned · Very good" },
  { value: "GOOD", label: "Pre-owned · Good" },
  { value: "FAIR", label: "Pre-owned · Fair" },
  { value: "FOR_PARTS_OR_NOT_WORKING", label: "For parts / not working" },
];
const MEDIA_CONDITIONS: ConditionOption[] = [
  { value: "NEW_WITH_TAGS", label: "Brand new" },
  { value: "NEW_NO_TAGS", label: "Like new" },
  { value: "VERY_GOOD", label: "Very good" },
  { value: "GOOD", label: "Good" },
  { value: "FAIR", label: "Acceptable" },
];
const GENERAL_CONDITIONS: ConditionOption[] = [
  { value: "NEW_WITH_TAGS", label: "New" },
  { value: "NEW_NO_TAGS", label: "Open box" },
  { value: "EXCELLENT", label: "Used" },
  { value: "FOR_PARTS_OR_NOT_WORKING", label: "For parts / not working" },
];
export function conditionOptions(
  category: string | undefined,
): ConditionOption[] {
  if (isGradedMedia(category)) return MEDIA_CONDITIONS;
  // Drafts without a category keep the full list.
  return !category || isClothing(category)
    ? CLOTHING_CONDITIONS
    : GENERAL_CONDITIONS;
}

// The option a stored grade shows as in this category. EXCELLENT is the
// analysis default for "used", so media never turns it into "Like new".
export function conditionGrade(
  category: string | undefined,
  grade: string | undefined,
): string {
  const g = grade || "GOOD";
  if (isGradedMedia(category)) {
    if (g === "EXCELLENT") return "VERY_GOOD";
    if (g === "NEW_WITH_DEFECTS") return "NEW_NO_TAGS";
  } else if (category && !isClothing(category)) {
    if (g === "VERY_GOOD" || g === "GOOD" || g === "FAIR") return "EXCELLENT";
    if (g === "NEW_WITH_DEFECTS") return "NEW_NO_TAGS";
  }
  return g;
}

// Seller rule: books always ship USPS Media Mail.
export function shippingMethod(category: string | undefined): string {
  return category === "book" ? "USPS Media Mail" : "";
}

// Specifics eBay asks for in Books, always offered so a gap is easy to fill.
export function expectedSpecifics(category: string | undefined): string[] {
  return category === "book" ? ["Author", "Book Title", "Language"] : [];
}
