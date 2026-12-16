// Remove internal review labels without dropping the visible flaws that follow.
// Applied to generated prose only, before the seller edits it.
// The seller writes the listing, so drop any third-person attribution to them
// ("Per the seller, works great" -> "Works great").
const SELLER_ATTRIBUTION =
  /\b(?:(?:as\s+)?(?:per|according\s+to)\s+(?:the\s+)?seller(?:'s\s+notes?)?|(?:the\s+)?seller(?:'s\s+notes?)?\s+(?:states?|says?|reports?|notes?|confirms?|indicates?|mentions?)(?:\s+that)?)\s*[,:]?\s*/gi;

export function cleanGeneratedDescription(description: string): string {
  return description
    .replace(SELLER_ATTRIBUTION, "")
    // A note quoted after an attribution: "Brand new." -> Brand new.
    .replace(/(^|[.!?]\s+)["“]([^"“”]+)["”]/g, "$1$2")
    .replace(
      /\bpreliminary\s+(?:used\s+)?cosmetic\s+(?:condition|grade|assessment)\s*(?:with\s+)?/gi,
      "",
    )
    .replace(
      /\bbuyer\s+to\s+verify\s+measurements\s*\.?/gi,
      "See photos for measurements.",
    )
    .replace(/\bseller\s+to\s+verify\s*\.?/gi, "")
    .replace(/(^|[.!?])\s*[;:,]+\s*/g, "$1 ")
    .replace(/\s+([.;,])/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .replace(
      /(^|[.!?]\s+)([a-z])/g,
      (_, start, letter) => start + letter.toUpperCase(),
    );
}
