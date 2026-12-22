import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assess, DryRunAgent, MIN_CONFIRM_VISIBLE_MS } from '../src/index.ts';
import { ManualAgent, rig, settle } from './helpers.ts';

async function running(intent = '打开日历，查看明天的安排', options: Parameters<typeof rig>[0] = {}) {
  const r = rig(options);
  await r.run(100);
  r.hub.command({ type: 'intent', text: intent });
  await settle();
  return r;
}

test('the first contact freezes the agent before the gesture is known', async () => {
  const r = await running();
  assert.equal(r.state().session.state, 'running');
  r.headset.key(true);
  r.deliver();
  assert.equal(r.state().session.state, 'held');
  assert.equal(r.agent.calls.at(-1), 'hold');
});

test('double press kills; late results of the dead plan change nothing', async () => {
  const r = await running();
  const finishStale = r.agent.finish!;
  await r.press();
  await r.run(120);
  await r.press();
  assert.equal(r.state().session.state, 'killed');
  assert.ok(r.agent.calls.includes('kill'));
  finishStale();
  await r.run(500);
  assert.deepEqual(r.state().session.steps.map((s) => s.status), ['aborted', 'cancelled'], 'a half-done step is not reported as untouched');
  assert.equal(r.agent.calls.filter((c) => c.startsWith('run')).length, 1);
});

test('panic clicking after a kill cannot re-arm; a later deliberate press can', async () => {
  const r = await running();
  for (let i = 0; i < 5; i++) {
    await r.press(40);
    await r.run(100);
  }
  await r.run(600);
  assert.equal(r.state().session.state, 'killed');
  r.hub.command({ type: 'intent', text: '打开邮箱' });
  await settle();
  assert.equal(r.state().session.state, 'killed', 'no work starts while latched');
  await r.run(1_500);
  await r.press();
  await r.run(400);
  assert.equal(r.state().session.state, 'idle');
});

test('single press pauses, the next one resumes', async () => {
  const r = await running();
  await r.press();
  await r.run(500);
  assert.equal(r.state().session.state, 'held');
  await r.press();
  await r.run(500);
  assert.equal(r.state().session.state, 'running');
});

test('irreversible steps wait for the physical key', async () => {
  const r = await running('打开邮箱，发送周报给王总');
  r.agent.finish!();
  await r.run(2_000);
  assert.equal(r.state().session.state, 'confirm');
  assert.ok(!r.agent.calls.some((c) => c.includes('发送')));
  await r.press();
  await r.run(500);
  assert.equal(r.state().session.state, 'running');
  assert.ok(r.agent.calls.some((c) => c === 'run 发送周报给王总'));
});

test('a press aimed at the previous step is not consent to the next', async () => {
  const r = await running('打开邮箱，发送周报给王总');
  r.agent.finish!();
  await settle();
  assert.equal(r.state().session.state, 'confirm');
  assert.ok(MIN_CONFIRM_VISIBLE_MS > 100);
  await r.run(100);
  await r.press();
  await r.run(500);
  assert.equal(r.state().session.state, 'confirm');
  assert.ok(!r.agent.calls.some((c) => c.includes('发送')));
});

test('link loss freezes the agent, and reconnecting does not resume it', async () => {
  const r = await running();
  r.link(false);
  await r.run(700);
  assert.equal(r.state().link.connected, false);
  assert.equal(r.state().session.holdReason, 'link-lost');
  r.link(true);
  await r.run(1_500);
  assert.equal(r.state().link.connected, true);
  assert.equal(r.state().session.state, 'held');
  await r.press();
  await r.run(500);
  assert.equal(r.state().session.state, 'running');
});

test('a press interrupted by a dropout never becomes consent', async () => {
  const r = await running('发送合同');
  await r.run(1_000);
  assert.equal(r.state().session.state, 'confirm');
  await r.press();
  r.link(false);
  r.skip(600);
  r.hub.tick();
  r.link(true);
  await r.run(1_500);
  assert.equal(r.agent.calls.some((c) => c.startsWith('run')), false);
});

test('nothing runs without a connected stop key', async () => {
  const r = rig();
  r.link(false);
  await r.run(700);
  r.hub.command({ type: 'intent', text: '打开日历' });
  await settle();
  assert.equal(r.state().session.state, 'idle');
  assert.equal(r.state().audit[0]!.event, 'intent-refused');
});

test('stop still works at 50% packet loss', async () => {
  let seed = 7;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  let killed = 0;
  const trials = 60;
  for (let i = 0; i < trials; i++) {
    const r = await running('打开日历', { random });
    r.headset.loss = 0.5;
    await r.press();
    await r.run(120);
    await r.press();
    await r.run(60);
    if (r.state().session.state === 'killed') killed++;
    else assert.equal(r.state().session.state, 'held', 'at worst it stays frozen');
  }
  // Each edge is sent three times and a missing edge is inferred from the counter.
  assert.ok(killed / trials > 0.9, `${killed}/${trials}`);
});

test('double press is still recognised after an hour of clock drift', async () => {
  for (const skewPpm of [-80, 80]) {
    const r = rig({ skewPpm, delay: 0 });
    await r.run(200);
    for (let s = 0; s < 3_600; s++) {
      r.skip(990);
      r.headset.tick();
      r.deliver();
    }
    await r.run(3_000);
    r.hub.command({ type: 'intent', text: '打开日历' });
    await settle();
    await r.press(70);
    await r.run(280);
    await r.press(70);
    assert.equal(r.state().session.state, 'killed', `skew ${skewPpm}`);
  }
});

test('in command mode a double press reaches an agent the hub did not start', async () => {
  const r = rig();
  await r.run(100);
  r.hub.command({ type: 'mode', mode: 'command' });
  await r.press();
  await r.run(120);
  await r.press();
  assert.deepEqual(r.agent.calls, ['kill']);
  assert.equal(r.state().session.state, 'killed');
});

test('mode cannot change while a plan is active', async () => {
  const r = await running();
  await r.press(1_000);
  assert.equal(r.state().mode, 'wear');
  assert.equal(r.state().session.state, 'held');
});

test('a failing step stops the plan and reports why', async () => {
  class Failing extends ManualAgent {
    override async execute(): Promise<void> {
      throw new Error('窗口不存在');
    }
  }
  const r = await running('打开日历，查看邮件', { agent: new Failing() });
  assert.equal(r.state().session.error, '窗口不存在');
  assert.deepEqual(r.state().session.steps.map((s) => s.status), ['failed', 'cancelled']);
});

test('dry-run agent really pauses and aborts', async () => {
  const agent = new DryRunAgent(60);
  const c = new AbortController();
  agent.hold();
  let done = false;
  const p = agent.execute({ title: 'x' }, c.signal).then(() => { done = true; });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(done, false);
  agent.resume();
  await p;
  const q = agent.execute({ title: 'y' }, c.signal);
  c.abort(new Error('killed'));
  await assert.rejects(q, /killed/);
});

test('risk: text can raise a declared tier but a declaration cannot lower it', () => {
  assert.equal(assess('打开日历').tier, 1);
  assert.equal(assess('打开日历', 'read').tier, 0);
  assert.equal(assess('打开邮箱并把合同发给对方', 'read').tier, 2);
  assert.equal(assess('Delete the old branch').tier, 2);
  assert.equal(assess('整理一下').tier, 2, 'unknown fails closed');
  assert.equal(assess('重命名文件', 'write').tier, 1);
  assert.equal(assess('Open the reorder report').tier, 1, 'no match inside a word');
});
