<div align="center">
  <img src="public/assets/icons/app-icon.png" alt="Delights Vox Logo" width="120" height="120" />
  <h1>Delights Vox</h1>
  <p><strong>AI Voice Lab — Local-First Burmese &amp; English Voice Cloning Desktop Studio</strong></p>
  <p>
    Powered by <strong>VoxCPM2</strong> (Local NVIDIA GPU / Apple Silicon / CPU &amp; Online Hugging Face) with
    Burmese Pronunciation QA, Broadcast LUFS Mastering, Myanmar-Optimized SRT Export, Gemini AI Script Tools, and Segment Studio.
  </p>

  <p>
    <img src="https://img.shields.io/badge/Version-v1.0.0-818CF8?style=for-the-badge" alt="Version v1.0.0" />
    <img src="https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Linux-0F172A?style=for-the-badge" alt="Windows, macOS, Linux" />
    <img src="https://img.shields.io/badge/Engine-VoxCPM2-4F46E5?style=for-the-badge" alt="VoxCPM2" />
    <img src="https://img.shields.io/badge/Stack-Next.js%20%2B%20Python%20%2B%20C%23%20WebView2-1E293B?style=for-the-badge" alt="Tech Stack" />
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

### Dual-Engine Voice Cloning (VoxCPM2)
- **Local GPU Engine (Offline):** Runs VoxCPM2 privately via FastAPI (`local-server/server.py`) with NVIDIA CUDA (Windows/Linux) or Apple Silicon MPS (macOS) acceleration, deterministic consistency seeds, median F0 pitch telemetry, and automatic idle VRAM unloading.
- **Online Hugging Face Mode:** Works on any machine without a dedicated GPU using Hugging Face Space endpoints, optional HF Token support, and **identical studio reference pre-cleaning parity** (Mono → DC removal → 80 Hz HPF → 10 ms RMS trim → `-18 dBFS` normalize).
- **Voice Profiles, Quality Gate & Raw/Cleaned A/B Preview:** Save reusable local reference voice profiles with automatic quality scoring, and audition **Raw** vs. **Cleaned** studio-preprocessed reference audio right inside Voice Settings before generating.
- **Voice Design Mode:** Create voices from text descriptions directly on the local server when you do not want to clone a reference clip.

### Burmese Narration QA & Sentence-First Chunker
- **Sentence-First Two-Tier Chunking:** Packs 2–3 natural sentences per segment (soft target `260` chars) while preserving complete sentences up to `430` chars so sentences are never cut mid-way before `။`, `.`, `?`, or `!`.
- **Balanced Burmese-Safe Splitting:** Unusually long run-on sentences split cleanly at 50/50 midpoints along clause marks (`၊`, `,`, `;`, `:`), Burmese connectors (`ဒါပေမဲ့`, `ပြီးတော့`, `အဲဒါကြောင့်`), or `Intl.Segmenter("my")` grapheme boundaries — never breaking Burmese combining marks, asat, or stacked virama clusters.
- **Burmese Pronunciation Normalizer & Lexicon:** Automatically normalizes numbers (`0-9` → English words, `၀-၉` → Burmese words), applies custom local pronunciation lexicon overrides (e.g., `AI`, `5G`, `MP3`), and requires a preview/approval check before synthesis.

### Expressive Inline Tagging & Gemini AI Script Studio
- **34+ Canonical Inline Tags:** Control 16 Emotions, 6 Delivery Styles, 12 one-shot Vocalizations, and custom Pause durations directly inside your script, with 3 intensity levels (`subtle`, `balanced`, `expressive`).
- **Gemini AI Script Tools:** Dedicated **Script** tab for long-form narration rewriting (up to 16,384 output tokens) with live Gemini model discovery, automatic draft sync to Voice Over, and **Auto Add** inline tagging that places tags strictly at sentence/paragraph starts without altering your wording.

