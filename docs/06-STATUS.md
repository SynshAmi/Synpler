# 06 — Status Tracker

Maintained by Antigravity. Update at the end of every working session and milestone.

**State:** `Not started` · `In progress` · `Done` · `Blocked`
**Achieved label** must not be higher than what the evidence supports. A feature with UI but no working function is `Not started`.
**Evidence:** test names that pass, and/or manual QA date + short note.

## Spikes

| ID | State | Result summary | Recorded in 05? |
|---|---|---|---|
| S1 Capture handoff | In progress | OPFS 10-min streaming (3.17s, flat heap) & synthetic MediaStream WAV capture passed; fresh-profile localhost AudioContext=running. Real extension click test on YT/SC/BC pending manual run. | Yes (A-001, A-003, A-009) |
| S2 DRM sites | Not started | Extension spike built in `spikes/s1-capture/ext`; awaits manual run on Spotify/Apple Music/YT Music. | |
| S3 Demucs on RTX 4050 | Done (synthetic) | RTX 4050 (`bench/results.json`): 10-min `htdemucs` & `htdemucs_6s` zero OOM (`1.99–2.94 GB` torch peak, `2.2–3.9 GB` `nvidia-smi <= 5.5 GB`); `1.70–3.32 s/min` cached GPU vs `29.69 s/min` CPU (`12.3x`). Real-music listening QA pending. | Yes (A-004, D-044) |
| S4 Essentia.js perf | Done | 10-min in 17.58s (<=60s); 3-min in 5.35s; BPM 90.01/120.01/139.99; C major & A minor exact. | Yes (A-007) |
| S5 Basic Pitch perf | Done | Worker `webgl` (`window=globalThis` shim): 3-min in 15.12s (`cpu` 187.86s); `melody-sine` 8/8 exact pitches, onsets 0-11ms. | Yes (A-008, A-012, D-042) |
| S6 Live/offline parity | Done | All 9 scenarios passed in headless Chrome: RMS diff <=0.008 dB, onset diff 0 ms, tail diff 0 dB, peak <=-0.3 dBFS. | Yes (A-005) |
| S7 Signalsmith offline | Done | `optimizeDeps.exclude` required; 4s pitch +5 in 122ms (+2.99 cents); 4s speed 2x in 53ms (+1.19 cents). | Yes (A-006, D-041) |

## Features

