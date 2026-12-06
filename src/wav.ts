/*
 * Copyright (c) 2026 Mani Weber
 * SPDX-License-Identifier: MIT
 */

/**
 * RIFF/WAVE — describe, decode, and build the one header we write.
 *
 * What a WAV is, for our purposes: a `RIFF` container whose `WAVE` body is a
 * sequence of chunks (`id`, u32 size, payload, pad to even). Two chunks
 * matter — `fmt ` (how to read the samples) and `data` (the samples). Every
 * other chunk (`LIST`, `fact`, `cue `, `bext`, `JUNK`, …) is skipped, and
 * they may come in ANY order. The old parsers assumed `data` at byte 36 or
 * `fmt ` before `data`; a WAV from any DAW breaks both assumptions.
 *
 * Sample formats read: integer PCM 8 (unsigned), 16, 24, 32 bit; IEEE float
 * 32 and 64 bit; each also inside a `WAVE_FORMAT_EXTENSIBLE` wrapper (which
 * carries the real format as a GUID sub-format — that is how every 24-bit
 * and every multichannel file from a DAW is written). Anything else (µ-law,
 * ADPCM, MP3-in-WAV) is reported by `describeWav` with `sampleFormat:
 * 'unsupported'` and refused by `decodeWav` — reported, not guessed: the
 * store used to compute a duration for those from a block-align that meant
 * nothing.
 */

export type WavSampleFormat = 'int8' | 'int16' | 'int24' | 'int32' | 'float32' | 'float64' | 'unsupported';

export interface AudioFileInfo {
  container: 'wav';
  sampleFormat: WavSampleFormat;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  /** PCM frames in the `data` chunk (0 when the header claims none). */
  frames: number;
  durationMs: number;
  /** Byte offset of the first PCM sample and the byte length of the PCM —
   *  what a decoder or a streaming reader needs, and nothing else. */
  dataOffset: number;
  dataBytes: number;
  /** Bytes per frame, as the header says it (channels × bytes per sample when it is honest). */
  blockAlign: number;
}

export interface DecodedAudio {
  sampleRate: number;
  /** One Float32Array per channel, in −1..1, at `sampleRate`. Typed over a
   *  plain `ArrayBuffer` (never shared memory) so Web Audio's
   *  `copyToChannel` accepts the planes as they are. */
  channels: Float32Array<ArrayBuffer>[];
  durationMs: number;
}

const FORMAT_PCM = 1;
const FORMAT_IEEE_FLOAT = 3;
const FORMAT_EXTENSIBLE = 0xfffe;

/** Chunk ids as little-endian u32 of their ASCII bytes. */
const ID_RIFF = 0x46464952; // 'RIFF'
const ID_WAVE = 0x45564157; // 'WAVE'
const ID_FMT = 0x20746d66; // 'fmt '
const ID_DATA = 0x61746164; // 'data'

function asView(bytes: ArrayBuffer | Uint8Array): DataView {
  return bytes instanceof Uint8Array
    ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : new DataView(bytes);
}

function sampleFormatOf(formatTag: number, bits: number): WavSampleFormat {
  if (formatTag === FORMAT_PCM) {
    if (bits === 8) return 'int8';
    if (bits === 16) return 'int16';
    if (bits === 24) return 'int24';
    if (bits === 32) return 'int32';
    return 'unsupported';
  }
  if (formatTag === FORMAT_IEEE_FLOAT) {
    if (bits === 32) return 'float32';
    if (bits === 64) return 'float64';
    return 'unsupported';
  }
  return 'unsupported';
}

/**
 * Read the header. Returns null when the bytes are not a RIFF/WAVE file or
 * the `fmt ` / `data` chunks cannot be found; never throws on truncation.
 * A truncated file (header intact, PCM cut short) reports the frames that
 * are actually present, not the ones the header promises — that is what a
 * recording that died mid-write looks like, and playing what exists beats
 * refusing it.
 *
 * `bytes` may be just the head of a file: `describeWav` needs the bytes up
 * to and including the `data` chunk header, and clamps `frames` to what it
 * can see only when `totalBytes` is not given. Pass the real file size as
 * `totalBytes` when describing from a partial read.
 */
