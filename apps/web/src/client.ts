import type { HubCommand, HubState, Recording } from '@aura/core';

/** What a screen needs, whether the hub runs in the bridge or in this page. */
export interface AuraClient {
  state(): HubState | null;
  subscribe(fn: () => void): () => void;
  send(command: HubCommand): void;
  list(query: string): Promise<Recording[]>;
  importText(text: string): Promise<Recording>;
  uploadAudio(audio: Blob, startedAt: number, durationMs: number): Promise<Recording>;
  addTranscript(id: string, text: string): Promise<Recording>;
  setAction(id: string, index: number, done: boolean): Promise<Recording>;
  remove(id: string): Promise<void>;
  audio(id: string): Promise<Blob>;
}

const KEY = 'aura-token';

/** The token arrives in the URL fragment, which browsers never send to a server. */
export function takeToken(): string {
  const given = new URLSearchParams(location.hash.slice(1)).get('token');
  if (given) {
    localStorage.setItem(KEY, given);
    history.replaceState(null, '', location.pathname + location.search);
  }
  return given ?? localStorage.getItem(KEY) ?? '';
}

export const socketUrl = (path: string, token: string) =>
  `${location.origin.replace(/^http/, 'ws')}${path}?token=${encodeURIComponent(token)}`;

export class BridgeClient implements AuraClient {
  private readonly token: string;
  private current: HubState | null = null;
  private socket: WebSocket | null = null;
  private listeners = new Set<() => void>();

  constructor(token: string) {
    this.token = token;
    this.connect();
  }

  state(): HubState | null {
    return this.current;
  }
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  send(command: HubCommand): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(command));
  }

  list(query: string): Promise<Recording[]> {
    return this.call(`/api/recordings${query ? `?q=${encodeURIComponent(query)}` : ''}`);
  }
  importText(text: string): Promise<Recording> {
    return this.call('/api/recordings', json({ text }));
  }
  uploadAudio(audio: Blob, startedAt: number, durationMs: number): Promise<Recording> {
    return this.call(`/api/recordings?startedAt=${startedAt}&durationMs=${Math.round(durationMs)}`, {
      method: 'POST', body: audio, headers: { 'content-type': audio.type || 'audio/webm' },
    });
  }
  addTranscript(id: string, text: string): Promise<Recording> {
    return this.call(`/api/recordings/${id}/transcript`, json({ text }));
  }
  setAction(id: string, index: number, done: boolean): Promise<Recording> {
    return this.call(`/api/recordings/${id}/actions/${index}`, json({ done }));
  }
  async remove(id: string): Promise<void> {
    await this.call(`/api/recordings/${id}`, { method: 'DELETE' });
  }
  async audio(id: string): Promise<Blob> {
    return (await this.request(`/api/recordings/${id}/audio`)).blob();
  }

  private async call<T>(path: string, init?: RequestInit): Promise<T> {
    return (await this.request(path, init)).json() as Promise<T>;
  }
  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(path, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${this.token}` } });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ?? `请求失败（${res.status}）`);
    }
    return res;
  }

  private connect(): void {
    const s = new WebSocket(socketUrl('/ws/ui', this.token));
    this.socket = s;
    s.onmessage = (e) => this.update(JSON.parse(String(e.data)) as HubState);
    s.onclose = () => {
      this.update(null);
      setTimeout(() => this.connect(), 1_000);
    };
  }
  private update(state: HubState | null): void {
    this.current = state;
    for (const fn of this.listeners) fn();
  }
}

const json = (value: unknown): RequestInit => ({
  method: 'POST', body: JSON.stringify(value), headers: { 'content-type': 'application/json' },
});
