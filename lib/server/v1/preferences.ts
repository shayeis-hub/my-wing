/** Strict schema for member preferences. Unknown keys are rejected, never stored. */
export const SHARING_KEYS = ["shareName", "shareMeals", "sharePhotos", "shareWeight", "shareProgress"] as const;
export const NOTIFICATION_KEYS = ["community", "reminders", "digest"] as const;
export const AI_KEYS = ["aiProcessing"] as const;
export const POLICY_VERSION = 1;

export type Preferences = {
  sharing: Record<(typeof SHARING_KEYS)[number], boolean>;
  notifications: Record<(typeof NOTIFICATION_KEYS)[number], boolean>;
  ai: Record<(typeof AI_KEYS)[number], boolean>;
  revision: number;
};

/** Privacy default: nothing is shared with the group until the member opts in. */
export const DEFAULT_PREFERENCES: Preferences = {
  sharing: { shareName: false, shareMeals: false, sharePhotos: false, shareWeight: false, shareProgress: false },
  notifications: { community: true, reminders: true, digest: true },
  ai: { aiProcessing: false },
  revision: 0,
};

export type Patch = {
  revision: number;
  sharing?: Partial<Preferences["sharing"]>;
  notifications?: Partial<Preferences["notifications"]>;
  ai?: Partial<Preferences["ai"]>;
};

export function parsePatch(body: unknown): { ok: true; patch: Patch } | { ok: false; reason: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, reason: "body" };
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!["revision", "sharing", "notifications", "ai"].includes(k)) return { ok: false, reason: `unknown:${k}` };
  if (!Number.isInteger(b.revision) || (b.revision as number) < 0) return { ok: false, reason: "revision" };
  const out: Patch = { revision: b.revision as number };
  for (const [group, keys] of [["sharing", SHARING_KEYS], ["notifications", NOTIFICATION_KEYS], ["ai", AI_KEYS]] as const) {
    if (b[group] === undefined) continue;
    const g = b[group];
    if (typeof g !== "object" || g === null || Array.isArray(g)) return { ok: false, reason: group };
    const clean: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(g as Record<string, unknown>)) {
      if (!(keys as readonly string[]).includes(k) || typeof v !== "boolean") return { ok: false, reason: `${group}.${k}` };
      clean[k] = v;
    }
    (out as Record<string, unknown>)[group] = clean;
  }
  if (!out.sharing && !out.notifications && !out.ai) return { ok: false, reason: "empty" };
  return { ok: true, patch: out };
}
