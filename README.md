<div align="center">
  <img src="public/assets/icons/app-icon.png" alt="Delights Vox Logo" width="120" height="120" />
  <h1>Delights Vox</h1>
  <p><strong>AI Voice Lab — 100% Local Burmese &amp; English Voice Cloning Desktop Studio</strong></p>
  <p>
    Powered by local <strong>VoxCPM2</strong> on a unified <strong>Python FastAPI</strong> server (NVIDIA CUDA / Apple Silicon MPS / CPU) with
    Full FP32 AudioVAE fidelity, 2-Stage Natural Studio Mastering, Smart Myanmar SRT Export, Burmese Pronunciation QA, Gemini AI Script Tools, and Segment Studio.
  </p>

  <p>
    <img src="https://img.shields.io/badge/Version-v1.1.0-818CF8?style=for-the-badge" alt="Version v1.1.0" />
    <img src="https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Linux-0F172A?style=for-the-badge" alt="Windows, mac, Linux" />
    <img src="https://img.shields.io/badge/Engine-VoxCPM2%20Local-4F46E5?style=for-the-badge" alt="VoxCPM2 Local" />
    <img src="https://img.shields.io/badge/Stack-Python%20FastAPI%20%2B%20Static%20UI%20%2B%20WebView2-1E293B?style=for-the-badge" alt="Tech Stack" />
    <img src="https://img.shields.io/badge/License-Apache%202.0-10B981?style=for-the-badge" alt="Apache 2.0 License" />
  </p>

  <p>
    <a href="#features">Features</a> •
    <a href="#installation-guide">Installation Guide</a> •
    <a href="#user-guide">User Guide</a> •
    <a href="#inline-audio-tags-reference">Inline Tags</a> •
    <a href="#configuration--tuning">Configuration</a> •
    <a href="#privacy--security">Privacy &amp; Security</a> •
    <a href="#troubleshooting">Troubleshooting</a>
  </p>
</div>

---

## Features

### 100% Local Unified FastAPI Voice Engine (VoxCPM2)
- **Single-Server Architecture (`127.0.0.1:7860`):** One local Python FastAPI process (`local-server/server.py`) runs VoxCPM2 inference, all studio APIs, audio mastering, SRT export, and serves the static Studio UI (`out/`) — no runtime Node.js server required.
- **Full FP32 `AudioVAE` Precision:** Disables TF32 truncation on CUDA so VoxCPM2's `AudioVAE` encoder and 48 kHz vocoder run at full 32-bit floating-point precision for crisp speaker fidelity and clarity.
- **Resident Local GPU Session:** Loads the local VoxCPM2 model cleanly once and keeps it resident while Delights Vox is open, then releases GPU VRAM cleanly when you close the app.
- **Voice Profiles, Quality Gate & Raw/Cleaned A/B Preview:** Save reusable local reference voice profiles with quality checks and audition **Raw** vs. **Cleaned** studio-preprocessed reference audio before generating.
- **Voice Design Mode:** Create voices directly from text descriptions without uploading a reference clip.

### Burmese Narration QA, Pronunciation & Sentence-First Chunker
- **Sentence-First Two-Tier Chunking:** Packs 2–3 natural sentences per segment (soft target `260` chars, hard sentence ceiling `430` chars) while preserving sentence boundaries (`။`, `.`, `?`, `!`) and never breaking Burmese orthographic syllables.
- **Burmese Pronunciation Normalizer & Lexicon:** Automatically expands spoken numbers (`0-9` → English words, `၀-၉` → Burmese words), cleans punctuation spacing (no stray spaces before `၊` / `။`), and applies custom overrides from the **Burmese Pronunciation Lexicon** inside the Pronunciation Preview panel.

### Expressive Inline Tagging & Gemini AI Script Studio
- **34+ Canonical Inline Tags:** Control 16 Emotions, 6 Delivery Styles, 12 native one-shot Vocalizations, and custom Pause durations directly inside your script, with 3 intensity levels (`subtle`, `balanced`, `expressive`).
- **Gemini AI Script Tools:** Dedicated **Script** tab (`Ctrl+2` / `Cmd+2`) for long-form narration rewriting with granular toggle controls, live Gemini model discovery, automatic draft sync to Voice Over, and **Auto Add** inline tagging at sentence/paragraph starts.

