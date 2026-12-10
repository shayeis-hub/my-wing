"use client";

import { useEffect, useState } from "react";
import { subscribeToWing } from "@/lib/firebase/firestore";
import { guardedListen } from "@/lib/utils/guardedListener";
import type { Wing } from "@/types";

export function useWing(wingId: string | null | undefined) {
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
      (w) => { setWing(w); setLoading(false); },
      () => { setWing(null); setLoading(false); }
    );
  }, [wingId]);

  return { wing, loading };
}
