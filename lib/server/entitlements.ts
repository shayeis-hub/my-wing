import { admin, getAdminApp } from "@/lib/firebase/admin";
import { isGrandfathered } from "@/lib/subscription";

/**
 * Lifetime ("grandfathered") access, identified by Firebase UID.
 *
 * Legacy rule: a hard-coded e-mail list, trusted from the user doc (anyone who
 * could register that address, unverified, got lifetime premium). Migration
 * without locking anyone out:
 *   1. config/entitlements.grandfatheredUids lists the real owners' UIDs
 *      (written by scripts/grandfather-uids.mjs after checking each address).
 *   2. While config/entitlements.legacyEmailTrust !== false the old e-mail rule
 *      still applies (unchanged behaviour) - flip it to false only once every
 *      legitimate person is in the UID list.
 *   3. Even in legacy mode, if the account's e-mail IS verified we accept it
 *      regardless of the flag.
 */
export async function isGrandfatheredServer(uid: string, userDocEmail: string): Promise<boolean> {
  getAdminApp();
  const cfg = (await admin.firestore().doc("config/entitlements").get().catch(() => null))?.data() ?? {};
  if (Array.isArray(cfg.grandfatheredUids) && cfg.grandfatheredUids.includes(uid)) return true;
  if (!isGrandfathered(userDocEmail)) return false;
  if (cfg.legacyEmailTrust !== false) return true;
  const rec = await admin.auth().getUser(uid).catch(() => null);
  return !!rec && rec.emailVerified === true && isGrandfathered(rec.email);
}
