import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSearchStream, type SearchStreamMessage } from "../src/lib/search-stream";

function streamFrom(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<SearchStreamMessage[]> {
  const out: SearchStreamMessage[] = [];
  for await (const m of parseSearchStream(stream)) out.push(m);
  return out;
}

test("parses sources, deltas, and done in order", async () => {
  const lines = [
    JSON.stringify({ type: "sources", chunks: [{ n: 1 }] }) + "\n",
    JSON.stringify({ type: "delta", text: "Hello " }) + "\n",
    JSON.stringify({ type: "delta", text: "world [1]." }) + "\n",
    JSON.stringify({ type: "done" }) + "\n",
  ];
  const msgs = await collect(streamFrom(lines));
  assert.equal(msgs.length, 4);
  assert.equal(msgs[0].type, "sources");
  assert.equal(msgs[1].type, "delta");
  assert.equal(msgs[3].type, "done");
});

test("reassembles a line split across chunk boundaries", async () => {
  const msg = JSON.stringify({ type: "delta", text: "abc" });
  const half = Math.floor(msg.length / 2);
  const done = JSON.stringify({ type: "done" }) + "\n";
  const msgs = await collect(streamFrom([msg.slice(0, half), msg.slice(half) + "\n", done]));
  assert.equal(msgs.length, 2);
  assert.deepEqual(msgs[0], { type: "delta", text: "abc" });
});

test("yields sources before any delta when both arrive in one chunk", async () => {
  const blob =
    JSON.stringify({ type: "sources", chunks: [] }) +
    "\n" +
    JSON.stringify({ type: "delta", text: "x" }) +
    "\n";
  const msgs = await collect(streamFrom([blob]));
  assert.equal(msgs[0].type, "sources");
  assert.equal(msgs[1].type, "delta");
});

test("handles a final line with no trailing newline", async () => {
  const msgs = await collect(streamFrom([JSON.stringify({ type: "done" })]));
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].type, "done");
});

const types = async (...parts: string[]) => (await collect(streamFrom(parts))).map((m) => m.type);
const SOURCES = '{"type":"sources","chunks":[]}\n';
const DELTA = '{"type":"delta","text":"David"}\n';

test("an answer that stops halfway ends in an error, not in silence", async () => {
  assert.deepEqual(await types(SOURCES, DELTA), ["sources", "delta", "error"]);
  assert.deepEqual(await types(SOURCES, DELTA, '{"type":"del'), ["sources", "delta", "error"]);
  assert.deepEqual(await types(), ["error"]);
});

test("the server's own error is not followed by a second one", async () => {
  assert.deepEqual(await types(SOURCES, '{"type":"error","message":"x","code":"generation"}\n'), ["sources", "error"]);
});

test("help for a person in danger is never replaced by an error", async () => {
  const crisis = '{"type":"crisis","crisis":{"kind":"self_harm","message":"","steps":[],"resources":[]}}\n';
  assert.deepEqual(await types(crisis), ["crisis"]);
  assert.deepEqual(await types(crisis, '{"type":"do'), ["crisis"]);
});

test("a connection that breaks behind the last line takes nothing away", async () => {
  const enc = new TextEncoder();
  const breaksAfter = (...parts: string[]) => {
    const left = [...parts];
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = left.shift();
        if (next) controller.enqueue(enc.encode(next));
        else controller.error(new Error("connection lost"));
      },
    });
  };
  const crisis = '{"type":"crisis","crisis":{"kind":"self_harm","message":"","steps":[],"resources":[]}}\n';
  const all = async (stream: ReadableStream<Uint8Array>) => (await collect(stream)).map((m) => m.type);

  assert.deepEqual(await all(breaksAfter(crisis)), ["crisis"]);
  assert.deepEqual(await all(breaksAfter(SOURCES, DELTA, '{"type":"done"}\n')), ["sources", "delta", "done"]);
  await assert.rejects(all(breaksAfter(SOURCES, DELTA)), /connection lost/);
});
