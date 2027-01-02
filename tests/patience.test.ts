/** Nothing may wait forever for a connection or a model that hangs, help least of all. */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";

import { ANSWER_WAIT_MS, DISTRESS_WAIT_MS, Patience, SCREEN_WAIT_MS, within } from "../src/lib/patience";
import { checkSafety } from "../src/lib/scripture/safety";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test";
process.env.VOYAGE_API_KEY ??= "test";
process.env.GENERATION_PROVIDER = "gemini";
process.env.GEMINI_API_KEY ??= "test";

const never = <T>() => new Promise<T>(() => {});
/** Lets everything that is ready run before the clock moves on. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

test("a sign of distress gets help although the classifier hangs", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const checked = checkSafety("I feel hopeless", () => within(SCREEN_WAIT_MS, never<string>()));
  await settle();
  mock.timers.tick(SCREEN_WAIT_MS);
  assert.deepEqual(await checked, { crisis: true, kind: "self_harm", via: "llm" });
});

test("the server has time to answer a message in distress before the page gives up", () => {
  assert.ok(SCREEN_WAIT_MS < DISTRESS_WAIT_MS && DISTRESS_WAIT_MS < ANSWER_WAIT_MS);
});

test("work that is done in time keeps its result, or its own error", async () => {
  assert.equal(await within(1000, Promise.resolve("NONE")), "NONE");
  await assert.rejects(within(1000, Promise.reject(new Error("429"))), /429/);
});

test("patience starts again with every sign of life, and ends", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const patience = new Patience();
  patience.wait(100);
  mock.timers.tick(90);
  patience.wait(100);
  mock.timers.tick(90);
  assert.equal(patience.signal.aborted, false);
  mock.timers.tick(10);
  assert.equal(patience.signal.aborted, true);

  const done = new Patience();
  done.wait(100);
  done.end();
  mock.timers.tick(1000);
  assert.equal(done.signal.aborted, false);
});

test("a model that hangs, or cannot be reached, is passed over for the next one", async () => {
  const { getLlm } = await import("../src/lib/llm");
  for (const fault of ["hangs", "refused"] as const) {
    mock.timers.enable({ apis: ["setTimeout"] });
    const asked: string[] = [];
    mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
      asked.push(url);
      if (asked.length > 1) {
        return Promise.resolve(Response.json({ candidates: [{ content: { parts: [{ text: "Peter" }] } }] }));
      }
      if (fault === "refused") return Promise.reject(new TypeError("fetch failed"));
      return new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    });
    const answer = getLlm().complete([{ role: "user", content: "Who wept?" }]);
    await settle();
    mock.timers.tick(30_000);
    assert.equal((await answer).text, "Peter", fault);
    assert.equal(asked.length, 2, fault);
    mock.timers.reset();
    mock.restoreAll();
  }
});