### Broadcast Audio Mastering, Myanmar SRT Export & Segment Studio
- **Broadcast Loudness Mastering (`-14 / -16 LUFS`):** Built-in ITU-R BS.1770-4 K-weighted loudness mastering with `-1.0 dBFS` soft-knee peak limiting. Choose between **YouTube (`-14 LUFS`)**, **Podcast (`-16 LUFS`)**, or **Raw Peak (`-1 dB`)**, exporting **48 kHz / 24-bit Mono PCM WAV (`pcm_s24le`)**.
- **Myanmar-Optimized Synced `.srt` Export (YouTube & TikTok):** 1-click **YT SRT** (16:9, comfortable 1–2 lines even at large mobile-readable font sizes) and **TikTok SRT** (9:16 vertical safe-margin captions) from both Audio Preview and History. Uses a Burmese orthographic syllable tokenizer so captions never split mid-syllable, always breaks on sentence endings, and stays sample-accurate with mastered chunk durations and edits.
- **Chunk QA Warning Badges & Flagged Filter:** Evaluates grapheme-aware pace (CPS), loudness (RMS dBFS), clipping, and pitch (F0 Hz) on every chunk, flagging problem segments (`Clipped`, `Too quiet`, `Slow/stalled`, `Cut short`, `Tone/pace drift`) with a 1-click **"Show Flagged Only"** filter inside Segment Studio.
- **Segment Studio & 5-Take A/B History:** Regenerate any single segment with edited text, emotion, or vocalizations; compare and switch among up to **5 saved takes** per segment; adjust per-chunk speed instantly with pitch-preserving WSOLA (zero GPU re-inference); and re-merge the master WAV + SRT timings automatically.
- **Clean Mid-Generation Stop & 7-Day Checkpoint Resume:** Click **Stop** during long jobs to halt cleanly after the active segment while preserving completed segments in cache so clicking **Generate** resumes automatically.
- **Local Storage & PCM WAV Migration:** Open `data/outputs`, `data/scripts`, or `data/profiles` directly from the **Folders** tab and migrate legacy audio into validated 48 kHz / 24-bit PCM WAV masters.

### Native Desktop & Cross-Platform Experience
- **Native Windows WebView2 App (`Delights-Vox.exe`):** Dedicated borderless desktop window with Obsidian & Periwinkle Indigo splash screen, harmonized Light/Dark sidebar & canvas themes, System Tray controls, native Windows **Save As...** dialogs (no Chromium download bars), interactive first-time setup, and smart auto-rebuild.
- **macOS & Linux Launchers:** One-click macOS launcher (`Delights-Vox.command`) and unified bash launcher (`start-delights.sh` + `scripts/voxcpm-local.sh`) for macOS and Linux.
- **Auto-Idle GPU VRAM Unloading:** Automatically releases GPU VRAM after 15 minutes of inactivity (`VOXCPM_IDLE_UNLOAD_SECONDS=900`) and reloads transparently on the next generation. Closing the app cleanly terminates both Next.js (`3000`) and the local engine (`7860`).

---

## Installation Guide

### System Requirements

| Requirement | Fast Mode (Online HF) | Full Mode (Local Engine) |
| :--- | :--- | :--- |
| **OS** | Windows 10/11 (64-bit), macOS 13+, Linux (Ubuntu 22.04+ / Debian / Fedora / Arch) | Windows 10/11 (64-bit), macOS 13+ (Apple Silicon recommended), Linux (64-bit) |
| **Node.js** | v20 LTS+ *(auto-installed via `winget` on Windows if missing)* | v20 LTS+ |
| **Python** | Not required | Python 3.10 – 3.12 |
| **GPU / Hardware** | Any PC/Mac (No GPU required) | **Windows/Linux:** NVIDIA GPU with CUDA (8 GB+ VRAM recommended)<br>**macOS:** Apple Silicon M1–M4 (16 GB+ unified memory recommended) or CPU fallback |
| **Native Window** | **Windows:** WebView2 (built into Windows 11 / updated Windows 10)<br>**macOS/Linux:** Default browser (`http://127.0.0.1:3000`) | Same as Fast Mode |

---

### Step 1 — Clone the Repository (All Platforms)

```bash
git clone https://github.com/RevoKKK/Delights-Vox.git
cd Delights-Vox
```

*(Windows users can also click **Code → Download ZIP** on GitHub and extract the folder to a permanent location such as `Desktop` or `Documents`.)*

---

### Option A — Windows 10 / 11 Installation (Recommended)

