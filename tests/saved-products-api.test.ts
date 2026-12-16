import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const store = new Map<string, { body: string; uploadedAt: Date }>();
let clock = 1;
const url = (p: string) => `https://s.public.blob.vercel-storage.com/${p}`;
vi.mock("@vercel/blob", () => ({
  put: vi.fn(async (pathname: string, body: string) => {
    store.set(pathname, { body: String(body), uploadedAt: new Date(clock++) });
    return { url: url(pathname) };
  }),
  list: vi.fn(async ({ prefix }: { prefix: string }) => ({
    blobs: [...store.entries()]
      .filter(([p]) => p.startsWith(prefix))
      .map(([p, v]) => ({ pathname: p, url: url(p), uploadedAt: v.uploadedAt })),
    hasMore: false,
  })),
  del: vi.fn(async (urls: string[]) => {
    for (const u of urls) store.delete(u.replace(url(""), ""));
  }),
}));

const id = "0b6f1c3e-1111-4a2b-9c3d-123456789abc";
const post = async (body: unknown) => {
  const { POST } = await import("@/app/api/saved-products/route");
  const res = await POST(
    new NextRequest("http://x/api/saved-products", {
      method: "POST",
      headers: { "x-app-secret": "s", "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, json: await res.json() };
};

beforeEach(() => {
  store.clear();
  process.env.APP_SECRET = "s";
  process.env.BLOB_READ_WRITE_TOKEN = "t";
  vi.stubGlobal("fetch", async (u: string) => {
    const hit = store.get(u.replace(url(""), ""));
    return new Response(hit?.body ?? "", { status: hit ? 200 : 404 });
  });
});

it("saves, updates in place, lists and deletes products", async () => {
  const product = {
    id,
    sku: "K1-A",
    name: "Item 1",
    photoUrls: [url(`saved-products/photos/${id}/1-a.jpg`)],
    listing: { title: "Bowl", description: "x" },
  };
  store.set(`saved-products/photos/${id}/1-a.jpg`, { body: "img", uploadedAt: new Date(0) });
  store.set(`saved-products/photos/${id}/9-old.jpg`, { body: "img", uploadedAt: new Date(0) });
  expect((await post({ action: "save", product })).json.ok).toBe(true);
  const first = (await post({ action: "list" })).json.products[0];
  await post({ action: "save", product: { ...product, savedAt: 999, listing: { title: "Bowl v2", description: "x" } } });
  const { products } = (await post({ action: "list" })).json;
  expect(products).toHaveLength(1);
  expect(products[0].listing.title).toBe("Bowl v2");
  expect(products[0].savedAt).toBe(first.savedAt);
  // One record kept, and the photo no longer used is gone.
  expect([...store.keys()].filter((k) => k.startsWith("saved-products/items/"))).toHaveLength(1);
  expect(store.has(`saved-products/photos/${id}/9-old.jpg`)).toBe(false);
  expect(store.has(`saved-products/photos/${id}/1-a.jpg`)).toBe(true);

  expect((await post({ action: "delete", id })).json.ok).toBe(true);
  expect(store.size).toBe(0);
});

it("needs the access code", async () => {
  process.env.APP_SECRET = "other";
  expect((await post({ action: "list" })).status).toBe(401);
});
