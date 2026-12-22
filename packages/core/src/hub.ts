import type { AgentAdapter } from './agent.ts';
import { labelSpeakers, type Analyzer, type Segment, type WearerSpan } from './analyze.ts';
import { bytesToPcm, concatBytes } from './bytes.ts';
import { ChunkReceiver } from './chunk-sync.ts';
import { GestureDetector, type Gesture } from './gesture.ts';
import {
  decodeAudio, decodeChunk, decodeKey, decodeStatus, encodeChunkAck, encodeFrame, FrameDecoder, FrameType, type Frame,
} from './protocol.ts';
import { AgentSession, type PressContext, type SessionView } from './session.ts';
import { ASSUMED, MODES, type Mode } from './spec.ts';
import { DeviceClock } from './device-clock.ts';
import { newRecording, type AuditEntry, type Recording, type Store } from './store.ts';
import { VoiceGate, type GateDecision } from './voice-gate.ts';

export interface Transcriber {
  readonly name: string;
  transcribe(audio: Uint8Array, mimeType: string): Promise<Segment[]>;
}

export interface HubOptions {
  store: Store;
  agent: AgentAdapter;
  analyzer: Analyzer;
  /** Used when `analyzer` throws, so a network fault never loses a meeting. */
  fallbackAnalyzer?: Analyzer;
  transcriber?: Transcriber | null;
  now?: () => number;
  /** Bytes to send to the headset. */
  toDevice?: (bytes: Uint8Array) => void;
}

export interface HubState {
  mode: Mode;
  link: { connected: boolean; lostFrames: number; corruptFrames: number };
  device: { battery: number; docked: boolean; flashUsed: number } | null;
  session: SessionView;
  listening: boolean;
  gate: { decision: GateDecision; similarity: number | null; level: number; enrolled: boolean; enrolling: boolean };
  recording: { id: string; startedAt: number; durationMs: number } | null;
  syncing: { recordingId: number; received: number }[];
  agent: { name: string; stop: AgentAdapter['stop'] };
  transcriber: string | null;
  analyzer: string;
  /** Bumped whenever the recording list changes, so clients know to refetch. */
  libraryRevision: number;
  audit: AuditEntry[];
}

/** Things a screen may ask for. Approving a step is deliberately absent: that takes the key. */
export type HubCommand =
  | { type: 'intent'; text: string }
  | { type: 'mode'; mode: Mode }
  | { type: 'hold' }
  | { type: 'kill' }
  | { type: 'record'; on: boolean }
  | { type: 'enrol'; on: boolean };

const MAX_UTTERANCE_MS = 30_000;

/** Joins the headset link, the voice gate, the agent session and the recording library. */
export class Hub {
  private readonly o: HubOptions;
  private readonly now: () => number;
  private readonly decoder = new FrameDecoder();
  private readonly gesture = new GestureDetector();
  private readonly gate = new VoiceGate();
  private readonly chunks: ChunkReceiver;
  readonly session: AgentSession;

  private mode: Mode = 'wear';
  private connected = false;
  private lastFrameAt = 0;
  private lostFrames = 0;
  private lastSeq: number | null = null;
  private outSeq = 0;
  private readonly clock = new DeviceClock();
  private keyIndex: number | null = null;
  private device: HubState['device'] = null;
  private pressed: PressContext | null = null;
  private pressedListening = false;
  private gateView: HubState['gate'] = { decision: 'silence', similarity: null, level: 0, enrolled: false, enrolling: false };

  private listening = false;
  private utterance: Uint8Array[] = [];
  private undecided: Uint8Array[] = [];
  private utteranceMs = 0;

  private live: Recording | null = null;
  private wearerSince: number | null = null;
  private libraryRevision = 0;

  private listeners = new Set<() => void>();
  private dirty = false;
  private levelsDirty = false;
  private levelsAt = 0;
  private recentAudit: AuditEntry[];

