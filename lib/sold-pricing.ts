import type { SoldComponent, SoldResearch, SoldSource } from "./types";

// Pure helpers for the sold-price research. The model reports what it found;
// the statistics and the final suggestion are computed here so a sloppy model
// sum can't set the price.

const MAX_SOURCES = 16;
const MAX_COMPONENTS = 6;
const MAX_PRICE = 100_000;

const round2 = (n: number) => Math.round(n * 100) / 100;

export function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : round2((sorted[mid - 1] + sorted[mid]) / 2);
}

function validPrice(value: unknown): number | undefined {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n > 0 && n < MAX_PRICE
    ? round2(n)
    : undefined;
}

const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

// Keep a link only when the web search itself returned that URL. The model can
// misremember or invent links; an unverified one is dropped, the row stays.
export function verifiedUrl(
  raw: unknown,
  searchUrls: ReadonlySet<string>,
): string | undefined {
  if (typeof raw !== "string") return undefined;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    const key = normalizeUrl(u.toString());
    return searchUrls.has(key) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = "";
    return (u.origin + u.pathname).replace(/\/+$/, "").toLowerCase() + u.search;
  } catch {
    return raw.trim().toLowerCase();
  }
}

export function cleanSources(
  raw: unknown,
  searchUrls: ReadonlySet<string>,
): SoldSource[] {
  if (!Array.isArray(raw)) return [];
  const out: SoldSource[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const price = validPrice(r.price);
    const title = text(r.title, 160);
    if (price === undefined || !title) continue;
    const date = text(r.date, 10);
    out.push({
      title,
      price,
      kind: r.kind === "sold" ? "sold" : "asking",
      ...(/^\d{4}-\d{2}(-\d{2})?$/.test(date) ? { date } : {}),
      ...(text(r.condition, 60) ? { condition: text(r.condition, 60) } : {}),
      ...(verifiedUrl(r.url, searchUrls)
        ? { url: verifiedUrl(r.url, searchUrls) }
        : {}),
      ...(text(r.item, 80) ? { item: text(r.item, 80) } : {}),
    });
    if (out.length >= MAX_SOURCES) break;
  }
  return out;
}

export interface RawSoldAnswer {
  identified?: unknown;
  summary?: unknown;
  confidence?: unknown;
  recommended_price?: unknown;
  sources?: unknown;
  items?: unknown;
}

const itemKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const WHOLE_SET = /^(bundle|all|set|whole set|whole bundle|lot)$/;

interface Stats {
  sold: number[];
  asking: number[];
  basis: number[];
  low?: number;
  high?: number;
  mid?: number;
}

// Sold prices drive the numbers whenever there are at least two; otherwise
// asking prices fill in, since asking runs high.
function stats(sources: SoldSource[]): Stats {
  const sold = sources.filter((s) => s.kind === "sold").map((s) => s.price);
  const asking = sources.filter((s) => s.kind === "asking").map((s) => s.price);
  const basis = sold.length >= 2 ? sold : [...sold, ...asking];
  return {
    sold,
    asking,
    basis,
    low: basis.length ? Math.min(...basis) : undefined,
    high: basis.length ? Math.max(...basis) : undefined,
    mid: median(basis),
  };
}

// A suggestion may not leave the range of what was actually found.
function clampToFound(
  price: number | undefined,
  st: Stats,
): number | undefined {
  if (price === undefined || st.basis.length < 2) return price;
  return Math.min(st.high!, Math.max(st.low!, price));
}

function cleanItems(raw: unknown): { name: string; price?: number }[] {
  if (!Array.isArray(raw)) return [];
  const out: { name: string; price?: number }[] = [];
  const seen = new Set<string>();
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const name = text(r.name, 80);
    const key = itemKey(name);
    if (!key || WHOLE_SET.test(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, price: validPrice(r.recommended_price) });
    if (out.length >= MAX_COMPONENTS) break;
  }
  return out;
}