### 2-Stage Natural Studio Mastering, Smart Myanmar SRT & Projects Studio
- **2-Stage Natural Studio Voice Mastering (`48 kHz / 24-bit Mono PCM WAV`):**
  1. **Gentle Opto-Style Vocal Leveler:** Slow `22 ms` attack and smooth `220 ms` release softly tame loud peaks without dulling consonants or crushing natural dynamics.
  2. **Headroom-Respecting LUFS & Transparent Lookahead Limiter:** ITU-R BS.1770-4 K-weighted loudness mastering (**YouTube `-14 LUFS`**, **Podcast `-16 LUFS`**, or **Raw Peak `-1 dB`**) paired with a `140 ms` smooth lookahead peak limiter (`-1.0 dBFS` ceiling, zero waveshaper distortion, zero pumping).
- **Smart Myanmar-Optimized `.srt` Export (YouTube & TikTok):**
  - Always starts a new cue on sentence endings (`။`, `.`, `?`, `!`).
  - Strictly prefers whitespace and clause punctuation (`၊`, `,`) so multi-syllable Burmese words stay intact.
  - Protects Burmese possessives and modifiers (`ငါ့`, `ကိုယ့်`, `သူ့`, `ဒီ`, `အဲဒီ`, etc.) and breaks cleanly before opening quotes (`"`, `“`).
  - Compact cue lengths calibrated for **YouTube (16:9)** and **TikTok / Shorts (9:16)**.
- **Clean Projects Workflow & Segment Studio:** Every run saves cleanly into `data/projects/<date>_<title>/` (Master WAV + `script.md` at the root, `_studio/` for `job.md`, `raw.wav`, and `chunks/`). Open **Chunks** in **Projects** (`Ctrl+3` / `Cmd+3`) to inspect QA badges, regenerate individual segments, compare up to **5 saved takes**, or apply pitch-preserving WSOLA per-segment speed adjustments with automatic master WAV & SRT re-sync.
- **Clean Mid-Generation Stop & Checkpoint Resume:** Stop long runs cleanly after the active segment while preserving completed chunks in cache so clicking **Generate** resumes automatically.

### Native Desktop & Cross-Platform Launchers
- **Native Windows WebView2 App (`Delights-Vox.exe`):** Dedicated borderless desktop window with native **Save As...** dialogs, single-instance focus, and automatic first-time hardware setup.
- **Smart PC Auto-Detection Setup:** Automatically detects NVIDIA GPUs and driver CUDA compatibility (with driver-version fallback & RTX 50-series support), locks matching CUDA `torch`/`torchaudio` via pip constraints so dependency resolution never overwrites CUDA with CPU PyTorch, and provides a dedicated **CPU-Only Setup** mode.
- **macOS & Linux Support:** Launch directly via `Delights-Vox.command` (macOS) or `./start-delights.sh` (macOS / Linux) on `http://127.0.0.1:7860`.

---

## Installation Guide

### System Requirements

| Requirement | Recommended (Local GPU) | CPU-Only Mode |
| :--- | :--- | :--- |
| **OS** | Windows 10/11 (64-bit), macOS 13+ (Apple Silicon), Linux (64-bit) | Windows 10/11 (64-bit), macOS 13+, Linux (64-bit) |
| **Python** | Python 3.10 – 3.12 *(3.13+ is not supported by VoxCPM2)* | Python 3.10 – 3.12 |
| **GPU / Hardware** | **Windows/Linux:** NVIDIA GPU with CUDA (6–8 GB+ VRAM recommended)<br>**macOS:** Apple Silicon M1–M4 (16 GB+ unified memory recommended) | Any modern 64-bit CPU |
| **Node.js** | **Not required** *(pre-built static `out/` is included; Node.js v20+ is only needed if editing `src/`)* | Not required |
| **FFmpeg** | *Optional* *(recommended for studio-grade chunk speed stretching; built-in WSOLA fallback included)* | Optional |

---

### Step 1 — Clone the Repository

```bash
git clone https://github.com/RevoKKK/Delights-Vox.git
cd Delights-Vox
```

---

### Option A — Windows 10 / 11 Installation (Recommended)