1. Double-click **`Delights-Vox.exe`** in the project root folder.
   > **Windows SmartScreen Notice:** Because the launcher is unsigned, Windows may display *"Windows protected your PC"* on first run. Click **More info → Run anyway**.
2. On a fresh PC, the **First-Time Setup Dialog** opens automatically. Choose your mode:
   - **Fast Setup — Online (Hugging Face)** *(~1–2 min)*: Checks/installs Node.js, runs `npm install`, and builds the Studio. Works on any PC without an NVIDIA GPU.
   - **Full Setup — Local NVIDIA GPU + Online (HF)** *(~5–15 min)*: Creates `local-server/.voxcpm-venv`, installs CUDA PyTorch and VoxCPM2 dependencies, installs npm packages, and builds the Studio.
3. Keep **"Create Desktop & Start Menu shortcuts after setup"** checked to generate quick-launch shortcuts.
4. Click **Start Setup**. Once complete, **Delights Vox** launches automatically.

#### Windows Launcher CLI Flags

| Command | Action |
| :--- | :--- |
| `Delights-Vox.exe` | Normal launch (auto-rebuilds only when `src/`, `package.json`, or configs change) |
| `Delights-Vox.exe --setup` | Re-open First-Time Setup (e.g., upgrade from Fast Online Mode to Local NVIDIA GPU) |
| `Delights-Vox.exe --rebuild` | Force a fresh production `npm run build` before launching |
| `Delights-Vox.exe --stop` | Force-stop ports `3000` & `7860` and immediately release GPU VRAM |

---

### Option B — macOS Installation (Apple Silicon M1–M4 & Intel)

#### 1. Install Prerequisites via Homebrew

```bash
# Install Homebrew if not already installed
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"

# Install Node.js 20+ (required for both Online & Local modes)
brew install node

# Optional: Install Python 3.11 + libsndfile + ffmpeg (required ONLY for Local Engine mode)
brew install python@3.11 libsndfile ffmpeg
```

#### 2. Install & Build the Studio UI (Required)

```bash
cd Delights-Vox
npm install
npm run lint
npm run build
chmod +x Delights-Vox.command start-delights.sh scripts/voxcpm-local.sh
```

#### 3. Optional — Set Up Local VoxCPM2 Engine (Apple Silicon MPS / CPU)

Skip this step if you only plan to use **Online (HF)** mode.

```bash
python3.11 -m venv local-server/.voxcpm-venv
source local-server/.voxcpm-venv/bin/activate
python -m pip install --upgrade pip setuptools wheel
python -m pip install torch torchaudio
python -m pip install -r local-server/requirements.txt
deactivate
```

#### 4. Launch on macOS

- **One-Click Launch:** Double-click **`Delights-Vox.command`** in Finder.
  > If macOS blocks the file on first launch, right-click → **Open**, or run once in Terminal:
  > ```bash
  > xattr -dr com.apple.quarantine Delights-Vox.command start-delights.sh scripts/voxcpm-local.sh
  > ```
- **Terminal Launch:**
  ```bash
  ./start-delights.sh
  ```
- Open `http://127.0.0.1:3000` (opened automatically by `start-delights.sh`). Press `Ctrl+C` in the terminal to cleanly shut down both servers.

---

### Option C — Linux Installation (Ubuntu / Debian / Fedora / Arch)

#### 1. Install System Dependencies

**Ubuntu / Debian:**
```bash
sudo apt update
sudo apt install -y curl git build-essential libsndfile1 ffmpeg

# Install Node.js 20 LTS (if not installed)
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# Optional: Python 3.11 venv (required ONLY for Local Engine mode)
sudo apt install -y python3 python3-venv python3-pip
```

**Fedora:**
```bash
sudo dnf install -y curl git gcc-c++ libsndfile ffmpeg nodejs python3 python3-pip
```

**Arch Linux:**
```bash
sudo pacman -S --needed curl git base-devel libsndfile ffmpeg nodejs npm python
```

#### 2. Install & Build the Studio UI (Required)

```bash
cd Delights-Vox
npm install
npm run lint
npm run build
chmod +x start-delights.sh scripts/voxcpm-local.sh
```

#### 3. Optional — Set Up Local VoxCPM2 Engine (NVIDIA CUDA or CPU)

