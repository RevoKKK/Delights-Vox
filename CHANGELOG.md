# Changelog

All notable changes to **Delights Vox** are documented in this file.

## [v1.1.0] - 2026-12-23

### Added
- **Multi-Speaker Podcast & Dialogue Studio:** Added `[ Single | Multi-Speaker ]` studio mode with an unlimited Cast Panel (`Host:`, `Guest:`, and Burmese speaker names), per-speaker Voice Profile / Clip / Voice Design assignment, Quick-Insert speaker chips, and automatic multi-speaker paste detection.
- **Per-Speaker Voice Consistency & Podcast Mixing:** Isolated F0/timbre consistency baselines per speaker, speaker-switch turn pauses, cross-speaker loudness balancing, negative cross-talk overlap (`-150ms` / `-250ms`), and optional equal-power Stereo L/R soundstage panning with stereo-linked mastering.
- **On-Demand Per-Speaker Stems & Speaker-Labeled SRT:** Added 1-click `Export Stems` (`stems/<Speaker>.wav` sample-aligned mono tracks for DAWs/video editors) and speaker-labeled / per-speaker SRT subtitle export.
- **Segment Studio Multi-Speaker Tools:** Added per-segment speaker badges, speaker filter pills, speaker reassignment on regenerate, overlap pause presets, and `Auto-Play Next` enabled by default.

### Fixed
- **Clean Studio Mastering (`audio_dsp.py`):** Replaced minimum-phase IIR de-esser with a zero-phase `sosfiltfilt` split-band de-esser, tightened peak limiter headroom cap (`<= 2.2 dB` GR, `-1.2 dBFS` ceiling), and added C1-smooth lookahead gain envelopes to eliminate rasp/distortion on loud speech peaks.

## [v1.0.4] - 2026-12-22

### Architecture & Local Engine
- **100% Local Unified Python FastAPI Runtime (`127.0.0.1:7860`):** Migrated all studio APIs, static UI serving (`out/`), project storage, Burmese normalization, Gemini AI script tools, audio mastering, and SRT generation into modular `local-server/api/` routes — removing Online HF mode, runtime Node.js server dependencies, and legacy Next.js API routes.
- **Full FP32 `AudioVAE` Precision Restored:** Disabled TF32 truncation on CUDA so VoxCPM2's `AudioVAE` encoder and 48 kHz vocoder run at full 32-bit floating-point precision for higher voice cloning fidelity and clarity.
- **Resident Local GPU Session:** Kept the local VoxCPM2 model resident while Delights Vox is open (removing mid-session idle VRAM unloading) and releasing GPU memory cleanly on exit.
- **v3 Checkpoint Cache Isolation:** Bumped checkpoint keys to `v3:` to prevent reusing stale takes from older precision/DSP runs.

### Audio Mastering & Playback
- **2-Stage Natural Studio Voice Mastering (`local-server/api/audio_dsp.py`):**
  - Replaced the `tanh()` waveshaper with a **Gentle Opto-Style Vocal Leveler** (22 ms attack, 220 ms release, soft 1.7:1 ratio) followed by a **Headroom-Respecting Transparent Lookahead Peak Limiter** (140 ms smooth release, `-1.0 dBFS` ceiling, zero harmonic distortion, zero audible pumping).
  - Removed early hard-clipping after the 70 Hz HPF so raw chunks retain full float32 headroom before mastering.
  - Restored `_parse_range_header` for full `200 OK` and `206 Partial Content` byte-range audio seeking on Master WAV playback.

### Burmese Localization & Smart SRT Export
- **Smart Burmese SRT Engine (`local-server/api/srt_utils.py`):**
  - Enforced sentence-first cue splitting on `။`, `.`, `?`, and `!`.
  - Enforced strict whitespace and clause-punctuation (`၊`, `,`) splitting so multi-syllable Burmese words stay intact.
  - Added opening-quote break preference and a Burmese possessive/modifier non-break guard (`ငါ့`, `ကိုယ့်`, `သူ့`, `ဒီ`, `အဲဒီ`, etc.) so phrases like `"ငါ့ ပိုက်ဆံတွေ` stay intact.
  - Tuned compact cue widths for **YouTube (16:9)** and **TikTok / Shorts (9:16)**.
- **Burmese Punctuation Normalization:** Removed stray spaces before `၊` and `။` after numeric and lexicon normalization.

### Security, UI & UX Polish
- **Localhost CSRF & Host Protection (`local-server/api/mount_all.py`):** Added FastAPI security middleware blocking non-localhost `Host` headers (DNS rebinding), cross-site `Sec-Fetch-Site` / `Origin` / `Referer` mutating requests, and setting `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: same-origin`.
- **WebView2 Launcher Hardening (`scripts/launcher/DelightsLauncher.cs`):** Enforced an `http://` / `https://` scheme whitelist before opening external links and normalized clean CRLF line endings.
- **UI & Theme Polish:** Removed all remaining Online HF UI dead code, removed the duplicate sidebar Lexicon button, and aligned modal backdrops (`StorageDataModal`, `ConfirmDialog`) to the Obsidian Dark token (`bg-studio-ink/75`).
- **Keyboard Ergonomics:** Added `Escape` close support to Segment Studio (`ChunkEditorModal`, closing open pickers first and guarding active jobs) and `Space` Play/Pause in Master Audio Preview (`AudioPreview`).
- **Local Storage & Atomic Writes:** Fixed `/api/storage/local` to read `_studio/job.md` metadata accurately and switched draft and `.env.local` saves to Windows-safe atomic replacement.
- **Windows Auto-GPU Setup & Native `.exe` (`v1.0.4`):** Added `scipy>=1.11.0`, upgraded `scripts/setup-delights.ps1` with automatic NVIDIA GPU/CUDA detection and pip constraints locking, updated `start-delights.sh` to port `7860`, recompiled `Delights-Vox.exe` (`v1.0.4`), removed legacy `scripts/launch-delights.ps1`, and hardened `.gitignore`.

## [v1.0.2] - 2026-12-18
- Projects workflow with clean domain folder structure, Auto Tags split popover, native inline VoxCPM2 vocalizations, granular Rewrite toggles, inline & inter-chunk pauses, Audio Preview redesign, and Burmese syllable counter.

## [v1.0.0] - 2026-12-16
- Initial Delights Vox release with Obsidian & Periwinkle Indigo theme, VoxCPM2 Burmese/English voice cloning, Burmese Lexicon, Segment Studio, and native Windows WebView2 launcher.
