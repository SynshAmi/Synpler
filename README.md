# Synpler

**Synpler** is a Chrome extension plus a standalone web music studio. Capture audio from browser tabs (or import local files), analyse BPM/key/loudness, separate stems locally on GPU, chop samples into a playable 64-pad sampler, program beats in a drum sequencer, transcribe and edit MIDI, arrange in a multitrack DAW, and export to WAV or MP3.

## Architecture

- `apps/studio` (`@synpler/studio`) — Standalone React + TypeScript + Vite web studio (audio engine, OPFS/IndexedDB persistence, Web Workers)
- `apps/extension` (`@synpler/extension`) — Manifest V3 Chrome extension for `tabCapture` handoff
- `packages/shared` (`@synpler/shared`) — Shared typed protocol definitions and type guards
- `services/ml` (`synpler_ml`) — Optional local FastAPI + Demucs GPU stem-separation service

## Prerequisites

- **Node.js 20 LTS+** and **pnpm 9+**
- **Chrome** (desktop, latest stable)
- **Python 3.11+** (optional, for stem separation service; NVIDIA CUDA GPU recommended)

## Quick Start

### Studio & Extension

```bash
pnpm install
pnpm fixtures            # generate procedural test fixtures
pnpm dev                 # start studio at http://localhost:5173
pnpm dev:ext             # build extension in watch mode -> apps/extension/dist
```

Load the extension in Chrome:
1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** and select `apps/extension/dist`
4. Pin **Synpler** to the Chrome toolbar

### Checks & Tests

```bash
pnpm check               # typecheck + lint + unit tests
pnpm test                # unit tests (Vitest)
pnpm test:browser        # Playwright Chromium integration & E2E tests
```

### Local ML Service (Optional — Stem Separation Only)

```bash
cd services/ml
python -m venv .venv
# Windows: .venv\Scripts\activate
# Linux/macOS: source .venv/bin/activate
# Install CUDA PyTorch first from pytorch.org, then:
pip install -e ".[dev]"
cp .env.example .env
uvicorn synpler_ml.main:app --host 127.0.0.1 --port 8765
```

Run ML service tests:

```bash
pytest                   # fast API tests
pytest -m slow           # real Demucs model smoke test
```

## License

This repository is licensed under the **GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)** because the studio bundles Essentia.js (AGPL-3.0). See [LICENSE](./LICENSE) and [NOTICE](./NOTICE) for details and third-party notices.
