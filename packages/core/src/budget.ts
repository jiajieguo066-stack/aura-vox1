import { ASSUMED, BRIEF } from './spec.ts';

/** One-way mic-to-host latency of the 2.4 GHz link, in ms. */
export interface LinkConfig {
  /** Codec frame length. The first sample waits this long before anything is sent. */
  frameMs: number;
  /** Extra look-ahead the codec needs. */
  lookaheadMs: number;
  encodeMs: number;
  airMs: number;
  /** Retransmissions the jitter buffer must be deep enough to hide. */
  retries: number;
  retrySlotMs: number;
  decodeMs: number;
  usbMs: number;
}

export function linkLatencyMs(c: LinkConfig): number {
  return c.frameMs + c.lookaheadMs + c.encodeMs + c.airMs + c.retries * c.retrySlotMs + c.decodeMs + c.usbMs;
}

/** Engineering estimates for comparing options, to be replaced by bench measurements. */
export const LINK_PRESETS = {
  'LC3plus 5 ms': { frameMs: 5, lookaheadMs: 2.5, encodeMs: 1, airMs: 1, retries: 2, retrySlotMs: 2, decodeMs: 0.5, usbMs: 1 },
  'LC3 10 ms': { frameMs: 10, lookaheadMs: 2.5, encodeMs: 1.5, airMs: 1, retries: 2, retrySlotMs: 2, decodeMs: 0.5, usbMs: 1 },
  'Opus 20 ms': { frameMs: 20, lookaheadMs: 6.5, encodeMs: 2, airMs: 1.5, retries: 2, retrySlotMs: 2, decodeMs: 1, usbMs: 1 },
} as const satisfies Record<string, LinkConfig>;

export const fitsBudget = (c: LinkConfig, budgetMs: number = BRIEF.linkBudgetMs) => linkLatencyMs(c) < budgetMs;

/** Hours of audio that fit in flash. */
export function recordingHours(freeBytes: number, bitrateBps: number = ASSUMED.recordingBitrateBps): number {
  return (Math.max(0, freeBytes) * 8) / bitrateBps / 3600;
}

/** Minutes to move recordings off the headset at a sustained application throughput. */
export function syncMinutes(bytes: number, throughputBps: number): number {
  return (bytes * 8) / throughputBps / 60;
}
