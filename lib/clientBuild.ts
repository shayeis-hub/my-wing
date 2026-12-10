// Identifies the web build running in this browser tab (inlined at build time by next.config.ts).
// S-13 step 3: every check-in write carries it, and the app compares it with /api/version to
// detect (and refresh) stale tabs. Check-ins WITHOUT clientBuild come from pre-guard clients.
export const CLIENT_BUILD: string = process.env.NEXT_PUBLIC_CLIENT_BUILD || "dev";
