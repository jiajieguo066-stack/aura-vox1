// Hands microphone audio to the page in 10 ms slices of 16 kHz PCM.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Int16Array(160);
    this.n = 0;
  }
  process([input]) {
    for (const x of input[0] ?? []) {
      this.buf[this.n++] = Math.max(-32768, Math.min(32767, Math.round(x * 32767)));
      if (this.n === 160) {
        this.port.postMessage(this.buf.slice());
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('capture', Capture);
