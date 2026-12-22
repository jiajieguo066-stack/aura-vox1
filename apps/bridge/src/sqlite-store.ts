import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { searchableText, type AuditEntry, type Recording, type Store } from '@aura/core';

/** Recordings in one SQLite file, audio beside it. Nothing here touches the network. */
export class SqliteStore implements Store {
  private readonly db: DatabaseSync;
  private readonly audioDir: string;

  constructor(dir: string) {
    this.audioDir = join(dir, 'audio');
    mkdirSync(this.audioDir, { recursive: true, mode: 0o700 });
    const file = join(dir, 'aura.db');
    this.db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS recordings (id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, body TEXT NOT NULL, text TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS recordings_time ON recordings (started_at DESC);
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, event TEXT NOT NULL, detail TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }

  close(): void {
    this.db.close();
  }

  put(r: Recording): void {
    this.db
      .prepare('INSERT INTO recordings VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET started_at = excluded.started_at, body = excluded.body, text = excluded.text')
      .run(r.id, Math.round(r.startedAt), JSON.stringify(r), searchableText(r).toLowerCase());
  }

  get(id: string): Recording | null {
    const row = this.db.prepare('SELECT body FROM recordings WHERE id = ?').get(id) as { body: string } | undefined;
    return row ? (JSON.parse(row.body) as Recording) : null;
  }

  list(): Recording[] {
    return this.rows('SELECT body FROM recordings ORDER BY started_at DESC', []);
  }

  search(query: string): Recording[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return this.list();
    // Substring match: word tokenisers miss most two-character Chinese terms.
    return this.rows(`SELECT body FROM recordings WHERE ${terms.map(() => 'instr(text, ?) > 0').join(' AND ')} ORDER BY started_at DESC`, terms);
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM recordings WHERE id = ?').run(id);
    rmSync(this.audioPath(id), { force: true });
  }

  appendAudio(id: string, bytes: Uint8Array): void {
    appendFileSync(this.audioPath(id), bytes, { mode: 0o600 });
  }

  readAudio(id: string): Uint8Array | null {
    const path = this.audioPath(id);
    return existsSync(path) ? readFileSync(path) : null;
  }

  audit(e: AuditEntry): void {
    this.db.prepare('INSERT INTO audit (at, event, detail) VALUES (?, ?, ?)').run(Math.round(e.at), e.event, e.detail);
  }

  auditLog(limit: number): AuditEntry[] {
    return this.db.prepare('SELECT at, event, detail FROM audit ORDER BY id DESC LIMIT ?').all(limit) as unknown as AuditEntry[];
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  private rows(sql: string, args: string[]): Recording[] {
    return (this.db.prepare(sql).all(...args) as { body: string }[]).map((r) => JSON.parse(r.body) as Recording);
  }

  private audioPath(id: string): string {
    if (!/^[\w-]{1,80}$/.test(id)) throw new Error('invalid recording id');
    return join(this.audioDir, `${id}.bin`);
  }
}
