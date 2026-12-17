import { NextResponse } from "next/server";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { guard } from "@/lib/server/v1/clubLink";
import { readAiConsent, writeAiConsent } from "@/lib/server/aiConsent";

export const dynamic = "force-dynamic";
const UID = /^[A-Za-z0-9_-]{6,128}$/;

/**
 * POST /api/internal/club/ai-consent  { appUid, value? }   (server-to-server, header x-club-link-secret)
 * The club API reads or changes a connected member's `aiProcessing` consent, which is stored with the app data (users/{appUid}/clubPrefs/main).
 * Without `value` it only reads. The consent log records the club as the source. 404 until CLUB_LINK_SECRET is configured.
 */
export async function POST(req: Request) {
  const denied = await guard(req, crypto.randomUUID()); if (denied) return denied;
  let b: { appUid?: unknown; value?: unknown } | null; try { b = await req.json(); } catch { return NextResponse.json({ error: "bad_request" }, { status: 400 }); }
  const appUid = b?.appUid;
  if (typeof appUid !== "string" || !UID.test(appUid) || (b?.value !== undefined && typeof b.value !== "boolean")) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  getAdminApp();
  if (!(await admin.firestore().doc(`users/${appUid}`).get()).exists) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (typeof b?.value === "boolean") await writeAiConsent(appUid, b.value, "club");
  return NextResponse.json({ aiProcessing: await readAiConsent(appUid) }, { headers: { "Cache-Control": "no-store" } });
}
