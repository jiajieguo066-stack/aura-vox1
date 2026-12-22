import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { ASSUMED, MODES, newRecording, parseTranscript, wavFile, type Hub, type HubCommand, type Mode, type Store } from '@aura/core';

export interface ServerOptions {
  hub: Hub;
  store: Store;
  token: string;
  webRoot: string;
  /** Extra origins allowed to connect, for the web dev server. */
  devOrigins?: string[];
}

const MB = 1024 * 1024;
const MAX_JSON = 4 * MB;
const MAX_AUDIO = 256 * MB;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.json': 'application/json',
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Local API. Whoever holds the token can drive the agent, so every route that
 * returns or changes data requires it, and browsers on other origins are refused.
 */
export function createBridgeServer(o: ServerOptions): BridgeServer {
  const { hub, store } = o;
  const ws = new WebSocketServer({ noServer: true, maxPayload: MB });
  let device: WebSocket | null = null;

  const authorised = (req: IncomingMessage, url: URL) => {
    const given = req.headers.authorization?.replace(/^Bearer /, '') ?? url.searchParams.get('token') ?? '';
    const hash = (s: string) => createHash('sha256').update(s).digest();
    return timingSafeEqual(hash(given), hash(o.token));
  };
  const sameOrigin = (req: IncomingMessage) => {
    const origin = req.headers.origin;
    if (!origin) return true;
    if (o.devOrigins?.includes(origin)) return true;
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) json(res, status, { error: e instanceof HttpError ? e.message : '内部错误' });
      else res.destroy();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return serveStatic(url.pathname, req, res);
    if (!sameOrigin(req)) throw new HttpError(403, '来源不被允许');
    if (!authorised(req, url)) throw new HttpError(401, '需要访问令牌');

    const route = `${req.method} ${url.pathname}`;
    if (route === 'GET /api/state') return json(res, 200, hub.state());
    if (route === 'GET /api/audit') return json(res, 200, store.auditLog(500));
    if (route === 'GET /api/recordings') {
      const q = url.searchParams.get('q')?.trim();
      return json(res, 200, q ? store.search(q) : store.list());
    }
    if (route === 'POST /api/recordings') {
      const type = req.headers['content-type'] ?? '';
      const startedAt = Number(url.searchParams.get('startedAt')) || Date.now();
      if (type.startsWith('audio/')) {
        const r = newRecording(randomUUID(), startedAt, 'phone');
        r.audioType = type;
        r.durationMs = Math.max(0, Number(url.searchParams.get('durationMs')) || 0);
        store.appendAudio(r.id, await body(req, MAX_AUDIO));
        store.put(r);
        void hub.process(r);
        return json(res, 201, r);
      }
      const text = await textField(req);
      const r = newRecording(randomUUID(), startedAt, 'import');
      store.put(r);
      return json(res, 201, await hub.attachTranscript(r.id, parseTranscript(text)));
    }

    const m = url.pathname.match(/^\/api\/recordings\/([\w-]{1,80})(?:\/(audio|transcript|actions\/(\d+)))?$/);
    const recording = m && store.get(m[1]!);
    if (!m || !recording) throw new HttpError(404, '没有找到');
    if (!m[2] && req.method === 'GET') return json(res, 200, recording);
    if (!m[2] && req.method === 'DELETE') {
      if (!hub.removeRecording(recording.id)) throw new HttpError(409, '正在录音，不能删除');
      return json(res, 200, { ok: true });
    }
    if (m[2] === 'audio' && req.method === 'GET') {
      const raw = store.readAudio(recording.id);
      if (!raw || !recording.audioType) throw new HttpError(404, '没有音频');
      const pcm = recording.audioType === 'audio/pcm';
      return audio(req, res, pcm ? wavFile(raw, ASSUMED.voiceSampleRateHz) : raw, pcm ? 'audio/wav' : recording.audioType);
    }
    if (m[2] === 'transcript' && req.method === 'POST') {
      return json(res, 200, await hub.attachTranscript(recording.id, parseTranscript(await textField(req))));
    }
    if (m[3] !== undefined && req.method === 'POST') {
      const b = (await jsonBody(req)) as { done?: unknown };
      if (typeof b.done !== 'boolean') throw new HttpError(400, 'done 必须是布尔值');
      const updated = hub.setActionDone(recording.id, Number(m[3]), b.done);
      if (!updated) throw new HttpError(404, '没有找到该待办');
      return json(res, 200, updated);
    }
    throw new HttpError(405, '不支持的操作');
  }

  async function serveStatic(pathname: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '不支持的操作');
    let rel: string;
    try {
      rel = normalize(decodeURIComponent(pathname === '/' ? '/index.html' : pathname));
    } catch {
      throw new HttpError(400, '路径无效');
    }
    const file = join(o.webRoot, rel);
    if (!file.startsWith(o.webRoot + sep)) throw new HttpError(404, '没有找到');
    const data = await readFile(file).catch(() => null);
    if (!data) {
      throw new HttpError(404, rel === `${sep}index.html` ? '界面尚未构建，请先运行 npm run build' : '没有找到');
    }
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': rel.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy':
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self' ws: wss:; frame-ancestors 'self'",
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    // Destroy after the reply: a half-closed socket would keep the server from stopping.
    const refuse = (line: string) => socket.end(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`, () => socket.destroy());
    if (!sameOrigin(req)) return refuse('403 Forbidden');
    if (!authorised(req, url)) return refuse('401 Unauthorized');
    if (url.pathname === '/ws/ui') return ws.handleUpgrade(req, socket, head, uiClient);
    if (url.pathname === '/ws/device') {
      // One stop key at a time. A dead socket is replaced; a live headset is not.
      if (device && hub.state().link.connected) return refuse('409 Conflict');
      return ws.handleUpgrade(req, socket, head, deviceClient);
    }
    refuse('404 Not Found');
  });

  function uiClient(c: WebSocket): void {
    const push = () => {
      // Skip updates for a client that is not keeping up; the next one carries everything.
      if (c.bufferedAmount < MB) c.send(JSON.stringify(hub.state()));
    };
    const off = hub.subscribe(push);
    c.on('close', off);
    c.on('error', () => c.terminate());
    c.on('message', (data) => {
      const cmd = parseCommand(String(data));
      if (cmd) hub.command(cmd);
    });
    push();
  }

  function deviceClient(c: WebSocket): void {
    device?.terminate();
    device = c;
    c.on('message', (data: Buffer) => {
      if (device === c) hub.receive(data);
    });
    c.on('error', () => c.terminate());
    c.on('close', () => {
      if (device !== c) return;
      device = null;
      hub.disconnected();
    });
  }

  return Object.assign(server, {
    toDevice: (bytes: Uint8Array) => device?.send(bytes),
    stop: () =>
      new Promise<void>((resolve) => {
        // Late socket events must not reach a hub whose store is about to close.
        device = null;
        server.close(() => resolve());
        // Upgraded sockets are no longer the HTTP server's, and would keep it open.
        for (const c of ws.clients) c.terminate();
        server.closeAllConnections();
      }),
  });
}

export interface BridgeServer extends Server {
  toDevice(bytes: Uint8Array): void;
  stop(): Promise<void>;
}

export function parseCommand(raw: string): HubCommand | null {
  let c: Record<string, unknown>;
  try {
    c = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (c?.type) {
    case 'intent':
      return typeof c.text === 'string' && c.text.length <= 2_000 ? { type: 'intent', text: c.text } : null;
    case 'mode':
      return MODES.includes(c.mode as Mode) ? { type: 'mode', mode: c.mode as Mode } : null;
    case 'record':
    case 'enrol':
      return typeof c.on === 'boolean' ? { type: c.type, on: c.on } : null;
    case 'hold':
    case 'kill':
      return { type: c.type };
    default:
      return null;
  }
}

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

/** Browsers need byte ranges to seek. */
function audio(req: IncomingMessage, res: ServerResponse, data: Uint8Array, type: string): void {
  const base = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  const m = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) {
    res.writeHead(200, { ...base, 'content-length': data.length });
    res.end(data);
    return;
  }
  const start = m[1] ? Number(m[1]) : Math.max(0, data.length - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), data.length - 1) : data.length - 1;
  if (start > end || start >= data.length) {
    res.writeHead(416, { ...base, 'content-range': `bytes */${data.length}` });
    res.end();
    return;
  }
  res.writeHead(206, { ...base, 'content-range': `bytes ${start}-${end}/${data.length}`, 'content-length': end - start + 1 });
  res.end(data.subarray(start, end + 1));
}

async function body(req: IncomingMessage, limit: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > limit) throw new HttpError(413, '内容过大');
    parts.push(part);
  }
  if (!size) throw new HttpError(400, '内容为空');
  return Buffer.concat(parts);
}

async function jsonBody(req: IncomingMessage): Promise<unknown> {
  try {
    return JSON.parse((await body(req, MAX_JSON)).toString('utf8'));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, 'JSON 格式错误');
  }
}

async function textField(req: IncomingMessage): Promise<string> {
  const b = (await jsonBody(req)) as { text?: unknown } | null;
  if (typeof b?.text !== 'string' || !parseTranscript(b.text).length) throw new HttpError(400, '文字稿为空');
  return b.text;
}
