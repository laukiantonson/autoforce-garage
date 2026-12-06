// Mic capture -> 16 kHz mono WAV (base64), plus a live waveform. Works on Chrome, Safari, Firefox.
export class Recorder {
  constructor(canvas) { this.canvas = canvas; this.chunks = []; }
  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    src.connect(this.analyser);
    this.chunks = [];
    this.rec = new MediaRecorder(this.stream);
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.start();
    this.t0 = Date.now();
    this.draw();
  }
  draw() {
    if (!this.canvas || !this.analyser) return;
    const c = this.canvas, g = c.getContext('2d');
    const w = (c.width = c.clientWidth * devicePixelRatio), h = (c.height = c.clientHeight * devicePixelRatio);
    const buf = new Uint8Array(this.analyser.fftSize);
    this.analyser.getByteTimeDomainData(buf);
    g.clearRect(0, 0, w, h);
    const bars = 48, step = Math.floor(buf.length / bars);
    for (let i = 0; i < bars; i++) {
      let m = 0;
      for (let k = 0; k < step; k++) m = Math.max(m, Math.abs(buf[i * step + k] - 128));
      const bh = Math.max(3 * devicePixelRatio, (m / 128) * h * 1.6);
      g.fillStyle = '#b91c1c';
      const bw = w / bars - 3 * devicePixelRatio;
      g.beginPath();
      g.roundRect ? g.roundRect(i * (w / bars), (h - bh) / 2, bw, bh, 3) : g.rect(i * (w / bars), (h - bh) / 2, bw, bh);
      g.fill();
    }
    this.raf = requestAnimationFrame(() => this.draw());
  }
  async stop() {
    cancelAnimationFrame(this.raf);
    const done = new Promise((r) => (this.rec.onstop = r));
    this.rec.stop();
    await done;
    this.stream.getTracks().forEach((t) => t.stop());
    if (this.canvas) this.canvas.getContext('2d').clearRect(0, 0, this.canvas.width, this.canvas.height);
    const blob = new Blob(this.chunks, { type: this.rec.mimeType || 'audio/webm' });
    const arr = await blob.arrayBuffer();
    let decoded;
    try { decoded = await this.ctx.decodeAudioData(arr); } catch { decoded = null; }
    this.ctx.close();
    if (!decoded) return { b64: await toB64(blob), mime: (blob.type || 'audio/webm').split(';')[0], seconds: (Date.now() - this.t0) / 1000 };
    const wav = encodeWav(resample(decoded, 16000), 16000);
    return { b64: await toB64(new Blob([wav])), mime: 'audio/wav', seconds: decoded.duration };
  }
}

function resample(buf, rate) {
  const data = buf.getChannelData(0);
  const ratio = buf.sampleRate / rate;
  const out = new Float32Array(Math.floor(data.length / ratio));
  for (let i = 0; i < out.length; i++) out[i] = data[Math.floor(i * ratio)];
  return out;
}

function encodeWav(samples, rate) {
  const b = new ArrayBuffer(44 + samples.length * 2), v = new DataView(b);
  const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  return b;
}

export function toB64(blob) {
  return new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(blob); });
}

// Gemini TTS returns raw 16-bit PCM; wrap it so the browser can play it.
export function pcmToWavUrl(b64, mime) {
  const rate = Number((/rate=(\d+)/.exec(mime || '') || [])[1] || 24000);
  const bin = atob(b64), n = bin.length;
  const b = new ArrayBuffer(44 + n), v = new DataView(b);
  const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) v.setUint8(44 + i, bin.charCodeAt(i));
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
}

// Downscale a photo before upload.
export async function photoToB64(file, max = 1280) {
  const img = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
  return { b64: await toB64(blob), mime: 'image/jpeg' };
}

export function speakLocal(text, lang = 'hi-IN') {
  try {
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang; u.rate = 1.02;
    speechSynthesis.speak(u);
  } catch {}
}
