import { NextRequest, NextResponse } from "next/server";
import { format } from "date-fns";

export const dynamic = "force-dynamic";
// Anthropic client retries up to 4x on overload (529) with backoff — multi-image
// analysis + a slow retry chain can exceed Vercel's default 10s timeout.
export const maxDuration = 60;
import { analyzeMealImage, analyzeMealImages, analyzeMealText } from "@/lib/ai/claude";
import { isPremium, type Plan, type AccessGrants } from "@/lib/subscription";
import { admin, getAdminApp } from "@/lib/firebase/admin";
import { getUidFromRequest } from "@/lib/server/auth";
import { getLimits, reserveUsage, releaseUsage } from "@/lib/server/limits";
import { isGrandfatheredServer } from "@/lib/server/entitlements";
import { ownMealPath } from "@/lib/server/imageUrl";
import { storageBucket } from "@/lib/server/coachMenu";
import { getCurrentHabit, type HabitProgressMap } from "@/lib/book/habits";
import { menuToPromptText, normalizeMenuMatch, sanitizeMenu } from "@/lib/coach/menu";
import type { MealAnalysis } from "@/types";

// ── Admin-SDK helpers (server-safe, no client SDK) ────────────────────────────

type SubDoc = { plan: Plan; cancelPending?: boolean; expiresAt?: { _seconds?: number } | null };
type CoachAccess = { active?: boolean };
type BookAccess = { active?: boolean; grantedBy?: string };
type UserDoc = { habitProgress?: HabitProgressMap; email?: string; subscription?: SubDoc; coachAccess?: CoachAccess; bookAccess?: BookAccess };

async function getUserPlanAdmin(
  uid: string
): Promise<{ email: string; sub: SubDoc | null; grants: AccessGrants; habitProgress?: HabitProgressMap }> {
  const snap = await admin.firestore().doc(`users/${uid}`).get();
  if (!snap.exists) return { email: "", sub: null, grants: {} };
  const data = snap.data() as UserDoc;
  return {
    email: data.email ?? "",
    sub: data.subscription ?? null,
    habitProgress: data.habitProgress,
    // Bundled so a future access type doesn't need a new destructured field
    // at every call site below — see lib/subscription.ts's AccessGrants doc.
    grants: {
      coachAccess: data.coachAccess ?? null,
      bookAccess: data.bookAccess ?? null,
    },
  };
}

// Server-side cap matching the client's own multi-image limit
// (app/(app)/meals/page.tsx caps at 5) — without this, one request could
// claim to submit an unbounded number of images while the old flat "-1
// per request" quota cost made that nearly free.
const MAX_IMAGES_PER_REQUEST = 5;

// ─────────────────────────────────────────────────────────────────────────────

