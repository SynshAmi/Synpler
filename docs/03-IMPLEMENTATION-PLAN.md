# 03 — Implementation Plan

There is **no fixed deadline**. Build the full agreed scope, in the order below, to a working and cohesive standard. Sizes are relative (S < M < L < XL), not time estimates.

If time pressure appears, the owner's priority order applies: foundations (capture, import, Lab, analysis) → Sampler → DAW → Stems → Sequencer → MIDI. This order decides **what gets finished first**, never what gets dropped.

---

## 1. Milestone map

```
M0 Scaffold + Spikes ──► M1 Foundations ──► M2 Lab + Analysis ──► M4 Sampler ──► M5 DAW ──► M7 Sequencer ──► M8 MIDI ──► M9 Hardening
                    │                   └──► M3 Capture (extension) ─────────────┘
                    └──► M6a ML service (parallel from M0) ──────────► M6b Stems in studio (after M2)
```

| Milestone | Size | Depends on | Can run in parallel with |
|---|---|---|---|
| M0 Scaffold + spikes | M | — | — |
| M1 Foundations | L | M0 (S6 result) | M6a |
| M2 Lab + analysis | M | M1 | M3, M6a |
| M3 Capture (extension + studio side) | M | M1, S1 result | M2, M6a |
| M4 Sampler | XL | M2 | M6a |
| M5 DAW | XL | M4 (send-to-DAW), M1 engine | M6b |
| M6a ML service | M | S3 result | M1–M5 |
| M6b Stems in studio | S | M2, M6a | M5 |
| M7 Sequencer | M | M4 voices, M5 | — |
| M8 MIDI | M | M5 | — |
| M9 Hardening | M | all | — |

GP-1 (golden path) becomes fully testable at the end of M5 and must stay green from then on.

---

## 2. M0 — Scaffold and spikes

### Scaffold
- pnpm workspace with `apps/studio`, `apps/extension`, `packages/shared`, `services/ml`, `docs`.
- Lint/format/typecheck scripts; Vitest; Playwright with Chromium; pytest.
- `apps/studio/tests/fixtures/generate.ts`: procedural fixture generator (see `04-ENGINEERING.md` §5.5).
- Create `docs/06-STATUS.md` rows for every feature (template already provided).

### Spikes

