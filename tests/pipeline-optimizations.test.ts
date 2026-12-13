import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type Anthropic from "@anthropic-ai/sdk";
import { buildProfiledAnalysisPrompt, profileForCategory } from "@/lib/prompts";
import { sortPhotos } from "@/lib/sortPipeline";
import { publishListing, uploadPhotos } from "@/lib/ebay/publish";
import type { PublishInput } from "@/lib/ebay/publish";
import { signReview } from "@/lib/review";
import type { WireImage } from "@/lib/images";

const IMG: WireImage = { mediaType: "image/jpeg", data: "aGVsbG8=" };

const anthropicCreate = vi.fn();

vi.mock("@/lib/anthropic", async (orig) => {
  const actual = await orig<typeof import("@/lib/anthropic")>();
  return {
    ...actual,
    getClient: () =>
      ({ messages: { create: anthropicCreate } }) as unknown as Anthropic,
  };
});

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

vi.mock("@/lib/ebay/session", () => ({
  EBAY_COOKIE: "ebay_conn",
  accessTokenFromCookie: vi.fn(async () => "ebay-test-token"),
}));

afterEach(() => {
  anthropicCreate.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function msg(json: unknown): Anthropic.Message {
  return {
    id: "m1",
    model: "claude-test",
    stop_reason: "end_turn",
    usage: { input_tokens: 100, output_tokens: 50 },
    content: [{ type: "text", text: JSON.stringify(json) }],
  } as unknown as Anthropic.Message;
}

describe("unified analysis prompt & profile derivation", () => {
  it("folds all five profile addenda into one cached prompt for auto profile", () => {
    const prompt = buildProfiledAnalysisPrompt("auto");
    expect(prompt).toContain("PROFILE: CLOTHING / SHOES / ACCESSORIES");
    expect(prompt).toContain("PROFILE: HARD GOODS");
    expect(prompt).toContain("PROFILE: ART");
    expect(prompt).toContain("PROFILE: MEDIA");
    expect(prompt).toContain("PROFILE: COLLECTIBLES");
  });

  it("derives item_profile from category without a router call", () => {
    expect(profileForCategory("womens_top")).toBe("clothing");
    expect(profileForCategory("mens_shoes")).toBe("clothing");
    expect(profileForCategory("handbag")).toBe("clothing");
    expect(profileForCategory("art")).toBe("art");
    expect(profileForCategory("vinyl_record")).toBe("media");
    expect(profileForCategory("trading_card")).toBe("collectibles");
    expect(profileForCategory("electronics")).toBe("hard_goods");
    expect(profileForCategory(undefined)).toBe("hard_goods");
  });

  it("calls Anthropic once (no router call) with an ephemeral cached system prompt", async () => {
    const { analyzePhotos } = await import("@/lib/services/analyze");
    anthropicCreate.mockResolvedValueOnce(
      msg({
        title: "Patagonia Better Sweater Fleece Jacket Men's Large",
        description: "Pre-owned fleece jacket.",
        category: "mens_coat",
        category_hint: "men's fleece jacket",
        brand: "Patagonia",
        item_type: "Jacket",
        color: ["Gray"],
        size: "L",
        material: "Polyester",
        condition: "EXCELLENT",
        condition_notes: "Clean pre-owned.",
        measurements: "",
        suggested_price: 55,
        search_terms: ["Better Sweater"],
        seo_keywords: ["fleece"],
        key_features: ["Full Zip"],
        specifics: [
          {
            name: "Brand",
            value: "Patagonia",
            photoIndices: [1],
            basis: "label",
            quote: "Patagonia",
            confidence: 99,
          },
        ],
      }),
    );

    const res = await analyzePhotos({
      profile: "auto",
      images: [IMG, IMG, IMG, IMG],
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.listing.item_profile).toBe("clothing");
    // Only 1 Anthropic call (no separate router call).
    expect(anthropicCreate).toHaveBeenCalledTimes(1);
    const params = anthropicCreate.mock.calls[0][0];
    expect(params.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(params.system[0].text).toContain("PROFILE: CLOTHING");
    expect(params.system[0].text).toContain("PROFILE: HARD GOODS");
  });
});

describe("aspectFill & sold-research caching and image bounds", () => {
  it("caps aspectFill vision images at 8 and caches static instructions", async () => {
    const { fillRecommendedAspects } = await import("@/lib/ebay/aspectFill");
    anthropicCreate.mockResolvedValueOnce(msg({ facts: [] }));

    const many = Array.from({ length: 14 }, () => IMG);
    await fillRecommendedAspects(
      { title: "Test Shirt", description: "Nice shirt" },
      {},
      [
        {
          name: "Sleeve Length",
          required: false,
          usage: "RECOMMENDED",
          mode: "FREE_TEXT",
          cardinality: "SINGLE",
          values: [],
        },
      ],
      "SKU-1",
      many,
    );

    expect(anthropicCreate).toHaveBeenCalledTimes(1);
    const params = anthropicCreate.mock.calls[0][0];
    expect(params.system[0].cache_control).toEqual({ type: "ephemeral" });
    const imageBlocks = params.messages[0].content.filter(
      (b: any) => b.type === "image",
    );
    expect(imageBlocks).toHaveLength(8);
  });

  it("caches the static system prompt in sold-price research", async () => {
    const { researchSoldPrices } = await import("@/lib/services/sold-research");
    anthropicCreate.mockResolvedValueOnce(
      msg({
        identified: "Canon AE-1",
        sources: [{ title: "Canon AE-1", price: 150, kind: "sold" }],
        recommended_price: 150,
        confidence: 80,
        summary: "Sold around $150.",
      }),
    );

    const res = await researchSoldPrices({
      listing: { title: "Canon AE-1 Camera", description: "Film SLR" },
    });
    expect(res.status).toBe(200);
    const params = anthropicCreate.mock.calls[0][0];
    expect(Array.isArray(params.system)).toBe(true);
    expect(params.system[0].cache_control).toEqual({ type: "ephemeral" });
  });
});

describe("sortPipeline optimizations", () => {
  it("only re-verifies newly merged groups instead of unchanged groups", async () => {
    const client = {
      messages: { create: vi.fn() },
    } as unknown as Anthropic;
    const create = client.messages.create as ReturnType<typeof vi.fn>;

    // 6 photos grouped into 3 pairs: A=[1,2], B=[3,4], C=[5,6]
    // 1) groupPhotos (1 call)
    // 2) verifyGroups on A, B, C (3 calls) -> all valid
    // 3) mergeSplitGroups on (A,B) and (B,C) (2 calls) -> (A,B) merges, (B,C) does not
    // 4) post-merge verifyGroups should run ONLY on merged (A+B) (1 call), NOT C!
    // Total = 1 + 3 + 2 + 1 = 7 calls (old code did 8 calls by re-verifying C).
    create.mockImplementation(async (params: any) => {
      const text = params.messages[0].content
        .filter((c: any) => c.type === "text")
        .map((c: any) => c.text)
        .join("\n");
      if (text.includes("group these numbered photos")) {
        return msg({
          groups: [
            { folder_name: "item-a", photo_indices: [1, 2] },
            { folder_name: "item-b", photo_indices: [3, 4] },
            { folder_name: "item-c", photo_indices: [5, 6] },
          ],
        });
      }
      if (text.includes("proposed as a single eBay listing")) {
        return msg({ valid: true });
      }
      if (text.includes("accidentally split into two groups")) {
        // Merge the first pair only (call count check via prompt images or counter)
        const mergeCalls = create.mock.calls.filter((c) =>
          c[0].messages[0].content.some(
            (b: any) =>
              b.type === "text" &&
              b.text.includes("accidentally split into two groups"),
          ),
        ).length;
        return msg({ merge: mergeCalls === 1 });
      }
      throw new Error("Unexpected prompt: " + text.slice(0, 80));
    });

    const result = await sortPhotos(client, Array(6).fill(IMG));
    expect(result.groups).toHaveLength(2);
    expect(result.groups[0].photoIndices).toEqual([0, 1, 2, 3]);
    expect(result.groups[1].photoIndices).toEqual([4, 5]);
    expect(create).toHaveBeenCalledTimes(7);
  });

  it("recovers multiple orphan detail photos concurrently", async () => {
    const client = {
      messages: { create: vi.fn() },
    } as unknown as Anthropic;
    const create = client.messages.create as ReturnType<typeof vi.fn>;

    let recoverInFlight = 0;
    let maxRecoverInFlight = 0;

    create.mockImplementation(async (params: any) => {
      const text = params.messages[0].content
        .filter((c: any) => c.type === "text")
        .map((c: any) => c.text)
        .join("\n");
      if (text.includes("group these numbered photos")) {
        return msg({
          groups: [{ folder_name: "sweater", photo_indices: [1, 2, 3, 4, 5] }],
        });
      }
      if (text.includes("proposed as a single eBay listing")) {
        // Keep photos 1 & 2, orphan photos 3, 4, 5 (3 orphans)
        return msg({ valid: false, keep_indices: [1, 2] });
      }
      if (text.includes("UNASSIGNED DETAIL PHOTO")) {
        recoverInFlight++;
        maxRecoverInFlight = Math.max(maxRecoverInFlight, recoverInFlight);
        await new Promise((r) => setTimeout(r, 20));
        recoverInFlight--;
        return msg({
          group: 1,
          detailPhoto: true,
          evidence: "Matching cable knit pattern and ribbing visible",
        });
      }
      throw new Error("Unexpected prompt");
    });

    const result = await sortPhotos(client, Array(5).fill(IMG));
    expect(maxRecoverInFlight).toBeGreaterThan(1);
    expect(result.groups[0].photoIndices).toEqual([0, 1, 2, 3, 4]);
    expect(result.orphanIndices).toEqual([]);
  });
});

describe("/api/ebay/next-sku concurrent pagination", () => {
  it("reads total from page 0 and fetches remaining pages concurrently", async () => {
    const { POST } = await import("@/app/api/ebay/next-sku/route");
    let inFlight = 0;
    let maxInFlight = 0;

    const fetchMock = vi.fn(async (url: unknown) => {
      const u = new URL(String(url));
      const offset = Number(u.searchParams.get("offset") || 0);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (offset > 0) await new Promise((r) => setTimeout(r, 20));
      inFlight--;
      // 650 total items across 4 pages (offsets 0, 200, 400, 600)
      const count = offset === 600 ? 50 : 200;
      const items = Array.from({ length: count }, (_, i) => ({
        sku:
          offset === 600 && i === 49
            ? "K31-C-abcdef012345"
            : `OTHER-${offset + i}`,
      }));
      return new Response(JSON.stringify({ total: 650, inventoryItems: items }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/ebay/next-sku", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefix: "K31" }),
    });
    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({ ok: true, nextIndex: 3, connected: true });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(maxInFlight).toBeGreaterThan(1);
  });

  it("fast-fails on page 0 when total exceeds the 2000-item scan cap", async () => {
    const { POST } = await import("@/app/api/ebay/next-sku/route");
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          total: 2500,
          inventoryItems: Array.from({ length: 200 }, (_, i) => ({
            sku: `ITEM-${i}`,
          })),
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/ebay/next-sku", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefix: "K31" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to sequential scanning when total is omitted", async () => {
    const { POST } = await import("@/app/api/ebay/next-sku/route");
    const fetchMock = vi.fn(async (url: unknown) => {
      const offset = Number(new URL(String(url)).searchParams.get("offset") || 0);
      const count = offset === 0 ? 200 : 10;
      const items = Array.from({ length: count }, (_, i) => ({
        sku: offset === 200 && i === 5 ? "K31-B" : `OTHER-${offset + i}`,
      }));
      return new Response(JSON.stringify({ inventoryItems: items }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/ebay/next-sku", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefix: "K31" }),
    });
    const res = await POST(req);
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data).toEqual({ ok: true, nextIndex: 2, connected: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("publishListing single-hop reads & zero-copy upload", () => {
  function publishInput(): PublishInput {
    vi.stubEnv("APP_SECRET", "unit-test-secret");
    const expiresAt = Date.now() + 3600_000;
    return {
      sku: "OPT-1",
      listing: {
        title: "Canon AE-1",
        description: "Clean vintage camera.",
        brand: "Canon",
        condition: "GOOD",
        ebay_condition: "USED_EXCELLENT",
        category_id: "625",
        suggested_price: 150,
        item_specifics: { Brand: "Canon" },
      },
      imageUrls: ["https://i.ebayimg.com/p1.jpg"],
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
    };
  }

  it("queries GET /offer only once and runs all pre-write reads concurrently", async () => {
    let getInFlight = 0;
    let maxGetInFlight = 0;
    let offerGetCount = 0;

    const fetchMock = vi.fn(async (url: unknown, init: RequestInit = {}) => {
      const u = String(url);
      const method = init.method || "GET";
      const reply = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), { status });

      if (method === "GET") {
        getInFlight++;
        maxGetInFlight = Math.max(maxGetInFlight, getInFlight);
        await new Promise((r) => setTimeout(r, 15));
        getInFlight--;
      }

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
      if (u.includes("/offer?")) {
        offerGetCount++;
        return reply({ offers: [] });
      }
      if (u.includes("/inventory_item/") && method === "GET")
        return reply({}, 404);
      if (u.includes("/inventory_item/") && method === "PUT") return reply({});
      if (u.endsWith("/offer") && method === "POST")
        return reply({ offerId: "offer-1" }, 201);
      if (u.endsWith("/offer/offer-1/publish"))
        return reply({ listingId: "listing-1" });
      throw new Error(`Unexpected ${method} ${u}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await publishListing("token", publishInput());
    expect(res).toMatchObject({
      success: true,
      offerId: "offer-1",
      listingId: "listing-1",
    });
    // Only 1 GET /offer?sku=... instead of 2!
    expect(offerGetCount).toBe(1);
    // 4 account option GETs + 1 GET /offer + 1 GET /inventory_item = 6 concurrent reads
    expect(maxGetInFlight).toBe(6);
  });

  it("uploads exact photo bytes via zero-copy view", async () => {
    const payload = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    let uploadedBytes: Uint8Array | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init: RequestInit = {}) => {
        const blob = (init.body as FormData).get("image") as Blob;
        uploadedBytes = new Uint8Array(await blob.arrayBuffer());
        return new Response(
          JSON.stringify({ imageUrl: "https://i.ebayimg.com/1.jpg" }),
          { status: 201 },
        );
      }),
    );

    const r = await uploadPhotos(
      "tok",
      [{ mediaType: "image/jpeg", data: payload.toString("base64") }],
      "SKU-ZC",
    );
    expect(r.urls).toEqual(["https://i.ebayimg.com/1.jpg"]);
    expect(Array.from(uploadedBytes!)).toEqual(Array.from(payload));
  });
});
