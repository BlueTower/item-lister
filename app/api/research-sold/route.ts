import { NextRequest } from "next/server";
import { guardApiRequest } from "@/lib/api-guard";
import { researchSoldPrices } from "@/lib/services/sold-research";
// Several web searches plus the write-up; same ceiling as the analyze route.
export const maxDuration = 300;
export async function POST(req: NextRequest) {
  const denied = guardApiRequest(req);
  if (denied) return denied;
  return researchSoldPrices(await req.json().catch(() => null));
}
