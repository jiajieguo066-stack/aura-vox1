const WRAP = 2 ** 32;
const WINDOW_MS = 2_000;

/**
 * Maps host time onto the headset's clock.
 *
 * The least-delayed frame gives the best estimate, but only a recent one does:
 * a 50 ppm crystal error adds up to 180 ms in an hour, which would shrink the
 * double-press window until a stop is read as a single press. So the minimum is
 * taken over a sliding window of two to four seconds.
 */
export class DeviceClock {
  private last: number | null = null;
  private wraps = 0;
  private current = Infinity;
  private previous = Infinity;
  private windowStart = 0;

  /** Record a frame's 32-bit timestamp; returns it unwrapped. */
  sample(raw: number, hostNow: number): number {
    if (this.last !== null && raw < this.last - WRAP / 2) this.wraps++;
    this.last = raw;
    const t = raw + this.wraps * WRAP;
    if (hostNow - this.windowStart >= WINDOW_MS) {
      this.previous = this.current;
      this.current = Infinity;
      this.windowStart = hostNow;
    }
    this.current = Math.min(this.current, hostNow - t);
    return t;
  }

  /** Headset time at `hostNow`, or null before the first frame. */
  at(hostNow: number): number | null {
    const offset = Math.min(this.current, this.previous);
    return offset === Infinity ? null : hostNow - offset;
  }

  reset(): void {
    this.last = null;
    this.wraps = 0;
    this.current = this.previous = Infinity;
    this.windowStart = 0;
  }
}
