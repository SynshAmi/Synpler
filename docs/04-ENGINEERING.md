# 04 — Engineering Guide

Conventions, testing, local development, deployment, configuration and dependencies.

---

## 1. Principles

1. Avoid over-engineering. Build what `01-PRODUCT.md` specifies; no speculative abstractions.
2. Modular and logically separated (see the dependency rules in `02-ARCHITECTURE.md` §3).
3. Straightforward abstractions. A function beats a class; a class beats a framework.
4. No microservices, no extra servers, no message brokers.
5. Prefer reliable existing libraries and pretrained models (listed in §9). Adding a dependency not in §9 needs a decision-log entry.
6. Long-running work always has progress, cancel and a useful error message (`01-PRODUCT.md` §5.4).
7. Tests where they protect behaviour: critical logic, integration boundaries, important workflows. No tests for trivial UI.
8. Minimal in-code documentation: comments explain *why*, not *what*. No per-function boilerplate docstrings. These `docs/` files are the documentation.

---

## 2. TypeScript / React conventions

- `strict: true`, `noUncheckedIndexedAccess: true`. No `any` except at untyped library boundaries (wrap them once).
- ESLint (typescript-eslint recommended + react-hooks) and Prettier; CI-style script `pnpm check` = typecheck + lint + unit tests.
- File names: `kebab-case.ts`; React components `PascalCase.tsx`; one component per file unless tiny.
- Keep modules focused; if a file passes ~400 lines, consider splitting by responsibility (guideline, not a rule).
- State changes only through actions in `state/actions/*`. Actions are the undo boundary. Components select minimal state slices.
- Pure logic (time/beat math, quantize, swing, segment computation, zero-crossing search, peaks, WAV codec, ID remapping) lives in plain modules with unit tests.
- Never block the main thread with loops over audio samples > ~100k frames: use a worker.
- Units in names when ambiguous: `startSec`, `startBeat`, `gainDb`, `releaseMs`.
- Errors: throw `AppError { code, userMessage, detail? }` from library code; UI shows `userMessage` and an expandable `detail`. Never swallow errors silently; log with `console.error` once at the boundary.
- No global singletons except the audio context/engine and the store.

## 3. Extension conventions

- MV3 only. No remote code. Minimal permissions (see `02-ARCHITECTURE.md` §6.3).
- Manifest generated from `manifest.template.json` at build time using `STUDIO_URLS`.
- All messages typed via `packages/shared/src/protocol.ts`; validate `ns`, `v` and origin on receipt.

## 4. Python conventions (ML service)

- Python 3.11, package `synpler_ml`, `pyproject.toml`, dependency pins.
- `ruff` (lint + format), type hints on public functions; `mypy` optional.
- Modules: `main.py` (routes only), `config.py` (env), `jobs.py` (queue + state), `worker.py` (separation process), `separation.py` (Demucs adapter: `separate(input_path, model, segment, shifts, progress_cb) -> dict[str, Path]`), `audio_io.py`.
- The separation adapter is the only place that imports Demucs, so a different model can be added later behind the same function.

---

## 5. Testing strategy

### 5.1 Layers

| Layer | Tool | Runs in | Covers |
|---|---|---|---|
| Unit | Vitest | Node | Pure logic: beat/second math, quantize/swing, clip segment computation, zero-crossing, fades, peaks, WAV encode/decode round trip, ID remapping for ZIP import, schema migrations, undo patches, protocol guards |
| Audio integration | Playwright + Chromium | Real browser (Web Audio) | Engine behaviour, effects, renders, parity (live vs offline), voices, analysis/MIDI workers on fixtures |
| E2E | Playwright | Studio app | GP-1 golden path, persistence/reload, ZIP round trip, stems flow against a fake ML server |
| Backend | pytest + httpx | Python | API contract with a fake separator (fast); one real-model smoke test on a 5 s fixture (marked `slow`) |
| Manual QA | Checklist (§5.6) | Owner's machine | Real capture on real sites, listening quality, feel/latency, GPU behaviour |

