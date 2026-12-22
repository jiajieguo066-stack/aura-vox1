/**
 * Product constants, each tagged with where it came from.
 *
 * `brief`      stated in the shared AURA VOX-1 design summary.
 * `assumption` chosen here because the summary does not say. Change these
 *              when the Rev 2.0 engineering document is available.
 */
export const BRIEF = {
  massGrams: 9.2,
  flashBytes: 256 * 1024 * 1024,
  linkBudgetMs: 18,
  linkSampleRateHz: 48_000,
} as const;

export const ASSUMED = {
  /** Rate used by the voice gate, ASR and stored recordings. */
  voiceSampleRateHz: 16_000,
  voiceFrameMs: 10,
  /** Ignore contact bounce shorter than this. */
  debounceMs: 12,
  /** Second press must start within this time of the first release. */
  doublePressWindowMs: 320,
  longPressMs: 900,
  /** After a kill, presses are ignored this long so panic-clicking cannot re-arm. */
  killLockoutMs: 1_200,
  heartbeatMs: 100,
  /** Silence on the link longer than this freezes the agent. */
  linkLossMs: 500,
  /** The device repeats each key frame, because a lost press is a safety fault. */
  keyRepeats: 3,
  recordingBitrateBps: 24_000,
} as const;

export const MODES = ['wear', 'record', 'command'] as const;
export type Mode = (typeof MODES)[number];
