"use client";

import { ExternalLink, RotateCw, Search } from "lucide-react";
import { useState } from "react";
import { fetchSoldResearch } from "@/lib/sold-client";
import type { ItemGroup, ListingResult } from "@/lib/types";

interface Props {
  group: ItemGroup;
  onGroupEdit: (id: string, patch: Partial<ItemGroup>) => void;
  onEdit: (groupId: string, patch: Partial<ListingResult>) => void;
}

const money = (n: number | undefined) =>
  n === undefined ? "?" : `$${n.toFixed(2)}`;

/** Sold-price research block shown under the price on a listing card. */
export function SoldResearchPanel({ group: g, onGroupEdit, onEdit }: Props) {
  const [busy, setBusy] = useState(false);
  const r = g.soldResearch;
  const loading = busy || g.soldStatus === "loading";
  if (!g.listing) return null;

  async function run() {
    if (!g.listing) return;
    setBusy(true);
    onGroupEdit(g.id, { soldStatus: "loading" });
    const research = await fetchSoldResearch(g.listing, g.sellerNotes);
    onGroupEdit(g.id, {
      soldResearch: research,
      soldStatus: research.ok ? "ready" : "unavailable",
    });
    setBusy(false);
  }

  const suggested = r?.listPrice ?? r?.recommended;

  return (
    <div className="sold-research">
      {loading ? (
        <p className="sold-line">
          <span className="spinner small" aria-hidden="true" /> Looking up
          recent sold prices…
        </p>
      ) : r?.ok ? (
        <>
          <p className="sold-line">
            <strong>Sold-price research:</strong>{" "}
            {r.soldCount > 0 ? `${r.soldCount} sold` : "no sold results"}
            {r.askingCount > 0 ? `, ${r.askingCount} asking` : ""}
            {r.low !== undefined && r.high !== undefined
              ? ` · ${money(r.low)} to ${money(r.high)}`
              : ""}
            {` · confidence ${r.confidence}%`}
            {suggested !== undefined && (
              <>
                {" · "}
                <button
                  type="button"
                  className="comps-use"
                  onClick={() => onEdit(g.id, { suggested_price: suggested })}
                >
                  use {money(suggested)}
                  {r.listPrice !== undefined ? " (with markup)" : ""}
                </button>
              </>
            )}
          </p>
          {r.components && r.components.length > 0 && (
            <p className="sold-summary">
              Bundle, priced item by item:{" "}
              {r.components
                .map((c) => `${c.name} ${money(c.recommended)}`)
                .join(" + ")}
              {` = ${money(r.recommended)}`}
              {r.components.some((c) => c.soldCount + c.askingCount === 0)
                ? ". No comparable listings were found for at least one item, so check that price yourself."
                : ""}
            </p>
          )}
          {r.summary && <p className="sold-summary">{r.summary}</p>}
          {r.soldCount === 0 && (
            <p className="sold-summary">
              Based on asking prices only, which usually run higher than what
              items sell for.
            </p>
          )}
          {r.sources.length > 0 && (
            <details>
              <summary>See the {r.sources.length} comparable listings</summary>
              <ul className="sold-sources">
                {r.sources.map((s, i) => (
                  <li key={i}>
                    <span className={`sold-kind ${s.kind}`}>{s.kind}</span>{" "}
                    {money(s.price)}
                    {s.date ? ` · ${s.date}` : ""}
                    {s.condition ? ` · ${s.condition}` : ""}
                    {" · "}
                    {s.url ? (
                      <a href={s.url} target="_blank" rel="noopener noreferrer">
                        {s.title} <ExternalLink />
                      </a>
                    ) : (
                      s.title
                    )}
                  </li>
                ))}
              </ul>
              <p className="sold-summary">
                Checked {new Date(r.checkedAt).toLocaleString()}. Found by AI
                web search; open a link to confirm before relying on it.
              </p>
            </details>
          )}
        </>
      ) : (
        <p className="sold-line">
          {r?.error ||
            (g.soldStatus === "unavailable"
              ? "Sold-price research found nothing comparable."
              : "The price above is the AI's estimate from the photos.")}
        </p>
      )}
      {!loading && (
        <button type="button" className="btn-ghost" onClick={() => void run()}>
          {r ? (
            <>
              <RotateCw /> Re-check sold prices
            </>
          ) : (
            <>
              <Search /> Look up sold prices
            </>
          )}
        </button>
      )}
    </div>
  );
}
