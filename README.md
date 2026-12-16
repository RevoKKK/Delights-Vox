<div align="center">
  <img src="public/assets/icons/app-icon.png" alt="Delights Voice Clone Logo" width="120" height="120" />
  <h1>Delights Voice Clone</h1>
  <p><strong>Local-First Burmese &amp; English AI Voice Cloning Desktop Studio</strong></p>
  <p>
    Powered by <strong>VoxCPM2</strong> (Local NVIDIA GPU &amp; Online Hugging Face) with Burmese Pronunciation QA,
    Sentence-First Chunking, Expressive Inline Audio Tags, and Segment Studio Mastering.
  </p>

  <p>
    <img src="https://img.shields.io/badge/Version-v1.0.0-00AEB7?style=for-the-badge" alt="Version v1.0.0" />
    <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11-0F172A?style=for-the-badge&logo=windows" alt="Windows 10/11" />
    <img src="https://img.shields.io/badge/Engine-VoxCPM2-06B6D4?style=for-the-badge" alt="VoxCPM2" />
    <img src="https://img.shields.io/badge/Stack-Next.js%20%2B%20Python%20%2B%20C%23-1E293B?style=for-the-badge" alt="Tech Stack" />
  </p>

  <p>
    <a href="#-features">Features</a> •
    <a href="#-installation-guide">Installation Guide</a> •
    <a href="#-user-guide">User Guide</a> •
    <a href="#-inline-audio-tags-reference">Inline Tags</a> •
    <a href="#-configuration--tuning">Configuration</a> •
    <a href="#-troubleshooting">Troubleshooting</a>
  </p>
</div>

---

## ✨ Features

### 🎙️ Dual-Engine Voice Cloning (VoxCPM2)
- **Local NVIDIA GPU Engine (Offline):** Runs VoxCPM2 locally via FastAPI (`local-server/`) with CUDA acceleration, deterministic consistency seeds, and median F0 pitch telemetry.
- **Online Hugging Face Mode:** Works on any Windows PC without an NVIDIA GPU using Hugging Face Space endpoints, with optional HF Token support.
- **Voice Profiles & Quality Gate:** Save reusable reference voice profiles with automatic audio quality analysis that warns or blocks noisy/unsuitable reference samples before Burmese generation.

### 🇲🇲 Burmese Narration QA & Sentence-First Chunker
- **Sentence-First Two-Tier Chunking:** Packs 2–3 natural sentences per segment (soft target `260` chars) while preserving complete sentences up to `430` chars so sentences are never cut mid-way before `။`, `.`, `?`, or `!`.
- **Balanced Burmese-Safe Splitting:** Unusually long run-on sentences split cleanly at 50/50 midpoints along clause marks (`၊`, `,`, `;`, `:`), Burmese connectors (`ဒါပေမဲ့`, `ပြီးတော့`, `အဲဒါကြောင့်`), or `Intl.Segmenter("my")` word/grapheme boundaries — never breaking Burmese combining marks or virama clusters.
- **Burmese Pronunciation Normalizer & Lexicon:** Automatically normalizes numbers (`0-9` → English words, `၀-၉` → Burmese words), applies custom local pronunciation lexicon overrides (e.g., `AI`, `5G`, `MP3`), and requires a preview/approval check before synthesis.

### 🎭 Expressive Tagging & AI Script Studio
- **34+ Canonical Inline Tags:** Control 16 Emotions, 6 Delivery Styles, 12 one-shot Vocalizations, and custom Pause durations directly inside your script, with 3 intensity levels (`subtle`, `balanced`, `expressive`).
- **Gemini AI Script Tools:** Built-in long-form Script Rewrite (up to 16,384 output tokens) and Auto-Tagging that places emotion tags strictly at sentence/paragraph starts to prevent mid-sentence voice shifts.

