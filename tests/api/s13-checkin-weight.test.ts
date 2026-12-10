import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// S-13 step 2 guard: weight must never be written to, or displayed from, the wing-readable check-in.
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");
function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(join(root, dir))) {
    const rel = `${dir}/${n}`;
    if (n === "node_modules" || n === ".next") continue;
    if (statSync(join(root, rel)).isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx)$/.test(n)) out.push(rel);
  }
  return out;
}

describe("S-13 step 2: no weight in wing check-ins", () => {
  it("saveCheckin strips weightKg at the lowest layer", () => {
    const s = read("lib/firebase/firestore.ts");
    const fn = s.slice(s.indexOf("export async function saveCheckin"), s.indexOf("export async function getTodayCheckin"));
    expect(fn).toMatch(/weightKg: _dropWeight/);
    expect(fn).not.toMatch(/\.\.\.checkin,/);
  });

  it("no caller passes weightKg into saveCheckin", () => {
    for (const f of ["app/(app)/checkin/page.tsx", "app/(app)/dashboard/page.tsx", "app/(app)/layout.tsx", "app/(app)/meals/page.tsx"]) {
      const s = read(f);
      expect(s, f).not.toMatch(/weightKg:\s*weightNum\s*\}\s*:\s*\{\}\)/);
      expect(s, f).not.toMatch(/\{\s*weightKg:\s*(todayCheckin|tc|existing)\??\./);
    }
  });

  it("no UI reads or shows check-in weight", () => {
    for (const f of ["components/calendar/DayPanel.tsx", "components/dashboard/MemberDashboard.tsx", "app/(app)/member/[uid]/page.tsx", "app/(app)/checkin/page.tsx", "app/(app)/dashboard/page.tsx"]) {
      expect(read(f), f).not.toMatch(/(checkin|todayCheckin|myCheckin|\bc)\??\.weightKg/);
    }
  });

  it("server code never reads weightKg from check-in docs", () => {
    expect(read("lib/server/coachStatus.ts")).not.toMatch(/data\(\)\?\.weightKg;\s*\n\s*checkins\.push/);
    expect(read("app/api/coach/client-data/route.ts")).not.toMatch(/c\.weightKg|checkin\.weightKg/);
    expect(read("app/api/ai/close-day/route.ts")).not.toMatch(/c\.weightKg|checkin\.weightKg/);
  });

  it("the only code writing weightKg to Firestore documents is the personal weight log and profile", () => {
    const hits = walk("app").concat(walk("lib")).concat(walk("components"))
      .filter((f) => /checkins/.test(read(f)) && /weightKg:\s*weightNum/.test(read(f)) && !/saveWeightLog/.test(read(f)));
    expect(hits).toEqual([]);
  });
});
