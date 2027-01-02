/**
 * POST /api/search — retrieve + cited answer generation over the corpus.
 *
 * Request:  { "question": string }   (non-empty, trimmed, ≤ 1000 chars)
 *
 * Failures BEFORE streaming return a real HTTP status with a readable JSON body
 * { "error": string }:
 *   - 400  invalid request body (missing/empty/too-long question)
 *   - 429  site-wide search limit reached (Voyage free tier); retry in a minute
 *   - 502  retrieval failed upstream (embedding / database / keyword search)
 *
 * On success the response is 200 with Content-Type application/x-ndjson: one
 * JSON object per line, each with a "type" field. The Phase 4 client can rely on
 * this exact contract:
 *
 *   {"type":"crisis","crisis":{...}}     INSTEAD of everything below when the
 *                                        safety gate trips; followed only by done
 *   {"type":"sources","chunks":[...],"figures":[...],"tags":[...]}
 *                                        exactly once, first line
 *   {"type":"delta","text":"..."}        zero or more, in order
 *   {"type":"done"}                      exactly once, last line — on success
 *   {"type":"error","message":"..."}     instead of "done", if generation fails
 *                                        after the stream has already started
 *
 * Each entry in "chunks" is:
 *   { n, id, title, filename, pageNumber, content,
 *     fusedScore, vectorScore, keywordScore }
 * where `n` is the 1-based citation number the answer's [n] markers refer to,
 * and the scores are the retrieval signals (fusedScore is the RRF rank; the
 * per-arm scores are null when that arm did not surface the chunk).
 *
 * Note: once the 200 stream has opened the status can no longer change, so a
 * mid-stream generation failure surfaces as a terminal {"type":"error"} line
 * rather than an HTTP error.
 */
import { after } from "next/server";
import { z } from "zod";

import { streamAnswer, type FigureHint } from "@/lib/answer";
import { bump, searchCounts } from "@/lib/counts";
import {
  cacheExample,
  exampleKey,
  getCachedExample,
  loadSharedExample,
  saveSharedExample,
} from "@/lib/example-cache";
import { lineStream, ReaderGone } from "@/lib/line-stream";
import { getLlm, lightModel } from "@/lib/llm";
import { SCREEN_WAIT_MS, within } from "@/lib/patience";
import { BODY_LIMITS, readJsonCapped } from "@/lib/read-body";
import type { RetrievedChunk } from "@/lib/retrieve";
import { retrieveForStruggle } from "@/lib/scripture/retrieve-struggle";
import { BUSY_MESSAGE, takeSearchSlot } from "@/lib/scripture/rate-limit";
import { checkSafety, crisisResponse } from "@/lib/scripture/safety";
import { filterFor, TRADITION_CHOICES } from "@/lib/scripture/tradition-choice";
import { parseRef } from "@/lib/scripture/usfm";
import {
  SEARCH_ERROR_MESSAGES,
  type FigureSummary,
  type SearchErrorCode,
  type SearchStreamMessage,
  type SourceChunk,
} from "@/lib/search-stream";

const requestSchema = z.object({
  /**
   * Optional church: only passages canonical / venerated there. Omitted (the
   * Telegram bot, scripts) means no filter.
   */
  tradition: z.enum(TRADITION_CHOICES).optional(),
  question: z
    .string()
    .trim()
    .min(1, "question must not be empty")
    .max(1000, "question must be at most 1000 characters"),
});

