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
  analyze: any[];
  sold: any[];
  publish: any[];
}

async function setup(page: Page, connected: boolean): Promise<Seen> {
  const seen: Seen = { analyze: [], sold: [], publish: [] };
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

test("opens on the camera; shoot, add a note, submit → a priced eBay draft that is not live", async ({
  page,
}) => {
  const seen = await setup(page, true);
  await page.goto("/");
  await expect(page.getByText("Restoring saved work…")).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "Photograph one item" }),
  ).toBeVisible();

  // The viewfinder is live without any tap.
  const shutter = page.getByRole("button", { name: "Take photo" });
  await expect(shutter).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator(".viewfinder video")
        .evaluate((v: HTMLVideoElement) => v.videoWidth),
    )
    .toBeGreaterThan(0);

  await shutter.click();
  await expect(page.locator(".thumb")).toHaveCount(1);
  await shutter.click();
  await expect(page.locator(".thumb")).toHaveCount(2);

  await page
    .getByLabel(/Notes/)
    .fill("Tested, works.   Includes charger and battery.");
  await page.getByRole("button", { name: "Submit item (2)" }).click();

  // The tray is empty for the next item straight away.
  await expect(page.locator(".capture > .thumbs .thumb")).toHaveCount(0);
  await expect(page.getByLabel(/Notes/)).toHaveValue("");
  await expect(page.getByText("Draft saved in eBay")).toBeVisible();

  // The note and both photos went to the analysis and the price research.
  expect(seen.analyze).toHaveLength(1);
  expect(seen.analyze[0].images).toHaveLength(2);
  expect(seen.analyze[0].notes).toBe(
    "Tested, works.   Includes charger and battery.",
  );
  expect(seen.sold).toHaveLength(1);
  expect(seen.sold[0].notes).toContain("Includes charger");
  expect(seen.sold[0].listing.title).toBe("Canon EOS Rebel T5 #1");

  // Saved to eBay as a draft only, with the researched price.
  expect(seen.publish).toHaveLength(1);
  expect(seen.publish[0].draftOnly).toBe(true);
  expect(seen.publish[0].expectedPhotoCount).toBe(2);
  expect(seen.publish[0].listing.suggested_price).toBe(175);
  expect(seen.publish[0].shipping).toMatchObject({
    fulfillmentPolicyId: "ship",
    paymentPolicyId: "pay",
    returnPolicyId: "ret",
    locationKey: "home",
  });

  await page.getByRole("button", { name: /Review 1 listing/ }).click();
  await expect(
    page.getByRole("heading", { name: "Your listings" }),
  ).toBeVisible();
  await expect(page.locator(".price-input input")).toHaveValue("175");
  await expect(
    page.getByText("Saved to your eBay account as a draft", { exact: false }),
  ).toBeVisible();
  await expect(page.locator(".sold-research")).toContainText("2 sold");
  await expect(page.locator(".seller-notes")).toContainText("Tested, works.");
  await expect(page.locator(".result-head .badge")).toContainText(
    "1 saved as eBay drafts · 0 posted",
  );

  // Edit, then publish: the staged draft is updated and goes live once.
  await page.locator(".price-input input").fill("165");
  await page.getByRole("button", { name: "Post this to eBay" }).click();
  await expect(
    page.getByText("Posted to eBay", { exact: false }),
  ).toBeVisible();
  expect(seen.publish).toHaveLength(2);
  expect(seen.publish[1].draftOnly).toBe(false);
  expect(seen.publish[1].allowDraftUpdate).toBe(true);
  expect(seen.publish[1].listing.suggested_price).toBe(165);
  expect(seen.publish[1].sku).toBe(seen.publish[0].sku);

  // Reopening the app lands on the camera again, with the work kept.
  await expect(page.getByRole("status")).toContainText("Saved on this device");
  await page.reload();
  await expect(page.getByText("Restoring saved work…")).toBeHidden();
  await expect(page.getByRole("button", { name: "Take photo" })).toBeVisible();
  await expect(page.locator(".capture-recent")).toContainText("Live on eBay");
});

test("with no in-page camera, picked photos still work and each submission is its own listing", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      value: undefined,
      configurable: true,
    });
  });
  const seen = await setup(page, false);
  await page.goto("/");
  await expect(page.getByText("Restoring saved work…")).toBeHidden();
  await expect(
    page.getByText("The in-page camera isn’t available", { exact: false }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Take photo" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /Submit item/ }),
  ).toBeDisabled();

  const gallery = page.locator(".capture input[type=file][multiple]");
  await gallery.setInputFiles([
    { name: "one.png", mimeType: "image/png", buffer: png },
  ]);
  await expect(page.locator(".thumb")).toHaveCount(1);
  await page.getByRole("button", { name: "Submit item (1)" }).click();
  await expect(page.locator(".capture > .thumbs .thumb")).toHaveCount(0);

  await gallery.setInputFiles([
    { name: "two.png", mimeType: "image/png", buffer: png },
    { name: "three.png", mimeType: "image/png", buffer: png },
  ]);
  await expect(page.locator(".thumb")).toHaveCount(2);
  await page.getByLabel(/Notes/).fill("Second item, untested.");
  await page.getByRole("button", { name: "Submit item (2)" }).click();

  await expect(
    page.getByRole("button", { name: /Review 2 listings/ }),
  ).toBeVisible();
  await expect.poll(() => seen.analyze.length).toBe(2);
  expect(seen.analyze.map((a) => a.images.length)).toEqual([1, 2]);
  expect(seen.analyze[0].notes).toBeUndefined();
  expect(seen.analyze[1].notes).toBe("Second item, untested.");

  // eBay isn't connected: nothing is sent there, the drafts wait in the app.
  await expect(page.locator(".capture-recent")).toContainText(
    "Ready to review",
  );
  await expect.poll(() => seen.sold.length).toBe(2);
  expect(seen.publish).toHaveLength(0);
  await expect(
    page.getByText("Connect eBay (top of page) to save drafts", {
      exact: false,
    }),
  ).toBeVisible();
});