1. Double-click **`Delights-Vox.exe`** in the project root folder.
   > **Windows SmartScreen Notice:** Because the launcher is unsigned, Windows may display *"Windows protected your PC"* on first run. Click **More info → Run anyway**.
2. On a fresh PC, the **First-Time Setup Dialog** opens automatically:
   - **Recommended Setup — Auto-Detect GPU / CPU:** Automatically detects your NVIDIA GPU & compatible CUDA PyTorch wheel (or CPU fallback), installs Python 3.10–3.12 via `winget` if missing, creates `local-server/.voxcpm-venv` with locked CUDA PyTorch + VoxCPM2 + SciPy, and builds the static Studio UI (`out/`) if not present.
   - **CPU-Only Setup (No NVIDIA GPU):** Installs the lightweight CPU PyTorch build and VoxCPM2 for PCs without an NVIDIA GPU.
3. Keep **"Create Desktop & Start Menu shortcuts after setup"** checked if desired, then click **Start Setup**. Once complete, **Delights Vox** opens automatically.

#### Windows Launcher CLI Flags

| Command | Action |
| :--- | :--- |
| `Delights-Vox.exe` | Normal launch on `http://127.0.0.1:7860` |
| `Delights-Vox.exe --setup` | Re-open First-Time Setup (e.g., switch between CPU and CUDA GPU) |
| `Delights-Vox.exe --rebuild` | Rebuild the static Studio UI (`out/`) from `src/` before launching |
| `Delights-Vox.exe --stop` | Force-stop port `7860` and immediately release GPU VRAM |

---

### Option B — macOS & Linux Installation (1-Click Auto-Setup)

No manual virtual environment, PyTorch command, or Node.js build is required — the launcher detects your hardware and runs `scripts/setup-delights.sh` automatically on first launch.

- **macOS (Apple Silicon M1–M4 & Intel):**
  1. Double-click **`Delights-Vox.command`** in the project folder (or run `./start-delights.sh` in Terminal).
     > **macOS Gatekeeper Notice:** On first double-click, right-click **`Delights-Vox.command` → Open** to allow running an unsigned script.
  2. Automatically detects Python 3.10–3.12 (or installs `python@3.12` via Homebrew / `uv` if missing), configures **Apple Silicon Metal GPU (`mps`)** or Intel CPU, creates `local-server/.voxcpm-venv`, writes `.env.local`, and opens **`http://127.0.0.1:7860`**.

- **Linux (64-bit — NVIDIA CUDA or CPU):**
  1. *(First-time OS prerequisite if not installed)*:
     - **Ubuntu/Debian:** `sudo apt update && sudo apt install -y python3.12 python3.12-venv libsndfile1 ffmpeg`
  2. Run **`./start-delights.sh`** in the project folder.
  3. Automatically detects `nvidia-smi` & installs the matching locked **CUDA PyTorch wheel** (`cu128`–`cu118`) or CPU fallback, creates `local-server/.voxcpm-venv`, writes `.env.local`, registers a desktop Applications Menu shortcut (**Delights Vox**), and opens **`http://127.0.0.1:7860`**.
  4. Press `Ctrl+C` in the terminal to stop the server and release VRAM cleanly.

#### macOS & Linux Launcher CLI Flags

| Command | Action |
| :--- | :--- |
| `./start-delights.sh` | Normal launch (auto-runs first-time setup if `.voxcpm-venv` is missing) |
| `./start-delights.sh --setup` | Re-run automatic hardware detection & environment setup |
| `./start-delights.sh --cpu` | Force CPU-only PyTorch setup |
| `./start-delights.sh --recreate-venv` | Delete and cleanly rebuild `local-server/.voxcpm-venv` |
| `./start-delights.sh --rebuild-ui` | Rebuild the static Studio UI (`out/`) from `src/` (requires Node.js 20+) |

---

## User Guide

