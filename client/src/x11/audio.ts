// Dedicated real-time PCM audio receiver over /ws/audio using an inline
// AudioWorklet ring buffer (with AudioBufferSourceNode fallback on non-secure HTTP)
// plus a lightweight Web Audio synthesizer for X11 Bell (opcode 104 / XKB Bell).

const AUDIO_CODEC_PCM16LE = 0x01;
const WS_SESSION_PROTOCOL_PREFIX = 'x-svelte-sid.';

const WORKLET_SOURCE = `
class XSveltePcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = 16384;
    this.left = new Float32Array(this.cap);
    this.right = new Float32Array(this.cap);
    this.readPos = 0;
    this.writePos = 0;
    this.available = 0;
    this.primed = false;
    this.port.onmessage = (e) => {
      const msg = e.data;
      if (!msg) return;
      if (msg.type === 'reset') {
        this.readPos = 0;
        this.writePos = 0;
        this.available = 0;
        this.primed = false;
        return;
      }
      const pcm = msg.samples;
      const ch = msg.channels || 2;
      const frames = (pcm.length / ch) | 0;
      const scale = 1 / 32768;
      for (let i = 0; i < frames; i++) {
        const l = pcm[i * ch] * scale;
        const r = ch > 1 ? pcm[i * ch + 1] * scale : l;
        this.left[this.writePos] = l;
        this.right[this.writePos] = r;
        this.writePos = (this.writePos + 1) & (this.cap - 1);
      }
      this.available += frames;
      if (this.available > this.cap) {
        this.readPos = this.writePos;
        this.available = this.cap;
      }
      // Trim excess latency > 100 ms down to 50 ms so drift never accumulates
      if (this.available > 4800) {
        const drop = this.available - 2400;
        this.readPos = (this.readPos + drop) & (this.cap - 1);
        this.available -= drop;
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    const outR = out.length > 1 ? out[1] : null;
    const n = outL.length;

    if (!this.primed) {
      if (this.available < 960) {
        outL.fill(0);
        if (outR) outR.fill(0);
        return true;
      }
      this.primed = true;
    }

    if (this.available < n) {
      let i = 0;
      for (; i < this.available; i++) {
        outL[i] = this.left[this.readPos];
        if (outR) outR[i] = this.right[this.readPos];
        this.readPos = (this.readPos + 1) & (this.cap - 1);
      }
      for (; i < n; i++) {
        outL[i] = 0;
        if (outR) outR[i] = 0;
      }
      this.available = 0;
      this.primed = false;
      return true;
    }

    for (let i = 0; i < n; i++) {
      outL[i] = this.left[this.readPos];
      if (outR) outR[i] = this.right[this.readPos];
      this.readPos = (this.readPos + 1) & (this.cap - 1);
    }
    this.available -= n;
    return true;
  }
}
registerProcessor('x-svelte-pcm-player', XSveltePcmProcessor);
`;

export function deriveAudioWsUrl(x11WsUrl: string): string {
  try {
    const u = new URL(x11WsUrl, typeof window !== 'undefined' ? window.location.href : 'http://localhost');
    u.search = '';
    if (u.pathname.endsWith('/ws')) {
      u.pathname = `${u.pathname}/audio`;
    } else if (u.pathname.endsWith('/ws/')) {
      u.pathname = `${u.pathname}audio`;
    } else {
      u.pathname = `${u.pathname.replace(/\/+$/, '')}/ws/audio`;
    }
    return u.toString();
  } catch {
    const clean = x11WsUrl.split('?')[0].replace(/\/+$/, '');
    return clean.endsWith('/ws') ? `${clean}/audio` : `${clean}/ws/audio`;
  }
}

export class X11AudioClient {
  public connected = false;
  public muted = false;
  public unlocked = false;
  public onStateChange?: () => void;

  private ws: WebSocket | null = null;
  private activeUrl = '';
  private sessionId = '';
  private manualDisconnect = false;
  private destroyed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletBlobUrl: string | null = null;
  private workletInitializing = false;
  private workletFailed = false;
  private fallbackNextTime = 0;
  private sampleRate = 48000;

  private notify() {
    this.onStateChange?.();
  }

