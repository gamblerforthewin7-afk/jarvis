import { downsample, encodeWav, makeAnalyser, readLevel } from './audio.ts';
import type { AudioSource } from './types.ts';

const PREROLL_MS = 320;
const HANGOVER_MS = 520;
const MIN_VOICED_MS = 300;
const MAX_SPEECH_MS = 45_000;

export interface Segment { wav: ArrayBuffer; ms: number; voicedMs: number; endedAt: number }

/** Microphone capture with speech detection. Nothing leaves this class except finished speech segments. */
export class Mic implements AudioSource {
  analyser: AnalyserNode | null = null;
  onStart: () => void = () => {};
  /** null means the sound was too short to be speech. */
  onEnd: (segment: Segment | null) => void = () => {};
  /** While JARVIS speaks, demand a louder sound, so any residual echo cannot interrupt him. */
  guarded = false;
  /** How long a sound must last before it counts as speech. */
  onsetMs = 100;

  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private muted = false;
  private held = false;
  private speaking = false;
  private floor = 0.004;
  private onset = 0;
  private voiced = 0;
  private silence = 0;
  private total = 0;
  private lastVoice = 0;
  private blocks: Float32Array[] = [];
  private buf = new Float32Array(512);

  get inSpeech() { return this.speaking; }
  get running() { return !!this.stream && !this.muted; }
  level() { return this.muted ? 0 : readLevel(this.analyser, this.buf, 7); }

  async start() {
    if (this.stream) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    const ctx = new AudioContext();
    await ctx.audioWorklet.addModule('/mic-worklet.js');
    const source = ctx.createMediaStreamSource(stream);
    const rumble = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 110 });
    const tap = new AudioWorkletNode(ctx, 'mic-tap', { numberOfOutputs: 0 });
    this.analyser = makeAnalyser(ctx);
    source.connect(rumble);
    rumble.connect(this.analyser);
    rumble.connect(tap);
    tap.port.onmessage = (e: MessageEvent<Float32Array>) => this.frame(e.data);
    stream.getAudioTracks()[0]!.onended = () => { this.stream = null; this.reset(); };
    await ctx.resume();
    this.ctx = ctx;
    this.stream = stream;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.stream?.getAudioTracks().forEach((t) => { t.enabled = !muted; });
    if (muted) this.reset();
  }

  /** Push to talk: records from press to release, whatever the detector thinks. */
  hold(on: boolean) {
    if (on === this.held || !this.running) return;
    this.held = on;
    if (on) {
      if (!this.speaking) this.begin();
    } else if (this.speaking) this.finish(true);
  }

  /** Forgets anything in progress without reporting it. */
  reset() {
    this.speaking = this.held = false;
    this.onset = this.voiced = this.silence = this.total = 0;
    this.blocks = [];
  }

  private begin() {
    this.speaking = true;
    this.voiced = this.onset;
    this.silence = this.total = 0;
    this.lastVoice = performance.now();
    this.onStart();
  }

  private finish(force: boolean) {
    const rate = this.ctx!.sampleRate;
    const joined = new Float32Array(this.blocks.reduce((n, b) => n + b.length, 0));
    let at = 0;
    for (const b of this.blocks) { joined.set(b, at); at += b.length; }
    const { voiced, lastVoice } = this;
    this.reset();
    if (voiced < MIN_VOICED_MS && !(force && joined.length > rate * 0.3)) return this.onEnd(null);
    this.onEnd({
      wav: encodeWav(downsample(joined, rate, 16_000), Math.min(rate, 16_000)),
      ms: (joined.length / rate) * 1000, voicedMs: voiced, endedAt: force ? performance.now() : lastVoice,
    });
  }

  private frame(block: Float32Array) {
    if (this.muted) return;
    const ms = (block.length / this.ctx!.sampleRate) * 1000;
    let sum = 0;
    for (const v of block) sum += v * v;
    const rms = Math.sqrt(sum / block.length);

    const threshold = this.guarded ? Math.max(0.022, this.floor * 5) : Math.max(0.009, this.floor * 3.2);
    const loud = rms > (this.speaking ? threshold * 0.6 : threshold);
    // The noise floor falls quickly and rises slowly, so speech itself does not raise it much.
    if (!this.speaking || !loud) this.floor += (rms - this.floor) * (rms < this.floor ? 0.15 : 0.004);

    this.blocks.push(block);
    if (!this.speaking) {
      this.onset = loud ? this.onset + ms : Math.max(0, this.onset - ms * 1.5);
      const keep = Math.ceil((PREROLL_MS + this.onsetMs) / ms);
      if (this.blocks.length > keep) this.blocks.splice(0, this.blocks.length - keep);
      if (this.onset >= this.onsetMs) this.begin();
      return;
    }
    this.total += ms;
    if (loud) {
      this.voiced += ms;
      this.silence = 0;
      this.lastVoice = performance.now();
    } else this.silence += ms;
    if ((!this.held && this.silence >= HANGOVER_MS) || this.total >= MAX_SPEECH_MS) this.finish(this.held);
  }
}
