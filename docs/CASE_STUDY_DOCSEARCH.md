# DocSearch: answers from your documents, with the page they came from

DocSearch is the first version of this repository, kept at the tag
[`v1-docsearch`](https://github.com/Alphaguyasa/docsearch/tree/v1-docsearch). You give it
PDFs and ask questions in plain language. Every factual claim in an answer carries a
number that opens the passage it came from, with the document and the page. When the
documents do not cover the question, it says so.

Everything below is from the code and the evaluation at that tag. The full argument, with
its doubts, is in
[the writeup](https://github.com/Alphaguyasa/docsearch/blob/v1-docsearch/docs/WRITEUP.md).

## The problem

A search box over documents finds pages. A chat model writes fluent answers. Neither is
enough when somebody will act on the answer: the first leaves them the reading, and the
second can make things up without a sign that it did. The useful system is the one that
answers, shows where it read it, and declines when it cannot.

## How it works

```
question ─┬─ meaning:  embedding ─ pgvector ─────────┐
          └─ wording:  Postgres full-text search ────┴─ fused by rank (RRF)
                                                            │ top 8 passages, numbered
                                                            ▼
                          the model answers from those passages only
                                                            │ streamed, sources first
                                                            ▼
                      answer with [1] [2], or "not covered by these documents"
```

- **Two searches, one database.** Vector similarity finds the same idea in other words;
  full-text search finds names and codes. Both run in Postgres and are combined with
  Reciprocal Rank Fusion, so there is no second search service to run.
- **Sources before words.** The numbered passages reach the browser before the answer
  starts, so each `[n]` can be opened while the rest is still being written.
- **It keeps working when a part is limited.** If the embedding service refuses a request,
  the search falls back to full-text alone instead of failing.
- **Documents by hand or in bulk.** Drag PDFs onto a page, or load a folder from the
  command line. Both use the same pipeline.

## Does it work? Measured, not guessed

The corpus was 90 research papers in 2,134 passages. The questions were written against
it, reviewed one by one, and 91 were kept. 17% of them have **no** answer in the
documents: that is what separates a system that finds answers from one that invents them.

On the 76 questions used for development:

| | Result |
|---|---|
| Questions with no answer in the documents, declined | 13 of 13 |
| Right passage among the first ten (recall@10) | 52.8% |
| Correct answers, by an automatic judge checked against hand labels | 52.4% |
| Answerable questions it declined | 24 of 63 |

These are not flattering numbers, and that is why they are useful. They say what kind of
system it is: **it answers when it finds the passage and declines when it does not.** On
this corpus, better answers would have to come from better finding.

13 more questions were kept aside and measured once, at the end. They agreed with the
result above, but they are too few to prove more than that nothing was badly wrong.

## What the measuring found

- **Three of four adjustments did nothing.** Searching eight times deeper cost 300 ms and
  found nothing more. Combining both searches was no better than meaning alone on these
  papers. Without measurement each of them would have looked like an improvement.
- **The real weakness was wording.** Of six questions it got right, four were lost when
  the same question was asked in other words. No setting fixes that.
- **The tests were wrong before the system was.** Four of fifteen "unanswerable" questions
  turned out to be answerable, and the system had been marked down for being right. The
  labelling tool had shown the reviewer a quarter of the evidence.
- **Only one of four automatic judges could be trusted.** It agreed with hand labels well
  beyond chance (kappa 0.80 and 0.89 on two samples). The other three are reported as
  unproven.
- **Nothing was changed on the strength of a number that could not carry it.** One setting
  found more passages, but nobody had shown that it improved the answers, so it stayed out.

## Its limits

One user, no accounts. No reading of scanned pages. Fixed-size passages, and no second
ranking step. Declining is an instruction to the model, checked by tests, not a
guarantee.

## What carried over

[Not Alone](NOT_ALONE.md), the app in this repository today, is built on the same idea:
answers only from passages it found, a citation on every claim, and a plain refusal when
the sources do not cover the question. A project of your own starts the same way: with
your documents, and with a list of questions you already know the answers to.