### 🎚️ Studio Audio Mastering & Segment Studio
- **Broadcast-Ready PCM Output:** Automatically trims edge silences, applies 15ms edge fades, matches per-chunk RMS loudness, inserts punctuation/tag-aware pauses, and exports peak-normalized **48 kHz / 24-bit Mono WAV (`pcm_s24le`)**.
- **Emotion-Aware Consistency Guard:** Evaluates pace (chars/sec), loudness (RMS dBFS), and pitch (F0 Hz) on every chunk and automatically retries severe badcases or vocal outliers.
- **Segment Studio (Per-Chunk Editing):** Regenerate any individual segment with modified text, emotion, or vocalizations; switch between up to **5 saved takes** per segment; adjust per-chunk speed with pitch-preserving WSOLA (zero GPU re-inference); and instantly re-merge the master WAV.
- **7-Day Checkpoint Resume:** Long multi-chunk jobs save progress per segment so interrupted runs resume automatically without regenerating completed audio.

### 🖥️ Native Windows Desktop Experience
- **Single-File `.exe` Launcher:** Launch via `Delights-Voice-Clone.exe` with no flashing black CMD windows, custom Studio Teal splash screen, and System Tray controls.
- **Interactive First-Time Auto-Setup:** Automatically detects a fresh PC and lets users choose between **Fast Setup (Online)** or **Full Setup (Local NVIDIA GPU)**, including automatic Node.js checks and Desktop/Start Menu shortcut creation.
- **Smart Auto-Rebuild:** Detects modifications in `src/`, `package.json`, or config files and runs `npm install` / `npm run build` automatically before opening the app.
- **Auto-Stop & GPU VRAM Release:** Closing the app window cleanly shuts down both the Next.js server (port `3000`) and local Python GPU server (port `7860`) to free VRAM immediately.

---

## 🛠️ Installation Guide

### System Requirements

| Requirement | Fast Mode (Online HF) | Full Mode (Local NVIDIA GPU) |
| :--- | :--- | :--- |
| **OS** | Windows 10 / 11 (64-bit) | Windows 10 / 11 (64-bit) |
| **Node.js** | v20 LTS+ *(auto-installed via `winget` if missing)* | v20 LTS+ *(auto-installed via `winget` if missing)* |
| **Python** | Not required | Python 3.10 – 3.12 |
| **GPU / VRAM** | Any PC (No GPU required) | NVIDIA GPU with CUDA support (8 GB+ VRAM recommended) |
| **Browser** | Microsoft Edge or Google Chrome (for Desktop App window) | Microsoft Edge or Google Chrome |

### Step 1 — Download the Repository

Clone with Git:
```bash
git clone [https://github.com/RevoKKK/Delights-Voice-Clone.git](https://github.com/RevoKKK/Delights-Voice-Clone.git)
cd "Delights Voice Clone"
```
*(Or click **Code → Download ZIP** on GitHub and extract the folder to a permanent location such as `Desktop` or `Documents`.)*

### Step 2 — Run `Delights-Voice-Clone.exe` (Auto First-Time Setup)

1. Double-click **`Delights-Voice-Clone.exe`** in the project root folder.
   > **Windows SmartScreen Notice:** Because the launcher is unsigned, Windows may show *"Windows protected your PC"* on the first launch. Click **More info → Run anyway**.
2. On a fresh PC, the **First-Time Setup Dialog** opens automatically. Choose your mode:
   - **Fast Setup — Online (Hugging Face)** *(~1–2 min)*: Checks/installs Node.js, runs `npm install`, and builds the Studio. Ready to use on any PC without an NVIDIA GPU.
   - **Full Setup — Local NVIDIA GPU + Online (HF)** *(~5–15 min)*: Runs the complete setup including Python venv (`local-server/.voxcpm-venv`), CUDA PyTorch, VoxCPM2 dependencies, and the Studio build.
3. Keep **"Create Desktop & Start Menu shortcuts after setup"** checked if you want quick-launch icons.
4. Click **Start Setup**. Once finished, **Delights Voice Clone** opens automatically.

### Launcher Command-Line Flags

All maintenance actions are built into the single root executable:

| Command | Action |
| :--- | :--- |
| `Delights-Voice-Clone.exe` | Normal launch (auto-rebuilds only if source/config files changed) |
| `Delights-Voice-Clone.exe --setup` | Re-open the First-Time Setup dialog (e.g., to upgrade from Fast Mode to Local GPU) |
| `Delights-Voice-Clone.exe --rebuild` | Force a fresh production `npm run build` before launching |
| `Delights-Voice-Clone.exe --stop` | Emergency force-stop for ports `3000` & `7860` and immediate GPU VRAM release |

