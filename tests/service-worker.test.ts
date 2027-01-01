/** public/sw.js, run with a small stand-in for the browser's worker world. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

import { keepInLanguage, PAGES_CACHE, SAVED_PAGES } from "../src/app/offline-pages";

const source = readFileSync("public/sw.js", "utf8");
const SITE = "https://site.test";

class FakeCache {
  kept = new Map<string, string>();
  constructor(private readonly load: (path: string) => string = () => "") {}
  async match(key: string) {
    const body = this.kept.get(key);
    return body === undefined ? undefined : new Response(body);
  }
  async put(key: string, res: Response) {
    this.kept.set(key, await res.text());
  }
  async add(path: string) {
    this.kept.set(path, this.load(path));
  }
}

/** The worker with `saved` pages, a network, and a clock that only counts to `patience`. */
function worker(saved: Record<string, string>, network: () => Promise<Response>) {
  const pages = new FakeCache();
  for (const [path, body] of Object.entries(saved)) pages.kept.set(path, body);
  const listeners: Record<string, (e: unknown) => void> = {};
  const waited: number[] = [];
  vm.runInNewContext(source, {
    self: { addEventListener: (type: string, f: (e: unknown) => void) => (listeners[type] = f), location: { origin: SITE } },
    caches: { open: async () => pages, match: async (key: string) => pages.match(key) },
    fetch: network,
    setTimeout: (f: () => void, ms: number) => {
      waited.push(ms);
      setTimeout(f, 10);
    },
    Response,
    URL,
    Promise,
  });
  const ask = async (path: string, mode = "navigate") => {
    let answer: Promise<Response> | undefined;
    const work: Promise<unknown>[] = [];
    listeners.fetch({
      request: { method: "GET", url: SITE + path, mode },
      respondWith: (r: Promise<Response>) => (answer = r),
      waitUntil: (p: Promise<unknown>) => work.push(p),
    });
    const res = await answer;
    return { res, body: res && res.type !== "error" ? await res.text() : null, settle: () => Promise.all(work) };
  };
  return { pages, waited, ask };
}

const hanging = () => new Promise<Response>(() => {});
const html = (body: string, status = 200) => async () => new Response(body, { status });

test("a working connection shows the live page and saves it", async () => {
  const w = worker({ "/help": "old" }, html("new"));
  const { body, settle } = await w.ask("/help");
  await settle();
  assert.equal(body, "new");
  assert.equal(w.pages.kept.get("/help"), "new");
});

test("a connection that hangs shows the saved page after a few seconds", async () => {
  const w = worker({ "/help": "the numbers" }, hanging);
  assert.equal((await w.ask("/help")).body, "the numbers");
  assert.deepEqual(w.waited, [4000]);
});

test("without a connection, or when the site is down, the saved page shows at once", async () => {
  const offline = worker({ "/help": "the numbers" }, () => Promise.reject(new TypeError("offline")));
  assert.equal((await offline.ask("/help")).body, "the numbers");
  const down = worker({ "/help": "the numbers" }, html("Bad gateway", 502));
  assert.equal((await down.ask("/help")).body, "the numbers");
  assert.equal(down.pages.kept.get("/help"), "the numbers");
});

test("a page never saved waits for the network, and falls back to Help without one", async () => {
  const slow = worker({ "/help": "the numbers" }, () => new Promise((r) => setTimeout(() => r(new Response("david")), 40)));
  assert.equal((await slow.ask("/people/david")).body, "david");
  const offline = worker({ "/help": "the numbers" }, () => Promise.reject(new TypeError("offline")));
  assert.equal((await offline.ask("/people/david")).body, "the numbers");
});

test("a link that hangs is given up when its page is saved, so the site opens the page", async () => {
  const w = worker({ "/help": "the numbers" }, hanging);
  assert.equal((await w.ask("/help?_rsc=1abc", "cors")).res?.type, "error");
  assert.equal((await w.ask("/help")).body, "the numbers");
  assert.deepEqual(w.waited, [4000, 500], "the page does not wait as long again");
});

test("an answered link does not make the next page impatient", async () => {
  const w = worker({ "/help": "the numbers" }, html("live"));
  assert.equal((await w.ask("/help?_rsc=1abc", "cors")).body, "live");
  await new Promise((r) => setTimeout(r, 30));
  await w.ask("/help");
  assert.deepEqual(w.waited, [4000, 4000]);
});

test("what a person types never goes through the worker", async () => {
  const w = worker({}, html("x"));
  assert.equal((await w.ask("/api/search", "cors")).res, undefined);
});

test("the site and the worker agree on the cache and its pages", () => {
  const version = /const VERSION = "(.+)"/.exec(source)?.[1];
  assert.equal(PAGES_CACHE, `pages-${version}`);
  const list = /const PRECACHE = (\[.+\]);/.exec(source)?.[1];
  assert.deepEqual(JSON.parse(list!), [...SAVED_PAGES]);
});

test("saved pages follow the language the reader chose", async () => {
  const cache = new FakeCache((path) => `<html lang="am">${path}`);
  const caches = { open: async () => cache } as unknown as CacheStorage;
  assert.equal(await keepInLanguage(caches, "am"), false, "nothing saved yet: the worker does that");

  cache.kept.set("/help", '<!DOCTYPE html><html lang="en" class="x">');
  assert.equal(await keepInLanguage(caches, "en"), false);
  assert.equal(await keepInLanguage(caches, "am"), true);
  assert.deepEqual([...cache.kept.keys()].sort(), [...SAVED_PAGES].sort());
  assert.equal(cache.kept.get("/help"), '<html lang="am">/help');
  assert.equal(await keepInLanguage(caches, "am"), false);
});