  private async ensureContext(sampleRate = this.sampleRate) {
    if (this.destroyed || typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      this.sampleRate = sampleRate;
      this.ctx = new AudioCtx({ sampleRate, latencyHint: 'interactive' });
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.muted ? 0 : 1;
      this.gainNode.connect(this.ctx.destination);
    }

    if (this.ctx.state === 'running') {
      this.unlocked = true;
    }

    if (!this.workletNode && !this.workletInitializing && !this.workletFailed && this.ctx.audioWorklet) {
      this.workletInitializing = true;
      try {
        const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
        this.workletBlobUrl = URL.createObjectURL(blob);
        await this.ctx.audioWorklet.addModule(this.workletBlobUrl);
        if (!this.destroyed && this.ctx && this.gainNode) {
          this.workletNode = new AudioWorkletNode(this.ctx, 'x-svelte-pcm-player', {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2],
          });
          this.workletNode.connect(this.gainNode);
        }
      } catch {
        this.workletFailed = true;
      } finally {
        this.workletInitializing = false;
      }
    }
  }

  public async unlock() {
    if (this.destroyed) return;
    await this.ensureContext();
    if (this.ctx && this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {}
    }
    const wasUnlocked = this.unlocked;
    this.unlocked = this.ctx?.state === 'running';
    if (this.unlocked !== wasUnlocked) this.notify();
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (this.gainNode) {
      this.gainNode.gain.value = muted ? 0 : 1;
    }
    if (muted) {
      this.workletNode?.port.postMessage({ type: 'reset' });
    } else {
      void this.unlock();
    }
    this.notify();
  }

  public playBell(percent = 0) {
    if (this.muted || this.destroyed || !this.ctx || this.ctx.state !== 'running' || !this.gainNode) return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const env = this.ctx.createGain();
      const vol = Math.max(0.05, Math.min(0.25, (percent > 0 ? percent / 100 : 0.4) * 0.25));
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, now);
      env.gain.setValueAtTime(vol, now);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
      osc.connect(env);
      env.connect(this.gainNode);
      osc.start(now);
      osc.stop(now + 0.08);
    } catch {}
  }

  public connect(audioWsUrl: string, sessionId = '') {
    if (this.destroyed || !audioWsUrl || typeof WebSocket === 'undefined') return;
    this.manualDisconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      if (this.activeUrl === audioWsUrl && this.sessionId === sessionId) return;
      this.disconnect();
      this.manualDisconnect = false;
    }

    this.activeUrl = audioWsUrl;
    this.sessionId = sessionId;

    const protocols = sessionId ? [`${WS_SESSION_PROTOCOL_PREFIX}${sessionId}`] : undefined;
    const socket = protocols ? new WebSocket(audioWsUrl, protocols) : new WebSocket(audioWsUrl);
    socket.binaryType = 'arraybuffer';
    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.connected = true;
      this.workletNode?.port.postMessage({ type: 'reset' });
      this.fallbackNextTime = 0;
      this.notify();
    };

    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.connected = false;
      this.notify();
      if (this.manualDisconnect || this.destroyed) return;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.connect(audioWsUrl, sessionId);
      }, 3000);
    };

    socket.onerror = () => {};

    socket.onmessage = (event) => {
      if (this.ws !== socket || this.muted) return;
      if (!(event.data instanceof ArrayBuffer) || event.data.byteLength <= 4) return;
      this.handleFrame(event.data);
    };
  }

  private handleFrame(buf: ArrayBuffer) {
    const view = new DataView(buf);
    const codec = view.getUint8(0);
    if (codec !== AUDIO_CODEC_PCM16LE) return;

    const rate = view.getUint16(1, false);
    const channels = view.getUint8(3) || 2;
    const pcmByteLen = buf.byteLength - 4;
    if (pcmByteLen < 2) return;

    if (!this.ctx) {
      void this.ensureContext(rate);
      return;
    }
    if (this.ctx.state !== 'running') return;

    // Copy into aligned Int16Array so it can be transferred to the AudioWorklet thread
    const samples = new Int16Array(pcmByteLen >> 1);
    const src = new Uint8Array(buf, 4);
    new Uint8Array(samples.buffer).set(src);

    if (this.workletNode) {
      this.workletNode.port.postMessage({ samples, channels }, [samples.buffer]);
      return;
    }

    // Fallback when AudioWorklet is unavailable (e.g. non-secure HTTP)
    const frames = (samples.length / channels) | 0;
    if (frames <= 0 || !this.gainNode) return;
    const audioBuf = this.ctx.createBuffer(channels, frames, rate);
    for (let ch = 0; ch < channels; ch++) {
      const dst = audioBuf.getChannelData(ch);
      for (let i = 0; i < frames; i++) {
        dst[i] = samples[i * channels + ch] / 32768;
      }
    }
    const srcNode = this.ctx.createBufferSource();
    srcNode.buffer = audioBuf;
    srcNode.connect(this.gainNode);
    const now = this.ctx.currentTime;
    if (this.fallbackNextTime < now || this.fallbackNextTime > now + 0.12) {
      this.fallbackNextTime = now + 0.02;
    }
    srcNode.start(this.fallbackNextTime);
    this.fallbackNextTime += frames / rate;
  }

  public disconnect() {
    this.manualDisconnect = true;
    this.activeUrl = '';
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close();
      } catch {}
    }
    this.workletNode?.port.postMessage({ type: 'reset' });
    this.connected = false;
    this.notify();
  }

  public destroy() {
    this.destroyed = true;
    this.disconnect();
    if (this.workletNode) {
      try {
        this.workletNode.disconnect();
      } catch {}
      this.workletNode = null;
    }
    if (this.gainNode) {
      try {
        this.gainNode.disconnect();
      } catch {}
      this.gainNode = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
      this.workletBlobUrl = null;
    }
  }
}
