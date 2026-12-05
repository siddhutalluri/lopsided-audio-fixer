'use strict';
// Audio inspection and repair, built on ffprobe and ffmpeg.
//
// Policy: preserve by default. Repair only a sustained, clear hard pan in
// conventional two-channel audio. Everything uncertain is left untouched.
// The rule is the same one the Chrome extension uses: one side carries at least
// 20 dB less energy than the other across the moments with sound, and is at
// least 10 dB lower in 90% of them. A hum or noise floor on the quiet side
// therefore does not block a repair.
//
//   fix       one side much quieter than the other all the time, the other carries the recording
//   preserve  normal, wide, uneven, binaural stereo; mono; surround; Dolby/DTS
//   silent    both channels silent, nothing to repair
//   (error)   no audio track, unreadable or undecodable file

const { spawn } = require('node:child_process');

const ANALYSIS_RATE = 8000;                  // Hz; plenty for level analysis, fast to decode
const TICK_FRAMES = ANALYSIS_RATE / 10;      // one level reading per 100 ms
const TICK_SECONDS = TICK_FRAMES / ANALYSIS_RATE;

const QUIET_DB = -50;          // both sides below this means silence
const AUDIBLE_DB = -35;        // a moment counts as sound when either side is above this
const MIN_GAP_DB = 20;         // the louder side must carry this much more energy than the other
const TICK_GAP_DB = 10;        // and be at least this far above it in most moments with sound
const REPAIR_SHARE = 0.9;      // share of moments with sound the pattern must hold for
const SILENT_SHARE = 0.95;     // share of the file both channels must be silent
const MIN_CONTENT_TICKS = 30;  // under 3 seconds of sound is too little to judge
const TIMELINE_POINTS = 160;
const TOOL_TIMEOUT_MS = 180_000;

const DOLBY_CODECS = new Set(['ac3', 'eac3', 'truehd', 'mlp', 'dts', 'dca']);

class AnalysisError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// ---------------------------------------------------------------- processes

function runCapture(cmd, args, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(err.trim() || `${cmd} exited with ${code}`));
    });
  });
}

async function probe(file) {
  let info;
  try {
    info = JSON.parse(await runCapture('ffprobe', [
      '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file
    ]));
  } catch {
    throw new AnalysisError(
      'unreadable',
      'We could not read this file. It may be damaged, or not an audio or video file.'
    );
  }
  const audio = (info.streams || []).filter((s) => s.codec_type === 'audio');
  if (audio.length === 0) {
    throw new AnalysisError('no-audio', 'This file has no audio track, so there is nothing to fix.');
  }
  return { info, audio };
}

// ------------------------------------------------------------------ levels

const toDb = (meanSquare) => Math.max(-100, 10 * Math.log10(meanSquare + 1e-12));

class LevelMeter {
  constructor() {
    this.left = [];
    this.right = [];
    this.winL = 0; this.winR = 0; this.winCount = 0;
    this.totL = 0; this.totR = 0; this.totLR = 0; this.frames = 0;
  }

  push(buf, bytes) {
    for (let o = 0; o + 8 <= bytes; o += 8) {
      const l = buf.readFloatLE(o);
      const r = buf.readFloatLE(o + 4);
      this.winL += l * l; this.winR += r * r;
      this.totL += l * l; this.totR += r * r; this.totLR += l * r;
      this.frames += 1;
      if (++this.winCount === TICK_FRAMES) this.tick();
    }
  }

  tick() {
    this.left.push(toDb(this.winL / this.winCount));
    this.right.push(toDb(this.winR / this.winCount));
    this.winL = 0; this.winR = 0; this.winCount = 0;
  }

  finish() {
    if (this.winCount >= TICK_FRAMES / 2) this.tick();
  }
}

function decodeLevels(file, audioIndex) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', [
      '-nostdin', '-v', 'error', '-i', file,
      '-map', `0:a:${audioIndex}`, '-vn', '-sn', '-dn',
      '-ac', '2', '-ar', String(ANALYSIS_RATE), '-f', 'f32le', 'pipe:1'
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    const meter = new LevelMeter();
    let leftover = Buffer.alloc(0);
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), TOOL_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => {
      const buf = leftover.length ? Buffer.concat([leftover, chunk]) : chunk;
      const usable = buf.length - (buf.length % 8);
      meter.push(buf, usable);
      leftover = buf.subarray(usable);
    });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      meter.finish();
      if (meter.frames === 0 || (code !== 0 && meter.left.length === 0)) {
        reject(new AnalysisError(
          'decode-failed',
          'We could not decode the audio in this file. It may be damaged or use an unsupported codec.'
        ));
        return;
      }
      resolve(meter);
    });
  });
}

