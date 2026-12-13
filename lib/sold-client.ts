"use client";
import { currentAccessCode } from "./api-client";
import { getAnalysisModel } from "./model-preferences";
import type { ListingResult, SoldResearch } from "./types";

// Browser-side call to /api/research-sold. Never throws and never prompts:
// research is advisory and runs in the background, so any failure (including a
// missing access code) comes back as an unavailable result the card can show.
export async function fetchSoldResearch(
  listing: ListingResult,
  notes?: string,
): Promise<SoldResearch> {
  const failed = (error: string): SoldResearch => ({
    ok: false,
    checkedAt: new Date().toISOString(),
    confidence: 0,
    soldCount: 0,
    askingCount: 0,
    sources: [],
    error,
  });
  try {
    const code = currentAccessCode();
    const res = await fetch("/api/research-sold", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(code ? { "x-app-secret": code } : {}),
      },
      body: JSON.stringify({
        listing,
        notes,
        model: getAnalysisModel() ?? undefined,
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      research?: SoldResearch;
      error?: string;
    } | null;
    if (!data?.ok || !data.research)
      return failed(data?.error || "Sold-price research is unavailable.");
    return data.research;
  } catch (e) {
    return failed((e as Error).message || "Sold-price research failed.");
  }
}
