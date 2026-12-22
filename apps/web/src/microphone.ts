import { ASSUMED } from '@aura/core';

export interface Microphone {
  next(): { mic: Int16Array; vpu: Int16Array } | null;
  close(): void;
}

/**
 * Uses this computer's microphone as the headset. A laptop has no bone sensor,
 * so that channel is a low-passed copy: whoever is speaking counts as the wearer.
 */
export async function openMicrophone(): Promise<Microphone> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, autoGainControl: false, noiseSuppression: true } });
  const context = new AudioContext({ sampleRate: ASSUMED.voiceSampleRateHz });
  await context.audioWorklet.addModule('./capture.js');
  const node = new AudioWorkletNode(context, 'capture', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
  const queue: Int16Array[] = [];
  let a = 0;
  let b = 0;
  node.port.onmessage = (e: MessageEvent<Int16Array>) => {
    queue.push(e.data);
    // Never fall more than 200 ms behind live audio.
    if (queue.length > 20) queue.splice(0, queue.length - 5);
  };
  context.createMediaStreamSource(stream).connect(node);
  return {
    next() {
      const mic = queue.shift();
      if (!mic) return null;
      const vpu = mic.map((x) => {
        a += 0.33 * (x - a);
        b += 0.33 * (a - b);
        return Math.round(b);
      });
      return { mic, vpu };
    },
    close() {
      stream.getTracks().forEach((t) => t.stop());
      void context.close();
    },
  };
}
