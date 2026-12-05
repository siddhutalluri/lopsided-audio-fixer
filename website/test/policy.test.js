'use strict';
// End to end: real audio files for every case in the safety policy, sent through the real server.

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'laf-test-'));
process.env.JOBS_DIR = path.join(tmp, 'jobs');
fs.mkdirSync(process.env.JOBS_DIR, { recursive: true });

const { createServer } = require('../server');
const { analyzeFile } = require('../lib/analyze');

const ff = (...args) => execFileSync('ffmpeg', ['-nostdin', '-y', '-v', 'error', ...args]);
const file = (name) => path.join(tmp, name);
const SECONDS = 8;
const tone = (hz) => ['-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=${SECONDS}:sample_rate=44100`];

// ---------------------------------------------------------------- fixtures

function makeFixtures() {
  ff(...tone(440), '-af', 'pan=stereo|c0=c0|c1=0*c0', file('left-only.wav'));
  ff(...tone(440), '-af', 'pan=stereo|c0=0*c0|c1=c0', file('right-only.wav'));
  ff(...tone(330), ...tone(550), '-filter_complex', '[0][1]amerge=inputs=2', file('wide-stereo.wav'));
  ff(...tone(330), ...tone(330), '-filter_complex', '[0]volume=1[a];[1]volume=0.25[b];[a][b]amerge=inputs=2', file('uneven.wav'));
  // The real-world case from a YouTube recording: sound on the right, a hum floor (~ -48 dB) on the left.
  ff('-f', 'lavfi', '-i', `anoisesrc=d=${SECONDS}:a=0.0078:c=white:r=44100`, ...tone(330),
    '-filter_complex', '[0][1]amerge=inputs=2', file('hum-left.wav'));
  ff(...tone(440), '-af', 'pan=stereo|c0=c0|c1=c0', file('dual-mono.wav'));
  ff(...tone(440), '-ac', '1', file('mono.wav'));
  ff('-f', 'lavfi', '-i', `anullsrc=r=44100:cl=stereo`, '-t', String(SECONDS), file('silent.wav'));
  // Right channel active for the first half only: intermittent, not a hard pan.
  ff(...tone(330), ...tone(550),
    '-filter_complex', "[1]volume=0:enable='gte(t,4)'[b];[0][b]amerge=inputs=2", file('intermittent.wav'));
  ff(...tone(440), '-af', 'pan=5.1|c0=c0|c1=c0|c2=c0|c3=c0|c4=c0|c5=c0', '-c:a', 'aac', file('surround.m4a'));
  ff(...tone(440), '-af', 'pan=stereo|c0=c0|c1=c0', '-c:a', 'eac3', file('dolby.mka'));
  ff('-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=2', '-pix_fmt', 'yuv420p', file('no-audio.mp4'));
  fs.writeFileSync(file('garbage.bin'), Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 37) % 251)));
  // Two tracks: track 1 is lopsided, track 2 is the default and normal stereo.
  ff(...tone(440), ...tone(330), ...tone(550),
    '-filter_complex', '[0]pan=stereo|c0=c0|c1=0*c0[t1];[1][2]amerge=inputs=2[t2]',
    '-map', '[t1]', '-map', '[t2]', '-disposition:a:0', '0', '-disposition:a:1', 'default', file('two-tracks.mka'));
}

// ------------------------------------------------------------------ server

let server;
let base;

