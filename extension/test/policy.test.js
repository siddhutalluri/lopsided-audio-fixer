'use strict';
// Runs the extension's real detection logic (offscreen.js) over synthetic level
// readings shaped like real recordings: speech with pauses and quiet syllables,
// a noise floor on the "silent" side, steady music, and switching between videos.
//
//   node --test extension/test/

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'offscreen.js'), 'utf8');
const context = vm.createContext({
  chrome: { runtime: { onMessage: { addListener() {} }, sendMessage: () => Promise.resolve() } },
  console: { log() {} }, navigator: {}, AudioContext: class {}, setInterval, clearInterval, Float32Array, Math
});
vm.runInContext(source, context);
const { createState, step, setOverride } = context;

const TICKS_PER_SECOND = 10; // one reading per 100 ms
const seconds = (s) => s * TICKS_PER_SECOND;

// ------------------------------------------------------------ signal makers

function rng(seed) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

// Speech: phrases of 0.5 to 2.5 s separated by pauses, with quiet syllables inside.
function speech(rnd, ticks, level = -18) {
  const out = [];
  let speaking = true;
  let left = 5 + Math.floor(rnd() * 20);
  for (let i = 0; i < ticks; i++) {
    if (left-- <= 0) {
      speaking = !speaking;
      left = speaking ? 5 + Math.floor(rnd() * 20) : 2 + Math.floor(rnd() * 12);
    }
    if (speaking) out.push(rnd() < 0.15 ? -45 - rnd() * 10 : level + (rnd() - 0.5) * 14);
    else out.push(-62 - rnd() * 8);
  }
  return out;
}

const steady = (ticks, level = -16) => Array.from({ length: ticks }, (_, i) => level + 2 * Math.sin(i / 3));
const digitalSilence = (ticks) => Array(ticks).fill(-100);
const noiseFloor = (rnd, ticks, base = -72) => Array.from({ length: ticks }, () => base - rnd() * 6);
const hum = (rnd, ticks, base = -47, wobble = 6) => Array.from({ length: ticks }, () => base + (rnd() - 0.5) * wobble);
const offset = (arr, db) => arr.map((x) => x + db);
const concat = (...parts) => parts.flat();

// Runs the real step() over the readings; records the route and mode at each tick.
function run(left, right) {
  const state = createState();
  const routes = [];
  const modes = [];
  for (let i = 0; i < left.length; i++) {
    step(state, left[i], right[i]);
    routes.push(state.route);
    modes.push(state.mode);
  }
  return { routes, modes };
}

const everyFrom = (arr, from, value) => arr.slice(from).every((x) => x === value);
const changes = (arr) => arr.reduce((n, x, i) => n + (i > 0 && x !== arr[i - 1] ? 1 : 0), 0);

// ------------------------------------------------------------ repairs

test('speech on the left only is fixed within 6 seconds and stays fixed', () => {
  const rnd = rng(1);
  const { routes } = run(speech(rnd, seconds(60)), digitalSilence(seconds(60)));
  assert.ok(everyFrom(routes, seconds(6), 'left'), 'route should be left from 6 s on');
  assert.equal(changes(routes), 1, 'one change only, no flapping');
});

test('speech on the left with a noise floor on the silent side is fixed', () => {
  const rnd = rng(2);
  const { routes } = run(speech(rnd, seconds(60)), noiseFloor(rng(3), seconds(60)));
  assert.ok(everyFrom(routes, seconds(6), 'left'));
});

test('speech on one side with a hum floor around -47 dB on the other is fixed (a real video)', () => {
  const speechR = speech(rng(40), seconds(60), -18);
  const humL = hum(rng(41), seconds(60), -47);
  const result = run(humL, speechR);
  assert.ok(everyFrom(result.routes, seconds(6), 'right'), 'route should be right from 6 s on');
});

test('quieter speech (-26 dB) over a -47 dB hum floor is still fixed', () => {
  const { routes } = run(speech(rng(42), seconds(60), -26), hum(rng(43), seconds(60), -47));
  assert.ok(everyFrom(routes, seconds(6), 'left'));
});

test('speech with the other side 30 dB down (a faint leak, effectively one ear) is fixed', () => {
  const s = speech(rng(44), seconds(60), -16);
  const { routes } = run(s, offset(s, -30));
  assert.ok(everyFrom(routes, seconds(6), 'left'));
});

test('speech on the right only is fixed', () => {
  const rnd = rng(4);
  const { routes } = run(digitalSilence(seconds(60)), speech(rnd, seconds(60)));
  assert.ok(everyFrom(routes, seconds(6), 'right'));
});

test('steady music on one side is fixed within 4 seconds', () => {
  const { routes } = run(steady(seconds(30)), digitalSilence(seconds(30)));
  assert.ok(everyFrom(routes, seconds(4), 'left'));
});

test('nothing is repaired before 3 seconds of audio have been seen', () => {
  const { routes } = run(steady(seconds(30)), digitalSilence(seconds(30)));
  assert.ok(routes.slice(0, seconds(3) - 1).every((r) => r === 'preserve'));
});

// ------------------------------------------------------------ never repaired

