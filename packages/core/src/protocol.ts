/**
 * AURA link protocol v1. Little-endian, transport-agnostic (USB CDC, BLE
 * notifications or WebSocket all carry the same bytes).
 *
 *   0  magic   0xA7 0x56
 *   2  type    u8
 *   3  seq     u16   per-sender counter
 *   5  time    u32   sender clock, ms
 *   9  length  u16   payload bytes
 *  11  payload
 *  ..  crc16   over everything before it
 */
import { concatBytes, crc16 } from './bytes.ts';
import { MODES, type Mode } from './spec.ts';

const MAGIC0 = 0xa7;
const MAGIC1 = 0x56;
const HEADER = 11;
export const MAX_PAYLOAD = 4096;

export const FrameType = {
  hello: 0x01,
  heartbeat: 0x02,
  key: 0x03,
  status: 0x04,
  audio: 0x05,
  chunk: 0x06,
  setMode: 0x81,
  chunkAck: 0x83,
} as const;

export interface Frame {
  type: number;
  seq: number;
  time: number;
  payload: Uint8Array;
}

export function encodeFrame(f: Frame): Uint8Array {
  if (f.payload.length > MAX_PAYLOAD) throw new RangeError('payload too large');
  const out = new Uint8Array(HEADER + f.payload.length + 2);
  const v = new DataView(out.buffer);
  out[0] = MAGIC0;
  out[1] = MAGIC1;
  out[2] = f.type;
  v.setUint16(3, f.seq & 0xffff, true);
  v.setUint32(5, f.time >>> 0, true);
  v.setUint16(9, f.payload.length, true);
  out.set(f.payload, HEADER);
  v.setUint16(out.length - 2, crc16(out.subarray(0, out.length - 2)), true);
  return out;
}

/** Reassembles frames from an arbitrary byte stream and resynchronises after corruption. */
export class FrameDecoder {
  corrupt = 0;
  private buf: Uint8Array = new Uint8Array(0);

  push(bytes: Uint8Array): Frame[] {
    this.buf = this.buf.length ? concatBytes([this.buf, bytes]) : bytes.slice();
    const out: Frame[] = [];
    let at = 0;
    while (this.buf.length - at >= HEADER + 2) {
      if (this.buf[at] !== MAGIC0 || this.buf[at + 1] !== MAGIC1) {
        at++;
        continue;
      }
      const v = new DataView(this.buf.buffer, this.buf.byteOffset + at);
      const len = v.getUint16(9, true);
      if (len > MAX_PAYLOAD) {
        this.corrupt++;
        at++;
        continue;
      }
      const total = HEADER + len + 2;
      if (this.buf.length - at < total) break;
      if (crc16(this.buf.subarray(at, at + total - 2)) !== v.getUint16(total - 2, true)) {
        this.corrupt++;
        at++;
        continue;
      }
      out.push({
        type: this.buf[at + 2]!,
        seq: v.getUint16(3, true),
        time: v.getUint32(5, true),
        payload: this.buf.slice(at + HEADER, at + HEADER + len),
      });
      at += total;
    }
    this.buf = this.buf.slice(at);
    return out;
  }
}

/* ---- payloads ---- */

export interface KeyPayload {
  down: boolean;
  /** Total presses since boot. Lets the host detect presses lost on air. */
  count: number;
}
export function encodeKey(k: KeyPayload): Uint8Array {
  return Uint8Array.of(k.down ? 1 : 0, k.count & 0xff, (k.count >> 8) & 0xff);
}
export function decodeKey(p: Uint8Array): KeyPayload | null {
  if (p.length < 3) return null;
  return { down: p[0] === 1, count: p[1]! | (p[2]! << 8) };
}

export interface StatusPayload {
  battery: number;
  mode: Mode;
  /** Seated in the desk pod used for 360° meeting pickup. */
  docked: boolean;
  flashUsed: number;
  pressCount: number;
}
export function encodeStatus(s: StatusPayload): Uint8Array {
  const out = new Uint8Array(9);
  const v = new DataView(out.buffer);
  out[0] = Math.max(0, Math.min(100, Math.round(s.battery)));
  out[1] = MODES.indexOf(s.mode);
  out[2] = s.docked ? 1 : 0;
  v.setUint32(3, s.flashUsed, true);
  v.setUint16(7, s.pressCount & 0xffff, true);
  return out;
}
export function decodeStatus(p: Uint8Array): StatusPayload | null {
  const mode = MODES[p[1] ?? -1];
  if (p.length < 9 || !mode) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  return {
    battery: Math.min(100, p[0]!),
    mode,
    docked: p[2] === 1,
    flashUsed: v.getUint32(3, true),
    pressCount: v.getUint16(7, true),
  };
}

/** One 10 ms slice with both sensors, so the voice gate never has to align streams. */
export interface AudioPayload {
  mic: Uint8Array;
  vpu: Uint8Array;
}
export function encodeAudio(a: AudioPayload): Uint8Array {
  const head = Uint8Array.of(a.mic.length & 0xff, a.mic.length >> 8);
  return concatBytes([head, a.mic, a.vpu]);
}
export function decodeAudio(p: Uint8Array): AudioPayload | null {
  if (p.length < 2) return null;
  const n = p[0]! | (p[1]! << 8);
  if (p.length < 2 + n) return null;
  return { mic: p.slice(2, 2 + n), vpu: p.slice(2 + n) };
}

/** A piece of a recording made while the headset was offline. */
export interface ChunkPayload {
  recordingId: number;
  startedAt: number;
  total: number;
  crc: number;
  offset: number;
  data: Uint8Array;
}
export function encodeChunk(c: ChunkPayload): Uint8Array {
  const head = new Uint8Array(24);
  const v = new DataView(head.buffer);
  v.setUint32(0, c.recordingId, true);
  v.setFloat64(4, c.startedAt, true);
  v.setUint32(12, c.total, true);
  v.setUint32(16, c.crc, true);
  v.setUint32(20, c.offset, true);
  return concatBytes([head, c.data]);
}
export function decodeChunk(p: Uint8Array): ChunkPayload | null {
  if (p.length < 24) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  return {
    recordingId: v.getUint32(0, true),
    startedAt: v.getFloat64(4, true),
    total: v.getUint32(12, true),
    crc: v.getUint32(16, true),
    offset: v.getUint32(20, true),
    data: p.slice(24),
  };
}

export interface ChunkAck {
  recordingId: number;
  /** Next byte the host wants. */
  next: number;
  /** The host has the whole file and its CRC matched, so the device may erase it. */
  done: boolean;
}
export function encodeChunkAck(a: ChunkAck): Uint8Array {
  const out = new Uint8Array(9);
  const v = new DataView(out.buffer);
  v.setUint32(0, a.recordingId, true);
  v.setUint32(4, a.next, true);
  out[8] = a.done ? 1 : 0;
  return out;
}
export function decodeChunkAck(p: Uint8Array): ChunkAck | null {
  if (p.length < 9) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  return { recordingId: v.getUint32(0, true), next: v.getUint32(4, true), done: p[8] === 1 };
}
