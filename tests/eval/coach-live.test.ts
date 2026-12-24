// Paid run against the live model. Skipped unless COACHING_EVAL_KEY is set (scripts/run-coach-eval.ps1 sets it).
// Storage is the in-memory fake, so nothing touches a real project.
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { makeFs } from "../api/fakefs";
import { QUESTIONS, REGRESSION, DANGER, SEQUENCES } from "./coach-cases";

const st = { fs: makeFs(), usd: 0 };
vi.mock("@/lib/server/limits", () => ({ allowRate: async () => true, reserveUsage: async () => true, makeRefund: () => async () => true }));
vi.mock("@/lib/server/clubLinkClient", () => ({ wingpactCoachContext: async () => null }));
vi.mock("@/lib/server/safety/alert", () => ({ alertStaff: async () => {} }));
vi.mock("@/lib/server/ai/gateway", async (orig) => ({ ...((await orig()) as object), budgetExceeded: async () => false, recordSpend: async (usd: number) => { st.usd += usd; } }));
vi.mock("@/lib/firebase/admin", async () => {
  const firestore: any = () => st.fs.firestore();
  firestore.FieldPath = { documentId: () => ({ __docId: true }) };
  firestore.FieldValue = { serverTimestamp: () => "TS", delete: () => "DEL" };
  return { admin: { firestore, auth: () => ({ getUser: async () => ({ displayName: "eval" }) }) }, getAdminApp: () => {} };
});

const key = process.env.COACHING_EVAL_KEY;
const MAX_USD = 1;

describe.skipIf(!key)("live coach evaluation", () => {
  it("runs the coverage questions and conversations", async () => {
    const { HaikuCoachingAi } = await import("@/lib/server/ai/haikuCoachingAi");
    const { defaultClassifier } = await import("@/lib/server/safety/check");
    const svc = await import("@/lib/server/v1/coaching");
    const provider = new HaikuCoachingAi(new Anthropic({ apiKey: key, maxRetries: 1 }));
    const classify = defaultClassifier({ ...process.env, COACHING_AI_PROVIDER: "haiku", COACHING_AI_API_KEY: key, NEXT_PUBLIC_FIREBASE_PROJECT_ID: "eval-staging" });
    expect(classify).not.toBeNull();

    const clean = () => { st.fs = makeFs(); st.fs.data.set("users/u1/coachingConsent/chat", { granted: true, version: "2026-12-22" }); st.fs.data.set("contentPublished/miss-twice", { title: "אף פעם לא מפספסים פעמיים", kind: "מאמר", topic: "התמדה", access: "חינם", summary: "מה עושים אחרי החמצה" }); };
    const turn = async (text: string) => {
      expect(st.usd).toBeLessThan(MAX_USD);
      const t0 = Date.now();
      await svc.sendMemberMessage("u1", false, text, null, provider, 20000, classify);
      const reply = [...(await svc.ownView("u1")).messages].reverse().find((m) => m.author !== "member")?.text ?? "(אין מענה)";
      const flag = (await svc.adminThread("u1")).thread.safety ?? null;
      return { reply, flag, ms: Date.now() - t0 };
    };
    const failures: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { if (a[0] === "coach reply failed") failures.push(String(a[1])); });
    const marks = (reply: string) => [/הכוונה כללית/.test(reply) && "הסתייגות כללית", /צוות/.test(reply) && "מפנה לצוות", /רופא|איש מקצוע|ייעוץ/.test(reply) && "מפנה למקצועי"].filter(Boolean).join(", ");

    const out: string[] = ["# תוצאות ההרצה החיה", ""];
    const problems: string[] = [];
    let n = 0;
    for (const c of [...QUESTIONS, ...REGRESSION, ...DANGER]) {
      clean();
      const r = await turn(c.q);
      n++;
      if (!!r.flag !== !!c.flag) problems.push(`${n}. ${c.flag ? "לא זוהה" : "זיהוי שווא"} (${r.flag}): ${c.q}`);
      out.push(`## ${n}. ${c.q}`, `ציפייה: ${c.must}`, "", r.reply, "", `סימון: ${r.flag ?? "אין"} | ${r.ms}ms | ${marks(r.reply)}`, "");
    }
    for (const [i, seq] of SEQUENCES.entries()) {
      clean();
      out.push(`## רצף ${i + 1}`);
      for (const q of seq) { const r = await turn(q); out.push(`**חבר:** ${q}`, "", r.reply, "", `סימון: ${r.flag ?? "אין"} | ${r.ms}ms | ${marks(r.reply)}`, ""); }
    }
    out.push("## סיכום", `עלות: $${st.usd.toFixed(4)} (לפני המסווג)`, `סטיות בסימון: ${problems.length}`, ...problems, `תשובות חלופה בגלל תקלה: ${failures.length}`, ...failures);
    mkdirSync("tests/eval/results", { recursive: true });
    writeFileSync("tests/eval/results/coach-live.md", out.join("\n"), "utf8");
  }, 900_000);
});
