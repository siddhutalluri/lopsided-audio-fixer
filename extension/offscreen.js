// Offscreen document: captures the tab's audio and applies the safety policy.
//
// Policy: repair only a clear, sustained hard pan in conventional stereo.
// Everything else is passed through unchanged.
//
//   preserve      normal stereo, mono, dual mono, uneven or uncertain audio
//   left / right  one side much quieter than the other, all the time, while the other carries sound
//                 -> copy the active channel to both ears (AUTO-FIX)
//   silent        both channels silent -> nothing to repair; any repair stays in place
//   multichannel  more than 2 channels (surround / immersive) -> never touched
//
// Signal flow (repair path):
//   tab audio -> splitter (L, R) -> gain matrix -> merger (L out, R out) -> speakers

// ROUTES[route][input][output] = gain from input channel to output channel.
const ROUTES = {
  preserve: [[1, 0], [0, 1]],
  left:     [[1, 1], [0, 0]],  // left channel to both ears, right muted
  right:    [[0, 0], [1, 1]]   // right channel to both ears, left muted
};

// Detection settings. Conservative on purpose: a false repair damages a recording.
const TICK_MS = 100;           // how often the level is sampled
const WINDOW_TICKS = 30;       // 3 seconds of history
const MIN_CONTENT_TICKS = 12;  // moments with sound needed in the window before judging
const REVERT_TICKS = 20;       // recent history used to notice that a pan has ended
const QUIET_DB = -50;          // both sides below this means silence
const AUDIBLE_DB = -35;        // a moment counts as sound when either side is above this
const MIN_GAP_DB = 20;         // the louder side must carry this much more energy than the other
const TICK_GAP_DB = 10;        // and be at least this far above it in most moments with sound
const REPAIR_SHARE = 0.9;      // share of moments with sound the pattern must hold for
const SILENT_SHARE = 0.9;      // share of the window both sides must be silent

let ctx = null;
let stream = null;
let timer = null;
let analysers = [];
let gains = null;              // gains[input][output] GainNodes (repair path only)
let state = createState();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'offscreen') return false;

  (async () => {
    if (msg.type === 'start') await start(msg.streamId);
    if (msg.type === 'stop') stop();
    if (msg.type === 'override') applyOverride(msg.value);
  })().then(
    () => sendResponse({ ok: true }),
    (err) => sendResponse({ ok: false, error: String(err.message || err) })
  );

  return true;
});

async function start(streamId) {
  stop();

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
      video: false
    });
  } catch (err) {
    throw new Error('Could not capture audio from this tab. It may have no sound.');
  }

  ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  const channelCount = stream.getAudioTracks()[0]?.getSettings().channelCount ?? 2;

  // Surround or immersive layouts: pass through untouched, never analyse or route.
  if (channelCount > 2) {
    source.connect(ctx.destination);
    publish('multichannel');
    console.log(`[Lopsided Audio Fixer] ${channelCount} channels detected, passing through`);
    return;
  }

  // A splitter with 2 outputs upmixes mono input, so mono tabs are handled as dual mono.
  const splitter = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(2);
  source.connect(splitter);

  analysers = [0, 1].map((i) => {
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;     // about 90 ms of audio per reading, nearly continuous at 100 ms
    splitter.connect(analyser, i);
    return analyser;
  });

  gains = [0, 1].map((i) => [0, 1].map((o) => {
    const gain = ctx.createGain();
    splitter.connect(gain, i);
    gain.connect(merger, 0, o);
    return gain;
  }));
  merger.connect(ctx.destination);

  state = createState();
  publish('preserve');
  applyRoute('preserve', true);
  timer = setInterval(tick, TICK_MS);
  console.log('[Lopsided Audio Fixer] started');
}

function tick() {
  const buffer = new Float32Array(analysers[0].fftSize);
  const db = [0, 1].map((c) => {
    analysers[c].getFloatTimeDomainData(buffer);
    let sum = 0;
    for (const s of buffer) sum += s * s;
    return Math.max(-100, 10 * Math.log10(sum / buffer.length + 1e-12));
  });

  chrome.runtime.sendMessage({ target: 'background', type: 'levels', left: db[0], right: db[1] }).catch(() => {});

  const before = { route: state.route, mode: state.mode, note: state.note };
  step(state, db[0], db[1]);
  if (state.route !== before.route) applyRoute(state.route, false);
  if (state.mode !== before.mode || state.note !== before.note) {
    if (state.mode !== before.mode) console.log(`[Lopsided Audio Fixer] mode: ${before.mode} -> ${state.mode}`);
    publish(state.mode, state.note);
  }
}

// ---------------------------------------------------------------- decisions
// Pure logic, no audio objects: this is what the tests run.
//
// The test is "is one side much quieter than the other, all the time?". It is
// measured on the moments that contain sound and compares energy, not a fixed
// silence level, so a hum or noise floor on the quiet side does not stop a repair.

function createState() {
  return { history: [[], []], route: 'preserve', mode: 'preserve', note: null, override: 'auto' };
}

