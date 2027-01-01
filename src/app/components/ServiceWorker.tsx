"use client";

import { useEffect } from "react";

import { useT } from "../i18n/client";
import { keepInLanguage } from "../offline-pages";

/**
 * Registers the offline worker in production, once the page has finished loading,
 * and keeps the pages it saves in the language the reader has chosen.
 */
export function ServiceWorker() {
  const { lang } = useT();
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    const register = () => navigator.serviceWorker.register("/sw.js").catch(() => {});
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
  }, []);
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("caches" in window)) return;
    void keepInLanguage(window.caches, lang).catch(() => {});
  }, [lang]);
  return null;
}
