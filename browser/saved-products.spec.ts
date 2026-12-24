import { test, expect, type Page } from "@playwright/test";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=",
  "base64",
);

// A fake camera so the in-page viewfinder can be exercised without hardware.
// PW_CHROME lets a machine without Playwright's bundled browser point at an
// installed Chrome; CI leaves it unset.
test.use({
  permissions: ["camera"],
  launchOptions: {
    ...(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : {}),
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      ...(process.env.PW_CHROME ? ["--no-sandbox"] : []),
    ],
  },
});

interface Seen {
  saved: any[];
  hosted: any[];
  analyze: any[];
  sold: any[];
  publish: any[];
}

async function setup(page: Page, connected: boolean): Promise<Seen> {
  const seen: Seen = { analyze: [], sold: [], publish: [], saved: [], hosted: [] };
  await page.route("**/api/ebay/status", (r) =>
    r.fulfill({ json: { connected } }),
  );
  await page.route("**/api/models", (r) =>
    r.fulfill({ json: { sortModels: [], analysisModels: [] } }),
  );
  await page.route("**/api/analyze", (r) => {
    const body = r.request().postDataJSON();
    seen.analyze.push(body);
    return r.fulfill({
      json: {
        ok: true,
        listing: {
          title: `Canon EOS Rebel T5 #${seen.analyze.length}`,
          description: "Tested and working.",
          brand: "Canon",
          item_type: "Camera",
          condition: "EXCELLENT",
          suggested_price: 90,
          item_specifics: { Brand: "Canon", Model: "T5" },
        },
        usage: [],
      },
    });
  });
  await page.route("**/api/ebay/prepare", (r) => {
    const l = r.request().postDataJSON().listing;
    return r.fulfill({
      json: {
        ok: true,
        listing: { ...l, category_id: "625", ebay_condition: "USED_EXCELLENT" },
        preparation: {
          categoryId: "625",
          categoryName: "Cameras",
          aspects: [
            {
              name: "Brand",
              required: true,
              usage: "REQUIRED",
              mode: "FREE_TEXT",
              cardinality: "SINGLE",
              values: [],
            },
          ],
          conditions: [{ value: "USED_EXCELLENT", label: "Used" }],
          expiresAt: Date.now() + 3600000,
          signature: "test",
          issues: [],
        },
      },
    });
  });
  await page.route("**/api/ebay/comps", (r) =>
    r.fulfill({ json: { ok: false, error: "Research unavailable" } }),
  );
  await page.route("**/api/research-sold", (r) => {
    seen.sold.push(r.request().postDataJSON());
    return r.fulfill({
      json: {
        ok: true,
        research: {
          ok: true,
          checkedAt: new Date().toISOString(),
          identified: "Canon EOS Rebel T5 kit",
          summary: "Two recent sales of the same kit.",
          confidence: 80,
          soldCount: 2,
          askingCount: 1,
          low: 149,
          high: 199.99,
          median: 174.5,
          recommended: 175,
          sources: [
            { title: "T5 kit", price: 149, kind: "sold", date: "2026-07-11" },
            { title: "T5 kit pristine", price: 199.99, kind: "sold" },
            { title: "T5 kit listed", price: 189.99, kind: "asking" },
          ],
        },
      },
    });
  });
  await page.route("**/api/ebay/options", (r) =>
    r.fulfill({
      json: {
        ok: true,
        options: {
          fulfillment: [{ id: "ship", name: "My shipping" }],
          payment: [{ id: "pay", name: "My payment" }],
          returns: [{ id: "ret", name: "My returns" }],
          locations: [{ id: "home", name: "My real origin" }],
        },
      },
    }),
  );
  await page.route("**/api/ebay/upload-photos", (r) => {
    const b = r.request().postDataJSON();
    return r.fulfill({
      json: {
        ok: true,
        urls: b.images.map(
          (_: unknown, i: number) =>
            `https://i.ebayimg.com/${b.sku}-${b.startIndex + i}.jpg`,
        ),
      },
    });
  });
  await page.route("**/api/ebay/publish", (r) => {
    const b = r.request().postDataJSON();
    seen.publish.push(b);
    return r.fulfill({
      json: b.draftOnly
        ? { success: true, sku: b.sku, draft: true, offerId: "offer1" }
        : { success: true, sku: b.sku, offerId: "offer1", listingId: "999" },
    });
  });
  return seen;
}


const BLOB = "https://store1.public.blob.vercel-storage.com";

