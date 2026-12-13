import type { ListingResult } from "./types";

// Seller rule: every item is listed as used unless the seller's own notes say
// it is new. The photos alone (hang tags, a sealed-looking box) never make an
// item New. Applied in code after the model answers, so it holds whatever the
// model chose.

const NEW_GRADES = new Set([
  "NEW_WITH_TAGS",
  "NEW_NO_TAGS",
  "NEW_WITH_DEFECTS",
]);
// The top used grade. listing-defaults maps it to the category's used tier
// (Pre-owned Excellent 2990 in clothing, Used 3000 elsewhere).
export const DEFAULT_USED_GRADE = "EXCELLENT";

// Words that undo a following "new"/"sealed": "like new", "not sealed".
const NEGATION = String.raw`(?:\b(?:like|not|almost|nearly|near|as good as|looks|never been)|n't)`;

// Phrases that mean new with tags or factory packaging (eBay "New").
const NEW_SEALED_PATTERNS: RegExp[] = [
  /\bNWT\b/i,
  /\bB?NIB\b/i,
  /\bNIP\b/i,
  /\bBNWT\b/i,
  /\bnew\s+with\s+(?:the\s+)?(?:tags?|box|packaging)\b/i,
  /\bnew\s+in\s+(?:the\s+)?(?:box|package|packaging|bag|plastic|wrapper)\b/i,
  /\b(?:factory\s+)?sealed\b/i,
  /\bunopened\b/i,
  /\bnew\s+old\s+stock\b/i,
];
// Phrases that mean new but without tags or original packaging (eBay "New other").
const NEW_OTHER_PATTERNS: RegExp[] = [
  /\bNWOT\b/i,
  /\bNWOB\b/i,
  /\bnew\s+(?:without|w\/o|no)\s+(?:the\s+)?(?:tags?|box|packaging)\b/i,
  /\bnew\s+other\b/i,
  /\bopen(?:ed)?\s+box\b/i,
];
// A bare "new" counts only when it describes the item itself: "new",
// "brand new", "it's new", "New, works", "condition: new". "new battery" does not.
const BARE_NEW =
  /(?:^|[\s,.;:!(\/-])(?:brand[\s-]+)?new(?=$|[\s]*[,.;:!)\/]|\s+(?:and|condition|item|never|unused|unworn|with|without|in)\b)/i;

function negated(notes: string, index: number): boolean {
  const before = notes.slice(Math.max(0, index - 20), index);
  return new RegExp(`${NEGATION}[\\s-]*$`, "i").test(before);
}

function matches(notes: string, patterns: RegExp[]): boolean {
  return patterns.some((re) => {
    const g = new RegExp(
      re.source,
      re.flags.includes("g") ? re.flags : re.flags + "g",
    );
    for (const m of notes.matchAll(g)) {
      // Skip the leading separator BARE_NEW may capture.
      const start = m.index + (m[0].length - m[0].trimStart().length);
      if (!negated(notes, start)) return true;
    }
    return false;
  });
}

export type NotedNewness = "sealed" | "other" | "new" | null;

// What the seller's notes say about newness, or null when they do not say new.
export function notedNewness(notes: string | undefined): NotedNewness {
  const n = (notes ?? "").trim();
  if (!n) return null;
  if (matches(n, NEW_OTHER_PATTERNS)) return "other";
  if (matches(n, NEW_SEALED_PATTERNS)) return "sealed";
  if (matches(n, [BARE_NEW])) return "new";
  return null;
}

// Forces the "used unless the notes say new" rule onto a model's listing.
// - Notes do not say new: a New grade becomes the top used grade.
// - Notes say new: a used grade becomes the matching New grade. A New grade
//   the model chose (including damaged packaging) is kept.
// - For parts / not working is never changed.
export function applySellerConditionRule(
  listing: ListingResult,
  notes: string | undefined,
): void {
  const grade = listing.condition;
  if (grade === "FOR_PARTS_OR_NOT_WORKING") return;
  const newness = notedNewness(notes);
  if (!newness) {
    if (grade && NEW_GRADES.has(grade)) {
      listing.condition = DEFAULT_USED_GRADE;
      listing.title = stripNewClaims(listing.title);
      listing.condition_notes = addNote(
        listing.condition_notes,
        "Listed as used because the seller notes do not say the item is new.",
      );
    } else if (!grade) {
      listing.condition = DEFAULT_USED_GRADE;
    }
    return;
  }
  if (grade && NEW_GRADES.has(grade)) return;
  listing.condition = newness === "other" ? "NEW_NO_TAGS" : "NEW_WITH_TAGS";
  listing.condition_notes = addNote(
    listing.condition_notes,
    "Listed as new because the seller notes say the item is new.",
  );
}

// Condition claims a used listing's title must not make.
const TITLE_NEW_CLAIMS =
  /\s*\b(?:B?NWT|NWOT|B?NIB|NIP|NOS|(?:brand\s+)?new\s+(?:with(?:out)?|w\/o?|in|no)\s+(?:the\s+)?(?:tags?|box|package|packaging)|(?:factory\s+)?sealed|brand[\s-]+new|unopened)\b/gi;
// A leading "New" is a claim unless it starts a name: New Balance, New Era...
const LEADING_NEW =
  /^\s*new\b(?!\s+(?:balance|era|york|england|orleans|zealand|jersey|mexico|holland|hampshire|order|testament|kids|edition|look|line|game|world|wave|age|moon|frontier|haven|delhi|brunswick|mutants|found)\b)\s*/i;

export function stripNewClaims(title: string): string {
  const out = title
    .replace(TITLE_NEW_CLAIMS, "")
    .replace(LEADING_NEW, "")
    .replace(/\s*[-,|/]\s*$/, "")
    .replace(/^\s*[-,|/]\s*/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return out || title;
}

function addNote(existing: string | undefined, note: string): string {
  const e = (existing ?? "").trim();
  return e ? `${e} ${note}` : note;
}