// Fetches an already-uploaded meal photo (Firebase Storage URL) server-side
// and returns it as base64 — used when reanalyzing a SAVED meal, where the
// browser only has the URL, not the original file. Server-to-server fetch
// avoids the CORS restrictions a client-side fetch/canvas would hit.
const MAX_FETCH_BYTES = 8 * 1024 * 1024;
async function fetchImageAsBase64(path: string): Promise<{ base64: string; mediaType: "image/jpeg" | "image/png" | "image/webp" } | null> {
  try {
    const file = storageBucket().file(path);
    const [meta] = await file.getMetadata();
    if (Number(meta.size ?? 0) > MAX_FETCH_BYTES) return null;
    const ct = String(meta.contentType ?? "");
    const mediaType: "image/jpeg" | "image/png" | "image/webp" =
      ct.includes("png") ? "image/png" : ct.includes("webp") ? "image/webp" : "image/jpeg";
    const [buf] = await file.download();
    return { base64: buf.toString("base64"), mediaType };
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  // `userId`/`userEmail` used to be trusted straight from the request body —
  // an unauthenticated caller could run meal analysis for free (this calls
  // the Claude API — a real per-request cost), and/or dodge the daily-photo
  // quota entirely by sending someone else's userId (or none) so the limit
  // check ran against a different account than the one actually asking for
  // analysis (found via QA, 2026-09). The verified token's uid — and the
  // email/plan/grants looked up from ITS OWN Firestore doc, below — are now
  // the only sources of truth.
  const uid = await getUidFromRequest(req);
  if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = await req.json();
    let { base64Image, mediaType } = body;
    const { base64Images, hint, previousAnalysis, textDescription, lang, imageUrl, imagePath } = body;

    getAdminApp();
    const { email: userEmail, sub, grants, habitProgress } = await getUserPlanAdmin(uid);
    // A dietitian's client with a published menu: compare the meal to it (that takes
    // the place of the book-mode habit tip, which would otherwise compete for "tips").
    let menuText: string | undefined;
    const coachAccess = grants.coachAccess as { active?: boolean; coachId?: string } | null | undefined;
    if (coachAccess?.active && coachAccess.coachId) {
      const menuSnap = await admin.firestore().doc(`clientMenus/${uid}`).get();
      const md = menuSnap.data();
      if (menuSnap.exists && md?.coachId === coachAccess.coachId) {
        const menu = sanitizeMenu(md.menu);
        if (menu.meals.length > 0) menuText = menuToPromptText(menu);
      }
    }
    // Book mode: steer the tip toward the habit the user is installing now.
    const habit = !menuText && grants.bookAccess?.active ? getCurrentHabit(habitProgress, lang ?? "he") : undefined;
    const finish = (a: MealAnalysis) => {
      const { menuMatch, ...rest } = a as MealAnalysis & { menuMatch?: unknown };
      const mm = menuText ? normalizeMenuMatch(menuMatch) : undefined;
      return NextResponse.json(mm ? { ...rest, menuMatch: mm } : rest);
    };
    const plan = sub?.plan ?? "free";
    const today = format(new Date(), "yyyy-MM-dd");
    const grandfathered = await isGrandfatheredServer(uid, userEmail);
    // Email is passed as "" so isPremium never re-derives lifetime access from an unverified address.
    const premium = grandfathered || isPremium("", plan, sub, grants);

    // Reanalyzing a SAVED meal: the client only has the Storage URL, not the
    // original file, so fetch and encode it server-side.
    if (!base64Image && !base64Images && (imageUrl || imagePath)) {
      const safePath = ownMealPath({ imagePath, imageUrl }, process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET, uid);
      if (!safePath) return NextResponse.json({ error: "Invalid image" }, { status: 400 });
      const fetched = await fetchImageAsBase64(safePath);
      if (fetched) {
        base64Image = fetched.base64;
        mediaType = fetched.mediaType;
      }
    }

    if (Array.isArray(base64Images) && base64Images.length > MAX_IMAGES_PER_REQUEST) {
      return NextResponse.json({ error: "TOO_MANY_IMAGES", limit: MAX_IMAGES_PER_REQUEST }, { status: 400 });
    }

    // ── Reserve the meal-photo quota atomically, up front (only for image
    // analysis, not text) — applies to BOTH single-image and multi-image
    // analysis, counting the real number of images either way (both were
    // findings via QA, 2026-09: the multi-image path skipped this check
    // entirely, and even single-image had a check-then-increment-later gap
    // two concurrent requests could both slip through). Reserving before
    // the (slow, costly) AI call means a request that turns out to fail
    // never should have held the quota — released in the catch below.
    const imageCount = base64Image ? 1 : (Array.isArray(base64Images) ? base64Images.length : 0);
    const limits = await getLimits();
    const tier = premium || grandfathered ? limits.premium : limits.free;
    const isText = !!textDescription && imageCount === 0;
    const usageField = isText ? "mealText" : "mealPhotos";
    const usageAmount = isText ? 1 : imageCount;
    const needsQuota = usageAmount > 0;
    if (needsQuota) {
      const reserved = await reserveUsage(uid, today, usageField, usageAmount, isText ? tier.mealText : tier.mealPhotos);
      if (!reserved) {
        return NextResponse.json(
          { error: isText ? "TEXT_LIMIT_REACHED" : "MEAL_LIMIT_REACHED", limit: isText ? tier.mealText : tier.mealPhotos },
          { status: 403 }
        );
      }
    }

    try {
      // ── Text analysis (manual entry / voice, or a saved meal with no photo)
      if (textDescription) {
        const analysis = await analyzeMealText(textDescription, lang ?? "he", habit, menuText);
        return finish(analysis);
      }

      // ── Multi-image analysis ─────────────────────────────────────────────
      if (base64Images && Array.isArray(base64Images) && base64Images.length > 0) {
        const analysis = await analyzeMealImages(base64Images, hint, lang ?? "he", previousAnalysis, habit, menuText);
        return finish(analysis);
      }

      if (!base64Image || !mediaType) {
        if (needsQuota) await releaseUsage(uid, today, usageField, usageAmount); // reserved but never actually used
        return NextResponse.json({ error: "Missing image data" }, { status: 400 });
      }

      const analysis = await analyzeMealImage(base64Image, mediaType, hint, lang ?? "he", previousAnalysis, habit, menuText);
      return finish(analysis);
    } catch (err) {
      if (needsQuota) await releaseUsage(uid, today, usageField, usageAmount);
      throw err;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("Meal analysis error:", msg);
    return NextResponse.json({ error: "Analysis failed" }, { status: 500 });
  }
}
