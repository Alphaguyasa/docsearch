/** The pages public/sw.js saves when it is installed, and the cache it keeps them in. */
export const PAGES_CACHE = "pages-v2";
export const SAVED_PAGES = ["/", "/help", "/people", "/return", "/journey"] as const;

/**
 * Saves those pages again when the saved Help page is in another language.
 *
 * They were saved once, at the first visit. A reader who then chose Amharic and
 * later lost the connection got the crisis page in English. Nothing is done
 * before the worker has saved them the first time: it saves them in the language
 * chosen by then.
 */
export async function keepInLanguage(caches: Pick<CacheStorage, "open">, lang: string): Promise<boolean> {
  const cache = await caches.open(PAGES_CACHE);
  const help = await cache.match("/help");
  if (!help || (await help.text()).includes(`<html lang="${lang}"`)) return false;
  await Promise.allSettled(SAVED_PAGES.map((path) => cache.add(path)));
  return true;
}
