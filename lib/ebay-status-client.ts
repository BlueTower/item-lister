"use client";

export interface EbayStatus {
  configured: boolean;
  connected: boolean;
}

const TTL_MS = 15_000;
let cache: { value: EbayStatus; at: number } | undefined;
let inflight: Promise<EbayStatus> | undefined;

/** Shared eBay connection probe — dedupes concurrent callers and short TTL cache. */
export function fetchEbayStatus(force = false): Promise<EbayStatus> {
  const now = Date.now();
  if (!force && cache && now - cache.at < TTL_MS)
    return Promise.resolve(cache.value);
  if (!force && inflight) return inflight;
  const request = (async () => {
    try {
      const r = await fetch("/api/ebay/status", { cache: "no-store" });
      const data = (await r.json()) as Partial<EbayStatus>;
      const value: EbayStatus = {
        configured: Boolean(data.configured),
        connected: Boolean(data.connected),
      };
      cache = { value, at: Date.now() };
      if (typeof window !== "undefined")
        window.dispatchEvent(
          new CustomEvent("ebay-status", { detail: value }),
        );
      return value;
    } catch {
      const value: EbayStatus = { configured: false, connected: false };
      return value;
    }
  })();
  inflight = request.finally(() => {
    if (inflight === request) inflight = undefined;
  });
  return inflight;
}

export function clearEbayStatusCache() {
  cache = undefined;
}