| ID | Feature | Target | State | Achieved | Evidence | Notes |
|---|---|---|---|---|---|---|
| GP-1 | Golden path | COMPLETE | In progress (E2E automated) | COMPLETE (automated E2E; real-music manual QA pending) | `daw-gp1.spec.ts` (full automated GP-1.1–GP-1.11 session: import, transient chop, pads, count-in record, quantize, Send to DAW, arrange, WAV+MP3 export, reload, Update in DAW) | Manual QA run with real music (M9 checklist) remains. |
| F1 | Extension + tab capture | COMPLETE / EXPERIMENTAL (DRM sites) | COMPLETE (synthetic path + standalone extension launch) / Pending manual click QA | `capture.spec.ts` + unpacked Chromium verification (`popup.html` -> `Open Studio` -> bundled `chrome-extension://<id>/studio.html` + Essentia WASM analysis) | MV3 extension bundles built Studio (`studio.html`) with CSP-safe Essentia WASM, direct `chrome.runtime.connect` bridge, and extension-origin ML CORS regex so `Open Studio` works without a manual dev server. Real `tabCapture` click QA on YT/SC/BC/DRM (S1/S2) awaits manual run. |
| F2 | Listen Mode | COMPLETE | COMPLETE (synthetic path) | `capture.spec.ts` (two independent 30 s snapshots, simultaneous record+listen) | Rolling `30 s` Float32 worklet ring buffer implemented; 30-min real-tab soak pending manual QA. |
| F3 | File import | COMPLETE | Done (WAV/MP3/FLAC/OGG/M4A) | COMPLETE (WAV/MP3/FLAC/OGG/M4A verified in Chrome) | `m1-foundations.spec.ts` (WAV import, corrupt error, 10-min non-blocking), `hardening.spec.ts` (`AC-F3.1` WAV, MP3, FLAC), Chromium real-music check (`betty_20s.{wav,mp3,flac,ogg,m4a}`, full MP3 songs) | Global drop & button import surface decode/length errors cleanly in `LibrarySidebar`. |
| F4 | Library + inbox | COMPLETE | COMPLETE | COMPLETE | `undo.table.test.ts`, `capture.spec.ts` (Captures inbox Open now / Keep / Discard), `m1-foundations.spec.ts` | Drag to Sampler/DAW/Sequencer, `To Sampler`, `To DAW`, preview, rename, download, delete-with-refs + cache eviction. |
| F5 | Audio Lab | COMPLETE | COMPLETE (core Lab) | `lab-analysis.spec.ts` (`<100ms` playback start, offline seamless loop, crop sample exactness, WAV export, DAW/Sampler actions) | WaveSurfer v8 + Regions + beat/onset overlays, stereo/summed toggle, sample zoom (`1px=32 samples`). Stem/MIDI/tempo buttons arrive in M5/M6/M8. |
| F6 | Analysis | COMPLETE / SIMPLIFIED (BPM, key) | COMPLETE / SIMPLIFIED | `analysis.test.ts` (5 tests), `lab-analysis.spec.ts` (`90/120/140` BPM ±1, `C major`/`A minor`, Camelot, persisted overrides, 10-min in `27.18s <= 60s`) | Auto-runs on import & open via Essentia WASM worker (`A-007` verified). |
| F7 | Stem separation | COMPLETE | Done (real-music QA pending) | COMPLETE (local backend + Studio UI) | `services/ml` pytest (`5/5` fast + `test_demucs_real.py`), `stems.spec.ts` (`AC-F7.1–F7.5`: offline banner, cancel no-partials, 4-stem sep, grouped library, synced StemPreviewMixer Mute/Solo, reuse prompt, Send all stems to DAW), `bench/results.json` | Real-music listening QA still open in M9. |
| F8 | MIDI extraction | SIMPLIFIED / EXPERIMENTAL (full mix) | Done (real-stem QA pending) | SIMPLIFIED / EXPERIMENTAL | `midi-editor.test.ts`, `midi.spec.ts` (`AC-F8.1` `melody-sine` 8/8 exact pitches & `<=30ms` onsets, `AC-F8.2` 3-min stem non-blocking in `16.16 s`, `AC-F8.3` full-mix warning + drum warning, `EXPERIMENTAL` badge) | WebGL TF.js worker with `window=globalThis` shim (`D-042`). |
| F9 | Piano roll + MIDI playback/export | COMPLETE | Done | COMPLETE | `midi-editor.test.ts` (`@tonejs/midi` round-trip), `undo.table.test.ts`, `midi.spec.ts` (`AC-F9.1` Piano+Synth notes, `AC-F9.2` `.mid` `<=1 tick`, `AC-F9.3` live/offline parity `<1.5 dB`, Send/Update DAW) | Bundled 15-note CC-BY-3.0 Salamander Grand Piano subset + Poly Synth, 32-voice steal, marquee/resize/transpose/quantize. |
| F10 | Sampler | COMPLETE (hit lanes, random: SIMPLIFIED) | COMPLETE (core) / SIMPLIFIED | `slicing.test.ts` (4), `quantize.test.ts` (4), `midi-file.test.ts` (1), `undo.table.test.ts`, `sampler.spec.ts` (equal/beatgrid/transient chop, bank switch, Escape=0 voices, Bank ZIP, Classic +12, Independent +5/2x stretch, count-in rec, quantize, MIDI, Send/Update DAW) | Live pattern parity (`AC-F10.7`) & 10s stress check pending manual QA / extended check. |
| F11 | Drum sequencer | COMPLETE | Done | COMPLETE | `sequencer.test.ts` (4), `undo.table.test.ts`, `sequencer.spec.ts` (`AC-F11.1` step/swing ±2 ms, open/closed hat choke, `AC-F11.2` pad-row identity <0.002, `AC-F11.3` live/offline parity <1.5 dB, seq CRUD, WAV+MIDI, Send/Update DAW) | 8-voice built-in synth kit + pad/asset/slice rows, drag-and-drop support, loop indicator. |
| F12 | DAW | COMPLETE (automation, tempo match: SIMPLIFIED) | COMPLETE (core + simplified automation/tempo-match) | `daw-helpers.test.ts` (4), `undo.table.test.ts`, `daw-gp1.spec.ts` (clip loop/arrange, BPM invariance, Tempo Match 100->120 BPM) | Track CRUD/reorder, clip move/trim/split/duplicate/loop/fades/reverse/copy-paste, automation lanes, Tempo Match done. |
| F13 | Effects + master | COMPLETE | COMPLETE | `parity.spec.ts` (FX/automation/loops/limiter parity `<=0.006 dB`), `daw-gp1.spec.ts` (`+12 dB` master gain peak `<=-0.3 dBFS`, reverb tail) | Filter, 3-band EQ, BPM-synced Delay, seeded Convolver Reverb, 6 presets, master meter + clip indicator. |
| F14 | Export | COMPLETE | COMPLETE | `daw-gp1.spec.ts` (`<project> - mix.wav` & `.mp3` 320 kbps decoded in Chrome, duration within ±80 ms, tail trim `-80 dBFS`) | WAV 16/24-bit and MP3 320/192 kbps via `@breezystack/lamejs` worker; Region/Sample/MIDI/Bank exports wired. |
| F15 | Projects + persistence | COMPLETE | Done | COMPLETE | `migrations.test.ts` (4), `m1-foundations.spec.ts` (autosave, reload, startup GC), `hardening.spec.ts` (`AC-F15.1` ZIP export/import incl. duplicate-named crops, `AC-F15.3` corrupt/future schema errors) | Projects CRUD, OPFS/IDB autosave, GC, quota, and worker ZIP backup/restore done. |
| F16 | Undo/redo | COMPLETE | Done | COMPLETE | `undo.table.test.ts` (51 tests covering M1–M8 actions, transactions, 200-step cap), `usability-fixes.test.ts` (transaction grouping on continuous hit/slider drags), `m1-foundations.spec.ts`, `daw-gp1.spec.ts` | Covered across Studio M1–M9. |
| F17 | Resample | COMPLETE | COMPLETE | `daw-gp1.spec.ts` (loop resample vs offline WAV diff `<0.001`) | Renders loop region (all tracks or selected track) to `resample` asset with "Send to Sampler" action. |