  constructor(options: HubOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
    this.recentAudit = options.store.auditLog(40);
    this.session = new AgentSession({
      agent: options.agent,
      now: this.now,
      changed: () => this.touch(),
      audit: (event, detail) => this.audit(event, detail),
    });
    const template = options.store.getSetting('voice-template');
    if (template) this.gate.loadTemplate(JSON.parse(template) as number[]);
    this.gateView.enrolled = this.gate.enrolled;
    const synced = JSON.parse(options.store.getSetting('synced-ids') ?? '[]') as number[];
    this.chunks = new ChunkReceiver((t) => {
      const r = newRecording(`flash-${t.recordingId}-${Math.round(t.startedAt)}`, t.startedAt, 'offline-sync');
      r.audioType = 'audio/pcm';
      r.durationMs = pcmMs(t.bytes.length);
      options.store.appendAudio(r.id, t.bytes);
      synced.push(t.recordingId);
      options.store.setSetting('synced-ids', JSON.stringify(synced));
      this.audit('sync', `离线录音 ${Math.round(r.durationMs / 1000)} 秒已取回`);
      void this.process(r);
    }, synced);
  }

  /* ---- clients ---- */

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  state(): HubState {
    return {
      mode: this.mode,
      link: { connected: this.connected, lostFrames: this.lostFrames, corruptFrames: this.decoder.corrupt },
      device: this.device ? { ...this.device } : null,
      session: this.session.view(),
      listening: this.listening,
      gate: { ...this.gateView },
      recording: this.live ? { id: this.live.id, startedAt: this.live.startedAt, durationMs: this.live.durationMs } : null,
      syncing: this.chunks.progress,
      agent: { name: this.o.agent.name, stop: this.o.agent.stop },
      transcriber: this.o.transcriber?.name ?? null,
      analyzer: this.o.analyzer.name,
      libraryRevision: this.libraryRevision,
      audit: [...this.recentAudit],
    };
  }

  command(c: HubCommand): void {
    switch (c.type) {
      case 'intent':
        void this.submit(c.text, '键入');
        break;
      case 'mode':
        this.setMode(c.mode);
        break;
      case 'hold':
        this.session.hold('hud');
        break;
      case 'kill':
        this.kill('HUD 急停');
        break;
      case 'record':
        if (c.on) this.startRecording();
        else this.stopRecording();
        break;
      case 'enrol':
        this.enrol(c.on);
        break;
    }
    this.touch();
  }

  /** Call about every 20 ms. */
  tick(): void {
    const now = this.now();
    if (this.connected && now - this.lastFrameAt > ASSUMED.linkLossMs) this.disconnected();
    const deviceNow = this.clock.at(now);
    if (deviceNow !== null) this.act(this.gesture.tick(deviceNow));
    // Meters change with every audio frame; ten updates a second is plenty.
    if (this.dirty || (this.levelsDirty && now - this.levelsAt >= 100)) {
      this.dirty = this.levelsDirty = false;
      this.levelsAt = now;
      for (const fn of [...this.listeners]) fn();
    }
  }

  /* ---- headset ---- */

  receive(bytes: Uint8Array): void {
    for (const f of this.decoder.push(bytes)) this.frame(f);
  }

  /** The transport closed, or went silent for longer than the link-loss limit. */
  disconnected(): void {
    if (!this.connected) return;
    this.connected = false;
    this.lastSeq = null;
    this.keyIndex = null;
    this.clock.reset();
    // A press cut off by the dropout must not turn into consent after reconnecting.
    this.gesture.reset();
    this.pressed = null;
    this.audit('link', '耳机链路中断');
    // Without a working stop key nothing may keep running.
    this.session.hold('link-lost');
    this.cancelListening();
    this.stopRecording();
    this.touch();
  }

