import { NextRequest, NextResponse } from "next/server";
import { getUidFromRequest } from "@/lib/server/auth";
import { purgeUserData, finalizeAccountDeletion } from "@/lib/server/accountCleanup";

export const dynamic = "force-dynamic";

// Purges a user's wing-scoped data (checkins, weightLogs, steps, meals,
// posts, wallMessages, authored comments/reactions, dailyUsage) as the first
// step of account deletion. The client deletes the users/{uid} doc and the
// Auth user itself right after this succeeds.
export async function POST(req: NextRequest) {
  try {
    const uid = await getUidFromRequest(req);
    if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    // Step 1 (default): purge wing-scoped data. Step 2 ({finalize:true}, after
    // the client has left its wing): delete files, the users doc and the Auth
    // user, all server-side — the Firestore rules intentionally do not let a
    // client delete users/{uid} (S-09).
    const body = await req.json().catch(() => ({}));
    if (body?.finalize === true) {
      await finalizeAccountDeletion(uid);
    } else {
      await purgeUserData(uid);
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Account data purge error:", err);
    return NextResponse.json({ error: "Failed" }, { status: 500 });
  }
}