test.before(async () => {
  makeFixtures();
  server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function upload(name) {
  const res = await fetch(`${base}/api/analyze?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    body: fs.readFileSync(file(name))
  });
  return { status: res.status, body: await res.json() };
}

// ------------------------------------------------------------------- cases

test('hard-panned left is fixed', async () => {
  const { status, body } = await upload('left-only.wav');
  assert.equal(status, 200);
  assert.equal(body.outcome, 'fix');
  assert.equal(body.side, 'left');
  assert.equal(body.actions.fixed, true);
});

test('sound on one side with a hum floor on the other is fixed (same rule as the extension)', async () => {
  const { body } = await upload('hum-left.wav');
  assert.equal(body.outcome, 'fix');
  assert.equal(body.side, 'right');
  assert.ok(body.gapDb >= 30, `gap ${body.gapDb} dB`);
});

test('hard-panned right is fixed', async () => {
  const { body } = await upload('right-only.wav');
  assert.equal(body.outcome, 'fix');
  assert.equal(body.side, 'right');
});

test('wide stereo is preserved', async () => {
  const { body } = await upload('wide-stereo.wav');
  assert.equal(body.outcome, 'preserve');
  assert.equal(body.actions.fixed, false);
});

test('uneven stereo (12 dB apart) is preserved', async () => {
  const { body } = await upload('uneven.wav');
  assert.equal(body.outcome, 'preserve');
});

test('dual mono is preserved', async () => {
  const { body } = await upload('dual-mono.wav');
  assert.equal(body.outcome, 'preserve');
  assert.ok(body.correlation > 0.99);
});

test('mono is preserved', async () => {
  const { body } = await upload('mono.wav');
  assert.equal(body.outcome, 'preserve');
  assert.equal(body.code, 'mono');
});

test('one channel intermittently silent is preserved', async () => {
  const { body } = await upload('intermittent.wav');
  assert.equal(body.outcome, 'preserve');
});

test('5.1 surround is preserved and never analysed', async () => {
  const { body } = await upload('surround.m4a');
  assert.equal(body.outcome, 'preserve');
  assert.equal(body.code, 'multichannel');
  assert.equal(body.timeline, null);
});

test('Dolby Digital Plus is preserved even when it looks lopsided or dual mono', async () => {
  const { body } = await upload('dolby.mka');
  assert.equal(body.outcome, 'preserve');
  assert.equal(body.code, 'dolby');
});

test('both channels silent is reported as silent', async () => {
  const { body } = await upload('silent.wav');
  assert.equal(body.outcome, 'silent');
  assert.equal(body.actions.fixed, false);
});

test('multiple tracks: the default track is checked, not the lopsided first one', async () => {
  const { body } = await upload('two-tracks.mka');
  assert.equal(body.file.audioTracks, 2);
  assert.equal(body.file.track, 2);
  assert.equal(body.outcome, 'preserve');
  assert.match(body.note, /2 audio tracks/);
});

test('video without audio is rejected', async () => {
  const { status, body } = await upload('no-audio.mp4');
  assert.equal(status, 422);
  assert.equal(body.code, 'no-audio');
});

test('corrupt or unsupported data is rejected', async () => {
  const { status, body } = await upload('garbage.bin');
  assert.equal(status, 422);
  assert.equal(body.code, 'unreadable');
});

// --------------------------------------------------------------- downloads

test('fixed download plays in both ears and keeps the recording', async () => {
  const { body } = await upload('left-only.wav');
  const res = await fetch(`${base}/api/download/${body.id}/fixed`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /left-only-fixed\.m4a/);
  const out = file('fixed-result.m4a');
  fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));

  const after = await analyzeFile(out);
  assert.equal(after.file.channels, 2);
  assert.equal(after.outcome, 'preserve');          // no longer lopsided
  assert.ok(after.correlation > 0.99);              // identical in both ears
  assert.ok(after.levels.right.avgDb > -40);        // and audible on the formerly silent side
});

test('original download keeps the original audio codec (stream copy)', async () => {
  const { body } = await upload('wide-stereo.wav');
  const res = await fetch(`${base}/api/download/${body.id}/original`);
  assert.equal(res.status, 200);
  const out = file('original-result.mka');
  fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
  const copied = await analyzeFile(out);
  assert.equal(copied.file.codec, 'pcm_s16le');
  assert.equal(copied.file.channels, 2);
});

test('a preserved recording has no fixed download', async () => {
  const { body } = await upload('wide-stereo.wav');
  const res = await fetch(`${base}/api/download/${body.id}/fixed`);
  assert.equal(res.status, 404);
});

test('unknown job ids are not found', async () => {
  const res = await fetch(`${base}/api/download/00000000-0000-0000-0000-000000000000/fixed`);
  assert.equal(res.status, 404);
});

test('static files cannot escape the public folder', async () => {
  const res = await fetch(`${base}/..%2f..%2fserver.js`);
  assert.notEqual(res.status, 200);
});

// ------------------------------------------------------------- forced sides

test('Force left makes a file where both ears play the left side', async () => {
  const { body } = await upload('wide-stereo.wav');
  assert.equal(body.outcome, 'preserve');
  assert.equal(body.actions.force, true);
  const res = await fetch(`${base}/api/download/${body.id}/left`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /wide-stereo-left-in-both-ears\.m4a/);
  const out = file('forced-left.m4a');
  fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
  const after = await analyzeFile(out);
  assert.equal(after.file.channels, 2);
  assert.ok(after.correlation > 0.99, 'both ears identical');
});

test('Force right on a hum-floor file gives the sound side in both ears', async () => {
  const { body } = await upload('hum-left.wav');
  const res = await fetch(`${base}/api/download/${body.id}/right`);
  assert.equal(res.status, 200);
  const out = file('forced-right.m4a');
  fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
  const after = await analyzeFile(out);
  assert.ok(after.correlation > 0.99);
  // the left ear now plays the sound side: same level as the right, far above the -48 dB hum
  assert.ok(Math.abs(after.levels.left.avgDb - after.levels.right.avgDb) < 1, `left ${after.levels.left.avgDb} dB, right ${after.levels.right.avgDb} dB`);
  assert.ok(after.levels.left.avgDb > -30, `left now ${after.levels.left.avgDb} dB`);
});

test('forcing a side is refused for surround, Dolby and mono', async () => {
  for (const name of ['surround.m4a', 'dolby.mka', 'mono.wav']) {
    const { body } = await upload(name);
    assert.equal(body.actions.force, false, name);
    const res = await fetch(`${base}/api/download/${body.id}/left`);
    assert.equal(res.status, 404, name);
  }
});

// ------------------------------------------------------------------- playing

test('the player gets a playable M4A for the fixed, original and forced versions', async () => {
  const { body } = await upload('left-only.wav');
  for (const kind of ['fixed', 'original', 'left', 'right']) {
    const res = await fetch(`${base}/api/play/${body.id}/${kind}`);
    assert.equal(res.status, 200, kind);
    assert.equal(res.headers.get('content-type'), 'audio/mp4', kind);
    assert.equal(res.headers.get('content-disposition'), 'inline', kind);
    assert.equal(res.headers.get('accept-ranges'), 'bytes', kind);
    assert.ok((await res.arrayBuffer()).byteLength > 1000, kind);
  }
});

test('the original listening copy is not the download: the download stays a bit-for-bit MKA', async () => {
  const { body } = await upload('wide-stereo.wav');
  const dl = await fetch(`${base}/api/download/${body.id}/original`);
  assert.equal(dl.headers.get('content-type'), 'audio/x-matroska');
  const out = file('still-original.mka');
  fs.writeFileSync(out, Buffer.from(await dl.arrayBuffer()));
  assert.equal((await analyzeFile(out)).file.codec, 'pcm_s16le');
});

test('the player can seek: byte ranges return 206 with the right slice', async () => {
  const { body } = await upload('left-only.wav');
  const whole = Buffer.from(await (await fetch(`${base}/api/play/${body.id}/fixed`)).arrayBuffer());
  const res = await fetch(`${base}/api/play/${body.id}/fixed`, { headers: { Range: 'bytes=100-199' } });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-range'), `bytes 100-199/${whole.length}`);
  const part = Buffer.from(await res.arrayBuffer());
  assert.equal(part.length, 100);
  assert.ok(part.equals(whole.subarray(100, 200)));
  const bad = await fetch(`${base}/api/play/${body.id}/fixed`, { headers: { Range: `bytes=${whole.length + 10}-` } });
  assert.equal(bad.status, 416);
});

test('no player version is served for a fix that did not happen or a side that cannot be forced', async () => {
  const kept = await upload('wide-stereo.wav');
  assert.equal((await fetch(`${base}/api/play/${kept.body.id}/fixed`)).status, 404);
  const surround = await upload('surround.m4a');
  assert.equal((await fetch(`${base}/api/play/${surround.body.id}/left`)).status, 404);
  assert.equal((await fetch(`${base}/api/play/${surround.body.id}/original`)).status, 200, 'surround can still be listened to');
});
