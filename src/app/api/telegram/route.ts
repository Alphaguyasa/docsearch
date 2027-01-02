/**
 * POST /api/telegram — the Telegram bot's webhook.
 *
 * Telegram sends every message here. We answer 200 at once (so Telegram never
 * retries) and do the work after the response: the text is sent to
 * /api/search exactly as the website sends it — safety gate, rate limit and
 * example cache included — and the story comes back to the chat. Each chat
 * also has its own share of the searches (src/lib/chat-limit.ts). Only private
 * chats are answered; nothing written is stored (only /daily keeps the chat
 * number, until /stop).
 */
import { after } from "next/server";

import { DICTS } from "@/app/i18n/dict";
import { ChatLimiter } from "@/lib/chat-limit";
import { ensureDailyStory, sendJourneyDay, sendToday, sendWalkDay, subscribe, unsubscribe } from "@/lib/channel";
import { exampleKey } from "@/lib/example-cache";
import { feedbackSchema, recordFeedback } from "@/lib/feedback";
import { BODY_LIMITS, readJsonCapped } from "@/lib/read-body";
import { peopleFor } from "@/lib/scripture/people-for";
import { checkWithoutServer, crisisResources, crisisResponse } from "@/lib/scripture/safety";
import { DEFAULT_TRADITION, filterFor } from "@/lib/scripture/tradition-choice";
import { safeEqual } from "@/lib/safe-equal";
import { parseSearchStream } from "@/lib/search-stream";
import { parseUpdate, type Update } from "@/lib/telegram-update";
import {
  SITE_URL,
  TEXT,
  TelegramError,
  collectStream,
  crisisMessage,
  detectLang,
  fallbackMessage,
  inlinePeople,
  inlineResults,
  feedbackKeyboard,
  parseFeedbackData,
  sendHtml,
  storyMessages,
  tg,
  parseWalk,
  walkChoices,
  walkPeople,
  webhookSecret,
  type BotLang,
} from "@/lib/telegram";

export const maxDuration = 60;

/** Leaves ten of the sixty seconds for the fallback. */
const SEARCH_TIMEOUT_MS = 50_000;

/** Each chat's share of the site-wide search limit (src/lib/chat-limit.ts). */
const chatSearches = new ChatLimiter();

export async function POST(request: Request): Promise<Response> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return new Response("Bot not configured", { status: 503 });
  if (!safeEqual(request.headers.get("x-telegram-bot-api-secret-token") ?? "", webhookSecret(token))) {
    return new Response("Forbidden", { status: 403 });
  }

  // An oversized body is dropped like a malformed one: a 200 with no reply, so
  // Telegram does not retry it (lib/read-body.ts, lib/telegram-update.ts).
  const body = await readJsonCapped(request, BODY_LIMITS.telegram);
  const update = parseUpdate(body.ok ? body.value : null);
  const msg = update.message;
  if (msg && msg.chat.type === "private") {
    after(() => handle(token, msg).catch((err) => apologise(token, msg, err)));
  }
  // Backup for the morning channel post, in case the cron didn't fire.
  after(() => ensureDailyStory().catch(() => {}));
  const iq = update.inline_query;
  if (iq) after(() => answerInline(token, iq).catch((err) => console.error("telegram inline:", err)));
  const cb = update.callback_query;
  if (cb) after(() => handleFeedback(token, cb).catch((err) => console.error("telegram feedback:", err)));
  return new Response("ok");
}

/**
 * With the database away, /daily, /journey, a walk and /stop ended without a word, and
 * nobody can tell silence from "done". When Telegram itself refused, more of it is no help.
 */
async function apologise(token: string, msg: NonNullable<Update["message"]>, err: unknown): Promise<void> {
  console.error("telegram:", err);
  if (err instanceof TelegramError) return;
  const lang = botLang(msg);
  await sendHtml(token, msg.chat.id, TEXT[lang].failed).catch((e) => console.error("telegram:", e));
}

/** Deep links (t.me/U_not_the_only_bot?start=journey_am) arrive as "/start journey_am". */
const DEEP_LINK = /^\/start (journey|daily)(?:_(en|am))?$/;

/** Words sent under a photo or voice note are a message too, and may be a cry for help. */
const wordsOf = (msg: NonNullable<Update["message"]>) => (msg.text ?? msg.caption ?? "").trim();

function botLang(msg: NonNullable<Update["message"]>): BotLang {
  const text = wordsOf(msg);
  const walkLang = /^\/start walk_[a-z]+_(en|am)$/.exec(text)?.[1];
  const linked = (DEEP_LINK.exec(text)?.[2] ?? walkLang) as BotLang | undefined;
  return linked ?? detectLang(text, msg.from?.language_code);
}

