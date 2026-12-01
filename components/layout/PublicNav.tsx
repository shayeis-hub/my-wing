"use client";

import Link from "next/link";
import { useState } from "react";
import { Menu, X } from "lucide-react";

// Muted text color. #8a7e68 measured 3.99:1 on the cream background, under the
// 4.5:1 minimum for body text.
const MUTED = "#6e634f";

const LABELS = {
  he: { blog: "בלוג", calculator: "מחשבון", faq: "שאלות", pricing: "מחירים", login: "כניסה", open: "פתיחת תפריט", close: "סגירת תפריט" },
  en: { blog: "Blog", calculator: "Calculator", faq: "FAQ", pricing: "Pricing", login: "Log in", open: "Open menu", close: "Close menu" },
};

interface PublicNavProps {
  lang?: "he" | "en";
  /** When given, shows the EN / עב toggle. Only the home page has both languages. */
  onToggleLang?: () => void;
}

/**
 * The one site header for every public page (home, blog, article, calculator,
 * FAQ). It used to be copied into each page, and the copies drifted apart.
 */
export function PublicNav({ lang = "he", onToggleLang }: PublicNavProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const t = LABELS[lang];
  const pricingHref = lang === "he" ? "/pricing" : "/en/pricing";

  const links = [
    { href: "/blog", label: t.blog },
    { href: "/calorie-calculator", label: t.calculator },
    { href: "/faq", label: t.faq },
    { href: pricingHref, label: t.pricing },
  ];

  return (
    <nav
      style={{
        borderBottom: "1px solid #ede5d0",
        padding: "0 24px",
        height: 56,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        position: "sticky",
        top: 0,
        background: "#fbf4e6",
        zIndex: 50,
        fontFamily: "'Heebo', system-ui, -apple-system, sans-serif",
      }}
    >
      {/* Logo */}
      <Link href="/" style={{ display: "flex", alignItems: "center", gap: 8, textDecoration: "none", color: "#1a1814" }}>
        <svg width="28" height="18" viewBox="0 0 72 44" fill="none">
          <defs>
            <linearGradient id="nav-logo-g" x1="72" y1="0" x2="0" y2="44">
              <stop offset="0" stopColor="#f5dd4b" />
              <stop offset="1" stopColor="#ff6b47" />
            </linearGradient>
          </defs>
          <path d="M4 38 L36 8 L68 38" stroke="url(#nav-logo-g)" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="36" cy="8" r="5" fill="#d4541a" />
          <circle cx="20" cy="23" r="3.5" fill="#1a1814" />
          <circle cx="52" cy="23" r="3.5" fill="#1a1814" />
        </svg>
        <span style={{ fontWeight: 900, fontSize: 18, letterSpacing: "-0.03em" }}>{lang === "he" ? "מבנה כנף" : "Wingpact"}</span>
      </Link>

      {/* Nav actions */}
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        {onToggleLang && (
          <button
            onClick={onToggleLang}
            style={{
              background: "white",
              border: "1px solid #ede5d0",
              borderRadius: 999,
              padding: "5px 12px",
              fontSize: 12,
              fontWeight: 700,
              color: MUTED,
              cursor: "pointer",
              fontFamily: "inherit",
              letterSpacing: "0.04em",
            }}
          >
            {lang === "he" ? "EN" : "עב"}
          </button>
        )}
        {/* Secondary links: hidden on narrow screens (the menu button below
            replaces them) so the row never overflows the viewport. */}
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            className="hidden sm:inline"
            style={{ fontSize: 13, color: MUTED, textDecoration: "none", padding: "0 4px" }}
          >
            {l.label}
          </Link>
        ))}
        <Link
          href="/login"
          style={{
            fontSize: 14,
            fontWeight: 700,
            color: "#1a1814",
            background: "linear-gradient(135deg, #f5dd4b, #ff6b47)",
            padding: "8px 18px",
            borderRadius: 999,
            textDecoration: "none",
          }}
        >
          {t.login}
        </Link>
        {/* Menu button: phones only */}
        <button
          className="flex sm:hidden items-center justify-center"
          onClick={() => setMenuOpen((o) => !o)}
          aria-label={menuOpen ? t.close : t.open}
          aria-expanded={menuOpen}
          style={{
            background: "white",
            border: "1px solid #ede5d0",
            borderRadius: 999,
            width: 38,
            height: 38,
            cursor: "pointer",
            color: "#1a1814",
            padding: 0,
          }}
        >
          {menuOpen ? <X size={18} strokeWidth={2.2} /> : <Menu size={18} strokeWidth={2.2} />}
        </button>
      </div>

      {/* Mobile dropdown */}
      {menuOpen && (
        <div
          className="flex flex-col sm:hidden"
          style={{
            position: "absolute",
            top: 56,
            left: 0,
            right: 0,
            background: "#fbf4e6",
            borderBottom: "1px solid #ede5d0",
            boxShadow: "0 12px 24px rgba(26,24,20,0.08)",
            padding: "8px 24px 16px",
          }}
        >
          {links.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              onClick={() => setMenuOpen(false)}
              style={{
                fontSize: 17,
                fontWeight: 600,
                color: "#1a1814",
                textDecoration: "none",
                padding: "12px 0",
                borderBottom: "1px solid #ede5d0",
              }}
            >
              {l.label}
            </Link>
          ))}
        </div>
      )}
    </nav>
  );
}
