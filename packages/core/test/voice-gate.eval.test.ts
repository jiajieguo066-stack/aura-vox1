import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MATCH_THRESHOLD, VoiceGate, VoiceSynth, type SynthVoice } from '../src/index.ts';

/**
 * Measures how weak the light speaker match is, so nobody mistakes it for a
 * lock. Fourteen synthetic speakers, each trying their own and everyone else's
 * template. Synthetic voices are easier than real ones: expect worse in the field.
 */
test('speaker match error rates on a synthetic population stay in the documented range', () => {
  let seed = 5;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const people: SynthVoice[] = Array.from({ length: 14 }, (_, i) => ({
    f0: i % 2 ? 95 + rnd() * 55 : 165 + rnd() * 80,
    tract: i % 2 ? 0.93 + rnd() * 0.12 : 1.08 + rnd() * 0.14,
    tilt: -8 - rnd() * 6,
  }));
  const templates = people.map((p, i) => {
    const g = new VoiceGate();
    const v = new VoiceSynth(p, 100 + i);
    g.beginEnrolment();
    for (let k = 0; k < 500; k++) {
      const f = v.frame(true);
      g.push(f.mic, f.vpu);
    }
    return g.finishEnrolment();
  });
  const own: number[] = [];
  const other: number[] = [];
  people.forEach((p, i) => {
    const v = new VoiceSynth(p, 1_000 + i);
    const frames = Array.from({ length: 140 }, () => v.frame(true));
    templates.forEach((t, j) => {
      const g = new VoiceGate();
      g.loadTemplate(t);
      let last: number | null = null;
      for (const f of frames) last = g.push(f.mic, f.vpu).similarity;
      (i === j ? own : other).push(last ?? -1);
    });
  });
  const rejected = own.filter((s) => s < MATCH_THRESHOLD).length / own.length;
  const accepted = other.filter((s) => s >= MATCH_THRESHOLD).length / other.length;
  console.log(`speaker match: false reject ${(rejected * 100).toFixed(1)}%, false accept ${(accepted * 100).toFixed(1)}%`);
  assert.ok(rejected <= 0.15, `false reject ${rejected}`);
  assert.ok(accepted <= 0.2, `false accept ${accepted}`);
});
