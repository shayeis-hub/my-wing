import { allowRate } from "@/lib/server/limits";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { audit, canAccess, isAdminUid, nowIso } from "@/lib/server/v1/content";
import { appUrl, liveSeats, RESERVATION_DAYS, seatRef, validWingId, verifiedEmailOf, wingMemberView, wingRef } from "@/lib/server/v1/clubWings";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

/**
 * PUT /api/v1/club-wings/{id}/membership  { joined: boolean, switch?: boolean }   (idempotent)
 * join  : needs an active club membership, a verified e-mail, one wing at a time, an open wing with room. The seat is saved
 *         in one transaction together with the wing's seat map, so parallel joins cannot exceed the capacity.
 *         The seat is "שמור" for RESERVATION_DAYS; the Wingpact app turns it into "מחובר" (a later step).
 * switch: with `switch: true` a RESERVED seat in another wing moves here in the same transaction (the old seat is freed; if this
 *         wing is full nothing changes). A connected seat cannot be switched yet (409 linked_switch_unavailable).
 * leave : cancels a reserved seat. A seat already connected in the app is NOT removed here (409 linked): disconnecting
 *         is done from the app or by an admin.
 */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return withAuth(req, async (uid, requestId) => {
    const { id } = await ctx.params;
    if (!validWingId(id)) return fail(req, 404, "not_found", "Not found", requestId);
    if (!(await allowRate(`v1clubwing:${uid}`, 20, 60))) return fail(req, 429, "rate_limited", "Too many requests", requestId);
    let b: any;
    try { b = await req.json(); } catch { return fail(req, 400, "bad_request", "Invalid JSON", requestId); }
    if (typeof b?.joined !== "boolean") return fail(req, 400, "bad_request", "Invalid field: joined", requestId);
    getAdminApp();
    const db = admin.firestore();
    const nowMs = Date.now(), now = new Date(nowMs).toISOString();
    let emailLower: string | null = null;
    if (b.joined) {
      if (!(await canAccess(uid, await isAdminUid(uid), { id: "club-wings", access: "חברים" }, nowMs))) return fail(req, 403, "not_entitled", "Active club membership required", requestId);
      emailLower = await verifiedEmailOf(uid);
      if (!emailLower) return fail(req, 403, "email_not_verified", "A verified e-mail is required", requestId);
    }
    const expiresAt = new Date(nowMs + RESERVATION_DAYS * 86400000).toISOString();
    const out = await db.runTransaction(async (tx) => {
      const ss = await tx.get(seatRef(uid));
      const seat = ss.exists ? (ss.data() as any) : null;
      const seatAlive = !!seat && (seat.status === "מחובר" || (seat.expiresAt && seat.expiresAt > now));
      const oldId = seatAlive && seat.wingId !== id && validWingId(String(seat.wingId)) ? String(seat.wingId) : null;
      const [ws, os] = await Promise.all([tx.get(wingRef(id)), oldId ? tx.get(wingRef(oldId)) : Promise.resolve(null)]);
      const w = ws.exists ? (ws.data() as any) : null;
      if (b.joined) {
        if (!w || w.status === "טיוטה" || w.status === "ארכיון") return { notFound: true } as const;
        if (w.status !== "פתוחה") return { code: "wing_closed", msg: "Wing is not open" } as const;
        if (seatAlive && seat.wingId === id) return { w, seat } as const;
        if (seatAlive && !b.switch) return { code: "already_in_wing", msg: "Already holding a seat in another wing" } as const;
        if (seatAlive && seat.status === "מחובר") return { code: "linked_switch_unavailable", msg: "Switching after connecting in the app is not available yet" } as const;
        const seats = liveSeats(w.seats, now);
        if (Object.keys(seats).length >= w.capacity) return { code: "wing_full", msg: "Wing is full" } as const;
        seats[uid] = { status: "שמור", expiresAt };
        const nextSeat = { uid, emailLower, wingId: id, status: "שמור", reservedAt: now, expiresAt, linkedAt: null };
        const nextWing = { ...w, seats };
        if (oldId && os && os.exists) { const od = os.data() as any; const oseats = { ...(od.seats ?? {}) }; delete oseats[uid]; tx.set(wingRef(oldId), { ...od, seats: oseats }); }
        tx.set(wingRef(id), nextWing);
        tx.set(seatRef(uid), nextSeat);
        return { w: nextWing, seat: nextSeat } as const;
      }
      if (!seat || seat.wingId !== id) return { w, seat: null } as const;
      if (seat.status === "מחובר") return { code: "linked", msg: "Connected in the app; disconnect there" } as const;
      let nextWing = w;
      if (w) { const seats = { ...(w.seats ?? {}) }; delete seats[uid]; nextWing = { ...w, seats }; tx.set(wingRef(id), nextWing); }
      tx.delete(seatRef(uid));
      return { w: nextWing, seat: null } as const;
    });
    if ("notFound" in out) return fail(req, 404, "not_found", "Not found", requestId);
    if ("code" in out) return fail(req, 409, String(out.code), String(out.msg), requestId);
    await audit(db, uid, b.joined ? "club_wing_join" : "club_wing_leave", { wingId: id }, requestId);
    const mine = out.seat && (out.seat as any).wingId === id ? (out.seat as any) : null;
    return json(req, 200, { ...(out.w ? wingMemberView(id, out.w, now, mine) : { id }), appUrl: b.joined ? appUrl() : null, requestId }, requestId);
  });
}
