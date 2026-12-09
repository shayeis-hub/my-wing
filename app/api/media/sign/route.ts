import { NextRequest, NextResponse } from "next/server";
import { getUidFromRequest } from "@/lib/server/auth";
import { authorizeMedia, newCtx, signPath, type MediaRef } from "@/lib/server/media";
import { allowRate } from "@/lib/server/limits";

export const dynamic = "force-dynamic";

const MAX_ITEMS = 40;

/** POST { items: [{kind, wingId, id}] } -> { urls: { "kind:wingId:id": { url, expiresAt } } }. Items the caller may not see are simply omitted. */
export async function POST(req: NextRequest) {
  const uid = await getUidFromRequest(req);
  if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const body = await req.json().catch(() => ({}));
    const items: MediaRef[] = Array.isArray(body?.items) ? body.items.slice(0, MAX_ITEMS) : [];
    if (items.length === 0) return NextResponse.json({ urls: {} });
    if (!(await allowRate(`media:${uid}`, 600, 3600))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const ctx = newCtx();
    const urls: Record<string, { url: string; expiresAt: number }> = {};
    await Promise.all(
      items.map(async (it) => {
        const a = await authorizeMedia(uid, it, ctx).catch(() => ({ ok: false as const }));
        if (!a.ok) return;
        urls[`${it.kind}:${it.wingId}:${it.id}`] = await signPath(a.path);
      })
    );
    return NextResponse.json({ urls }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("media sign error:", err);
    return NextResponse.json({ error: "Failed" }, { status: 500 });
  }
}