Do not write tests for: static layout, styling, simple presentational components, trivial getters.

### 5.2 Required automated tests (minimum)

- `undo.table.test` — do/undo/redo deep-equality for every action type (AC-F16.1).
- `segments.test` — clip segments for plain, trimmed, looped, reversed clips, playback starting mid-clip, loop regions cutting clips.
- `quantize-swing.test`, `zero-crossing.test`, `wav.test`, `zip-remap.test`, `migrations.test`.
- `voices.spec` (Playwright) — modes, poly/mono, choke, envelopes (AC-F10.3–F10.5), stuck-voice check.
- `pitch.spec` — classic and independent pitch/speed on a sine fixture (AC-F10.6, F12.6).
- `effects.spec` — each effect's measurable effect (AC-F13.1).
- `parity.spec` — see §5.3 (AC-F13.2, F12.5, F10.7, F11.3, F9.3).
- `analysis.spec` — BPM/key fixtures (AC-F6.1, F6.2); `midi.spec` — melody fixture (AC-F8.1).
- `capture.spec` — synthetic `MediaStream` through the recorder, Listen Mode ring buffer timing (AC-F1.7, F2.1).
- `gp1.e2e` — golden path (§5.4).
- `persistence.e2e` — reload, kill-after-edit, ZIP round trip, invalid ZIP (AC-F15.*).
- `stems.e2e` — against a fake ML server (canned stems), including cancel and offline backend.
- Backend: `test_api.py` (all endpoints, error codes, queue full, cancel, TTL), `test_separation_smoke.py` (slow).

### 5.3 Playback/export parity harness

Purpose: prove that what users hear equals what they export (owner requirement).

- A test-only **tap** (AudioWorklet) on the master bus records live output when `window.__SYNPLER_TEST__` is set. Chromium is launched with `--autoplay-policy=no-user-gesture-required`. (S6 confirms headless audio rendering works; if not, run these tests headed.)
- For a given test project: play live from position X for N seconds → captured buffer; render the same range offline → rendered buffer.
- Align by cross-correlating the first 500 ms.
- Compare:
  - Windowed RMS (50 ms windows): |difference| ≤ 1 dB where either signal is above −50 dBFS.
  - Onset times (simple energy-flux onset detector): matched within ±5 ms.
  - Tail check: energy after the last source event matches within 2 dB (catches reverb/delay missing in export).
  - Peak: both ≤ −0.3 dBFS.
- Scenarios: single clip; trimmed + faded clip; looped clip across loop region; each effect alone; all effects; volume/pan/cutoff automation; master gain +12 dB into limiter; sampler pattern with gate/loop/choke pads; sequence with swing; MIDI clip with piano.
- Noise-based sources (built-in hats/snare) compare envelopes and onsets, not RMS per window.

### 5.4 GP-1 automated test

Implements `01-PRODUCT.md` §7 with the generated drum-loop fixture:
1. Import fixture → wait for analysis.
2. Sampler: load source → Chop Transients → assert slice boundaries vs known hit times (±10 ms) → Assign to pads.
3. Trigger pads via `page.keyboard` (`Digit1`, `KeyQ`…); assert active voices via test hook.
4. Record a 2-bar pattern with keyboard hits; assert events (pad IDs, order). Timing assertions use the recorded event times, because injected key timing is not sample-accurate; recording-time math is covered by unit tests.
5. Quantize 1/16 + swing 60 → assert rendered onsets on the swung grid.
6. Send to DAW → assert new track, clip at beat 0, length 8 beats.
7. Loop clip to 32 beats, add original on track 2, enable reverb, master −3 dB.
8. Export WAV + MP3 → decode in page → assert duration, onsets per loop repetition (±10 ms), reverb tail, peak.
9. Reload → deep-equal state; export ZIP → delete → import → deep-equal (modulo remapped IDs) + identical asset bytes.
10. Delete one hit → Update in DAW → assert clip asset changed, position/length unchanged → undo → previous asset restored.

### 5.5 Fixtures

