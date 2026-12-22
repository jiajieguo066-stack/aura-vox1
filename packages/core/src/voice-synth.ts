import { ASSUMED } from './spec.ts';

/**
 * Source-filter speech-like signal for tests and the virtual headset.
 * It exercises the signal path; it does not stand in for recordings of people.
 */
export interface SynthVoice {
  f0: number;
  /** Vocal tract scale: above 1 means a shorter tract and higher formants. */
  tract: number;
  /** Spectral slope of the glottal source, dB per octave (negative). */
  tilt: number;
}

export const VOICES = {
  wearer: { f0: 118, tract: 1.0, tilt: -9 },
  colleague: { f0: 205, tract: 1.17, tilt: -13 },
} as const satisfies Record<string, SynthVoice>;

const VOWELS = [
  [730, 1090, 2440],
  [270, 2290, 3010],
  [300, 870, 2240],
  [530, 1840, 2480],
  [570, 840, 2410],
] as const;

export class VoiceSynth {
  private t = 0;
  private phase = 0;
  private vowel = 0;
  private seed: number;
  private lp1 = 0;
  private lp2 = 0;
  private readonly v: SynthVoice;

  constructor(voice: SynthVoice, seed = 1) {
    this.v = voice;
    this.seed = seed >>> 0 || 1;
  }

  /** One 10 ms slice. `contact` is false when this person is not wearing the headset. */
  frame(contact: boolean): { mic: Int16Array; vpu: Int16Array } {
    const rate = ASSUMED.voiceSampleRateHz;
    const n = (rate * ASSUMED.voiceFrameMs) / 1000;
    const mic = new Int16Array(n);
    const vpu = new Int16Array(n);
    if (this.t % 14 === 0) this.vowel = Math.floor(this.rand() * VOWELS.length);
    this.t++;
    const formants = VOWELS[this.vowel]!;
    const f0 = this.v.f0 * (1 + 0.06 * Math.sin(this.t / 23) + 0.02 * (this.rand() - 0.5));
    const partials: number[] = [];
    for (let h = 1; h * f0 < 3_800; h++) {
      const f = h * f0;
      let gain = 0.02;
      for (const [i, c] of formants.entries()) {
        const d = (f - c * this.v.tract) / (90 + 40 * i);
        gain += 1 / (1 + d * d) / (i + 1);
      }
      partials.push(gain * 10 ** ((this.v.tilt * Math.log2(h)) / 20));
    }
    for (let i = 0; i < n; i++) {
      this.phase += (2 * Math.PI * f0) / rate;
      let s = 0;
      for (let h = 0; h < partials.length; h++) s += partials[h]! * Math.sin((h + 1) * this.phase);
      const noise = this.rand() - 0.5;
      mic[i] = clamp(s * 5_000 + noise * 60);
      // Bone conduction: a steep low-pass around 1 kHz.
      this.lp1 += 0.33 * (s - this.lp1);
      this.lp2 += 0.33 * (this.lp1 - this.lp2);
      vpu[i] = clamp((contact ? this.lp2 * 5_000 : s * 6) + noise * 12);
    }
    return { mic, vpu };
  }

  private rand(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 2 ** 32;
  }
}

export function silentFrame(): { mic: Int16Array; vpu: Int16Array } {
  const n = (ASSUMED.voiceSampleRateHz * ASSUMED.voiceFrameMs) / 1000;
  const mic = new Int16Array(n);
  const vpu = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    mic[i] = Math.round((Math.random() - 0.5) * 30);
    vpu[i] = Math.round((Math.random() - 0.5) * 8);
  }
  return { mic, vpu };
}

const clamp = (x: number) => Math.max(-32768, Math.min(32767, Math.round(x)));
