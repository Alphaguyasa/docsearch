/**
 * Shared types and client-side parser for the /api/search NDJSON stream.
 *
 * This is the single source of truth for the wire contract documented in
 * src/app/api/search/route.ts — both the route (producer) and the browser
 * client (consumer) import these types so they cannot drift. Isomorphic and
 * dependency-free: safe to import from a client component (no server-only code).
 */

/** One numbered citation target. `n` is the number the answer's [n] refer to. */
export interface SourceChunk {
  n: number;
  id: string;
  title: string;
  filename: string;
  pageNumber: number | null;
  content: string;
  /** Scripture / tradition citation (scripture app). */
  ref?: string | null;
  traditions?: string[];
  kind?: "scripture" | "tradition";
}

/** A person whose story the answer is organised around. */
export interface FigureSummary {
  id: string;
  name: string;
  summary: string;
  note?: string;
  kind: "scripture" | "tradition";
}

/** Shown INSTEAD of sources + answer when the safety gate trips. */
export interface CrisisPayload {
  kind: "self_harm" | "abuse_victim" | "harm_to_others";
  message: string;
  steps: string[];
  resources: { name: string; detail: string; url?: string; phone?: string }[];
}

/**
 * Why a search failed, as a code the client turns into words in the reader's
 * language. The upstream detail ("Gemini request failed (…): 429") goes to the
 * server log, never to the reader.
 */
export const SEARCH_ERROR_CODES = ["busy", "retrieval", "generation"] as const;
export type SearchErrorCode = (typeof SEARCH_ERROR_CODES)[number];

export function isSearchErrorCode(value: unknown): value is SearchErrorCode {
  return (SEARCH_ERROR_CODES as readonly unknown[]).includes(value);
}

/**
 * English text sent alongside each code, for clients that show `message`
 * as-is (curl, older pages). The site and the bot use the code.
 */
export const SEARCH_ERROR_MESSAGES: Record<SearchErrorCode, string> = {
  busy: "Many people are reading right now. Please wait a minute and try again.",
  retrieval: "The stories could not be looked up just now. Please try again.",
  generation: "The story could not be finished just now. Please try again.",
};

/**
 * A line of the stream. The route guarantees ordering: exactly one `sources`
 * first, then zero or more `delta`, then exactly one terminal `done` — or an
 * `error` in its place if generation fails after the stream has opened.
 */
export type SearchStreamMessage =
  | { type: "crisis"; crisis: CrisisPayload }
  | { type: "sources"; chunks: SourceChunk[]; figures?: FigureSummary[]; tags?: string[] }
  | { type: "delta"; text: string }
  | { type: "done" }
  | { type: "error"; message: string; code?: SearchErrorCode };

/**
 * Parse an NDJSON response body into a sequence of typed messages, yielding
 * each line the moment it is fully received. Because `sources` is the first
 * line, a consumer that renders on each yielded message paints the citation
 * targets before any `delta` arrives.
 *
 * A stream that stops without its last line (the server's time limit, a lost
 * connection) ends in an `error` here. Otherwise the page would wait for the
 * rest forever, and the bot would send half a story as a whole one.
 *
 * Nothing is read after the last line. A crisis message is complete on its own, and
 * a connection that hangs or breaks behind it, or behind a finished story, used to
 * count as a failure: the error took the help card, or the story, off the screen.
 */
export async function* parseSearchStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<SearchStreamMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const read = (line: string) => JSON.parse(line) as SearchStreamMessage;
  const isLast = (message: SearchStreamMessage) => message.type !== "sources" && message.type !== "delta";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // Emit every complete line as soon as its newline arrives.
    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      const message = read(line);
      yield message;
      if (isLast(message)) return;
    }
  }

  // A final line without a trailing newline (shouldn't happen given the route
  // always terminates with "\n", but be forgiving).
  const rest = buffer.trim();
  let last: SearchStreamMessage | null = null;
  try {
    if (rest) last = read(rest);
  } catch {
    // Cut off in the middle of a line; what it said cannot be known.
  }
  if (last) yield last;
  if (!last || !isLast(last)) yield { type: "error", message: SEARCH_ERROR_MESSAGES.generation, code: "generation" };
}
