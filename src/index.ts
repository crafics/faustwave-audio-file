/*
 * Copyright (c) 2026 Mani Weber
 * SPDX-License-Identifier: MIT
 */

/**
 * Audio-file domain.
 *
 * One vocabulary for "what is in this audio file":
 *
 *   AudioFileInfo  — what the header says: format, channels, sample rate,
 *                    bit depth, frame count, duration. Cheap; reads no PCM.
 *   DecodedAudio   — the PCM itself as one Float32Array per channel at the
 *                    file's own sample rate. No resampling happens here —
 *                    whoever plays it decides the rate (Web Audio's
 *                    `createBuffer(…, sampleRate)` does; Faust's soundfile
 *                    slot does not, and must be told).
 *
 * Today this reads RIFF/WAVE only. That is a statement, not a gap: FLAC/MP3
 * were checked against Mediabunny (docs/MEDIABUNNY-FAKTEN-ZIEL.md @6dd515c1) and
 * nobody has asked for them. If they come, they enter HERE — one reader,
 * three consumers (sample store, recorder playback, analysis) — and not as a
 * fourth parser next to the three this module retired.
 */
export type { AudioFileInfo, DecodedAudio, WavSampleFormat, WavHeaderSpec } from './wav.js';
export { describeWav, decodeWav, decodeWavOrReason, encodeWav, encodeWavHeader, WAV_HEADER_BYTES } from './wav.js';
