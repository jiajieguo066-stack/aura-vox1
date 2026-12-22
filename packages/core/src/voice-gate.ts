import { ASSUMED } from './spec.ts';

/**
 * Decides whether the person wearing the headset is the one speaking.
 *
 * Two independent questions:
 *   1. Is the wearer's skull vibrating? The bone-conduction sensor (VPU) barely
 *      hears airborne sound, so mic energy without VPU energy is someone else.
 *   2. Is this the enrolled wearer? Compares pitch and long-term VPU spectrum
 *      with a template recorded at enrolment.
 *
 * Question 1 is physics and robust. Question 2 is weak: on the synthetic
 * population in `voice-gate.eval.test.ts` its equal error rate is about 10%.
 * It keeps a borrowed headset from casually issuing commands. It is not
 * authentication. Shipping a real voice lock means replacing `similarity` with
 * a trained speaker-embedding model evaluated on recordings of real people.
 */
export type GateDecision = 'silence' | 'pending' | 'wearer' | 'bystander' | 'stranger';

export interface GateResult {
  decision: GateDecision;
  /** Similarity to the enrolled voice, null before there is enough speech. */
  similarity: number | null;
  /** Mic level 0..1 for meters. */
  level: number;
}

const FFT = 512;
const BANDS = 22;
const LOW_HZ = 80;
const HIGH_HZ = 2_000;
const ACTIVE_DB = 10;
const MIN_DB = -55;
const HANG_FRAMES = 15;
const WINDOW_FRAMES = 100;
const EVIDENCE_FRAMES = 40;
/** Pitch needs a longer history than the spectrum: 40 ms holds three periods of a low voice. */
const HISTORY = 640;
const SPECTRUM = 400;
const PITCH_EVERY = 3;
/** Score lost per octave of pitch difference. */
const PITCH_WEIGHT = 1.2;
export const MATCH_THRESHOLD = 0.88;

interface VoiceFrame {
  bands: Float64Array;
  /** log2 Hz, null when unvoiced or not measured on this frame. */
  pitch: number | null;
}

interface VoiceTemplate {
  bands: Float64Array;
  pitch: number;
}

export class VoiceGate {
  private readonly rate = ASSUMED.voiceSampleRateHz;
  private template: VoiceTemplate | null = null;
  private enrolling: VoiceFrame[] | null = null;
  private readonly mic = new ActivityTracker();
  private readonly vpu = new ActivityTracker();
  private history = new Float64Array(HISTORY);
  private recent: VoiceFrame[] = [];
  private frameCount = 0;
  private quiet = 0;
  private readonly filters = bandFilters(this.rate);

  get enrolled(): boolean {
    return this.template !== null;
  }

  beginEnrolment(): void {
    this.enrolling = [];
  }

  /** Voiced milliseconds collected so far. */
  get enrolmentMs(): number {
    return (this.enrolling?.length ?? 0) * ASSUMED.voiceFrameMs;
  }

  finishEnrolment(): number[] {
    const frames = this.enrolling ?? [];
    this.enrolling = null;
    if (frames.length < 200) throw new Error('录入的有效语音不足 2 秒');
    const t = summarise(frames);
    if (!t) throw new Error('没有检测到稳定的嗓音，请用正常音量再说一遍');
    this.template = t;
    return [...t.bands, t.pitch];
  }

  loadTemplate(values: readonly number[] | null): void {
    if (values && values.length !== BANDS + 1) throw new Error('voice template has the wrong size');
    this.template = values ? { bands: Float64Array.from(values.slice(0, BANDS)), pitch: values[BANDS]! } : null;
  }

  /** Feed one 10 ms slice from each sensor. */
  push(mic: Int16Array, vpu: Int16Array): GateResult {
    const micDb = levelDb(mic);
    const level = Math.max(0, Math.min(1, (micDb + 60) / 50));
    const micOn = this.mic.push(micDb);
    const vpuOn = this.vpu.push(levelDb(vpu));

    const n = this.history.length;
    this.history.copyWithin(0, vpu.length);
    for (let i = 0; i < vpu.length; i++) this.history[n - vpu.length + i] = vpu[i]! / 32768;

    if (vpuOn.now) {
      const f = this.features();
      this.enrolling?.push(f);
      this.recent.push(f);
      if (this.recent.length > WINDOW_FRAMES) this.recent.shift();
    }
    if (!micOn.held && !vpuOn.held) {
      // A pause this long may mean the headset changed hands.
      if (++this.quiet > 100) this.recent = [];
      return { decision: 'silence', similarity: null, level };
    }
    this.quiet = 0;
    if (!vpuOn.held) return { decision: 'bystander', similarity: null, level };
    if (!this.template) return { decision: 'pending', similarity: null, level };
    if (this.recent.length < EVIDENCE_FRAMES) return { decision: 'pending', similarity: null, level };
    const heard = summarise(this.recent);
    if (!heard) return { decision: 'pending', similarity: null, level };
    const similarity = cosine(heard.bands, this.template.bands) - PITCH_WEIGHT * Math.abs(heard.pitch - this.template.pitch);
    return { decision: similarity >= MATCH_THRESHOLD ? 'wearer' : 'stranger', similarity, level };
  }

