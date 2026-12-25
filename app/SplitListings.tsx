"use client";

import {
  ArrowLeft,
  ChevronRight,
  Download,
  Ellipsis,
  FileText,
  Plus,
  RotateCw,
  Star,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import {
  conditionGrade,
  conditionOptions,
  SIZE_REQUIRED_CATEGORIES,
} from "@/lib/categories";
import type { QueueProgress } from "@/lib/batch-queue";
import { downloadFile, listingsToCsv, listingsToJson } from "@/lib/export";
import type { ItemGroup, ListingResult, Photo } from "@/lib/types";
import { DraftControls } from "./DraftControls";
import { CopyButton, formatPrice, priceToInput } from "./ListingCard";
import { SoldResearchPanel } from "./SoldResearch";

const TITLE_LIMIT = 80;

interface SplitListingsProps {
  groups: ItemGroup[];
  photoById: (id: string) => Photo | undefined;
  /** Which item the editor shows; the first item when unset or gone. */
  openId: string | null;
  onOpen: (id: string) => void;
  onEdit: (groupId: string, patch: Partial<ListingResult>) => void;
  onGroupEdit: (id: string, patch: Partial<ItemGroup>) => void;
  onRenameSku: (groupId: string, sku: string) => void;
  onRetry: (groupId: string) => void;
  onWriteAll: () => void;
  onResume: () => void;
  onPause: () => void;
  queue:
    | (QueueProgress & {
        kind: "write" | "post";
        running: boolean;
        paused: boolean;
      })
    | null;
  onSaveProduct: (groupId: string) => void;
  onExportCsv: () => void;
  csvExport: { busy: boolean; message?: string; error?: boolean } | null;
  onAddItem: () => void;
  onSavedProducts: () => void;
  onSortPhotos: () => void;
  onNewBatch: () => void;
  busy: boolean;
}

const needsSize = (l?: ListingResult) =>
  SIZE_REQUIRED_CATEGORIES.has(l?.category ?? "") && !(l?.size ?? "").trim();
const needsPrice = (l?: ListingResult) => !(Number(l?.suggested_price) > 0);

/** The first thing missing before an item can go in the CSV, if any. */
function missing(l?: ListingResult): string | null {
  if (!l?.title.trim()) return "Needs title";
  if (l.title.length > TITLE_LIMIT) return "Title too long";
  if (needsPrice(l)) return "Needs price";
  if (needsSize(l)) return "Needs size";
  if (!l.description.trim()) return "Needs description";
  return null;
}

function Menu({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const el = ref.current;
      if (!el?.open) return;
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        el.querySelector("summary")?.focus();
      } else if (el.contains(e.target as Node)) return;
      el.open = false;
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details className="split-menu" ref={ref}>
      <summary aria-label="More" className="btn btn-ghost">
        <Ellipsis />
      </summary>
      <div
        onClick={() => {
          if (ref.current) ref.current.open = false;
        }}
      >
        {children}
      </div>
    </details>
  );
}

