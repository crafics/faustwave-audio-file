/*
 * Copyright (c) 2026 Mani Weber
 * SPDX-License-Identifier: MIT
 */

/**
 * The reader is pinned against files built here byte by byte, so every
 * assumption the three retired parsers made is a test: `data` NOT at byte
 * 36, `fmt ` behind a `LIST` chunk, 24-bit inside an EXTENSIBLE wrapper,
 * a truncated recording, and the header the recorder writes read back
 * exactly.
 */
import { describe, expect, it } from 'vitest';
import { decodeWav, describeWav, encodeWav, encodeWavHeader, WAV_HEADER_BYTES } from '../src/wav.js';

function ascii(s: string): number[] {
  return Array.from(s, (c) => c.charCodeAt(0));
}
function u32(n: number): number[] {
  return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
}
function u16(n: number): number[] {
  return [n & 0xff, (n >>> 8) & 0xff];
}
function chunk(id: string, payload: number[]): number[] {
  const out = [...ascii(id), ...u32(payload.length), ...payload];
  if (payload.length & 1) out.push(0);
  return out;
}
function fmtChunk(tag: number, ch: number, sr: number, bits: number, extensibleSub?: number): number[] {
  const blockAlign = (ch * bits) / 8;
  const base = [...u16(tag), ...u16(ch), ...u32(sr), ...u32(sr * blockAlign), ...u16(blockAlign), ...u16(bits)];
  if (extensibleSub === undefined) return chunk('fmt ', base);
  // cbSize=22, validBits, channelMask, GUID (sub-format tag + fixed tail)
  const guidTail = [0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];
  return chunk('fmt ', [...base, ...u16(22), ...u16(bits), ...u32(3), ...u16(extensibleSub), ...guidTail]);
}
function wav(chunks: number[][]): Uint8Array {
  const body = [...ascii('WAVE'), ...chunks.flat()];
  return new Uint8Array([...ascii('RIFF'), ...u32(body.length), ...body]);
}

