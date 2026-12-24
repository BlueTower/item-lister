"use client";

import {
  ArrowLeft,
  Camera,
  Shuffle,
  Star,
  WandSparkles,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { withConditionDefaults } from "@/lib/listing-defaults";
import {
  createAsyncQueue,
  runBatch,
  type AsyncQueue,
  type QueueProgress,
} from "@/lib/batch-queue";
import {
  loadDraft,
  saveDraft,
  savePhoto,
  loadPhoto,
  lightPhoto,
  clearDraft,
} from "@/lib/draft-store";
import { processFiles } from "@/lib/intake";
import { draftIssues } from "@/lib/client-review";
import { apiPost } from "@/lib/api-client";
import {
  getAnalysisEffort,
  getAnalysisModel,
  getSortModel,
} from "@/lib/model-preferences";
import { resizeImage } from "@/lib/resize";
import { syncShoeSizeSpecifics } from "@/lib/ebay/shoe-size";
import { buildSku } from "@/lib/sku";
import { chunkImagesForUpload } from "@/lib/uploadBatches";
import { downloadFile } from "@/lib/export";
import { MAX_ITEM_PHOTOS, trayPhotoIds } from "@/lib/capture";
import { fetchSoldResearch } from "@/lib/sold-client";
import { shouldAutoApply } from "@/lib/sold-pricing";
import { loadAccountOptions } from "@/lib/account-options-client";
import { shippingMethod } from "@/lib/categories";
import { fetchEbayStatus } from "@/lib/ebay-status-client";
import {
  applyShippingDefaults,
  rememberShipping,
} from "@/lib/shipping-defaults";
import { QuickCapture } from "./QuickCapture";
import { InstallPrompt } from "./InstallPrompt";
import { EbayConnect } from "./EbayConnect";
import { ModelSelector } from "./ModelSelector";
import { ReviewBoard } from "./ReviewBoard";
import { CloudBatch } from "./CloudBatch";
import { ListingsView } from "./ListingsView";
import { SavedProducts } from "./SavedProducts";
import { SplitListings } from "./SplitListings";
import { useWideScreen } from "@/lib/use-wide-screen";
import {
  groupFromSavedProduct,
  toSavedProduct,
  type SavedProduct,
} from "@/lib/saved-products";
import type {
  AnalyzeResponse,
  CompsSummary,
  ItemGroup,
  ListingResult,
  Photo,
  SortResponse,
} from "@/lib/types";

// "capture" is the camera-first, one-item-at-a-time screen and the default.
// "upload" → "review" is the original batch flow for a pile of mixed photos.
type Step = "capture" | "upload" | "review" | "listings";
type PostMode = "draft" | "publish";
// Big batches are sorted in chunks of SORT_CHUNK photos per request — each
// chunk's thumbnail payload stays under Vercel's 4.5 MB body limit — then
// reviewed together; items crossing a chunk boundary may need manual merging.
const MAX_PHOTOS = 1000;
const SORT_CHUNK = 100;
const WRITE_CONCURRENCY = 3;
// Quick capture runs the full pipeline per item (analyze, prepare, sold web
// search, and eBay draft staging). Cap concurrent submissions so rapid phone
// shooting doesn't slam Anthropic or eBay and trigger 429s.
const CAPTURE_CONCURRENCY = 2;
// eBay accepts at most 24 photos per listing. They ship to eBay in small
// batches (lib/uploadBatches.ts) before publish, so no single request ever
// nears Vercel's 4.5 MB body limit.
const MAX_PUBLISH_PHOTOS = 24;
// HTTP statuses worth waiting out and retrying: rate limits and transient
// platform errors.
const TRANSIENT_STATUSES = new Set([429, 502, 503, 504]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `id-${Math.floor(performance.now() * 1000)}-${Math.random()}`;
}

// Parse a fetch response as JSON, but turn non-JSON error bodies (e.g. a 413
// "Request Entity Too Large" plain-text page) into a friendly message instead
// of a cryptic "Unexpected token" error. Callers pass a hint that fits their
// step — "sort fewer photos" advice on a posting error sent sellers down the
// wrong path.
async function readJson(
  res: Response,
  tooLargeHint = "Try again with fewer or smaller photos.",
): Promise<any> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    if (res.status === 413) {
      throw new Error(
        `That was too much photo data to send at once. ${tooLargeHint}`,
      );
    }
    throw new Error(
      text.trim().slice(0, 140) || `Request failed (${res.status}).`,
    );
  }
}

