import type { ItemGroup, Photo } from "./types";
export interface WorkspaceDraft {
  version: 1;
  photos: Photo[];
  groups: ItemGroup[];
  orphanIds: string[];
  binPrefix: string;
  skuStart: number;
  step: "capture" | "upload" | "review" | "listings";
  updatedAt: number;
}
const DB = "listing-writer-drafts";
let dbPromise: Promise<IDBDatabase> | null = null;

function resetDb() {
  dbPromise = null;
}

function getDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB, 3);
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains("workspace"))
          r.result.createObjectStore("workspace");
        if (!r.result.objectStoreNames.contains("photos"))
          r.result.createObjectStore("photos");
        if (!r.result.objectStoreNames.contains("assets"))
          r.result.createObjectStore("assets");
      };
      r.onsuccess = () => {
        const db = r.result;
        db.onversionchange = () => {
          db.close();
          resetDb();
        };
        db.onclose = () => resetDb();
        resolve(db);
      };
      r.onerror = () => {
        resetDb();
        reject(r.error);
      };
      r.onblocked = () =>
        reject(
          new Error(
            "Close other lister tabs, then reload to update photo storage.",
          ),
        );
    });
  }
  return dbPromise;
}

export function lightPhoto(p: Photo): Photo {
  const { original, uploadData, ...rest } = p;
  return rest;
}

async function get<T>(store: string, key: string): Promise<T | undefined> {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readonly");
    const r = tx.objectStore(store).get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function loadPhotosBatch(
  ids: string[],
  lightweight: boolean,
): Promise<Map<string, Photo>> {
  if (!ids.length) return new Map();
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const map = new Map<string, Photo>();
    const tx = db.transaction(["photos", "assets"], "readonly");
    tx.onerror = () => reject(tx.error);
    let left = ids.length;
    const done = () => {
      left--;
      if (left === 0) resolve(map);
    };
    for (const id of ids) {
      const photoReq = tx.objectStore("photos").get(id);
      photoReq.onsuccess = () => {
        const photo = photoReq.result as Photo | undefined;
        if (!photo) {
          done();
          return;
        }
        if (lightweight) {
          map.set(id, lightPhoto(photo));
          done();
          return;
        }
        const assetReq = tx.objectStore("assets").get(id);
        assetReq.onsuccess = () => {
          map.set(id, { ...photo, ...(assetReq.result as Partial<Photo>) });
          done();
        };
        assetReq.onerror = () => reject(assetReq.error);
      };
      photoReq.onerror = () => reject(photoReq.error);
    }
  });
}

export async function loadPhoto(
  id: string,
  lightweight = false,
): Promise<Photo | undefined> {
  const photo = await get<Photo>("photos", id);
  if (!photo) return undefined;
  return lightweight
    ? lightPhoto(photo)
    : { ...photo, ...(await get<Partial<Photo>>("assets", id)) };
}

export async function savePhoto(photo: Photo) {
  const db = await getDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["photos", "assets"], "readwrite");
    tx.objectStore("photos").put(lightPhoto(photo), photo.id);
    if (photo.original || photo.uploadData)
      tx.objectStore("assets").put(
        { original: photo.original, uploadData: photo.uploadData },
        photo.id,
      );
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

export async function loadDraft(
  lightweight = false,
): Promise<WorkspaceDraft | null> {
  const d = await get<WorkspaceDraft>("workspace", "current");
  if (!d) return null;
  if (d.version !== 1 || !Array.isArray(d.photos) || !Array.isArray(d.groups))
    throw new Error("Saved draft version cannot be restored.");
  // Migrate existing production drafts before dropping any large assets from memory.
  for (const p of d.photos) {
    if (p.data) await savePhoto(p);
  }
  const loaded = await loadPhotosBatch(
    d.photos.map((p) => p.id),
    lightweight,
  );
  const photos: Photo[] = [];
  for (const p of d.photos) {
    const stored = loaded.get(p.id);
    if (!stored)
      throw new Error(
        "A saved photo is missing. Keep this tab open and restore the original photo.",
      );
    photos.push({ ...stored, analysisSelected: p.analysisSelected });
  }
  d.photos = photos;
  d.groups = d.groups.map((g: ItemGroup) => ({
    ...g,
    status: g.status === "writing" ? "idle" : g.status,
    saveStatus: g.saveStatus === "saving" ? undefined : g.saveStatus,
    postStatus: g.postStatus === "posting" ? "error" : g.postStatus,
    postError:
      g.postStatus === "posting"
        ? "Publication was interrupted. Retry to check eBay before posting again."
        : g.postError,
  }));
  return d;
}

let queue: Promise<void> = Promise.resolve();
const saved = new WeakSet<Photo>();
export function saveDraft(draft: WorkspaceDraft): Promise<void> {
  queue = queue
    .catch(() => {})
    .then(async () => {
      const db = await getDb();
      const assets = draft.photos.filter((p) => !saved.has(p));
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(
          ["workspace", "photos", "assets"],
          "readwrite",
        );
        for (const p of assets) {
          tx.objectStore("photos").put(lightPhoto(p), p.id);
          if (p.original || p.uploadData)
            tx.objectStore("assets").put(
              { original: p.original, uploadData: p.uploadData },
              p.id,
            );
        }
        const previous = tx.objectStore("workspace").get("current");
        const ids = new Set(draft.photos.map((p) => p.id));
        previous.onsuccess = () => {
          for (const p of previous.result?.photos ?? [])
            if (!ids.has(p.id)) {
              tx.objectStore("photos").delete(p.id);
              tx.objectStore("assets").delete(p.id);
            }
        };
        tx.objectStore("workspace").put(
          {
            ...draft,
            photos: draft.photos.map((p) => ({
              id: p.id,
              analysisSelected: p.analysisSelected,
            })),
          },
          "current",
        );
        tx.oncomplete = () => {
          assets.forEach((p) => saved.add(p));
          resolve();
        };
        tx.onabort = tx.onerror = () => reject(tx.error);
      });
    });
  return queue;
}
// Queued behind pending autosaves so an in-flight save cannot resurrect the batch.
export function clearDraft(): Promise<void> {
  queue = queue
    .catch(() => {})
    .then(async () => {
      const db = await getDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(
          ["workspace", "photos", "assets"],
          "readwrite",
        );
        for (const store of ["workspace", "photos", "assets"])
          tx.objectStore(store).clear();
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(tx.error);
      });
    });
  return queue;
}