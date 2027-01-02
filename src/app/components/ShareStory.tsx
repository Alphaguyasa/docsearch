"use client";

import { useState } from "react";

import { useT } from "../i18n/client";

const PICTURE_WAIT_MS = 10_000;

/** The reader closed the share sheet; every other failure deserves a fallback. */
const dismissed = (err: unknown) => err instanceof DOMException && err.name === "AbortError";

/**
 * Share a person's page where people in Ethiopia actually talk: Telegram
 * first, then WhatsApp, then a plain link. On phones with a share sheet the
 * link button opens it instead.
 */
export function ShareStory({ url, name, imageUrl }: { url: string; name: string; imageUrl?: string }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const text = t.person.shareText(name);
  const enc = encodeURIComponent;

  async function copy() {
    try {
      if (navigator.share) {
        try {
          await navigator.share({ title: name, text, url });
          return;
        } catch (err) {
          if (dismissed(err)) return;
          // The phone refused to open the sheet: copy the link instead.
        }
      }
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* no clipboard either */
    }
  }

  // A tall picture for a WhatsApp or Telegram status: straight into the phone's
  // share sheet where it takes files, otherwise a plain download.
  async function shareImage(e: React.MouseEvent<HTMLAnchorElement>) {
    if (!imageUrl || !navigator.canShare) return;
    e.preventDefault();
    let href = imageUrl;
    try {
      // Given up in time: on a connection that hangs the tap did nothing at all, while
      // the browser's own download below at least shows that it is trying.
      const blob = await (await fetch(imageUrl, { signal: AbortSignal.timeout(PICTURE_WAIT_MS) })).blob();
      const file = new File([blob], `${name}.png`, { type: "image/png" });
      href = URL.createObjectURL(file);
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], text: `${text} ${url}` });
        return;
      }
    } catch (err) {
      if (dismissed(err)) return;
      // A browser opens its sheet only within a few seconds of the tap. On a
      // slow connection the picture took longer, and nothing happened at all.
    } finally {
      if (href !== imageUrl) setTimeout(() => URL.revokeObjectURL(href), 60_000);
    }
    const a = document.createElement("a");
    a.href = href;
    a.download = `${name}.png`;
    a.click();
  }

  const pill =
    "inline-flex min-h-11 items-center gap-2 rounded-full border border-border px-5 py-2 text-sm transition-colors duration-300 hover:border-gold/60 hover:text-foreground";

  return (
    <div>
      <p className="font-caps text-[12px] font-semibold tracking-[0.2em] text-gold">{t.person.share}</p>
      <div className="mt-4 flex flex-wrap gap-3 text-muted">
        <a
          className={pill}
          href={`https://t.me/share/url?url=${enc(url)}&text=${enc(text)}`}
          target="_blank"
          rel="noreferrer"
        >
          Telegram
        </a>
        <a className={pill} href={`https://wa.me/?text=${enc(`${text} ${url}`)}`} target="_blank" rel="noreferrer">
          WhatsApp
        </a>
        <button type="button" className={pill} onClick={copy} aria-live="polite">
          {copied ? t.person.copied : t.person.copy}
        </button>
        {imageUrl && (
          <a className={pill} href={imageUrl} download onClick={shareImage}>
            {t.person.statusImage}
          </a>
        )}
      </div>
    </div>
  );
}