---

## 📖 User Guide

### 1. Set Up Your Voice Profile
1. Open the **Voice Over** tab and upload a clean reference audio clip (**3 – 50 seconds** WAV/MP3, clear speech, minimal background noise).
2. Review the **Reference Quality Report** and save it as a **Voice Profile** so you can reuse it across projects without re-uploading.
3. *(Optional)* In **Settings**, select your engine (**Local GPU** or **Online Hugging Face**) and add your **Gemini API Key** (for AI Script Rewrite / Auto-Tag) or **Hugging Face Token** (for higher online quotas).

### 2. Write or Enhance Your Script
- Paste your Burmese or English narration script directly into the **Script Editor** (supports up to `50,000` characters).
- Use the **Script Studio** tab or toolbar tools to:
  - **Rewrite with Gemini:** Adapt or polish scripts into natural narration.
  - **Auto-Tag:** Automatically insert sentence-start emotion, delivery, vocalization, and pause tags without altering your original words.
  - **Quick Tag Picker:** Click to insert any supported `[emotion]`, `[delivery]`, `[vocalization]`, or `[pause]` tag manually.

### 3. Review & Approve Burmese Pronunciation (Burmese Scripts)
1. When a Burmese script is detected, open the **Burmese Pronunciation Preview** panel.
2. Verify how digits (`၀-၉`, `0-9`) and abbreviations (`AI`, `5G`, custom terms) will be spoken.
3. Add custom word mappings to your **Burmese Pronunciation Lexicon** anytime if a specific term needs phonetic spelling.
4. Click **Approve Pronunciation Preview** to unlock generation.

### 4. Configure Voice Settings & Generate
- **Base Emotion & Intensity:** Leave on **Neutral** for the closest match to your reference voice, or pick a base tone and style intensity (`Subtle`, `Balanced`, `Expressive`).
- **Clone Mode & Strength:** Use `High Fidelity` (`2.0`) for strict speaker identity or `Balanced` (`1.7`) for more expressive inflection.
- **Inference Timesteps:** Default `20` balances quality and speed (`4–50`).
- Click **Generate Voice**. Live per-segment progress appears automatically. *(Only one generation runs at a time to protect GPU VRAM.)*

### 5. Fine-Tune in History & Segment Studio
1. Open the **History** panel to play back your mastered WAV (supports `0.8x`, `1.0x`, `1.2x` preview speed) or download it directly.
2. Click **Chunks / Segment Studio** on any generated job to inspect every segment's text, duration, pace (CPS), pitch (F0), and loudness (RMS):
   - **Regenerate Segment:** Fix a mispronounced word or change the emotion/vocalization of a single chunk without re-running the entire script.
   - **5-Take History:** Compare up to 5 takes per segment and switch back to an earlier take instantaneously.
   - **Instant Speed Control:** Speed up or slow down any individual chunk with pitch-preserving WSOLA — no GPU re-inference needed.
   - Every edit automatically re-masters and updates the final merged WAV file.

### 6. Closing the App & Releasing GPU VRAM
- Simply **close the app window (X)** or right-click the **System Tray icon → Quit Delights Voice Clone**.
- Both Next.js (`3000`) and the local VoxCPM2 GPU server (`7860`) shut down automatically within ~2 seconds, freeing all GPU VRAM.

---

## 🎭 Inline Audio Tags Reference

Inline tags are written in square brackets inside your script. Unsupported tags will be spoken aloud, so use only the canonical tags below.

| Category | Supported Tags | Behavior |
| :--- | :--- | :--- |
| **Emotions (16)** | `[neutral]`, `[calm]`, `[warm]`, `[cheerful]`, `[excited]`, `[hopeful]`, `[curious]`, `[serious]`, `[confident]`, `[dramatic]`, `[suspenseful]`, `[sad]`, `[tender]`, `[angry]`, `[fearful]`, `[sarcastic]` | **Persistent** — stays active for following sentences until changed or reset with `[neutral]`. |
| **Delivery (6)** | `[whisper]`, `[soft]`, `[shouting]`, `[storytelling]`, `[rushed]`, `[slow]` | **Persistent** — controls pacing and vocal projection until changed. |
| **Vocalizations (12)** | `[sighs]`, `[deep breath]`, `[exhales]`, `[chuckles]`, `[laughs]`, `[giggles]`, `[gasp]`, `[clears throat]`, `[coughs]`, `[snorts]`, `[crying]`, `[yawn]` | **One-shot** — attaches to the immediately following chunk (or trailing if at the end). |
| **Pauses** | `[pause 0.3s]`, `[pause 0.6s]`, `[pause 1.0s]`, `[pause 1.5s]`, `[short pause]`, `[long pause]`, `[pause Xs]` / `[pause Xms]` | Inserts exact silence (`150ms` – `4000ms`) after the preceding chunk. |

