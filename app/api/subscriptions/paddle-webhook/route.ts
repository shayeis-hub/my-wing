import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// Paddle billing is not in use (no PADDLE_* env vars, zero Paddle subscribers
// as of the Phase 0 security audit). The handler was disabled rather than kept
// as an unused write path to user subscriptions. Restore from git history
// (before the "phase0" branch) if Paddle is ever adopted.
export async function POST() {
  return NextResponse.json({ error: "Disabled" }, { status: 410 });
}
