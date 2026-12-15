# Delights Voice Clone

A local-first Burmese and English voice-cloning studio powered by **Next.js** and **VoxCPM2** running directly on your own NVIDIA GPU (with CPU fallback).

## Key Features

- **100% Local & Private:** Reference voice samples, generated audio, scripts, and checkpoints stay on your machine under `data/`.
- **Burmese & English Normalization:** Local pronunciation lexicon + spoken number normalization for Burmese and English digits, years, percentages, currencies, and phone numbers.
- **Inline Audio Control Tags:** Supports 16 emotions, 6 delivery styles, 12 vocalizations, and custom `[pause Xs]` tags.
- **Segment Studio (History):**
  - Edit text, emotion, and vocalization cues per segment and regenerate individual chunks.
  - Compare and switch instantly among up to 5 saved takes per segment.
  - **Instant Per-Chunk Speed (`0.80x – 1.25x`):** Pitch-preserving WSOLA time-stretch re-merges the master WAV in seconds without GPU re-inference.
- **Long-Script Resilience:** Automatic per-chunk disk checkpoints (resume on retry), 48 kHz 24-bit mono PCM mastering, chunk loudness matching, and automatic UI re-attach on reload.

---

## Quick Setup on a New Windows PC

### 1. Clone the repository
```bash
git clone <your-github-repo-url>
cd delights-voice-clone