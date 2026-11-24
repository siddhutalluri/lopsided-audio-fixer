// Offscreen document: captures the tab's audio and applies the V1 safety policy.
//
// Policy: repair only a clear, sustained hard pan in conventional stereo.
// Everything else is passed through unchanged.
//
//   preserve      normal stereo, mono, dual mono, uneven or uncertain audio
//   left / right  one channel consistently silent, the other clearly carries audio
//                 -> copy the active channel to both ears (AUTO-FIX)
//   silent        both channels silent -> nothing to repair
//   multichannel  more than 2 channels (surround / immersive) -> never touched
//
// Signal flow (repair path):
//   tab audio -> splitter (L, R) -> gain matrix -> merger (L out, R out) -> speakers

// ROUTES[mode][input][output] = gain from input channel to output channel.
const ROUTES = {
  preserve: [[1, 0], [0, 1]],
  silent:   [[1, 0], [0, 1]],
  left:     [[1, 1], [0, 0]],  // left channel to both ears, right muted
  right:    [[0, 0], [1, 1]]   // right channel to both ears, left muted
};

// Detection settings. Conservative on purpose: a false repair damages a recording.
const TICK_MS = 100;          // how often the level is sampled
const WINDOW_TICKS = 50;      // 5 seconds of history
const QUIET_DB = -50;         // a channel below this counts as silent
const ACTIVE_DB = -40;        // a channel above this counts as carrying audio
const MIN_GAP_DB = 35;        // median level gap needed before repairing
const REPAIR_SHARE = 0.9;     // share of the window the pattern must hold
const SILENT_SHARE = 0.9;     // share of the window both channels must be silent

let ctx = null;
let stream = null;
let timer = null;
let analysers = [];
let gains = null;             // gains[input][output] GainNodes (repair path only)
let mode = 'preserve';
let history = [[], []];       // per channel: recent dB readings, newest last

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'offscreen') return false;

  (async () => {
    if (msg.type === 'start') await start(msg.streamId);
    if (msg.type === 'stop') stop();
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
    report('multichannel');
    console.log(`[Lopsided Audio Fixer] ${channelCount} channels detected, passing through`);
    return;
  }

  // A splitter with 2 outputs upmixes mono input, so mono tabs are handled as dual mono.
  const splitter = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(2);
  source.connect(splitter);

  analysers = [0, 1].map((i) => {
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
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

  history = [[], []];
  report('preserve');
  applyRoute('preserve', true);
  timer = setInterval(tick, TICK_MS);
  console.log('[Lopsided Audio Fixer] started');
}

function tick() {
  const buffer = new Float32Array(analysers[0].fftSize);

  for (let c = 0; c < 2; c++) {
    analysers[c].getFloatTimeDomainData(buffer);
    let sum = 0;
    for (const s of buffer) sum += s * s;
    const db = Math.max(-100, 10 * Math.log10(sum / buffer.length + 1e-12));
    history[c].push(db);
    if (history[c].length > WINDOW_TICKS) history[c].shift();
  }

  const [left, right] = history;
  chrome.runtime.sendMessage({
    target: 'background',
    type: 'levels',
    left: left[left.length - 1],
    right: right[right.length - 1]
  }).catch(() => {});

  const next = classify(left, right);
  if (next !== mode) {
    console.log(`[Lopsided Audio Fixer] mode: ${mode} -> ${next}`);
    report(next);
    applyRoute(next, false);
  }
}

// Decide what to do from a full window of recent readings. Only a consistent
// pattern counts: a single loud or quiet moment never triggers a repair.
function classify(left, right) {
  if (left.length < WINDOW_TICKS) return 'preserve';

  const pairs = left.map((l, i) => [l, right[i]]);
  const share = (test) => pairs.filter(test).length / pairs.length;
  const medianGap = median(pairs.map(([l, r]) => l - r));

  if (share(([l, r]) => l < QUIET_DB && r < QUIET_DB) >= SILENT_SHARE) return 'silent';

  const leftOnly = share(([l, r]) => l > ACTIVE_DB && r < QUIET_DB) >= REPAIR_SHARE;
  const rightOnly = share(([l, r]) => l < QUIET_DB && r > ACTIVE_DB) >= REPAIR_SHARE;

  if (leftOnly && medianGap >= MIN_GAP_DB) return 'left';
  if (rightOnly && medianGap <= -MIN_GAP_DB) return 'right';
  return 'preserve';
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

// Record the mode and tell the background worker so the popup can show it.
function report(next) {
  mode = next;
  chrome.runtime.sendMessage({ target: 'background', type: 'mode', mode: next }).catch(() => {});
}

function applyRoute(next, immediate) {
  if (!ctx || !gains) return;
  const now = ctx.currentTime;
  for (let i = 0; i < 2; i++) {
    for (let o = 0; o < 2; o++) {
      const param = gains[i][o].gain;
      const target = ROUTES[next][i][o];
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
  history = [[], []];
  mode = 'preserve';
}
