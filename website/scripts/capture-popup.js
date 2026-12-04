'use strict';
// Takes real screenshots of the extension's own popup (its real HTML, CSS and script)
// in two states, for the website. Only the chrome.* APIs are stubbed.
//
//   node scripts/capture-popup.js

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const extension = path.join(__dirname, '..', '..', 'extension');
const out = path.join(__dirname, '..', 'public', 'img');
fs.mkdirSync(out, { recursive: true });

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'laf-popup-'));
fs.copyFileSync(path.join(extension, 'popup.js'), path.join(stage, 'popup.js'));

const states = {
  'popup-off': { running: false },
  // Levels are the real peaks of the sample recording on the site (left only).
  'popup-fixing': { running: true, mode: 'left', levels: { left: -12.2, right: -100 } }
};

for (const [name, session] of Object.entries(states)) {
  const stub = `<script>
    const session = ${JSON.stringify(session)};
    window.chrome = {
      storage: {
        session: { get: async () => session, set: async () => {} },
        onChanged: { addListener() {} }
      },
      runtime: { sendMessage: async () => ({ ok: true }) },
      tabs: { query: async () => [{ id: 1 }] },
      tabCapture: { getMediaStreamId: async () => 'x' }
    };
  </script>`;
  const html = fs.readFileSync(path.join(extension, 'popup.html'), 'utf8')
    .replace('<script src="popup.js"></script>', `${stub}\n<script src="popup.js"></script>`);
  fs.writeFileSync(path.join(stage, `${name}.html`), html);

  const target = path.join(out, `${name}.png`);
  const run = spawnSync(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2',
    '--window-size=280,318', '--virtual-time-budget=2000',
    `--screenshot=${target}`, `file://${path.join(stage, `${name}.html`)}`
  ], { encoding: 'utf8', timeout: 60_000 });
  if (run.status !== 0 || !fs.existsSync(target)) {
    console.error(run.stderr);
    process.exit(1);
  }
  console.log('wrote', path.relative(path.join(__dirname, '..'), target));
}

fs.rmSync(stage, { recursive: true, force: true });