export default function Home() {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [binPrefix, setBinPrefix] = useState("");
  const [step, setStep] = useState<Step>("capture");
  const [groups, setGroups] = useState<ItemGroup[]>([]);
  const [orphanIds, setOrphanIds] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [sorting, setSorting] = useState(false);
  const [sortProgress, setSortProgress] = useState<string | null>(null);
  // Where bin lettering starts — continues after SKUs already on eBay, so a
  // second batch from bin K31 gets K31-N… instead of colliding with K31-A.
  const [skuStart, setSkuStart] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [ebayConnected, setEbayConnected] = useState(false);
  const [restored, setRestored] = useState(false);
  const [saveStatus, setSaveStatus] = useState("Loading saved work…");
  const [readOnly, setReadOnly] = useState(false);
  const inFlight = useRef(new Set<string>());
  const queueBusy = useRef(false);
  const queuePause = useRef(false);
  const queueIds = useRef<string[]>([]);
  const [queue, setQueue] = useState<
    | (QueueProgress & {
        kind: "write" | "post";
        running: boolean;
        paused: boolean;
      })
    | null
  >(null);
  async function startQueue(
    ids: string[],
    kind: "write" | "post",
    worker: (id: string) => Promise<void>,
  ) {
    if (queueBusy.current || !ids.length) return;
    queueBusy.current = true;
    queueIds.current = ids;
    queuePause.current = false;
    try {
      await runBatch(ids, kind === "write" ? WRITE_CONCURRENCY : 2, worker, {
        paused: () => queuePause.current,
        progress: (p) =>
          setQueue({ ...p, kind, running: true, paused: queuePause.current }),
      });
    } finally {
      queueBusy.current = false;
      setQueue(
        (q) => q && { ...q, running: false, paused: queuePause.current },
      );
    }
  }
  const inputRef = useRef<HTMLInputElement>(null);
  const importing = useRef(false);
  const [importProgress, setImportProgress] = useState("");

  const photoMap = useMemo(() => {
    const m = new Map<string, Photo>();
    photos.forEach((p) => m.set(p.id, p));
    return m;
  }, [photos]);
  const photoById = useCallback((id: string) => photoMap.get(id), [photoMap]);

  useEffect(() => {
    let active = true;
    let release: () => void = () => {};
    // The app opens on the camera. Add ?screen=batch to the address (and
    // bookmark that) to open on the batch upload flow and resume where a
    // batch was left off, as the app did before quick capture existed.
    const batchStart =
      new URLSearchParams(window.location.search).get("screen") === "batch";
    batchMode.current = batchStart;
    if (batchStart) setStep("upload");
    const restore = async () => {
      try {
        const d = await loadDraft(true);
        if (d && active) {
          setPhotos(d.photos);
          setGroups(withConditionDefaults(d.groups));
          setOrphanIds(d.orphanIds);
          setBinPrefix(d.binPrefix);
          setSkuStart(d.skuStart);
          if (batchStart) setStep(d.step === "capture" ? "upload" : d.step);
        }
      } catch (e) {
        if (active) {
          setError((e as Error).message);
          setSaveStatus(
            "Autosave unavailable — keep this tab open and export drafts.",
          );
        }
      } finally {
        if (active) setRestored(true);
      }
    };
    if (navigator.locks)
      void navigator.locks.request(
        "listing-writer-workspace",
        { ifAvailable: true },
        async (lock) => {
          if (!active) return;
          if (!lock) {
            setReadOnly(true);
            setRestored(true);
            return;
          }
          await restore();
          await new Promise<void>((resolve) => {
            release = resolve;
            if (!active) resolve();
          });
        },
      );
    else void restore();
    return () => {
      active = false;
      release();
    };
  }, []);
  // Mark changed work unsaved before paint; older save completions cannot clear it.
  useLayoutEffect(() => {
    if (!restored || readOnly) return;
    let current = true;
    setSaveStatus("Saving…");
    const timer = setTimeout(() => {
      void saveDraft({
        version: 1,
        photos,
        groups,
        orphanIds,
        binPrefix,
        skuStart,
        step,
        updatedAt: Date.now(),
      })
        .then(() => {
          if (current) setSaveStatus("Saved on this device");
        })
        .catch(() => {
          if (current)
            setSaveStatus(
              "Could not save — device storage may be full. Keep this tab open and export drafts.",
            );
        });
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [
    restored,
    readOnly,
    photos,
    groups,
    orphanIds,
    binPrefix,
    skuStart,
    step,
  ]);

  // Latest groups, readable inside async workers without stale closures.
  const groupsRef = useRef(groups);
  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);

  const ebayConnectedRef = useRef(ebayConnected);
  useEffect(() => {
    ebayConnectedRef.current = ebayConnected;
  }, [ebayConnected]);
  // Always the newest postGroup, for work that finishes long after it started
  // (auto-saving a draft once a captured item has been written and priced).
  // True when the page was opened with ?screen=batch (the original batch flow).
  const batchMode = useRef(false);
  const postGroupRef = useRef<
    (groupId: string, mode?: PostMode) => Promise<void>
  >(async () => {});

  // Keep eBay connection status in sync (also after the connect bar updates).
  useEffect(() => {
    const sync = (force = false) =>
      fetchEbayStatus(force)
        .then((s) => setEbayConnected(s.connected))
        .catch(() => setEbayConnected(false));
    void sync();
    const onFocus = () => void sync(true);
    const onConn = () => void sync(true);
    const onStatus = (e: Event) =>
      setEbayConnected(
        Boolean((e as CustomEvent<{ connected: boolean }>).detail?.connected),
      );
    window.addEventListener("focus", onFocus);
    window.addEventListener("ebay-connection-changed", onConn);
    window.addEventListener("ebay-status", onStatus);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("ebay-connection-changed", onConn);
      window.removeEventListener("ebay-status", onStatus);
    };
  }, []);

  // ── Upload ──────────────────────────────────────────────
  const addFiles = useCallback(
    async (fileList: FileList | File[] | null) => {
      if (!fileList || fileList.length === 0 || importing.current) return;
      setError(null);
      const files = Array.from(fileList).filter((f) =>
        f.type.startsWith("image/"),
      );
      if (files.length === 0) {
        setError("Those didn't look like photos. Use JPG, PNG, or WebP.");
        return;
      }
      importing.current = true;
      let processed = 0;
      setImportProgress(
        `Preparing 0 of ${Math.min(files.length, MAX_PHOTOS - photos.length)} photos…`,
      );
      try {
        const result = await processFiles(
          files,
          MAX_PHOTOS - photos.length,
          async (file) => {
            const p = { id: newId(), ...(await resizeImage(file)) };
            await savePhoto(p);
            processed++;
            setImportProgress(`Prepared ${processed} photos…`);
            return lightPhoto(p);
          },
        );
        const resized = result.values;
        if (result.errors.length) setError(result.errors.join("; "));
        setPhotos((prev) => [...prev, ...resized].slice(0, MAX_PHOTOS));
      } catch (e) {
        setError((e as Error).message);
      } finally {
        importing.current = false;
        setImportProgress("");
      }
    },
    [photos.length],
  );

  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;

  const removePhoto = (id: string) =>
    setPhotos((prev) => prev.filter((p) => p.id !== id));

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void addFiles(e.dataTransfer.files);
  };

  // ── Sort ────────────────────────────────────────────────
  const sort = async () => {
    if (photos.length === 0) return;
    setSorting(true);
    setError(null);
    try {
      // Start bin SKU lookup alongside sorting instead of blocking sort on it.
      const skuOffsetPromise: Promise<number> = binPrefix.trim()
        ? apiPost("/api/ebay/next-sku", { prefix: binPrefix.trim() })
            .then(
              (r) =>
                readJson(r) as Promise<{ ok?: boolean; nextIndex?: number }>,
            )
            .then((d) =>
              d.ok &&
              Number.isInteger(d.nextIndex) &&
              (d.nextIndex as number) > 0
                ? (d.nextIndex as number)
                : 0,
            )
            .catch(() => 0)
        : Promise.resolve(0);

      // Sort in chunks so each request's thumbnail payload stays small.
      type RawGroup = { name: string; photoIds: string[] };
      const chunkResults: RawGroup[][] = [];
      const orphanIdsAll: string[] = [];
      for (let off = 0; off < photos.length; off += SORT_CHUNK) {
        const chunk = photos.slice(off, off + SORT_CHUNK);
        if (photos.length > SORT_CHUNK) {
          setSortProgress(
            `Sorting photos ${off + 1}–${off + chunk.length} of ${photos.length}…`,
          );
        }
        const res = await apiPost("/api/sort", {
          // Use the small thumbnail for sorting to keep the payload small.
          images: chunk.map((p) => ({
            mediaType: p.mediaType,
            data: p.previewUrl.split(",")[1],
          })),
          sortModel: getSortModel() ?? undefined,
        });
        const data = (await readJson(
          res,
          "Try sorting fewer photos per batch.",
        )) as SortResponse;
        if (!data.ok || !data.groups) {
          throw new Error(data.error || "Could not sort the photos.");
        }
        const idxToId = (i: number) => chunk[i]?.id;
        chunkResults.push(
          data.groups
            .map((g) => ({
              name: g.name,
              photoIds: g.photoIndices.map(idxToId).filter(Boolean) as string[],
            }))
            .filter((g) => g.photoIds.length > 0),
        );
        orphanIdsAll.push(
          ...((data.orphanIndices ?? [])
            .map(idxToId)
            .filter(Boolean) as string[]),
        );
      }

      // Cross-chunk identity requires review; never join physical items from one thumbnail.
      const merged: RawGroup[] = chunkResults.flat();
      const assigned = new Set<string>();
      merged.forEach((g) => g.photoIds.forEach((id) => assigned.add(id)));
      orphanIdsAll.forEach((id) => assigned.add(id));
      // Any photo the sorter never placed shouldn't vanish — surface it.
      const leftover = photos
        .filter((p) => !assigned.has(p.id))
        .map((p) => p.id);

      const skuOffset = await skuOffsetPromise;
      const nextGroups: ItemGroup[] = merged.map((g, i) => ({
        id: newId(),
        sku: `${buildSku(binPrefix, skuOffset + i).slice(0, 37)}-${newId().replace(/-/g, "").slice(0, 12)}`,
        name: g.name,
        photoIds: g.photoIds,
        status: "idle",
      }));
      setSkuStart(skuOffset);
      setGroups(nextGroups);
      setOrphanIds([...orphanIdsAll, ...leftover]);
      setStep("review");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSorting(false);
      setSortProgress(null);
    }
  };

  // ── Review edits ────────────────────────────────────────
  const rename = (groupId: string, name: string) =>
    setGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, name } : g)),
    );

  const renameSku = (groupId: string, sku: string) =>
    setGroups((prev) =>
      prev.map((g) =>
        g.id === groupId &&
        !inFlight.current.has(g.id) &&
        !g.publicationAttemptSku &&
        g.postStatus !== "posted"
          ? { ...g, sku }
          : g,
      ),
    );

  const movePhoto = (photoId: string, toGroupId: string | "orphans") => {
    setGroups((prev) =>
      prev.map((g) => {
        const nextIds =
          g.id === toGroupId
            ? g.photoIds.includes(photoId)
              ? g.photoIds
              : [...g.photoIds, photoId]
            : g.photoIds.filter((id) => id !== photoId);
        // A gained/lost photo invalidates an already-written listing — reset
        // it so "Write all listings" knows to redo this one (and only this one).
        const changed = nextIds.length !== g.photoIds.length;
        return {
          ...g,
          photoIds: nextIds,
          ...(changed
            ? {
                status: "idle" as const,
                listing: undefined,
                analysisPhotoIds: undefined,
                preparation: undefined,
                comps: undefined,
                imageUrls: undefined,
                uploadedPhotoIds: undefined,
              }
            : {}),
        };
      }),
    );
    setOrphanIds((prev) => {
      const without = prev.filter((id) => id !== photoId);
      return toGroupId === "orphans" ? [...without, photoId] : without;
    });
  };

  // Reorder photos within a group. The array order is the eBay photo order
  // (index 0 = cover/gallery image), so this is all that's needed — `writeGroup`
  // and `postGroup` re-derive their image order from `photoIds` at call time.
  const reorderPhoto = (
    groupId: string,
    fromIndex: number,
    toIndex: number,
  ) => {
    if (fromIndex === toIndex) return;
    setGroups((prev) =>
      prev.map((g) => {
        if (g.id !== groupId) return g;
        if (
          fromIndex < 0 ||
          toIndex < 0 ||
          fromIndex >= g.photoIds.length ||
          toIndex >= g.photoIds.length
        ) {
          return g;
        }
        const next = [...g.photoIds];
        const [moved] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, moved);
        return {
          ...g,
          photoIds: next,
          imageUrls: undefined,
          uploadedPhotoIds: undefined,
        };
      }),
    );
  };

  const deleteGroup = (groupId: string) =>
    setGroups((prev) => {
      const target = prev.find((g) => g.id === groupId);
      if (target && target.photoIds.length > 0) {
        setOrphanIds((o) => [...o, ...target.photoIds]);
      }
      return prev.filter((g) => g.id !== groupId);
    });

  const addGroup = () =>
    setGroups((prev) => [
      ...prev,
      {
        id: newId(),
        sku: `${buildSku(binPrefix, skuStart + prev.length).slice(0, 37)}-${newId().replace(/-/g, "").slice(0, 12)}`,
        name: `new-item-${prev.length + 1}`,
        photoIds: [],
        status: "idle",
      },
    ]);

  // After a captured item is written and priced: fill in the seller's usual
  // policies and, if nothing needs attention, stage it on eBay as a draft.
  // An item with open issues simply waits in the listings for review.
  const autoStageDraft = async (groupId: string) => {
    if (!ebayConnectedRef.current) return;
    let staged: ItemGroup | undefined;
    try {
      const options = await loadAccountOptions();
      // React runs this updater right away only when nothing else is queued.
      // With several captures in flight it runs at the next render, so wait
      // for it instead of reading `staged` too early (which silently skipped
      // the eBay draft for every item after the first).
      staged = await new Promise<ItemGroup | undefined>((resolve) => {
        const timer = setTimeout(() => resolve(undefined), 10_000);
        setGroups((prev) => {
          let found: ItemGroup | undefined;
          const out = prev.map((g) => {
            if (
              g.id !== groupId ||
              g.status !== "done" ||
              (g.postStatus && g.postStatus !== "idle")
            )
              return g;
            found = {
              ...g,
              shipping: applyShippingDefaults(g.shipping ?? {}, options),
            };
            return found;
          });
          clearTimeout(timer);
          resolve(found);
          return out;
        });
      });
    } catch {
      return;
    }
    if (!staged) return;
    groupsRef.current = groupsRef.current.map((g) =>
      g.id === groupId ? staged! : g,
    );
    if (draftIssues(staged).length) return;
    await postGroupRef.current(groupId, "draft");
  };

  // ── Write listings ──────────────────────────────────────
  const writeGroup = useCallback(
    async (groupId: string, opts?: { awaitFollowUp?: boolean }) => {
      // Snapshot this group's photos from the latest state (no stale closure).
      const group = groupsRef.current.find((g) => g.id === groupId);
      if (!group || group.cloudBatchId || inFlight.current.has(groupId)) return;
      inFlight.current.add(groupId);
      const imgs = (group.analysisPhotoIds ?? group.photoIds)
        .map((id) => photoMap.get(id))
        .filter((p): p is Photo => Boolean(p) && p!.analysisSelected !== false)
        .map((p) => ({ mediaType: p.mediaType, data: p.data }));
      setGroups((prev) =>
        prev.map((g) =>
          g.id === groupId ? { ...g, status: "writing", error: undefined } : g,
        ),
      );
      let followUp: Promise<void> | undefined;
      try {
        const res = await apiPost("/api/analyze", {
          profile: "auto",
          images: imgs,
          analysisModel: getAnalysisModel() ?? undefined,
          routerModel: getSortModel() ?? undefined,
          analysisEffort: getAnalysisEffort() ?? undefined,
          notes: group.sellerNotes,
        });
        const data = (await readJson(res)) as AnalyzeResponse;
        if (!data.ok || !data.listing) {
          throw new Error(data.error || "Could not write this listing.");
        }
        setGroups((prev) =>
          prev.map((g) =>
            g.id === groupId
              ? {
                  ...g,
                  status: "writing",
                  listing: data.listing,
                  evidencePhotoIds: [
                    ...(group.analysisPhotoIds ?? group.photoIds),
                  ],
                  usage: (data as any).usage ?? [],
                  preparation: undefined,
                  comps: undefined,
                  compsStatus: "loading",
                  soldResearch: undefined,
                  soldStatus: "loading",
                }
              : g,
          ),
        );
        // Sold-price research (Claude web search) only needs the analyzed
        // listing text/specifics and seller notes — not eBay's category_id or
        // aspect schema — so start it in parallel with /api/ebay/prepare.
        const soldDone = fetchSoldResearch(data.listing, group.sellerNotes);
        // Resolve final category/schema before review, never during publication.
        // Both eBay lookups need an API connection; without one the item goes
        // out in the draft CSV and is ready as soon as it is written.
        let researchListing = data.listing;
        const useEbayApi = (await fetchEbayStatus()).connected;
        if (!useEbayApi)
          setGroups((prev) =>
            prev.map((g) =>
              g.id === groupId
                ? { ...g, status: "done", compsStatus: undefined }
                : g,
            ),
          );
        else try {
          const pr = await apiPost("/api/ebay/prepare", {
            listing: data.listing,
            images: imgs,
            enrich: true,
          });
          const pd = await readJson(pr);
          if (pd.ok) researchListing = pd.listing;
          setGroups((prev) =>
            prev.map((g) =>
              g.id === groupId
                ? pd.ok
                  ? {
                      ...g,
                      status: "done",
                      listing: pd.listing,
                      preparation: pd.preparation,
                      usage: [...(g.usage ?? []), ...(pd.usage ?? [])],
                    }
                  : { ...g, status: "done", preparationError: pd.error }
                : g,
            ),
          );
        } catch (e) {
          setGroups((prev) =>
            prev.map((g) =>
              g.id === groupId
                ? {
                    ...g,
                    status: "done",
                    preparationError: (e as Error).message,
                  }
                : g,
            ),
          );
        }
        // Market price check — advisory and best-effort, so it runs in the
        // background and silently stays hidden if it can't answer.
        const compsDone = (async () => {
          if (!useEbayApi) return;
          try {
            const res = await apiPost("/api/ebay/comps", {
              listing: researchListing,
            });
            const d = (await readJson(res)) as {
              ok?: boolean;
              comps?: CompsSummary;
            };
            if (d.ok && d.comps?.ok) {
              setGroups((prev) =>
                prev.map((g) =>
                  g.id === groupId && g.listing === researchListing
                    ? { ...g, comps: d.comps, compsStatus: "ready" }
                    : g,
                ),
              );
            } else {
              setGroups((prev) =>
                prev.map((g) =>
                  g.id === groupId && g.listing === researchListing
                    ? { ...g, compsStatus: "unavailable" }
                    : g,
                ),
              );
            }
          } catch {
            setGroups((prev) =>
              prev.map((g) =>
                g.id === groupId && g.listing === researchListing
                  ? { ...g, compsStatus: "unavailable" }
                  : g,
              ),
            );
          }
        })();
        // Settle the in-flight sold-price research once prepare & comps finish.
        // Its price replaces the photo-only guess when the match is solid and
        // the seller hasn't edited the draft in the meantime. Captured items
        // are then saved to eBay as a draft automatically.
        followUp = (async () => {
          const [research] = await Promise.all([
            soldDone,
            compsDone.catch(() => {}),
          ]);
          setGroups((prev) =>
            prev.map((g) => {
              if (g.id !== groupId || !g.listing) return g;
              const base = {
                ...g,
                soldResearch: research,
                soldStatus: research.ok
                  ? ("ready" as const)
                  : ("unavailable" as const),
              };
              const price = research.listPrice ?? research.recommended;
              return g.listing === researchListing &&
                price &&
                shouldAutoApply(research)
                ? { ...base, listing: { ...g.listing, suggested_price: price } }
                : base;
            }),
          );
          if (group.autoDraft) await autoStageDraft(groupId);
        })().catch(() => {});
      } catch (e) {
        setGroups((prev) =>
          prev.map((g) =>
            g.id === groupId
              ? { ...g, status: "error", error: (e as Error).message }
              : g,
          ),
        );
      } finally {
        inFlight.current.delete(groupId);
      }
      if (opts?.awaitFollowUp && followUp) await followUp;
    },
    [photoMap],
  );
  const writeGroupRef = useRef(writeGroup);
  writeGroupRef.current = writeGroup;

  // Bounded background queue for Quick Capture submissions so rapid phone
  // capture drains smoothly without slamming Anthropic and eBay in parallel.
  const [captureBusy, setCaptureBusy] = useState(false);
  const mountedRef = useRef(true);
  const captureQueueRef = useRef<AsyncQueue<string> | null>(null);
  if (!captureQueueRef.current) {
    captureQueueRef.current = createAsyncQueue<string>(
      CAPTURE_CONCURRENCY,
      async (id) => {
        const current = groupsRef.current.find((g) => g.id === id);
        if (!current || current.status !== "idle") return;
        await writeGroupRef.current(id, { awaitFollowUp: true });
      },
      {
        onChange: ({ active, pending }) => {
          if (mountedRef.current) setCaptureBusy(active + pending > 0);
        },
      },
    );
  }
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      captureQueueRef.current?.clear();
    };
  }, []);

  const writeAll = async () => {
    // Only write listings that don't exist yet. Re-running everything after a
    // trip back to the review step re-billed the AI for unchanged listings
    // (issue #30) — groups whose photos changed are reset to "idle" by
    // movePhoto, so they (and only they) get rewritten here.
    const usable = groups
      .filter(
        (g) =>
          g.photoIds.length > 0 &&
          !g.cloudBatchId &&
          (g.status === "idle" || g.status === "error"),
      )
      .map((g) => g.id);
    setStep("listings");
    if (usable.length === 0) return;
    await startQueue(usable, "write", writeGroup);
  };

  const editGroup = (id: string, patch: Partial<ItemGroup>) =>
    setGroups((prev) =>
      prev.map((g) => (g.id === id ? { ...g, ...patch } : g)),
    );
  const editListing = (groupId: string, patch: Partial<ListingResult>) =>
    setGroups((prev) =>
      prev.map((g) =>
        g.id === groupId &&
        g.listing &&
        g.status !== "writing" &&
        g.postStatus !== "posted" &&
        g.postStatus !== "posting"
          ? {
              ...g,
              listing: {
                ...g.listing,
                ...patch,
                ...(patch.size !== undefined
                  ? {
                      // Shoe categories: US Shoe Size / Shoe Width follow the
                      // edited size (EU/UK converted to US).
                      item_specifics: syncShoeSizeSpecifics(
                        {
                          ...g.listing,
                          size: patch.size,
                          item_specifics: {
                            ...g.listing.item_specifics,
                            Size: patch.size,
                          },
                        },
                        g.preparation?.aspects ?? [],
                      ),
                      evidence: {},
                    }
                  : {}),
              },
              comps: undefined,
              compsStatus: "stale",
            }
          : g,
      ),
    );

  const postGroup = useCallback(
    async (groupId: string, mode: PostMode = "publish") => {
      const group = groupsRef.current.find((g) => g.id === groupId);
      if (
        !group ||
        !group.listing ||
        group.postStatus === "posted" ||
        inFlight.current.has(groupId)
      )
        return;
      const issues = draftIssues(group);
      if (
        groupsRef.current.some((g) => g.id !== groupId && g.sku === group.sku)
      )
        issues.push("Another item in this batch has the same SKU.");
      if (issues.length) {
        editGroup(groupId, {
          postStatus: "error",
          postError: issues.join("; "),
        });
        return;
      }
      inFlight.current.add(groupId);
      setGroups((prev) =>
        prev.map((g) =>
          g.id === groupId
            ? { ...g, postStatus: "posting", postError: undefined }
            : g,
        ),
      );
      try {
        const images = await Promise.all(
          group.photoIds.map(async (id) => {
            const p = (await loadPhoto(id)) ?? photoMap.get(id);
            if (!p)
              throw new Error(
                "A selected photo is missing from device storage. Add it again before posting.",
              );
            return { mediaType: p.mediaType, data: p.uploadData ?? p.data };
          }),
        );
        // 1. Ship the photos to eBay first, in batches small enough that no
        // single request can hit Vercel's 4.5 MB body limit — the old
        // all-in-one publish request 413-failed on photo-heavy listings.
        const alreadyUploaded =
          group.uploadedPhotoIds?.join(",") === group.photoIds.join(",")
            ? group.imageUrls
            : undefined;
        const imageUrls: string[] = alreadyUploaded ? [...alreadyUploaded] : [];
        let uploadedCount = 0;
        for (const batch of chunkImagesForUpload(
          alreadyUploaded ? [] : images,
        )) {
          for (let attempt = 0; ; attempt++) {
            const res = await apiPost("/api/ebay/upload-photos", {
              sku: group.sku,
              images: batch,
              startIndex: uploadedCount,
            });
            if (attempt < 2 && TRANSIENT_STATUSES.has(res.status)) {
              await sleep(res.status === 429 ? 65_000 : 8_000);
              continue;
            }
            const d = (await readJson(res)) as {
              ok?: boolean;
              error?: string;
              urls?: string[];
              errors?: string[];
            };
            if (!d.ok)
              throw new Error(d.error || "Could not upload photos to eBay.");
            if (!Array.isArray(d.urls) || d.urls.length !== batch.length)
              throw new Error(
                `Some selected photos failed to upload. Nothing was published.${
                  d.errors?.length
                    ? ` ${d.errors.join(" ")}`
                    : " Retry the upload."
                }`,
              );
            imageUrls.push(...d.urls);
            break;
          }
          uploadedCount += batch.length;
        }
        if (imageUrls.length === 0) {
          throw new Error("Could not upload any photos to eBay.");
        }
        if (imageUrls.length !== images.length)
          throw new Error("All selected photos must upload before posting.");
        const uploadWarnings: string[] = [];
        const uploaded = {
          ...group,
          imageUrls,
          uploadedPhotoIds: [...group.photoIds],
          postStatus: "posting" as const,
          publicationAttemptSku: group.sku,
        };
        editGroup(groupId, uploaded);
        await saveDraft({
          version: 1,
          photos: [...photoMap.values()],
          groups: groupsRef.current.map((g) =>
            g.id === groupId ? uploaded : g,
          ),
          orphanIds,
          binPrefix,
          skuStart,
          step: "listings",
          updatedAt: Date.now(),
        });
        // 2. Publish with the eBay-hosted URLs (a few KB instead of megabytes).
        let data: {
          success: boolean;
          listingId?: string;
          offerId?: string;
          draft?: boolean;
          error?: string;
          alreadyListed?: boolean;
          warnings?: string[];
        } | null = null;
        let hadTransientRetry = false;
        for (let attempt = 0; ; attempt++) {
          const res = await apiPost("/api/ebay/publish", {
            sku: group.sku,
            listing: group.listing,
            imageUrls,
            shipping: group.shipping,
            review: group.preparation,
            expectedPhotoCount: group.photoIds.length,
            // "draft" stops at an unpublished offer in the eBay account.
            draftOnly: mode === "draft",
            // This item staged its own draft earlier: later edits may replace it.
            allowDraftUpdate: Boolean(group.offerId),
          });
          // Wait out rate limits / transient platform errors instead of dying
          // mid-batch with "try again later".
          if (attempt < 2 && TRANSIENT_STATUSES.has(res.status)) {
            hadTransientRetry = true;
            await sleep(res.status === 429 ? 65_000 : 8_000);
            continue;
          }
          data = await readJson(res);
          break;
        }
        // A retried publish that finds the SKU already live means the earlier
        // attempt actually landed before the timeout — that's a success.
        if (
          data &&
          !data.success &&
          data.alreadyListed &&
          (hadTransientRetry || group.publicationAttemptSku === group.sku) &&
          data.listingId
        ) {
          data = { success: true, listingId: data.listingId };
        }
        if (!data?.success)
          throw new Error(data?.error || "eBay rejected the listing.");
        // The policies that just worked become the defaults for the next item.
        rememberShipping(group.shipping);
        const allWarnings = [...uploadWarnings, ...(data.warnings ?? [])];
        const staged = Boolean(data.draft);
        setGroups((prev) =>
          prev.map((g) =>
            g.id === groupId
              ? {
                  ...g,
                  postStatus: staged ? "drafted" : "posted",
                  offerId: data!.offerId ?? g.offerId,
                  listingId: staged ? g.listingId : data!.listingId,
                  postError: undefined,
                  postWarnings: allWarnings.length ? allWarnings : undefined,
                }
              : g,
          ),
        );
      } catch (e) {
        setGroups((prev) =>
          prev.map((g) =>
            g.id === groupId
              ? { ...g, postStatus: "error", postError: (e as Error).message }
              : g,
          ),
        );
      } finally {
        inFlight.current.delete(groupId);
      }
    },
    [photoMap, orphanIds, binPrefix, skuStart],
  );
  postGroupRef.current = postGroup;

  // Save every ready item to eBay as a draft (nothing goes live).
  const draftAll = async (selected?: string[]) => {
    const ready = groupsRef.current
      .filter(
        (g) =>
          (!selected || selected.includes(g.id)) &&
          g.status === "done" &&
          g.postStatus !== "posted" &&
          g.postStatus !== "drafted" &&
          !draftIssues(g).length,
      )
      .map((g) => g.id);
    await startQueue(ready, "post", (id) => postGroup(id, "draft"));
  };

  const postAll = async (selected?: string[]) => {
    const ready = groupsRef.current
      .filter(
        (g) =>
          (!selected || selected.includes(g.id)) &&
          g.status === "done" &&
          g.postStatus !== "posted" &&
          !draftIssues(g).length,
      )
      .map((g) => g.id);
    await startQueue(ready, "post", (id) => postGroup(id, "publish"));
  };

  const hasWork = photos.length > 0 || groups.length > 0;
  const busy =
    sorting ||
    captureBusy ||
    Boolean(queue?.running) ||
    groups.some((g) => g.status === "writing" || g.postStatus === "posting");

  // Keep the screen on while writing/posting so Android doesn't suspend the tab.
  useEffect(() => {
    if (!busy) return;
    type WakeLockSentinel = { release: () => Promise<void> };
    type WakeLockNavigator = Navigator & {
      wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinel> };
    };
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    const acquire = async () => {
      if (gone || document.hidden) return;
      try {
        lock =
          (await (navigator as WakeLockNavigator).wakeLock?.request(
            "screen",
          )) ?? null;
      } catch {
        lock = null;
      }
    };
    void acquire();
    const onVis = () => {
      if (document.visibilityState === "visible" && busy) void acquire();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", onVis);
      void lock?.release();
    };
  }, [busy]);

  async function startNewBatch() {
    const unposted = groups.filter(
      (g) => g.listing && g.postStatus !== "posted",
    ).length;
    const warning = unposted
      ? `${unposted} written listing${unposted === 1 ? " has" : "s have"} not been posted to eBay and will be deleted.\n\n`
      : "";
    if (
      !window.confirm(
        `${warning}Start a new batch? This clears every photo and draft saved on this device.`,
      )
    )
      return;
    try {
      captureQueueRef.current?.clear();
      await clearDraft();
      setPhotos([]);
      setGroups([]);
      setOrphanIds([]);
      setBinPrefix("");
      setSkuStart(0);
      setStep(batchMode.current ? "upload" : "capture");
      setQueue(null);
      setSortProgress(null);
      setError(null);
    } catch {
      setError(
        "Could not clear saved work. Close other lister tabs and try again.",
      );
    }
  }

  // ── eBay draft CSV (Seller Hub > Reports > Uploads) ─────
  // Works without eBay API keys: photos go to Vercel Blob for public links,
  // the server builds eBay's draft-listings file, and the seller uploads it
  // on eBay themselves. Each row lands in eBay Drafts, unpublished.
  const [csvExport, setCsvExport] = useState<{
    busy: boolean;
    message?: string;
    error?: boolean;
  } | null>(null);
  const exportEbayDraftCsv = async () => {
    const ready = groupsRef.current.filter(
      (g) => g.status === "done" && g.listing && g.photoIds.length > 0,
    );
    if (!ready.length) return;
    setCsvExport({ busy: true, message: "Preparing photos…" });
    try {
      const items: {
        sku: string;
        listing: ListingResult;
        photoUrls: string[];
      }[] = [];
      let n = 0;
      for (const group of ready) {
        n++;
        // eBay takes 12 photos per listing from this file.
        const ids = group.photoIds.slice(0, 12);
        const fresh =
          group.hostedPhotoIds?.join(",") === ids.join(",") &&
          group.hostedPhotoUrls?.length === ids.length &&
          Date.now() - (group.hostedAt ?? 0) < 20 * 86_400_000;
        let urls = fresh ? [...(group.hostedPhotoUrls as string[])] : [];
        if (!fresh) {
          setCsvExport({
            busy: true,
            message: `Uploading photos for item ${n} of ${ready.length}…`,
          });
          const images = await Promise.all(
            ids.map(async (id) => {
              const p = (await loadPhoto(id)) ?? photoMap.get(id);
              if (!p)
                throw new Error(
                  `A photo for ${group.sku} is missing from this device.`,
                );
              return { mediaType: p.mediaType, data: p.uploadData ?? p.data };
            }),
          );
          let uploaded = 0;
          for (const batch of chunkImagesForUpload(images)) {
            for (let attempt = 0; ; attempt++) {
              const res = await apiPost("/api/photos/host", {
                sku: group.sku,
                images: batch,
                startIndex: uploaded,
              });
              if (attempt < 2 && TRANSIENT_STATUSES.has(res.status)) {
                await sleep(res.status === 429 ? 65_000 : 5_000);
                continue;
              }
              const d = (await readJson(res)) as {
                ok?: boolean;
                urls?: string[];
                error?: string;
              };
              if (!d.ok || d.urls?.length !== batch.length)
                throw new Error(d.error || "Could not upload photos.");
              urls.push(...d.urls);
              break;
            }
            uploaded += batch.length;
          }
          editGroup(group.id, {
            hostedPhotoIds: ids,
            hostedPhotoUrls: urls,
            hostedAt: Date.now(),
          });
        }
        items.push({
          sku: group.sku,
          listing: group.listing as ListingResult,
          photoUrls: urls,
        });
      }
      setCsvExport({ busy: true, message: "Building the eBay file…" });
      const res = await apiPost("/api/ebay/draft-csv", { items });
      const d = (await readJson(res)) as {
        ok?: boolean;
        csv?: string;
        skipped?: string[];
        error?: string;
      };
      if (!d.ok || !d.csv)
        throw new Error(d.error || "Could not build the file.");
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
      downloadFile(`ebay-drafts-${stamp}.csv`, d.csv, "text/csv");
      // eBay's draft upload has no shipping column, so name what to set there.
      const mediaMail = items
        .filter(
          (i) =>
            shippingMethod(i.listing.category) &&
            !d.skipped?.includes(i.sku),
        )
        .map((i) => i.sku);
      const count = items.length - (d.skipped?.length ?? 0);
      setCsvExport({
        busy: false,
        message: `Downloaded ${count} draft${count === 1 ? "" : "s"}. Upload at Seller Hub > Reports > Uploads.${
          mediaMail.length
            ? ` Set USPS Media Mail on: ${mediaMail.join(", ")}.`
            : ""
        }${
          d.skipped?.length ? ` Skipped: ${d.skipped.join(", ")}.` : ""
        }`,
      });
    } catch (e) {
      setCsvExport({ busy: false, message: (e as Error).message, error: true });
    }
  };

  // ── Save to product list ────────────────────────────────
  // Keeps a copy of one item on the server (Vercel Blob, behind the access
  // code) so it can be opened again later from any device to review and fix.
  const [showSaved, setShowSaved] = useState(false);
  const [openItemId, setOpenItemId] = useState<string | null>(null);
  const wide = useWideScreen();
  const uploadKeptPhotos = async (group: ItemGroup): Promise<string[]> => {
    const ids = group.photoIds;
    if (
      group.savedPhotoIds?.join(",") === ids.join(",") &&
      group.savedPhotoUrls?.length === ids.length
    )
      return [...group.savedPhotoUrls];
    const images = await Promise.all(
      ids.map(async (id) => {
        const p = (await loadPhoto(id)) ?? photoMap.get(id);
        if (!p)
          throw new Error("A photo for this item is missing from this device.");
        return { mediaType: p.mediaType, data: p.uploadData ?? p.data };
      }),
    );
    const urls: string[] = [];
    for (const batch of chunkImagesForUpload(images)) {
      for (let attempt = 0; ; attempt++) {
        const res = await apiPost("/api/photos/host", {
          sku: group.sku,
          productId: group.id,
          images: batch,
          startIndex: urls.length,
        });
        if (attempt < 2 && TRANSIENT_STATUSES.has(res.status)) {
          await sleep(res.status === 429 ? 65_000 : 5_000);
          continue;
        }
        const d = (await readJson(res)) as {
          ok?: boolean;
          urls?: string[];
          error?: string;
        };
        if (!d.ok || d.urls?.length !== batch.length)
          throw new Error(d.error || "Could not upload photos.");
        urls.push(...d.urls);
        break;
      }
    }
    return urls;
  };
  const saveToProductList = async (groupId: string) => {
    const group = groupsRef.current.find((g) => g.id === groupId);
    if (!group || group.saveStatus === "saving" || !group.photoIds.length)
      return;
    editGroup(groupId, { saveStatus: "saving", saveError: undefined });
    try {
      const urls = await uploadKeptPhotos(group);
      // Read again: the seller may have edited the item during the upload.
      const latest = groupsRef.current.find((g) => g.id === groupId) ?? group;
      const product = toSavedProduct(
        latest,
        urls,
        photoMap.get(latest.photoIds[0])?.previewUrl,
      );
      const res = await apiPost("/api/saved-products", {
        action: "save",
        product,
      });
      const d = (await readJson(res)) as {
        ok?: boolean;
        product?: SavedProduct;
        error?: string;
      };
      if (!d.ok || !d.product)
        throw new Error(d.error || "Could not save the product.");
      editGroup(groupId, {
        saveStatus: "saved",
        savedAt: d.product.savedAt,
        savedPhotoIds: group.photoIds,
        savedPhotoUrls: urls,
      });
    } catch (e) {
      editGroup(groupId, {
        saveStatus: "error",
        saveError: (e as Error).message,
      });
    }
  };
  // Brings a saved product back into this device's workspace for editing.
  const openSavedProduct = async (product: SavedProduct) => {
    setOpenItemId(product.id);
    if (groupsRef.current.some((g) => g.id === product.id)) {
      setShowSaved(false);
      setStep("listings");
      return;
    }
    const loaded: Photo[] = [];
    for (const [i, url] of product.photoUrls.entries()) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Could not load photo ${i + 1}.`);
      const blob = await res.blob();
      const file = new File([blob], `saved-${i + 1}.jpg`, {
        type: blob.type || "image/jpeg",
      });
      const p: Photo = { id: newId(), ...(await resizeImage(file)) };
      await savePhoto(p);
      loaded.push(lightPhoto(p));
    }
    const group = groupFromSavedProduct(
      product,
      loaded.map((p) => p.id),
    );
    setPhotos((prev) => [...prev, ...loaded]);
    setGroups((prev) => [...prev, ...withConditionDefaults([group])]);
    setShowSaved(false);
    setStep("listings");
  };

  const usableGroups = useMemo(
    () => groups.filter((g) => g.photoIds.length > 0),
    [groups],
  );

  // ── Quick capture ───────────────────────────────────────
  // The tray is every photo not yet part of an item. Submitting turns the tray
  // into one new item and starts writing it; the next shots begin a new tray.
  const trayPhotos = useMemo(() => {
    const ids = new Set(trayPhotoIds(photos, groups, orphanIds));
    return photos.filter((p) => ids.has(p.id));
  }, [photos, groups, orphanIds]);

  const submitCapture = (notes: string) => {
    const ids = trayPhotos.map((p) => p.id);
    if (!ids.length || ids.length > MAX_ITEM_PHOTOS) return;
    setError(null);
    const id = newId();
    const index = skuStart + groupsRef.current.length;
    const group: ItemGroup = {
      id,
      sku: `${buildSku(binPrefix, index).slice(0, 37)}-${id.replace(/-/g, "").slice(0, 12)}`,
      name: `Item ${groupsRef.current.length + 1}`,
      photoIds: ids,
      status: "idle",
      sellerNotes: notes.trim() || undefined,
      autoDraft: true,
    };
    // writeGroup reads groupsRef, so the new item must be visible there now.
    groupsRef.current = [...groupsRef.current, group];
    setGroups((prev) => [...prev, group]);
    captureQueueRef.current?.enqueue(id);
  };

  // Desktop without an eBay connection gets the list with an editor beside it.
  // With one, the batch table and its eBay bulk actions are shown instead.
  const split = step === "listings" && wide && !ebayConnected;
  // On the capture and split screens the routine "Saving…/Saved" status is kept for
  // screen readers only; a save problem still shows.
  const saveTrouble = /unavailable|Could not save/.test(saveStatus);
  const quietStatus = (step === "capture" || split) && !saveTrouble;
  const saveBar = (
    <div className="save-bar">
      <p
        role="status"
        style={
          quietStatus
            ? {
                position: "absolute",
                width: 1,
                height: 1,
                overflow: "hidden",
                clip: "rect(0 0 0 0)",
                whiteSpace: "nowrap",
              }
            : undefined
        }
      >
        {saveStatus}
      </p>
      {hasWork && !split && (
        <button
          type="button"
          className="btn btn-ghost danger"
          onClick={startNewBatch}
          disabled={busy}
          title={busy ? "Wait for writing or posting to finish" : undefined}
        >
          Start new batch
        </button>
      )}
    </div>
  );
  const pageChrome = (
    <>
      {saveBar}
      <header className="masthead">
        <span className="logo-mark" aria-hidden="true">
          <WandSparkles />
        </span>
        <div>
          <h1>Listing Writer</h1>
          <p>Photograph an item · add a note · get a priced eBay draft.</p>
        </div>
      </header>
      <EbayConnect />
      <InstallPrompt />
    </>
  );

  const editItem = (id: string, patch: Partial<ItemGroup>) => {
    const current = groupsRef.current.find((g) => g.id === id);
    if (
      current &&
      !inFlight.current.has(id) &&
      current.postStatus !== "posted"
    )
      editGroup(id, patch);
  };
  const resumeQueue = () =>
    queue?.kind === "post" ? void postAll(queueIds.current) : void writeAll();
  const pauseQueue = () => {
    queuePause.current = true;
    setQueue((q) => q && { ...q, paused: true });
  };

  if (!restored) return <main className="wrap">Restoring saved work…</main>;
  if (readOnly)
    return (
      <main className="wrap">
        This workspace is already open in another tab. Close that tab and reload
        here to avoid conflicting edits.
      </main>
    );
  return (
    <main className={step === "listings" ? "wrap wrap-wide" : "wrap"}>
      {/* The capture screen opens straight on the camera; the save status,
          batch reset and account controls sit below it instead. */}
      {split ? saveBar : step !== "capture" && pageChrome}

      {(step === "capture" || (step === "listings" && !split) || showSaved) && (
        <p className="capture-switch">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setShowSaved(!showSaved)}
          >
            {showSaved ? (
              <>
                <ArrowLeft /> Back
              </>
            ) : (
              <>
                <Star /> Saved products
              </>
            )}
          </button>
        </p>
      )}
      {showSaved && (
        <SavedProducts
          openIds={new Set(groups.map((g) => g.id))}
          onOpen={openSavedProduct}
        />
      )}

      {!showSaved && step === "capture" && (
        <QuickCapture
          tray={trayPhotos}
          items={usableGroups}
          importProgress={importProgress}
          error={error}
          onAddFiles={(files) => addFilesRef.current(files)}
          onRemovePhoto={removePhoto}
          onSubmit={submitCapture}
          onOpenListings={() => setStep("listings")}
          onBatchMode={() => setStep("upload")}
        />
      )}
      {step === "capture" && (
        <>
          {saveBar}
          <EbayConnect />
          <InstallPrompt />
        </>
      )}

      {!showSaved && step === "upload" && (
        <>
          <p className="capture-switch">
            <button
              type="button"
              className="comps-use"
              onClick={() => setStep("capture")}
            >
              <ArrowLeft /> Back to quick capture (one item at a time)
            </button>
          </p>
          {groups.length > 0 && (
            <p className="note" role="note">
              You already have {groups.length} item
              {groups.length === 1 ? "" : "s"} in progress. Sorting here
              regroups every photo and replaces those items.
            </p>
          )}
          <section className="hero">
            <h2>
              Dump every photo. <em>We&rsquo;ll sort it out.</em>
            </h2>
            <p>
              Add all your photos for the whole batch at once. The app groups
              them into separate items, then writes a polished eBay listing for
              each one.
            </p>
          </section>

          <section className="panel" aria-labelledby="upload-heading">
            <h2 id="upload-heading" className="section-label">
              1 · Add all your photos
            </h2>

            <div className="field bin-field">
              <label htmlFor="bin">
                Bin / SKU code{" "}
                <span
                  style={{
                    fontWeight: 400,
                    textTransform: "none",
                    letterSpacing: 0,
                  }}
                >
                  (where these items are stored)
                </span>
              </label>
              <input
                id="bin"
                type="text"
                placeholder="e.g. K75"
                value={binPrefix}
                onChange={(e) => setBinPrefix(e.target.value)}
                autoCapitalize="characters"
              />
              <span className="field-hint">
                Each item gets{" "}
                {binPrefix
                  ? `${binPrefix.trim()}-A, ${binPrefix.trim()}-B`
                  : "A, B, C"}
                … with a unique suffix to prevent collisions across devices. If
                this bin already has listings on eBay, lettering continues where
                it left off. You can edit any SKU after sorting.
              </span>
            </div>

            <div
              className={`dropzone${dragging ? " dragging" : ""}`}
              role="button"
              tabIndex={0}
              onClick={() => inputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ")
                  inputRef.current?.click();
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
            >
              <span className="icon" aria-hidden="true">
                <Camera />
              </span>
              <strong>Tap to choose photos, or drag them all here</strong>
              <span>
                Every item in the batch · up to {MAX_PHOTOS} photos · JPG, PNG,
                WebP
              </span>
              <input
                ref={inputRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => void addFiles(e.target.files)}
              />
            </div>

            {importProgress && <p aria-live="polite">{importProgress}</p>}
            {photos.length > 0 && (
              <div className="thumbs" aria-label="Selected photos">
                {photos.map((p) => (
                  <div className="thumb" key={p.id}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p.previewUrl} alt="" />
                    <button
                      type="button"
                      aria-label="Remove photo"
                      onClick={() => removePhoto(p.id)}
                    >
                      <X />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div
              className="result-actions"
              style={{ borderTop: "none", paddingTop: 0 }}
            >
              <ModelSelector />
              <button
                type="button"
                className="btn btn-ghost"
                disabled={
                  !photos.length ||
                  photos.length > 24 ||
                  sorting ||
                  Boolean(importProgress)
                }
                onClick={() => {
                  const id = newId();
                  setGroups([
                    {
                      id,
                      sku: `${buildSku(binPrefix, 0).slice(0, 37)}-${id.replace(/-/g, "").slice(0, 12)}`,
                      name: "Single item",
                      photoIds: photos.map((p) => p.id),
                      status: "idle",
                    },
                  ]);
                  setOrphanIds([]);
                  setStep("review");
                }}
              >
                These photos are one item
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={sort}
                disabled={
                  photos.length === 0 || sorting || Boolean(importProgress)
                }
              >
                {sorting ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> Sorting{" "}
                    {photos.length} photos…
                  </>
                ) : (
                  <>
                    <Shuffle /> Sort {photos.length || ""} photos into items
                  </>
                )}
              </button>
            </div>

            {error && (
              <p className="note note-error" role="alert">
                {error}
              </p>
            )}
          </section>

          {sorting && (
            <section className="panel">
              <div className="loading-card">
                <span className="spinner" aria-hidden="true" />
                <span>
                  {sortProgress ??
                    "Grouping photos by item, then double-checking for mixed-up or split items. This takes a little while for big batches."}
                </span>
              </div>
            </section>
          )}
        </>
      )}

      {!showSaved && (step === "review" || step === "listings") && (
        <CloudBatch
          groups={usableGroups}
          photos={photos}
          onResult={editGroup}
          onOpen={() => setStep("listings")}
        />
      )}
      {!showSaved && step === "review" && (
        <ReviewBoard
          groups={groups}
          orphanIds={orphanIds}
          photoById={photoById}
          onRename={rename}
          onRenameSku={renameSku}
          onMovePhoto={movePhoto}
          onReorderPhoto={reorderPhoto}
          onDeleteGroup={deleteGroup}
          onAddGroup={addGroup}
          onWriteAll={writeAll}
          onBack={() => setStep("upload")}
        />
      )}

      {!showSaved && step === "listings" && !split && (
        <p className="capture-switch">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setStep("capture")}
          >
            <Camera /> Capture another item
          </button>
        </p>
      )}
      {!showSaved && split && (
        <SplitListings
          groups={usableGroups}
          photoById={photoById}
          openId={openItemId}
          onOpen={setOpenItemId}
          onEdit={editListing}
          onGroupEdit={editItem}
          onRenameSku={renameSku}
          onRetry={writeGroup}
          onWriteAll={writeAll}
          onResume={resumeQueue}
          onPause={pauseQueue}
          queue={queue}
          onSaveProduct={(id) => void saveToProductList(id)}
          onExportCsv={() => void exportEbayDraftCsv()}
          csvExport={csvExport}
          onAddItem={() => setStep("capture")}
          onSavedProducts={() => setShowSaved(true)}
          onSortPhotos={() => setStep("review")}
          onNewBatch={startNewBatch}
          busy={busy}
        />
      )}
      {!showSaved && step === "listings" && !split && (
        <ListingsView
          groups={usableGroups}
          photoById={photoById}
          ebayConnected={ebayConnected}
          onEdit={editListing}
          onGroupEdit={editItem}
          onRenameSku={renameSku}
          onRetry={writeGroup}
          onPost={(id) => void postGroup(id, "publish")}
          onDraft={(id) => void postGroup(id, "draft")}
          onPostAll={postAll}
          onDraftAll={draftAll}
          onWriteAll={writeAll}
          onResume={resumeQueue}
          queue={queue}
          onPause={pauseQueue}
          onBack={() => setStep("review")}
          onExportEbayCsv={() => void exportEbayDraftCsv()}
          onSaveProduct={(id) => void saveToProductList(id)}
          csvExport={csvExport}
        />
      )}
    </main>
  );
}