`apps/studio/tests/fixtures/generate.ts` builds all fixtures procedurally with `OfflineAudioContext` (no copyrighted audio, nothing large committed):
- Click tracks at 90/120/140 BPM (16 bars).
- Drum loop at 100 BPM, 4 bars, synth kick/snare/hat at known times (JSON of hit times emitted alongside).
- Chord progressions: C major (I–IV–V–I) and A minor (i–iv–v–i), sine triads.
- 440 Hz sine 4 s; monophonic sine melody with known notes.
- Silence 5 s; 10-minute long file (noise + clicks) for performance tests (generated on demand, not committed).
- Backend: 5 s synthetic stereo mix (sine bass + filtered noise percussion) generated in pytest.

### 5.6 Manual QA checklist (run at end of M3, M5, M9; record in `06-STATUS.md`)

- [ ] Capture 30 s from YouTube, SoundCloud, Bandcamp; audio matches; tab audible during capture.
- [ ] Listen Mode save after a few minutes; correct last 30 s.
- [ ] Spotify / Apple Music outcome matches documented support level.
- [ ] Paused tab → silent warning; close target tab mid-capture → saved.
- [ ] Kill studio mid-capture → recovery works.
- [ ] GP-1 with a real song: chop, play pads by keyboard, record a pattern that *feels* on time, send to DAW, arrange, export; listen to the export.
- [ ] Stems on a real song (GPU); listen to each stem; cancel works.
- [ ] MIDI from a bass stem; edit; play with piano and synth; export .mid opens in another DAW.
- [ ] Sequencer with a row using your own slice; send to DAW.
- [ ] 16-track project plays without dropouts; memory acceptable with 10-min assets + stems.
- [ ] Undo/redo across modules feels right; tooltips name actions.
- [ ] Reload, ZIP round trip, storage indicator.
- [ ] No browser shortcut is intercepted; pad keys don't fire while typing.

---

## 6. Local development

### 6.1 Prerequisites

