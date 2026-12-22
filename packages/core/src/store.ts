import type { Analysis, Segment, WearerSpan } from './analyze.ts';

export type RecordingSource = 'live' | 'offline-sync' | 'phone' | 'import' | 'sample';
export type RecordingStatus = 'recording' | 'transcribing' | 'needs-transcript' | 'ready';

export interface Recording {
  id: string;
  startedAt: number;
  durationMs: number;
  source: RecordingSource;
  status: RecordingStatus;
  /** Why the last transcription or analysis fell short, for the user to read. */
  note: string | null;
  audioType: string | null;
  marks: number[];
  wearerSpans: WearerSpan[];
  segments: Segment[];
  analysis: Analysis | null;
}

export interface AuditEntry {
  at: number;
  event: string;
  detail: string;
}

export interface Store {
  put(recording: Recording): void;
  get(id: string): Recording | null;
  list(): Recording[];
  remove(id: string): void;
  search(query: string): Recording[];
  appendAudio(id: string, bytes: Uint8Array): void;
  /** Raw stored bytes. PCM16 mono when `audioType` is `audio/pcm`. */
  readAudio(id: string): Uint8Array | null;
  audit(entry: AuditEntry): void;
  auditLog(limit: number): AuditEntry[];
  getSetting(key: string): string | null;
  setSetting(key: string, value: string): void;
}

export function newRecording(id: string, startedAt: number, source: RecordingSource): Recording {
  return {
    id, startedAt, source, durationMs: 0, status: 'recording', note: null, audioType: null,
    marks: [], wearerSpans: [], segments: [], analysis: null,
  };
}

/** Everything a search should match, as one string. */
export function searchableText(r: Recording): string {
  return [r.analysis?.title ?? '', ...r.segments.map((s) => `${s.speaker} ${s.text}`), ...(r.analysis?.keywords ?? [])].join('\n');
}

export class MemoryStore implements Store {
  private recordings = new Map<string, Recording>();
  private audio = new Map<string, Uint8Array[]>();
  private log: AuditEntry[] = [];
  private settings = new Map<string, string>();

  put(r: Recording): void {
    this.recordings.set(r.id, structuredClone(r));
  }
  get(id: string): Recording | null {
    const r = this.recordings.get(id);
    return r ? structuredClone(r) : null;
  }
  list(): Recording[] {
    return [...this.recordings.values()].sort((a, b) => b.startedAt - a.startedAt).map((r) => structuredClone(r));
  }
  remove(id: string): void {
    this.recordings.delete(id);
    this.audio.delete(id);
  }
  search(query: string): Recording[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return this.list().filter((r) => {
      const text = searchableText(r).toLowerCase();
      return terms.every((t) => text.includes(t));
    });
  }
  appendAudio(id: string, bytes: Uint8Array): void {
    const parts = this.audio.get(id) ?? [];
    parts.push(bytes.slice());
    this.audio.set(id, parts);
  }
  readAudio(id: string): Uint8Array | null {
    const parts = this.audio.get(id);
    if (!parts) return null;
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
  audit(e: AuditEntry): void {
    this.log.push(e);
    if (this.log.length > 1_000) this.log.shift();
  }
  auditLog(limit: number): AuditEntry[] {
    return this.log.slice(-limit).reverse();
  }
  getSetting(key: string): string | null {
    return this.settings.get(key) ?? null;
  }
  setSetting(key: string, value: string): void {
    this.settings.set(key, value);
  }
}
