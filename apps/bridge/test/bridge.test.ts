import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { WebSocket } from 'ws';
import { DryRunAgent, Hub, LocalAnalyzer, newRecording, parseTranscript, VirtualHeadset, type AgentAdapter, type HubState, type Recording } from '@aura/core';
import { ClaudeAnalyzer } from '../src/claude-analyzer.ts';
import { loadConfig } from '../src/config.ts';
import { HookAgent, parseHookConfig } from '../src/hook-agent.ts';
import { createBridgeServer, parseCommand, type BridgeServer } from '../src/server.ts';
import { SqliteStore } from '../src/sqlite-store.ts';
import { HttpTranscriber } from '../src/transcriber.ts';

const cleanup: (() => unknown)[] = [];
after(async () => {
  for (const fn of cleanup.reverse()) await fn();
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'aura-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, what: string, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out: ${what}`);
    await sleep(10);
  }
}

const TOKEN = 'test-token';
async function boot(agent: AgentAdapter = new DryRunAgent(5_000), dir = tempDir()) {
  const store = new SqliteStore(dir);
  let server: BridgeServer | undefined;
  const hub = new Hub({ store, agent, analyzer: new LocalAnalyzer(), toDevice: (b) => server?.toDevice(b) });
  const web = tempDir();
  writeFileSync(join(web, 'index.html'), '<h1>ok</h1>');
  server = createBridgeServer({ hub, store, token: TOKEN, webRoot: web });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const ticker = setInterval(() => hub.tick(), 10);
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  cleanup.push(async () => {
    clearInterval(ticker);
    if (hub.session.active) hub.session.kill('test over');
    await server!.stop();
    store.close();
  });
  const api = (path: string, init: RequestInit = {}) =>
    fetch(base + path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string>) } });
  const post = (path: string, value: unknown) => api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  return { hub, store, base, port, api, post, dir };
}

async function wear(port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/device?token=${TOKEN}`);
  const headset = new VirtualHeadset({ send: (b) => socket.readyState === socket.OPEN && socket.send(b) });
  headset.streaming = false;
  socket.on('message', (d: Buffer) => headset.receive(d));
  await new Promise((r, j) => socket.on('open', r).on('error', j));
  headset.connect();
  const ticker = setInterval(() => headset.tick(), 20);
  cleanup.push(() => { clearInterval(ticker); socket.terminate(); });
  const press = async () => {
    headset.key(true);
    await sleep(50);
    headset.key(false);
  };
  return { headset, socket, press };
}

test('every data route and socket needs the token, and foreign origins are refused', async () => {
  const b = await boot();
  assert.equal((await fetch(`${b.base}/api/state`)).status, 401);
  assert.equal((await fetch(`${b.base}/api/state?token=wrong`)).status, 401);
  assert.equal((await b.api('/api/state')).status, 200);
  assert.equal((await b.api('/api/state', { headers: { origin: 'https://evil.example' } })).status, 403);
  const refused = (url: string, opts = {}) => new Promise<number>((r) => {
    const s = new WebSocket(url, opts);
    s.on('unexpected-response', (_q, res) => { r(res.statusCode!); s.terminate(); }).on('error', () => {});
  });
  assert.equal(await refused(`ws://127.0.0.1:${b.port}/ws/ui`), 401);
  assert.equal(await refused(`ws://127.0.0.1:${b.port}/ws/ui?token=${TOKEN}`, { origin: 'https://evil.example' }), 403);
});

test('static files stay inside the web root', async () => {
  const b = await boot();
  assert.equal(await (await fetch(`${b.base}/`)).text(), '<h1>ok</h1>');
  for (const p of ['/..%2f..%2fetc%2fpasswd', '/%2e%2e/%2e%2e/etc/passwd', '/%zz']) {
    assert.ok([400, 404].includes((await fetch(b.base + p)).status), p);
  }
});

