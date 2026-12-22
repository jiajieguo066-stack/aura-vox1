import { crc32, pcmToBytes } from './bytes.ts';
import {
  decodeChunkAck, encodeAudio, encodeChunk, encodeFrame, encodeKey, encodeStatus, FrameDecoder, FrameType,
} from './protocol.ts';
import { ASSUMED, BRIEF, MODES, type Mode } from './spec.ts';
import { silentFrame, VoiceSynth, VOICES } from './voice-synth.ts';

export type Speaker = 'nobody' | keyof typeof VOICES;

export interface VirtualHeadsetOptions {
  send: (bytes: Uint8Array) => void;
  now?: () => number;
  /** Fraction of frames dropped on air. */
  loss?: number;
  random?: () => number;
}

const CHUNK_BYTES = 2_048;

/**
 * Stands in for the firmware: speaks the real link protocol, so everything
 * above the radio runs unchanged when hardware arrives.
 */
export class VirtualHeadset {
  mode: Mode = 'wear';
  battery = 86;
  docked = false;
  loss: number;
  /** Who is talking near the headset. Only `wearer` moves the bone sensor. */
  speaker: Speaker = 'nobody';
  /** Real microphone samples to use for the wearer in place of the synthetic voice. */
  micSource: (() => { mic: Int16Array; vpu: Int16Array } | null) | null = null;
  streaming = true;

  private readonly o: VirtualHeadsetOptions;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly decoder = new FrameDecoder();
  private readonly voices = { wearer: new VoiceSynth(VOICES.wearer, 11), colleague: new VoiceSynth(VOICES.colleague, 23) };
  private seq = 0;
  private presses = 0;
  private lastBeat = -Infinity;
  private lastStatus = -Infinity;
  private audioAt: number | null = null;
  private flash = new Map<number, { startedAt: number; bytes: Uint8Array; crc: number }>();

  constructor(options: VirtualHeadsetOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.loss = options.loss ?? 0;
  }

  get flashUsed(): number {
    let n = 0;
    for (const f of this.flash.values()) n += f.bytes.length;
    return n;
  }
  get flashFree(): number {
    return BRIEF.flashBytes - this.flashUsed;
  }

  connect(): void {
    this.transmit(FrameType.hello, this.status());
    this.requestSync();
  }

  key(down: boolean): void {
    if (down) this.presses++;
    const payload = encodeKey({ down, count: this.presses });
    for (let i = 0; i < ASSUMED.keyRepeats; i++) this.transmit(FrameType.key, payload);
  }

  /** Store a recording as if it had been made away from the host. */
  recordOffline(id: number, startedAt: number, pcm: Int16Array): void {
    const bytes = pcmToBytes(pcm);
    this.flash.set(id, { startedAt, bytes, crc: crc32(bytes) });
  }

  /** Offer the first chunk of every stored recording; acks pull the rest. */
  requestSync(): void {
    for (const id of this.flash.keys()) this.sendChunk(id, 0);
  }

  receive(bytes: Uint8Array): void {
    for (const f of this.decoder.push(bytes)) {
      if (f.type === FrameType.setMode) this.mode = MODES[f.payload[0] ?? -1] ?? this.mode;
      if (f.type === FrameType.chunkAck) {
        const ack = decodeChunkAck(f.payload);
        if (!ack || !this.flash.has(ack.recordingId)) continue;
        if (ack.done) this.flash.delete(ack.recordingId);
        else this.sendChunk(ack.recordingId, ack.next);
      }
    }
  }

  /** Call about every 10-20 ms. Emits heartbeats, status and any audio that is due. */
  tick(): void {
    const t = this.now();
    if (t - this.lastBeat >= ASSUMED.heartbeatMs) {
      this.lastBeat = t;
      this.transmit(FrameType.heartbeat, new Uint8Array(0));
    }
    if (t - this.lastStatus >= 1_000) {
      this.lastStatus = t;
      this.transmit(FrameType.status, this.status());
    }
    if (!this.streaming) {
      this.audioAt = null;
      return;
    }
    // After a stall (a hidden browser tab), skip ahead instead of bursting.
    if (this.audioAt === null || t - this.audioAt > 500) this.audioAt = t;
    while (this.audioAt < t) {
      this.audioAt += ASSUMED.voiceFrameMs;
      const { mic, vpu } = this.voiceFrame();
      this.transmit(FrameType.audio, encodeAudio({ mic: pcmToBytes(mic), vpu: pcmToBytes(vpu) }));
    }
  }

  private voiceFrame(): { mic: Int16Array; vpu: Int16Array } {
    if (this.speaker === 'nobody') return this.micSource?.() ?? silentFrame();
    return this.voices[this.speaker].frame(this.speaker === 'wearer');
  }

  private status(): Uint8Array {
    return encodeStatus({
      battery: this.battery, mode: this.mode, docked: this.docked, flashUsed: this.flashUsed, pressCount: this.presses,
    });
  }

  private sendChunk(id: number, offset: number): void {
    const f = this.flash.get(id);
    if (!f) return;
    this.transmit(FrameType.chunk, encodeChunk({
      recordingId: id, startedAt: f.startedAt, total: f.bytes.length, crc: f.crc, offset,
      data: f.bytes.slice(offset, offset + CHUNK_BYTES),
    }));
  }

  private transmit(type: number, payload: Uint8Array): void {
    const bytes = encodeFrame({ type, seq: this.seq++, time: this.now() % 2 ** 32, payload });
    if (this.random() >= this.loss) this.o.send(bytes);
  }
}
