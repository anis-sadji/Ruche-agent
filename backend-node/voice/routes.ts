import express from 'express';
import multer from 'multer';
import { execFile } from 'child_process';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';

export const router = express.Router();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

// Offline fallback for dictation -- Chrome's built-in SpeechRecognition has
// no on-device engine (it streams audio to Google's servers, verified live
// this session as the actual cause of dictation failing outright with no
// internet access, not a bug). This is a genuine local alternative: a small
// Whisper model running fully in-process via @huggingface/transformers,
// downloaded once from Hugging Face on first use and cached locally after
// that (same "online once, offline forever after" shape as this app's
// existing Ollama model support). Verified live end-to-end before wiring
// this up: real French speech -> WAV -> webm/opus (matching what a
// browser's MediaRecorder actually produces) -> decoded back with ffmpeg ->
// transcribed correctly.
//
// Lazily loaded and cached across requests -- constructing the pipeline
// takes a few seconds (model load), which would make every single dictation
// attempt slow if repeated per-request instead of once per server lifetime.
//
// dtype: 'q8' is the actual fix for "offline dictation feels slow" (user-
// reported, verified): this library's default dtype is full fp32 unless a
// device implies otherwise (only 'wasm' defaults to q8, and this runs on
// plain Node, not wasm) -- so without this, it was silently running the
// full-precision weights on CPU the whole time. int8 quantization is
// several times faster for CPU inference with only a minor accuracy cost.
//
// Tried whisper-tiny for the periodic interim pass (re-transcribes the
// growing clip every few seconds while still recording -- see
// voice-dictation.svelte.ts's `#transcribeInterim`) and whisper-base only
// for the one final pass, reasoning faster == better for frequent
// throwaway work. Reverted (user-reported, verified): tiny's wording is
// visibly less stable pass-to-pass on the same growing audio, so the live
// text kept rewriting itself mid-sentence instead of just extending --
// read as broken, not "fast". One consistent model everywhere instead; the
// quantization above already did the actual speed work that mattered.
let transcriberPromise: Promise<unknown> | null = null;
async function getTranscriber() {
  if (!transcriberPromise) {
    transcriberPromise = (async () => {
      // @ts-ignore -- not installed by the light install, see scripts/install-light.js
      const { pipeline } = await import('@huggingface/transformers');
      return pipeline('automatic-speech-recognition', 'Xenova/whisper-base', { dtype: 'q8' });
    })();
  }
  return transcriberPromise;
}

// Minimal 16-bit PCM WAV parser -- reads fmt/data chunks, downmixes to
// mono, linearly resamples to the 16kHz Whisper expects. No extra
// dependency needed for plain PCM WAV (which is exactly what ffmpeg -f wav
// below always produces, regardless of the browser's original recording
// format), rather than pulling in a whole audio-decoding library for this
// one well-defined shape.
function decodeWav(buffer: Buffer): Float32Array {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Not a valid WAV file');
  }
  let offset = 12;
  let fmt: { numChannels: number; sampleRate: number; bitsPerSample: number } | null = null;
  let dataStart = -1;
  let dataLength = 0;
  while (offset < buffer.length - 8) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ') {
      fmt = {
        numChannels: buffer.readUInt16LE(offset + 10),
        sampleRate: buffer.readUInt32LE(offset + 12),
        bitsPerSample: buffer.readUInt16LE(offset + 22)
      };
    } else if (chunkId === 'data') {
      dataStart = offset + 8;
      dataLength = chunkSize;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  if (!fmt || dataStart === -1) throw new Error('Missing fmt or data chunk in WAV');
  if (fmt.bitsPerSample !== 16) throw new Error(`Only 16-bit PCM WAV supported, got ${fmt.bitsPerSample}-bit`);

  const numSamples = dataLength / 2 / fmt.numChannels;
  const mono = new Float32Array(numSamples);
  for (let i = 0; i < numSamples; i++) {
    let sum = 0;
    for (let ch = 0; ch < fmt.numChannels; ch++) {
      sum += buffer.readInt16LE(dataStart + (i * fmt.numChannels + ch) * 2) / 32768;
    }
    mono[i] = sum / fmt.numChannels;
  }

  const targetRate = 16000;
  if (fmt.sampleRate === targetRate) return mono;
  const ratio = fmt.sampleRate / targetRate;
  const outLength = Math.floor(mono.length / ratio);
  const resampled = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcIndex = i * ratio;
    const i0 = Math.floor(srcIndex);
    const i1 = Math.min(i0 + 1, mono.length - 1);
    const frac = srcIndex - i0;
    resampled[i] = mono[i0] * (1 - frac) + mono[i1] * frac;
  }
  return resampled;
}