describe('describeWav', () => {
  it('reads the canonical 44-byte float header (what the recorder writes)', () => {
    const pcm = [...u32(0x3f800000), ...u32(0xbf800000)]; // 1.0, -1.0 as f32
    const bytes = wav([fmtChunk(3, 2, 48000, 32), chunk('data', pcm)]);
    const info = describeWav(bytes);
    expect(info).toEqual({
      container: 'wav',
      sampleFormat: 'float32',
      channels: 2,
      sampleRate: 48000,
      bitsPerSample: 32,
      frames: 1,
      durationMs: 1000 / 48000,
      dataOffset: 44,
      dataBytes: 8,
      blockAlign: 8,
    });
  });

  it('finds fmt/data behind a LIST chunk — data is not at byte 36', () => {
    const list = chunk('LIST', [...ascii('INFO'), ...chunk('ISFT', ascii('a DAW'))]);
    const bytes = wav([list, fmtChunk(1, 1, 44100, 16), chunk('data', [...u16(0x7fff), ...u16(0x8000)])]);
    const info = describeWav(bytes)!;
    expect(info.dataOffset).not.toBe(44);
    expect(info.sampleFormat).toBe('int16');
    expect(info.frames).toBe(2);
    expect(info.channels).toBe(1);
  });

  it('unwraps WAVE_FORMAT_EXTENSIBLE to the real sub-format', () => {
    const bytes = wav([fmtChunk(0xfffe, 2, 96000, 24, 1), chunk('data', new Array(12).fill(0))]);
    const info = describeWav(bytes)!;
    expect(info.sampleFormat).toBe('int24');
    expect(info.frames).toBe(2);
    expect(info.sampleRate).toBe(96000);
  });

  it('reports compressed WAV as unsupported with zero frames instead of a made-up duration', () => {
    const bytes = wav([fmtChunk(0x55, 2, 44100, 0), chunk('data', new Array(100).fill(0))]);
    const info = describeWav(bytes)!;
    expect(info.sampleFormat).toBe('unsupported');
    expect(info.frames).toBe(0);
    expect(info.durationMs).toBe(0);
  });

  it('clamps a truncated file to the frames that exist', () => {
    const full = wav([fmtChunk(3, 1, 1000, 32), chunk('data', new Array(40).fill(0))]); // 10 frames
    const cut = full.slice(0, full.length - 20); // lose 5 frames
    expect(describeWav(cut)!.frames).toBe(5);
  });

  it('describes from a partial head when told the real size', () => {
    const full = wav([fmtChunk(3, 2, 48000, 32), chunk('data', new Array(800).fill(0))]);
    const head = full.slice(0, 64);
    expect(describeWav(head, full.length)!.frames).toBe(100);
  });

  it('returns null for non-WAV bytes and for a WAV without fmt', () => {
    expect(describeWav(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(describeWav(new Uint8Array(ascii('fLaC') as number[]))).toBeNull();
    expect(describeWav(wav([chunk('data', [0, 0])]))).toBeNull();
  });
});

describe('decodeWav', () => {
  it('deinterleaves float32 into planes', () => {
    const f = (x: number) => Array.from(new Uint8Array(new Float32Array([x]).buffer));
    const bytes = wav([fmtChunk(3, 2, 48000, 32), chunk('data', [...f(0.5), ...f(-0.25), ...f(1), ...f(0)])]);
    const d = decodeWav(bytes)!;
    expect(d.sampleRate).toBe(48000);
    expect(Array.from(d.channels[0])).toEqual([0.5, 1]);
    expect(Array.from(d.channels[1])).toEqual([-0.25, 0]);
  });

  it('scales int16, int24 and int8 to -1..1', () => {
    const i16 = decodeWav(wav([fmtChunk(1, 1, 8000, 16), chunk('data', [...u16(0x8000), ...u16(0x7fff)])]))!;
    expect(i16.channels[0][0]).toBe(-1);
    expect(i16.channels[0][1]).toBeCloseTo(1, 4);
    const i24 = decodeWav(wav([fmtChunk(1, 1, 8000, 24), chunk('data', [0x00, 0x00, 0x80, 0xff, 0xff, 0x7f])]))!;
    expect(i24.channels[0][0]).toBe(-1);
    expect(i24.channels[0][1]).toBeCloseTo(1, 6);
    const i8 = decodeWav(wav([fmtChunk(1, 1, 8000, 8), chunk('data', [0, 128, 255])]))!;
    expect(Array.from(i8.channels[0])).toEqual([-1, 0, 127 / 128]);
  });

  it('decodes int32 and float64', () => {
    const i32 = decodeWav(wav([fmtChunk(1, 1, 8000, 32), chunk('data', [...u32(0x80000000), ...u32(0x7fffffff)])]))!;
    expect(i32.channels[0][0]).toBe(-1);
    expect(i32.channels[0][1]).toBeCloseTo(1, 6);
    const f64 = Array.from(new Uint8Array(new Float64Array([-0.5, 0.25]).buffer));
    const d = decodeWav(wav([fmtChunk(3, 1, 8000, 64), chunk('data', f64)]))!;
    expect(Array.from(d.channels[0])).toEqual([-0.5, 0.25]);
  });

  it('an EXTENSIBLE fmt chunk too short to carry the sub-format is unsupported, not guessed', () => {
    const short = chunk('fmt ', [...u16(0xfffe), ...u16(2), ...u32(48000), ...u32(48000 * 8), ...u16(8), ...u16(32)]);
    const info = describeWav(wav([short, chunk('data', new Array(16).fill(0))]))!;
    expect(info.sampleFormat).toBe('unsupported');
  });

  it('refuses what it cannot decode', () => {
    expect(decodeWav(wav([fmtChunk(0x55, 2, 44100, 0), chunk('data', [0, 0])]))).toBeNull();
    expect(decodeWav(new Uint8Array(10))).toBeNull();
  });
});

describe('encodeWavHeader', () => {
  it('writes 44 bytes that describeWav reads back exactly', () => {
    const h = encodeWavHeader({ sampleRate: 48000, channels: 2, sampleFormat: 'float32', dataBytes: 8 * 48000 });
    expect(h.length).toBe(WAV_HEADER_BYTES);
    const info = describeWav(h, WAV_HEADER_BYTES + 8 * 48000)!;
    expect(info.sampleFormat).toBe('float32');
    expect(info.channels).toBe(2);
    expect(info.sampleRate).toBe(48000);
    expect(info.frames).toBe(48000);
    expect(info.dataOffset).toBe(44);
  });

  it('matches the recorder-store byte layout for the placeholder header', () => {
    // The layout recorder-store.ts wrote before this package existed.
    const h = encodeWavHeader({ sampleRate: 44100, channels: 2, sampleFormat: 'float32', dataBytes: 0 });
    const v = new DataView(h.buffer);
    expect(String.fromCharCode(...h.subarray(0, 4))).toBe('RIFF');
    expect(v.getUint32(4, true)).toBe(36);
    expect(v.getUint32(16, true)).toBe(16);
    expect(v.getUint16(20, true)).toBe(3);
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(44100);
    expect(v.getUint32(28, true)).toBe(44100 * 8);
    expect(v.getUint16(32, true)).toBe(8);
    expect(v.getUint16(34, true)).toBe(32);
    expect(String.fromCharCode(...h.subarray(36, 40))).toBe('data');
    expect(v.getUint32(40, true)).toBe(0);
  });
});

// Review R8#22: a frame the header gives another length than its samples — read out of step, garbled, unsaid.
describe('a header whose frames are not its samples', () => {
  it('is refused, saying why', async () => {
    const { decodeWavOrReason, encodeWavHeader } = await import('../src/wav.js');
    const h = new Uint8Array(encodeWavHeader({ sampleRate: 48000, channels: 2, sampleFormat: 'float32', dataBytes: 16 }));
    const bytes = new Uint8Array(h.length + 16);
    bytes.set(h);
    new DataView(bytes.buffer).setUint16(32, 12, true); // blockAlign 12 for 2 × 4-byte samples
    expect(decodeWavOrReason(bytes)).toEqual({ reason: 'frames of 12 bytes for 2 × 4-byte samples' });
  });
});

describe('encodeWav: a whole file', () => {
  const left = [0, 0.5, -0.5, 0.999, -1];
  const right = [0.25, -0.25, 0.1, -0.1, 0];
  const audio = { sampleRate: 48000, channels: [Float32Array.from(left), Float32Array.from(right)] };

  it('32-bit float: read back exactly', () => {
    const back = decodeWav(encodeWav(audio, 'float32'))!;
    expect(describeWav(encodeWav(audio, 'float32'))).toMatchObject({ sampleRate: 48000, channels: 2, sampleFormat: 'float32' });
    expect(back.channels).toEqual(audio.channels);
  });

  it('16-bit: within 1.5 steps, whatever the dither, its ends too', () => {
    // written as s·32767, read back ÷32768; between them the dither (under ±1 step) and the rounding (half a step)
    const near = (got: number, s: number) => expect(Math.abs(got * 32768 - s * 32767)).toBeLessThanOrEqual(1.5);
    const end = (a: number, b: number) => {
      let n = 0;
      return () => (n++ % 2 === 0 ? a : b);
    };
    for (const random of [Math.random, end(0.999999, 0), end(0, 0.999999)]) {
      const back = decodeWav(encodeWav(audio, 'int16', random))!;
      left.forEach((s, i) => near(back.channels[0][i], s));
      right.forEach((s, i) => near(back.channels[1][i], s));
    }
  });

  it('16-bit never wraps around at full scale (the dither clips, it does not overflow)', () => {
    const by = (d: 1 | -1) => {
      let n = 0;
      return () => (n++ % 2 === 0 ? (d === 1 ? 1 : 0) : d === 1 ? 0 : 1);
    };
    const up = encodeWav({ sampleRate: 48000, channels: [new Float32Array([1])] }, 'int16', by(1));
    expect(new DataView(up.buffer, WAV_HEADER_BYTES).getInt16(0, true)).toBe(32767);
    const down = encodeWav({ sampleRate: 48000, channels: [new Float32Array([-1])] }, 'int16', by(-1));
    expect(new DataView(down.buffer, WAV_HEADER_BYTES).getInt16(0, true)).toBe(-32768);
  });
});