1. **Wait for Local Engine Ready:** The header status indicator shows when your local VoxCPM2 server (`127.0.0.1:7860`) is ready. *(First run downloads `openbmb/VoxCPM2` weights locally once.)*
2. **Voice Profile & Reference Audio:** Upload a clean reference clip (ideally **8 – 15 seconds** WAV/MP3), audition **Raw** vs. **Cleaned**, and save it as a reusable **Voice Profile**.
3. **Write, Rewrite & Tag:** Open **Script** (`Ctrl+2` / `Cmd+2`) to rewrite scripts with Gemini AI (configure your Gemini API key inside the Script or Auto Add modal — stored locally in `.env.local`) and sync into **Voice Over** (`Ctrl+1` / `Cmd+1`), or paste directly and insert inline tags manually / via **Auto Add**.
4. **Approve Burmese Pronunciation:** Review spoken-number expansions and custom **Lexicon** mappings in **Burmese Pronunciation Preview**, then click **Approve Pronunciation Preview**.
5. **Generate, Refine & Export:** Choose Mastering Loudness (**YouTube `-14 LUFS`**, **Podcast `-16 LUFS`**, or **Raw Peak `-1 dB`**) and click **Generate** (`Ctrl+Enter` / `Cmd+Enter`). Export the mastered 48 kHz / 24-bit WAV, **YT SRT**, or **TikTok SRT**, or open **Chunks** inside **Projects** (`Ctrl+3` / `Cmd+3`) to regenerate or fine-tune individual segments. Click **Storage** in the sidebar anytime to browse local project and shared folders.

---

## Keyboard Shortcuts

| Windows / Linux | macOS | Action |
| :--- | :--- | :--- |
| `Ctrl + 1` | `Cmd + 1` | Switch to **Voice Over** |
| `Ctrl + 2` | `Cmd + 2` | Switch to **Script** |
| `Ctrl + 3` | `Cmd + 3` | Switch to **Projects** |
| `Ctrl + B` | `Cmd + B` | Collapse / Expand Sidebar |
| `Ctrl + Enter` | `Cmd + Enter` | Start Voice Generation (on Voice Over page) |

---

## Inline Audio Tags Reference

Inline tags are written in square brackets inside your script. Use only the canonical tags below:

| Category | Supported Tags | Behavior |
| :--- | :--- | :--- |
| **Emotions (16)** | `[neutral]`, `[calm]`, `[warm]`, `[cheerful]`, `[excited]`, `[hopeful]`, `[curious]`, `[serious]`, `[confident]`, `[dramatic]`, `[suspenseful]`, `[sad]`, `[tender]`, `[angry]`, `[fearful]`, `[sarcastic]` | **Persistent** — stays active until changed or reset with `[neutral]`. |
| **Delivery (6)** | `[whisper]`, `[soft]`, `[shouting]`, `[storytelling]`, `[rushed]`, `[slow]` | **Persistent** — controls pacing and vocal projection until changed. |
| **Vocalizations (12)** | `[sighs]`, `[deep breath]`, `[exhales]`, `[chuckles]`, `[laughs]`, `[giggles]`, `[gasp]`, `[clears throat]`, `[coughs]`, `[snorts]`, `[crying]`, `[yawn]` | **One-shot** — attaches to the immediately following chunk (or trailing if at the end). |
| **Pauses** | `[pause 0.3s]`, `[pause 0.6s]`, `[pause 1.0s]`, `[pause 1.5s]`, `[short pause]`, `[long pause]`, `[pause Xs]` / `[pause Xms]` | Inserts exact silence (`150ms` – `4000ms`) after the preceding chunk. |

---

## Configuration & Tuning

Create or edit `.env.local` in the project root to tune generation behavior without rebuilding:

```env
# Local FastAPI bind host & port (default: 127.0.0.1:7860)
VOXCPM_HOST=127.0.0.1
VOXCPM_PORT=7860

# Local inference device: auto | cuda | mps | cpu (default: auto — CUDA -> Apple Silicon MPS -> CPU)
VOXCPM_DEVICE=cuda

# Model path or repo ID (default: openbmb/VoxCPM2)
VOXCPM_MODEL_DIR=openbmb/VoxCPM2

# Load built-in ZipEnhancer reference denoiser (1 = enabled, 0 = disabled)
VOXCPM_LOAD_DENOISER=1

# Default inference timesteps (default: 20; try 25 for tighter voice lock)
VOXCPM_TIMESTEPS=20

# Badcase retry ratio threshold (default: 5.4)
VOXCPM_RETRY_RATIO=5.4

# Soft target characters per chunk (default: 260) & hard sentence ceiling (default: 430)
VOXCPM_CHUNK_CHARS=260
VOXCPM_SENTENCE_MAX_CHARS=430

# Optional Gemini API settings for Script Rewrite & Auto Add Tags (also editable in UI)
GEMINI_API_KEY=
GEMINI_REQUEST_TIMEOUT=60000
```

