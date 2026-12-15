# Delights Voice Clone

**Local-first Burmese & English AI Voice Cloning Desktop Studio** powered by **VoxCPM2** (Local NVIDIA GPU + Online Hugging Face Space), **Gemini AI** narration rewriting & inline voice tagging, and a **Segment Studio** for per-chunk retakes and pitch-preserving speed control.

---

## GitHub Repository Metadata

### Description
```text
Local-first Burmese & English AI voice cloning desktop studio powered by VoxCPM2 (Local NVIDIA GPU + Online Hugging Face), Gemini AI script rewriting & auto voice-tagging, and a per-segment audio studio.
```

### Topics / Tags
```text
voice-cloning, voxcpm2, burmese-tts, myanmar-ai, text-to-speech, nextjs, desktop-app, gemini-api, huggingface, local-first, audio-studio, typescript
```

---

## Features

- **Dual Engine Architecture (Local GPU + Online HF):** Run VoxCPM2 privately on your local NVIDIA GPU or connect to an Online Hugging Face Space. Switching views never drops your active engine until you explicitly start or connect.
- **Burmese & English Voice Cloning:** Upload a 6–15s reference audio clip (with built-in quality scoring and quick-play test), save reusable local voice profiles, or use **Voice Design** (local server only) to generate voices from text descriptions.
- **Burmese Pronunciation Engine:** Automatic Burmese spoken-number and text normalization with an editable **Burmese Pronunciation Lexicon** (plus a 24-entry starter preset).
- **Inline Voice Tags & Gemini Auto Add:** Insert `[emotion]`, `[delivery]`, `[vocalization]`, and `[pause]` tags manually or via **Auto Add** (powered by Gemini 4 / 3.8 Flash / 3.5 Flash-Lite) without altering a single word of your original script.
- **AI Script Rewriter:** Dedicated **Script** tab to polish raw scripts into narration-ready flow with live Gemini model discovery and automatic draft sync to Voice Over.
- **Segment Studio & Multi-Take A/B (History):** Inspect every generated chunk, adjust per-segment speed instantly (pitch-preserving WSOLA), edit text/emotion/cues, regenerate individual segments, switch among up to 5 saved takes, and score outputs with Listening QA.
- **Local Storage & PCM WAV Migration (Folders):** Open local folders directly in Windows Explorer and migrate legacy audio into validated 48kHz mono 24-bit PCM WAV masters.
- **Desktop App Experience & Security:** Borderless Windows app window with Studio Teal splash screen, system tray controls, automatic VRAM cleanup on close, localhost-only binding (`127.0.0.1`), CSRF/SSRF guards, and domain-locked Hugging Face tokens.

---

## Prerequisites

- **OS:** Windows 10 / 11 (64-bit)
- **Node.js:** v20+ (`node -v`)
- **Python:** 3.10 – 3.12 *(required only for Local GPU mode)*
- **GPU:** NVIDIA GPU with CUDA support *(recommended for Local GPU mode; Online HF mode works without a GPU)*
- **Browser:** Microsoft Edge or Google Chrome *(used for the standalone desktop app window)*
- **Optional API Keys:**
  - **Gemini API Key** — for Script Rewrite and Voice Over Auto Add tags
  - **Hugging Face Token** — optional, for private Spaces or higher Online HF quota

---

## Step-by-Step Setup

### 1. Clone the Repository
```bash
git clone https://github.com/RevoKKK/Delights-Voice-Clone.git
cd Delights-Voice-Clone
```

### 2. Run Smart Local Setup (Recommended)
Double-click **`scripts\Setup-Delights-Voice.bat`** (or run from terminal):
```bat
scripts\Setup-Delights-Voice.bat
```
This automatically checks Node.js, Python 3.10–3.12, NVIDIA CUDA, creates `local-server/.voxcpm-venv`, installs PyTorch & VoxCPM2 dependencies, installs npm packages, and builds the production app.

> **Manual Setup (Online HF Only / No Local GPU):**
> ```bash
> npm install
> npm run lint
> npm run build
> ```

### 3. Install Desktop & Start Menu Shortcut
Double-click **`scripts\Install-App-Shortcut.bat`** (or run):
```bash
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-app-shortcut.ps1
```
This generates the Studio Teal app icon inside `public/assets/icons/` and creates **Delights Voice Clone** shortcuts on your Desktop and Start Menu.

### 4. Configure API Keys (Optional)
You do **not** need to edit `.env.local` manually:
- **Gemini API Key:** Open the **Script** tab (gear icon) or **Voice Over → Auto Add** (key icon) and paste your key. It is saved locally in `.env.local` (gitignored).
- **Hugging Face Space URL & Token:** Configure directly inside **Voice Over → Voice Settings → Online (HF)**.

---

## Step-by-Step Usage Guide

