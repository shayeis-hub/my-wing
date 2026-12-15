import { NextRequest, NextResponse } from "next/server";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { allowRate } from "@/lib/server/limits";
import { getUidFromRequest } from "@/lib/server/auth";
import { clubSyncDays, clubTrackingSyncEnabled } from "@/lib/server/clubLinkClient";
import { SYNC_MAX_DAYS, dayFromAppCheckin, type SyncDay } from "@/lib/server/v1/trackingSync";

export const dynamic = "force-dynamic";

/**
 * Tracking sync, app -> Derech Keva (stage 2). Signed-in user only. Behind CLUB_TRACKING_SYNC_ENABLED (off by default: answers { enabled:false }).
 *   GET   -> { enabled, consent, linked }                 status for the settings switch
 *   PUT   { consent: boolean }                            the user's explicit, revocable choice (stored on the user document)
 *   POST  -> { synced, written }                          sends the last 40 days of water / steps / vegetables; does nothing without consent
 * Nothing is sent unless consent is true. Turning consent off stops all further sends.
 */
const iso = (d: Date) => d.toISOString().slice(0, 10);
const recentDates = (n: number) => Array.from({ length: n }, (_, i) => iso(new Date(Date.now() - i * 86_400_000)));

export async function GET(req: NextRequest) { return handle(req, "status"); }
export async function POST(req: NextRequest) { return handle(req, "sync"); }
export async function PUT(req: NextRequest) { return handle(req, "consent"); }

async function handle(req: NextRequest, op: "status" | "sync" | "consent") {
  if (!clubTrackingSyncEnabled()) return NextResponse.json({ enabled: false });
  const uid = await getUidFromRequest(req);
  if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await allowRate(`clubtrk:${uid}`, op === "sync" ? 6 : 30, 60))) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  getAdminApp(); const db = admin.firestore(); const userRef = db.doc(`users/${uid}`);
  const us = await userRef.get(); if (!us.exists) return NextResponse.json({ enabled: true, consent: false, linked: false });
  const u = us.data() as any; const consent = u.clubTrackingSync?.enabled === true;

  if (op === "consent") {
    const b = await req.json().catch(() => null);
    if (typeof b?.consent !== "boolean") return NextResponse.json({ error: "bad_request" }, { status: 400 });
    await userRef.set({ clubTrackingSync: { enabled: b.consent, at: new Date().toISOString() } }, { merge: true });
    return NextResponse.json({ enabled: true, consent: b.consent });
  }
  if (op === "status") {
    const r = await clubSyncDays(uid, []);
    return NextResponse.json({ enabled: true, consent, linked: !!(r?.ok && r.json?.linked) });
  }
  if (!consent) return NextResponse.json({ enabled: true, consent: false, synced: false });

  const wingIds: string[] = [...new Set([u.wingId, ...(Array.isArray(u.wingIds) ? u.wingIds : [])].filter((x) => typeof x === "string" && x))];
  const dates = recentDates(SYNC_MAX_DAYS);
  const refs = wingIds.flatMap((w) => dates.map((d) => db.doc(`wings/${w}/checkins/${uid}_${d}`)));
  const snaps = refs.length ? await db.getAll(...refs) : [];
  const days = new Map<string, SyncDay>();
  snaps.forEach((s, i) => {
    if (!s.exists) return;
    const date = dates[i % dates.length], day = dayFromAppCheckin(date, s.data() as any);
    if (day && !days.has(date)) days.set(date, day); // current wing first
  });
  if (!days.size) return NextResponse.json({ enabled: true, consent: true, synced: true, written: 0 });
  const r = await clubSyncDays(uid, [...days.values()]);
  if (!r || !r.ok) return NextResponse.json({ enabled: true, consent: true, synced: false, retry: true });
  return NextResponse.json({ enabled: true, consent: true, synced: !!r.json?.linked, written: r.json?.written ?? 0 });
}
