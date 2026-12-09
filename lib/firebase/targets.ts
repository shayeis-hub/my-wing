export const PROD_FIREBASE_PROJECT_ID = "my-wing-46c77";

/**
 * Client-side isolation. Set NEXT_PUBLIC_BLOCK_PROD_FIREBASE=1 on every
 * non-production Vercel environment (Preview, Development) and in local
 * .env.local: the app then refuses to start against the production project
 * instead of silently writing test data into it. Production never sets it.
 */
export function assertSafeClientTarget(projectId: string | undefined, env: Record<string, string | undefined>) {
  if (env.NEXT_PUBLIC_BLOCK_PROD_FIREBASE === "1" && projectId === PROD_FIREBASE_PROJECT_ID && env.NEXT_PUBLIC_FIREBASE_USE_EMULATOR !== "1") {
    throw new Error("Blocked: this environment must not use the production Firebase project");
  }
}
