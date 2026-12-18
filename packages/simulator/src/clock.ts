import type { Clock } from '@depix-kit/sdk';

/**
 * Real clock that can run faster (`scale`) and jump forward (`advance`).
 * Used by the dev server so a demo does not wait 24 hours for a retry window.
 */
export class SimClock implements Clock {
  #base = Date.now();
  #offset = 0;
  readonly scale: number;
  constructor(scale = 1) {
    this.scale = scale;
  }
  now(): number {
    return this.#base + (Date.now() - this.#base) * this.scale + this.#offset;
  }
  advance(ms: number): void {
    this.#offset += ms;
  }
  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const t = setTimeout(resolve, ms / this.scale);
      signal?.addEventListener('abort', () => {
        clearTimeout(t);
        reject(signal.reason);
      });
    });
  }
}

/** Anything that can move time forward (SimClock, the SDK's FakeClock). */
export type AdvanceableClock = Clock & { advance(ms: number): void };

/** Wraps a clock with a movable offset. Used to write the demo history in the past. */
export class ShiftedClock implements AdvanceableClock {
  shift = 0;
  constructor(private readonly inner: AdvanceableClock) {}
  now(): number {
    return this.inner.now() + this.shift;
  }
  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return this.inner.sleep(ms, signal);
  }
  advance(ms: number): void {
    this.inner.advance(ms);
  }
}
