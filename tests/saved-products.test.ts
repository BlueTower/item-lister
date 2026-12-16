import { describe, expect, it } from "vitest";
import {
  groupFromSavedProduct,
  newestRecords,
  parseSavedProduct,
  productIdFromPathname,
  SAVED_PREFIX,
  toSavedProduct,
} from "@/lib/saved-products";
import type { ItemGroup } from "@/lib/types";

const id = "0b6f1c3e-1111-4a2b-9c3d-123456789abc";
const url = (n: number) => `https://abc.public.blob.vercel-storage.com/p/${n}.jpg`;
const group: ItemGroup = {
  id,
  sku: "K1-A",
  name: "Item 1",
  photoIds: ["a", "b"],
  status: "done",
  sellerNotes: "works",
  listing: { title: "Pyrex bowl", description: "Clean.", suggested_price: 20 },
};

describe("saved products", () => {
  it("builds and validates a record", () => {
    const rec = toSavedProduct(group, [url(1), url(2)], "data:image/jpeg;base64,xx", 5);
    expect(rec).toMatchObject({ id, sku: "K1-A", savedAt: 5, updatedAt: 5 });
    const parsed = parseSavedProduct(rec);
    expect(typeof parsed).toBe("object");
    expect(parseSavedProduct({ ...rec, photoUrls: ["https://evil.example/x.jpg"] })).toBe(
      "Invalid photo links.",
    );
    expect(parseSavedProduct({ ...rec, id: "../x" })).toBe("Invalid product id.");
    expect(
      (parseSavedProduct({ ...rec, thumb: "javascript:alert(1)" }) as { thumb?: string }).thumb,
    ).toBeUndefined();
  });

  it("keeps only the newest record per product", () => {
    const blobs = [
      { pathname: `${SAVED_PREFIX}${id}~1.json`, uploadedAt: new Date(1) },
      { pathname: `${SAVED_PREFIX}${id}~3.json`, uploadedAt: new Date(3) },
      { pathname: `${SAVED_PREFIX}${id}~2.json`, uploadedAt: new Date(2) },
      { pathname: "other/x.json", uploadedAt: new Date(9) },
    ];
    const { latest, stale } = newestRecords(blobs);
    expect(latest.get(id)?.pathname).toContain("~3");
    expect(stale.map((b) => b.pathname).sort()).toEqual([
      `${SAVED_PREFIX}${id}~1.json`,
      `${SAVED_PREFIX}${id}~2.json`,
    ]);
    expect(productIdFromPathname("saved-products/items/bad id~1.json")).toBeNull();
  });

  it("rebuilds a workspace item with reusable photo links", () => {
    const rec = toSavedProduct(group, [url(1), url(2)], undefined, 5);
    const g = groupFromSavedProduct(rec, ["n1", "n2"], 10);
    expect(g).toMatchObject({
      id,
      status: "done",
      photoIds: ["n1", "n2"],
      hostedPhotoIds: ["n1", "n2"],
      hostedPhotoUrls: [url(1), url(2)],
      savedPhotoIds: ["n1", "n2"],
      savedAt: 5,
    });
  });
});
