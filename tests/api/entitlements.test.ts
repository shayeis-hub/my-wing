import { describe, it, expect, vi, beforeEach } from "vitest";
const st: { cfg: any; user: any } = { cfg: {}, user: null };
vi.mock("@/lib/firebase/admin", () => ({
  getAdminApp: () => {},
  admin: { firestore: () => ({ doc: () => ({ get: async () => ({ data: () => st.cfg }) }) }), auth: () => ({ getUser: async () => { if (!st.user) throw new Error("x"); return st.user; } }) },
}));
import { isGrandfatheredServer } from "@/lib/server/entitlements";
beforeEach(() => { st.cfg = {}; st.user = null; });
const LEGACY = "shayeis@gmail.com";

describe("grandfathered access migration (no lock-out)", () => {
  it("default (legacy mode): unchanged behaviour for the listed e-mail, nobody else", async () => {
    expect(await isGrandfatheredServer("u1", LEGACY)).toBe(true);
    expect(await isGrandfatheredServer("u2", "stranger@x.com")).toBe(false);
  });
  it("UID list grants even if the doc e-mail changed", async () => {
    st.cfg = { grandfatheredUids: ["u1"], legacyEmailTrust: false };
    expect(await isGrandfatheredServer("u1", "new@x.com")).toBe(true);
  });
  it("strict mode: listed e-mail alone no longer counts unless Auth says verified", async () => {
    st.cfg = { legacyEmailTrust: false };
    st.user = { emailVerified: false, email: LEGACY };
    expect(await isGrandfatheredServer("squatter", LEGACY)).toBe(false);
    st.user = { emailVerified: true, email: LEGACY };
    expect(await isGrandfatheredServer("owner", LEGACY)).toBe(true);
  });
});
