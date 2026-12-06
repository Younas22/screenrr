// AudioWorklet noise gate: jab aap bol nahi rahe hote, background hiss/fan noise ko dabata hai.
// Full mute nahi karta (floor ~ -30 dB) taa ke awaaz natural lage.
class NoiseGate extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "threshold", defaultValue: -50, minValue: -100, maxValue: 0 },
      { name: "enabled", defaultValue: 1, minValue: 0, maxValue: 1 }
    ];
  }

  constructor() {
    super();
    this.gain = 1;
    this.holdSamples = 0;
    this.isOpen = true;
    this.attack = 1 - Math.exp(-1 / (sampleRate * 0.004)); // 4 ms khulna
    this.release = 1 - Math.exp(-1 / (sampleRate * 0.12)); // 120 ms band hona
    this.holdTime = Math.floor(sampleRate * 0.25);         // 250 ms hold (words ke end na katein)
    this.floor = 0.03;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true;

    const enabled = parameters.enabled[0] >= 0.5;
    const openThr = Math.pow(10, parameters.threshold[0] / 20);
    const closeThr = openThr * 0.6; // hysteresis: chatter se bachne ke liye

    const n = input[0].length;
    let sum = 0;
    for (let ch = 0; ch < input.length; ch++) {
      const d = input[ch];
      for (let i = 0; i < n; i++) sum += d[i] * d[i];
    }
    const rms = Math.sqrt(sum / (n * input.length));

    if (!enabled) {
      this.isOpen = true;
    } else if (rms > openThr) {
      this.isOpen = true;
      this.holdSamples = this.holdTime;
    } else if (rms < closeThr) {
      this.holdSamples = Math.max(0, this.holdSamples - n);
      if (this.holdSamples === 0) this.isOpen = false;
    }

    const target = this.isOpen ? 1 : this.floor;
    for (let i = 0; i < n; i++) {
      const coef = target > this.gain ? this.attack : this.release;
      this.gain += (target - this.gain) * coef;
      for (let ch = 0; ch < output.length; ch++) {
        const src = input[Math.min(ch, input.length - 1)];
        output[ch][i] = src[i] * this.gain;
      }
    }
    return true;
  }
}

registerProcessor("noise-gate", NoiseGate);

// Level tap: measures the loudness (RMS) of what is being recorded, 20 times per second, on the audio
// thread (never slowed down when the tab is in the background). Used to draw the sound waveform in
// the editor instantly, without reading the whole video file back.
class LevelTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false; this.sum = 0; this.count = 0; this.block = Math.round(sampleRate / 20);
    this.port.onmessage = (e) => { if (e.data === "on") this.on = true; else if (e.data === "off") this.on = false; else if (e.data === "reset") { this.sum = 0; this.count = 0; } };
  }
  process(inputs) {
    const input = inputs[0];
    if (!this.on || !input || !input.length) return true;
    const n = input[0].length;
    let sq = 0;
    for (let ch = 0; ch < input.length; ch++) { const d = input[ch]; for (let i = 0; i < n; i++) sq += d[i] * d[i]; }
    this.sum += sq / input.length;
    this.count += n;
    if (this.count >= this.block) { this.port.postMessage(Math.sqrt(this.sum / this.count)); this.sum = 0; this.count = 0; }
    return true;
  }
}
registerProcessor("level-tap", LevelTap);
