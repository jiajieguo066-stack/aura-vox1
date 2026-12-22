import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bytesToPcm, findDue, labelSpeakers, LocalAnalyzer, MemoryStore, parseTranscript, silentFrame, VoiceGate, VoiceSynth, VOICES,
  type GateDecision, type SynthVoice,
} from '../src/index.ts';
import { enrolledTemplate, rig, settle, voicePcm } from './helpers.ts';

const template = enrolledTemplate();

function decide(voice: SynthVoice | null, contact: boolean, seed = 99): Map<GateDecision, number> {
  const gate = new VoiceGate();
  gate.loadTemplate(JSON.parse(template) as number[]);
  const count = new Map<GateDecision, number>();
  const v = voice && new VoiceSynth(voice, seed);
  for (let i = 0; i < 300; i++) {
    const f = v ? v.frame(contact) : silentFrame();
    const { decision } = gate.push(f.mic, f.vpu);
    if (i >= 100) count.set(decision, (count.get(decision) ?? 0) + 1);
  }
  return count;
}

test('voice gate: wearer passes, bystander and silence do not', () => {
  for (const seed of [2, 31, 77, 404]) assert.ok((decide(VOICES.wearer, true, seed).get('wearer') ?? 0) >= 190, `seed ${seed}`);
  assert.equal(decide(VOICES.wearer, false).get('wearer') ?? 0, 0, 'same voice, but nobody is wearing it');
  assert.equal(decide(VOICES.colleague, false).get('bystander'), 200);
  assert.equal(decide(null, false).get('silence'), 200);
});

test('voice gate: another person wearing the headset is refused', () => {
  for (const seed of [2, 31, 77, 404]) assert.equal(decide(VOICES.colleague, true, seed).get('wearer') ?? 0, 0, `seed ${seed}`);
});

test('voice gate: enrolment needs enough speech', () => {
  const g = new VoiceGate();
  g.beginEnrolment();
  assert.throws(() => g.finishEnrolment(), /不足 2 秒/);
});

const transcriber = (text: string, seen: number[] = []) => ({
  name: 'stub',
  async transcribe(audio: Uint8Array) {
    seen.push(audio.length);
    return [{ startMs: 0, endMs: 1_000, speaker: '', text }];
  },
});

function enrolledStore(): MemoryStore {
  const s = new MemoryStore();
  s.setSetting('voice-template', template);
  return s;
}

test('voice command: only the wearer reaches the recogniser', async () => {
  const seen: number[] = [];
  const r = rig({ store: enrolledStore(), transcriber: transcriber('打开日历', seen) });
  await r.run(100);
  r.headset.streaming = true;
  r.hub.command({ type: 'mode', mode: 'command' });

  r.headset.speaker = 'colleague';
  await r.press();
  await r.run(400);
  assert.equal(r.state().listening, true);
  await r.run(2_000);
  await r.press();
  await r.run(400);
  assert.equal(seen.length, 0, 'a bystander triggers nothing');

  r.headset.speaker = 'nobody';
  await r.run(1_500);
  await r.press();
  await r.run(400);
  r.headset.speaker = 'wearer';
  await r.run(2_000);
  await r.press();
  await r.run(400);
  assert.equal(seen.length, 1);
  assert.ok(seen[0]! / 32_000 > 1.8, 'the lead-in before recognition is kept');
  assert.equal(r.state().session.intent, '打开日历');
});

test('a kill during recognition discards the recognised words', async () => {
  let release!: () => void;
  const r = rig({
    store: enrolledStore(),
    transcriber: { name: 'slow', transcribe: () => new Promise((res) => { release = () => res([{ startMs: 0, endMs: 1, speaker: '', text: '打开日历' }]); }) },
  });
  await r.run(100);
  r.headset.streaming = true;
  r.hub.command({ type: 'mode', mode: 'command' });
  await r.press();
  await r.run(400);
  r.headset.speaker = 'wearer';
  await r.run(1_500);
  await r.press();
  await r.run(400);
  r.hub.command({ type: 'kill' });
  release();
  await settle();
  assert.equal(r.state().session.state, 'killed');
  assert.equal(r.agent.calls.some((c) => c.startsWith('run')), false);
});