function errorResponse(message: string, status: number, code?: SearchErrorCode): Response {
  return new Response(JSON.stringify({ error: message, code }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Serialize one contract message as an NDJSON line (typed against the shared contract). */
function line(message: SearchStreamMessage): string {
  return JSON.stringify(message) + "\n";
}

/** The wire shape of a "sources" entry: the base contract plus retrieval scores. */
type WireSource = SourceChunk & {
  fusedScore: number;
  vectorScore: number | null;
  keywordScore: number | null;
};

function sourceLine(chunks: RetrievedChunk[], figures: FigureSummary[] = [], tags: string[] = []): string {
  const sources: WireSource[] = chunks.map((chunk, i) => ({
    n: i + 1,
    id: chunk.id,
    title: chunk.title,
    filename: chunk.filename,
    pageNumber: chunk.pageNumber,
    content: chunk.content,
    ref: chunk.ref,
    traditions: chunk.traditions,
    kind: chunk.ref && !parseRef(chunk.ref) ? "tradition" : "scripture",
    fusedScore: chunk.fusedScore,
    vectorScore: chunk.vectorScore,
    keywordScore: chunk.keywordScore,
  }));
  // Emitted directly (not via line()) because the enriched entry is a superset
  // of the base SearchStreamMessage "sources" shape.
  return JSON.stringify({ type: "sources", chunks: sources, figures, tags }) + "\n";
}

export async function POST(request: Request): Promise<Response> {
  // 1. Parse and validate the body — bad input is a 400, before anything else.
  //    The body is read with a cap first, so a huge body is a 413 without
  //    being buffered whole (lib/read-body.ts).
  const body = await readJsonCapped(request, BODY_LIMITS.search);
  if (!body.ok) {
    return body.reason === "too_large"
      ? errorResponse("Request body is too large.", 413)
      : errorResponse("Request body must be valid JSON.", 400);
  }

  const parsed = requestSchema.safeParse(body.value);
  if (!parsed.success) {
    return errorResponse(parsed.error.issues[0]?.message ?? "Invalid request.", 400);
  }
  const { question, tradition } = parsed.data;
  // Numbers only (see lib/counts.ts): which kind of answer, never the words.
  const via = request.headers.get("x-not-alone-client") === "telegram" ? "telegram" : "web";
  const count = (e: Omit<Parameters<typeof searchCounts>[0], "question" | "via">) =>
    after(() => bump(searchCounts({ question, via, ...e })));
  // Classification runs on the light model, saving the main one's quota for answers.
  // In good time or not at all: both callers know what to do without an answer, and a
  // person in distress must not wait for help behind a model that hangs.
  const classify = async (prompt: string) =>
    (await within(SCREEN_WAIT_MS, getLlm().complete([{ role: "user", content: prompt }], 20, lightModel()))).text;

  // 2. Safety gate FIRST: a person at risk, or describing harm done to them,
  //    gets help and resources — never a story about a sinner.
  const safety = await checkSafety(question, classify);
  if (safety.crisis && safety.kind) {
    count({ kind: "crisis", crisisKind: safety.kind });
    const body =
      line({ type: "crisis", crisis: crisisResponse(safety.kind) }) + line({ type: "done" });
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  // An example question answered recently is served from memory, or from the
  // table every instance shares after a cold start: no quota spent.
  const cacheKey = exampleKey(question, tradition);
  const cached = cacheKey ? (getCachedExample(cacheKey) ?? (await loadSharedExample(cacheKey))) : null;
  if (cached) {
    count({ kind: "cached" });
    return new Response(cached, {
      status: 200,
      headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" },
    });
  }

  // 3. Global rate limit — AFTER the safety gate, so a person in crisis is
  //    never told to wait.
  if (!(await takeSearchSlot())) {
    count({ kind: "busy" });
    return errorResponse(BUSY_MESSAGE, 429, "busy");
  }

  // 4. Retrieve BEFORE opening the stream, so an upstream failure can still
  //    return a proper status code and message.
  let chunks: RetrievedChunk[];
  let figures: FigureSummary[] = [];
  let tags: string[] = [];
  try {
    const result = await retrieveForStruggle(question, {
      filterTraditions: tradition ? filterFor(tradition) : undefined,
      llm: classify,
    });
    chunks = result.results;
    figures = result.figures;
    tags = result.tags;
  } catch (err) {
    console.error("search: retrieval failed:", errorMessage(err));
    return errorResponse(SEARCH_ERROR_MESSAGES.retrieval, 502, "retrieval");
  }
  count({ kind: "story", tags, figures });
  const hints: FigureHint[] = figures.map(({ name, summary, note }) => ({ name, summary, note }));

  // 5. Stream NDJSON: sources first, then answer deltas, then done (or error).
  const stream = lineStream(async (write) => {
    // Kept only for example questions, and only if the answer completes.
    const transcript: string[] = [];
    const send = (l: string) => {
      if (cacheKey) transcript.push(l);
      write(l);
    };
    try {
      send(sourceLine(chunks, figures, tags));

      for await (const text of streamAnswer(question, chunks, hints)) {
        send(line({ type: "delta", text }));
      }

      send(line({ type: "done" }));
      if (cacheKey) {
        const body = transcript.join("");
        cacheExample(cacheKey, body);
        // Awaited before the stream closes, so a serverless freeze cannot drop it.
        await saveSharedExample(cacheKey, body);
      }
    } catch (err) {
      if (err instanceof ReaderGone) throw err;
      void bump(["error"]);
      console.error("search: generation failed:", errorMessage(err));
      // The status is already committed (200); report the failure in-band as
      // the terminal line instead of a "done".
      write(line({ type: "error", message: SEARCH_ERROR_MESSAGES.generation, code: "generation" }));
    }
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store",
    },
  });
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