### 1. Launch the App
- Double-click the **Delights Voice Clone** Desktop shortcut or **`Delights-Voice-Clone.vbs`** at the project root.
- The app starts lightweight in standby mode (Local GPU stays off to save VRAM until you click **Start**).

### 2. Connect Your Voice Engine
In **Voice Over → Voice Settings → Delights Voice Engine**:
- **Local GPU:** Click **Start** to launch the local Python VoxCPM2 server and load model weights into your GPU. Click **Stop** anytime to free VRAM.
- **Online (HF):** Select **Online (HF)**, enter your Hugging Face VoxCPM2 Space URL (and optional HF Token), and click **Connect Online Engine**.

### 3. Prepare Your Script (Optional Rewrite)
1. Open the **Script** tab (`Ctrl+2`).
2. Paste your raw Burmese or English script, pick a Gemini model (click **Refresh models** to fetch the latest from your API key), and click **Rewrite Narration**.
3. Click **Open Voice Over** — your rewritten script automatically syncs into the Voice Over editor.

### 4. Add Voice Tags & Approve Burmese Pronunciation
1. In **Voice Over** (`Ctrl+1`), insert `[emotion]`, `[delivery]`, `[vocalization]`, or `[pause]` tags manually from the toolbar, or click **Auto Add** to let Gemini insert tags without changing your original words.
2. For Burmese scripts, review the **Burmese Pronunciation Preview** panel (customize terms via **Burmese Pronunciation Lexicon**) and click **Approve** when ready.

### 5. Choose Voice & Generate Audio
1. Upload a clean 6–15s reference audio file (click **Test** to preview) or select a **Saved voice profile**.
2. Adjust **Base Emotion**, **Style Intensity**, and optional **Advanced tuning** (clone strength, quality steps, denoise).
3. Click **Generate Local Audio / Generate Online Audio** (or press `Ctrl+Enter`).
4. Listen in **Audio Preview** (supports `0.8x` / `1.0x` / `1.2x` live speed switching), then **Download** or **Open** the final WAV.

### 6. Refine Individual Segments in History
1. Open the **History** tab (`Ctrl+3`) and click **Chunks** on any completed job to open **Segment Studio**.
2. Adjust **Speed** per segment and click **Apply Speed** for instant pitch-preserving adjustment, or edit text/emotion/cues and click **Regenerate**.
3. Compare up to **5 saved takes** per segment and click **Use Take** to re-merge the master WAV automatically.

### 7. Manage Files & Close Cleanly
- Open the **Folders** tab (`Ctrl+4`) to jump directly to `data/outputs`, `data/scripts`, `data/profiles`, or run **PCM WAV Migration**.
- Closing the app window automatically stops Next.js and the local Python GPU engine to free VRAM. You can also run **`Stop-Delights-Voice.vbs`** anytime for an immediate shutdown.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl + 1` | Switch to **Voice Over** |
| `Ctrl + 2` | Switch to **Script** |
| `Ctrl + 3` | Switch to **History** |
| `Ctrl + 4` | Switch to **Folders** |
| `Ctrl + B` | Collapse / Expand Sidebar |
| `Ctrl + Enter` | Start Voice Generation (when ready) |

---

## Project Structure

```text
Delights-Voice-Clone/
├── Delights-Voice-Clone.vbs       # Primary desktop app launcher
├── Stop-Delights-Voice.vbs        # Quick stop (servers + GPU VRAM)
├── scripts/                       # Setup, production build, shortcut installer & PS1 launchers
├── public/assets/                 # App icons, branding, and static assets
├── local-server/                  # Local Python FastAPI VoxCPM2 server
├── data/                          # Local runtime storage (scripts, jobs, outputs, profiles — gitignored)
└── src/
    ├── proxy.ts                   # Localhost-only CSRF security guard
    ├── app/                       # Next.js App Router pages & API routes
    ├── components/
    │   ├── layout/                # EngineStatusProvider, AppHeader, StudioPageShell
    │   ├── voiceover/             # ScriptInput, VoiceSettings, EngineSelector, AudioPreview, etc.
    │   ├── history/               # HistoryPanel, ChunkEditorModal
    │   └── ui/                    # BrandLogo, StatusDot
    └── lib/                       # Providers, audio processing, Burmese normalizer & storage
```

---

## Updating & Rebuilding

After pulling updates or editing code, run:
```bat
scripts\Build-Delights-Prod.bat
```
or from Git Bash:
```bash
rm -rf .next && npm run lint && npm run build
```

---

## Privacy & Security

- All personal voice profiles, scripts, generated WAV files (`data/`), and API keys (`.env.local`) stay strictly on your local machine and are excluded via `.gitignore`.
- The Next.js server binds strictly to `127.0.0.1:3000`, mutating `/api/*` routes enforce localhost-only Origin/Host checks (`src/proxy.ts`), private/internal IP ranges are blocked for Online endpoints, and `HF_TOKEN` is only forwarded to official Hugging Face hosts.