### Project Structure

```text
Delights-Vox/
├── Delights-Vox.exe                  # Native Windows WebView2 app (auto-setup, Save As, clean VRAM exit)
├── Delights-Vox.command              # macOS double-click launcher
├── start-delights.sh                 # macOS & Linux launcher for unified FastAPI server (127.0.0.1:7860)
├── public/assets/icons/              # Obsidian & Periwinkle Indigo app icons (.png, .ico)
├── local-server/
│   ├── server.py                     # Unified FastAPI server + VoxCPM2 FP32 AudioVAE inference engine
│   ├── requirements.txt              # Python dependencies (voxcpm, fastapi, uvicorn, soundfile, numpy, scipy)
│   └── api/                          # Modular routes: audio_dsp, srt_utils, burmese_and_ai, history, profiles, settings
├── data/                             # Local runtime storage (gitignored)
│   ├── projects/<date>_<title>/      # Master WAV + script.md + _studio/ (job.md, raw.wav, chunks/)
│   └── shared/                       # Voice profiles, Burmese lexicon, scripts, checkpoints, drafts, logs
├── scripts/
│   ├── launcher/DelightsLauncher.cs  # Native C# WebView2 source for Delights-Vox.exe
│   ├── build-exe-launchers.ps1       # Compiles Delights-Vox.exe using Windows csc.exe
│   ├── run-first-setup.ps1           # Windows first-time setup & static UI rebuild runner
│   ├── setup-delights.ps1            # Auto-GPU/CUDA detection, locked PyTorch install, venv & UI setup
│   ├── install-app-shortcut.ps1      # Creates Windows Desktop & Start Menu shortcuts
│   └── voxcpm-local.sh               # Standalone macOS/Linux local VoxCPM2 server helper
└── src/                              # Next.js static export UI source (Voice Over, Script, Projects, Segment Studio)
```

---

## Privacy & Security

- **100% Local Storage:** All voice profiles, scripts, generated WAV files, checkpoints (`data/`), and API keys (`.env.local`) stay strictly on your machine and are excluded via `.gitignore`.
- **Localhost-Only Binding:** The unified FastAPI studio server binds strictly to `127.0.0.1:7860` and is never exposed to Wi-Fi/LAN.
- **Atomic Local Writes:** Project manifests, drafts, lexicons, and `.env.local` updates use atomic file replacement to prevent corruption on Windows.

---

## Troubleshooting

| Issue | Solution |
| :--- | :--- |
| **Windows SmartScreen warning on first launch** | Click **More info → Run anyway**. This only appears once on a new PC. |
| **PyTorch installed as CPU on an NVIDIA PC** | Run `Delights-Vox.exe --setup` and choose **Recommended Setup — Auto-Detect GPU / CPU**. Make sure your NVIDIA driver is installed and `nvidia-smi` works. |
| **macOS blocks `Delights-Vox.command`** | Right-click → **Open**, or run `xattr -dr com.apple.quarantine Delights-Vox.command start-delights.sh scripts/voxcpm-local.sh`. |
| **Linux `OSError: sndfile library not found`** | Install `libsndfile1` (`sudo apt install libsndfile1` on Ubuntu/Debian or `libsndfile` on Fedora/Arch). |
| **Port `7860` stuck after an unexpected crash** | **Windows:** Run `Delights-Vox.exe --stop`. **macOS/Linux:** Run `lsof -ti:7860 \| xargs kill -9`. |
| **Edited UI source in `src/` not reflected** | **Windows:** Run `Delights-Vox.exe --rebuild`. **macOS/Linux:** Run `npm run build && rm -rf .next`. |

---

## Acknowledgments

Delights Vox was originally adapted from [thalika-voice-clone](https://github.com/sanlinhtik3/thalika-voice-clone) by [@sanlinhtik3](https://github.com/sanlinhtik3) (Apache License 2.0) and has been extensively rewritten with a unified Python FastAPI backend, native C# WebView2 launcher, Segment Studio, 2-stage audio mastering, inline vocalization/emotion tags, and Myanmar-optimized SRT export.

## License

Licensed under the [Apache License 2.0](./LICENSE).
