/** Thrown by `send` once the reader has closed the page: there is nobody left to write for. */
export class ReaderGone extends Error {
  constructor() {
    super("the reader has gone");
  }
}

/**
 * A response body written line by line. `write` may run for a minute while a story
 * is told, and a reader who leaves in between is not a failure: writing into the
 * closed stream threw an ordinary error, which was logged and counted as one.
 */
export function lineStream(
  write: (send: (line: string) => void) => Promise<void>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let gone = false;
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        await write((line) => {
          if (gone) throw new ReaderGone();
          controller.enqueue(encoder.encode(line));
        });
      } catch (err) {
        if (!(err instanceof ReaderGone)) throw err;
      }
      if (!gone) controller.close();
    },
    cancel() {
      gone = true;
    },
  });
}
