import { NextRequest, NextResponse } from "next/server";
import { del, list, put } from "@vercel/blob";
import { randomUUID } from "node:crypto";
import { guardApiRequest } from "@/lib/api-guard";
import { withDeadline } from "@/lib/network";
import {
  newestRecords,
  parseSavedProduct,
  SAVED_PHOTO_PREFIX,
  SAVED_PREFIX,
  validProductId,
  type SavedProduct,
} from "@/lib/saved-products";

// The "Save to product list" store: one JSON record per product in Vercel
// Blob, behind the same access code as the rest of the API. Records live under
// unguessable paths and are only listed or read here, server-side.

export const maxDuration = 30;

async function listAll(prefix: string) {
  const blobs: Awaited<ReturnType<typeof list>>["blobs"] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ prefix, cursor, limit: 1000 });
    blobs.push(...page.blobs);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return blobs;
}

async function readProducts(): Promise<SavedProduct[]> {
  const { latest } = newestRecords(await listAll(SAVED_PREFIX));
  const products = await Promise.all(
    [...latest.values()].map(async (b) => {
      try {
        const res = await fetch(b.url, { cache: "no-store" });
        if (!res.ok) return null;
        return (await res.json()) as SavedProduct;
      } catch {
        return null;
      }
    }),
  );
  return products
    .filter((p): p is SavedProduct => Boolean(p))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

async function handle(req: NextRequest) {
  const denied = guardApiRequest(req);
  if (denied) return denied;
  if (!process.env.BLOB_READ_WRITE_TOKEN)
    return NextResponse.json(
      {
        ok: false,
        error:
          "Saving products isn't set up (BLOB_READ_WRITE_TOKEN is missing). Connect a Vercel Blob store to this project and redeploy.",
      },
      { status: 503 },
    );

  let body: { action?: string; product?: unknown; id?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid request." },
      { status: 400 },
    );
  }

  try {
    if (body.action === "list") {
      return NextResponse.json({ ok: true, products: await readProducts() });
    }

    if (body.action === "save") {
      const product = parseSavedProduct(body.product);
      if (typeof product === "string")
        return NextResponse.json(
          { ok: false, error: product },
          { status: 400 },
        );
      const { latest } = newestRecords(
        await listAll(`${SAVED_PREFIX}${product.id}~`),
      );
      // Keep the first-saved date from the stored copy when there is one.
      const previous = latest.get(product.id);
      if (previous) {
        try {
          const old = (await (
            await fetch(previous.url, { cache: "no-store" })
          ).json()) as SavedProduct;
          if (Number.isFinite(old.savedAt)) product.savedAt = old.savedAt;
        } catch {
          /* keep the browser's date */
        }
      }
      await put(
        `${SAVED_PREFIX}${product.id}~${Date.now()}-${randomUUID()}.json`,
        JSON.stringify(product),
        {
          access: "public",
          addRandomSuffix: false,
          contentType: "application/json",
        },
      );
      // Remove the older copies (and photos no longer used) of this product.
      const all = await listAll(`${SAVED_PREFIX}${product.id}~`);
      const { stale } = newestRecords(all);
      const keep = new Set(product.photoUrls);
      const oldPhotos = (
        await listAll(`${SAVED_PHOTO_PREFIX}${product.id}/`)
      ).filter((b) => !keep.has(b.url));
      const remove = [...stale, ...oldPhotos].map((b) => b.url);
      if (remove.length) await del(remove).catch(() => {});
      return NextResponse.json({ ok: true, product });
    }

    if (body.action === "delete") {
      if (!validProductId(body.id))
        return NextResponse.json(
          { ok: false, error: "Invalid product id." },
          { status: 400 },
        );
      const blobs = [
        ...(await listAll(`${SAVED_PREFIX}${body.id}~`)),
        ...(await listAll(`${SAVED_PHOTO_PREFIX}${body.id}/`)),
      ];
      if (blobs.length) await del(blobs.map((b) => b.url));
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json(
      { ok: false, error: "Unknown action." },
      { status: 400 },
    );
  } catch (e) {
    console.error("[saved-products]", e);
    return NextResponse.json(
      { ok: false, error: "Could not reach saved products. Try again." },
      { status: 502 },
    );
  }
}

export async function POST(req: NextRequest) {
  return withDeadline(28000, () => handle(req));
}
