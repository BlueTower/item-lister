import { test, expect, type Page } from "@playwright/test";

// Desktop listings without eBay connected: item list with an editor beside it.
const photo =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=";
const SHOTS = process.env.REVIEW_SHOTS_DIR;

async function seed(page: Page, count = 3) {
  await page.route("**/api/ebay/status", (r) =>
    r.fulfill({ json: { configured: true, connected: false } }),
  );
  await page.route("**/api/models", (r) =>
    r.fulfill({ json: { sortModels: [], analysisModels: [] } }),
  );
  await page.goto("/");
  await expect(page.getByText("Restoring saved work…")).toBeHidden();
  await page.evaluate(
    async ({ photo, count }) => {
      const titles = [
        "Charles Dickens Five Novels Barnes & Noble Leatherbound Collectible Edition 2010",
        "Apple USB-C 96W Power Adapter + USB-C to MagSafe 3 Cable 2m Bundle A2166 A2363",
      ];
      const photos = Array.from({ length: count }, (_, i) => ({
        id: `p${i}`,
        mediaType: "image/png",
        previewUrl: photo,
        data: photo.split(",")[1],
      }));
      const groups = photos.map((p, i) => ({
        id: `g${i}`,
        sku: `A-${i}`,
        name: `Item ${i + 1}`,
        photoIds: [p.id],
        status: "done",
        listing: {
          title: titles[i] ?? `Item ${i + 1}`,
          description: "Clean copy.",
          condition: "VERY_GOOD",
          suggested_price: i === 2 ? "" : 25 + i,
          item_specifics: {},
        },
        ...(i === 0 && {
          soldStatus: "ready",
          soldResearch: {
            ok: true,
            checkedAt: new Date().toISOString(),
            confidence: 62,
            soldCount: 2,
            askingCount: 7,
            low: 19.6,
            high: 25,
            recommended: 22,
            sources: [],
          },
        }),
      }));
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("listing-writer-drafts");
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("workspace", "readwrite");
          tx.objectStore("workspace").put(
            {
              version: 1,
              photos,
              groups,
              orphanIds: [],
              binPrefix: "A",
              skuStart: 0,
              step: "listings",
              updatedAt: Date.now(),
            },
            "current",
          );
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      });
    },
    { photo, count },
  );
  await page.goto("/?screen=batch");
  await expect(
    page.getByRole("heading", { name: "Your listings" }),
  ).toBeVisible();
}

test("picking an item opens it in the editor, and edits show in the list and persist", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await seed(page);
  const items = page.getByRole("navigation", { name: "Items" });
  await expect(items.getByRole("button")).toHaveCount(3);
  await expect(page.locator(".title-input")).toHaveValue(/Charles Dickens/);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/split.png` });
  await page.getByRole("button", { name: "Use $22.00" }).click();
  await expect(items.getByRole("button").first()).toContainText("$22.00");

  const third = items.getByRole("button", { name: /Item 3/ });
  await expect(third).toContainText("Needs price");
  await third.click();
  await expect(third).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".title-input")).toHaveValue("Item 3");
  await page.getByLabel("Price", { exact: true }).fill("12.5");
  await expect(third).toContainText("$12.50");
  await page.locator(".title-input").fill("Blue mug");
  await expect(items).toContainText("Blue mug");
  await expect(page.getByRole("status")).toContainText("Saved on this device");
  await page.reload();
  await expect(items).toContainText("Blue mug");
  await expect(items).toContainText("$12.50");
});

test("only Add item, Export CSV and the menu show; the menu closes on Escape", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await seed(page);
  await expect(page.getByRole("button", { name: "Add item" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Export CSV" })).toBeEnabled();
  await expect(page.getByText("Batch table")).toHaveCount(0);
  await expect(page.getByText("Shipping for selected")).toHaveCount(0);
  await expect(page.getByLabel("SKU")).toBeHidden();
  await page.getByText("More details").click();
  await expect(page.getByLabel("SKU")).toHaveValue("A-0");

  const newBatch = page.getByRole("button", { name: "Start new batch" });
  await expect(newBatch).toBeHidden();
  await page.getByLabel("More", { exact: true }).click();
  await expect(newBatch).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/split-open.png` });
  await page.keyboard.press("Escape");
  await expect(newBatch).toBeHidden();
});

test("a long list scrolls on its own, and a narrow window switches to one at a time", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 700 });
  await seed(page, 40);
  const items = page.getByRole("navigation", { name: "Items" });
  expect(await items.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(
    true,
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 412, height: 900 });
  await expect(page.locator(".focus-count strong")).toHaveText("1 of 40");
  await expect(items).toHaveCount(0);
  await expect(page.getByText("Batch table")).toBeHidden();
});
