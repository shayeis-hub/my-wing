"use client";

import { useEffect, useState } from "react";
import { subscribeToMeals } from "@/lib/firebase/firestore";
import { guardedListen } from "@/lib/utils/guardedListener";
import type { Meal } from "@/types";

export function useMeals(wingId: string | null | undefined) {
  const [meals, setMeals] = useState<Meal[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!wingId) {
      setMeals([]);
      setLoading(false);
      return;
    }
    setMeals([]); // never show the previous wing's meals
    setLoading(true);
    return guardedListen<Meal[]>(
      (ok, err) => subscribeToMeals(wingId, ok, err),
      (m) => { setMeals(m); setLoading(false); },
      () => { setMeals([]); setLoading(false); }
    );
  }, [wingId]);

  return { meals, loading };
}