async function mockSaved(page: Page, seen: Seen, products: any[] = []) {
  await page.route("**/api/photos/host", (r) => {
    const b = r.request().postDataJSON();
    seen.hosted.push(b);
    return r.fulfill({
      json: {
        ok: true,
        urls: b.images.map(
          (_: unknown, i: number) =>
            `${BLOB}/saved-products/photos/${b.productId}/${b.startIndex + i + 1}.jpg`,
        ),
      },
    });
  });
  await page.route("**/api/saved-products", (r) => {
    const b = r.request().postDataJSON();
    if (b.action === "save") {
      seen.saved.push(b.product);
      products = [b.product, ...products.filter((p) => p.id !== b.product.id)];
      return r.fulfill({ json: { ok: true, product: b.product } });
    }
    if (b.action === "delete") {
      products = products.filter((p) => p.id !== b.id);
      return r.fulfill({ json: { ok: true } });
    }
    return r.fulfill({ json: { ok: true, products } });
  });
  await page.route(`${BLOB}/**`, (r) =>
    r.fulfill({ body: png, contentType: "image/png" }),
  );
}

test("save a listing to the product list, then find it under Saved products", async ({
  page,
}) => {
  const seen = await setup(page, false);
  await mockSaved(page, seen);
  await page.goto("/");
  await expect(page.getByText("Restoring saved work…")).toBeHidden();
  const shutter = page.getByRole("button", { name: "Take photo" });
  await expect
    .poll(() =>
      page.locator(".viewfinder video").evaluate((v: HTMLVideoElement) => v.videoWidth),
    )
    .toBeGreaterThan(0);
  await shutter.click();
  await expect(page.locator(".thumb")).toHaveCount(1);
  await page.getByLabel(/Notes/).fill("Lens has dust");
  await page.getByRole("button", { name: "Submit item (1)" }).click();
  await expect(page.getByText("Ready to review")).toBeVisible();
  await page.getByRole("button", { name: /Review 1 listing/ }).click();

  await page.getByRole("button", { name: "Save to product list" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect(seen.hosted).toHaveLength(1);
  expect(seen.hosted[0].productId).toBeTruthy();
  expect(seen.saved).toHaveLength(1);
  expect(seen.saved[0]).toMatchObject({
    sellerNotes: "Lens has dust",
    photoUrls: [expect.stringContaining(BLOB)],
  });
  expect(seen.saved[0].thumb).toMatch(/^data:image\//);

  // Saving again reuses the stored photos.
  await page.getByRole("button", { name: "Update saved product" }).click();
  await expect.poll(() => seen.saved.length).toBe(2);
  expect(seen.hosted).toHaveLength(1);

  await page.getByLabel("More", { exact: true }).click();
  await page.getByRole("button", { name: "Saved products" }).click();
  await expect(page.getByRole("heading", { name: "Saved products" })).toBeVisible();
  await expect(page.getByText("Canon EOS Rebel T5 #1")).toBeVisible();
  await expect(page.getByText("Note: Lens has dust")).toBeVisible();
  await page.getByRole("button", { name: "Go to it" }).click();
  await expect(page.getByRole("heading", { name: "Your listings" })).toBeVisible();
});

test("open a saved product on another device to review and fix it", async ({
  page,
}) => {
  const seen = await setup(page, false);
  const product = {
    version: 1,
    id: "0b6f1c3e-1111-4a2b-9c3d-123456789abc",
    savedAt: Date.now() - 86_400_000,
    updatedAt: Date.now() - 3_600_000,
    sku: "K1-A",
    name: "Item 1",
    sellerNotes: "works",
    listing: {
      title: "Pyrex mixing bowl 2.5 qt",
      description: "Clean bowl.",
      suggested_price: 24.5,
      condition: "GOOD",
    },
    photoUrls: [`${BLOB}/saved-products/photos/x/1.jpg`, `${BLOB}/saved-products/photos/x/2.jpg`],
  };
  await mockSaved(page, seen, [product]);
  await page.goto("/");
  await expect(page.getByText("Restoring saved work…")).toBeHidden();
  await page.getByRole("button", { name: "Saved products" }).click();
  await expect(page.getByText("Pyrex mixing bowl 2.5 qt")).toBeVisible();
  await expect(page.getByText(/\$24\.50 · 2 photos/)).toBeVisible();
  await page.getByRole("button", { name: "Open to review" }).click();
  await expect(page.getByRole("heading", { name: "Your listings" })).toBeVisible();
  await expect(page.locator('input[value="Pyrex mixing bowl 2.5 qt"]').first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Update saved product" })).toBeVisible();

  // Removing takes two taps.
  await page.getByLabel("More", { exact: true }).click();
  await page.getByRole("button", { name: "Saved products" }).click();
  await page.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("button", { name: "Tap again to remove" }).click();
  await expect(page.getByText("Nothing saved yet.")).toBeVisible();
});