function Editor({
  group,
  photoById,
  onEdit,
  onGroupEdit,
  onRenameSku,
  onRetry,
  onSaveProduct,
}: { group: ItemGroup } & Pick<
  SplitListingsProps,
  | "photoById"
  | "onEdit"
  | "onGroupEdit"
  | "onRenameSku"
  | "onRetry"
  | "onSaveProduct"
>) {
  const l = group.listing;
  const sold = group.soldResearch;
  const suggested = sold?.ok ? (sold.listPrice ?? sold.recommended) : undefined;
  const photos = (
    <div className="split-photos">
      {group.photoIds.map((id, i) => {
        const p = photoById(id);
        return p ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={id} src={p.previewUrl} alt={`Photo ${i + 1}`} />
        ) : null;
      })}
    </div>
  );

  if (group.status !== "done" || !l)
    return (
      <section className="split-editor" aria-label="Item">
        {photos}
        {group.status === "writing" ? (
          <p>
            <span className="spinner small dark" aria-hidden="true" /> Writing…
          </p>
        ) : (
          <>
            {group.error && <p className="note note-error">{group.error}</p>}
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => onRetry(group.id)}
            >
              <RotateCw />{" "}
              {group.status === "error" ? "Retry" : "Write listing"}
            </button>
          </>
        )}
      </section>
    );

  const id = group.id;
  const conditions = conditionOptions(l.category);
  const grade = conditionGrade(l.category, l.condition);
  const showSize = needsSize(l) || Boolean(l.size);
  return (
    <section className="split-editor" aria-label="Item">
      {photos}
      <fieldset
        disabled={
          group.postStatus === "posted" || group.postStatus === "posting"
        }
      >
        <label className="split-field">
          <span>
            Title{" "}
            <span
              className={`count${l.title.length > TITLE_LIMIT ? " over" : ""}`}
            >
              {l.title.length}/{TITLE_LIMIT}
            </span>
          </span>
          <input
            type="text"
            className="title-input"
            value={l.title}
            onChange={(e) => onEdit(id, { title: e.target.value })}
          />
        </label>
        <div className={`split-row${showSize ? " three" : ""}`}>
          <div className="split-field">
            <label htmlFor={`price-${id}`}>Price</label>
            <div className="split-price">
              <span aria-hidden="true">$</span>
              <input
                id={`price-${id}`}
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                aria-invalid={needsPrice(l)}
                value={priceToInput(l.suggested_price)}
                onChange={(e) =>
                  onEdit(id, {
                    suggested_price:
                      e.target.value === "" ? "" : Number(e.target.value),
                  })
                }
              />
            </div>
            {group.soldStatus === "loading" ? (
              <small>Checking sold prices…</small>
            ) : (
              sold?.ok && (
                <small>
                  {sold.soldCount} sold, {sold.askingCount} asking
                  {sold.low !== undefined && sold.high !== undefined
                    ? `, ${formatPrice(sold.low)} to ${formatPrice(sold.high)}`
                    : ""}
                  {suggested !== undefined &&
                    suggested !== Number(l.suggested_price) && (
                      <>
                        {" "}
                        <button
                          type="button"
                          className="comps-use"
                          onClick={() =>
                            onEdit(id, { suggested_price: suggested })
                          }
                        >
                          Use {formatPrice(suggested)}
                        </button>
                      </>
                    )}
                </small>
              )
            )}
          </div>
          <label className="split-field">
            Condition
            <select
              value={grade}
              onChange={(e) =>
                onEdit(id, { condition: e.target.value, ebay_condition: "" })
              }
            >
              {!conditions.some((c) => c.value === grade) && (
                <option value={grade}>{grade.replace(/_/g, " ")}</option>
              )}
              {conditions.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          {showSize && (
            <label className="split-field">
              Size
              <input
                type="text"
                aria-invalid={needsSize(l)}
                value={l.size ?? ""}
                onChange={(e) => onEdit(id, { size: e.target.value })}
              />
            </label>
          )}
        </div>
        <label className="split-field">
          Description
          <textarea
            rows={8}
            value={l.description}
            onChange={(e) => onEdit(id, { description: e.target.value })}
          />
        </label>
        <div className="split-save">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={group.saveStatus === "saving"}
            onClick={() => onSaveProduct(id)}
          >
            <Star />{" "}
            {group.saveStatus === "saving"
              ? "Saving…"
              : group.savedAt
                ? "Update saved product"
                : "Save to product list"}
          </button>
          {group.saveStatus === "saved" && <span role="status">Saved</span>}
          {group.saveStatus === "error" && group.saveError && (
            <span className="err" role="alert">
              {group.saveError}
            </span>
          )}
        </div>
        <details className="split-more">
          <summary>
            <ChevronRight /> More details
          </summary>
          <div className="split-more-body">
            <label className="split-field">
              SKU
              <input
                type="text"
                value={group.sku}
                onChange={(e) => onRenameSku(id, e.target.value)}
              />
            </label>
            {group.sellerNotes && (
              <p className="seller-notes">
                <strong>Your notes:</strong> {group.sellerNotes}
              </p>
            )}
            <SoldResearchPanel
              group={group}
              onGroupEdit={onGroupEdit}
              onEdit={onEdit}
            />
            <div className="split-tools">
              <CopyButton text={l.title} label="title" />
              <CopyButton text={l.description} label="description" />
              <button
                type="button"
                className="btn-ghost"
                onClick={() => onRetry(id)}
              >
                <RotateCw /> Rewrite from photos
              </button>
            </div>
            <DraftControls
              ebayConnected={false}
              group={group}
              photoById={photoById}
              onGroupEdit={onGroupEdit}
            />
          </div>
        </details>
      </fieldset>
    </section>
  );
}

