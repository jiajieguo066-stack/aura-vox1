import { ASSUMED } from './spec.ts';

export type Gesture = 'press' | 'single' | 'double' | 'long';

export interface GestureTiming {
  debounceMs: number;
  doublePressWindowMs: number;
  longPressMs: number;
}

/**
 * Turns key edges into gestures.
 *
 * `press` fires on the very first contact, before the detector can know whether
 * this is a single, double or long press. Safety code acts on `press`; waiting
 * for `double` would add the human inter-click gap (100-300 ms) to every stop.
 * `double` fires on the second contact, not on its release.
 */
export class GestureDetector {
  private readonly timing: GestureTiming;
  private isDown = false;
  private downAt = -Infinity;
  private edgeAt = -Infinity;
  /** Release time of a first press that may still become a double. */
  private pendingSince: number | null = null;
  private consumed = false;

  constructor(timing: GestureTiming = ASSUMED) {
    this.timing = timing;
  }

  edge(down: boolean, t: number): Gesture[] {
    const out = this.tick(t);
    if (down) {
      if (this.isDown) {
        if (t - this.downAt <= this.timing.debounceMs) return out;
        // A new press while we think the key is held means the release was lost.
        this.release(this.downAt);
        out.push(...this.tick(t));
      } else if (t - this.edgeAt < this.timing.debounceMs) {
        return out;
      }
      this.isDown = true;
      this.downAt = this.edgeAt = t;
      out.push('press');
      if (this.pendingSince !== null) {
        this.pendingSince = null;
        this.consumed = true;
        out.push('double');
      } else {
        this.consumed = false;
      }
      return out;
    }
    if (!this.isDown || t - this.downAt < this.timing.debounceMs) return out;
    this.release(t);
    return out;
  }

  /** Call regularly so single and long presses resolve without another edge. */
  tick(t: number): Gesture[] {
    if (this.isDown && !this.consumed && t - this.downAt >= this.timing.longPressMs) {
      this.consumed = true;
      return ['long'];
    }
    if (this.pendingSince !== null && t - this.pendingSince > this.timing.doublePressWindowMs) {
      this.pendingSince = null;
      return ['single'];
    }
    return [];
  }

  /** Forget any half-finished gesture, e.g. when the link drops mid-press. */
  reset(): void {
    this.isDown = false;
    this.pendingSince = null;
    this.consumed = false;
  }

  private release(t: number): void {
    this.isDown = false;
    this.edgeAt = t;
    if (!this.consumed) this.pendingSince = t;
    this.consumed = false;
  }
}
