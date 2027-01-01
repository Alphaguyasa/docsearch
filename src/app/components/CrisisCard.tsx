"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";

import type { CrisisPayload } from "@/lib/search-stream";
import { crisisResponse } from "@/lib/scripture/safety";
import { useT } from "../i18n/client";

/** Shown instead of a story when the safety gate trips. Calm, direct, first; numbers dial on one tap. */
export function CrisisCard({ crisis: sent, onBack }: { crisis: CrisisPayload; onBack: () => void }) {
  const { lang, t } = useT();
  // The server sends English; the words follow the reader's language, and switching updates them.
  const crisis = crisisResponse(sent.kind, lang);
  const phones = crisis.resources.filter((r) => r.phone);
  const others = crisis.resources.filter((r) => !r.phone);
  const card = useRef<HTMLElement>(null);

  // Sending a story scrolls down to where the answer will stand, and this card takes the
  // place of the box above it: the numbers were off the screen. At once, not smoothly, and
  // once more if the scroll that was still under way carried the top of the card off again.
  useEffect(() => {
    const show = () => card.current?.scrollIntoView({ behavior: "instant", block: "start" });
    show();
    const again = window.setTimeout(() => {
      if ((card.current?.getBoundingClientRect().top ?? 0) < 0) show();
    }, 700);
    return () => window.clearTimeout(again);
  }, []);

  return (
    <section ref={card} role="alert" className="rise scroll-mt-24">
      <p className="font-serif text-[1.7rem] leading-snug sm:text-3xl">{crisis.message}</p>

      {phones.length > 0 && (
        <ul className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {phones.map((r) => (
            <li key={r.name}>
              <a
                href={`tel:${r.phone}`}
                className="flex h-full flex-col rounded-sm border-2 border-gold/70 bg-background/60 px-5 py-4 transition-colors hover:bg-gold/10"
              >
                <span className="font-serif text-4xl text-gold">{r.phone}</span>
                <span className="mt-1 font-medium">{r.name}</span>
                <span className="text-sm text-muted">
                  {r.detail} · {t.crisis.tap}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}

      <ul className="mt-6 space-y-2 leading-7">
        {crisis.steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>

      {others.length > 0 && (
        <ul className="mt-4 space-y-3">
          {others.map((r) => (
            <li key={r.name}>
              {r.url ? (
                <a
                  href={r.url}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-accent underline underline-offset-4"
                >
                  {r.name}
                </a>
              ) : (
                <span className="font-medium">{r.name}</span>
              )}
              <span className="block text-sm text-muted">{r.detail}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted">
        <Link href="/help" className="underline underline-offset-4 hover:text-foreground">
          {t.crisis.allHelp}
        </Link>
        <button type="button" onClick={onBack} className="underline underline-offset-4 hover:text-foreground">
          {t.crisis.other}
        </button>
      </div>
    </section>
  );
}