  private frame(f: Frame): void {
    const now = this.now();
    if (!this.connected) {
      this.connected = true;
      this.audit('link', '耳机已连接');
      this.touch();
    }
    this.lastFrameAt = now;
    if (this.lastSeq !== null) {
      const gap = (f.seq - this.lastSeq - 1) & 0xffff;
      if (gap < 0x8000) this.lostFrames += gap;
    }
    this.lastSeq = f.seq;
    const deviceTime = this.clock.sample(f.time, now);

    switch (f.type) {
      case FrameType.hello:
      case FrameType.status: {
        const s = decodeStatus(f.payload);
        if (!s) return;
        const seated = s.docked && !this.device?.docked;
        this.device = { battery: s.battery, docked: s.docked, flashUsed: s.flashUsed };
        // Presses made while disconnected are history, not commands.
        if (this.keyIndex === null || f.type === FrameType.hello) this.keyIndex = s.pressCount * 2;
        if (seated && !this.session.active) this.setMode('record');
        this.touch();
        return;
      }
      case FrameType.key: {
        const k = decodeKey(f.payload);
        if (k) this.key(k.down, k.count, deviceTime);
        return;
      }
      case FrameType.audio: {
        const a = decodeAudio(f.payload);
        if (a) this.audio(a.mic, a.vpu);
        return;
      }
      case FrameType.chunk: {
        const c = decodeChunk(f.payload);
        if (c) this.send(FrameType.chunkAck, encodeChunkAck(this.chunks.push(c)));
        this.touch();
      }
    }
  }

  /**
   * Each edge has an index: 2n-1 for press n, 2n for its release. Repeats are
   * dropped by index, and a skipped index is an edge that was lost on air, so
   * it is replayed. A stop press must not depend on one packet.
   */
  private key(down: boolean, count: number, t: number): void {
    const last = this.keyIndex ?? count * 2 - 2;
    const base = last - (last % 0x20000);
    let index = base + count * 2 - (down ? 1 : 0);
    if (index < last - 0x10000) index += 0x20000;
    if (index <= last) return;
    // More than a double press missing carries no extra meaning.
    for (let i = Math.max(last + 1, index - 3); i <= index; i++) {
      // Space replayed edges just past the debounce so they register.
      const at = t - (index - i) * (ASSUMED.debounceMs + 1);
      this.act(this.gesture.edge(i % 2 === 1, at));
    }
    this.keyIndex = index;
  }

  private act(gestures: Gesture[]): void {
    for (const g of gestures) {
      switch (g) {
        case 'press':
          this.pressed = this.session.pressContext();
          this.pressedListening = this.listening;
          // Freeze first, work out what the press meant afterwards.
          this.session.hold('press');
          break;
        case 'double':
          this.doublePress();
          break;
        case 'long':
          this.longPress();
          break;
        case 'single':
          this.singlePress();
          break;
      }
    }
    if (gestures.length) this.touch();
  }

  private singlePress(): void {
    const ctx = this.pressed;
    if (!ctx) return;
    switch (ctx.state) {
      case 'killed':
        this.session.rearm(ctx);
        return;
      case 'held':
        if (this.connected) this.session.resume();
        return;
      case 'confirm':
        // The press itself froze the session; lift that before consenting.
        this.session.resume();
        this.session.approve(ctx);
        return;
      case 'planning':
      case 'running':
        // Stays frozen: one press means pause.
        return;
      case 'idle':
        break;
    }
    if (this.mode === 'record') {
      if (this.live) this.stopRecording();
      else this.startRecording();
    } else if (this.mode === 'command') {
      if (this.pressedListening) void this.commitUtterance();
      else this.startListening();
    }
  }

  private doublePress(): void {
    if (this.session.active || this.mode === 'command') this.kill('耳机双击急停');
    else if (this.live) {
      this.live.marks.push(this.live.durationMs);
      this.audit('mark', `${Math.round(this.live.durationMs / 1000)} 秒处标记`);
    }
  }

