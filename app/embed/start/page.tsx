"use client";

import { useEffect, useState } from "react";
import { signInWithCustomToken } from "firebase/auth";
import { auth } from "@/lib/firebase/config";

/**
 * Embed pilot: opened inside the Derech Keva portal. Reads the one-time sign-in token from the URL fragment, signs in, removes the
 * fragment and goes to the dashboard. Marks the session as embedded so screens can hide parts that do not belong inside the club.
 */
export default function EmbedStart() {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const m = window.location.hash.match(/[#&]t=([A-Za-z0-9._-]+)/);
    history.replaceState(null, "", window.location.pathname);
    if (!m) { setFailed(true); return; }
    try { sessionStorage.setItem("wp-embed", "1"); } catch { /* ignore */ }
    signInWithCustomToken(auth, m[1]).then(() => window.location.replace("/dashboard")).catch(() => setFailed(true));
  }, []);
  return <p role="status" style={{ padding: 24, textAlign: "center" }}>{failed ? "לא הצלחנו לפתוח את הכנף. נסו לרענן את העמוד." : "טוען את הכנף..."}</p>;
}
