import type { Clock } from './clock.js';

/**
 * Deterministic clock for tests. `sleep` resolves when `advance` moves time
 * past its deadline; with `autoAdvance` (default) sleeps resolve immediately
 * and move the clock forward.
 */
export class FakeClock implements Clock {
  #now: number;
  #timers: { at: number; resolve: () => void }[] = [];
  readonly autoAdvance: boolean;
  /** Total time slept, handy to assert on backoff. */
  slept: number[] = [];

  constructor(start = Date.UTC(2026, 0, 1), options: { autoAdvance?: boolean } = {}) {
    this.#now = start;
    this.autoAdvance = options.autoAdvance ?? true;
  }

  now(): number {
    return this.#now;
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    this.slept.push(ms);
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.autoAdvance) {
      this.#now += ms;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.#timers.push({ at: this.#now + ms, resolve }));
  }

  advance(ms: number): void {
    this.#now += ms;
    const due = this.#timers.filter((t) => t.at <= this.#now);
    this.#timers = this.#timers.filter((t) => t.at > this.#now);
    for (const t of due) t.resolve();
  }
}
