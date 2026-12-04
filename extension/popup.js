// Popup: starts/stops fixing the audio of the active tab, shows the detected
// mode and live left/right level meters. Clicking the button is a user gesture,
// which tabCapture requires.

const btn = document.getElementById('toggle');
const panel = document.getElementById('panel');
const stateEl = document.getElementById('state');
const modeEl = document.getElementById('mode');
const errorEl = document.getElementById('error');
const noteEl = document.getElementById('note');
const hintEl = document.getElementById('hint');
const optionButtons = [...document.querySelectorAll('[data-override]')];
const valueLeft = document.getElementById('value-left');
const valueRight = document.getElementById('value-right');
const fillLeft = document.getElementById('fill-left');
const fillRight = document.getElementById('fill-right');

const MODE_LABELS = {
  preserve: 'Original audio kept',
  left: 'Left to both ears',
  right: 'Right to both ears',
  'forced-left': 'Forced left',
  'forced-right': 'Forced right',
  silent: 'No sound on this tab',
  multichannel: 'Surround kept as is'
};

// Map dB (-60..0) to a 0..100% meter width.
const toPercent = (db) => Math.round(Math.min(1, Math.max(0, (db + 60) / 60)) * 100);

const HINTS = {
  auto: 'Fixes on its own when one side is much quieter.',
  left: 'Plays the left side in both ears.',
  right: 'Plays the right side in both ears.'
};

const dbText = (db) => (db <= -60 ? 'silent' : `${Math.round(db)} dB`);

function render({ running, mode, levels, note, override }) {
  panel.dataset.state = running ? 'on' : 'off';
  stateEl.textContent = running ? 'Fixing this tab' : 'Off';
  modeEl.textContent = running ? (MODE_LABELS[mode] || 'Listening') : '';
  btn.textContent = running ? 'Stop fixing this tab' : 'Fix this tab';

  const left = running && levels ? toPercent(levels.left) : 0;
  const right = running && levels ? toPercent(levels.right) : 0;
  fillLeft.style.width = left + '%';
  fillRight.style.width = right + '%';
  valueLeft.textContent = running && levels ? dbText(levels.left) : '';
  valueRight.textContent = running && levels ? dbText(levels.right) : '';
  noteEl.textContent = running && mode === 'preserve' && note ? note : '';
  optionButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.override === override)));
  hintEl.textContent = HINTS[override] || HINTS.auto;
}

async function refresh() {
  const { running = false, mode = null, levels = null, note = null, override = 'auto' } =
    await chrome.storage.session.get(['running', 'mode', 'levels', 'note', 'override']);
  render({ running, mode, levels, note, override });
}

btn.addEventListener('click', async () => {
  btn.disabled = true;
  errorEl.textContent = '';
  try {
    const { running } = await chrome.storage.session.get('running');

    if (running) {
      await chrome.runtime.sendMessage({ type: 'stop' });
      await chrome.storage.session.set({ running: false, mode: null, levels: null, note: null, override: 'auto' });
    } else {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
      const res = await chrome.runtime.sendMessage({ type: 'start', streamId });
      if (!res || !res.ok) throw new Error(res?.error || 'Could not start on this tab.');
      await chrome.storage.session.set({ running: true, mode: 'preserve' });
      const { override = 'auto' } = await chrome.storage.session.get('override');
      if (override !== 'auto') await chrome.runtime.sendMessage({ type: 'override', value: override });
    }
  } catch (err) {
    errorEl.textContent = err.message;
  } finally {
    btn.disabled = false;
    await refresh();
  }
});

// Choosing a side: remembered, and applied straight away when a tab is being fixed.
optionButtons.forEach((button) => button.addEventListener('click', async () => {
  errorEl.textContent = '';
  const value = button.dataset.override;
  await chrome.storage.session.set({ override: value });
  const { running } = await chrome.storage.session.get('running');
  if (running) {
    const res = await chrome.runtime.sendMessage({ type: 'override', value });
    if (!res || !res.ok) errorEl.textContent = res?.error || 'Could not change the side.';
  }
  await refresh();
}));

// Keep the popup live while it is open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session') refresh();
});

refresh();