export function describeWav(bytes: ArrayBuffer | Uint8Array, totalBytes?: number): AudioFileInfo | null {
  const v = asView(bytes);
  if (v.byteLength < 12) return null;
  if (v.getUint32(0, true) !== ID_RIFF || v.getUint32(8, true) !== ID_WAVE) return null;

  let fmt: { formatTag: number; channels: number; sampleRate: number; bits: number; blockAlign: number } | null = null;
  let offset = 12;
  while (offset + 8 <= v.byteLength) {
    const id = v.getUint32(offset, true);
    const size = v.getUint32(offset + 4, true);
    const payload = offset + 8;
    if (id === ID_FMT) {
      if (payload + 16 > v.byteLength) return null;
      let formatTag = v.getUint16(payload, true);
      const channels = v.getUint16(payload + 2, true);
      const sampleRate = v.getUint32(payload + 4, true);
      const blockAlign = v.getUint16(payload + 12, true);
      const bits = v.getUint16(payload + 14, true);
      if (formatTag === FORMAT_EXTENSIBLE) {
        // cbSize(2) validBits(2) channelMask(4) then the sub-format GUID,
        // whose first two bytes are the real format tag.
        if (size >= 40 && payload + 26 <= v.byteLength) formatTag = v.getUint16(payload + 24, true);
        else formatTag = 0;
      }
      fmt = { formatTag, channels, sampleRate, bits, blockAlign };
    } else if (id === ID_DATA) {
      if (!fmt) return null;
      const total = totalBytes ?? v.byteLength;
      const dataBytes = Math.max(0, Math.min(size, total - payload));
      const sampleFormat = sampleFormatOf(fmt.formatTag, fmt.bits);
      const blockAlign = fmt.blockAlign || (fmt.channels * fmt.bits) / 8;
      const frames =
        sampleFormat === 'unsupported' || blockAlign <= 0 || fmt.channels <= 0 ? 0 : Math.floor(dataBytes / blockAlign);
      return {
        container: 'wav',
        sampleFormat,
        channels: fmt.channels,
        sampleRate: fmt.sampleRate,
        bitsPerSample: fmt.bits,
        frames,
        durationMs: fmt.sampleRate > 0 ? (frames / fmt.sampleRate) * 1000 : 0,
        dataOffset: payload,
        dataBytes,
        blockAlign,
      };
    }
    offset = payload + size + (size & 1); // RIFF pads odd chunks
  }
  return null;
}

/**
 * Decode the PCM into planar Float32 at the file's own rate. Returns null
 * for whatever `decodeWavOrReason` refuses — that function is the one place
 * that enumerates the refusals (no WAV, unsupported sample format, no
 * channels / no rate, a header whose PCM would run past the file). The
 * whole file must be present.
 */
export function decodeWav(bytes: ArrayBuffer | Uint8Array): DecodedAudio | null {
  const r = decodeWavOrReason(bytes);
  return 'audio' in r ? r.audio : null;
}

/**
 * `decodeWav` with the refusal named — by the place that decides it, so a
 * consumer never re-derives the checks (a header that names no channels is
 * refused for that, not for its sample format). `reason` is what an error
 * message prints after "not decodable (…)".
 */
export function decodeWavOrReason(bytes: ArrayBuffer | Uint8Array): { audio: DecodedAudio } | { reason: string } {
  const info = describeWav(bytes);
  if (!info) return { reason: 'not a WAV' };
  if (info.sampleFormat === 'unsupported') return { reason: 'unsupported sample format' };
  if (info.channels <= 0 || info.sampleRate <= 0) {
    return { reason: `${info.sampleFormat}, ${info.channels} channel(s) at ${info.sampleRate} Hz` };
  }
  // The frame count comes from the header's own blockAlign; the loops
  // below advance by channels × bytes per sample. A header that disagrees
  // with the file (a lying blockAlign, a data chunk cut short) would read
  // past the buffer — refuse it as a bad take instead of throwing.
  const bytesPerSample = info.bitsPerSample / 8;
  // a frame the header says is longer or shorter than its samples (a 24-bit sample in a 32-bit slot, a lying header):
  // the loops below would read the samples out of step — garbled sound, unsaid (review R8#22)
  if (info.blockAlign !== info.channels * bytesPerSample) {
    return { reason: `frames of ${info.blockAlign} bytes for ${info.channels} × ${bytesPerSample}-byte samples` };
  }
  if (info.dataOffset + info.frames * info.channels * bytesPerSample > bytes.byteLength) {
    return { reason: 'truncated or inconsistent header' };
  }
  const v = asView(bytes);
  const { channels: nch, frames, dataOffset } = info;
  const out: Float32Array<ArrayBuffer>[] = [];
  for (let c = 0; c < nch; c++) out.push(new Float32Array(frames));

  switch (info.sampleFormat) {
    case 'float32':
      for (let i = 0, p = dataOffset; i < frames; i++)
        for (let c = 0; c < nch; c++, p += 4) out[c][i] = v.getFloat32(p, true);
      break;
    case 'float64':
      for (let i = 0, p = dataOffset; i < frames; i++)
        for (let c = 0; c < nch; c++, p += 8) out[c][i] = v.getFloat64(p, true);
      break;
    case 'int16':
      for (let i = 0, p = dataOffset; i < frames; i++)
        for (let c = 0; c < nch; c++, p += 2) out[c][i] = v.getInt16(p, true) / 32768;
      break;
    case 'int24':
      for (let i = 0, p = dataOffset; i < frames; i++)
        for (let c = 0; c < nch; c++, p += 3) {
          // Three little-endian bytes, sign in the top byte: shift up to 32
          // bits so the sign extends, then scale by 2^31.
          const s = (v.getUint8(p) << 8) | (v.getUint8(p + 1) << 16) | (v.getUint8(p + 2) << 24);
          out[c][i] = s / 2147483648;
        }
      break;
    case 'int32':
      for (let i = 0, p = dataOffset; i < frames; i++)
        for (let c = 0; c < nch; c++, p += 4) out[c][i] = v.getInt32(p, true) / 2147483648;
      break;
    case 'int8':
      // 8-bit WAV is unsigned with 128 as silence.
      for (let i = 0, p = dataOffset; i < frames; i++)
        for (let c = 0; c < nch; c++, p += 1) out[c][i] = (v.getUint8(p) - 128) / 128;
      break;
    // No default: 'unsupported' was refused above and every other format
    // has a case — the refusal site stays the one place that decides.
  }
  return { audio: { sampleRate: info.sampleRate, channels: out, durationMs: info.durationMs } };
}

