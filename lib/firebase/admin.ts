import * as admin from "firebase-admin";

import { PROD_FIREBASE_PROJECT_ID } from "@/lib/firebase/targets";
export { PROD_FIREBASE_PROJECT_ID };

/**
 * Fail closed: a non-production runtime (Vercel Preview/Development, local
 * dev, CI) must never operate on the production Firebase project. Escape
 * hatch for a deliberate local maintenance run: ALLOW_PROD_FIREBASE=1.
 * Emulator runs (FIRESTORE_EMULATOR_HOST set) are always safe.
 */
export function assertSafeFirebaseTarget(projectId: string | undefined, env: NodeJS.ProcessEnv = process.env) {
  if (projectId !== PROD_FIREBASE_PROJECT_ID) return;
  if (env.FIRESTORE_EMULATOR_HOST || env.ALLOW_PROD_FIREBASE === "1") return;
  if (env.VERCEL_ENV === "production") return;
  throw new Error("Refusing to use the production Firebase project outside a production deployment");
}

function getAdminApp() {
  if (admin.apps.length) return admin.apps[0]!;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT env var is missing");

  let serviceAccount: admin.ServiceAccount & { private_key?: string };
  try {
    // Strip UTF-8 BOM if present (added by Windows Notepad / some editors)
    serviceAccount = JSON.parse(raw.replace(/^﻿/, "").trim());
  } catch {
    throw new Error(`FIREBASE_SERVICE_ACCOUNT is not valid JSON: ${raw.slice(0, 80)}`);
  }

  // Vercel stores env vars with literal \n instead of real newlines — fix it
  if (serviceAccount.private_key) {
    serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");
  }

  assertSafeFirebaseTarget((serviceAccount as { project_id?: string }).project_id);
  return admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}

export { admin, getAdminApp };
