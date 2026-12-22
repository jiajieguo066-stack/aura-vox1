import { wavFile, ASSUMED, type Segment, type Transcriber } from '@aura/core';

export interface TranscriberConfig {
  /** Full URL of an endpoint that accepts the common `audio/transcriptions` multipart form. */
  url: string;
  key?: string;
  model?: string;
}

interface VerboseReply {
  text?: string;
  segments?: { start: number; end: number; text: string; speaker?: string }[];
}

/** Speech recognition over HTTP: a local whisper.cpp or FunASR server, or a hosted service. */
export class HttpTranscriber implements Transcriber {
  readonly name: string;
  private readonly c: TranscriberConfig;

  constructor(config: TranscriberConfig) {
    this.c = config;
    this.name = new URL(config.url).host;
  }

  async transcribe(audio: Uint8Array, mimeType: string): Promise<Segment[]> {
    const pcm = mimeType === 'audio/pcm';
    const bytes = pcm ? wavFile(audio, ASSUMED.voiceSampleRateHz) : audio;
    const ext = pcm ? 'wav' : (mimeType.match(/^audio\/([a-z0-9]+)/)?.[1] ?? 'bin');
    const form = new FormData();
    form.set('file', new Blob([bytes as BlobPart], { type: pcm ? 'audio/wav' : mimeType }), `audio.${ext}`);
    form.set('response_format', 'verbose_json');
    if (this.c.model) form.set('model', this.c.model);
    const res = await fetch(this.c.url, {
      method: 'POST',
      body: form,
      headers: this.c.key ? { authorization: `Bearer ${this.c.key}` } : {},
      signal: AbortSignal.timeout(10 * 60_000),
    });
    if (!res.ok) throw new Error(`语音识别服务返回 ${res.status}`);
    const reply = (await res.json()) as VerboseReply;
    if (reply.segments?.length) {
      return reply.segments
        .map((s) => ({ startMs: s.start * 1000, endMs: s.end * 1000, speaker: s.speaker ?? '', text: s.text.trim() }))
        .filter((s) => s.text);
    }
    const text = reply.text?.trim();
    return text ? [{ startMs: 0, endMs: pcm ? audio.length / 32 : 0, speaker: '', text }] : [];
  }
}
