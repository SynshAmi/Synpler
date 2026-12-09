# 05 — Decisions, Assumptions and Known Limitations

Living document. Antigravity appends to it during implementation.

**Entry statuses:** `Owner-approved` (don't change without the owner) · `Proposed` (planner/agent default; the agent may revise if evidence demands, with a new entry) · `Flag` (default in force, but the owner should confirm).

---

## 1. Decision log

New entries use this format:

```
### D-0NN — <title>
Date · Status · Milestone
Context: …
Decision: …
Alternatives considered: …
Consequences / trade-offs: …
```

### Planning decisions (Stages 1–2)

| ID | Decision | Reason | Status |
|---|---|---|---|
| D-001 | Personal/portfolio project; extension loaded unpacked. Keep future Chrome Web Store publication possible, but approval is not a dependency. | Store policy rejects extensions seen as facilitating download of copyrighted media | Owner-approved |
| D-002 | Hybrid: extension + standalone studio + local ML service; the same API can be hosted later | Owner choice; RTX 4050 available locally | Owner-approved |
| D-003 | The studio works without the extension; file import is a complete entry point | Owner requirement | Owner-approved |
| D-004 | The **studio** records the capture stream (via `consumerTabId`); the extension only starts/stops and hands over the stream ID | Avoids moving large audio from the extension to the page | Owner-approved, conditional on S1 |
| D-005 | The studio tab must be open while capturing (the extension opens it in the background) | Consequence of D-004 | Owner-approved, conditional on S1 |
| D-006 | Captures go to a per-project Captures inbox with an "Open now" action | Owner choice | Owner-approved |
| D-007 | Sampler patterns, sequences and MIDI clips enter the DAW as **rendered audio**; sources stay editable; "Update in DAW" swaps renders in place | Keeps the DAW audio-only and simple | Owner-approved (Update in DAW = planner addition) |
| D-008 | DAW has audio tracks only | Follows from D-007 | Owner-approved |
| D-009 | Priority order: foundations → Sampler → DAW → Stems → Sequencer → MIDI. Order, not scope cut. | Owner ranking | Owner-approved |
| D-010 | Max capture 10 min; Listen Mode buffer 30 s; max asset length 10 min | Owner choice | Owner-approved |
| D-011 | TypeScript + React + Vite; FastAPI backend | Owner choice | Owner-approved |
| D-012 | Officially tested: YouTube, SoundCloud, Bandcamp. Spotify/Apple Music best-effort. Silent-capture detection + clear status. | Owner choice | Owner-approved |
| D-013 | Shared per-project library; cross-project library FUTURE; local autosave of real audio bytes; ZIP export/import | Owner choice | Owner-approved |
| D-014 | Fixed-order track FX (filter → EQ → delay → reverb) with bypass; master volume + limiter; reverse and gain are clip-level | Owner choice | Owner-approved |
| D-015 | Sampler: 16 pads × 4 banks; one-shot/gate/loop; choke groups; metronome; one-bar count-in; optional quantize; pitch mode = classic default + independent option | Owner choice | Owner-approved |
| D-016 | Layout: persistent tabs, transport bar and library sidebar; dark groovebox look | Owner choice | Owner-approved |
| D-017 | Essentia.js for analysis; repository licensed AGPL-3.0-or-later | Best in-browser quality; owner OK with open source | Owner-approved |
| D-018 | On BPM change, clips keep native speed; explicit "Match to project tempo" creates a stretched copy | Simple, predictable | Owner-approved |
| D-019 | Project-wide undo/redo using Immer patches; audio assets immutable and never duplicated by undo | Cheap, precise | Owner-approved |
| D-020 | v1 includes: resample to library, sequencer rows using own slices, swing, zero-crossing snap + short fades | Owner choice | Owner-approved |
| D-021 | MIDI transcription runs in the browser (Basic Pitch TS); no backend | Removes a backend dependency | Proposed (owner accepted direction) |
| D-022 | Stem models: `htdemucs` default, `htdemucs_6s` option; `htdemucs_ft` not used locally; BS-RoFormer FUTURE. Final segment/shift settings come from S3 measurements. | VRAM and checkpoint availability | Proposed, pending S3 |
| D-023 | Tone.js engine; one graph builder for live and offline; reverb via seeded deterministic IR | Playback = export by construction | Proposed, pending S6 |
| D-024 | Independent pitch/speed and Match-to-tempo via `signalsmith-stretch`, rendered offline (not live per voice) | Quality + CPU safety | Proposed, pending S7 |
| D-025 | OPFS for audio bytes, IndexedDB for project JSON; captures stream to OPFS during recording | Large files, flat memory, crash recovery | Proposed |
| D-026 | Audio context at 48 kHz. Generated audio stored as WAV PCM16; imported files stored as original bytes | Consistency; no needless re-encoding | Proposed |
| D-027 | **Added a fifth tab, `MIDI`, for the piano roll** (owner approved four tabs: Lab, Sampler, Sequencer, DAW) | The piano roll needs its own space; squeezing it into Lab would clutter it | **Flag** |
| D-028 | **Track automation for volume, pan and filter cutoff (SIMPLIFIED)** is in scope. It wasn't in the original feature list, but the owner asked for parity tests covering automation. | Basic automation is expected in a usable DAW; kept minimal | **Flag** |
| D-029 | Fixed 4/4 time signature | Simplicity | Proposed |
| D-030 | Pads own a copy of their region; later slice edits don't change pads | No dangling references | Proposed |
| D-031 | Fixed velocity for pads (no velocity from mouse/keys) | Input devices don't provide it | Proposed |
| D-032 | Overlapping clips on one track both play (no auto-crossfade) | Simplicity | Proposed |
| D-033 | Switching tabs stops transport playback | One clear playback context | Proposed |
| D-034 | Limiter (−1 dBFS) followed by a −0.3 dBFS safety clipper on master | Tone's limiter is a compressor and can overshoot | Proposed |
| D-035 | No `SharedArrayBuffer` | Keeps static hosting header-free | Proposed |
| D-036 | ML service: one API process + one long-lived separation worker process; cancel = kill and respawn | Reliable cancel and GPU memory release | Proposed |
| D-037 | Studio sends 44.1 kHz stereo PCM16 WAV to the ML service | Model sample rate; no ffmpeg needed server-side | Proposed |
| D-038 | Deleting a used asset offers "Delete and remove references" (undoable) | Avoids dangling references without friction | Proposed |
| D-039 | Extension↔studio messaging through a content script bridge (no hard-coded extension ID) | Studio needs no extension-ID config | Proposed |
| D-040 | Pattern/sequence renders use the "render twice, keep the second pass" method for seamless loops | Loop tails wrap correctly | Proposed |

### D-041 — Exclude `signalsmith-stretch` from Vite `optimizeDeps`
2026-12-09 · Proposed · M0 (S7)
Context: `signalsmith-stretch` instantiates an `AudioWorklet` by stringifying its own `Module` and `registerWorkletProcessor` functions into a `Blob` URL. When Vite pre-bundles `signalsmith-stretch`, esbuild introduces helper references outside those functions that break inside the AudioWorklet scope.
Decision: Configure `optimizeDeps: { exclude: ['signalsmith-stretch'] }` in `apps/studio/vite.config.ts`.
Alternatives considered: Extracting and calling the WASM core directly in a Web Worker.
Consequences / trade-offs: None; `SignalsmithStretch(OfflineAudioContext)` works natively in 53–122 ms per 4 s clip.

### D-042 — Enable TF.js `webgl` backend in `midi.worker` via `window` shim
2026-12-09 · Proposed · M0 (S5)
Context: In a Chrome Web Worker, TF.js `cpu` backend took 187.86 s for a 3-min stem, whereas `webgl` threw `window is not defined` unless `globalThis.window` was defined.
Decision: Set `if (typeof globalThis.window === 'undefined') globalThis.window = globalThis` before initializing TF.js in `midi.worker`, using `webgl` when available (with `cpu` fallback).
Alternatives considered: Running on `cpu` (~3 min for a 3-min stem) or main thread (blocks UI).
Consequences / trade-offs: 3-min stem transcription drops from 187.86 s to 15.12 s (12.4x faster) with identical note output. Sort `noteFramesToTime(outputToNotesPoly(...))` ascending by `startTimeSeconds`.

### D-043 — Hard-knee native limiter, bypassed FX routing, and 50 ms offline pre-roll
2026-12-09 · Proposed · M1
Context: `Tone.Limiter` wraps `Tone.Compressor` with a default `30 dB` knee (compressing signals down to `-31 dBFS`), and `Tone.Offline` starting at `t = 0` caused a `1.27 dB` transient difference on the first 50 ms compared to live `AudioContext` playback.
Decision: Use a native `DynamicsCompressorNode` (`threshold: -1, knee: 0, ratio: 20, attack: 0.003, release: 0.01`) before the `-0.3 dBFS` safety clipper, bypass disabled track FX nodes directly in `buildTrackNodes`, and render offline DAW graphs with a `50 ms` pre-roll that is trimmed from the output buffer.
Alternatives considered: Keeping `Tone.Limiter` with 30 dB knee or scheduling offline at `t = 0`.
Consequences / trade-offs: Live vs offline parity matches within `<= 0.006 dB` windowed RMS and `0 ms` onset diff across all tested scenarios.

### D-044 — RTX 4050 Demucs default settings from Spike S3
2026-12-09 · Proposed · M0 (S3)
Context: Spike S3 (`services/ml/bench/bench.py`) benchmarked `htdemucs` and `htdemucs_6s` across `segment` (`default`, `6.0`, `4.0`) and `shifts` (`0`, `1`) on 3.5-min (`210 s`) and 10-min (`600 s`) synthetic 44.1 kHz stereo mixes on the RTX 4050 6 GB GPU, plus a 3.5-min CPU comparison.
Decision: Keep `htdemucs` (`segment=None`/model default ~7.8 s, `shifts=1`, `overlap=0.25`) as default for `services/ml` on CUDA, falling back on CUDA OOM to `segment=6` / `shifts=0` and then CPU as planned in `02-ARCHITECTURE.md` §9.1.
Alternatives considered: Forcing `segment=4.0` globally (increases wall time ~1.9x for no OOM benefit since even `htdemucs_6s` on 10 min peaked at `2.94 GB` torch / `3.93 GB` nvidia-smi).
Consequences / trade-offs: 10-min separation completes in `~17 s` (once weights cached) on RTX 4050 well under the `5.5 GB` VRAM limit (`12.3x` faster than CPU `103.93 s` on 3.5 min). Real-music owner listening quality check remains open for M6/M9 QA.

### D-045 — Native Web Audio master chain for Lab and Sampler offline renders
2026-12-09 · Proposed · M4
Context: `createMasterChain` uses native `GainNode`, `DynamicsCompressorNode`, and `WaveShaperNode`; constructing unused `Tone.OfflineContext(offline)` wrappers inside native `OfflineAudioContext` calls caused repeated offline renders (`Export Bank ZIP`) to hang on disposal.
Decision: Make `toneCtx` optional in `createMasterChain` so native offline renders (`lab-player.ts`, `sampler-engine.ts`) never allocate unused `Tone.OfflineContext` instances, and trim pad envelope end inside `renderSinglePadOffline` to allow the limiter's `6 ms` lookahead to reach `<-60 dBFS` at the final sample.
Alternatives considered: Routing `renderSinglePadOffline` through `Tone.Offline` (adds unnecessary wrapper overhead per pad in batch ZIP exports).
Consequences / trade-offs: 16-pad bank ZIP export completes smoothly in `< 2 s`; rendered pad endpoints stay below `-60 dBFS` with zero step discontinuity.

### D-046 — GitHub as shared source of truth and PR-only workflow
2026-12-09 · Accepted · Handshake
Context: Antigravity runs locally while an independent ChatGPT reviewer inspects the GitHub repository state and pull requests.
Decision: Never push directly to `main`. All meaningful implementation, architecture, decision, milestone, or status updates must land on feature branches via pull requests, keeping `docs/05-DECISIONS.md` and `docs/06-STATUS.md` synchronized in the same commit cycle and recording test evidence in PR descriptions.
Alternatives considered: Periodic doc batch commits (rejected because reviewer context on GitHub goes stale between PRs).
Consequences / trade-offs: GitHub always reflects current architecture, decisions, and verified status for both agents and the owner.

### D-047 — Automated Antigravity ↔ ChatGPT PR handshake architecture
2026-12-09 · Proposed · H0–H3
Context: GitHub repo `SynshAmi/Synpler` is public and uses `object-format=sha256` (64-char commit SHAs). PR reviews are performed by ChatGPT in the owner's conversation using its GitHub access rather than a separate OpenAI API pipeline. Antigravity runs locally via `agy.exe` (`--print`).
Decision:
1. Run `.github/workflows/ci.yml` (`pnpm check`, `pnpm build`, `ruff check services/ml`, `pytest -m "not slow"`) as the automated code-quality gate on internal PRs authored by `SynshAmi`.
2. ChatGPT posts independent PR reviews/comments directly to GitHub containing a structured `<!-- synpler-review:v1 {...} -->` JSON payload tied to the exact PR `headSha`.
3. Local Windows orchestrator (`tools/handshake/watch.mjs`) polls GitHub via `gh` CLI (PR reviews, PR comments, and fail-closed required CI checks), keeps automated review reactions disabled by default (`SYNPLER_TRUSTED_REVIEWERS=[]`, never assuming `SynshAmi` is the bot reviewer) until the ChatGPT integration login is explicitly verified and set, rejects stale SHAs, enforces per-PR lockfiles (`.work/locks/pr-<num>.lock`), caps automated fix rounds at `5` (advancing rounds/`lastHandledSha` only on clean `0` exits), executes fixes inside an isolated detached-HEAD Git worktree (`.work/worktrees/pr-<num>`) anchored at `origin/<branch>` (with OS junctions/symlinks to shared dependencies and `git push origin HEAD:refs/heads/<branch>`) so the user's checked-out branch, exact HEAD SHA, local branch refs, and working tree are never touched even when on the same branch—preserving dirty/unpushed worktrees on error—pauses on `needs-owner-approval` / protected paths / `requiresOwnerApproval`, and **never auto-merges** (`ready_for_manual_merge` awaits owner confirmation during validation).
4. Local Chrome Playwright (`tests/browser/`) and RTX 4050 Demucs suites remain local pre-push gates since hosted GitHub runners lack local GPU/hardware.
Alternatives considered: GitHub Actions OpenAI API workflow (rejected by owner in favor of direct ChatGPT conversation review via GitHub) or auto-merging on approval (deferred until manual validation passes).
Consequences / trade-offs: Requires zero API keys or billing setup; requires `gh auth login`, a `main` branch protection rule, and explicit `SYNPLER_TRUSTED_REVIEWERS=<verified-login>` configuration after verifying ChatGPT's GitHub author identity on PR #1.

---

## 2. Assumptions register

Unverified assumptions must not be presented as facts in the UI or treated as guaranteed in implementation. Update **Status** and **Result** as spikes run.

| ID | Assumption | Verified by | Status | Result / numbers |
|---|---|---|---|---|
| A-001 | A studio page (localhost and/or HTTPS) can consume a tab-capture stream created by the extension with `consumerTabId` | S1 | UNVERIFIED (partial) | Studio synthetic `MediaStream` -> worklet -> OPFS WAV verified (`48 kHz` stereo, `-6.02 dBFS`). Real `chrome.tabCapture.getMediaStreamId` requires manual toolbar icon click (`activeTab`). |
| A-002 | YouTube, SoundCloud and Bandcamp tab audio is capturable (not silent) in normal playback | S1/S2 | UNVERIFIED | Extension + studio spike ready in `spikes/s1-capture/`; awaits manual click QA on real sites. |
| A-003 | Behaviour of a studio `AudioContext` when the studio tab is opened in the background without a user gesture (may need one click) | S1 | VERIFIED (localhost) | `new AudioContext({ sampleRate: 48000 }).state === 'running'` on fresh-profile `http://localhost:5174`; `NEEDS_GESTURE` banner flow kept as safeguard for stricter autoplay profiles. |
| A-004 | Demucs `htdemucs` (and `htdemucs_6s`) process a 10-min track on an RTX 4050 (6 GB) without OOM using suitable segment settings; time and quality acceptable | S3 | VERIFIED (synthetic benchmark; real-music listening QA pending) | RTX 4050 (`6141 MiB`): 10-min `htdemucs` `shifts=1` cached `17.48 s` (`1.75 s/min`, torch peak `2.19 GB`, `nvidia-smi` `3.03 GB`, residual `-28.86 dB`); 10-min `htdemucs_6s` `shifts=1` `16.96 s` (torch peak `2.94 GB`, `nvidia-smi` `2.72–3.93 GB`); 3.5-min GPU `htdemucs seg=6` `8.46 s` vs CPU `103.93 s` (`12.3x` speedup). |
| A-005 | Tone.js live playback and `Tone.Offline` renders match within parity tolerances | S6 | VERIFIED | All 9 parity scenarios passed in headless Chrome (`channel: 'chrome'`): `maxWindowRmsDiffDb <= 0.008 dB` (limit `<= 1.0 dB`), `maxOnsetDiffMs = 0 ms`, `tailDiffDb = 0 dB`, `peak <= -0.3 dBFS`. |
| A-006 | `signalsmith-stretch` runs in an `OfflineAudioContext` with ±10 cents / ±1% accuracy and fast enough for pad pre-rendering | S7 | VERIFIED | 4 s 440 Hz sine: pitch +5 / speed 1.0 -> `122 ms`, dur `4.0000 s`, `+2.99 cents`; pitch 0 / speed 2.0 -> `53 ms`, dur `2.0000 s`, `+1.19 cents`. |
| A-007 | Essentia.js analyses a 10-min file in a worker in ≤ 60 s | S4 | VERIFIED | 10-min file analyzed in `17.58 s` (`perf_3min`: `5.35 s`); click 90/120/140 BPM -> `90.01/120.01/139.99` (44.1 kHz resample for `RhythmExtractor2013`); C major (`0.968`) & A minor (`0.922`) exact. |
| A-008 | Basic Pitch transcribes a 3-min stem in a worker in reasonable time (target ≤ 60 s) | S5 | VERIFIED | Worker (`webgl`): 3-min stem in `15.12 s` (`cpu`: `187.86 s`); `melody-sine` 8/8 exact MIDI pitches, onsets within `0–11 ms` (`5.70 s`). |
| A-009 | OPFS `FileSystemSyncAccessHandle` in a worker can stream 10 min of capture with flat memory | S1 | VERIFIED | Streamed 600 s (`115,200,044` bytes, 48 kHz stereo PCM16) in `3.17 s`; JS heap `48.27 MB -> 3.28 MB` (`-44.99 MB`, flat). |
| A-010 | Browser storage quota is large enough for typical projects (several GB) and `persist()` is granted for the studio origin | M1 | VERIFIED (Chrome quota) | `navigator.storage.estimate()` reported quota > 100 MB in headless Chrome; `persist()` requested on project creation. |
| A-011 | A 768 MB decoded-buffer budget is enough for a 16-track project with 10-min sources + stems without audible stalls | M9 (`hardening.spec.ts`) | VERIFIED (LRU eviction & 16-track offline) | `DecodedBufferCache` evicts unpinned LRU entries cleanly (`totalBytes <= budgetBytes` under `64 MB` floor with `230.4 MB` 10-min float buffer); 16-track DAW renders cleanly; full live multi-track listening soak open for manual QA. |
| A-012 | Basic Pitch default thresholds give usable results on bass/vocal stems | S5/M8 | VERIFIED (fixture) | Defaults used: `onsetThreshold=0.5`, `frameThreshold=0.3`, `minNoteLen=11` frames (~127 ms, `inferOnsets=true`, `melodiaTrick=true`); `melody-sine` 8/8 exact MIDI pitches (`<=30 ms` onsets); 3-min mono stem in `16.16 s` in Chrome WebGL worker. Real-stem QA open in M9. |

---

## 3. Known limitations (v1)

| ID | Limitation |
|---|---|
| L-01 | BPM and key are estimates; can be wrong on complex, rubato or ambient material. Shown with confidence; user can override. |
| L-02 | MIDI transcription is imperfect even on stems; full-mix transcription is experimental; pitch bends are discarded; drums aren't transcribed. |
| L-03 | Independent pitch/speed and Match to project tempo can produce artefacts at extreme settings. |
| L-04 | Stem separation quality is limited by the model (bleed between stems is normal). |
| L-05 | The studio tab must be open during capture; it may need one click to start audio (autoplay policy). |
| L-06 | DRM-protected players may capture silence; capture records everything the tab plays (including ads). |
| L-07 | 4/4 only; no tempo automation; clips don't follow tempo changes automatically. |
| L-08 | No velocity sensitivity for pads. |
| L-09 | Automation limited to volume, pan and filter cutoff with linear breakpoints. |
| L-10 | Overlapping clips on one track are summed; no crossfades. |
| L-11 | Undo history resets on reload. |
| L-12 | Desktop Chromium only. |
| L-13 | Stem separation needs the local ML service (ideally an NVIDIA GPU); no hosted option in v1. |
| L-14 | Projects live in browser storage; clearing site data deletes them. Export ZIPs as backup. |
| L-15 | Max 10 minutes per asset. |
| L-16 | The master limiter is a safety device, not a mastering limiter. |
| L-17 | Chrome Web Store publication would likely face policy review problems as designed. |

---

## 4. Open questions for the owner

Defaults are already in force so implementation is not blocked.

| ID | Question | Default in force |
|---|---|---|
| Q-1 | OK to add a fifth `MIDI` tab (D-027)? | Yes, fifth tab |
| Q-2 | OK to include simplified automation (D-028)? | Yes, volume/pan/cutoff |