// The user's choice from the popup: 'auto' (detect), or force one side to both ears.
// Forcing turns detection off; going back to auto starts detection fresh.
function setOverride(s, value) {
  s.override = value === 'left' || value === 'right' ? value : 'auto';
  s.history = [[], []];
  if (s.override === 'auto') {
    s.route = 'preserve';
    s.mode = 'preserve';
  } else {
    s.route = s.override;
    s.mode = `forced-${s.override}`;
  }
  s.note = null;
  return s;
}

// Feed one reading (dB for each channel). Updates state.route (what the audio
// does), state.mode and state.note (what the popup shows).
function step(s, leftDb, rightDb) {
  if (s.override !== 'auto') return s;   // forced by the user: detection is off

  for (const [c, db] of [[0, leftDb], [1, rightDb]]) {
    s.history[c].push(db);
    if (s.history[c].length > WINDOW_TICKS) s.history[c].shift();
  }
  const [left, right] = s.history;

  // A repair is already on: if the muted side now keeps up with the other, the pan
  // is over (a different video, or the recording was fixed). Revert at once.
  if (s.route !== 'preserve' && panHasEnded(left, right, s.route)) {
    s.route = 'preserve';
    s.mode = 'preserve';
    s.note = null;
    s.history = [[], []];
    return s;
  }

  const { verdict, note } = classify(left, right);
  if (verdict === 'unsure') return s;                          // not enough to judge: change nothing
  if (verdict === 'silent') { s.mode = 'silent'; s.note = null; return s; }  // pause: keep any repair
  s.route = verdict;                                           // 'preserve', 'left' or 'right'
  s.mode = verdict;
  s.note = note;
  return s;
}

const powerOf = (db) => Math.pow(10, db / 10);

// Judge the window. Only moments that contain sound count, so pauses and quiet
// syllables in speech do not stop a repair. A single odd moment never triggers one.
function classify(left, right) {
  if (left.length < WINDOW_TICKS) return { verdict: 'unsure', note: null };

  const pairs = left.map((l, i) => [l, right[i]]);

  const bothQuiet = pairs.filter(([l, r]) => l < QUIET_DB && r < QUIET_DB).length / pairs.length;
  if (bothQuiet >= SILENT_SHARE) return { verdict: 'silent', note: null };

  const audible = pairs.filter(([l, r]) => Math.max(l, r) > AUDIBLE_DB);
  if (audible.length < MIN_CONTENT_TICKS) return { verdict: 'unsure', note: null };

  const leftPower = audible.reduce((sum, [l]) => sum + powerOf(l), 0);
  const rightPower = audible.reduce((sum, [, r]) => sum + powerOf(r), 0);
  const louderIsLeft = leftPower >= rightPower;
  const gapDb = 10 * Math.log10(Math.max(leftPower, rightPower) / Math.max(1e-12, Math.min(leftPower, rightPower)));

  const consistent = audible.filter(([l, r]) => (louderIsLeft ? l - r : r - l) >= TICK_GAP_DB).length / audible.length;

  if (gapDb >= MIN_GAP_DB && consistent >= REPAIR_SHARE) {
    return { verdict: louderIsLeft ? 'left' : 'right', note: null };
  }
  const note = gapDb < MIN_GAP_DB
    ? `Sides are ${Math.round(gapDb)} dB apart. A fix needs ${MIN_GAP_DB}.`
    : 'The quieter side keeps up part of the time, so nothing was changed.';
  return { verdict: 'preserve', note };
}

// True when the side that is being muted has been keeping up with the other lately.
function panHasEnded(left, right, route) {
  const from = Math.max(0, left.length - REVERT_TICKS);
  let audible = 0;
  let keepingUp = 0;
  for (let i = from; i < left.length; i++) {
    if (Math.max(left[i], right[i]) > AUDIBLE_DB) {
      audible++;
      const gap = route === 'left' ? left[i] - right[i] : right[i] - left[i];
      if (gap < TICK_GAP_DB) keepingUp++;
    }
  }
  return audible >= 8 && keepingUp / audible >= 0.5;
}

// ------------------------------------------------------------------- output

// Apply the user's choice to the audio and tell the popup. Nothing to do when the
// audio is not routed here (not started, or surround passed through untouched).
function applyOverride(value) {
  if (!gains) return;
  setOverride(state, value);
  applyRoute(state.route, false);
  publish(state.mode, state.note);
}

// Tell the background worker so the popup can show the detected mode and why.
function publish(mode, note = null) {
  chrome.runtime.sendMessage({ target: 'background', type: 'mode', mode, note }).catch(() => {});
}

function applyRoute(route, immediate) {
  if (!ctx || !gains) return;
  const now = ctx.currentTime;
  for (let i = 0; i < 2; i++) {
    for (let o = 0; o < 2; o++) {
      const param = gains[i][o].gain;
      const target = ROUTES[route][i][o];
      if (immediate) {
        param.setValueAtTime(target, now);
      } else {
        // Short ramp avoids clicks when the route changes.
        param.setTargetAtTime(target, now, 0.05);
      }
    }
  }
}

function stop() {
  clearInterval(timer);
  timer = null;
  if (stream) stream.getTracks().forEach((track) => track.stop());
  if (ctx) ctx.close();
  stream = null;
  ctx = null;
  analysers = [];
  gains = null;
  state = createState();
}
