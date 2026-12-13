import { afterEach, describe, expect, it, vi } from "vitest";
import { trayPhotoIds } from "@/lib/capture";
import { acceptedPhotoFact, isEstimate } from "@/lib/photo-facts";
import { analysisRequestText, cleanSellerNotes } from "@/lib/services/analyze";
import {
  median,
  shouldAutoApply,
  summarizeSold,
  verifiedUrl,
  normalizeUrl,
} from "@/lib/sold-pricing";
import { applyShippingDefaults } from "@/lib/shipping-defaults";
import { publishListing } from "@/lib/ebay/publish";
import type { PublishInput } from "@/lib/ebay/publish";
import { signReview } from "@/lib/review";

vi.mock("@/lib/ebay/taxonomy", () => ({
  categoryAspects: vi.fn(async () => [
    {
      name: "Brand",
      required: true,
      usage: "REQUIRED",
      mode: "FREE_TEXT",
      cardinality: "SINGLE",
      values: [],
    },
  ]),
  acceptedConditionIds: vi.fn(async () => new Set([3000])),
  suggestLeafCategories: vi.fn(async () => []),
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("capture tray", () => {
  const photos = ["a", "b", "c", "d"].map((id) => ({ id }));
  it("holds only the photos that are not part of an item yet", () => {
    expect(trayPhotoIds(photos, [{ photoIds: ["a", "b"] }], ["d"])).toEqual([
      "c",
    ]);
  });
  it("is everything before the first submission and empty right after one", () => {
    expect(trayPhotoIds(photos, [], [])).toEqual(["a", "b", "c", "d"]);
    expect(
      trayPhotoIds(photos, [{ photoIds: ["a", "b", "c", "d"] }], []),
    ).toEqual([]);
  });
});

describe("seller notes", () => {
  const sellerFact = (over: Record<string, unknown> = {}) => ({
    name: "Storage Capacity",
    value: "64 GB",
    basis: "seller",
    quote: "64gb",
    photoIndices: [1],
    confidence: 100,
    ...over,
  });
  it("collapses whitespace and caps the length", () => {
    expect(cleanSellerNotes("  works \n\n fine  ")).toBe("works fine");
    expect(cleanSellerNotes("x".repeat(5000))).toHaveLength(1500);
    expect(cleanSellerNotes(undefined)).toBe("");
    expect(cleanSellerNotes({ a: 1 })).toBe("");
  });
  it("leaves the request text unchanged when there are no notes", () => {
    expect(analysisRequestText("")).toBe(
      "Analyze these photos and return the listing JSON now.",
    );
    const withNotes = analysisRequestText("Tested, works. 64gb.");
    expect(withNotes).toContain(
      "<seller_notes>Tested, works. 64gb.</seller_notes>",
    );
    expect(withNotes).toContain('basis "seller"');
  });
  it("accepts a seller fact only when its quote is in the notes that were sent", () => {
    const notes = "Tested, works. 64gb, unlocked.";
    expect(acceptedPhotoFact(sellerFact(), 3, notes)).toBe(true);
    // No notes were supplied: the model cannot mint a seller fact.
    expect(acceptedPhotoFact(sellerFact(), 3)).toBe(false);
    expect(acceptedPhotoFact(sellerFact(), 3, "   ")).toBe(false);
    // Quote that is not in the notes.
    expect(acceptedPhotoFact(sellerFact({ quote: "128gb" }), 3, notes)).toBe(
      false,
    );
    expect(acceptedPhotoFact(sellerFact({ quote: "" }), 3, notes)).toBe(false);
  });
  it("lets the seller state label-only facts, and does not flag them as estimates", () => {
    const fact = sellerFact({
      name: "MPN",
      value: "A1586",
      quote: "model A1586",
    });
    expect(acceptedPhotoFact(fact, 1, "iPhone 6 model A1586, cracked")).toBe(
      true,
    );
    expect(isEstimate(fact as never)).toBe(false);
    // The same fact as a guess is still refused.
    expect(
      acceptedPhotoFact({ ...fact, basis: "estimate", quote: "" }, 1),
    ).toBe(false);
  });
});

describe("sold-price research summary", () => {
  const urls = new Set([normalizeUrl("https://www.ebay.com/itm/111")]);
  const at = "2026-12-13T00:00:00.000Z";
  it("computes the range and median from sold prices and keeps the suggestion inside it", () => {
    const r = summarizeSold(
      {
        identified: "Canon EOS Rebel T5 kit",
        confidence: 85,
        recommended_price: 400, // far above anything found
        sources: [
          { title: "T5 kit", price: 149, kind: "sold", date: "2026-07-11" },
          { title: "T5 kit low shutter", price: "199.99", kind: "sold" },
          { title: "T5 kit asking", price: 239.99, kind: "asking" },
        ],
      },
      urls,
      at,
    );
    expect(r.ok).toBe(true);
    expect(r.soldCount).toBe(2);
    expect(r.askingCount).toBe(1);
    expect(r.low).toBe(149);
    expect(r.high).toBe(199.99);
    expect(r.median).toBe(174.5);
    expect(r.recommended).toBe(199.99);
    expect(r.confidence).toBe(85);
    expect(shouldAutoApply(r)).toBe(true);
  });
  it("caps confidence when only asking prices were found", () => {
    const r = summarizeSold(
      {
        confidence: 95,
        recommended_price: 30,
        sources: [
          { title: "a", price: 29, kind: "asking" },
          { title: "b", price: 33, kind: "asking" },
          { title: "c", price: 35, kind: "asking" },
        ],
      },
      urls,
      at,
    );
    expect(r.soldCount).toBe(0);
    expect(r.confidence).toBe(55);
    expect(r.recommended).toBe(30);
    expect(shouldAutoApply(r)).toBe(true);
    const two = summarizeSold(
      {
        confidence: 95,
        recommended_price: 30,
        sources: [
          { title: "a", price: 29, kind: "asking" },
          { title: "b", price: 33, kind: "asking" },
        ],
      },
      urls,
      at,
    );
    expect(shouldAutoApply(two)).toBe(false);
  });
  it("reports nothing usable instead of trusting a price with no sources", () => {
    const r = summarizeSold(
      { confidence: 90, recommended_price: 75, sources: [] },
      urls,
      at,
    );
    expect(r.ok).toBe(false);
    expect(r.recommended).toBeUndefined();
    expect(r.confidence).toBe(0);
    expect(shouldAutoApply(r)).toBe(false);
    expect(shouldAutoApply(undefined)).toBe(false);
  });
  it("drops junk rows and unusable prices", () => {
    const r = summarizeSold(
      {
        confidence: "not a number",
        sources: [
          null,
          "text",
          { title: "", price: 10, kind: "sold" },
          { title: "free", price: 0, kind: "sold" },
          { title: "absurd", price: 5e9, kind: "sold" },
          { title: "ok", price: 12.345, kind: "weird", date: "last week" },
        ],
      },
      urls,
      at,
    );
    expect(r.sources).toEqual([{ title: "ok", price: 12.35, kind: "asking" }]);
    expect(r.confidence).toBe(0);
  });
  it("keeps a link only when the web search returned that page", () => {
    expect(verifiedUrl("https://www.ebay.com/itm/111#photos", urls)).toBe(
      "https://www.ebay.com/itm/111#photos",
    );
    expect(verifiedUrl("https://www.ebay.com/itm/999", urls)).toBeUndefined();
    expect(verifiedUrl("javascript:alert(1)", urls)).toBeUndefined();
    expect(verifiedUrl("not a url", urls)).toBeUndefined();
    const r = summarizeSold(
      {
        confidence: 80,
        sources: [
          {
            title: "real",
            price: 20,
            kind: "sold",
            url: "https://www.ebay.com/itm/111",
          },
          {
            title: "invented",
            price: 22,
            kind: "sold",
            url: "https://www.ebay.com/itm/424242",
          },
        ],
      },
      urls,
      at,
    );
    expect(r.sources[0].url).toBe("https://www.ebay.com/itm/111");
    expect(r.sources[1].url).toBeUndefined();
    expect(r.recommended).toBe(21);
  });
  it("takes the middle value", () => {
    expect(median([])).toBeUndefined();
    expect(median([5])).toBe(5);
    expect(median([30, 10, 20])).toBe(20);
    expect(median([10, 20, 30, 40])).toBe(25);
  });
});

describe("shipping defaults for a new item", () => {
  const options = {
    fulfillment: [
      { id: "calc", name: "Calculated USPS" },
      { id: "free", name: "Free shipping" },
    ],
    payment: [{ id: "pay", name: "eBay Payments" }],
    returns: [{ id: "ret", name: "30 day returns" }],
    locations: [{ id: "austin", name: "Home · 78731 · US" }],
  };
  it("uses the only option on the account when there is exactly one", () => {
    expect(applyShippingDefaults({}, options, {})).toEqual({
      paymentPolicyId: "pay",
      returnPolicyId: "ret",
      locationKey: "austin",
    });
  });
  it("prefers the choice remembered from the last saved item", () => {
    expect(
      applyShippingDefaults({}, options, { fulfillmentPolicyId: "free" })
        .fulfillmentPolicyId,
    ).toBe("free");
  });
  it("ignores a remembered policy that no longer exists and never overrides a choice", () => {
    expect(
      applyShippingDefaults({}, options, { fulfillmentPolicyId: "deleted" }),
    ).not.toHaveProperty("fulfillmentPolicyId");
    expect(
      applyShippingDefaults({ fulfillmentPolicyId: "calc" }, options, {
        fulfillmentPolicyId: "free",
      }).fulfillmentPolicyId,
    ).toBe("calc");
  });
});

describe("saving an eBay draft", () => {
  function input(over: Partial<PublishInput> = {}): PublishInput {
    vi.stubEnv("APP_SECRET", "unit-test-secret");
    const expiresAt = Date.now() + 3600_000;
    return {
      sku: "A-123456789abc",
      listing: {
        title: "Canon EOS Rebel T5",
        description: "Tested, works.",
        brand: "Canon",
        condition: "GOOD",
        ebay_condition: "USED_EXCELLENT",
        category_id: "625",
        suggested_price: 175,
        item_specifics: { Brand: "Canon" },
      },
      imageUrls: ["https://i.ebayimg.com/photo1.jpg"],
      expectedPhotoCount: 1,
      shipping: {
        fulfillmentPolicyId: "ship",
        paymentPolicyId: "pay",
        returnPolicyId: "ret",
        locationKey: "home",
      },
      review: {
        categoryId: "625",
        expiresAt,
        signature: signReview("625", expiresAt),
      },
      ...over,
    };
  }
  // A tiny stand-in for eBay that remembers the inventory item and the offer.
  function fakeEbay() {
    const writes: { url: string; method: string; body: any }[] = [];
    let item: any = null;
    let offer: { status: string; offerId: string } | null = null;
    const fetch = vi.fn(async (url: unknown, init: RequestInit = {}) => {
      const u = String(url);
      const method = init.method || "GET";
      const body = init.body ? JSON.parse(String(init.body)) : null;
      const reply = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), { status });
      if (method !== "GET") writes.push({ url: u, method, body });
      if (u.includes("/fulfillment_policy"))
        return reply({
          fulfillmentPolicies: [{ fulfillmentPolicyId: "ship", name: "Ship" }],
        });
      if (u.includes("/payment_policy"))
        return reply({ paymentPolicies: [{ paymentPolicyId: "pay" }] });
      if (u.includes("/return_policy"))
        return reply({
          returnPolicies: [{ returnPolicyId: "ret", returnsAccepted: true }],
        });
      if (u.includes("/location"))
        return reply({
          locations: [
            {
              merchantLocationKey: "home",
              merchantLocationStatus: "ENABLED",
              name: "Home",
            },
          ],
        });
      if (u.includes("/offer?"))
        return reply({
          offers: offer
            ? [
                {
                  ...offer,
                  format: "FIXED_PRICE",
                  ...(offer.status === "PUBLISHED"
                    ? { listing: { listingId: "555" } }
                    : {}),
                },
              ]
            : [],
        });
      if (u.includes("/inventory_item/") && method === "GET")
        return item ? reply(item) : reply({}, 404);
      if (u.includes("/inventory_item/") && method === "PUT") {
        item = body;
        return reply({});
      }
      if (u.endsWith("/offer") && method === "POST") {
        offer = { status: "UNPUBLISHED", offerId: "offer1" };
        return reply({ offerId: "offer1" }, 201);
      }
      if (u.endsWith("/offer/offer1") && method === "PUT") return reply({});
      if (u.endsWith("/offer/offer1/publish")) {
        offer = { status: "PUBLISHED", offerId: "offer1" };
        return reply({ listingId: "555" });
      }
      throw new Error("Unexpected request " + method + " " + u);
    });
    vi.stubGlobal("fetch", fetch);
    return { writes };
  }
  const published = (writes: { url: string }[]) =>
    writes.filter((w) => w.url.endsWith("/publish")).length;

  it("stages the item and an unpublished offer, and never calls publish", async () => {
    const { writes } = fakeEbay();
    const r = await publishListing("token", input({ draftOnly: true }));
    expect(r).toMatchObject({ success: true, draft: true, offerId: "offer1" });
    expect(r.listingId).toBeUndefined();
    expect(published(writes)).toBe(0);
    expect(writes.some((w) => w.url.includes("/inventory_item/"))).toBe(true);
    expect(writes.some((w) => w.url.endsWith("/offer"))).toBe(true);
  });
  it("publishes a saved draft later by reusing its offer, with the seller's edits", async () => {
    const { writes } = fakeEbay();
    await publishListing("token", input({ draftOnly: true }));
    const edited = input({ allowDraftUpdate: true });
    edited.listing = { ...edited.listing, title: "Canon EOS Rebel T5 Kit" };
    edited.listing.suggested_price = 160;
    const r = await publishListing("token", edited);
    expect(r).toMatchObject({ success: true, listingId: "555" });
    expect(r.draft).toBeUndefined();
    expect(published(writes)).toBe(1);
    // The existing offer was updated, not duplicated.
    expect(writes.filter((w) => w.url.endsWith("/offer"))).toHaveLength(1);
    const update = writes.find((w) => w.url.endsWith("/offer/offer1"))!;
    expect(update.body.pricingSummary.price.value).toBe("160.00");
    const items = writes.filter((w) => w.url.includes("/inventory_item/"));
    expect(items[items.length - 1].body.product.title).toBe(
      "Canon EOS Rebel T5 Kit",
    );
  });
  it("re-saving an edited draft updates it and still publishes nothing", async () => {
    const { writes } = fakeEbay();
    await publishListing("token", input({ draftOnly: true }));
    const edited = input({ draftOnly: true, allowDraftUpdate: true });
    edited.listing = { ...edited.listing, description: "Tested. New notes." };
    const r = await publishListing("token", edited);
    expect(r).toMatchObject({ success: true, draft: true, offerId: "offer1" });
    expect(published(writes)).toBe(0);
  });
  it("still refuses to overwrite a different item's SKU without the draft flag", async () => {
    const { writes } = fakeEbay();
    await publishListing("token", input({ draftOnly: true }));
    const before = writes.length;
    const other = input({ draftOnly: true });
    other.listing = { ...other.listing, title: "Something else entirely" };
    await expect(publishListing("token", other)).rejects.toThrow(
      "different draft",
    );
    expect(writes).toHaveLength(before);
  });
});