/** The canonical 44-byte header: `fmt ` then `data`, nothing else. */
export const WAV_HEADER_BYTES = 44;

export interface WavHeaderSpec {
  sampleRate: number;
  channels: number;
  /** Only the two formats FaustWave writes. */
  sampleFormat: 'float32' | 'int16';
  /** PCM byte count. 0 is a legal placeholder (the recorder writes it
   *  first and patches the real count on finalize). */
  dataBytes: number;
}

/**
 * Build the canonical 44-byte header. This is the ONE place that knows the
 * byte layout the recorder writes; `describeWav` reads it back like any
 * other WAV, so the writer and the readers can no longer disagree.
 */
export function encodeWavHeader(spec: WavHeaderSpec): Uint8Array {
  const bits = spec.sampleFormat === 'float32' ? 32 : 16;
  const blockAlign = spec.channels * (bits / 8);
  const buf = new Uint8Array(WAV_HEADER_BYTES);
  const v = new DataView(buf.buffer);
  v.setUint32(0, ID_RIFF, true);
  v.setUint32(4, 36 + spec.dataBytes, true);
  v.setUint32(8, ID_WAVE, true);
  v.setUint32(12, ID_FMT, true);
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, spec.sampleFormat === 'float32' ? FORMAT_IEEE_FLOAT : FORMAT_PCM, true);
  v.setUint16(22, spec.channels, true);
  v.setUint32(24, spec.sampleRate, true);
  v.setUint32(28, spec.sampleRate * blockAlign, true);
  v.setUint16(32, blockAlign, true);
  v.setUint16(34, bits, true);
  v.setUint32(36, ID_DATA, true);
  v.setUint32(40, spec.dataBytes, true);
  return buf;
}

/** A whole WAV file of `audio`: 32-bit float as it is, or 16-bit PCM with triangular dither of one LSB (the
 *  quantization noise stays noise, not distortion on quiet tails; `random` for a test) — the header encodeWavHeader's. */
export function encodeWav(
  audio: { sampleRate: number; channels: readonly Float32Array[] },
  sampleFormat: WavHeaderSpec['sampleFormat'],
  random: () => number = Math.random,
): Uint8Array {
  const channels = audio.channels.length;
  const frames = audio.channels[0]?.length ?? 0;
  const bytes = sampleFormat === 'float32' ? 4 : 2;
  const dataBytes = frames * channels * bytes;
  const out = new Uint8Array(WAV_HEADER_BYTES + dataBytes);
  out.set(encodeWavHeader({ sampleRate: audio.sampleRate, channels, sampleFormat, dataBytes }), 0);
  const view = new DataView(out.buffer, WAV_HEADER_BYTES);
  let at = 0;
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < channels; c++) {
      if (sampleFormat === 'float32') view.setFloat32(at, audio.channels[c][i], true);
      else view.setInt16(at, Math.max(-32768, Math.min(32767, Math.round(audio.channels[c][i] * 32767 + (random() - random())))), true);
      at += bytes;
    }
  return out;
}