// ------------------------------------------------------------ classification

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

// left and right are per-100 ms level readings in dB. Only moments that contain
// sound are judged, so pauses and quiet syllables do not stop a repair, and the
// sides are compared by energy, so a hum floor on the quiet side does not either.
const powerOf = (db) => Math.pow(10, db / 10);

function classify(left, right) {
  const n = left.length;

  let bothQuiet = 0;
  for (let i = 0; i < n; i++) if (left[i] < QUIET_DB && right[i] < QUIET_DB) bothQuiet++;
  if (n === 0 || bothQuiet / n >= SILENT_SHARE) {
    return {
      outcome: 'silent',
      code: 'silent',
      gapDb: null,
      reason: 'Both channels are silent, so there is nothing to repair.'
    };
  }

  const audible = [];
  for (let i = 0; i < n; i++) if (Math.max(left[i], right[i]) > AUDIBLE_DB) audible.push(i);

  if (audible.length < MIN_CONTENT_TICKS) {
    return {
      outcome: 'preserve',
      code: 'too-little-sound',
      gapDb: null,
      reason: 'There is too little sound to judge. Nothing was changed.'
    };
  }

  let leftPower = 0;
  let rightPower = 0;
  for (const i of audible) { leftPower += powerOf(left[i]); rightPower += powerOf(right[i]); }
  const louderIsLeft = leftPower >= rightPower;
  const gap = 10 * Math.log10(Math.max(leftPower, rightPower) / Math.max(1e-12, Math.min(leftPower, rightPower)));
  const gapDb = Math.round(Math.min(gap, 99));
  const consistent = audible.filter((i) => (louderIsLeft ? left[i] - right[i] : right[i] - left[i]) >= TICK_GAP_DB).length / audible.length;

  const loud = louderIsLeft ? 'left' : 'right';
  const quiet = louderIsLeft ? 'right' : 'left';

  if (gap >= MIN_GAP_DB && consistent >= REPAIR_SHARE) {
    const quietAvg = 10 * Math.log10(Math.max(1e-12, (louderIsLeft ? rightPower : leftPower) / audible.length));
    const how = quietAvg <= -60 ? 'is silent' : `is ${gapDb} dB quieter`;
    return {
      outcome: 'fix',
      code: `hard-pan-${loud}`,
      side: loud,
      gapDb,
      reason: `The ${quiet} channel ${how} for ${Math.round(consistent * 100)}% of the sound. ` +
        `The ${loud} channel carries the recording, so it now plays in both ears.`
    };
  }

  if (gap < TICK_GAP_DB) {
    return {
      outcome: 'preserve',
      code: 'both-active',
      gapDb,
      reason: 'Both channels carry sound, so nothing looks broken. Your audio is left as it is.'
    };
  }
  return {
    outcome: 'preserve',
    code: 'uneven',
    gapDb,
    reason: gap < MIN_GAP_DB
      ? `One side is ${gapDb} dB quieter, which is not enough to call it broken (a fix needs ${MIN_GAP_DB}). Nothing was changed.`
      : 'One side is quieter only part of the time, so nothing was changed.'
  };
}

// ----------------------------------------------------------------- analysis

function summarise(meter) {
  const frames = meter.frames;
  const correlation = meter.totL > 0 && meter.totR > 0
    ? meter.totLR / Math.sqrt(meter.totL * meter.totR)
    : null;
  const silentShare = (arr) => arr.filter((db) => db < QUIET_DB).length / arr.length;
  return {
    levels: {
      left: { avgDb: round1(toDb(meter.totL / frames)), silentShare: round2(silentShare(meter.left)) },
      right: { avgDb: round1(toDb(meter.totR / frames)), silentShare: round2(silentShare(meter.right)) }
    },
    correlation: correlation === null ? null : round2(correlation)
  };
}

function timeline(meter) {
  const n = meter.left.length;
  const bucket = Math.max(1, Math.ceil(n / TIMELINE_POINTS));
  const reduce = (arr) => {
    const out = [];
    for (let i = 0; i < n; i += bucket) {
      let peak = -100;
      for (let j = i; j < Math.min(n, i + bucket); j++) peak = Math.max(peak, arr[j]);
      out.push(round1(peak));
    }
    return out;
  };
  return { step: round2(bucket * TICK_SECONDS), left: reduce(meter.left), right: reduce(meter.right) };
}

const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;