### Best Practices for Natural Voice Consistency
- Place `[emotion]`, `[delivery]`, and `[vocalization]` tags **only at the start of a sentence or paragraph** — never in the middle of a sentence.
- Keep **2–4 consecutive sentences** sharing the same emotion, then reset to `[neutral]` when returning to normal narration.
- Use `[pause]` tags selectively for reveals and section transitions rather than after every period.

---

## ⚙️ Configuration & Tuning

Create or edit `.env.local` in the project root to tune chunk lengths or output behavior without rebuilding the app:

```env
# Soft target characters per chunk (default: 260 — ~2-3 Burmese sentences / 10-15s)
VOXCPM_CHUNK_CHARS=260

# Hard ceiling before splitting a single run-on sentence (default: 430)
VOXCPM_SENTENCE_MAX_CHARS=430

# Optional: also save an unmastered raw merged WAV alongside the mastered output
DELIGHTS_KEEP_RAW_OUTPUT=false
```

### Project Structure

```text
Delights Voice Clone/
├── Delights-Voice-Clone.exe          # Primary Windows desktop launcher (auto-setup & auto-rebuild)
├── public/assets/icons/              # Studio Teal app icon (.png, .ico) & splash logo
├── local-server/                     # Local Python FastAPI + VoxCPM2 GPU inference server
├── scripts/
│   ├── launcher/DelightsLauncher.cs  # Native C# source for Delights-Voice-Clone.exe
│   ├── build-exe-launchers.ps1       # Recompiles Delights-Voice-Clone.exe using Windows csc.exe
│   ├── launch-delights.ps1           # Splash screen, System Tray, and Auto-Stop manager
│   ├── run-first-setup.ps1           # Fast Online, Full Local GPU, and Auto-Rebuild runner
│   ├── setup-delights.ps1            # Full local Python/CUDA/VoxCPM2 environment installer
│   └── install-app-shortcut.ps1      # Creates Desktop & Start Menu shortcuts
└── src/
    ├── app/                          # Next.js App Router pages & API endpoints
    ├── components/                   # Voice Over, Script Studio, History, Segment Studio UI
    └── lib/                          # Sentence-first chunker, Burmese normalizer, audio mastering, providers
```

> **Note for Developers:** Editing files inside `src/`, `local-server/`, or `scripts/*.ps1` does **not** require rebuilding `Delights-Voice-Clone.exe`. Only re-run `scripts/build-exe-launchers.ps1` if you edit `scripts/launcher/DelightsLauncher.cs` or replace `delights-voice.ico`.

---

## 🔧 Troubleshooting

| Issue | Solution |
| :--- | :--- |
| **Windows SmartScreen warning on first launch** | Click **More info → Run anyway**. This only appears once on a new PC. |
| **Voice drifts mid-take or varies between segments** | Adjust `VOXCPM_CHUNK_CHARS` in `.env.local` (`220–300`) and restart the app — no rebuild needed. Avoid placing emotion tags mid-sentence. |
| **Port `3000` or `7860` stuck after an unexpected crash** | Run `Delights-Voice-Clone.exe --stop` in Terminal to force-kill stuck processes and release GPU VRAM. |
| **Want to switch from Fast (Online) to Local NVIDIA GPU** | Run `Delights-Voice-Clone.exe --setup` and choose **Full Setup — Local NVIDIA GPU + Online (HF)**. |
| **Code updated via `git pull` not showing up** | `Delights-Voice-Clone.exe` auto-rebuilds on change, or run `Delights-Voice-Clone.exe --rebuild` to force a fresh build. |