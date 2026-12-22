import {
  Hub, LocalAnalyzer, MemoryStore, VirtualHeadset, type AgentAdapter, type HubOptions, type PlannedStep, splitIntent, VoiceSynth, VOICES, pcmToBytes, VoiceGate,
} from '../src/index.ts';

/** Agent whose steps finish only when the test says so. */
export class ManualAgent implements AgentAdapter {
  readonly name = 'manual';
  readonly stop = 'immediate' as const;
  calls: string[] = [];
  finish: (() => void) | null = null;
  async plan(intent: string): Promise<PlannedStep[]> {
    return splitIntent(intent).map((title) => ({ title }));
  }
  execute(step: PlannedStep, signal: AbortSignal): Promise<void> {
    this.calls.push(`run ${step.title}`);
    return new Promise((resolve, reject) => {
      this.finish = resolve;
      signal.addEventListener('abort', () => reject(signal.reason));
    });
  }
  hold(): void {
    this.calls.push('hold');
  }
  resume(): void {
    this.calls.push('resume');
  }
  kill(): void {
    this.calls.push('kill');
  }
}

/** Lets promise chains settle without moving the fake clock. */
export const settle = () => new Promise<void>((r) => setImmediate(r));

export function rig(options: Partial<HubOptions> & { loss?: number; random?: () => number; skewPpm?: number; delay?: number } = {}) {
  let t = 1_000_000;
  const now = () => t;
  const deviceNow = () => t * (1 + (options.skewPpm ?? 0) / 1e6);
  const agent = (options.agent as ManualAgent | undefined) ?? new ManualAgent();
  const store = options.store ?? new MemoryStore();
  let linkUp = true;
  const queue: { at: number; bytes: Uint8Array }[] = [];
  const headset = new VirtualHeadset({
    now: deviceNow,
    loss: options.loss ?? 0,
    random: options.random,
    send: (bytes) => {
      if (linkUp) queue.push({ at: t + (options.delay ?? 0), bytes });
    },
  });
  headset.streaming = false;
  const hub = new Hub({
    ...options, store, agent, now, analyzer: options.analyzer ?? new LocalAnalyzer(),
    toDevice: (b) => { if (linkUp) headset.receive(b); },
  });
  const deliver = () => {
    while (queue.length && queue[0]!.at <= t) hub.receive(queue.shift()!.bytes);
  };
  const run = async (ms: number) => {
    for (let i = 0; i < ms; i += 10) {
      t += 10;
      headset.tick();
      deliver();
      hub.tick();
      if (i % 50 === 0) await settle();
    }
    await settle();
  };
  const press = async (hold = 60) => {
    headset.key(true);
    deliver();
    await run(hold);
    headset.key(false);
    deliver();
    await settle();
  };
  headset.connect();
  deliver();
  return {
    hub, headset, agent, store, run, press, deliver, now,
    state: () => hub.state(),
    link: (up: boolean) => { linkUp = up; queue.length = 0; },
    skip: (ms: number) => { t += ms; },
  };
}

export function enrolledTemplate(): string {
  const gate = new VoiceGate();
  const voice = new VoiceSynth(VOICES.wearer, 5);
  gate.beginEnrolment();
  for (let i = 0; i < 600; i++) {
    const f = voice.frame(true);
    gate.push(f.mic, f.vpu);
  }
  return JSON.stringify(gate.finishEnrolment());
}

export const voicePcm = (seconds: number) => {
  const v = new VoiceSynth(VOICES.wearer, 3);
  const parts: number[] = [];
  for (let i = 0; i < seconds * 100; i++) parts.push(...v.frame(true).mic);
  return Int16Array.from(parts);
};
export { pcmToBytes };
