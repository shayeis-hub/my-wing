"use client";

import { useEffect, useState } from "react";
import { getSignedUrl, type MediaItem } from "@/lib/media/signedUrls";

/**
 * Shows an image the server authorises per item. Never uses a permanent
 * download URL: the signed URL is short-lived and renewed before it expires.
 * Renders nothing (or `fallback`) while loading or when access is denied.
 */
export function SecureImage({
  item, alt = "", className, fallback = null,
}: { item: MediaItem; alt?: string; className?: string; fallback?: React.ReactNode }) {
  const [src, setSrc] = useState<string | null>(null);
  const key = `${item.kind}:${item.wingId}:${item.id}`;

  useEffect(() => {
    let alive = true;
    let t: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const e = await getSignedUrl(item);
      if (!alive) return;
      if (!e) { setSrc(null); return; }
      setSrc((prev) => prev ?? e.url);
      t = setTimeout(async () => {
        const n = await getSignedUrl(item);
        if (alive && n) setSrc(n.url);
        if (alive) load();
      }, Math.max(10_000, e.expiresAt - Date.now() - 40_000));
    };
    load();
    return () => { alive = false; if (t) clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!src) return <>{fallback}</>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} className={className} loading="lazy" />;
}