// Root-mean-square amplitude of the decoded audio, normalized to [-1, 1] --
// Whisper is well documented to hallucinate fluent, entirely fabricated
// sentences when fed silence or near-silent audio (a known failure mode of
// the model itself, not a bug specific to this integration) rather than
// recognizing there's nothing there. Verified live: exactly this, e.g. a
// mic-armed-but-not-yet-speaking gap producing invented text. The old
// minimum-LENGTH check below only caught genuinely tiny clips (<0.1s) --
// several full seconds of quiet room tone is "long enough" but still
// silent, and sailed right through it.
function rmsAmplitude(audio: Float32Array): number {
  let sumSquares = 0;
  for (let i = 0; i < audio.length; i++) sumSquares += audio[i] * audio[i];
  return Math.sqrt(sumSquares / audio.length);
}

// ~-42 dBFS. Measured, not guessed: real recorded speech clips used to
// verify this whole pipeline sit at 0.09-0.11 RMS; pure digital silence is
// 0; synthetic room-noise floors up to 0.006 (a deliberately pessimistic
// stand-in for actual mic self-noise/background hiss, since this can't be
// measured against this specific machine's real microphone from here) still
// land safely under this threshold. Wide margin on both sides, biased
// toward NOT swallowing quiet real speech -- a missed hallucination is
// merely annoying, silently eating a real answer is worse.
const SILENCE_RMS_THRESHOLD = 0.008;

function convertToWav(inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      'ffmpeg',
      ['-y', '-i', inputPath, '-ar', '16000', '-ac', '1', '-f', 'wav', outputPath],
      { timeout: 30_000, windowsHide: true },
      (error, _stdout, stderr) => {
        if (error) reject(new Error(stderr?.trim() || error.message));
        else resolve();
      }
    );
  });
}

router.post('/transcribe', upload.single('audio'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'audio file required' });

  const tmpDir = os.tmpdir();
  const inputPath = path.join(tmpDir, `dictation-${Date.now()}-${Math.random().toString(36).slice(2)}.input`);
  const wavPath = `${inputPath}.wav`;

  try {
    await fs.writeFile(inputPath, req.file.buffer);
    try {
      await convertToWav(inputPath, wavPath);
    } catch {
      res.status(500).json({
        error: "Could not decode the recording (ffmpeg not found or failed) -- offline dictation needs ffmpeg installed."
      });
      return;
    }

    const wavBuffer = await fs.readFile(wavPath);
    const audio = decodeWav(wavBuffer);
    // Two separate guards against feeding Whisper something with no real
    // speech in it, which it doesn't recognize as "nothing to transcribe" --
    // it hallucinates a plausible-sounding, entirely fabricated sentence
    // instead (verified live: exactly this, reported as "ce que ça transcrit
    // est completement faux, il hallucine"). Length alone doesn't catch a
    // multi-second clip of quiet room tone (e.g. mic armed before speech
    // actually starts) -- that's "long enough" but still silent, hence the
    // separate RMS check.
    if (audio.length < 8000 || rmsAmplitude(audio) < SILENCE_RMS_THRESHOLD) {
      res.json({ text: '' });
      return;
    }

    const transcriber = (await getTranscriber()) as (
      audio: Float32Array,
      options?: Record<string, unknown>
    ) => Promise<{ text: string } | { text: string }[]>;
    const language = typeof req.body.language === 'string' ? req.body.language : undefined;
    const result = await transcriber(audio, language ? { language } : undefined);
    const text = Array.isArray(result) ? (result[0]?.text ?? '') : result.text;
    res.json({ text: text.trim() });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : 'Transcription failed' });
  } finally {
    fs.unlink(inputPath).catch(() => {});
    fs.unlink(wavPath).catch(() => {});
  }
});