const NEVER = [
  ['normal stereo speech, independent sides', () => [speech(rng(10), seconds(60)), speech(rng(11), seconds(60))]],
  ['dual mono speech', () => { const s = speech(rng(12), seconds(60)); return [s, s]; }],
  ['uneven stereo, right 12 dB lower', () => { const s = speech(rng(13), seconds(60)); return [s, offset(s, -12)]; }],
  ['uneven stereo, right 16 dB lower', () => { const s = speech(rng(15), seconds(60)); return [s, offset(s, -16)]; }],
  ['wide stereo, sides alternate', () => [
    Array.from({ length: seconds(60) }, (_, i) => (Math.floor(i / 20) % 2 ? -70 : -18)),
    Array.from({ length: seconds(60) }, (_, i) => (Math.floor(i / 20) % 2 ? -18 : -70))
  ]],
  ['right side active 40% of the time', () => {
    const s = speech(rng(14), seconds(60));
    return [s, s.map((x, i) => (i % 10 < 4 ? x - 3 : -100))];
  }],
  ['very quiet music on one side (-45 dB)', () => [steady(seconds(60), -45), digitalSilence(seconds(60))]]
];

for (const [name, make] of NEVER) {
  test(`never repaired: ${name}`, () => {
    const [l, r] = make();
    const { routes } = run(l, r);
    assert.ok(routes.every((x) => x === 'preserve'), 'must never leave preserve');
  });
}

test('both sides silent is reported as silent and not routed', () => {
  const { routes, modes } = run(digitalSilence(seconds(20)), digitalSilence(seconds(20)));
  assert.ok(routes.every((x) => x === 'preserve'));
  assert.equal(modes[modes.length - 1], 'silent');
});

// ------------------------------------------------------------ over time

test('a long pause in the middle keeps the repair, and resuming sound is still fixed', () => {
  const rnd = rng(20);
  const sound = (n) => speech(rnd, n);
  const left = concat(sound(seconds(30)), digitalSilence(seconds(12)), sound(seconds(30)));
  const right = digitalSilence(left.length);
  const { routes, modes } = run(left, right);
  assert.ok(everyFrom(routes, seconds(6), 'left'), 'route stays left through the pause');
  assert.ok(modes.slice(seconds(30) + 40, seconds(42)).includes('silent'), 'pause reported as silent');
  assert.equal(modes[modes.length - 1], 'left');
});

test('switching from a lopsided video to a stereo one reverts quickly without flapping', () => {
  const lopsidedL = speech(rng(30), seconds(30));
  const stereoL = speech(rng(31), seconds(30));
  const stereoR = speech(rng(32), seconds(30));
  const left = concat(lopsidedL, stereoL);
  const right = concat(digitalSilence(seconds(30)), stereoR);
  const { routes } = run(left, right);
  assert.equal(routes[seconds(29)], 'left');
  assert.ok(everyFrom(routes, seconds(30) + seconds(5), 'preserve'), 'preserve within 5 s of the switch');
  assert.equal(changes(routes), 2, 'preserve -> left -> preserve, nothing else');
});

test('a hard pan that ends reverts to preserve', () => {
  const left = concat(steady(seconds(20)), steady(seconds(20)));
  const right = concat(digitalSilence(seconds(20)), steady(seconds(20), -18));
  const { routes } = run(left, right);
  assert.equal(routes[seconds(19)], 'left');
  assert.ok(everyFrom(routes, seconds(25), 'preserve'));
});

// ------------------------------------------------------------ manual override

function feed(state, left, right) {
  for (let i = 0; i < left.length; i++) step(state, left[i], right[i]);
  return state;
}

test('Force left plays the left side in both ears at once and keeps doing so on normal stereo', () => {
  const state = createState();
  setOverride(state, 'left');
  assert.equal(state.route, 'left', 'applies before any audio is analysed');
  assert.equal(state.mode, 'forced-left');
  feed(state, speech(rng(50), seconds(40)), speech(rng(51), seconds(40)));
  assert.equal(state.route, 'left');
  assert.equal(state.mode, 'forced-left');
});

test('Force right plays the right side in both ears, even on silence and on a lopsided left', () => {
  const state = createState();
  setOverride(state, 'right');
  feed(state, speech(rng(52), seconds(30)), digitalSilence(seconds(30)));
  assert.equal(state.route, 'right');
  assert.equal(state.mode, 'forced-right');
});

test('forcing a side replaces an automatic repair', () => {
  const state = createState();
  feed(state, steady(seconds(10)), digitalSilence(seconds(10)));
  assert.equal(state.route, 'left');
  setOverride(state, 'right');
  assert.equal(state.route, 'right');
  assert.equal(state.mode, 'forced-right');
});

test('going back to Auto restores the original audio, then detection works again', () => {
  const state = createState();
  setOverride(state, 'left');
  setOverride(state, 'auto');
  assert.equal(state.route, 'preserve');
  assert.equal(state.mode, 'preserve');
  feed(state, speech(rng(53), seconds(30)), speech(rng(54), seconds(30)));
  assert.equal(state.route, 'preserve', 'normal stereo stays untouched in Auto');
  const lopsided = createState();
  setOverride(lopsided, 'left');
  setOverride(lopsided, 'auto');
  feed(lopsided, steady(seconds(10)), digitalSilence(seconds(10)));
  assert.equal(lopsided.route, 'left', 'a real hard pan is detected again after Auto');
});

test('an unknown value falls back to Auto', () => {
  const state = createState();
  setOverride(state, 'both');
  assert.equal(state.override, 'auto');
  assert.equal(state.route, 'preserve');
});
