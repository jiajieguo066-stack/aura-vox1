import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ChunkReceiver, concatBytes, crc32, decodeAudio, decodeKey, decodeStatus, DeviceClock, encodeAudio, encodeFrame, encodeKey, encodeStatus,
  fitsBudget, FrameDecoder, FrameType, GestureDetector, LINK_PRESETS, recordingHours, BRIEF, syncMinutes, type Gesture,
} from '../src/index.ts';

const frame = (seq: number, payload = Uint8Array.of(1, 2, 3)) => encodeFrame({ type: FrameType.key, seq, time: 7, payload });

test('frames survive arbitrary fragmentation', () => {
  const bytes = concatBytes([frame(1), frame(2), frame(3)]);
  const d = new FrameDecoder();
  const seqs: number[] = [];
  for (const b of bytes) for (const f of d.push(Uint8Array.of(b))) seqs.push(f.seq);
  assert.deepEqual(seqs, [1, 2, 3]);
  assert.equal(d.corrupt, 0);
});

test('a flipped bit drops one frame and the stream recovers', () => {
  const bad = frame(2);
  bad[12]! ^= 0x10;
  const d = new FrameDecoder();
  assert.deepEqual(d.push(concatBytes([frame(1), bad, frame(3)])).map((f) => f.seq), [1, 3]);
  assert.ok(d.corrupt >= 1);
});

test('a corrupted length cannot stall the decoder', () => {
  const bad = frame(1);
  bad[9] = 0xff;
  bad[10] = 0xff;
  const d = new FrameDecoder();
  assert.deepEqual(d.push(concatBytes([bad, frame(2)])).map((f) => f.seq), [2]);
});

test('payloads round-trip and short payloads are rejected', () => {
  assert.deepEqual(decodeKey(encodeKey({ down: true, count: 40_000 })), { down: true, count: 40_000 });
  const s = { battery: 71, mode: 'command' as const, docked: true, flashUsed: 200_000_000, pressCount: 65_535 };
  assert.deepEqual(decodeStatus(encodeStatus(s)), s);
  const a = { mic: Uint8Array.of(1, 2), vpu: Uint8Array.of(3, 4, 5, 6) };
  assert.deepEqual(decodeAudio(encodeAudio(a)), a);
  assert.equal(decodeKey(new Uint8Array(1)), null);
  assert.equal(decodeStatus(new Uint8Array(3)), null);
  assert.equal(decodeAudio(Uint8Array.of(9, 0, 1)), null);
});

const play = (edges: [boolean, number][], until: number) => {
  const g = new GestureDetector();
  const out: [Gesture, number][] = [];
  let i = 0;
  for (let t = 0; t <= until; t++) {
    while (i < edges.length && edges[i]![1] === t) for (const x of g.edge(edges[i++]![0], t)) out.push([x, t]);
    for (const x of g.tick(t)) out.push([x, t]);
  }
  return out;
};

test('gestures: press is immediate and double fires on the second contact', () => {
  assert.deepEqual(play([[true, 10], [false, 80], [true, 230], [false, 300]], 2_000), [['press', 10], ['press', 230], ['double', 230]]);
  assert.deepEqual(play([[true, 10], [false, 80]], 2_000), [['press', 10], ['single', 401]]);
  assert.deepEqual(play([[true, 10], [false, 1_500]], 3_000), [['press', 10], ['long', 910]]);
});

test('gestures: contact bounce is not a double press', () => {
  assert.deepEqual(play([[true, 10], [false, 12], [true, 14], [false, 90], [true, 93], [false, 95]], 2_000).map((x) => x[0]), ['press', 'single']);
});

test('gestures: a lost release still leaves the next press working', () => {
  assert.deepEqual(play([[true, 10], [true, 200], [false, 260]], 2_000).map((x) => x[0]), ['press', 'press', 'double']);
});

test('device clock follows drift and survives the 32-bit wrap', () => {
  const c = new DeviceClock();
  const start = 2 ** 32 - 60_000;
  let host = 0;
  for (; host < 3_600_000; host += 100) c.sample(Math.floor((start + host * (1 - 50e-6)) % 2 ** 32), host + (host % 700 === 0 ? 1 : 25));
  const expected = start + host * (1 - 50e-6);
  assert.ok(Math.abs(c.at(host)! - expected) < 5, `error ${c.at(host)! - expected}`);
});

test('offline sync resumes, ignores repeats and only commits verified files', () => {
  const file = Uint8Array.from({ length: 5_000 }, (_, i) => (i * 31) & 0xff);
  const got: Uint8Array[] = [];
  const rx = new ChunkReceiver((t) => got.push(t.bytes));
  const chunk = (offset: number, crc = crc32(file)) => ({ recordingId: 4, startedAt: 1, total: 5_000, crc, offset, data: file.slice(offset, offset + 2_000) });
  assert.equal(rx.push(chunk(0)).next, 2_000);
  assert.equal(rx.push(chunk(4_000)).next, 2_000, 'a gap is refused');
  assert.equal(rx.push(chunk(0)).next, 2_000, 'a repeat changes nothing');
  assert.equal(rx.push(chunk(2_000)).next, 4_000);
  assert.deepEqual(rx.push(chunk(4_000)), { recordingId: 4, next: 5_000, done: true });
  assert.deepEqual(got, [file]);
  assert.equal(rx.push(chunk(0)).done, true, 'already stored');
  assert.equal(got.length, 1);

  const strict = new ChunkReceiver(() => assert.fail('must not commit a corrupt file'));
  strict.push(chunk(0, 1));
  strict.push(chunk(2_000, 1));
  assert.deepEqual(strict.push(chunk(4_000, 1)), { recordingId: 4, next: 0, done: false });
});

test('design budgets: 18 ms rules out 20 ms codec frames; 256 MB holds about a day', () => {
  assert.equal(fitsBudget(LINK_PRESETS['LC3plus 5 ms']), true);
  assert.equal(fitsBudget(LINK_PRESETS['Opus 20 ms']), false);
  const hours = recordingHours(BRIEF.flashBytes);
  assert.ok(hours > 24 && hours < 25.5, `${hours} h`);
  assert.ok(syncMinutes(BRIEF.flashBytes, 1_000_000) > 30);
});
