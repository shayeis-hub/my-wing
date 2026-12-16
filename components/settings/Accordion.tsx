"use client";

import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";

interface AccordionProps {
  icon: ReactNode;
  title: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}

/** Collapsible settings card (same card look as the other settings sections). */
export function Accordion({ icon, title, summary, open, onToggle, children }: AccordionProps) {
  return (
    <section className="bg-wing-surface border border-wing-border rounded-[20px] overflow-hidden">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="w-full flex items-center gap-2.5 p-5 text-start focus:outline-none focus-visible:ring-2 focus-visible:ring-wing-ink"
      >
        <span className="text-wing-muted flex">{icon}</span>
        <span className="flex-1">
          <span className="block font-bold text-wing-ink">{title}</span>
          <span className="block text-xs text-wing-muted mt-0.5">{summary}</span>
        </span>
        <ChevronDown size={18} className={`text-wing-muted transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <div className="px-5 pb-5">{children}</div>}
    </section>
  );
}
