"use client";

import { useCallback, useEffect, useState } from "react";
import { apiPost } from "@/lib/api-client";
import type { SavedProduct } from "@/lib/saved-products";

interface SavedProductsProps {
  // Items already open in this device's workspace.
  openIds: Set<string>;
  onOpen: (product: SavedProduct) => Promise<void>;
}

function price(p: SavedProduct): string {
  const raw = p.listing?.suggested_price;
  const n = typeof raw === "string" ? parseFloat(raw) : raw;
  return n === undefined || Number.isNaN(n) ? "" : `$${n.toFixed(2)}`;
}

/**
 * The server-side product list: everything saved with "Save to product list",
 * from any device. Opening one copies it (photos included) into this device's
 * listings so it can be reviewed, fixed and saved again.
 */
export function SavedProducts({ openIds, onOpen }: SavedProductsProps) {
  const [products, setProducts] = useState<SavedProduct[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await apiPost("/api/saved-products", { action: "list" });
      const d = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        products?: SavedProduct[];
        error?: string;
      };
      if (!d.ok) throw new Error(d.error || "Could not load saved products.");
      setProducts(d.products ?? []);
    } catch (e) {
      setError((e as Error).message);
      setProducts((prev) => prev ?? []);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const open = async (p: SavedProduct) => {
    setBusy(p.id);
    setError("");
    try {
      await onOpen(p);
    } catch (e) {
      setError((e as Error).message || "Could not open this product.");
    } finally {
      setBusy(null);
    }
  };
  const remove = async (p: SavedProduct) => {
    if (confirmDelete !== p.id) {
      setConfirmDelete(p.id);
      return;
    }
    setBusy(p.id);
    setError("");
    try {
      const res = await apiPost("/api/saved-products", {
        action: "delete",
        id: p.id,
      });
      const d = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!d.ok) throw new Error(d.error || "Could not remove it.");
      setProducts((prev) => (prev ?? []).filter((x) => x.id !== p.id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
      setConfirmDelete(null);
    }
  };

  return (
    <section className="panel" aria-labelledby="saved-heading">
      <div className="result-head">
        <h3 id="saved-heading">Saved products</h3>
        {products && <span className="badge">{products.length} saved</span>}
      </div>
      {error && (
        <p className="note note-error" role="alert">
          {error}
        </p>
      )}
      {products === null ? (
        <p className="note" role="status">
          <span className="spinner" aria-hidden="true" /> Loading…
        </p>
      ) : products.length === 0 ? (
        <p className="note">
          Nothing saved yet. On any listing, tap ⭐ Save to product list to keep
          it here and open it later from your phone or computer.
        </p>
      ) : (
        <ul className="saved-list">
          {products.map((p) => (
            <li key={p.id} className="saved-item">
              {p.thumb ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.thumb} alt="" className="saved-thumb" />
              ) : (
                <span className="saved-thumb" aria-hidden="true" />
              )}
              <div className="saved-info">
                <strong>{p.listing?.title || p.name || p.sku}</strong>
                <span className="saved-meta">
                  {[
                    price(p),
                    `${p.photoUrls.length} photo${p.photoUrls.length === 1 ? "" : "s"}`,
                    `saved ${new Date(p.updatedAt).toLocaleString()}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                {p.sellerNotes && (
                  <span className="saved-notes">Note: {p.sellerNotes}</span>
                )}
              </div>
              <div className="saved-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={Boolean(busy)}
                  onClick={() => void open(p)}
                >
                  {busy === p.id && confirmDelete !== p.id ? (
                    <>
                      <span className="spinner" aria-hidden="true" /> Opening…
                    </>
                  ) : openIds.has(p.id) ? (
                    "Go to it"
                  ) : (
                    "Open to review"
                  )}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost danger"
                  disabled={Boolean(busy)}
                  onClick={() => void remove(p)}
                >
                  {confirmDelete === p.id ? "Tap again to remove" : "Remove"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
