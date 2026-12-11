"use client";

import { useEffect, useState } from "react";
import { subscribeToWing } from "@/lib/firebase/firestore";
import { guardedListen } from "@/lib/utils/guardedListener";
import type { Wing } from "@/types";

/**
 * memberUid: when given (own-wing usages), a wing whose memberIds no longer contain that user is
 * treated as "no wing" even if the wing document is still readable (revocation clears local data).
 * Coach views of client wings omit it: coaches are not members.
 */
export function useWing(wingId: string | null | undefined, memberUid?: string | null) {
  const [wing, setWing] = useState<Wing | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!wingId) {
      setWing(null);
      setLoading(false);
      return;
    }
    setWing(null); // never show the previous wing while the new one loads
    setLoading(true);
    return guardedListen<Wing>(
      (ok, err) => subscribeToWing(wingId, ok, err),
      (w) => { setWing(memberUid && !w.memberIds.includes(memberUid) ? null : w); setLoading(false); },
      () => { setWing(null); setLoading(false); }
    );
  }, [wingId, memberUid]);

  return { wing, loading };
}