Each spike is throwaway code in `spikes/<name>/` (deleted or archived after), with results written to `05-DECISIONS.md` (update the assumption's status and the measured numbers). **Gating** spikes block the dependent milestone if they fail.

| ID | Question | Method | Pass criteria | If it fails |
|---|---|---|---|---|
| **S1** (gating for M3) | Can the studio tab consume a tab-capture stream created by the extension with `consumerTabId`? On which origins? Does autoplay block it? (A-001, A-003, A-009) | Minimal extension + minimal studio page. Test on `http://localhost:5173` and `https://localhost:5173` (mkcert). Targets: YouTube, SoundCloud, Bandcamp, a local tone page. Check: stream received, level > −50 dBFS on music, tab audio restored by monitoring, AudioContext state when studio opened in background without a gesture, capture across target navigation, end on target close, 10-minute capture streaming to OPFS via sync access handle with flat memory. | Stream works on at least one local origin for all three platforms; memory flat; behaviour on autoplay known. | If only HTTPS works → use mkcert in dev (log decision). If autoplay blocks → use the "Click to start capture" flow (already specified). If the handoff fails entirely → **stop and ask owner**; proposed fallback is offscreen-document recording with chunked transfer (`02-ARCHITECTURE.md` §6.1). |
| **S2** (not gating) | What happens on Spotify Web Player, Apple Music web, YouTube Music? (A-002) | Same spike build. Record 30 s each (logged-in free accounts where possible). | Documented outcome per site: audio / silence / error. | Label site "Not supported" in help text; silent detection covers it. |
| **S3** (gating for M6 defaults) | Real VRAM, RAM, time and quality of Demucs on the owner's RTX 4050 6 GB (A-004) | `services/ml/bench/bench.py`: models `htdemucs`, `htdemucs_6s`; segment lengths (model default, 6 s, 4 s); `shifts` 0 and 1; overlap 0.25; inputs: three owner-supplied 3–4 min songs of different genres + one 10-min file (not committed). Record peak VRAM (`torch.cuda.max_memory_allocated` and `nvidia-smi` sampling), peak RAM (psutil), wall time, GPU vs CPU time for one input. Quality: owner listening notes + residual check (sum of stems vs input). Write `services/ml/bench/results.json`. | A configuration completes the 10-min input on GPU without OOM, with peak VRAM ≤ ~5.5 GB (headroom for desktop use). | Use the best CPU configuration as default with honest time estimates, or a GPU configuration with a shorter max length — **owner decides**. |
| S4 | Essentia.js analysis speed/memory on 3 and 10-min files in a worker; accuracy on generated fixtures (A-007) | Worker prototype with RhythmExtractor2013, KeyExtractor, LoudnessEBUR128, onset detection. | 10-min analysis ≤ 60 s; fixture accuracy per AC-F6.1/F6.2. | Fallback: analyse BPM/key on a downmixed, 22.05 kHz copy and/or the first 120 s; record as limitation. |
| S5 | Basic Pitch speed in a worker on a 3-min stem (A-008) | Worker prototype; sine-melody fixture accuracy. | Runs without blocking UI; time recorded; AC-F8.1 on fixture. | If very slow (> 3 min for a 3-min stem): keep, with progress + cancel and an honest estimate; record. |
| **S6** (gating for M1 engine design) | Can Tone.js live playback and `Tone.Offline` render match within tolerances for clips, loops, delay, reverb, automation and master limiter? (A-005) | Prototype graph + the parity test harness described in `04-ENGINEERING.md` §5.3. | All parity metrics within tolerance. | Replace the diverging Tone component with a native Web Audio equivalent (e.g. own convolver reverb, own scheduler) and re-test; log the decision. Stop and ask only if parity cannot be achieved at all. |
| S7 | Does `signalsmith-stretch` run inside an `OfflineAudioContext` with acceptable speed/quality? (A-006) | Render a 4 s 440 Hz sine and a drum loop at pitch +5/speed 1.0 and pitch 0/speed 2.0. | Pitch ±10 cents, duration ±1%; 4 s render < 1 s. | Run its WASM core in a worker directly if exposed; else evaluate SoundTouch (LGPL) as fallback; **owner decides** if quality drops noticeably. |

**Exit criteria M0:** scaffold builds; all spikes executed and recorded; gating spikes passed or owner decision obtained.

---

## 3. M1 — Foundations

Tasks:
1. State: schema types (`02-ARCHITECTURE.md` §4), Zustand store with domain slices, action layer, Immer patches undo/redo with transactions (begin/commit for gestures), 200-step limit.
2. Storage: OPFS asset store, IDB project store, autosave (debounce + flush), write ordering, startup GC, quota/persist, save-status indicator.
3. Audio engine core: context, buses, master chain (limiter + clipper + meter), transport wrapper, metronome, buffer cache with LRU budget, peaks pipeline, `computeClipSegments`, graph builder skeleton, offline renderer, seeded reverb IR.
4. Workers + Comlink wrappers; codec worker (WAV encode/decode, peaks).
5. Jobs registry + Jobs tray UI.
6. App shell: top bar (transport, BPM + tap tempo, metronome, loop, undo/redo, status dots, jobs), sidebar, tabs, projects screen, settings dialog, dark theme tokens.
7. File import (F3) and library basics (F4 listing, rename, delete with references, download, preview play).
8. Parity test harness (from S6) committed as a reusable Playwright helper.

Exit criteria: AC-F3.*, AC-F15.2, AC-F15.4, AC-F16.1 (for operations existing so far) pass; autosave and reload work; parity harness runs in CI/local.

---

## 4. M2 — Audio Lab + analysis

Tasks: wavesurfer view with peaks, zoom, regions, loop selection, overlays; transport integration; analysis worker (Essentia) with automatic runs and caching; analysis panel with confidence levels, alternatives, overrides, Camelot; region actions (crop, export region, send region to DAW — creates state now, DAW UI arrives in M5); tap tempo.

Exit criteria: AC-F5.*, AC-F6.*.

---

## 5. M3 — Capture

Tasks: extension (manifest template, SW, popup, content script), shared protocol, studio bridge, recorder worklet, capture-writer worker, monitoring, silence detection, Listen Mode ring buffer, Captures inbox actions, crash recovery, autoplay gesture flow (if S1 requires it), capture notice, unsupported-page errors, synthetic-stream test hook.

Exit criteria: AC-F1.*, AC-F2.*, AC-F4.1 (inbox). Manual QA on YouTube, SoundCloud, Bandcamp recorded in `06-STATUS.md`.

---

## 6. M4 — Sampler

Order inside the milestone (each step usable before the next):
1. Source view, manual slices, zero-crossing snap, slice editing.
2. Chop modes (transients via analysis worker onsets, equal, beat grid).
3. Pad grid, banks, keyboard mapping, assignment (auto + manual + drag), shuffle bank.
4. Voice engine: modes, poly/mono, choke, envelopes, reverse, classic pitch.
5. Pad editor; independent pitch/speed via variants cache (Signalsmith).
6. Pattern model + recorder (count-in, overdub, latency compensation), patterns list.
7. Quantize + swing (pure functions, unit tested), pattern playback via transport.
8. Hit lanes (select, delete, move).
9. Random-slice pads (seeded in patterns).
10. Offline pattern render (seamless loop), Send to DAW / Update in DAW (state + render; DAW view in M5).
11. Exports: slice, pad, bank ZIP, pattern WAV, pattern MIDI.

Exit criteria: AC-F10.2–F10.9 (F10.1 = GP-1 completes in M5).

---

## 7. M5 — DAW

Tasks: timeline (ruler, zoom, snap, playhead, loop region), tracks (CRUD, reorder, colours, mixer controls), clip rendering from peaks, clip operations (move, trim, split, duplicate, loop, fades, gain, reverse, copy/paste, multi-select), live scheduler with lookahead + loop wrap, effects chain UI + presets, master section, automation lanes, Send-to-DAW placement (including all stems), BPM-change behaviour, Match to project tempo, export (WAV/MP3, range options), resample.

Exit criteria: AC-F12.*, AC-F13.*, AC-F14.*, AC-F17.1, **GP-1 automated test green**, GP-1 manual run with real music recorded.

---

## 8. M6 — Stem separation

**M6a (backend, parallel):** FastAPI app, config, job queue, separation worker process with lazy model loading, progress, cancel by process restart, OOM retry, TTL cleanup, health with benchmark data, optional token, CORS; pytest suite (fast tests with a fake separator; one slow real-model test on a 5 s fixture, CPU allowed).

**M6b (studio):** ML client, backend status dot, Separate dialog, reuse-existing prompt, job stages, stems in library, stem preview mixer, per-stem actions, Send all stems to DAW, error handling.

Exit criteria: AC-F7.*.

---

## 9. M7 — Drum sequencer

Tasks: sequences list, step grid, built-in synthesised kit (Tone synths with tune/decay), hat choke, row sources (builtin / pad / asset region, including drag from library), mute/solo/level/pan, accent, swing, transport playback, render + Send/Update in DAW, WAV + MIDI export.

Exit criteria: AC-F11.*.

---

## 10. M8 — MIDI

Tasks: midi worker (Basic Pitch), Extract MIDI flow with warnings and advanced options, MIDI clips list, piano roll (grid, snap, zoom, keyboard audition, add/move/resize/delete/select/duplicate/transpose/velocity/quantize), instruments (bundled piano samples, synth), playback via transport, .mid export, render + Send/Update in DAW.

Exit criteria: AC-F8.*, AC-F9.*.

---

## 11. M9 — Hardening

Tasks: ZIP export/import + migrations framework (AC-F15.1, F15.3); storage warnings; empty states and first-run hints; keyboard-conflict audit; error message review; performance pass (16-track project, 10-min assets, memory budget); full manual QA checklist; update `05-DECISIONS.md` (limitations, measured numbers) and `06-STATUS.md`; README quick start verified on a fresh clone.

Exit criteria: project Definition of Done (`00-START-HERE.md`).

---

## 12. Risk register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Tab-capture handoff to studio fails or needs HTTPS (A-001) | Medium | High | S1 first; mkcert; offscreen fallback with owner approval |
| Autoplay blocks studio audio when opened in background (A-003) | Medium | Medium | One-click gesture flow (specified) |
| Memory blow-up with long assets + stems | Medium | High | Stream capture to disk, LRU decoded-buffer budget, peaks files, decode on demand |
| Playback/export mismatch | Medium | High | One graph builder for both; seeded reverb IR; parity tests from M1 |
| Demucs doesn't fit / too slow on 6 GB (A-004) | Low–Medium | Medium | S3 benchmark; segment tuning; OOM retry; CPU fallback |
| Essentia.js slow on 10-min files (A-007) | Medium | Low | Worker; downsampled/limited-window fallback |
| Time-stretch quality/perf (A-006) | Low | Medium | Pre-render offline; S7; fallback library with owner decision |
| Pattern timing feels off | Medium | High (defining feature) | Audio-clock timestamps, latency compensation + user offset, parity tests, manual feel check |
| DAW scope creep | Medium | Medium | Follow F12 exactly; anything extra goes to FUTURE |
| Licence violations | Low | High | Licence table + NOTICE file; no Essentia TF models |