  private longPress(): void {
    // Mode changes are refused while an agent could act, so the key keeps one meaning.
    if (this.session.active || this.session.state === 'killed') return;
    this.setMode(MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]!);
  }

  private async submit(text: string, source: string): Promise<void> {
    if (!this.connected) {
      this.audit('intent-refused', '耳机未连接，没有可用的急停键');
      return;
    }
    await this.session.submit(text, source);
  }

  private kill(reason: string): void {
    this.cancelListening();
    this.session.kill(reason);
  }

  private setMode(mode: Mode): void {
    if (mode === this.mode || this.session.active) return;
    if (this.mode === 'record') this.stopRecording();
    this.cancelListening();
    this.mode = mode;
    this.audit('mode', mode);
    this.send(FrameType.setMode, Uint8Array.of(MODES.indexOf(mode)));
    this.touch();
  }

  private send(type: number, payload: Uint8Array): void {
    this.o.toDevice?.(encodeFrame({ type, seq: this.outSeq++, time: this.now() % 2 ** 32, payload }));
  }

  /* ---- audio ---- */

  private audio(mic: Uint8Array, vpu: Uint8Array): void {
    const r = this.gate.push(bytesToPcm(mic), bytesToPcm(vpu));
    const enrolling = this.gateView.enrolling;
    this.gateView = { ...r, enrolled: this.gate.enrolled, enrolling };
    const ms = pcmMs(mic.length);
    if (this.live) {
      const at = this.live.durationMs;
      this.o.store.appendAudio(this.live.id, mic);
      this.live.durationMs += ms;
      const wearer = r.decision === 'wearer' || (r.decision === 'pending' && !this.gate.enrolled);
      if (wearer && this.wearerSince === null) this.wearerSince = at;
      if (!wearer) this.closeSpan(at);
    }
    if (this.listening) {
      this.utteranceMs += ms;
      // Nothing reaches the recogniser until the gate has recognised the wearer;
      // the undecided lead-in is kept so the first syllables are not clipped.
      if (r.decision === 'wearer') {
        this.utterance.push(...this.undecided, mic);
        this.undecided = [];
      } else if (r.decision === 'pending') this.undecided.push(mic);
      else this.undecided = [];
      if (this.utteranceMs >= MAX_UTTERANCE_MS) void this.commitUtterance();
    }
    this.levelsDirty = true;
  }

  private startListening(): void {
    if (!this.gate.enrolled) {
      this.audit('voice', '尚未录入声纹，语音指令不可用');
      return;
    }
    this.listening = true;
    this.utterance = [];
    this.undecided = [];
    this.utteranceMs = 0;
  }

  private cancelListening(): void {
    this.listening = false;
    this.utterance = [];
    this.undecided = [];
  }

  private async commitUtterance(): Promise<void> {
    const pcm = concatBytes(this.utterance);
    this.cancelListening();
    this.touch();
    const epoch = this.session.view().epoch;
    if (pcmMs(pcm.length) < 300) {
      this.audit('voice', '没有听到佩戴者的有效语音，未执行');
      return;
    }
    if (!this.o.transcriber) {
      this.audit('voice', '未配置语音识别服务，请在 HUD 中键入指令');
      return;
    }
    try {
      const text = (await this.o.transcriber.transcribe(pcm, 'audio/pcm')).map((s) => s.text).join('');
      // A kill during recognition must also cancel the words being recognised.
      if (epoch !== this.session.view().epoch || this.session.state !== 'idle') return;
      await this.submit(text, '语音');
    } catch (e) {
      this.audit('voice', `识别失败：${message(e)}`);
    }
  }

  private enrol(on: boolean): void {
    if (on) {
      this.gate.beginEnrolment();
      this.gateView.enrolling = true;
      return;
    }
    if (!this.gateView.enrolling) return;
    this.gateView.enrolling = false;
    try {
      this.o.store.setSetting('voice-template', JSON.stringify(this.gate.finishEnrolment()));
      this.gateView.enrolled = true;
      this.audit('enrol', '声纹已录入，仅保存在本机');
    } catch (e) {
      this.audit('enrol', message(e));
    }
  }

  /* ---- recordings ---- */

  private startRecording(): void {
    if (this.live || !this.connected) return;
    const at = this.now();
    this.live = newRecording(`live-${at}`, at, 'live');
    this.live.audioType = 'audio/pcm';
    this.wearerSince = null;
    this.o.store.put(this.live);
    this.audit('record', '开始录音');
    this.libraryChanged();
  }

  private stopRecording(): void {
    const r = this.live;
    if (!r) return;
    this.closeSpan(r.durationMs);
    this.live = null;
    this.audit('record', `录音结束，${Math.round(r.durationMs / 1000)} 秒`);
    void this.process(r);
  }

  private closeSpan(at: number): void {
    if (this.wearerSince !== null && this.live) this.live.wearerSpans.push({ startMs: this.wearerSince, endMs: at });
    this.wearerSince = null;
  }

  /** Finish recordings that a crash or restart interrupted. */
  recover(): void {
    for (const r of this.o.store.list()) {
      if (r.status !== 'recording' && r.status !== 'transcribing') continue;
      if (r.id === this.live?.id) continue;
      if (r.audioType === 'audio/pcm') r.durationMs = pcmMs(this.o.store.readAudio(r.id)?.length ?? 0);
      void this.process(r);
    }
  }

  /** Transcribe if a recogniser is configured, then analyse. */
  async process(r: Recording): Promise<void> {
    const audio = r.audioType ? this.o.store.readAudio(r.id) : null;
    if (!this.o.transcriber || !audio?.length) {
      r.status = 'needs-transcript';
      r.note = audio?.length ? '未配置语音识别服务，可粘贴文字稿生成纪要' : '没有音频内容';
      this.save(r);
      return;
    }
    r.status = 'transcribing';
    this.save(r);
    try {
      const segments = await this.o.transcriber.transcribe(audio, r.audioType!);
      await this.attachTranscript(r.id, segments);
    } catch (e) {
      const current = this.o.store.get(r.id);
      if (!current) return;
      current.status = 'needs-transcript';
      current.note = `识别失败：${message(e)}`;
      this.save(current);
    }
  }

  async attachTranscript(id: string, segments: Segment[]): Promise<Recording | null> {
    const r = this.o.store.get(id);
    if (!r) return null;
    r.segments = labelSpeakers(segments, r.wearerSpans);
    r.durationMs = Math.max(r.durationMs, r.segments.at(-1)?.endMs ?? 0);
    r.note = null;
    try {
      r.analysis = await this.o.analyzer.analyze(r.segments, r.startedAt);
    } catch (e) {
      if (!this.o.fallbackAnalyzer) throw e;
      r.analysis = await this.o.fallbackAnalyzer.analyze(r.segments, r.startedAt);
      r.note = `${this.o.analyzer.name} 分析不可用，已改用本地规则：${message(e)}`;
    }
    // It may have been deleted while the analyser was working.
    if (!this.o.store.get(id)) return null;
    r.status = 'ready';
    this.save(r);
    return r;
  }

  setActionDone(id: string, index: number, done: boolean): Recording | null {
    const r = this.o.store.get(id);
    const action = r?.analysis?.actions[index];
    if (!r || !action) return null;
    action.done = done;
    this.save(r);
    return r;
  }

  removeRecording(id: string): boolean {
    if (this.live?.id === id || !this.o.store.get(id)) return false;
    this.o.store.remove(id);
    this.audit('delete', id);
    this.libraryChanged();
    return true;
  }

  private save(r: Recording): void {
    this.o.store.put(r);
    this.libraryChanged();
  }

  private libraryChanged(): void {
    this.libraryRevision++;
    this.touch();
  }

  private audit(event: string, detail: string): void {
    const entry = { at: this.now(), event, detail };
    this.o.store.audit(entry);
    this.recentAudit = [entry, ...this.recentAudit].slice(0, 40);
    this.touch();
  }

  private touch(): void {
    this.dirty = true;
  }
}

export const pcmMs = (bytes: number) => (bytes / 2 / ASSUMED.voiceSampleRateHz) * 1000;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
