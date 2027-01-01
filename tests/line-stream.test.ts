import assert from "node:assert/strict";
import { test } from "node:test";

import { lineStream, ReaderGone } from "../src/lib/line-stream";

test("lineStream sends every line and closes", async () => {
  const body = lineStream(async (send) => {
    send("a\n");
    await Promise.resolve();
    send("b\n");
  });
  assert.equal(await new Response(body).text(), "a\nb\n");
});

test("a reader who leaves stops the writing without an error", async () => {
  const seen: unknown[] = [];
  let leave!: () => void;
  const left = new Promise<void>((r) => (leave = r));
  let finished!: () => void;
  const end = new Promise<void>((r) => (finished = r));
  const body = lineStream(async (send) => {
    try {
      send("a\n");
      await left;
      send("b\n");
    } catch (err) {
      seen.push(err);
      throw err;
    } finally {
      finished();
    }
  });
  const reader = body.getReader();
  await reader.read();
  await reader.cancel();
  leave();
  await end;
  assert.equal(seen.length, 1);
  assert.ok(seen[0] instanceof ReaderGone);
});

test("a real failure still reaches the reader", async () => {
  const body = lineStream(async () => {
    throw new Error("boom");
  });
  await assert.rejects(new Response(body).text(), /boom/);
});
