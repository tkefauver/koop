// Hybrid logical clock. Timestamps are strings that sort lexicographically in
// causal order: <millis base36, 10 chars>.<counter base36, 5 chars>.<node id>
// Ties between devices are broken deterministically by node id.

const MAX_DRIFT_MS = 24 * 60 * 60 * 1000;

export function encodeHlc(ms: number, counter: number, node: string): string {
  return `${ms.toString(36).padStart(10, '0')}.${counter.toString(36).padStart(5, '0')}.${node}`;
}

export function decodeHlc(h: string): { ms: number; counter: number; node: string } {
  const [a, b, ...rest] = h.split('.');
  return { ms: parseInt(a, 36) || 0, counter: parseInt(b, 36) || 0, node: rest.join('.') };
}

export class Clock {
  private last = 0;
  private counter = 0;
  constructor(public readonly node: string, private readonly nowFn: () => number = Date.now) {}

  now(): string {
    const t = this.nowFn();
    if (t > this.last) {
      this.last = t;
      this.counter = 0;
    } else {
      this.counter++;
    }
    return encodeHlc(this.last, this.counter, this.node);
  }

  /** Advance our clock past a remote timestamp so later local edits win. */
  observe(h: string) {
    const { ms, counter } = decodeHlc(h);
    if (ms > this.nowFn() + MAX_DRIFT_MS) return; // ignore wildly skewed clocks
    if (ms > this.last) {
      this.last = ms;
      this.counter = counter;
    } else if (ms === this.last && counter > this.counter) {
      this.counter = counter;
    }
  }
}