async function analyzeFile(file) {
  const { info, audio } = await probe(file);

  const defaultIdx = audio.findIndex((s) => s.disposition && s.disposition.default === 1);
  const audioIndex = defaultIdx >= 0 ? defaultIdx : 0;
  const stream = audio[audioIndex];
  const channels = Number(stream.channels) || 0;
  if (channels < 1) {
    throw new AnalysisError('unreadable', 'We could not read the audio layout of this file.');
  }

  const duration = Number(info.format.duration) || Number(stream.duration) || 0;
  const tags = stream.tags || {};
  const fileInfo = {
    container: String((info.format.format_name || '').split(',')[0] || 'unknown'),
    codec: stream.codec_name || 'unknown',
    profile: stream.profile || null,
    channels,
    layout: stream.channel_layout || null,
    sampleRate: Number(stream.sample_rate) || null,
    durationSeconds: round1(duration),
    audioTracks: audio.length,
    track: audioIndex + 1,
    trackLabel: tags.title || tags.language || null
  };

  const note = audio.length > 1
    ? `This file has ${audio.length} audio tracks. Track ${audioIndex + 1} (the default) was checked.`
    : null;

  // Like the extension's Force left / Force right: available for plain two-channel
  // audio only. Never for Dolby/DTS or surround, which are never re-mixed.
  const canForce = channels === 2 && !DOLBY_CODECS.has(fileInfo.codec);

  const base = { file: fileInfo, note, levels: null, correlation: null, timeline: null, gapDb: null };
  const result = (extra) => ({
    ...base,
    ...extra,
    actions: {
      fixed: extra.outcome === 'fix',
      original: true,
      force: canForce && extra.outcome !== 'silent'
    }
  });

  // Dolby / DTS: never decode and re-encode. Keep the original bitstream.
  if (DOLBY_CODECS.has(fileInfo.codec)) {
    return { audioIndex, ...result({
      outcome: 'preserve',
      code: 'dolby',
      reason: 'This is Dolby or DTS audio. Re-encoding would lose spatial detail, so it is left untouched.'
    }) };
  }

  // Surround and other multichannel layouts: channels have distinct jobs.
  if (channels > 2) {
    return { audioIndex, ...result({
      outcome: 'preserve',
      code: 'multichannel',
      reason: `This file has ${channels} channels. Surround audio is never mixed down here, so it is left untouched.`
    }) };
  }

  const meter = await decodeLevels(file, audioIndex);
  const summary = summarise(meter);
  const decision = channels === 1
    ? {
        outcome: 'preserve',
        code: 'mono',
        reason: 'This file has one channel. It already plays the same in both ears.'
      }
    : classify(meter.left, meter.right);

  return {
    audioIndex,
    ...result({ ...decision, ...summary, timeline: timeline(meter) })
  };
}

// ---------------------------------------------------------------- transforms

async function renderFixed(input, output, audioIndex, side) {
  const pan = side === 'left' ? 'pan=stereo|c0=c0|c1=c0' : 'pan=stereo|c0=c1|c1=c1';
  await runCapture('ffmpeg', [
    '-nostdin', '-y', '-v', 'error', '-i', input,
    '-map', `0:a:${audioIndex}`, '-vn', '-sn', '-dn',
    '-af', pan, '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart',
    '-f', 'ipod', output
  ], TOOL_TIMEOUT_MS);
}

// Stream copy: the original audio bitstream, bit for bit, in a Matroska audio container.
async function extractOriginal(input, output, audioIndex) {
  await runCapture('ffmpeg', [
    '-nostdin', '-y', '-v', 'error', '-i', input,
    '-map', `0:a:${audioIndex}`, '-vn', '-sn', '-dn',
    '-c:a', 'copy', '-f', 'matroska', output
  ], TOOL_TIMEOUT_MS);
}

// A listening copy for the browser player: AAC in M4A, mixed to two channels.
// Only for playback on the page; the original download stays a bit-for-bit copy.
async function renderPreview(input, output, audioIndex) {
  await runCapture('ffmpeg', [
    '-nostdin', '-y', '-v', 'error', '-i', input,
    '-map', `0:a:${audioIndex}`, '-vn', '-sn', '-dn',
    '-ac', '2', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart',
    '-f', 'ipod', output
  ], TOOL_TIMEOUT_MS);
}

module.exports = {
  AnalysisError,
  analyzeFile,
  classify,
  renderFixed,
  extractOriginal,
  renderPreview,
  constants: { QUIET_DB, AUDIBLE_DB, MIN_GAP_DB, TICK_GAP_DB, REPAIR_SHARE, SILENT_SHARE, MIN_CONTENT_TICKS }
};
