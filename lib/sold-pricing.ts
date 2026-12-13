import type { SoldResearch, SoldSource } from "./types";

// Pure helpers for the sold-price research. The model reports what it found;
// the statistics and the final suggestion are computed here so a sloppy model
// sum can't set the price.

const MAX_SOURCES = 12;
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
}

// Sold prices drive the numbers whenever there are at least two; otherwise
// asking prices fill in and the confidence is capped, since asking runs high.
export function summarizeSold(
  raw: RawSoldAnswer,
  searchUrls: ReadonlySet<string>,
  checkedAt: string,
): SoldResearch {
  const sources = cleanSources(raw.sources, searchUrls);
  const sold = sources.filter((s) => s.kind === "sold").map((s) => s.price);
  const asking = sources.filter((s) => s.kind === "asking").map((s) => s.price);
  const basis = sold.length >= 2 ? sold : [...sold, ...asking];
  const low = basis.length ? Math.min(...basis) : undefined;
  const high = basis.length ? Math.max(...basis) : undefined;
  const mid = median(basis);
  let recommended = validPrice(raw.recommended_price) ?? mid;
  // The suggestion may not leave the range of what was actually found.
  if (recommended !== undefined && basis.length >= 2)
    recommended = Math.min(high!, Math.max(low!, recommended));
  let confidence = Number(raw.confidence);
  if (!Number.isFinite(confidence)) confidence = 0;
  confidence = Math.max(0, Math.min(100, Math.round(confidence)));
  if (sold.length < 2) confidence = Math.min(confidence, 55);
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
