/**
 * Limits for waiting. A weak connection, or a model service in trouble, often does not
 * fail, it hangs, and nothing that waits for it ever goes on by itself.
 *
 * No imports: the page and the server both use it.
 */

/** For the page: no answer at all after this long counts as no connection. */
export const ANSWER_WAIT_MS = 45_000;
/** The same for a message with a sign of distress. Longer than SCREEN_WAIT_MS, so the server answers first. */
export const DISTRESS_WAIT_MS = 12_000;
/** For the server: how long the light model may take to read a message. */
export const SCREEN_WAIT_MS = 8_000;

/** `work`, or an error once `ms` have passed. The work itself goes on unheard. */
export async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Aborts `signal` when nothing has been heard for as long as the last `wait` allowed. */
export class Patience {
  private readonly controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Starts counting, or starts again. */
  wait(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.controller.abort(), ms);
  }

  /** What was waited for has come, or has failed. */
  end(): void {
    clearTimeout(this.timer);
  }
}
