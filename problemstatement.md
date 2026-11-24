Lopsided Audio Fixer
21 Nov 2026
The Idea
A simple tool that fixes audio hard-panned to one channel (common recording mistake on YouTube videos/podcasts, where listeners on earphones hear nothing in one ear) — upload or paste a link, the tool detects the lopsided channel and rebalances it so the audio plays properly in both ears.
The Problem
Some recordings end up with audio only on the left or right channel due to a mic/recording setup issue. Anyone listening on earphones misses half the audio. The fix (channel remix/rebalance) is simple with tools like ffmpeg or Audacity, but most people don't know this is fixable, or don't want to learn audio-editing software for a 30-second fix.
The Offer
• Auto-detect: analyze the audio to find which channel(s) actually carry signal
• Auto-fix: remix/rebalance so the same audio plays centered across both channels (or merge to mono)
• Scope decision — MVP is audio-only: output a corrected audio file first; re-muxing the fixed audio back into the original video file is a later step, since it adds real video-processing complexity (re-encoding, format handling, sync) beyond the core audio fix
• Simple upload → download flow, no editing skills required
Target Customer
• Anyone who's hit this exact annoying problem watching a YouTube video or podcast on earphones
• Content creators who want to quickly check/fix their own uploads before publishing
• As a free/portfolio tool rather than a monetized product, per the broader approach to these ideas
Go-to-Market: First Offer / MVP
A genuinely small, shippable-in-a-weekend scope:
• Simple web page: upload an audio/video file → ffmpeg-based backend detects and fixes the channel imbalance → download the corrected audio
• No accounts, no monetization needed to start — just a useful free tool to ship and share
• Natural next step once audio-only works: re-mux the fixed audio back into the original video file for a complete YouTube-ready fix
Open Questions / Next Steps
• Decide input method: direct file upload vs. pasting a YouTube link (the latter needs a download step first, and has its own ToS/legal considerations depending on how it's implemented)
• Handle edge cases: audio that's genuinely meant to be mono, or intentionally panned for stereo effect (avoid "fixing" something that wasn't broken)
• Pick the tech stack: ffmpeg command-line wrapped in a simple web backend is the fastest path
• Decide if video re-muxing is a fast-follow or stays out of scope entirely