test("the original batch flow is still one tap away and at ?screen=batch", async ({
  page,
}) => {
  await setup(page, false);
  await page.goto("/");
  await expect(page.getByText("Restoring saved work…")).toBeHidden();
  await page.getByRole("button", { name: "Use batch upload instead" }).click();
  await expect(
    page.getByRole("button", { name: "These photos are one item" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Back to quick capture/ }).click();
  await expect(
    page.getByRole("heading", { name: "Photograph one item" }),
  ).toBeVisible();
  await page.goto("/?screen=batch");
  await expect(page.getByText("Restoring saved work…")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "These photos are one item" }),
  ).toBeVisible();
});

test("rapid quick-capture submissions are bounded to 2 concurrent pipelines and all finish", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      value: undefined,
      configurable: true,
    });
  });
  const seen = await setup(page, true);

  let activeAnalyze = 0;
  let maxActiveAnalyze = 0;
  let activeSold = 0;
  let maxActiveSold = 0;
  let activePipelines = 0;
  let maxActivePipelines = 0;

  await page.unroute("**/api/analyze");
  await page.route("**/api/analyze", async (r) => {
    const body = r.request().postDataJSON();
    seen.analyze.push(body);
    activeAnalyze++;
    maxActiveAnalyze = Math.max(maxActiveAnalyze, activeAnalyze);
    activePipelines++;
    maxActivePipelines = Math.max(maxActivePipelines, activePipelines);
    const n = seen.analyze.length;
    await new Promise((res) => setTimeout(res, 150));
    activeAnalyze--;
    return r.fulfill({
      json: {
        ok: true,
        listing: {
          title: `Canon EOS Rebel T5 #${n}`,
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

  await page.unroute("**/api/research-sold");
  await page.route("**/api/research-sold", async (r) => {
    seen.sold.push(r.request().postDataJSON());
    activeSold++;
    maxActiveSold = Math.max(maxActiveSold, activeSold);
    await new Promise((res) => setTimeout(res, 120));
    activeSold--;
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
          ],
        },
      },
    });
  });

  await page.unroute("**/api/ebay/publish");
  await page.route("**/api/ebay/publish", async (r) => {
    const b = r.request().postDataJSON();
    seen.publish.push(b);
    activePipelines--;
    return r.fulfill({
      json: { success: true, sku: b.sku, draft: true, offerId: `offer-${seen.publish.length}` },
    });
  });

  await page.goto("/");
  await expect(page.getByText("Restoring saved work…")).toBeHidden();

  const gallery = page.locator(".capture input[type=file][multiple]");
  for (let i = 1; i <= 5; i++) {
    await gallery.setInputFiles([
      { name: `item-${i}.png`, mimeType: "image/png", buffer: png },
    ]);
    await expect(page.locator(".capture > .thumbs .thumb")).toHaveCount(1);
    await page.getByLabel(/Notes/).fill(`Rapid item ${i}`);
    await page.getByRole("button", { name: "Submit item (1)" }).click();
    await expect(page.locator(".capture > .thumbs .thumb")).toHaveCount(0);
  }

  await expect.poll(() => seen.publish.length, { timeout: 15000 }).toBe(5);
  expect(seen.analyze).toHaveLength(5);
  expect(seen.sold).toHaveLength(5);
  expect(seen.analyze.map((a) => a.notes)).toEqual([
    "Rapid item 1",
    "Rapid item 2",
    "Rapid item 3",
    "Rapid item 4",
    "Rapid item 5",
  ]);
  expect(maxActiveAnalyze).toBeLessThanOrEqual(2);
  expect(maxActiveSold).toBeLessThanOrEqual(2);
  expect(maxActivePipelines).toBeLessThanOrEqual(2);
});

test("the notes box keeps focus and deletes with Backspace, with no spelling popup", async ({
  page,
}) => {
  await setup(page, true);
  await page.goto("/");
  await expect(page.getByText("Restoring saved work…")).toBeHidden();
  const notes = page.getByLabel(/Notes/);

  // No browser spell-check underline, so tapping a word can't open Chrome's
  // spelling menu, which swallows backspace on Android.
  await expect(notes).toHaveAttribute("spellcheck", "false");

  await notes.click();
  await page.keyboard.type("Used, may not worj");
  await page.keyboard.press("Backspace");
  await expect(notes).toHaveValue("Used, may not wor");
  await expect(notes).toBeFocused();
  await page.keyboard.type("k");
  for (let i = 0; i < 5; i++) await page.keyboard.press("Backspace");
  await expect(notes).toHaveValue("Used, may not");
  await expect(notes).toBeFocused();

  // The same delete as Android keyboards send it: a beforeinput/input pair
  // with no real Backspace keydown. Nothing on the page may cancel it.
  const cancelled = await notes.evaluate((el: HTMLTextAreaElement) => {
    const ev = new InputEvent("beforeinput", {
      inputType: "deleteContentBackward",
      bubbles: true,
      cancelable: true,
    });
    return !el.dispatchEvent(ev);
  });
  expect(cancelled).toBe(false);
});