async function handle(token: string, msg: NonNullable<Update["message"]>): Promise<void> {
  const chat_id = msg.chat.id;
  const text = wordsOf(msg);
  const deep = DEEP_LINK.exec(text);
  const lang = botLang(msg);
  const t = TEXT[lang];
  const send = (html: string) => sendHtml(token, chat_id, html);

  if (!text) return void (await send(t.textOnly));
  const walk = parseWalk(text);
  if (walk === null) return void (await send(walkChoices(lang)));
  if (walk) {
    const days = walkPeople(walk).length;
    await subscribe(chat_id, lang, new Date(), days > 1 ? 2 : null, days > 1 ? walk : null);
    await send(t.walkOn(DICTS[lang].groups[walk] ?? walk, days));
    return void (await sendWalkDay(token, chat_id, lang, walk, 1));
  }
  if (text.startsWith("/start") && !deep) return void (await send(t.welcome(msg.from?.first_name)));
  if (text.startsWith("/help")) {
    return void (await send(
      crisisMessage({ message: t.helpTitle, ...crisisResources(lang) }, lang),
    ));
  }
  if (text.startsWith("/today")) return void (await sendToday(token, chat_id, lang));
  if (text.startsWith("/daily") || deep?.[1] === "daily") {
    await subscribe(chat_id, lang);
    await send(t.dailyOn);
    return void (await sendToday(token, chat_id, lang));
  }
  if (text.startsWith("/journey") || deep?.[1] === "journey") {
    await subscribe(chat_id, lang, new Date(), 2);
    await send(t.journeyOn);
    return void (await sendJourneyDay(token, chat_id, lang, 1));
  }
  if (text.startsWith("/stop")) {
    await unsubscribe(chat_id);
    return void (await send(t.dailyOff));
  }
  if (text.length > 1000) {
    // Too long for the search, whose safety gate will then never see it. Someone in
    // danger often writes a lot, and must not be told to say it in fewer words.
    const kind = checkWithoutServer(text);
    return void (await send(kind ? crisisMessage(crisisResponse(kind, lang), lang) : t.tooLong));
  }

  // The bot has no church picker, so it reads the site's default view; sending it
  // explicitly keeps opt-in (Western-only) sources out of its stories.
  const tradition = DEFAULT_TRADITION;
  const matchPeople = () => peopleFor(text, filterFor(tradition));

  // No story could be written: still send the people who carried this, or — if the
  // server never answered, so its safety gate never ran — check for crisis first.
  const fallback = async (lead: "busy" | "slow" | null, people = matchPeople(), checked = false) => {
    const kind = checked ? undefined : checkWithoutServer(text);
    if (kind) return void (await send(crisisMessage(crisisResponse(kind, lang), lang)));
    const msg = fallbackMessage(people, lang, lead);
    await send(msg ?? (lead ? t[lead] : t.failed));
  };

  // This chat has used its share of the site's searches. The server's safety gate
  // will not see the message, so fallback checks it for crisis first. The fixed
  // examples are served from the cache without a slot, so they are not counted.
  if (!exampleKey(text, tradition) && !chatSearches.take(chat_id)) return fallback("slow");

  await tg(token, "sendChatAction", { chat_id, action: "typing" }).catch(() => {});
  let res: Response;
  try {
    res = await fetch(`${SITE_URL}/api/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-not-alone-client": "telegram" },
      body: JSON.stringify({ question: text, tradition }),
      // Also ends a story that stops halfway, while there is still time to answer
      // with the people who carried this; past maxDuration the chat gets nothing.
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
  } catch {
    return fallback(null);
  }
  // A 429 comes after the server's safety gate, so the message was already checked.
  if (res.status === 429) return fallback("busy", matchPeople(), true);
  if (!res.ok || !res.body) return fallback(null);

  const result = await collectStream(parseSearchStream(res.body)).catch(() => null);
  if (!result) return fallback(null);
  if (result.crisis) return void (await send(crisisMessage(crisisResponse(result.crisis.kind, lang), lang)));
  if (result.error || !result.answer.trim()) {
    return fallback(null, result.figures.length ? result.figures : matchPeople(), true);
  }
  const parts = storyMessages(result, lang);
  for (const [i, part] of parts.entries()) {
    if (i < parts.length - 1) await send(part);
    else await sendHtml(token, chat_id, part, { reply_markup: feedbackKeyboard(result, result.tags, lang) });
  }
}

/** "@U_not_the_only_bot anger" in any chat: story cards to send there. */
async function answerInline(token: string, iq: NonNullable<Update["inline_query"]>): Promise<void> {
  const lang = detectLang(iq.query, iq.from?.language_code);
  await tg(token, "answerInlineQuery", {
    inline_query_id: iq.id,
    results: inlineResults(inlinePeople(iq.query.slice(0, 100)), lang),
    cache_time: 300,
  });
}

/** A tap on "This helped" / "Not really": store it, thank them, remove the buttons. */
async function handleFeedback(token: string, cb: NonNullable<Update["callback_query"]>): Promise<void> {
  const fb = parseFeedbackData(cb.data ?? "");
  if (!fb) return void (await tg(token, "answerCallbackQuery", { callback_query_id: cb.id }));
  const parsed = feedbackSchema.safeParse(fb);
  if (parsed.success) await recordFeedback({ ...parsed.data, channel: "telegram" });
  await tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: TEXT[fb.lang].thanks });
  if (cb.message) {
    await tg(token, "editMessageReplyMarkup", {
      chat_id: cb.message.chat.id,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    }).catch(() => {});
  }
}
