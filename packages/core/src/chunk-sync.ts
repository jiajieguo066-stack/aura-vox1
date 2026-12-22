import { concatBytes, crc32 } from './bytes.ts';
import type { ChunkAck, ChunkPayload } from './protocol.ts';

export interface CompletedTransfer {
  recordingId: number;
  startedAt: number;
  bytes: Uint8Array;
}

/**
 * Receives recordings made offline. The transfer resumes from the last
 * acknowledged byte after a dropout, and the device is told it may erase its
 * copy only once the whole file passes its CRC and `commit` has returned.
 */
export class ChunkReceiver {
  private partial = new Map<number, { parts: Uint8Array[]; next: number; crc: number }>();
  private finished = new Set<number>();
  private readonly commit: (t: CompletedTransfer) => void;

  constructor(commit: (t: CompletedTransfer) => void, alreadyFinished: Iterable<number> = []) {
    this.commit = commit;
    for (const id of alreadyFinished) this.finished.add(id);
  }

  push(c: ChunkPayload): ChunkAck {
    if (this.finished.has(c.recordingId)) return { recordingId: c.recordingId, next: c.total, done: true };
    let p = this.partial.get(c.recordingId);
    if (!p) this.partial.set(c.recordingId, (p = { parts: [], next: 0, crc: 0 }));
    if (c.offset === p.next && c.offset + c.data.length <= c.total) {
      p.parts.push(c.data);
      p.next += c.data.length;
      p.crc = crc32(c.data, p.crc);
    }
    if (p.next < c.total) return { recordingId: c.recordingId, next: p.next, done: false };
    this.partial.delete(c.recordingId);
    // A bad file starts over from byte 0; the device still has the original.
    if (p.crc !== c.crc) return { recordingId: c.recordingId, next: 0, done: false };
    this.commit({ recordingId: c.recordingId, startedAt: c.startedAt, bytes: concatBytes(p.parts) });
    this.finished.add(c.recordingId);
    return { recordingId: c.recordingId, next: c.total, done: true };
  }

  get progress(): { recordingId: number; received: number }[] {
    return [...this.partial].map(([recordingId, p]) => ({ recordingId, received: p.next }));
  }
}
