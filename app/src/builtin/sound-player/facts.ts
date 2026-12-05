// What a sound file says about itself in its header: format, sample rate, channels and length. Read from bytes that
// may be anything: a file too short or of another format gives nulls, never a throw.

import { soundDurationMs } from "../../lib/audio/duration";

export interface SoundFacts {
  /** "WAV", "MP3", "FLAC", "Ogg Vorbis", or null when the bytes are none of them. */
  format: string | null;
  sampleRate: number | null;
  channels: number | null;
  durationMs: number | null;
}

const MP3_RATES = [[44100, 48000, 32000], [22050, 24000, 16000], [11025, 12000, 8000]];

export function soundFacts(buf: Uint8Array): SoundFacts {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (o: number) => (o + 4 <= buf.length ? String.fromCharCode(buf[o], buf[o + 1], buf[o + 2], buf[o + 3]) : "");
  let format: string | null = null, sampleRate: number | null = null, channels: number | null = null;
  if (tag(0) === "fLaC") {
    format = "FLAC";
    if (buf.length >= 26) {
      sampleRate = (buf[18] << 12) | (buf[19] << 4) | (buf[20] >> 4);
      channels = ((buf[20] >> 1) & 7) + 1;
    }
  } else if (tag(0) === "RIFF" && tag(8) === "WAVE") {
    format = "WAV";
    for (let o = 12; o + 8 <= buf.length;) {
      const size = dv.getUint32(o + 4, true);
      if (tag(o) === "fmt ") {
        if (o + 20 <= buf.length) { channels = dv.getUint16(o + 10, true); sampleRate = dv.getUint32(o + 12, true); }
        break;
      }
      o += 8 + size + (size & 1);
    }
  } else if (tag(0) === "OggS") {
    format = "Ogg Vorbis";
    if (buf.length >= 40) { channels = buf[28 + 11]; sampleRate = dv.getUint32(28 + 12, true); }
  } else {
    // MP3: after an ID3v2 tag, the first frame header (sync, version, layer III).
    let o = 0;
    if (tag(0).startsWith("ID3") && buf.length >= 10) o = 10 + ((buf[6] & 0x7f) << 21 | (buf[7] & 0x7f) << 14 | (buf[8] & 0x7f) << 7 | (buf[9] & 0x7f));
    for (let i = o; i + 4 <= buf.length && i < o + 4096; i++) {
      if (buf[i] !== 0xff || (buf[i + 1] & 0xe0) !== 0xe0) continue;
      const version = (buf[i + 1] >> 3) & 3, layer = (buf[i + 1] >> 1) & 3, rate = (buf[i + 2] >> 2) & 3;
      if (version === 1 || layer !== 1 || rate === 3) continue;
      format = "MP3";
      sampleRate = MP3_RATES[version === 3 ? 0 : version === 2 ? 1 : 2][rate];
      channels = (buf[i + 3] >> 6) === 3 ? 1 : 2;
      break;
    }
  }
  let durationMs: number | null = null;
  try { durationMs = format ? soundDurationMs(buf) : null; } catch { durationMs = null; }
  if (sampleRate === 0) sampleRate = null;
  if (channels === 0) channels = null;
  return { format, sampleRate, channels, durationMs };
}

/** 83456 ms as "1:23.4". */
export function formatTime(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 100)) / 10;
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(1).padStart(4, "0")}`;
}
