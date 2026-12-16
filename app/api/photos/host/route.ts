import { NextRequest, NextResponse } from "next/server";
import { put } from "@vercel/blob";
import { withDeadline } from "@/lib/network";
import { guardApiRequest } from "@/lib/api-guard";
import { ALLOWED_MEDIA, MAX_IMAGE_BYTES } from "@/lib/images";
import { SAVED_PHOTO_PREFIX, validProductId } from "@/lib/saved-products";

// Hosts ONE small batch of photos on Vercel Blob and returns public HTTPS
// links, for the eBay draft CSV (eBay copies each photo when the file is
// uploaded in Seller Hub, so the links only need to live a little while).
// Same batching as /api/ebay/upload-photos keeps every request far under
// Vercel's 4.5 MB body limit.

export const maxDuration = 60;

const MAX_PHOTOS_PER_REQUEST = 6;
// Blob deletes the photos on its own after this many days.
const KEEP_DAYS = 30;
const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

interface HostBody {
  sku?: string;
  images?: { mediaType?: string; data?: string }[];
  startIndex?: number;
  // Set for "Save to product list": photos are kept (no auto-delete) under
  // that product, so the saved copy can be opened again any time.
  productId?: string;
}

async function handle(req: NextRequest) {
  const denied = guardApiRequest(req);
  if (denied) return denied;

  if (!process.env.BLOB_READ_WRITE_TOKEN)
    return NextResponse.json(
      {
        ok: false,
        error:
          "Photo hosting isn't set up (BLOB_READ_WRITE_TOKEN is missing). Connect a Vercel Blob store to this project and redeploy.",
      },
      { status: 503 },
    );

  let body: HostBody;
  try {
    body = (await req.json()) as HostBody;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid request." },
      { status: 400 },
    );
  }

  const sku = String(body.sku || "")
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .slice(0, 50);
  const images = Array.isArray(body.images) ? body.images : [];
  if (!sku || images.length === 0)
    return NextResponse.json(
      { ok: false, error: "Missing SKU or photos." },
      { status: 400 },
    );
  if (images.length > MAX_PHOTOS_PER_REQUEST)
    return NextResponse.json(
      {
        ok: false,
        error: `Too many photos in one batch (max ${MAX_PHOTOS_PER_REQUEST}).`,
      },
      { status: 400 },
    );

  const keep = validProductId(body.productId);
  const startIndex =
    Number.isInteger(body.startIndex) && (body.startIndex as number) > 0
      ? (body.startIndex as number)
      : 0;

  const buffers: { buf: Buffer; mediaType: string }[] = [];
  for (const img of images) {
    const mediaType = String(img?.mediaType || "");
    const raw = String(img?.data || "");
    const data = raw.includes(",") ? raw.split(",")[1] : raw;
    if (!ALLOWED_MEDIA.has(mediaType) || !data)
      return NextResponse.json(
        { ok: false, error: "Photos must be JPG, PNG or WebP." },
        { status: 400 },
      );
    const buf = Buffer.from(data, "base64");
    if (!buf.length || buf.length > MAX_IMAGE_BYTES)
      return NextResponse.json(
        { ok: false, error: "A photo is empty or too large." },
        { status: 400 },
      );
    buffers.push({ buf, mediaType });
  }

  try {
    const urls = await Promise.all(
      buffers.map(async ({ buf, mediaType }, i) => {
        const blob = await put(
          keep
            ? `${SAVED_PHOTO_PREFIX}${body.productId}/${startIndex + i + 1}.${EXT[mediaType]}`
            : `ebay-drafts/${sku}/${startIndex + i + 1}.${EXT[mediaType]}`,
          buf,
          {
            access: "public",
            addRandomSuffix: true,
            contentType: mediaType,
            ...(keep ? {} : { ttlDays: KEEP_DAYS }),
          },
        );
        return blob.url;
      }),
    );
    return NextResponse.json({ ok: true, urls });
  } catch (e) {
    console.error(`[photos/host] upload failed sku=${sku}:`, e);
    return NextResponse.json(
      { ok: false, error: "Could not host the photos. Try again." },
      { status: 502 },
    );
  }
}

export async function POST(req: NextRequest) {
  return withDeadline(55000, () => handle(req));
}
