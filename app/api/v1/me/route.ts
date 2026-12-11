import { admin, getAdminApp } from "@/lib/firebase/admin";
import { evaluateEntitlements, deriveLegacyGrants, type LegacyUserDoc } from "@/contracts/entitlements/v1";
import { getHabitByOrder } from "@/lib/book/habits";
import { signPath } from "@/lib/server/media";
import { json, preflight, withAuth } from "@/lib/server/v1/http";

export const dynamic = "force-dynamic";
export const OPTIONS = (req: Request) => preflight(req);

const toMs = (t: unknown): number | null => {
  const o = t as { toMillis?: () => number; _seconds?: number } | null | undefined;
  if (o?.toMillis) return o.toMillis();
  return typeof o?._seconds === "number" ? o._seconds * 1000 : null;
};

/**
 * GET /api/v1/me - the caller's own minimal profile, roles and entitlements.
 * Entitlements are computed from the legacy fields by the SHADOW contract and are
 * informational only (`entitlementsMode: "shadow"`): no route authorizes from them yet.
 */
export async function GET(req: Request) {
  return withAuth(req, async (uid, requestId) => {
    getAdminApp();
    const db = admin.firestore();
    const [snap, cfgSnap, rec] = await Promise.all([
      db.doc(`users/${uid}`).get(),
      db.doc("config/entitlements").get().catch(() => null),
      admin.auth().getUser(uid).catch(() => null),
    ]);
    const u = (snap.data() ?? {}) as LegacyUserDoc & { displayName?: string; photoURL?: string; clubPhoto?: { path?: string }; role?: string; createdAt?: unknown };
    const habit1 = getHabitByOrder(1)?.id;
    const now = new Date();
    const grants = deriveLegacyGrants(u, {
      uid,
      createdAtMs: toMs(u.createdAt),
      config: cfgSnap?.data() ?? null,
      auth: rec ? { emailVerified: rec.emailVerified, email: rec.email ?? null } : null,
      habit1InstalledAt: habit1 ? u.habitProgress?.[habit1]?.installedAt ?? null : null,
      mode: "server",
    });
    const photo = u.clubPhoto?.path?.startsWith(`avatars/${uid}/`) ? await signPath(u.clubPhoto.path).catch(() => null) : null;
    return json(req, 200, {
      uid,
      exists: snap.exists,
      displayName: u.displayName ?? null,
      photoURL: u.photoURL ?? null,
      clubPhoto: photo,
      roles: { admin: u.role === "admin", coach: u.accountType === "business" },
      entitlementsMode: "shadow",
      entitlements: evaluateEntitlements(grants, now),
      requestId,
    }, requestId);
  });
}