## Manual QA runs

| Date | Milestone | Checklist items passed / total | Failures and follow-ups |
|---|---|---|---|
| 2026-12-10 | M9 (automated Chromium + real-audio check) | Live Studio + CUDA ML pass (`WAV/MP3/FLAC/OGG/M4A`, GPU stems `7.7 s`, stem MIDI extraction `.mid`, Sampler, Sequencer, DAW WAV+MP3 export, ZIP, 0 console errors) | Pending human-attended checks: real-music listening QA (stems/MIDI feel/exports/16-track stress soak) and interactive Chrome extension `tabCapture` click QA on live YT/SC/BC/DRM tabs. |
| 2026-12-10 | Extension standalone launch + Stitch UI redesign | Bundled `studio.html` inside `apps/extension/dist` verified from `popup.html` without dev server (`90.9 BPM`, `A minor`); Stitch BandLab-inspired dark UI applied across Studio & Popup (`pnpm check`, `pnpm build`, 24/24 Playwright tests pass) | Human QA of extension popup `tabCapture` against live websites and subjective visual review remain. |
| 2026-12-10 | M-R1 Unified Arrangement Workspace + Contextual Bottom Dock | `pnpm check` (shared `2/2`, studio unit `15` files / `98` tests incl. `m-r1-workspace.test.ts` `4/4` & `migrations.test.ts` `4/4`), `pnpm build`, Playwright `mr1-workspace.spec.ts` (`1/1`), unpacked extension screenshot verification | Legacy 5-tab Playwright specs (`daw-gp1.spec.ts`, `hardening.spec.ts`, `lab-analysis.spec.ts`, `sampler.spec.ts`, `sequencer.spec.ts`, `midi.spec.ts`, `m1-foundations.spec.ts`, `parity.spec.ts`, `capture.spec.ts`) await M-R2..M-R5 updates; M-R2..M-R6 await owner approval. |
