import {
  ASSUMED, DryRunAgent, Hub, LocalAnalyzer, MemoryStore, newRecording, parseTranscript, SAMPLE_MEETINGS, VirtualHeadset,
  VoiceGate, VoiceSynth, VOICES, wavFile, type HubCommand, type HubState, type Recording, type Speaker,
} from '@aura/core';
import type { AuraClient } from './client.ts';

/**
 * The whole system inside one page: virtual headset, link protocol, hub and
 * library. The one stand-in is speech recognition, which returns the line the
 * demo is speaking, and only if the voice gate let the audio through.
 */
export class LocalClient implements AuraClient {
  readonly headset: VirtualHeadset;
  private readonly store = new MemoryStore();
  private readonly hub: Hub;
  private current: HubState;
  private linkUp = true;
  private line = '';
  private speakTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    this.store.setSetting('voice-template', JSON.stringify(sampleVoice()));
    this.headset = new VirtualHeadset({ send: (b) => { if (this.linkUp) this.hub.receive(b); } });
    this.hub = new Hub({
      store: this.store,
      agent: new DryRunAgent(1_800),
      analyzer: new LocalAnalyzer(),
      transcriber: {
        name: '演示台词',
        transcribe: async (audio) => [{ startMs: 0, endMs: audio.length / 32, speaker: '', text: this.line || '（演示录音，没有真实语音内容）' }],
      },
      toDevice: (b) => { if (this.linkUp) this.headset.receive(b); },
    });
    this.current = this.hub.state();
    this.hub.subscribe(() => { this.current = this.hub.state(); });
    this.headset.connect();
    void this.seed();
    // One timer, headset first: a throttled background tab must not look like a lost link.
    setInterval(() => {
      this.headset.tick();
      this.hub.tick();
    }, 20);
  }

  state(): HubState {
    return this.current;
  }
  subscribe(fn: () => void): () => void {
    return this.hub.subscribe(fn);
  }
  send(command: HubCommand): void {
    this.hub.command(command);
  }

  /** Speak a line near the headset. */
  say(line: string, who: Exclude<Speaker, 'nobody'>): number {
    const ms = Math.max(1_600, line.length * 170);
    this.line = line;
    this.headset.speaker = who;
    clearTimeout(this.speakTimer);
    this.speakTimer = setTimeout(() => { this.headset.speaker = 'nobody'; }, ms);
    return ms;
  }
  setLink(up: boolean): void {
    this.linkUp = up;
  }

  async list(query: string): Promise<Recording[]> {
    return query ? this.store.search(query) : this.store.list();
  }
  async importText(text: string): Promise<Recording> {
    const segments = parseTranscript(text);
    if (!segments.length) throw new Error('文字稿为空');
    const r = newRecording(`import-${Date.now()}`, Date.now(), 'import');
    this.store.put(r);
    return (await this.hub.attachTranscript(r.id, segments))!;
  }
  async uploadAudio(): Promise<Recording> {
    throw new Error('浏览器演示不使用真实麦克风');
  }
  async addTranscript(id: string, text: string): Promise<Recording> {
    const r = await this.hub.attachTranscript(id, parseTranscript(text));
    if (!r) throw new Error('没有找到');
    return r;
  }
  async setAction(id: string, index: number, done: boolean): Promise<Recording> {
    const r = this.hub.setActionDone(id, index, done);
    if (!r) throw new Error('没有找到');
    return r;
  }
  async remove(id: string): Promise<void> {
    if (!this.hub.removeRecording(id)) throw new Error('正在录音，不能删除');
  }
  async audio(id: string): Promise<Blob> {
    const pcm = this.store.readAudio(id);
    if (!pcm) throw new Error('没有音频');
    return new Blob([wavFile(pcm, ASSUMED.voiceSampleRateHz) as BlobPart], { type: 'audio/wav' });
  }

  private async seed(): Promise<void> {
    for (const [i, m] of SAMPLE_MEETINGS.entries()) {
      const r = newRecording(`sample-${i + 1}`, Date.now() - m.hoursAgo * 3_600_000, 'sample');
      this.store.put(r);
      await this.hub.attachTranscript(r.id, parseTranscript(m.transcript));
    }
  }
}

function sampleVoice(): number[] {
  const gate = new VoiceGate();
  const voice = new VoiceSynth(VOICES.wearer, 5);
  gate.beginEnrolment();
  for (let i = 0; i < 500; i++) {
    const f = voice.frame(true);
    gate.push(f.mic, f.vpu);
  }
  return gate.finishEnrolment();
}
