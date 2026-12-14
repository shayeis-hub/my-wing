import { NextRequest, NextResponse } from "next/server";

// onehabit.wingpact.app is attached to this same Vercel project (same app,
// same deploy) — this rewrite makes its root serve the book-mode landing
// page instead of the regular app homepage. Everything else on that host
// (e.g. /dashboard if someone's already logged in) still resolves normally.
//
// The Hebrew book prints just "onehabit.wingpact.app", so the root serves the
// Hebrew page to browsers whose primary language is Hebrew; "/?lang=en" opts
// back into English. "/he" is always the Hebrew page.
/**
 * Club API deployment (CLUB_API_ONLY=1): this same codebase is deployed as the Derech Keva API. Only /api/v1 is served;
 * every other path (the Wingpact app, the other API routes, the cron routes) answers 404, and responses are never indexed.
 * Unset everywhere else, so Wingpact is unaffected.
 */
export const clubApiOnly = () => process.env.CLUB_API_ONLY === "1";
export const clubPathAllowed = (pathname: string) => pathname === "/api/v1" || pathname.startsWith("/api/v1/");

export function middleware(request: NextRequest) {
  if (clubApiOnly()) {
    if (!clubPathAllowed(request.nextUrl.pathname)) {
      return new NextResponse(JSON.stringify({ code: "not_found", message: "Not found" }), { status: 404, headers: { "Content-Type": "application/json", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" } });
    }
    const res = NextResponse.next();
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
    return res;
  }
  const host = request.headers.get("host") || "";
  if (host !== "onehabit.wingpact.app") return NextResponse.next();

  const { pathname, searchParams } = request.nextUrl;

  if (pathname === "/he") {
    return NextResponse.rewrite(new URL("/onehabit/he", request.url));
  }

  if (pathname === "/") {
    const prefersHebrew = /^\s*(he|iw)\b/i.test(request.headers.get("accept-language") || "");
    const target = prefersHebrew && searchParams.get("lang") !== "en" ? "/onehabit/he" : "/onehabit";
    const res = NextResponse.rewrite(new URL(target, request.url));
    res.headers.set("Vary", "Accept-Language");
    return res;
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
