# Lopsided Audio Fixer (Chrome extension)

Fixes audio that is hard-panned to one channel so it plays in both ears. It works live on the tab you are listening to. Nothing is downloaded or uploaded.

## Install (unpacked, for development)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this `extension/` folder.

## Use

1. Play a video or podcast in a tab.
2. Click the extension icon, then **Fix this tab**.
3. If one channel is silent, the audio is routed to both ears. Click **Stop fixing this tab** to turn it off.

## Test without a real lopsided video

Generate a test file that is only on the left channel (run from the project root):

```
ffmpeg -f lavfi -i "sine=frequency=440:duration=20" -ac 2 -af "pan=stereo|c0=c0|c1=0*c0" test/left_only.wav
```

Then open `test/index.html` in Chrome, press play, and click **Fix this tab**. You should hear the tone in both ears.

## How it works

- `background.js` creates the offscreen document and relays messages.
- `offscreen.js` takes the tab's audio stream, splits the channels, and routes them through a gain matrix. It measures each channel's level every 250 ms. If one side is far quieter (about 20 dB or more), it routes the loud side to both outputs.
- `popup.js` is the UI. The button counts as the user gesture that `tabCapture` requires.

## Safety policy

Preserving is the default. A wrong repair can damage a recording, while leaving it alone does no harm. The extension repairs only a sustained, clear hard pan:

| Input | Result |
| --- | --- |
| One channel near-silent (below -50 dB) and the other active for at least 90% of a 5 second window, median gap of 35 dB or more | **Repair**: active channel to both ears |
| Normal, wide, uneven, or binaural stereo | Preserved |
| Mono and dual mono | Preserved |
| One channel only intermittently silent | Preserved |
| More than 2 channels (surround, 5.1, 7.1, immersive) | Preserved, never analysed |
| Both channels silent | Reported as "No sound on this tab" |
| Tab with no capturable audio | Error shown in the popup |

Nothing is repaired until a full 5 seconds of audio has been seen, so the first few seconds always play unchanged.

## Limits (v0.1)

- The extension only sees the decoded audio the browser is playing. It cannot read Dolby or Atmos metadata or the original bitstream. If Chrome delivers surround as 2 channels, the extension cannot tell, so the thresholds above are the only protection.
- Dual-mono, binaural, and intentional stereo are protected by the consistency rules, not by format detection.

- Chromium browsers only (Chrome, Edge, Brave). `tabCapture` is not available in Safari or Firefox.
- Only one tab at a time.
- No manual override yet (force mono or force left/right). Auto-detect only.
- Some DRM-protected streams cannot be captured.
- Auto-detect could misfire on content that is intentionally one-sided for long stretches.
- Start/stop state is stored in session storage. If Chrome restarts the extension, the popup may show a stale state. Click **Stop** and then **Fix** to reset it.

## Next steps

- Manual mode override in the popup.
- Show the detected mode in the popup.
- Icons for the toolbar.
