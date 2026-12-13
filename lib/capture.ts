import type { ItemGroup, Photo } from "./types";

// eBay accepts at most 24 photos per listing.
export const MAX_ITEM_PHOTOS = 24;

// Quick capture works on the "tray": photos that don't belong to any item yet.
// Submitting turns the whole tray into one item, so the next shots start a
// fresh tray for the next item.
export function trayPhotoIds(
  photos: Pick<Photo, "id">[],
  groups: Pick<ItemGroup, "photoIds">[],
  orphanIds: string[],
): string[] {
  const taken = new Set<string>(orphanIds);
  for (const g of groups) for (const id of g.photoIds) taken.add(id);
  return photos.map((p) => p.id).filter((id) => !taken.has(id));
}
