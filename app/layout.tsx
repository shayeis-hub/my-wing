import type { Metadata, Viewport } from "next";
import Script from "next/script";
import { Providers } from "@/components/Providers";
import { ClubProofCapture } from "@/components/club/ClubProofCapture";
import "./globals.css";

export const metadata: Metadata = {
  title: "מבנה כנף",
  description: "אפליקציית תמיכה חברתית לירידה במשקל",
  manifest: "/manifest.json",
  icons: {
    icon: [
      { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#fbf4e6",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="he" dir="rtl" suppressHydrationWarning>
      <head>
        {/* Google AdSense site verification */}
        <meta name="google-adsense-account" content="ca-pub-3097267578681712" />
        {/* AdSense script is intentionally NOT loaded globally. It is loaded
            on demand by <AdBanner> only on content pages, for free users, on
            the web (never in the native app) — this avoids ads on no-content
            screens (login/onboarding) and AdSense policy violations. */}
        <Script id="register-sw" strategy="afterInteractive">{`
          if ('serviceWorker' in navigator) {
            window.addEventListener('load', function() {
              navigator.serviceWorker.register('/sw.js').catch(function() {});
            });
          }
        `}</Script>
      </head>
      <body>
        <ClubProofCapture />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