// A bundle of different items: price each item against its own comps and
// add them up. Clamping one bundle price to the range of single-item comps
// is what used to price a charger-plus-cable set at the cable's price.
function summarizeBundle(
  raw: RawSoldAnswer,
  sources: SoldSource[],
  items: { name: string; price?: number }[],
  checkedAt: string,
): SoldResearch | undefined {
  const names = new Map<string, { name: string; price?: number }>();
  for (const it of items) names.set(itemKey(it.name), it);
  for (const s of sources) {
    const key = itemKey(s.item || "");
    if (key && !WHOLE_SET.test(key) && !names.has(key) && names.size < MAX_COMPONENTS)
      names.set(key, { name: s.item! });
  }
  if (names.size < 2) return undefined;

  const components: SoldComponent[] = [];
  let total = 0;
  let low = 0;
  let high = 0;
  let allFound = true;
  let allPriced = true;
  let thinSold = false;
  for (const [key, it] of names) {
    const st = stats(sources.filter((s) => itemKey(s.item || "") === key));
    const recommended = clampToFound(it.price ?? st.mid, st);
    if (!st.basis.length) allFound = false;
    if (st.sold.length < 2) thinSold = true;
    if (recommended === undefined) allPriced = false;
    else total += recommended;
    low += st.low ?? 0;
    high += st.high ?? 0;
    components.push({
      name: it.name,
      soldCount: st.sold.length,
      askingCount: st.asking.length,
      low: st.low,
      high: st.high,
      recommended,
    });
  }

  let confidence = Number(raw.confidence);
  if (!Number.isFinite(confidence)) confidence = 0;
  confidence = Math.max(0, Math.min(100, Math.round(confidence)));
  if (thinSold) confidence = Math.min(confidence, 55);
  // An item with no comps at all is priced on the model's word alone: show
  // the total, but never apply it without the seller's tap.
  if (!allFound) confidence = Math.min(confidence, 40);
  if (!allPriced) confidence = 0;
  const all = stats(sources);
  return {
    ok: allPriced && total > 0,
    checkedAt,
    identified: text(raw.identified, 200) || undefined,
    summary: text(raw.summary, 400) || undefined,
    confidence,
    soldCount: all.sold.length,
    askingCount: all.asking.length,
    low: allFound ? round2(low) : undefined,
    high: allFound ? round2(high) : undefined,
    median: undefined,
    recommended: allPriced && total > 0 ? round2(total) : undefined,
    sources,
    components,
  };
}

// Sold prices drive the numbers whenever there are at least two; otherwise
// asking prices fill in and the confidence is capped, since asking runs high.
// A bundle of different items is priced item by item (see summarizeBundle).
export function summarizeSold(
  raw: RawSoldAnswer,
  searchUrls: ReadonlySet<string>,
  checkedAt: string,
): SoldResearch {
  const sources = cleanSources(raw.sources, searchUrls);
  const bundle = summarizeBundle(raw, sources, cleanItems(raw.items), checkedAt);
  if (bundle) return bundle;
  const st = stats(sources);
  const { sold, asking, basis, low, high, mid } = st;
  const modelPrice = validPrice(raw.recommended_price);
  const recommended = clampToFound(modelPrice ?? mid, st);
  let confidence = Number(raw.confidence);
  if (!Number.isFinite(confidence)) confidence = 0;
  confidence = Math.max(0, Math.min(100, Math.round(confidence)));
  if (sold.length < 2) confidence = Math.min(confidence, 55);
  // The model's own price sits far above everything it found: the comps
  // probably cover only part of the item (one piece of a set). Keep the
  // number as a suggestion, but never apply it without the seller's tap.
  if (modelPrice !== undefined && recommended !== undefined && recommended < modelPrice / 3)
    confidence = Math.min(confidence, 40);
  if (!basis.length) confidence = 0;
  return {
    ok: basis.length > 0 && recommended !== undefined,
    checkedAt,
    identified: text(raw.identified, 200) || undefined,
    summary: text(raw.summary, 400) || undefined,
    confidence,
    soldCount: sold.length,
    askingCount: asking.length,
    low,
    high,
    median: mid,
    recommended: basis.length ? recommended : undefined,
    sources,
  };
}

// When to overwrite the AI's visual guess with the researched price without
// asking: real sold data, or several asking prices, and a confident match.
export function shouldAutoApply(r: SoldResearch | undefined): boolean {
  return Boolean(
    r?.ok &&
    r.recommended !== undefined &&
    r.recommended > 0 &&
    r.confidence >= 50 &&
    (r.soldCount >= 1 || r.askingCount >= 3),
  );
}
