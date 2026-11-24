'use strict';
// Builds the files the site ships with:
//   public/samples/*          sample recordings the visitor can run through the tool
//   public/samples/analysis.json   the tool's real analysis of those samples (drawn on the page)
//   public/downloads/*.zip    the Chrome extension, ready to load unpacked
//
//   node scripts/build-assets.js

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { analyzeFile } = require('../lib/analyze');

const root = path.join(__dirname, '..');
const samples = path.join(root, 'public', 'samples');
const downloads = path.join(root, 'public', 'downloads');
fs.mkdirSync(samples, { recursive: true });
fs.mkdirSync(downloads, { recursive: true });

const ff = (...args) => execFileSync('ffmpeg', ['-nostdin', '-y', '-v', 'error', ...args]);

// A voice-like warble: pitch drifts, loudness pulses like phrases.
const phrase = (rate, pitch) =>
  `0.5*sin(2*PI*(${pitch}+80*sin(2*PI*0.7*t))*t)*pow(0.5+0.5*sin(2*PI*${rate}*t),2)`;
// A steady mix that never drops out: used for the normal stereo example.
const bed = (rate, pitch) =>
  `0.4*sin(2*PI*(${pitch}+40*sin(2*PI*0.5*t))*t)*(0.7+0.3*sin(2*PI*${rate}*t))`;

async function main() {
  const left = path.join(samples, 'lopsided-left.m4a');
  const stereo = path.join(samples, 'normal-stereo.m4a');
  const video = path.join(samples, 'no-audio.mp4');

  ff('-f', 'lavfi', '-i', `aevalsrc='${phrase(2.2, 200)}|0':s=44100:d=12`, '-c:a', 'aac', '-b:a', '96k', left);
  ff('-f', 'lavfi', '-i', `aevalsrc='${bed(1.1, 220)}|${bed(0.8, 330)}':s=44100:d=12`, '-c:a', 'aac', '-b:a', '96k', stereo);
  ff('-f', 'lavfi', '-i', 'color=c=0x444444:s=160x90:d=2', '-pix_fmt', 'yuv420p', video);

  const strip = ({ audioIndex, id, ...rest }) => rest;
  const analysis = {
    fixed: strip(await analyzeFile(left)),
    preserved: strip(await analyzeFile(stereo))
  };
  fs.writeFileSync(path.join(samples, 'analysis.json'), JSON.stringify(analysis));
  console.log('samples: fixed ->', analysis.fixed.outcome, '| preserved ->', analysis.preserved.outcome);

  // The extension, zipped under a friendly folder name.
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'laf-ext-'));
  const folder = path.join(stage, 'lopsided-audio-fixer-extension');
  fs.cpSync(path.join(root, '..', 'extension'), folder, { recursive: true });
  const zip = path.join(downloads, 'lopsided-audio-fixer-extension.zip');
  fs.rmSync(zip, { force: true });
  execFileSync('zip', ['-r', '-q', '-X', zip, 'lopsided-audio-fixer-extension', '-x', '*.DS_Store'], { cwd: stage });
  fs.rmSync(stage, { recursive: true, force: true });
  console.log('extension zip:', path.relative(root, zip), `${Math.round(fs.statSync(zip).size / 1024)} KB`);
}

main().catch((err) => { console.error(err); process.exit(1); });
