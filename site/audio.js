// Audio helpers that run in the browser: decode any audio file to 16 kHz mono,
// find quiet places to cut it, and package each part small enough to send to Gemini.
//
// Packaging: Opus in an Ogg file (32 kbps, ~2.4 MB per 10 minutes) using the
// browser's built-in encoder (WebCodecs), in 20-minute parts (~4.8 MB). Browsers
// without it get plain WAV in shorter parts instead (~7.7 MB per 4 minutes).

export const SAMPLE_RATE = 16000;

// decodeAudioData unpacks the whole file at its own rate (44.1 kHz stereo floats)
// before resampling, so a 1¾-hour shiur needs ~2.2 GB at once and Chrome refuses.
// Long MP3s are therefore decoded a few minutes at a time: an MP3 is a chain of
// independent frames, so it can be cut at any frame header.
const MP3_PIECE_SEC = 300;

export async function decodeToMono(arrayBuffer) {
  const mp3 = mp3Info(arrayBuffer);
  if (mp3) {
    const pieceBytes = Math.max(1 << 20, Math.min(16 << 20, mp3.bytesPerSec * MP3_PIECE_SEC));
    if (arrayBuffer.byteLength - mp3.start > 2 * pieceBytes) return decodeMp3InPieces(arrayBuffer, mp3.start, pieceBytes);
  }
  try {
    return await decodeWhole(arrayBuffer.slice(0)); // a copy: decodeAudioData takes it over
  } catch (e) {
    if (mp3) return decodeMp3InPieces(arrayBuffer, mp3.start, 1 << 20);
    throw e;
  }
}

async function decodeWhole(arrayBuffer) {
  const ctx = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const buf = await ctx.decodeAudioData(arrayBuffer); // resampled to 16 kHz
  if (buf.numberOfChannels === 1) return buf.getChannelData(0);
  const out = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < ch.length; i++) out[i] += ch[i];
  }
  const n = buf.numberOfChannels;
  for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

async function decodeMp3InPieces(arrayBuffer, start, pieceBytes) {
  const b = new Uint8Array(arrayBuffer);
  const cuts = [0];   // the first piece keeps any ID3 tag in front of the audio
  for (let pos = start + pieceBytes; pos < b.length - pieceBytes / 4; pos += pieceBytes) {
    const at = nextFrame(b, pos);
    if (at < 0) break;
    cuts.push(at);
    pos = at;
  }
  cuts.push(b.length);

  const parts = [];
  let total = 0;
  for (let k = 0; k < cuts.length - 1; k++) {
    const part = await decodeWhole(arrayBuffer.slice(cuts[k], cuts[k + 1]));
    parts.push(part);
    total += part.length;
  }
  const out = new Float32Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ------------------------------------------------------------- MP3 frames

const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];   // MPEG-1 layer III
const BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];       // MPEG-2/2.5 layer III
const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

// The layer III frame header at i: { len, kbps }, or null.
function frameAt(b, i) {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe6) !== 0xe2) return null;
  const ver = (b[i + 1] >> 3) & 3;
  const bri = b[i + 2] >> 4, sri = (b[i + 2] >> 2) & 3, pad = (b[i + 2] >> 1) & 1;
  if (ver === 1 || bri === 0 || bri === 15 || sri === 3) return null;
  const kbps = (ver === 3 ? BR1 : BR2)[bri];
  const len = Math.floor(((ver === 3 ? 144 : 72) * kbps * 1000) / SR[ver][sri]) + pad;
  return { len, kbps };
}

// The first real frame at or after pos: a header followed by another header
// where its length says the next frame starts (so stray 0xFF bytes don't count).
function nextFrame(b, pos, limit = 1 << 20) {
  for (let i = pos, end = Math.min(b.length - 4, pos + limit); i < end; i++) {
    const f = frameAt(b, i);
    if (f && (i + f.len >= b.length || frameAt(b, i + f.len))) return i;
  }
  return -1;
}

// An MP3: where its audio starts (after any ID3 tag) and roughly how many bytes a second.
function mp3Info(arrayBuffer) {
  const b = new Uint8Array(arrayBuffer);
  let start = 0;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) {   // "ID3"
    start = 10 + ((b[6] & 0x7f) << 21 | (b[7] & 0x7f) << 14 | (b[8] & 0x7f) << 7 | (b[9] & 0x7f));
    if (b[5] & 0x10) start += 10;                           // footer
  }
  const at = nextFrame(b, start, 64 << 10);
  if (at < 0) return null;
  const f = frameAt(b, at);
  return { start: at, bytesPerSec: (f.kbps * 1000) / 8 };
}

// Chunk boundaries [start, end) in samples. Each cut is moved to the quietest
// half-second within `searchSec` of where it would fall, so words aren't chopped.
export function splitPoints(audio, chunkSec, searchSec = 20) {
  const total = audio.length;
  const chunk = chunkSec * SAMPLE_RATE;
  const search = searchSec * SAMPLE_RATE;
  const win = SAMPLE_RATE / 2;
  const cuts = [0];
  let pos = chunk;
  while (pos < total - 120 * SAMPLE_RATE) {
    const lo = Math.max(cuts[cuts.length - 1] + win, pos - search);
    const hi = Math.min(total - win, pos + search);
    let best = pos, bestE = Infinity;
    for (let s = lo; s + win <= hi; s += win) {
      let e = 0;
      for (let i = s; i < s + win; i += 4) e += audio[i] * audio[i];
      if (e < bestE) { bestE = e; best = s + win / 2; }
    }
    cuts.push(best);
    pos = best + chunk;
  }
  cuts.push(total);
  const spans = [];
  for (let i = 0; i < cuts.length - 1; i++) spans.push([cuts[i], cuts[i + 1]]);
  return spans;
}

