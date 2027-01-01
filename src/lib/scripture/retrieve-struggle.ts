/**
 * SERVER-ONLY. Struggle-aware retrieval for the scripture app.
 *
 *   message -> sin tags -> matching figures -> their fall/restoration chunks
 *           -> topped up with ordinary hybrid search, deduplicated.
 *
 * Figure passages come first so the answer can tell a specific person's story;
 * hybrid results add anything else in the corpus that speaks to the message.
 */
import { db } from "../db";
import { getLlm, lightModel } from "../llm";
import { retrieve, type RetrieveResult, type RetrievedChunk } from "../retrieve";
import { canonByCode, type Tradition } from "./canon";
import { cleanPassage, orderedPassages, rankFigures, refsOverlap, type Figure } from "./figures";
import { mapStruggle, type TagLlm } from "./struggle";
import { parseRef } from "./usfm";

export interface StruggleRetrieveOptions {
  filterTraditions?: Tradition[];
  /** Total chunks returned. */
  limit?: number;
  /** Max figures whose stories are pulled in. */
  maxFigures?: number;
  /** Override the tag-classification LLM (tests / eval). */
  llm?: TagLlm;
}

export interface StruggleRetrieveResult {
  tags: string[];
  via: "synonyms" | "llm" | "none";
  figures: Pick<Figure, "id" | "name" | "summary" | "note" | "kind">[];
  results: RetrievedChunk[];
  degraded: boolean;
}

interface ChunkRow {
  id: string;
  document_id: string;
  content: string;
  page_number: number | null;
  ref: string | null;
  traditions: string[] | null;
  chunk_index: number;
}
const COLS = "id,document_id,content,page_number,ref,traditions,chunk_index";
const PER_PASSAGE = 3;

const defaultLlm: TagLlm = async (prompt) =>
  (await getLlm().complete([{ role: "user", content: prompt }], 60, lightModel())).text;

export async function retrieveForStruggle(
  message: string,
  opts: StruggleRetrieveOptions = {},
): Promise<StruggleRetrieveResult> {
  const limit = opts.limit ?? 10;
  const filter = opts.filterTraditions;
  const { tags, via } = await mapStruggle(message, opts.llm ?? defaultLlm);
  const ranked = rankFigures(tags, filter, opts.maxFigures ?? 3);

  // The search does not depend on the figures, so it runs beside their lookups
  // instead of after them. Twice the limit: enough to fill up after duplicates.
  const search = retrieve(message, { limit: limit * 2, filterTraditions: filter });
  search.catch(() => {}); // handled where it is awaited, in topUpWithSearch

  // Leave ~30% of the budget for search results; at least 2 chunks per figure.
  const perFigure = Math.max(2, Math.floor((limit * 0.7) / Math.max(1, ranked.length)));
  const found = await figurePassages(ranked, perFigure, (p) => passageChunks(p.ref, p.sourceId, filter, p.match));
  const figures = found.figures;

  const seen = new Set<string>();
  const fromFigures = found.rows.filter((r) => !seen.has(r.id) && seen.add(r.id));
  const meta = await documentMeta(fromFigures.map((r) => r.document_id));
  const results: RetrievedChunk[] = fromFigures.map((r, i) => ({
    id: r.id,
    documentId: r.document_id,
    content: r.content,
    title: meta.get(r.document_id)?.title ?? "(unknown)",
    filename: meta.get(r.document_id)?.filename ?? "(unknown)",
    pageNumber: r.page_number,
    ref: r.ref,
    traditions: r.traditions ?? [],
    vectorScore: null,
    keywordScore: null,
    fusedScore: 1 - i / 1000, // figure passages rank above search results
  }));

  const topped = await topUpWithSearch(results, limit, () => search);

  return {
    tags,
    via,
    figures: figures.map(({ id, name, summary, note, kind }) => ({ id, name, summary, note, kind })),
    results: topped.results,
    degraded: topped.degraded || found.failed,
  };
}

/**
 * Up to `perFigure` chunks for each figure: figures side by side, each one's
 * passages in reading order until it has enough.
 *
 * One failed lookup costs that passage, not the whole answer. A figure left
 * with nothing because of a failure is dropped: its story must not be told
 * without its text.
 */
export async function figurePassages<R>(
  figures: Figure[],
  perFigure: number,
  lookup: (passage: Figure["passages"][number]) => Promise<R[]>,
): Promise<{ figures: Figure[]; rows: R[]; failed: boolean }> {
  const found = await Promise.all(
    figures.map(async (figure) => {
      const rows: R[] = [];
      let failed = false;
      for (const p of orderedPassages(figure)) {
        if (rows.length >= perFigure) break;
        try {
          rows.push(...(await lookup(p)).slice(0, PER_PASSAGE));
        } catch (err) {
          failed = true;
          console.error(`struggle retrieval: ${figure.id} without one passage:`, err);
        }
      }
      return { figure, rows: rows.slice(0, perFigure), failed };
    }),
  );
  return {
    figures: found.filter((f) => f.rows.length > 0 || !f.failed).map((f) => f.figure),
    rows: found.flatMap((f) => f.rows),
    failed: found.some((f) => f.failed),
  };
}

