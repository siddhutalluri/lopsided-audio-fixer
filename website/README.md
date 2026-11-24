# Lopsided Audio Fixer: website

A free tool that finds audio stuck in one earphone and plays it in both ears, or leaves the file alone when nothing is clearly broken. The browser sends a file to a small Node server that wraps `ffprobe` and `ffmpeg`.

## Run

Needs Node 20 or newer and `ffmpeg` with `ffprobe` on the PATH. There are no npm dependencies.

```
npm run assets   # once: sample files, their analysis data, and the extension zip
npm start        # http://127.0.0.1:3000  (PORT and HOST can be set)
npm test         # 18 end-to-end cases, each on a real generated audio file
```

## How it decides

Preserving is the default. The server repairs only a sustained, clear hard pan in conventional two-channel audio.

| Input | Result |
| --- | --- |
| One channel below -50 dB and the other above -40 dB for at least 90% of the sound, median gap of 35 dB or more | **Fixed**: the active channel plays in both ears (AAC in an M4A) |
| Normal, wide, uneven or binaural stereo | Left as it is |
| Mono, dual mono | Left as it is |
| One channel only intermittently silent | Left as it is |
| More than 2 channels (5.1, 7.1, immersive) | Left as it is, never analysed |
| Dolby Digital, Dolby Digital Plus, Atmos, TrueHD, DTS | Left as it is, never decoded |
| Less than 3 seconds of sound | Left as it is |
| Both channels silent | Reported as nothing to fix |
| Several audio tracks | The default track is checked, and the page says so |
| No audio track, unreadable or undecodable file | Error with the reason |

Files that are left as they are come back as the original audio stream copied bit for bit into an MKA file, never re-encoded.

## Endpoints

- `POST /api/analyze?name=<file name>` with the raw file as the body returns the analysis as JSON.
- `GET /api/download/<id>/fixed` returns the repaired M4A, only when the outcome is "fix".
- `GET /api/download/<id>/original` returns the original audio stream.

## Limits and housekeeping

- Uploads are capped at 250 MB and 3 at a time (a 503 "busy" otherwise).
- Uploaded files live in the OS temp folder (`JOBS_DIR` overrides it) and are deleted after 30 minutes.
- ffmpeg is spawned with an argument array, never a shell, and uploads are stored as `input.bin`, so a file name never reaches a command line or path.

## Folders

- `server.js`, `lib/analyze.js`: the server and the audio logic.
- `public/`: the page (`index.html`, `styles.css`, `app.js`), the Coral theme files, `samples/`, `img/` (real screenshots of the extension popup) and `downloads/`.
- `scripts/build-assets.js` builds the samples and the extension zip. `scripts/capture-popup.js` retakes the popup screenshots (needs Chrome).
- `test/policy.test.js` is the safety-policy suite.

## Not done yet

- Re-muxing the fixed audio back into the original video.
- Rate limiting per visitor. Put the server behind a reverse proxy before exposing it publicly.
- The extension is not on the Chrome Web Store, so the site offers it as a zip to load unpacked.