export async function opusSupported() {
  try {
    if (typeof AudioEncoder === "undefined") return false;
    const r = await AudioEncoder.isConfigSupported({
      codec: "opus", sampleRate: SAMPLE_RATE, numberOfChannels: 1, bitrate: 32000,
    });
    return !!r.supported;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ WAV

export function encodeWav(samples) {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, SAMPLE_RATE, true); v.setUint32(28, SAMPLE_RATE * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

// ------------------------------------------------------------- Opus/Ogg

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

function oggCrc(bytes) {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
  return crc;
}

class OggWriter {
  constructor() {
    this.serial = (Math.random() * 0xffffffff) >>> 0;
    this.seq = 0;
    this.pages = [];
  }
  // packets: array of Uint8Array, all completed on this page.
  page(packets, granule, flags) {
    const lacing = [];
    for (const p of packets) {
      let len = p.length;
      while (len >= 255) { lacing.push(255); len -= 255; }
      lacing.push(len);
    }
    const bodyLen = packets.reduce((a, p) => a + p.length, 0);
    const page = new Uint8Array(27 + lacing.length + bodyLen);
    const v = new DataView(page.buffer);
    page.set([0x4f, 0x67, 0x67, 0x53], 0); // "OggS"
    v.setUint8(4, 0);
    v.setUint8(5, flags);
    v.setBigUint64(6, BigInt(granule), true);
    v.setUint32(14, this.serial, true);
    v.setUint32(18, this.seq++, true);
    v.setUint32(22, 0, true);
    v.setUint8(26, lacing.length);
    page.set(lacing, 27);
    let o = 27 + lacing.length;
    for (const p of packets) { page.set(p, o); o += p.length; }
    v.setUint32(22, oggCrc(page), true);
    this.pages.push(page);
  }
}

function opusHead(preSkip) {
  const b = new Uint8Array(19);
  const v = new DataView(b.buffer);
  b.set(new TextEncoder().encode("OpusHead"), 0);
  v.setUint8(8, 1);            // version
  v.setUint8(9, 1);            // channels
  v.setUint16(10, preSkip, true);
  v.setUint32(12, SAMPLE_RATE, true);
  v.setInt16(16, 0, true);     // gain
  v.setUint8(18, 0);           // mapping family
  return b;
}

function opusTags() {
  const vendor = new TextEncoder().encode("shiur-transcriber");
  const b = new Uint8Array(8 + 4 + vendor.length + 4);
  const v = new DataView(b.buffer);
  b.set(new TextEncoder().encode("OpusTags"), 0);
  v.setUint32(8, vendor.length, true);
  b.set(vendor, 12);
  v.setUint32(12 + vendor.length, 0, true);
  return b;
}

export async function encodeOpusOgg(samples) {
  const packets = [];
  let description = null;
  let error = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      packets.push({ data, duration: chunk.duration || 20000 });
      if (meta && meta.decoderConfig && meta.decoderConfig.description && !description) {
        description = new Uint8Array(meta.decoderConfig.description);
      }
    },
    error: (e) => { error = e; },
  });
  enc.configure({ codec: "opus", sampleRate: SAMPLE_RATE, numberOfChannels: 1, bitrate: 32000 });

  const frame = SAMPLE_RATE; // feed one second at a time
  for (let off = 0; off < samples.length; off += frame) {
    const part = samples.subarray(off, Math.min(samples.length, off + frame));
    const data = new AudioData({
      format: "f32-planar", sampleRate: SAMPLE_RATE, numberOfFrames: part.length,
      numberOfChannels: 1, timestamp: Math.round((off / SAMPLE_RATE) * 1e6), data: part.slice(),
    });
    enc.encode(data);
    data.close();
  }
  await enc.flush();
  enc.close();
  if (error) throw error;

  // Use the encoder's own OpusHead when it gives one (it knows the real pre-skip).
  let head = opusHead(312);
  if (description && description.length >= 19 &&
      new TextDecoder().decode(description.subarray(0, 8)) === "OpusHead") {
    head = description;
  }
  const preSkip = new DataView(head.buffer, head.byteOffset).getUint16(10, true);

  const ogg = new OggWriter();
  ogg.page([head], 0, 0x02);
  ogg.page([opusTags()], 0, 0);
  const totalGranule = preSkip + Math.round((samples.length * 48000) / SAMPLE_RATE);
  let granule = preSkip;
  let batch = [], batchBytes = 0, batchSegs = 0;
  for (let i = 0; i < packets.length; i++) {
    const p = packets[i];
    const segs = Math.floor(p.data.length / 255) + 1;
    if (batch.length && (batchSegs + segs > 255 || batchBytes > 4000)) {
      ogg.page(batch, Math.min(granule, totalGranule), 0);
      batch = []; batchBytes = 0; batchSegs = 0;
    }
    batch.push(p.data);
    batchBytes += p.data.length;
    batchSegs += segs;
    granule += Math.round((p.duration * 48000) / 1e6);
  }
  ogg.page(batch, totalGranule, 0x04);
  return new Blob(ogg.pages, { type: "audio/ogg" });
}
