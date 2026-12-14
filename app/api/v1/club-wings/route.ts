import { admin, getAdminApp } from "@/lib/firebase/admin";
import { fail, json, preflight, withAuth } from "@/lib/server/v1/http";
import { nowIso } from "@/lib/server/v1/content";
import { GENDER_POLICIES, matchesFilters, seatRef, WING_REGIONS, WLIMITS, wingMemberView } from "@/lib/server/v1/clubWings";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

const REGION_ORDER = new Map<string, number>(WING_REGIONS.map((r, i) => [r, i]));

/**
 * GET /api/v1/club-wings?region=&gender=&age=
 * The wing library for a signed-in caller: open wings only (plus the wing the caller already holds), filtered by what the
 * caller types in (nothing is read from their profile). National ("ארצי") and mixed-gender wings always match. Member
 * counts are numbers only; there is no list of who is in a wing.
 */
export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    const q = new URL(req.url).searchParams;
    const region = q.get("region") || null, gender = q.get("gender") || null, ageRaw = q.get("age");
    if (region && !(WING_REGIONS as readonly string[]).includes(region)) return fail(req, 400, "bad_request", "Invalid field: region", requestId);
    if (gender && !(GENDER_POLICIES as readonly string[]).includes(gender)) return fail(req, 400, "bad_request", "Invalid field: gender", requestId);
    let age: number | null = null;
    if (ageRaw) { age = Number(ageRaw); if (!Number.isInteger(age) || age < WLIMITS.minAge || age > WLIMITS.maxAge) return fail(req, 400, "bad_request", "Invalid field: age", requestId); }
    getAdminApp();
    const now = nowIso();
    const [snap, seat] = await Promise.all([admin.firestore().collection("clubWings").limit(500).get(), seatRef(uid).get()]);
    const mySeat = seat.exists ? (seat.data() as any) : null;
    const mine = mySeat && (mySeat.status === "מחובר" || (mySeat.expiresAt && mySeat.expiresAt > now)) ? mySeat : null;
    const items = snap.docs
      .filter((d) => (d.data() as any).status === "פתוחה" || (mine && mine.wingId === d.id && (d.data() as any).status !== "ארכיון" && (d.data() as any).status !== "טיוטה"))
      .filter((d) => matchesFilters(d.data(), { region, gender, age }))
      .map((d) => wingMemberView(d.id, d.data(), now, mine && mine.wingId === d.id ? mine : null))
      .sort((a, b) => (REGION_ORDER.get(a.region) ?? 99) - (REGION_ORDER.get(b.region) ?? 99) || a.name.localeCompare(b.name));
    return json(req, 200, { items, requestId }, requestId);
  });
}