Skip this step if you only plan to use **Online (HF)** mode.

```bash
python3 -m venv local-server/.voxcpm-venv
source local-server/.voxcpm-venv/bin/activate
python -m pip install --upgrade pip setuptools wheel

# For NVIDIA CUDA GPUs (check your CUDA driver with `nvidia-smi`; use cu124 or cu121 as appropriate):
python -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu124

# (Or for CPU-only Linux machines, run instead:)
# python -m pip install torch torchaudio

python -m pip install -r local-server/requirements.txt
deactivate
```

#### 4. Launch on Linux

```bash
./start-delights.sh
```

- Opens Delights Vox at `http://127.0.0.1:3000`.
- You can start/stop the local Python engine from the **Delights Vox Engine** panel inside the UI, or launch it manually via `./scripts/voxcpm-local.sh`.
- Press `Ctrl+C` in the terminal to stop all running services cleanly.

---

## User Guide

### 1. Connect Your Engine & Configure API Keys
In **Voice Over → Voice Settings → Delights Vox Engine**:
- **Local GPU:** Click **Start** to launch the local Python VoxCPM2 server. Click **Stop** anytime to free VRAM immediately.
- **Online (HF):** Switch to **Online (HF)**, enter your Hugging Face Space URL (and optional HF Token), and click **Connect Online Engine**. The status badge confirms **`Local connected`** or **`Online connected`**.
- **Gemini API Key (Optional):** Open the **Script** tab (gear icon) or **Voice Over → Auto Add** (key icon) and paste your key. It is stored locally in `.env.local` (gitignored).

### 2. Set Up Your Voice Profile & Reference Audio
1. Upload a clean reference audio clip (**3 – 50 seconds**, ideally **6 – 15 seconds** WAV/MP3 with minimal background noise).
2. Use the **Raw** and **Cleaned** buttons to A/B audition your original clip against Delights Vox's studio pre-cleaning pipeline (`80 Hz HPF + RMS trim + -18 dBFS`).
3. Review the **Reference Quality Report** and save it as a reusable **Voice Profile**.

### 3. Write, Rewrite & Tag Your Script
- Open the **Script** tab (`Ctrl+2` / `Cmd+2`) to rewrite raw Burmese or English scripts with Gemini and sync directly into **Voice Over**.
- In **Voice Over** (`Ctrl+1` / `Cmd+1`), paste scripts up to `50,000` characters and insert `[emotion]`, `[delivery]`, `[vocalization]`, or `[pause]` tags manually or via **Auto Add**.

### 4. Review & Approve Burmese Pronunciation (Burmese Scripts)
1. When Burmese text is detected, inspect the **Burmese Pronunciation Preview** panel.
2. Verify spoken-number expansions (`၀-၉`, `0-9`) and abbreviations (`AI`, `5G`, custom words).
3. Add custom phonetic mappings to the **Burmese Pronunciation Lexicon** anytime.
4. Click **Approve Pronunciation Preview** to unlock generation.

### 5. Choose Mastering Loudness & Generate
- **Mastering Loudness:** Pick **YouTube (`-14 LUFS`)**, **Podcast (`-16 LUFS`)**, or **Raw Peak (`-1 dB`)**.
- **Base Emotion, Intensity & Clone Tuning:** Keep **Neutral** for the closest match to your reference speaker, or pick an emotion + intensity (`Subtle`, `Balanced`, `Expressive`), `Clone Mode`, and `Quality Steps` (`4–50`, default `20`).
- Click **Generate** (or press `Ctrl+Enter` / `Cmd+Enter`).
- For long scripts, click **Stop** in the Status panel anytime to halt cleanly after the active segment — completed segments stay cached so clicking **Generate** resumes right where you stopped.

### 6. Export Master WAV, Synced SRT & Refine in Segment Studio
1. In **Audio Preview** or **History** (`Ctrl+3` / `Cmd+3`), preview at `0.8x`, `1.0x`, or `1.2x`, then export (using native Windows **Save As...** dialogs on Windows):
   - **Download:** Mastered 48 kHz / 24-bit Mono PCM WAV.
   - **YT SRT:** Myanmar-optimized 16:9 subtitles (`*_youtube.srt`).
   - **TikTok SRT:** Vertical 9:16 punchy captions (`*_tiktok.srt`).