test('import, search, action toggle, delete', async () => {
  const b = await boot();
  const res = await b.post('/api/recordings', { text: '林工：我来跟进漏音测试，明天给出数据。\n我：决定用钛合金。' });
  assert.equal(res.status, 201);
  const rec = (await res.json()) as Recording;
  assert.equal(rec.analysis!.actions[0]!.owner, '林工');
  const search = async (q: string) => ((await (await b.api(`/api/recordings?q=${encodeURIComponent(q)}`)).json()) as Recording[]).length;
  assert.equal(await search('漏音'), 1, 'two-character terms match');
  assert.equal(await search('钛合金 林工'), 1);
  assert.equal(await search('不存在'), 0);
  assert.equal(await search("' OR 1=1 --"), 0);
  assert.equal(((await (await b.post(`/api/recordings/${rec.id}/actions/0`, { done: true })).json()) as Recording).analysis!.actions[0]!.done, true);
  assert.equal((await b.post(`/api/recordings/${rec.id}/actions/9`, { done: true })).status, 404);
  assert.equal((await b.post('/api/recordings', { text: '  ' })).status, 400);
  assert.equal((await b.api(`/api/recordings/${rec.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await b.api(`/api/recordings/${rec.id}`)).status, 404);
});

test('uploaded audio plays back with byte ranges and is removed with its recording', async () => {
  const b = await boot();
  const bytes = Uint8Array.from({ length: 1_000 }, (_, i) => i & 0xff);
  const rec = (await (await b.api('/api/recordings?durationMs=2500', { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: bytes })).json()) as Recording;
  assert.equal(rec.durationMs, 2_500);
  const part = await b.api(`/api/recordings/${rec.id}/audio`, { headers: { range: 'bytes=10-19' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 10-19/1000');
  assert.deepEqual(new Uint8Array(await part.arrayBuffer()), bytes.slice(10, 20));
  assert.equal((await b.api(`/api/recordings/${rec.id}/audio`, { headers: { range: 'bytes=5000-' } })).status, 416);
  const file = join(b.dir, 'audio', `${rec.id}.bin`);
  assert.ok(existsSync(file));
  await b.api(`/api/recordings/${rec.id}`, { method: 'DELETE' });
  assert.ok(!existsSync(file));
});

test('headset over a real socket: record, then double press stops the agent', async () => {
  const b = await boot();
  const h = await wear(b.port);
  h.headset.streaming = true;
  await until(() => b.hub.state().link.connected, 'link');
  b.hub.command({ type: 'mode', mode: 'record' });
  await until(() => h.headset.mode === 'record', 'mode reaches the headset');
  await h.press();
  await until(() => b.hub.state().recording !== null, 'recording');
  await sleep(300);
  await h.press();
  await until(() => b.hub.state().recording === null, 'stopped');
  const rec = b.store.list()[0]!;
  assert.ok(rec.durationMs > 300, `${rec.durationMs}`);
  assert.equal((await b.api(`/api/recordings/${rec.id}/audio`)).headers.get('content-type'), 'audio/wav');

  const ui = new WebSocket(`ws://127.0.0.1:${b.port}/ws/ui?token=${TOKEN}`);
  const states: HubState[] = [];
  ui.on('message', (d) => states.push(JSON.parse(String(d)) as HubState));
  await new Promise((r) => ui.on('open', r));
  ui.send(JSON.stringify({ type: 'intent', text: '打开日历' }));
  await until(() => states.at(-1)?.session.state === 'running', 'running on screen');
  await h.press();
  await sleep(80);
  await h.press();
  await until(() => states.at(-1)?.session.state === 'killed', 'killed on screen');
  ui.terminate();
});

test('a second headset cannot take the stop key from a live one; unplugging freezes the agent', async () => {
  const b = await boot();
  const h = await wear(b.port);
  await until(() => b.hub.state().link.connected, 'link');
  await assert.rejects(wear(b.port), /409/);
  b.hub.command({ type: 'intent', text: '打开日历' });
  await until(() => b.hub.state().session.state === 'running', 'running');
  h.socket.terminate();
  await until(() => b.hub.state().session.holdReason === 'link-lost', 'frozen');
});

test('a restart keeps recordings and finishes interrupted ones', async () => {
  const dir = tempDir();
  const first = new SqliteStore(dir);
  const r = newRecording('live-1', 1_000, 'live');
  r.audioType = 'audio/pcm';
  first.put(r);
  first.appendAudio(r.id, new Uint8Array(32_000));
  first.close();
  const b = await boot(undefined, dir);
  b.hub.recover();
  const back = b.store.get('live-1')!;
  assert.deepEqual([back.status, back.durationMs], ['needs-transcript', 1_000]);
  assert.equal(statSync(join(dir, 'aura.db')).mode & 0o077, 0, 'private to the user');
  assert.throws(() => b.store.readAudio('../aura'), /invalid/);
});

const counting = (file: string) => ['bash', '-c', `cat > /dev/null; for i in $(seq 200); do echo $i > ${file}; sleep 0.02; done`];
const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').trim() : '');

test('hook agent: hold really suspends the process and kill really ends it', async () => {
  const dir = tempDir();
  const file = join(dir, 'count');
  const agent = new HookAgent({ run: counting(file), onKill: ['touch', join(dir, 'killed')] });
  const abort = new AbortController();
  const done = agent.execute({ title: 'x' }, abort.signal);
  done.catch(() => {});
  await until(() => Number(read(file)) > 3, 'progress');
  agent.hold();
  await sleep(60);
  const frozen = read(file);
  await sleep(250);
  assert.equal(read(file), frozen, 'no progress while held');
  agent.resume();
  await until(() => Number(read(file)) > Number(frozen), 'progress after resume');
  agent.hold();
  abort.abort(new Error('killed'));
  agent.kill();
  await assert.rejects(done, /killed/);
  await sleep(60);
  const dead = read(file);
  await sleep(200);
  assert.equal(read(file), dead, 'a suspended process also dies');
  await until(() => existsSync(join(dir, 'killed')), 'onKill ran');
});

test('hook agent: the intent arrives on stdin and is never run by a shell', async () => {
  const dir = tempDir();
  const out = join(dir, 'intent');
  const agent = new HookAgent({ run: ['tee', out] });
  const text = `打开 "$(touch ${join(dir, 'pwned')})"; touch ${join(dir, 'pwned')}`;
  await agent.execute({ title: text }, new AbortController().signal);
  assert.equal(readFileSync(out, 'utf8'), text);
  assert.ok(!existsSync(join(dir, 'pwned')));
  await assert.rejects(new HookAgent({ run: ['bash', '-c', 'echo 找不到窗口 >&2; exit 3'] }).execute({ title: 'x' }, new AbortController().signal), /找不到窗口/);
  await assert.rejects(new HookAgent({ run: ['/no/such/command'] }).execute({ title: 'x' }, new AbortController().signal), /ENOENT/);
  assert.throws(() => parseHookConfig({ run: 'rm -rf /' }), /字符串数组/);
});

async function fakeService(reply: (body: Buffer, path: string) => { status?: number; json: unknown }) {
  const seen: { body: Buffer; headers: Record<string, unknown> }[] = [];
  const s = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const p of req) parts.push(p as Buffer);
    const body = Buffer.concat(parts);
    seen.push({ body, headers: req.headers });
    const r = reply(body, req.url!);
    res.writeHead(r.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(r.json));
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  cleanup.push(() => { s.closeAllConnections(); s.close(); });
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen };
}

test('transcriber sends a playable WAV and maps segments', async () => {
  const ok = await fakeService(() => ({ json: { segments: [{ start: 0.5, end: 1.25, text: ' 你好 ' }, { start: 2, end: 3, text: ' ' }] } }));
  const t = new HttpTranscriber({ url: `${ok.url}/v1/audio/transcriptions`, key: 'k', model: 'm' });
  assert.deepEqual(await t.transcribe(new Uint8Array(3_200), 'audio/pcm'), [{ startMs: 500, endMs: 1_250, speaker: '', text: '你好' }]);
  assert.ok(ok.seen[0]!.body.includes('RIFF'));
  assert.equal(ok.seen[0]!.headers.authorization, 'Bearer k');
  const bad = await fakeService(() => ({ status: 500, json: {} }));
  await assert.rejects(new HttpTranscriber({ url: bad.url }).transcribe(new Uint8Array(2), 'audio/pcm'), /500/);
});

test('claude analyzer: maps a structured reply and rejects an unusable one', async () => {
  let stop = 'end_turn';
  const reply = { title: '打样', summary: ['a'], decisions: [], actions: [{ text: '报价', owner: null, due: '2026-12-30' }], questions: [], keywords: ['钛'] };
  const s = await fakeService(() => ({
    json: { id: 'm', type: 'message', role: 'assistant', model: 'test-model', stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify(reply) }] },
  }));
  const a = new ClaudeAnalyzer('test-model', new Anthropic({ apiKey: 'test', baseURL: s.url, maxRetries: 0 }));
  const out = await a.analyze(parseTranscript('林工：下周三前给报价。'), 0);
  assert.deepEqual(out.actions, [{ text: '报价', owner: null, due: '2026-12-30', done: false }]);
  assert.equal(out.engine, 'claude');
  const sent = JSON.parse(s.seen[0]!.body.toString()) as { messages: { content: string }[]; output_config: { format: { type: string } } };
  assert.match(sent.messages[0]!.content, /下周三前给报价/);
  assert.equal(sent.output_config.format.type, 'json_schema');
  stop = 'refusal';
  await assert.rejects(a.analyze(parseTranscript('x。'), 0), /refusal/);
});

test('configuration: safe defaults, stable token, clear errors', async () => {
  const AURA_DATA_DIR = tempDir();
  const a = await loadConfig({ AURA_DATA_DIR });
  assert.deepEqual([a.host, a.agent.name, a.analyzer.name, a.transcriber], ['127.0.0.1', 'dry-run', 'local', null]);
  assert.ok(a.token.length >= 32);
  assert.equal((await loadConfig({ AURA_DATA_DIR })).token, a.token);
  await assert.rejects(loadConfig({ AURA_DATA_DIR, AURA_ANALYZER: 'claude' }), /AURA_CLAUDE_MODEL/);
  await assert.rejects(loadConfig({ AURA_DATA_DIR, AURA_PORT: 'abc' }), /AURA_PORT/);
});

test('screens cannot approve steps or send malformed commands', () => {
  assert.equal(parseCommand('{"type":"approve"}'), null);
  assert.equal(parseCommand('{"type":"resume"}'), null);
  assert.equal(parseCommand('nope'), null);
  assert.equal(parseCommand('null'), null);
  assert.equal(parseCommand('{"type":"mode","mode":"admin"}'), null);
  assert.deepEqual(parseCommand('{"type":"kill","extra":1}'), { type: 'kill' });
});
