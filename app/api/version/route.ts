import { NextResponse } from "next/server";
import { CLIENT_BUILD } from "@/lib/clientBuild";

export const dynamic = "force-dynamic";

/** Public, no data: the build id of the deployment serving this request (stale-tab detection). */
export async function GET() {
  return NextResponse.json({ build: CLIENT_BUILD }, { headers: { "Cache-Control": "no-store" } });
}