2. Click **Chunks** on any job in History to open **Segment Studio**:
   - Click **Show Flagged Only** to focus exclusively on QA-flagged chunks.
   - **Regenerate** individual chunks with edited text/emotion/cues, switch among up to **5 saved takes**, or adjust **per-segment speed** via pitch-preserving WSOLA — the master WAV and SRT timings automatically re-sync.

---

## Keyboard Shortcuts

| Windows / Linux | macOS | Action |
| :--- | :--- | :--- |
| `Ctrl + 1` | `Cmd + 1` | Switch to **Voice Over** |
| `Ctrl + 2` | `Cmd + 2` | Switch to **Script** |
| `Ctrl + 3` | `Cmd + 3` | Switch to **History** |
| `Ctrl + 4` | `Cmd + 4` | Switch to **Folders** |
| `Ctrl + B` | `Cmd + B` | Collapse / Expand Sidebar |
| `Ctrl + Enter` | `Cmd + Enter` | Start Voice Generation (when ready) |

---

## Inline Audio Tags Reference

Inline tags are written in square brackets inside your script. Unsupported tags will be spoken aloud, so use only the canonical tags below.

| Category | Supported Tags | Behavior |
| :--- | :--- | :--- |
| **Emotions (16)** | `[neutral]`, `[calm]`, `[warm]`, `[cheerful]`, `[excited]`, `[hopeful]`, `[curious]`, `[serious]`, `[confident]`, `[dramatic]`, `[suspenseful]`, `[sad]`, `[tender]`, `[angry]`, `[fearful]`, `[sarcastic]` | **Persistent** — stays active for following sentences until changed or reset with `[neutral]`. |
| **Delivery (6)** | `[whisper]`, `[soft]`, `[shouting]`, `[storytelling]`, `[rushed]`, `[slow]` | **Persistent** — controls pacing and vocal projection until changed. |
| **Vocalizations (12)** | `[sighs]`, `[deep breath]`, `[exhales]`, `[chuckles]`, `[laughs]`, `[giggles]`, `[gasp]`, `[clears throat]`, `[coughs]`, `[snorts]`, `[crying]`, `[yawn]` | **One-shot** — attaches to the immediately following chunk (or trailing if at the end). |
| **Pauses** | `[pause 0.3s]`, `[pause 0.6s]`, `[pause 1.0s]`, `[pause 1.5s]`, `[short pause]`, `[long pause]`, `[pause Xs]` / `[pause Xms]` | Inserts exact silence (`150ms` – `4000ms`) after the preceding chunk. |

### Best Practices for Natural Voice Consistency
- Place `[emotion]`, `[delivery]`, and `[vocalization]` tags **only at the start of a sentence or paragraph** — never mid-sentence.
- Keep **2–4 consecutive sentences** sharing the same emotion, then reset to `[neutral]` when returning to normal narration.
- Use `[pause]` tags selectively for reveals and section transitions rather than after every period.

---

## Configuration & Tuning

Create or edit `.env.local` in the project root to tune chunk lengths, idle VRAM unloading, or hardware device selection without rebuilding:

```env
# Soft target characters per chunk (default: 260 — ~2-3 Burmese sentences / 10-15s)
VOXCPM_CHUNK_CHARS=260

# Hard ceiling before splitting a single run-on sentence (default: 430)
VOXCPM_SENTENCE_MAX_CHARS=430

# Auto-unload local GPU model from VRAM after N seconds of inactivity (default: 900 = 15 min, 0 = disable)
VOXCPM_IDLE_UNLOAD_SECONDS=900

# Local inference device: auto | cuda | mps | cpu (default: auto)
VOXCPM_DEVICE=auto

# Default inference timesteps for local engine (default: 20)
VOXCPM_TIMESTEPS=20

# Optional: also save an unmastered raw merged WAV alongside the mastered output
DELIGHTS_KEEP_RAW_OUTPUT=false
```

### Project Structure