test('recording: press to start and stop, double press marks, speakers come from the bone sensor', async () => {
  const lines = [
    { startMs: 100, endMs: 1_500, speaker: '', text: '我来负责打样，下周三之前完成。' },
    { startMs: 2_100, endMs: 3_800, speaker: '', text: '好的，那就决定用钛合金外壳。' },
  ];
  const r = rig({ store: enrolledStore(), transcriber: { name: 'stub', transcribe: async () => lines } });
  await r.run(100);
  r.headset.streaming = true;
  r.headset.docked = true;
  await r.run(1_100);
  assert.equal(r.state().mode, 'record', 'the desk pod selects recording');
  await r.press();
  await r.run(400);
  r.headset.speaker = 'wearer';
  await r.run(1_600);
  r.headset.speaker = 'colleague';
  await r.run(1_000);
  await r.press();
  await r.run(100);
  await r.press();
  await r.run(1_000);
  assert.ok(r.state().recording);
  await r.press();
  await r.run(600);
  const rec = r.store.list()[0]!;
  assert.equal(rec.status, 'ready');
  assert.equal(rec.marks.length, 1);
  assert.deepEqual(rec.segments.map((s) => s.speaker), ['我', '他人']);
  assert.equal(rec.analysis!.actions[0]!.owner, '我');
  assert.equal(rec.analysis!.decisions.length, 1);
});

test('offline recordings sync, resume after a dropout and are then erased from the headset', async () => {
  const pcm = voicePcm(1);
  const r = rig();
  r.headset.recordOffline(9, 500, pcm);
  r.headset.requestSync();
  r.link(false);
  await r.run(700);
  assert.ok(r.headset.flashUsed > 0, 'nothing is erased before the host has it all');
  r.link(true);
  r.headset.connect();
  await r.run(400);
  assert.equal(r.headset.flashUsed, 0);
  const rec = r.store.list()[0]!;
  assert.equal(rec.source, 'offline-sync');
  assert.equal(rec.status, 'needs-transcript');
  assert.deepEqual(bytesToPcm(r.store.readAudio(rec.id)!), pcm);
});

const MEETING = `[00:00] 林工：我们今天过一下 VOX-1 的打样计划。
[00:12] 陈总：外壳材料定了吗？
[00:20] 林工：嗯，决定用钛合金外壳，单耳重量控制在 9.2 克。
[00:41] 陈总：好的，请林工在下周三之前给出结构报价。
[00:55] 林工：我来跟进声学腔体的样件，12月30日前交付。`;

test('local analysis extracts decisions, actions, owners and dates', async () => {
  const at = new Date(2026, 11, 22, 10).getTime();
  const segments = parseTranscript(MEETING);
  assert.equal(segments.length, 5);
  assert.deepEqual([segments[2]!.speaker, segments[2]!.startMs, segments[2]!.endMs <= segments[3]!.startMs], ['林工', 20_000, true]);
  const a = await new LocalAnalyzer().analyze(segments, at);
  assert.equal(a.decisions.length, 1);
  assert.match(a.decisions[0]!, /^决定用钛合金外壳/);
  assert.deepEqual(a.actions.map((x) => [x.owner, x.due]), [['林工', '2026-12-30'], ['林工', '2026-12-30']]);
  assert.deepEqual(a.questions, ['外壳材料定了吗？']);
});

test('due dates', () => {
  const at = new Date(2026, 11, 22, 10).getTime(); // Tuesday
  const cases: [string, string | null][] = [
    ['明天给我', '2026-12-23'], ['后天交', '2026-12-24'], ['大后天交', '2026-12-25'], ['周五之前', '2026-12-25'], ['周一开会', '2026-12-28'],
    ['下周一', '2026-12-28'], ['1月5日前', '2027-01-05'], ['三天内', '2026-12-25'], ['10天内', '2027-01-01'], ['2月30日', null], ['尽快', null],
  ];
  for (const [text, want] of cases) assert.equal(findDue(text, at), want, text);
});

test('empty and odd transcripts do not break analysis', async () => {
  const a = await new LocalAnalyzer().analyze([], 0);
  assert.equal(a.title, '空白录音');
  assert.deepEqual(parseTranscript('\n  \n'), []);
  assert.equal(parseTranscript('没有时间戳的一句话')[0]!.speaker, '');
  assert.equal(labelSpeakers([{ startMs: 0, endMs: 10, speaker: '张三', text: 'x' }], [])[0]!.speaker, '张三');
});

test('an analyser outage falls back and says so', async () => {
  const r = rig({
    analyzer: { name: 'remote', analyze: async () => { throw new Error('503'); } },
    fallbackAnalyzer: new LocalAnalyzer(),
  });
  r.store.put({ id: 'a', startedAt: 0, durationMs: 0, source: 'import', status: 'needs-transcript', note: null, audioType: null, marks: [], wearerSpans: [], segments: [], analysis: null });
  const rec = await r.hub.attachTranscript('a', parseTranscript('决定下周发布。'));
  assert.equal(rec!.analysis!.engine, 'local');
  assert.match(rec!.note!, /503/);
});