- Node.js 20 LTS+, pnpm 9+.
- Chrome (latest stable).
- Python 3.11, and for GPU: NVIDIA driver + a CUDA-enabled PyTorch build matching it (install PyTorch using the official selector at pytorch.org **before** installing the service's other dependencies).
- Optional: mkcert (only if spike S1 shows HTTPS is required for capture).

### 6.2 Commands

```bash
pnpm install
pnpm fixtures            # generate test fixtures
pnpm dev                 # studio at http://localhost:5173
pnpm dev:ext             # build extension in watch mode → apps/extension/dist
pnpm test                # unit tests
pnpm test:browser        # Playwright integration + E2E (Chromium)
pnpm check               # typecheck + lint + unit

cd services/ml
python -m venv .venv && . .venv/bin/activate     # Windows: .venv\Scripts\activate
# install CUDA PyTorch first (pytorch.org selector), then:
pip install -e ".[dev]"
cp .env.example .env
uvicorn synpler_ml.main:app --host 127.0.0.1 --port 8765
pytest                    # fast tests
pytest -m slow            # real-model smoke test
python bench/bench.py --inputs <folder>   # spike S3 benchmark
```

### 6.3 Loading the extension

Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → `apps/extension/dist`. After rebuilding, click reload on the extension card. Pin it to the toolbar.

### 6.4 First-run model download

Demucs downloads model weights on first use into the Torch hub cache (`TORCH_HOME`). The first separation therefore takes longer and needs internet once; afterwards it works offline.

### 6.5 PR Workflow & ChatGPT Review Protocol

All work lands via feature branches and Pull Requests targeting `main`. CI (`.github/workflows/ci.yml`) runs TypeScript typechecking, ESLint, Vitest unit tests, `tools/handshake/lib.test.mjs`, production builds, `ruff`, and fast ML tests on every internal PR authored by `SynshAmi`.

Independent PR reviews are performed directly by ChatGPT via its GitHub integration and posted as a PR review or PR comment containing a structured HTML marker targeting the exact PR head commit SHA:

```markdown
<!-- synpler-review:v1
{
  "headSha": "<exact 40-char or 64-char PR head SHA>",
  "verdict": "approve" | "request_changes",
  "requiresOwnerApproval": false,
  "ownerApprovalReason": null,
  "docsInSync": true,
  "summary": "Brief summary of findings or approval.",
  "findings": [
    {
      "id": "F1",
      "severity": "blocking" | "non_blocking",
      "file": "path/to/file.ts",
      "line": 42,
      "issue": "What is wrong",
      "expectedFix": "Concrete fix required"
    }
  ]
}
-->
```

Run the local Windows PR watcher (`node tools/handshake/watch.mjs --once` or continuous polling) to detect failed CI checks or verified ChatGPT PR reviews:

- **Fail-closed CI gate:** Empty or missing required CI checks (`Typecheck, lint, unit tests, build` and `Python ML lint & fast API tests`) never count as passed and never allow `ready_for_manual_merge`.
- **Safe reviewer activation:** Automated review reactions are **disabled by default** (`SYNPLER_TRUSTED_REVIEWERS` defaults empty — `SynshAmi` is never assumed to be a ChatGPT reviewer). Verify the exact GitHub author login used by ChatGPT's integration on PR #1 and set `SYNPLER_TRUSTED_REVIEWERS=<verified-login>` before enabling live review reactions.
- **Isolated Git worktree & state safety:** Handshake rounds and `lastHandledSha` advance only on a clean `0` exit from `agy.exe`; spawn errors or non-zero exits leave the commit retryable. PR fixes execute inside an isolated detached-HEAD Git worktree (`.work/worktrees/pr-<n>` linked with workspace dependencies via OS junctions/symlinks) anchored at `origin/<branch>`, pushing with `git push origin HEAD:refs/heads/<branch>`. The user's original branch, exact HEAD SHA, local branch refs, and working-tree files are never touched or advanced—even if the user is checked out on the same PR branch. Dirty or unpushed worktrees after errors are preserved on disk cleanly without reset or deletion. Enforces `.work/locks/pr-<n>.lock`, a 5-round cap, protected-file/owner-approval pauses, and **never auto-merges**.

---

## 7. Deployment

**v1 target: local.** The owner runs the studio, extension and ML service on one machine.

| Part | v1 | Later (FUTURE) |
|---|---|---|
| Studio | `pnpm dev`, or `pnpm build` → static files served by any static host (e.g. `pnpm preview`, Cloudflare Pages, Netlify, GitHub Pages). No server code, no special headers required. If publicly hosted, the AGPL source link must be shown (§9). | Same |
| Extension | Load unpacked from `apps/extension/dist`, built with `STUDIO_URLS` matching wherever the studio is served | Chrome Web Store — policy risk: Google rejects extensions seen as facilitating download of copyrighted media, YouTube in particular. Review before submitting. |
| ML service | Local Uvicorn on 127.0.0.1:8765 | GPU container on a serverless GPU platform (e.g. Modal, RunPod) behind the same API, `ML_API_TOKEN` enabled, CORS restricted to the hosted studio origin. Costs must be evaluated separately; free tiers are not assumed to handle this workload. |

Build for a hosted studio:
```bash
VITE_ML_BASE_URL=https://… pnpm --filter studio build
STUDIO_URLS=https://studio.example.com pnpm --filter extension build
```

---

## 8. Configuration

### Studio (`apps/studio/.env`)

| Variable | Default | Purpose |
|---|---|---|
| `VITE_ML_BASE_URL` | `http://127.0.0.1:8765` | ML service URL (user can override in Settings) |
| `VITE_ML_API_TOKEN` | empty | Bearer token if the service requires one |
| `VITE_SOURCE_URL` | repo URL | Shown in About (AGPL source link) |

### Extension (build-time)

| Variable | Default | Purpose |
|---|---|---|
| `STUDIO_URLS` | `http://localhost:5173` | Comma-separated studio origins; generates host permissions and content-script matches |

### ML service (`services/ml/.env`)

| Variable | Default | Purpose |
|---|---|---|
| `ML_HOST` / `ML_PORT` | `127.0.0.1` / `8765` | Bind address |
| `ML_ALLOWED_ORIGINS` | `http://localhost:5173` | CORS allowlist (comma-separated) |
| `ML_DEVICE` | `auto` | `auto` \| `cuda` \| `cpu` |
| `ML_DEFAULT_MODEL` | `htdemucs` | Default model |
| `ML_SEGMENT_SEC` | set from S3 | Demucs segment length |
| `ML_SHIFTS` | set from S3 (likely 0) | Demucs shifts (quality vs time) |
| `ML_OVERLAP` | `0.25` | Segment overlap |
| `ML_MAX_DURATION_SEC` | `600` | Max input duration |
| `ML_MAX_UPLOAD_MB` | `200` | Max upload size |
| `ML_MAX_QUEUE` | `5` | Max queued jobs |
| `ML_WORK_DIR` | `./.work` | Job files |
| `ML_RESULT_TTL_SEC` | `3600` | Delete job files after this |
| `ML_API_TOKEN` | empty | Require bearer token when set |
| `ML_BENCHMARK_FILE` | `bench/results.json` | Source for time estimates in `/health` |
| `TORCH_HOME` | system default | Model weight cache location |

---

## 9. Dependencies and licences

| Package | Use | Licence | Obligation |
|---|---|---|---|
| react, react-dom | UI | MIT | Notice |
| vite, typescript | Build | MIT / Apache-2.0 | — |
| zustand, immer | State, undo | MIT | Notice |
| tone | Audio engine | MIT | Notice |
| wavesurfer.js | Waveforms | BSD-3-Clause | Notice |
| **essentia.js** | Analysis | **AGPL-3.0** | See below |
| @spotify/basic-pitch, @tensorflow/tfjs | MIDI transcription | Apache-2.0 | Notice + NOTICE file |
| signalsmith-stretch | Pitch/time | MIT | Notice |
| @tonejs/midi | MIDI files | MIT | Notice |
| lamejs (pinned maintained fork) | MP3 encoding | LGPL-3.0 | Notice; source available (satisfied by open repo) |
| fflate | ZIP | MIT | Notice |
| idb | IndexedDB | ISC | Notice |
| comlink | Worker RPC | Apache-2.0 | Notice |
| zod | Validation | MIT | Notice |
| nanoid | IDs | MIT | Notice |
| @radix-ui/* | UI primitives | MIT | Notice |
| Salamander Grand Piano samples (subset) | Piano instrument | CC BY 3.0 (verify on download) | Attribution in About + NOTICE |
| vitest, @playwright/test | Tests | MIT / Apache-2.0 | — |
| fastapi, uvicorn, python-multipart | Backend | MIT / BSD-3 / Apache-2.0 | Notice |
| demucs (+ pretrained weights) | Separation | MIT (verify weights' terms at download source and record) | Notice |
| torch, torchaudio, numpy, soundfile, psutil | Backend | BSD-style | Notice |
| pytest, httpx, ruff | Tests/tooling | MIT / BSD | — |

**AGPL implications (Essentia.js).** Not legal advice, but the practical consequences are:
- The studio bundles Essentia.js, so the studio as a whole must be licensed under AGPL-3.0 (we use AGPL-3.0-or-later for the whole repo, for simplicity).
- Anyone who receives the studio (including users of a publicly hosted copy, since the JavaScript is delivered to their browser, and AGPL §13 also covers network use of modified versions) must be able to get the **complete corresponding source**, including our modifications. A hosted studio must show a visible "Source code" link (`VITE_SOURCE_URL`) to the exact source of the deployed version.
- Keep copyright and licence notices; ship a `LICENSE` (AGPL text) and a `NOTICE` / third-party licences file.
- The extension and ML service do not include Essentia.js; they are covered by the repo licence anyway.
- **Do not use Essentia's pretrained TensorFlow models** (CC BY-NC-ND, non-commercial). Only the core algorithms are used.
- If closed-source or commercial distribution is ever wanted, Essentia must be replaced or commercially licensed first.
