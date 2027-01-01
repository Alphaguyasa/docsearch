// Not Alone service worker. Keeps the pages someone has visited, the
// paintings and the fonts, so the site opens on a weak or lost connection —
// above all the Help page with its crisis numbers. Nothing a person types is
// cached: /api requests always go to the network.
const VERSION = "v2";
// The site itself writes into this cache too: see src/app/offline-pages.ts.
const PAGES = `pages-${VERSION}`;
const ASSETS = `assets-${VERSION}`;
const PRECACHE = ["/", "/help", "/people", "/return", "/journey"];

/** How long a page may take before the saved one is shown. */
const PATIENCE_MS = 4000;
/** And right after a link has already waited that long in vain. */
const IMPATIENCE_MS = 500;
let linkHungAt = 0;

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(PAGES)
      .then((c) => Promise.allSettled(PRECACHE.map((u) => c.add(u))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.endsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const after = (ms) => new Promise((done) => setTimeout(done, ms));
const savedPage = (path) => caches.open(PAGES).then((c) => c.match(path));

/**
 * Network first, so language and content stay fresh. A weak connection often
 * does not fail, it hangs: after PATIENCE_MS the saved page is shown instead,
 * and also when the site answers with a fault of its own. Whatever the network
 * brings later is saved for the next time.
 */
async function openPage(e, path) {
  const live = fetch(e.request).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      e.waitUntil(caches.open(PAGES).then((c) => c.put(path, copy)).catch(() => {}));
    }
    return res;
  });
  e.waitUntil(live.catch(() => {}));

  const saved = await savedPage(path);
  if (!saved) return live.catch(async () => (await savedPage("/help")) || Response.error());
  const justHung = Date.now() - linkHungAt < 10_000;
  return Promise.race([
    live.then((res) => (res.status >= 500 ? saved : res)).catch(() => saved),
    after(justHung ? IMPATIENCE_MS : PATIENCE_MS).then(() => saved),
  ]);
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  if (sameOrigin && url.pathname.startsWith("/api/")) return;

  if (req.mode === "navigate") {
    e.respondWith(openPage(e, url.pathname));
    return;
  }

  // A link inside the site asks for the page's data instead. While that hangs, the
  // tap seems to do nothing; given up in time, the site opens the page itself,
  // which comes by the way above.
  if (sameOrigin && url.searchParams.has("_rsc")) {
    e.respondWith(
      savedPage(url.pathname).then((saved) => {
        const live = fetch(req);
        if (!saved) return live;
        let settled = false;
        live.finally(() => (settled = true)).catch(() => {});
        const giveUp = after(PATIENCE_MS).then(() => {
          if (!settled) linkHungAt = Date.now();
          return Response.error();
        });
        return Promise.race([live, giveUp]);
      }),
    );
    return;
  }

  // Build files, paintings, icons and fonts never change under the same URL: cache first.
  const immutable =
    (sameOrigin && /^\/(_next\/static|art|icons)\//.test(url.pathname)) || url.hostname === "fonts.gstatic.com";
  if (immutable) {
    e.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(ASSETS).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
  }
});