/**
 * Fill the figure passages up to `limit` with search results, deduplicated.
 * When the search fails outright but figure passages were found, the story can
 * still be told from them: keep them and mark the result degraded, rather than
 * throwing them away for a 502.
 */
export async function topUpWithSearch(
  figureResults: RetrievedChunk[],
  limit: number,
  search: () => Promise<Pick<RetrieveResult, "results" | "degraded">>,
): Promise<{ results: RetrievedChunk[]; degraded: boolean }> {
  const results = [...figureResults];
  if (results.length >= limit) return { results: results.slice(0, limit), degraded: false };
  let found: Pick<RetrieveResult, "results" | "degraded">;
  try {
    found = await search();
  } catch (err) {
    if (!results.length) throw err;
    console.error("struggle retrieval: search failed, answering from figure passages", err);
    return { results, degraded: true };
  }
  const seen = new Set(results.map((r) => r.id));
  for (const r of found.results) {
    if (results.length >= limit) break;
    if (!seen.has(r.id)) {
      seen.add(r.id);
      results.push(r);
    }
  }
  return { results, degraded: found.degraded };
}

/** Chunks for one figure passage, respecting the tradition filter. */
async function passageChunks(
  ref: string,
  sourceId: string,
  filter?: Tradition[],
  match?: string,
): Promise<ChunkRow[]> {
  if (sourceId === "web") {
    const byName = new Map([...canonByCode().values()].map((b) => [b.name, b.code]));
    const parsed = parseRef(ref);
    const code = parsed ? byName.get(parsed.book) : byName.get(ref); // "Prayer of Manasseh" has no chapter
    if (!code) return [];
    let q = db.from("chunks").select(COLS).eq("book", code);
    if (parsed) q = q.gte("chapter_start", parsed.c1 - 1).lte("chapter_start", parsed.c2);
    if (filter?.length) q = q.overlaps("traditions", filter);
    const { data, error } = await q.order("chunk_index").limit(40).returns<ChunkRow[]>();
    if (error) throw new Error(`passage lookup failed (${ref}): ${error.message}`);
    return (data ?? []).filter((r) => !parsed || (r.ref !== null && refsOverlap(r.ref, ref)));
  }
  const docId = await documentIdFor(sourceId);
  if (!docId) return [];
  let q = db.from("chunks").select(COLS).eq("document_id", docId).ilike("ref", `${escapeLike(ref)}%`);
  // Broad sections (a whole Book, a whole month) are narrowed by a phrase in the text.
  if (match) q = q.ilike("content", `%${escapeLike(match)}%`);
  if (filter?.length) q = q.overlaps("traditions", filter);
  const { data, error } = await q.order("chunk_index").limit(PER_PASSAGE).returns<ChunkRow[]>();
  if (error) throw new Error(`passage lookup failed (${ref}): ${error.message}`);
  return data ?? [];
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Remember each key's answer for the life of the server, but only once the
 * lookup succeeds: a failed one (a timeout, a dropped connection) is tried
 * again on the next request instead of hiding a source until a cold start.
 */
export function memoizeSuccess<T>(lookup: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const cache = new Map<string, T>();
  return async (key) => {
    if (cache.has(key)) return cache.get(key)!;
    const value = await lookup(key);
    cache.set(key, value);
    return value;
  };
}

const documentIdFor = memoizeSuccess(async (sourceId: string): Promise<string | null> => {
  const { data, error } = await db.from("documents").select("id").eq("source_id", sourceId).maybeSingle<{ id: string }>();
  if (error) throw new Error(`document lookup failed (${sourceId}): ${error.message}`);
  return data?.id ?? null;
});

async function documentMeta(ids: string[]): Promise<Map<string, { title: string; filename: string }>> {
  const unique = [...new Set(ids)];
  const out = new Map<string, { title: string; filename: string }>();
  if (!unique.length) return out;
  const { data, error } = await db.from("documents").select("id,title,filename").in("id", unique)
    .returns<{ id: string; title: string; filename: string }[]>();
  if (error) throw new Error(`document metadata lookup failed: ${error.message}`);
  for (const d of data ?? []) out.set(d.id, d);
  return out;
}

/** One part of a person's story as the text tells it: the fall, the restoration, or context. */
export interface StoryPart {
  role: "fall" | "restoration" | "context";
  ref: string;
  passages: { id: string; ref: string; content: string }[];
}

/**
 * The texts behind one person, in reading order, for their own page. Straight
 * from the corpus — no model involved — so it works even when the answer
 * quota is spent. A chunk that serves two passages is shown once.
 */
export async function figureStory(f: Figure): Promise<StoryPart[]> {
  const seen = new Set<string>();
  const parts: StoryPart[] = [];
  for (const p of orderedPassages(f)) {
    const rows = (await passageChunks(p.ref, p.sourceId, undefined, p.match)).slice(0, PER_PASSAGE);
    const passages = rows
      .filter((r) => !seen.has(r.id) && seen.add(r.id))
      .map((r) => ({ id: r.id, ref: r.ref ?? p.ref, content: cleanPassage(r.content, r.ref) }));
    if (passages.length) parts.push({ role: p.role, ref: p.ref, passages });
  }
  return parts;
}