```text
Delights-Vox/
├── Delights-Vox.exe                  # Native Windows WebView2 launcher (auto-setup, auto-rebuild, Save As)
├── Delights-Vox.command              # macOS double-click launcher
├── start-delights.sh                 # Cross-platform macOS & Linux studio launcher
├── public/assets/icons/              # Obsidian & Periwinkle Indigo app icon (.png, .ico) & splash logo
├── local-server/                     # Local Python FastAPI + VoxCPM2 server (auto-idle VRAM unload)
├── data/                             # Local runtime storage (scripts, jobs, outputs, profiles — gitignored)
├── scripts/
│   ├── launcher/DelightsLauncher.cs  # Native C# WebView2 source for Delights-Vox.exe
│   ├── build-exe-launchers.ps1       # Recompiles Delights-Vox.exe using Windows csc.exe
│   ├── launch-delights.ps1           # Splash screen, System Tray, and Auto-Stop manager
│   ├── run-first-setup.ps1           # Windows Fast Online, Full Local GPU & Auto-Rebuild runner
│   ├── setup-delights.ps1            # Windows local Python/CUDA/VoxCPM2 environment installer
│   ├── install-app-shortcut.ps1      # Creates Windows Desktop & Start Menu shortcuts
│   └── voxcpm-local.sh               # macOS & Linux local VoxCPM2 server launcher
└── src/
    ├── proxy.ts                      # Localhost-only CSRF & Origin security guard
    ├── app/                          # Next.js App Router pages & API endpoints (SRT, Cancel, Ref Preview)
    ├── components/                   # Voice Over, Script Studio, History, Segment Studio UI
    └── lib/                          # Chunker, Burmese normalizer, LUFS mastering, Burmese SRT builder, providers
```

### Updating & Rebuilding

**Windows:**
Pull updates with `git pull` and double-click `Delights-Vox.exe` (auto-rebuilds on code change), or force a rebuild with `Delights-Vox.exe --rebuild`.
*(Only re-run `scripts/build-exe-launchers.ps1` if you edit `scripts/launcher/DelightsLauncher.cs` or replace `delights-vox.ico`.)*

**macOS / Linux:**
```bash
git pull
npm install
rm -rf .next && npm run lint && npm run build
./start-delights.sh
```

---

## Privacy & Security

- **100% Local Storage:** All voice profiles, scripts, generated WAV files, checkpoints (`data/`), and API keys (`.env.local`) remain strictly on your machine and are excluded via `.gitignore`.
- **Localhost-Only Binding & CSRF Protection:** The Next.js server binds to `127.0.0.1:3000` and mutating `/api/*` routes enforce localhost-only `Origin`/`Host` validation (`src/proxy.ts`).
- **SSRF & Token Protection:** Private/internal IP ranges are blocked for Online endpoints, and `HF_TOKEN` is forwarded strictly to official Hugging Face hosts.

---

## Troubleshooting

| Issue | Solution |
| :--- | :--- |
| **Windows SmartScreen warning on first launch** | Click **More info → Run anyway**. This only appears once on a new PC. |
| **macOS blocks `Delights-Vox.command`** | Right-click → **Open**, or run `xattr -dr com.apple.quarantine Delights-Vox.command start-delights.sh scripts/voxcpm-local.sh`. |
| **Linux `OSError: sndfile library not found`** | Install `libsndfile1` (`sudo apt install libsndfile1` on Ubuntu/Debian or `libsndfile` on Fedora/Arch). |
| **Voice drifts mid-take or varies between segments** | Adjust `VOXCPM_CHUNK_CHARS` in `.env.local` (`220–300`) and restart — no rebuild needed. Avoid placing emotion tags mid-sentence. |
| **First take after a long idle pause takes ~10–20s** | Expected when `VOXCPM_IDLE_UNLOAD_SECONDS` unloaded the local GPU model to free VRAM; it reloads automatically. Set `VOXCPM_IDLE_UNLOAD_SECONDS=0` to keep VRAM pinned. |
| **Port `3000` or `7860` stuck after an unexpected crash** | **Windows:** Run `Delights-Vox.exe --stop`. **macOS/Linux:** Run `lsof -ti:3000,7860 \| xargs kill -9`. |
| **Want to switch Windows from Fast (Online) to Local GPU** | Run `Delights-Vox.exe --setup` and choose **Full Setup — Local NVIDIA GPU + Online (HF)**. |

---

## License

Licensed under the [Apache License 2.0](./LICENSE).