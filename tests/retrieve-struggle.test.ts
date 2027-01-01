import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";

import { toOrQuery, type RetrievedChunk } from "../src/lib/retrieve";
import type { Figure } from "../src/lib/scripture/figures";
import { figurePassages, memoizeSuccess, topUpWithSearch } from "../src/lib/scripture/retrieve-struggle";

afterEach(() => mock.restoreAll());

const chunk = (id: string): RetrievedChunk => ({
  id,
  documentId: "d",
  content: id,
  title: "t",
  filename: "f",
  pageNumber: null,
  ref: null,
  traditions: [],
  vectorScore: null,
  keywordScore: null,
  fusedScore: 0,
});

test("a failed search keeps the figure passages and marks the result degraded", async () => {
  mock.method(console, "error", () => {});
  const out = await topUpWithSearch([chunk("peter-1"), chunk("peter-2")], 10, async () => {
    throw new Error("Retrieval failed: both vector and keyword search errored.");
  });
  assert.deepEqual(out.results.map((r) => r.id), ["peter-1", "peter-2"]);
  assert.equal(out.degraded, true);
});

test("a failed search with no figure passages still fails", async () => {
  await assert.rejects(
    topUpWithSearch([], 10, async () => {
      throw new Error("down");
    }),
    /down/,
  );
});

test("search results top up the figure passages without duplicates, up to the limit", async () => {
  const out = await topUpWithSearch([chunk("a"), chunk("b")], 4, async () => ({
    results: [chunk("b"), chunk("c"), chunk("d"), chunk("e")],
    degraded: true,
  }));
  assert.deepEqual(out.results.map((r) => r.id), ["a", "b", "c", "d"]);
  assert.equal(out.degraded, true);
});

test("no search runs when the figure passages already fill the limit", async () => {
  let searched = false;
  const out = await topUpWithSearch([chunk("a"), chunk("b"), chunk("c")], 2, async () => {
    searched = true;
    return { results: [], degraded: false };
  });
  assert.equal(searched, false);
  assert.deepEqual(out.results.map((r) => r.id), ["a", "b"]);
});

test("a document lookup is cached only when it succeeds", async () => {
  let calls = 0;
  const lookup = memoizeSuccess(async (key: string) => {
    calls++;
    if (calls === 1) throw new Error("timeout");
    return key === "missing" ? null : `id-${key}`;
  });
  await assert.rejects(lookup("lausiac"), /timeout/);
  assert.equal(await lookup("lausiac"), "id-lausiac");
  assert.equal(await lookup("lausiac"), "id-lausiac");
  assert.equal(calls, 2);
  // A source that really is absent is remembered as absent.
  assert.equal(await lookup("missing"), null);
  assert.equal(await lookup("missing"), null);
  assert.equal(calls, 3);
});

const figure = (id: string, ...refs: string[]): Figure =>
  ({ id, name: id, passages: refs.map((ref) => ({ ref, sourceId: "web", role: "context" })) }) as unknown as Figure;

test("figures are looked up side by side, and their passages keep the order", async () => {
  let running = 0;
  let most = 0;
  const out = await figurePassages([figure("peter", "p1", "p2"), figure("david", "d1", "d2")], 2, async (p) => {
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, p.ref === "p1" ? 20 : 1));
    running--;
    return [p.ref];
  });
  assert.deepEqual(out.rows, ["p1", "p2", "d1", "d2"]);
  assert.equal(most, 2);
  assert.equal(out.failed, false);
});

test("a figure with enough passages asks for no more", async () => {
  const asked: string[] = [];
  const out = await figurePassages([figure("peter", "p1", "p2")], 2, async (p) => {
    asked.push(p.ref);
    return ["a", "b", "c"];
  });
  assert.deepEqual(asked, ["p1"]);
  assert.deepEqual(out.rows, ["a", "b"]);
});

test("one failed lookup costs that passage, and a figure left without text is not told", async () => {
  mock.method(console, "error", () => {});
  const out = await figurePassages(
    [figure("peter", "p1", "p2"), figure("david", "d1"), figure("jonah", "j1")],
    2,
    async (p) => {
      if (p.ref === "p1" || p.ref === "d1") throw new Error("JWT issued at future");
      return p.ref === "j1" ? [] : [p.ref]; // Jonah: nothing in this church's canon, not a failure
    },
  );
  assert.deepEqual(out.rows, ["p2"]);
  assert.deepEqual(out.figures.map((f) => f.id), ["peter", "jonah"]);
  assert.equal(out.failed, true);
});

test("quotes and dashes in a message are words to the keyword search, not operators", () => {
  assert.equal(toOrQuery("I hate my brother"), "I OR hate OR my OR brother");
  assert.equal(toOrQuery('I said "I hate you" to her'), "I OR said OR I OR hate OR you OR to OR her");
  assert.equal(toOrQuery("tired -angry - lost"), "tired OR angry OR lost");
  assert.equal(toOrQuery("two-faced"), "two-faced");
  assert.equal(toOrQuery('  "  -- '), "");
});
