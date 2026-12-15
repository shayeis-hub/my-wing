"use client";

import { useEffect } from "react";
import { proofFromSearch, storeProof, withoutProof } from "@/lib/club/proofStore";

/** Reads `?club=<token>` once on any page, keeps it for the link call and removes it from the address bar. Renders nothing. */
export function ClubProofCapture() {
  useEffect(() => {
    try {
      const token = proofFromSearch(window.location.search);
      if (!token) return;
      storeProof(window.sessionStorage, token);
      window.history.replaceState(window.history.state, "", window.location.pathname + withoutProof(window.location.search) + window.location.hash);
    } catch { /* never blocks the page */ }
  }, []);
  return null;
}