/** Desktop listings screen: every item on the left, one editor on the right. */
export function SplitListings(props: SplitListingsProps) {
  const { groups, photoById, queue, csvExport } = props;
  const current = groups.find((g) => g.id === props.openId) ?? groups[0];
  const done = groups.filter((g) => g.status === "done").length;
  const remaining = groups.filter(
    (g) => !g.cloudBatchId && (g.status === "idle" || g.status === "error"),
  ).length;
  return (
    <section aria-labelledby="listings-heading">
      <header className="split-head">
        <h1 id="listings-heading">Your listings</h1>
        <span className="split-total">{groups.length}</span>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={props.onAddItem}
        >
          <Plus /> Add item
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!done || Boolean(csvExport?.busy)}
          onClick={props.onExportCsv}
        >
          <Download /> {csvExport?.busy ? "Exporting…" : "Export CSV"}
        </button>
        <Menu>
          <button type="button" onClick={props.onSavedProducts}>
            <Star /> Saved products
          </button>
          <button
            type="button"
            disabled={!done}
            onClick={() =>
              downloadFile(
                "ebay-listings.csv",
                listingsToCsv(groups),
                "text/csv",
              )
            }
          >
            <FileText /> Download spreadsheet
          </button>
          <button
            type="button"
            disabled={!done}
            onClick={() =>
              downloadFile(
                "ebay-listings.json",
                listingsToJson(groups),
                "application/json",
              )
            }
          >
            <FileText /> Download JSON
          </button>
          <button
            type="button"
            disabled={props.busy}
            onClick={props.onSortPhotos}
          >
            <ArrowLeft /> Sort photos
          </button>
          <button
            type="button"
            className="danger"
            disabled={props.busy}
            onClick={props.onNewBatch}
          >
            <Trash2 /> Start new batch
          </button>
        </Menu>
      </header>
      {csvExport?.message && (
        <p
          className={csvExport.error ? "note note-error" : "note"}
          role={csvExport.error ? "alert" : "status"}
        >
          {csvExport.message}
        </p>
      )}
      {queue && (queue.running || queue.paused) ? (
        <div className="split-queue">
          <span aria-live="polite">
            Writing {queue.completed}/{queue.total}
          </span>
          <progress
            value={queue.completed}
            max={queue.total}
            aria-label="Batch progress"
          />
          {queue.running ? (
            <button
              type="button"
              className="btn-ghost"
              disabled={queue.paused}
              onClick={props.onPause}
            >
              {queue.paused ? "Pausing…" : "Pause"}
            </button>
          ) : (
            <button
              type="button"
              className="btn-ghost"
              onClick={props.onResume}
            >
              Resume
            </button>
          )}
        </div>
      ) : (
        remaining > 0 && (
          <div className="split-queue">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={props.onWriteAll}
            >
              Write {remaining} remaining
            </button>
          </div>
        )
      )}
      {current && (
        <div className="split">
          <nav aria-label="Items">
            {groups.map((g) => {
              const cover = photoById(g.photoIds[0]);
              const need = missing(g.listing);
              return (
                <button
                  key={g.id}
                  type="button"
                  aria-current={g.id === current.id ? "true" : undefined}
                  onClick={() => props.onOpen(g.id)}
                >
                  {cover ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={cover.previewUrl} alt="" loading="lazy" />
                  ) : (
                    <span className="split-noimg" />
                  )}
                  <span className="split-item">
                    <span className="split-title">
                      {g.listing?.title || g.name}
                    </span>
                    {g.status === "writing" ? (
                      <small>Writing…</small>
                    ) : g.status === "error" ? (
                      <small className="err">Failed</small>
                    ) : g.status !== "done" ? (
                      <small>Waiting</small>
                    ) : need ? (
                      <small className="need">{need}</small>
                    ) : (
                      <strong>{formatPrice(g.listing?.suggested_price)}</strong>
                    )}
                  </span>
                </button>
              );
            })}
          </nav>
          <Editor key={current.id} group={current} {...props} />
        </div>
      )}
    </section>
  );
}
