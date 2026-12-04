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

### When auto-detect misses

Use the choice under the meters:

- **Auto** (default) detects a lopsided recording by itself.
- **Force left** plays the left side in both ears, immediately.
- **Force right** plays the right side in both ears, immediately.

Forcing turns detection off until you go back to Auto, and it applies at once (no 3 second wait). A choice made before pressing **Fix this tab** is applied when fixing starts. Stopping resets it to Auto. It does not apply to surround audio, which is never touched.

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
| One side carries at least 20 dB less energy than the other across the moments with sound, and is at least 10 dB lower in 90% of them | **Repair**: the louder side plays in both ears |
| Normal, wide, or binaural stereo, and uneven mixes under 20 dB apart | Preserved |
| Mono and dual mono | Preserved |
| One channel only intermittently silent | Preserved |
| More than 2 channels (surround, 5.1, 7.1, immersive) | Preserved, never analysed |
| Both channels silent | Reported as "No sound on this tab" |
| Tab with no capturable audio | Error shown in the popup |

Nothing is repaired until 3 seconds have been seen, and at least 1.2 seconds of that must be sound, so the first moments always play unchanged. Only moments with sound are judged, so pauses and quiet syllables in speech do not stop a repair. The comparison is between the two sides' energy, not a fixed silence level, so a hum or noise floor on the quiet side does not block a repair. Once a repair is on it stays through silent pauses, and it switches off within a few seconds if the muted side starts keeping up (for example when you open a different video). When the extension leaves a recording alone, the popup shows each side's level and the gap it measured.

## Limits (v0.1)

- The extension only sees the decoded audio the browser is playing. It cannot read Dolby or Atmos metadata or the original bitstream. If Chrome delivers surround as 2 channels, the extension cannot tell, so the thresholds above are the only protection.
- Dual-mono, binaural, and intentional stereo are protected by the consistency rules, not by format detection.

- Chromium browsers only (Chrome, Edge, Brave). `tabCapture` is not available in Safari or Firefox.
- Only one tab at a time.
- Some DRM-protected streams cannot be captured.
- Auto-detect could misfire on content that is intentionally one-sided for long stretches.
- Start/stop state is stored in session storage. If Chrome restarts the extension, the popup may show a stale state. Click **Stop** and then **Fix** to reset it.

## Tests

```
node --test extension/test/
```

Runs the real detection logic over speech-like level readings: left-only and right-only speech (with and without a noise floor), steady music, pauses, switching between videos, and the cases that must never be repaired (stereo, dual mono, uneven, alternating, intermittent, very quiet).

## Next steps

- Show the detected mode in the popup.
- Icons for the toolbar.
