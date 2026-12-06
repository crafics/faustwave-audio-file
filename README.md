# @faustwave/audio-file

Reads, describes and writes WAV files. Pure TypeScript with no dependencies, no DOM and no Node imports: the same
module serves a browser, a worker, Electron's main process and Node.

```sh
npm install @faustwave/audio-file
```

```ts
import { describeWav, decodeWav, encodeWav } from '@faustwave/audio-file';

describeWav(bytes); // what the header says: format, channels, sample rate, bit depth, frames, duration — no PCM read
decodeWav(bytes); // { sampleRate, channels: Float32Array[], durationMs } — at the file's own rate, no resampling
encodeWav({ sampleRate: 48000, channels: [left, right] }, 'float32'); // a whole file; 'int16': dithered 16-bit
```

- Read: RIFF/WAVE, chunks in any order (`LIST`, `fact`, `bext` … skipped); integer PCM 8/16/24/32 bit and IEEE float
  32/64 bit, each also inside `WAVE_FORMAT_EXTENSIBLE`. Anything else is described as `sampleFormat: 'unsupported'`
  and not decoded (`decodeWavOrReason` says why).
- Written: the canonical 44-byte header (`encodeWavHeader`, `WAV_HEADER_BYTES` — for a writer that streams its data),
  or a whole file (`encodeWav`): 32-bit float as it is, 16-bit PCM with triangular dither of one LSB.

Used by [FaustWave](https://faustwave.io) — its recorder, sample store and analysis — and by the `faustwave` CLI.

## Building

```sh
npm install
npm run build   # → dist/
npm test
```

## Licence

MIT — see `LICENSE`.
