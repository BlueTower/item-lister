import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=",
  "base64",
);

test("without the eBay API a book has book fields only and exports as a CSV draft", async ({
  page,
}) => {
  const apiCalls: string[] = [];
  page.on("request", (r) => {
    if (/\/api\/ebay\/(prepare|comps|options)/.test(r.url()))
      apiCalls.push(r.url());
  });
  await page.route("**/api/ebay/status", (r) =>
    r.fulfill({ json: { configured: false, connected: false } }),
  );
  await page.route("**/api/models", (r) =>
    r.fulfill({ json: { sortModels: [], analysisModels: [] } }),
  );
  await page.route("**/api/research-sold", (r) =>
    r.fulfill({ json: { ok: false } }),
  );
  await page.route("**/api/photos/host", (r) =>
    r.fulfill({ json: { ok: true, urls: ["https://h.example/a.jpg"] } }),
  );
  await page.route("**/api/analyze", (r) =>
    r.fulfill({
      json: {
        ok: true,
        listing: {
          title: "Charles Dickens Five Novels Leatherbound",
          description: "Leatherbound collection.",
          category: "book",
          condition: "EXCELLENT",
          brand: "Barnes & Noble",
          suggested_price: 25,
          item_specifics: { Author: "Charles Dickens" },
        },
      },
    }),
  );
  await page.goto("/?screen=batch");
  await expect(page.getByText("Restoring saved work…")).toBeHidden();
  await page
    .locator("input[type=file]")
    .setInputFiles([{ name: "a.png", mimeType: "image/png", buffer: png }]);
  await page.getByRole("button", { name: "These photos are one item" }).click();
  await page.getByRole("button", { name: /Write.*listing/i }).click();

  const card = page.locator(".split");
  await card.getByText("More details").click();
  await expect(card.getByLabel("Category", { exact: true })).toHaveValue(
    "book",
  );
  await expect(card.getByText("USPS Media Mail")).toBeVisible();
  await expect(card.getByLabel("Author", { exact: true })).toHaveValue(
    "Charles Dickens",
  );
  await expect(card.getByLabel("Language", { exact: true })).toHaveValue("");
  await expect(card).not.toContainText(
    /clothing department|with(out)? tags|polic/i,
  );
  await expect(card.getByLabel("Review issues")).toHaveCount(0);
  await expect(card.getByRole("navigation")).toContainText("$25.00");
  if (process.env.REVIEW_SHOTS_DIR)
    await page.screenshot({
      path: `${process.env.REVIEW_SHOTS_DIR}/book.png`,
      fullPage: true,
    });

  // The access code prompt belongs to the server route, so answer it here.
  let sent: { items: { listing: { category: string } }[] } | undefined;
  await page.route("**/api/ebay/draft-csv", (r) => {
    sent = r.request().postDataJSON();
    return r.fulfill({ json: { ok: true, csv: "csv-body", skipped: [] } });
  });
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: /Export.*CSV/ }).click();
  expect(readFileSync((await (await download).path())!, "utf8")).toBe(
    "csv-body",
  );
  expect(sent!.items[0].listing.category).toBe("book");
  await expect(page.getByText(/Set USPS Media Mail on:/)).toBeVisible();
  expect(apiCalls).toEqual([]);
});
