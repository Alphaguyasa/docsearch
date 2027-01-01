/** The morning stories for those who asked the bot for them, with Telegram and the database mocked. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { sendToSubscribers } from "../src/lib/channel";
import { db } from "../src/lib/db";

type Row = { chat_id: number; lang: string; journey_day: number | null; walk: string | null; last_day: number };

const NOW = new Date("2027-01-02T06:00:00Z");
let rows: Row[];
let sentTo: number[];
/** What Telegram answers for a chat; undefined is a delivered message. */
let refuse: (chat: number) => { status: number; body: unknown } | undefined;
const token = process.env.TELEGRAM_BOT_TOKEN;

/** The few calls sendToSubscribers makes on a table, over `rows`. */
function table(name: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let patch: Partial<Row> | null = null;
  let remove = false;
  const q = {
    select: () => q,
    maybeSingle: async () => ({ data: null, error: null }),
    update: (p: Partial<Row>) => ((patch = p), q),
    delete: () => ((remove = true), q),
    eq: (k: keyof Row, v: unknown) => (filters.push((r) => r[k] === v), q),
    in: (k: keyof Row, v: unknown[]) => (filters.push((r) => v.includes(r[k])), q),
    then: (done: (v: { data: null; error: null }) => void) => {
      if (name === "bot_subscribers") {
        const hit = rows.filter((r) => filters.every((f) => f(r)));
        if (patch) hit.forEach((r) => Object.assign(r, patch));
        if (remove) rows = rows.filter((r) => !hit.includes(r));
      }
      done({ data: null, error: null });
    },
  };
  return q;
}

beforeEach(() => {
  process.env.TELEGRAM_BOT_TOKEN = "test-token";
  rows = [];
  sentTo = [];
  refuse = () => undefined;
  mock.method(console, "error", () => {});
  mock.method(globalThis, "fetch", async (_url: unknown, init: { body: string }) => {
    const { chat_id } = JSON.parse(init.body) as { chat_id: number };
    const no = refuse(chat_id);
    if (no) return new Response(JSON.stringify(no.body), { status: no.status });
    sentTo.push(chat_id);
    return Response.json({ ok: true });
  });
  mock.method(db, "from", table as never);
  mock.method(db, "rpc", (async (_fn: string, { p_day, p_limit }: { p_day: number; p_limit: number }) => {
    const due = rows.filter((r) => r.last_day < p_day).slice(0, p_limit);
    due.forEach((r) => (r.last_day = p_day));
    return { data: due.map((r) => ({ ...r })), error: null };
  }) as never);
});

afterEach(() => {
  mock.restoreAll();
  if (token === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
  else process.env.TELEGRAM_BOT_TOKEN = token;
});

const person = (chat_id: number, more: Partial<Row> = {}): Row => ({
  chat_id,
  lang: "en",
  journey_day: null,
  walk: null,
  last_day: 0,
  ...more,
});

test("everyone gets one story, also past one batch", async () => {
  rows = Array.from({ length: 23 }, (_, i) => person(i + 1));
  assert.deepEqual(await sendToSubscribers(NOW), { sent: 23, gone: 0 });
  assert.deepEqual(await sendToSubscribers(NOW), { sent: 0, gone: 0 });
  assert.equal(new Set(sentTo).size, 23);
  assert.equal(sentTo.length, 23);
});

test("while Telegram is down nobody loses the day: a later call sends it", async () => {
  rows = [person(1), person(2, { journey_day: 4 }), ...Array.from({ length: 20 }, (_, i) => person(i + 10))];
  refuse = () => ({ status: 502, body: { ok: false, description: "Bad Gateway" } });
  assert.deepEqual(await sendToSubscribers(NOW), { sent: 0, gone: 0 });

  refuse = () => undefined;
  assert.deepEqual(await sendToSubscribers(NOW), { sent: 22, gone: 0 });
  assert.equal(rows.find((r) => r.chat_id === 2)?.journey_day, 5);
});

test("a chat that refuses for good is not tried again the same day", async () => {
  rows = [person(1), person(2), person(3)];
  refuse = (chat) =>
    chat === 1
      ? { status: 403, body: { ok: false, description: "Forbidden: bot was blocked by the user" } }
      : chat === 2
        ? { status: 400, body: { ok: false, description: "Bad Request: PEER_ID_INVALID" } }
        : undefined;
  assert.deepEqual(await sendToSubscribers(NOW), { sent: 1, gone: 1 });
  assert.deepEqual(rows.map((r) => r.chat_id), [2, 3]);
  assert.deepEqual(await sendToSubscribers(NOW), { sent: 0, gone: 0 });
});