  /** Log band energies with the frame average removed, so loudness and fit do not matter. */
  private features(): VoiceFrame {
    const re = new Float64Array(FFT);
    const im = new Float64Array(FFT);
    const n = SPECTRUM;
    const from = HISTORY - n;
    for (let i = 0; i < n; i++) re[i] = this.history[from + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
    fft(re, im);
    const out = new Float64Array(BANDS);
    let sum = 0;
    this.filters.forEach((weights, b) => {
      let e = 1e-9;
      for (const [bin, w] of weights) e += w * (re[bin]! ** 2 + im[bin]! ** 2);
      out[b] = Math.log(e);
      sum += out[b]!;
    });
    for (let b = 0; b < BANDS; b++) out[b]! -= sum / BANDS;
    return { bands: out, pitch: this.frameCount++ % PITCH_EVERY === 0 ? pitchOf(this.history, this.rate) : null };
  }
}

/** Energy detector with a noise floor that falls fast and rises slowly. */
class ActivityTracker {
  private floor = -70;
  private hang = 0;
  push(db: number): { now: boolean; held: boolean } {
    const now = db > MIN_DB && db > this.floor + ACTIVE_DB;
    this.floor = db < this.floor ? db * 0.5 + this.floor * 0.5 : Math.min(this.floor + (now ? 0.002 : 0.05), -30);
    this.hang = now ? HANG_FRAMES : Math.max(0, this.hang - 1);
    return { now, held: this.hang > 0 };
  }
}

export function levelDb(pcm: Int16Array): number {
  let sum = 0;
  for (const s of pcm) sum += s * s;
  return 20 * Math.log10(Math.sqrt(sum / Math.max(1, pcm.length)) / 32768 + 1e-6);
}

function bandFilters(rate: number): [number, number][][] {
  const mel = (f: number) => 1127 * Math.log(1 + f / 700);
  const hz = (m: number) => 700 * (Math.exp(m / 1127) - 1);
  const lo = mel(LOW_HZ);
  const step = (mel(HIGH_HZ) - lo) / (BANDS + 1);
  return Array.from({ length: BANDS }, (_, b) => {
    const left = hz(lo + b * step);
    const mid = hz(lo + (b + 1) * step);
    const right = hz(lo + (b + 2) * step);
    const out: [number, number][] = [];
    for (let bin = 1; bin < FFT / 2; bin++) {
      const f = (bin * rate) / FFT;
      const w = f <= mid ? (f - left) / (mid - left) : (right - f) / (right - mid);
      if (w > 0) out.push([bin, w]);
    }
    // Narrow low bands can fall between bins; use the nearest one.
    return out.length ? out : [[Math.max(1, Math.round((mid * FFT) / rate)), 1]];
  });
}

/** Average spectrum and median pitch, or null without any voiced frame. */
function summarise(rows: readonly VoiceFrame[]): VoiceTemplate | null {
  const bands = new Float64Array(BANDS);
  const pitches: number[] = [];
  for (const r of rows) {
    for (let i = 0; i < BANDS; i++) bands[i]! += r.bands[i]! / rows.length;
    if (r.pitch !== null) pitches.push(r.pitch);
  }
  if (!pitches.length) return null;
  pitches.sort((a, b) => a - b);
  return { bands, pitch: pitches[pitches.length >> 1]! };
}

/** Autocorrelation pitch between 70 and 320 Hz, as log2 Hz. */
function pitchOf(x: Float64Array, rate: number): number | null {
  let best = 0;
  let bestLag = 0;
  for (let lag = Math.floor(rate / 320); lag <= rate / 70; lag++) {
    let xy = 0;
    let xx = 0;
    let yy = 0;
    for (let i = 0; i + lag < x.length; i++) {
      const a = x[i]!;
      const b = x[i + lag]!;
      xy += a * b;
      xx += a * a;
      yy += b * b;
    }
    const c = xy / Math.sqrt(xx * yy + 1e-12);
    // The margin keeps the search from jumping to a multiple of the period.
    if (c > best + 0.03) {
      best = c;
      bestLag = lag;
    }
  }
  return best > 0.5 ? Math.log2(rate / bestLag) : null;
}

function cosine(a: Float64Array, b: Float64Array): number {
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += a[i]! * b[i]!;
    aa += a[i]! ** 2;
    bb += b[i]! ** 2;
  }
  return ab / (Math.sqrt(aa * bb) || 1);
}

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a]! += tr;
        im[a]! += ti;
        [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
      }
    }
  }
}
