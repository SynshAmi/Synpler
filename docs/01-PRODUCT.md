# 01 — Product Requirements

Synpler is a Chrome extension plus a standalone web studio. A user hears something in a browser tab, captures it, opens it in the studio, analyses it, separates it into stems, chops it into a playable sampler, sequences beats, and arranges everything in a lightweight multitrack DAW.

It is a **music playground**, not a professional DAW. Every feature must be genuinely usable, but nothing should grow into pro-DAW depth (no plugin hosting, no mixing console, no complex sound design).

**Implementation priority if time gets tight** (owner's ranking; this is an *order*, not permission to drop anything):
1. Capture, import, Audio Lab and analysis — foundational
2. Sampler (the defining experience)
3. DAW
4. Stem separation
5. Drum sequencer
6. MIDI extraction + piano roll

---

## 1. Status labels

Every feature below has a **target label**. See `00-START-HERE.md` for definitions. Short version:

- **COMPLETE** — works end to end, all acceptance criteria (AC) pass, evidence recorded.
- **SIMPLIFIED** — works end to end with documented limits.
- **EXPERIMENTAL** — works end to end; output quality not guaranteed; UI warns.
- **FUTURE** — not built in v1.

A feature whose UI exists but does not perform its function counts as **not started**.

Some ACs depend on unverified assumptions (`A-xxx` in `05-DECISIONS.md`). Those are marked **[depends A-xxx]**. If the assumption fails, stop and follow the fallback in `03-IMPLEMENTATION-PLAN.md`; do not quietly lower the label.

---

## 2. Users and platform

- Users: hobbyists, beatmakers and curious listeners who want to play with sounds. Assume basic music vocabulary (BPM, bar, loop), not DAW expertise.
- Platform: **desktop Chromium browsers** (Chrome, Edge, Brave), latest stable. Minimum viewport 1280×720. Mobile, Firefox and Safari are not supported in v1.
- The **studio works without the extension**. File import is a complete entry point.
- The **ML backend is optional**. Everything except stem separation works with it offline.
- No accounts. All data stays on the user's machine (local-first).

---

## 3. Glossary

| Term | Meaning |
|---|---|
| Asset | An immutable audio file in the project library (capture, import, stem, render, etc.). |
| Captures inbox | Library filter showing newly captured assets not yet opened or kept. |
| Slice | A region (start/end seconds) of an asset, defined in the Sampler. |
| Pad | One of 64 sampler slots (4 banks × 16). A pad owns its own region copy plus playback parameters. |
| Sampler pattern | A recorded performance: timed pad hits over 1–8 bars. |
| Sequence | A 16-step drum-sequencer pattern. |
| MIDI clip | A set of notes, edited in the piano roll. |
| Render | Audio produced offline from a source (sampler pattern, sequence, MIDI clip, DAW range). |
| Source ref | A link from a render back to the editable pattern/sequence/clip that produced it. |
| Clip | A placement of an asset on a DAW track. |

---

## 4. Feature scope summary

| ID | Feature | Target label | Notes |
|---|---|---|---|
| F1 | Extension + tab capture (manual record) | COMPLETE for YouTube, SoundCloud, Bandcamp and generic non-DRM tabs **[depends A-001, A-002]**; EXPERIMENTAL for Spotify / Apple Music web | |
| F2 | Listen Mode (30 s rolling buffer) | COMPLETE **[depends A-001]** | |
| F3 | Local file import | COMPLETE | |
| F4 | Project library + Captures inbox | COMPLETE | |
| F5 | Audio Lab (waveform, playback, regions) | COMPLETE | |
| F6 | Analysis | Basic info + loudness COMPLETE; BPM and key SIMPLIFIED (estimates with confidence) | |
| F7 | Stem separation (local GPU backend) | COMPLETE **[depends A-004]**; hosted backend FUTURE | |
| F8 | MIDI extraction | From stems/single instrument: SIMPLIFIED; from full mix: EXPERIMENTAL | |
| F9 | Piano roll + MIDI playback + .mid export | COMPLETE | |
| F10 | Sampler | COMPLETE (hit editing and random pads SIMPLIFIED) | Defining feature |
| F11 | Drum sequencer | COMPLETE | |
| F12 | DAW (timeline, tracks, clips) | COMPLETE; automation SIMPLIFIED; Match to project tempo SIMPLIFIED | |
| F13 | Effects + master processing | COMPLETE | |
| F14 | Export (mix WAV/MP3, stems, MIDI, samples, patterns) | COMPLETE | |
| F15 | Projects, autosave, ZIP export/import | COMPLETE | |
| F16 | Project-wide undo/redo | COMPLETE | |
| F17 | Resample DAW range to library | COMPLETE | |

Out-of-scope and FUTURE items are listed in §9.

---

## 5. App shell and cross-cutting behaviour

### 5.1 Layout

- **Top bar** (always visible): project name (click to rename / open projects screen), global transport (play/pause, stop, position `bar.beat.sixteenth`), project BPM field (40–240, one decimal) with **Tap tempo**, metronome toggle, loop toggle, a **Jobs tray** (long-running tasks), and status dots for the **extension** (connected / not detected) and the **ML service** (online / offline).
- **Left sidebar**: project library (F4), collapsible.
- **Centre tabs**: `Lab` · `Sampler` · `Sequencer` · `MIDI` · `DAW`. Tab state (zoom, selection) persists while switching tabs within a session.
- **Visual direction**: dark groovebox look. Dark neutral background, one accent colour per module, large square pads that light up on trigger, clear monospace numerals for time/BPM. Not a skeuomorphic hardware clone.

### 5.2 Transport semantics

- One project-wide BPM, 4/4 time signature (fixed in v1).
- The transport plays **the active tab's context**: Lab → current asset/selection; Sampler → active sampler pattern (looped); Sequencer → active sequence (looped); MIDI → active MIDI clip (looped); DAW → arrangement.
- Switching tabs stops transport playback. Sampler pads remain playable at any time on the Sampler tab.
- Only one transport context plays at a time.

### 5.3 Keyboard

Keys use `KeyboardEvent.code` (physical position), so non-QWERTY layouts keep the same physical grid. Shortcuts are ignored while focus is in a text input, number field or contenteditable.

| Key | Action | Where |
|---|---|---|
| Space | Play / pause | Everywhere (prevent page scroll) |
| Escape | Stop all sounding pads and voices | Everywhere |
| Ctrl/Cmd+Z | Undo | Everywhere |
| Ctrl/Cmd+Shift+Z, Ctrl+Y | Redo | Everywhere |
| `1 2 3 4` / `Q W E R` / `A S D F` / `Z X C V` | Pads 1–4 / 5–8 / 9–12 / 13–16 of the current bank (visual grid matches keyboard rows top to bottom) | Sampler tab |
| `[` / `]` | Previous / next bank | Sampler tab |
| S | Split selected clip(s) at playhead | DAW |
| Ctrl/Cmd+D | Duplicate selection | DAW, MIDI, Sampler hit lanes |
| Ctrl/Cmd+C / V | Copy / paste clips at playhead on selected track | DAW |
| Delete / Backspace | Delete selection | DAW, MIDI, Sampler |

Pad keys ignore auto-repeat (`event.repeat === true`). No plain-letter shortcut may collide with a pad key on the Sampler tab. Ctrl/Alt/Cmd combinations reserved by the browser (Ctrl+W, Ctrl+T, Ctrl+R, F5, etc.) must never be intercepted. Configurable key mapping is FUTURE.

### 5.4 Long-running tasks and errors

Analysis, stem separation, MIDI transcription, renders, tempo matching, exports and ZIP import/export all run as **jobs**:

- Each job appears in the Jobs tray with a label, progress (determinate where possible, otherwise indeterminate with elapsed time), and a **Cancel** button.
- Failure shows a plain-language message plus an expandable technical detail, and a **Retry** button where retrying makes sense.
- The UI never freezes during a job (heavy work runs in Web Workers, offline audio contexts or the backend).
- Success shows a short toast with a direct action ("Open", "Send to Sampler", etc.).

### 5.5 Backend offline behaviour

- If the ML service is unreachable, stem separation controls are disabled with the message: *"Stem service offline. Start it locally (see README) to separate stems. Everything else still works."*
- Already-separated stems remain fully usable.
- No other feature calls the backend.

### 5.6 Performance targets (targets, not guarantees — see A-007, A-008)

- Pad trigger: sound starts at the next audio render quantum after the key/mouse event (no lookahead scheduling for live pad hits).
- 16-track DAW project with ~20 clips per track and effects on every track plays without audible dropouts on the owner's laptop.
- Heavy libraries (Essentia.js, Basic Pitch/TF.js, Signalsmith, MP3 encoder) are lazy-loaded on first use.

---

## 6. Core workflows

| ID | Workflow |
|---|---|
| W1 | Capture from tab: click extension → Record → Stop → capture lands in Captures inbox → Open now → Lab |
| W2 | Listen Mode: enable in extension → keep browsing → hear something → Save last 30 s → inbox |
| W3 | Import: drag file(s) onto studio or use Import button → assets in library → Lab |
| W4 | Analyse: open asset in Lab → analysis runs automatically → read BPM/key/info → override if wrong |
| W5 | Stems: Lab → Separate stems → progress → stems in library → preview/download/send |
| W6 | Sampler (**golden path**, §7) |
| W7 | Beat: Sequencer → program steps (built-in kit and/or own slices) → Send to DAW |
| W8 | MIDI: stem → Extract MIDI → piano roll → edit/play → export .mid or Send to DAW |
| W9 | Arrange: DAW → arrange clips, effects, automation → export WAV/MP3 |
| W10 | Persist: work autosaves → reopen later → export/import ZIP |
| W11 | Resample: DAW loop range → Resample → new asset → Sampler |

---

## 7. Golden path GP-1 — the defining experience

The sampler workflow must work as one continuous experience:

**capture/import → slice → assign pads → perform → record loop → send to DAW → arrange → export**

GP-1 is complete only when every step below works in the real app, in one session, without workarounds. It is verified by an automated Playwright test (see `04-ENGINEERING.md` §5) **and** a manual run with real music.

| Step | Acceptance criteria |
|---|---|
| GP-1.1 Get audio | Import a file (automated: generated drum-loop fixture) or capture one from YouTube (manual). Asset appears in library; opening it shows the waveform in Lab within 2 s of decode completing; analysis starts automatically. |
| GP-1.2 Slice | In Sampler, load the asset; **Chop → Transients** creates slices at detected onsets; zero-crossing snap is on by default. On the drum-loop fixture, every generated hit has a slice boundary within ±10 ms. |
| GP-1.3 Assign | **Assign slices to pads** fills bank A from pad 1 in time order. Each pad shows its slice name and a mini waveform. |
| GP-1.4 Perform | Pressing `1`, `2`, `Q`… plays the matching pads immediately; pads light while sounding; a choke group (e.g. pads 3 and 4 in group 1) cuts the other pad. |
| GP-1.5 Record loop | Set pattern length 2 bars, arm record: metronome plays a one-bar count-in, then recording loops. Hits are stored with pad ID and time. Stop → playing the pattern reproduces the hits in the same order with timing equal to the recorded event times (after latency compensation) within ±3 ms in render. |
| GP-1.6 Quantize | Set quantize 1/16 and swing 60%: playback snaps hits to the swung grid; turning quantize off restores raw timing (non-destructive). |
| GP-1.7 Send to DAW | **Send to DAW** renders the pattern to an asset (seamless loop, §F10.9), creates a new track named after the pattern, places a clip at bar 1 of length exactly 2 bars. |
| GP-1.8 Arrange | Loop the clip to 8 bars; add the original asset (or a stem) on a second track; enable reverb on the pattern track; adjust master volume. Playback matches what is shown. |
| GP-1.9 Export | Export mix as WAV and MP3. WAV duration = 8 bars at project BPM + reverb tail (≤ 3 s, trimmed at −80 dBFS). Detected onsets in the export match the pattern's hit times at every loop repetition within ±10 ms. The reverb tail is present (energy after the last hit is above −60 dBFS for at least 200 ms). Peak ≤ −0.3 dBFS. |
| GP-1.10 Persist | Reload the page: project restores exactly (state deep-equal; all assets decode and play). Export project ZIP → delete project → import ZIP → state and audio are identical (asset bytes equal). |
| GP-1.11 Iterate | Edit the pattern (delete a hit) → **Update in DAW** → the DAW clip now plays the new render at the same position and length; undo restores the previous render reference. |

---

## 8. Feature specifications

### F1 — Extension and tab capture

**Target:** COMPLETE for YouTube, SoundCloud, Bandcamp and generic non-DRM tabs **[depends A-001, A-002]**. EXPERIMENTAL / best-effort for Spotify and Apple Music web players (outcome of spike S2 decides what the UI says).

**Behaviour**

1. The extension is Manifest V3, Chromium desktop, loaded unpacked in v1. It must remain publishable later (no remote code, minimal permissions: `tabCapture`, `activeTab`, `storage`, host permission for studio origin(s) only).
2. The user clicks the extension action on the tab they want to capture. The popup shows: target tab title, studio connection state, **Record** / **Stop**, **Listen Mode** toggle, **Save last 30 s** (only while listening), elapsed time, input level meter, warnings and errors, and **Open Studio**.
3. **Record**: if no studio tab is open, the extension opens one in the background (not focused) and waits for it to report ready (max 10 s, otherwise error `NO_STUDIO`). It then obtains a capture stream ID for the target tab, consumable by the studio tab, and tells the studio to start. The **studio** records the stream (see `02-ARCHITECTURE.md` §6).
4. While capturing, the target tab's audio keeps playing to the user (the studio monitors the stream to speakers). A visible "Capturing: <tab title>" badge appears in the studio top bar.
5. **Stop** finalises the recording as a lossless WAV asset in the **Captures inbox** of the currently open project (if no project is open, a new project "Untitled capture <date>" is created). The popup shows "Saved to Captures inbox".
6. Maximum capture length is **10 minutes**; at 10:00 the capture stops and saves automatically with a notice.
7. Capture ends and saves automatically if the target tab closes. It continues across navigations within the tab (Chrome behaviour) and while the user switches to other tabs.
8. Only one capture session (record or listen) exists at a time.
9. **Silent-capture detection**: after 3 s of capture, if the peak level has stayed below −60 dBFS, the popup and studio show: *"No audio detected. The tab may be paused or muted, or this site may block capture (DRM)."* The warning clears when audio appears. On save, a capture whose whole peak is below −60 dBFS gets a **Silent** badge in the inbox.
10. Capture metadata stored with the asset: page title, URL, capture start time, duration.
11. **Crash recovery**: if the studio tab closes or crashes mid-capture, on the next studio load the user is offered *"Recover unsaved capture (mm:ss)?"* → Recover (finalised as normal capture) or Discard.
12. Unsupported pages (chrome://, Chrome Web Store, other extensions' pages, PDF viewer) show a clear error in the popup.
13. If the studio needs a user gesture to start audio (autoplay policy, A-003), the extension focuses the studio tab and the studio shows a one-click **"Click to start capture"** banner; capture begins on click. This is acceptable v1 behaviour only if spike S1 shows it is needed.

**Acceptance criteria**
- AC-F1.1 Recording a playing YouTube, SoundCloud and Bandcamp tab for 30 s each produces assets of 30 s ± 0.5 s whose audio matches what was heard (manual listening check), at 48 kHz stereo 16-bit.
- AC-F1.2 The user hears the tab normally during capture (no silence, no doubled audio).
- AC-F1.3 A 10-minute capture completes, auto-stops at 10:00, and the studio tab's memory does not grow by more than ~50 MB during capture (audio streams to disk).
- AC-F1.4 Closing the target tab mid-capture saves what was captured.
- AC-F1.5 Capturing a paused tab triggers the silent warning within 4 s.
- AC-F1.6 Killing the studio tab mid-capture → reopen → recovery prompt → recovered asset plays and has the expected duration ± 1 s.
- AC-F1.7 Studio-side capture is covered by an automated test that injects a synthetic `MediaStream` (oscillator) through the same recorder path (the real extension click flow is manual QA).
- AC-F1.8 Spotify/Apple Music behaviour is documented from spike S2 in `05-DECISIONS.md` and reflected in the extension's help text.

### F2 — Listen Mode

**Target:** COMPLETE **[depends A-001]**.

1. Toggle in the popup. While on, the studio keeps the last **30 seconds** of the target tab's audio in a rolling in-memory buffer. A "Listening" badge shows in the popup and studio.
2. **Save last 30 s** writes the buffer contents (up to 30 s; less if listening started more recently) as a capture asset in the inbox. Listening continues afterwards.
3. Pressing **Record** while listening starts a normal recording from the same stream; listening continues.
4. Turning Listen Mode off releases the stream.
5. Silent detection (F1.9) applies.

**Acceptance criteria**
- AC-F2.1 After 2 minutes of listening, Save produces exactly the last 30 s ± 50 ms (verified with a synthetic stream containing time markers).
- AC-F2.2 Saving twice in a row produces two independent assets.
- AC-F2.3 Memory use stays flat during 30 minutes of listening.

### F3 — Local file import

**Target:** COMPLETE.

1. Drag-and-drop anywhere in the studio, or **Import** button; multiple files at once.
2. Accept any format Chrome's `decodeAudioData` can decode (at minimum WAV, MP3, FLAC, OGG/Opus, M4A/AAC). Max 10 minutes per file; longer files are rejected with a clear message (FUTURE: trimming on import).
3. The original file bytes are stored unchanged as the asset (no re-encoding). Decode failures show "Could not decode <file>: unsupported or corrupted".
4. Imported assets go to the library (not the inbox) and the first imported file opens in Lab.

**Acceptance criteria**
- AC-F3.1 Importing one file of each listed format succeeds and plays.
- AC-F3.2 A corrupted file shows the error and nothing is added.
- AC-F3.3 Import of a 10-minute WAV completes and the waveform is visible without freezing the UI (main thread never blocked > 200 ms).

### F4 — Project library and Captures inbox

**Target:** COMPLETE.

1. Sidebar sections: **Captures inbox** (new captures, "New" badge), **Audio** (captures kept, imports, crops), **Stems** (grouped under their source), **Renders** (pattern/sequence/MIDI renders, resamples, tempo-matched copies). Search by name.
2. Item shows name, duration, kind badge, analysis summary when available (BPM/key).
3. Actions per item: Play preview, Open in Lab, Send to Sampler (load as source), Send to DAW (new track at playhead), Rename, Download (original file), Delete.
4. Inbox actions: **Open now** (opens in Lab, removes from inbox), **Keep** (moves to Audio), **Discard** (deletes).
5. Drag from library onto a DAW track lane, a sampler pad, or a sequencer row.
6. Deleting an asset in use (clips, pads, rows, slices, renders' sources) shows where it is used and offers **Delete and remove references** (undoable) or Cancel.

**Acceptance criteria**
- AC-F4.1 Each action works on each asset kind where applicable.
- AC-F4.2 Deleting a used asset removes it and all references in one undoable step; undo restores everything.

### F5 — Audio Lab

**Target:** COMPLETE.

1. Waveform view (stereo shown as two lanes or summed, user toggle) with horizontal zoom (fit → sample-level ~ 1 px = 32 samples), scroll, playhead, click to seek.
2. Region selection by drag; region can be adjusted by its edges; **Loop selection** toggle loops playback in the region.
3. Optional overlays: detected beat grid, detected onsets.
4. Region actions: **Add as slice in Sampler**, **Crop to new asset** (copies audio into a new asset), **Export region as WAV**, **Send region to DAW**.
5. Asset actions: **Separate stems** (F7), **Extract MIDI** (F8), **Match to project tempo** (F12.8), **Set as Sampler source**.
6. Analysis panel (F6).

**Acceptance criteria**
- AC-F5.1 Playback starts within 100 ms of pressing play (asset already decoded); position display stays in sync with audio (drift < 10 ms over 5 minutes).
- AC-F5.2 Loop selection loops seamlessly (no gap > 5 ms at the loop point, verified offline).
- AC-F5.3 Crop/export region produces audio exactly matching the selected samples.

### F6 — Analysis

**Target:** Basic info + loudness COMPLETE; BPM and key SIMPLIFIED (they are estimates).

1. Runs automatically in a Web Worker when an asset is first opened (or right after import/capture); results cached on the asset. Re-run available.
2. Reported fields:
   - Duration, sample rate, channels, file size, format.
   - Sample peak (dBFS) and integrated loudness (LUFS, EBU R128).
   - **BPM** with a confidence level (Low / Medium / High) and quick alternatives ×0.5 and ×2. Low confidence shows the value prefixed with "~" and the text "low confidence".
   - **Key** (e.g. "A minor") with strength, displayed as "estimate". Also show Camelot code.
   - Beat positions and first downbeat estimate (used by beat-grid chopping and Match to tempo).
   - Onset positions (used by transient chopping).
3. User can **override** BPM (number field or Tap tempo) and key. Overrides are used everywhere instead of the estimate and are marked "set by you".
4. Never present BPM or key as exact. Copy must say "estimated".

**Acceptance criteria**
- AC-F6.1 On generated click tracks at 90, 120 and 140 BPM, detected BPM is within ±1 BPM (or a ×0.5/×2 alternative is within ±1 and offered).
- AC-F6.2 On a generated C-major chord progression, key = C major; on a generated A-minor progression, key = A minor.
- AC-F6.3 Analysis of a 10-minute file runs without blocking the UI; time is recorded in `05-DECISIONS.md` (A-007). If over 60 s, apply the fallback in A-007 and record it as a limitation.
- AC-F6.4 Overrides persist and are used by chopping and tempo matching.

### F7 — Stem separation

**Target:** COMPLETE with the local backend **[depends A-004]**. Hosted inference is FUTURE.

1. From Lab or the library: **Separate stems** opens a dialog: model **4 stems** (vocals, drums, bass, other — default) or **6 stems** (adds guitar, piano). Disabled with explanation if the backend is offline (§5.5). Max input 10 minutes.
2. If this asset was already separated with the same model, offer **Use existing stems** or **Separate again**.
3. Job stages shown in the Jobs tray: preparing → uploading (%) → queued (position) → separating (%) → downloading (%) → saving. Cancel works at every stage.
4. Results: stem assets named "<source> — Vocals", etc., grouped under the source in the library.
5. **Stem preview mixer** (in Lab when a source with stems is open): play all stems in sync with per-stem mute, solo and volume (non-destructive preview only).
6. Per stem: Play, Download WAV, Send to Sampler, Send to DAW, Extract MIDI. **Send all stems to DAW** creates one track per stem, aligned at the same start position.
7. Errors: backend out-of-memory → message suggesting a shorter clip or CPU mode; backend restarted mid-job → "Job was lost, retry"; network error → retry.

**Acceptance criteria**
- AC-F7.1 A 3–4 minute song separates into 4 stems on the owner's RTX 4050; each stem has the same duration as the source (±1 ms; stems come back at 44.1 kHz) and they are sample-aligned with each other (summing stems ≈ source; residual at least 15 dB below source energy).
- AC-F7.2 A 10-minute input separates without crashing on the configuration chosen in spike S3 **[depends A-004]**.
- AC-F7.3 Cancel during separation stops GPU work within 5 s and leaves no partial assets.
- AC-F7.4 With the backend stopped, the rest of the app passes its tests.
- AC-F7.5 Processing time, VRAM and RAM for the chosen configuration are recorded in `05-DECISIONS.md`. The UI shows a time estimate derived from those measurements, labelled "estimate".

### F8 — MIDI extraction

**Target:** from stems/single-instrument audio SIMPLIFIED; from full mixes EXPERIMENTAL.

1. **Extract MIDI** on any asset or Lab region. Runs Basic Pitch in a Web Worker (no backend).
2. If the input is not a stem (asset kind ≠ `stem`), show before running: *"Full-mix transcription is experimental and usually inaccurate. For better results, separate stems first and transcribe the bass, vocals or other stem."* with **Continue anyway** / **Separate stems first**. Drum stems show: *"Drum transcription isn't supported. Use the Sampler to chop drums instead."* (Continue allowed.)
3. Advanced options (collapsed): onset threshold, frame threshold, minimum note length, frequency range. Defaults = Basic Pitch defaults (record actual values in the decision log).
4. Output: a new MIDI clip in the MIDI tab, named "<asset> MIDI", notes converted from seconds to beats at the current project BPM, clip length rounded up to whole bars. Pitch bends are discarded (limitation).
5. The clip records its source asset and whether it is experimental (badge in UI).

**Acceptance criteria**
- AC-F8.1 A generated monophonic sine melody (known notes) transcribes to the same pitches with onsets within ±30 ms.
- AC-F8.2 A 3-minute stem transcribes without blocking the UI; time recorded (A-008).
- AC-F8.3 The full-mix warning appears for non-stem input.

### F9 — Piano roll, MIDI playback and export

**Target:** COMPLETE.

1. MIDI tab: list of MIDI clips (create empty, rename, duplicate, delete) and a piano roll for the active clip.
2. Piano roll: vertical keyboard (C0–C8, scrollable; clicking a key auditions it), grid in beats with snap (1/4, 1/8, 1/16, 1/32, off), zoom both axes, loop the clip during playback.
3. Edit: click to add a note (length = snap value), drag to move, drag right edge to resize, select by click/shift-click/marquee, Delete removes, Ctrl/Cmd+D duplicates, arrow keys transpose ±1 semitone (Shift = ±12), velocity slider for selected notes, **Quantize selection** (start, optionally end), clip length in bars (1–64).
4. Instruments: **Piano** (sampled grand piano, bundled) and **Synth** (simple polyphonic synth). Per-clip instrument and volume. Max 32 simultaneous voices.
5. **Export .mid** (Type 1, one track, project tempo).
6. **Send to DAW** renders the clip with its instrument to an asset (render, source ref = clip) on a new track; **Update in DAW** replaces renders of this clip already in the DAW (§F10.10 semantics).

**Acceptance criteria**
- AC-F9.1 Notes added in the editor play at the correct pitch and time with both instruments.
- AC-F9.2 Exported .mid re-imported into a reference parser (`@tonejs/midi` in tests) yields identical notes (pitch, start, duration within 1 tick, velocity).
- AC-F9.3 Render to DAW matches playback (parity test).

### F10 — Sampler (defining feature)

**Target:** COMPLETE. Hit-lane editing and random pads are SIMPLIFIED.

**F10.1 Source and slices**
- The Sampler has one active **source** asset at a time (load from library, Lab, or drag). Slices are stored per asset, so switching sources keeps each source's slices.
- Waveform with zoom/scroll; slices drawn as coloured regions with numbers.
- Manual slicing: drag a region → **Add slice**; drag slice edges to adjust; select + Delete removes.
- Slices may overlap (manual) or be contiguous (chop modes).

**F10.2 Chop modes** (each asks *Replace existing slices* or *Add*)
- **Transients**: from detected onsets; sensitivity slider (re-runs detection threshold); minimum slice length 50 ms; max 64 slices.
- **Equal divisions**: 2, 4, 8, 16 or 32 equal slices of the whole asset or current selection.
- **Beat grid**: one slice per 1/4 beat, 1 beat, 2 beats or 1 bar, using the asset's BPM and first-downbeat (estimate or override). Warn if BPM confidence is Low.

**F10.3 Zero-crossing snap and fades**
- **Snap to zero crossings** (on by default): every slice and pad start/end is moved to the nearest zero crossing of the mono sum within ±5 ms; if none, unchanged.
- Every pad voice applies attack and release envelopes (defaults 2 ms / 10 ms), so no playback ever starts or stops with a click, even with snap off.

**F10.4 Pads and banks**
- 4 banks (A–D) × 16 pads. Pad grid visually mirrors the keyboard rows (§5.3).
- **Assign slices to pads** fills pads in slice order from pad 1 of the current bank, continuing into following banks (max 64).
- Manual assignment: drag a slice onto a pad, or select pad + **Assign selected slice**.
- Each pad **owns a copy** of its region (asset, start, end). Later slice edits do not change the pad; the pad editor can adjust its own region.
- Pad name defaults to slice name/number; editable.
- **Shuffle bank**: randomly reassigns the regions among the current bank's assigned pads (undoable).

**F10.5 Pad parameters** (pad editor panel)
- Gain (−∞ to +6 dB), pan, attack (0–500 ms), release (0–2000 ms), reverse.
- **Mode**: *One-shot* (plays to end on press), *Gate* (plays while held, release envelope on key-up, stops at region end), *Loop* (latched: press starts looping the region, press again stops).
- **Poly** toggle (default off): off = retrigger cuts the previous voice of that pad (5 ms fade); on = overlapping voices.
- **Choke group** 0 (none) or 1–8: triggering a pad stops all other sounding voices in the same group (10 ms fade), across banks.
- **Pitch mode**:
  - *Classic* (default): one **Pitch** control (−24 to +24 semitones, ± 50 cents); speed follows pitch, like a classic sampler. Displayed speed is derived.
  - *Independent*: **Pitch** (semitones + cents) and **Speed** (0.25× to 4×) set separately, processed by a time-stretch library. Changing these parameters pre-renders the pad's audio in the background (debounced 300 ms); while rendering, the pad plays its previous render and shows a small spinner. Artefacts are possible at extreme settings (limitation, noted in the UI tooltip).
- **Random** (SIMPLIFIED): a pad can be set to *Random slice* from a chosen source; each live trigger plays a random slice of that source. In patterns, the choice is seeded by the event ID so playback and render are identical.
- **Audition** button and **Loop preview** toggle in the pad editor.

**F10.6 Performing**
- Mouse/touchpad press on pads and keyboard keys trigger pads. Velocity is fixed (1.0) in v1.
- Pads light while sounding. Escape stops all.

**F10.7 Pattern recording**
- Multiple sampler patterns per project (create, rename, duplicate, delete); one active.
- Length: 1, 2, 4 or 8 bars (default 2), 4/4, project BPM.
- **Record**: one-bar count-in with metronome, then the pattern loops and records continuously (overdub) until Stop. Each record session (arm → stop) is one undo step.
- Metronome on/off for recording and playback separately.
- Event data: pad ID, start (beats, raw, unquantised), duration (beats, for Gate/Loop modes; held time or until toggled off/pattern end).
- Timing uses the audio clock. Recorded time = hit time − (output latency + base latency) − user latency offset (setting, default 0 ms).
- Hits up to 100 ms before the first downbeat count as beat 0.
- **Quantize** (off, 1/4, 1/8, 1/16, 1/32) and **swing** (50–75%, applied to every second grid step) are non-destructive playback/render settings per pattern. Raw times are kept.
- **Clear pattern**.

**F10.8 Hit lanes** (SIMPLIFIED)
- Below the pad grid: one lane per pad used in the active pattern, blocks at each hit (with length for gate/loop hits), playhead.
- Click selects a hit; Delete removes it; drag moves it horizontally (snapped to the quantize grid if quantize is on). No adding hits by drawing in v1 (record them instead).

**F10.9 Rendering and sending**
- **Send to DAW** renders the pattern offline (pattern rendered twice in a row and the second pass kept, so tails from the end of the loop wrap into the start for a seamless loop) to a `render` asset with source ref → pattern. Creates a new DAW track named after the pattern and a clip at bar 1 (or at the playhead if the DAW has a playhead position > 0 and the user chose "at playhead") with length = pattern length.
- **F10.10 Update in DAW**: re-renders and replaces the asset of every DAW clip whose asset was a render of this pattern, keeping clip positions, lengths, loops and settings. One undo step. The previous render asset stays in the library until deleted.
- The source pattern stays editable in the Sampler.

**F10.11 Sampler export**
- Export slice as WAV (raw region); export pad as WAV (as heard: pitch, reverse, gain, envelopes applied); **Export bank** as a ZIP of pad WAVs; export pattern as WAV (render) and as MIDI (pad A1 = note 36, ascending through D16 = note 99).

**Acceptance criteria**
- AC-F10.1 All GP-1 steps pass.
- AC-F10.2 Each chop mode produces correct boundaries on generated fixtures (transients ±10 ms; equal divisions exact; beat grid exact relative to given BPM/downbeat).
- AC-F10.3 Zero-crossing snap moves boundaries to sign changes within ±5 ms; rendered pad audio has no step discontinuity at start/end (first/last sample magnitude below −60 dBFS after envelopes).
- AC-F10.4 One-shot, gate and loop behave as specified, live and in pattern renders.
- AC-F10.5 Choke groups and poly/mono behave as specified.
- AC-F10.6 Classic pitch +12 doubles playback rate (duration halves); Independent pitch +5 at speed 1.0 keeps duration within ±1% and shifts a 440 Hz sine to 587.3 Hz ±10 cents; speed 2.0 at pitch 0 halves duration and keeps pitch ±10 cents **[depends A-006]**.
- AC-F10.7 Pattern render equals live playback (parity test) and loops seamlessly.
- AC-F10.8 Changing quantize/swing after recording changes playback; turning quantize off restores raw timing exactly.
- AC-F10.9 Pressing 16 pads rapidly (10 hits/s for 10 s) causes no dropouts or stuck voices (manual QA + automated stuck-voice check: zero active voices 1 s after Escape).

### F11 — Drum sequencer

**Target:** COMPLETE.

1. Multiple sequences per project (create, rename, duplicate, delete); one active.
2. 16 steps (1/16 notes, one bar), project BPM, per-sequence swing (50–75%).
3. Default rows (synthesised built-in kit, no sample files): Kick, Snare, Clap, Closed hat, Open hat, Low tom, High tom, Rim. Closed hat chokes open hat.
4. Rows: add (max 16), remove, rename, reorder; mute, solo, level, pan; built-in voices also have **Tune** (±12 semitones) and **Decay** (0.25×–2×).
5. **Row source**: built-in voice, **a sampler pad** (plays through the pad's settings), or **an asset region** (drag from library or a slice). This is how users sequence their own slices.
6. Steps: click toggles on/off; Shift+click toggles accent. Off = silent, On = 0.75 gain, Accent = 1.0 gain.
7. Playback loops the sequence; current step highlighted.
8. **Send to DAW** / **Update in DAW** — same semantics as F10.9/F10.10 (seamless loop render, length 1 bar; DAW loop extends it).
9. Export sequence as WAV and as MIDI (General MIDI drum notes for built-in rows; notes 36+ for others).

**Acceptance criteria**
- AC-F11.1 Programmed steps play at exact 1/16 positions (swing applied to even steps); render onsets within ±2 ms of expected.
- AC-F11.2 A row using a sampler pad sounds identical to triggering that pad (same parameters).
- AC-F11.3 Render matches playback (parity, allowing for noise-based voices: compare envelopes/onsets, not samples).

### F12 — DAW

**Target:** COMPLETE. Automation SIMPLIFIED. Match to project tempo SIMPLIFIED.

**F12.1 Timeline**
- Ruler in bars and beats, horizontal zoom (1 bar to 256 bars visible), vertical track height (S/M/L), snap (bar, beat, 1/8, 1/16, off), click ruler to move playhead, drag on ruler to set a **loop region**, loop toggle.
- Project length is open-ended (up to 512 bars).

**F12.2 Transport**
- Play/pause, stop (first stop returns to the position playback started from; second stop returns to bar 1), metronome toggle.

**F12.3 Tracks** (audio tracks only)
- Add, rename, recolour, reorder (drag), delete (confirm if it has clips). Max 32 tracks.
- Per track: volume fader (dB), pan, mute, solo (additive), effects chain (F13), automation lanes (F12.7).

**F12.4 Clips**
- Created by drag from library, by "Send to DAW" actions, or paste.
- Each clip plays a region of an asset at its **native speed**. Clip header shows name; body shows waveform.
- **Move**: drag (snapped; across tracks).
- **Trim**: drag left/right edges (non-destructive; left trim moves start and source offset together).
- **Split**: at playhead (S) or with Alt+click at a position.
- **Duplicate**: Ctrl/Cmd+D places a copy immediately after.
- **Loop**: toggle on a clip, then drag its right edge beyond the source length; the region repeats back-to-back.
- **Clip settings**: gain (dB), fade in/out (drag handles; minimum 5 ms anti-click), reverse.
- Copy/paste, multi-select (shift-click / marquee), delete.
- Overlapping clips on the same track all play (no automatic crossfade) — documented limitation.

**F12.5 BPM changes**
- Clip positions are in beats; clips keep their audio speed. After a BPM change, positions move with the grid, durations in seconds stay the same (so lengths in beats change). Looped clips keep their length in beats.

**F12.6 Send-to-DAW placement**
- New track named after the source, clip at bar 1 by default (option: at playhead). **Send all stems** creates one track per stem, all starting at the same position.

**F12.7 Automation** (SIMPLIFIED)
- Per-track lanes for **volume**, **pan** and **filter cutoff** (cutoff only takes effect while the filter is enabled).
- Breakpoints: click to add, drag to move, Delete removes. Linear interpolation; value before the first point = first point's value, after the last = last point's value. Automation is applied in playback and export identically.
- No automation recording, no curves, no other parameters (FUTURE).

**F12.8 Match to project tempo** (SIMPLIFIED)
- Available on an asset (Lab) and on a clip (context menu).
- Requires a BPM for the asset (estimate or override); warns if confidence is Low; refuses ratios outside 0.5–2.0 with an explanation.
- Renders a time-stretched copy (pitch preserved) as a new asset named "<name> @ <bpm> BPM". From a clip, it also replaces the clip's asset and scales the clip's source offsets accordingly (one undo step).
- Quality artefacts possible; not a substitute for real warping (FUTURE).

**Acceptance criteria**
- AC-F12.1 Move, trim, split, duplicate, loop, fades, reverse, gain and delete produce the expected audio in playback **and** export (integration tests per operation).
- AC-F12.2 Starting playback in the middle of a clip plays from the correct offset; a loop region that cuts through clips loops seamlessly.
- AC-F12.3 Mute/solo combinations behave correctly (table-driven test).
- AC-F12.4 After a BPM change, clip beat positions are unchanged and audio speed is unchanged.
- AC-F12.5 Automation of volume/pan/cutoff follows breakpoints within ±1 dB / ±0.02 pan / ±5% cutoff in export, and matches playback (parity).
- AC-F12.6 Match to project tempo on a 100 BPM generated loop with project at 120 BPM gives a copy whose detected onsets are spaced for 120 BPM (±1%) and whose pitch is unchanged ±10 cents **[depends A-006]**.

### F13 — Effects and master processing

**Target:** COMPLETE.

1. Per-track chain in **fixed order**: **Filter** → **EQ** → **Delay** → **Reverb**. Each has an on/off switch.
   - Filter: type low-pass / high-pass / band-pass, cutoff 20 Hz–20 kHz (log), resonance (Q 0.1–20).
   - EQ: 3 bands — low, mid, high gain ±12 dB; low/high crossover frequencies adjustable.
   - Delay: time synced to BPM (1/4, 1/8, dotted 1/8, 1/16), feedback 0–90%, mix 0–100%.
   - Reverb: decay 0.2–10 s, pre-delay 0–100 ms, mix 0–100%. Deterministic impulse response (same settings → same sound live and in export).
2. **Presets** for the whole track chain (at least: *Lo-fi*, *Telephone*, *Underwater*, *Dub delay*, *Big room*, *Warm*). Applying a preset sets parameters; user can tweak afterwards.
3. **Master**: volume fader, always-on limiter (ceiling −1 dBFS) followed by a safety clipper at −0.3 dBFS, master peak meter with clip indicator.
4. Metronome and Lab/preview monitoring are not affected by track effects and never appear in exports.

**Acceptance criteria**
- AC-F13.1 Each effect measurably changes the output in both playback and export (e.g., low-pass at 500 Hz reduces energy above 2 kHz by ≥ 20 dB on white noise; delay produces an echo at the synced time ±2 ms; reverb produces a tail).
- AC-F13.2 Playback/export parity tests (see `04-ENGINEERING.md` §5.3) pass for: each effect alone, all effects together, automation, looped clips, master gain and limiter.
- AC-F13.3 Exported mixes never exceed −0.3 dBFS sample peak, even with +12 dB master gain on a loud source.

### F14 — Export

**Target:** COMPLETE.

1. **Mix export**: range = whole arrangement (bar 1 → end of last clip, plus tail up to 3 s trimmed at −80 dBFS) or loop region. Formats: WAV 16-bit (default) or 24-bit, 48 kHz; MP3 320 kbps (default) or 192 kbps CBR, 48 kHz. Runs as a job with progress and cancel. File name: `<project> - mix.wav|mp3`.
2. Stem downloads (F7), MIDI (F9, F10.11, F11.9), samples and patterns (F10.11), region export (F5).
3. All exports use the same render path as playback.

**Acceptance criteria**
- AC-F14.1 GP-1.9 passes.
- AC-F14.2 MP3 export decodes in Chrome and has duration equal to WAV duration ± 50 ms (encoder padding).

### F15 — Projects and persistence

**Target:** COMPLETE.

1. Projects screen: list (name, last modified, storage size), **New**, **Open**, **Rename**, **Delete** (confirm), **Export ZIP**, **Import ZIP**. The last open project reopens on load.
2. **Autosave**: project state saves automatically (debounced 1 s after a change, and when the tab is hidden or closing). There is no Save button; a status indicator shows "Saved" / "Saving…" / "Save failed" (with retry).
3. **Real audio is persisted**: every asset's bytes are written to browser storage **before** the asset is added to the project. No asset may depend on a temporary URL, in-memory buffer or file handle. Derived caches (waveform peaks, independent-pitch pad renders, reversed buffers) may be regenerated and are not required in storage.
4. Ask the browser for persistent storage on first project creation. Settings show storage used/available. Warn at 80% of quota; on a failed write, show an error and keep the in-memory state so the user can export a ZIP.
5. **ZIP export** contains `project.json` (with schema version) and every asset file. **ZIP import** validates the schema, migrates older versions, and creates a new project (new IDs; never overwrites).
6. Undo history is not persisted (resets on reload).

**Acceptance criteria**
- AC-F15.1 GP-1.10 passes.
- AC-F15.2 Kill the tab 2 s after an edit → reopen → edit present.
- AC-F15.3 A ZIP with an invalid or newer schema is rejected with a clear message.
- AC-F15.4 Orphaned asset files (not referenced by any project) are deleted on next startup; referenced files are never deleted.

### F16 — Undo / redo

**Target:** COMPLETE.

1. Covers every change to project data: library edits, slices, pads, patterns, sequences, MIDI notes, DAW tracks/clips/effects/automation, BPM, project name.
2. Not covered: transport position, zoom/scroll, selection, playback state, app settings, job progress.
3. Continuous gestures (dragging a fader or clip, drawing a marquee, recording a pattern pass session) are **one** step.
4. Jobs that create assets (stems, renders, resample, tempo match, crop) are one step each; undo removes the asset from the project (its file is kept until the next startup cleanup, so redo works).
5. History depth: 200 steps; memory cost must not scale with audio size (audio files are immutable and never copied by undo).
6. Undo/redo buttons in the top bar with tooltips naming the action ("Undo: Move clip").

**Acceptance criteria**
- AC-F16.1 For each covered operation type, do → undo → state deep-equals before; redo → deep-equals after (table-driven test).
- AC-F16.2 200 operations on a project with 1 GB of audio increase JS heap by < 50 MB.

### F17 — Resample

**Target:** COMPLETE.

1. In the DAW, with a loop region set: **Resample** renders the region through the master chain (or, option, only the selected tracks with their effects) to a new `resample` asset in the library.
2. The new asset can be sent to the Sampler immediately (toast action).

**Acceptance criteria**
- AC-F17.1 Resampled audio is identical (within float rounding) to exporting the same range as WAV.

---

## 9. Out of scope for v1 (FUTURE)

Cross-project sample library and tagging · hosted ML backend · better separation models (BS-RoFormer etc.) · configurable key mapping · Web MIDI controller input · velocity-sensitive pads · key-aware transpose · MIDI file import · per-track stem bounce · extra effects (bitcrusher, distortion, chorus) and reorderable chains · automation of other parameters, curves, recording · tempo automation and time signatures other than 4/4 · clip warping that follows tempo changes · microphone recording · Firefox/Safari/mobile · accounts, sync, collaboration · Chrome Web Store publication · trimming long files on import.

---

## 10. Legal and ethical constraints

- Capture only what Chrome's `tabCapture` API provides from a tab the user explicitly invoked the extension on. **No DRM circumvention**, no downloading media files from platforms, no scraping source URLs.
- Show a one-time notice in the studio: *"Only capture and use audio you have the right to use. Synpler is for personal experimentation."*
- Never commit copyrighted audio to the repository. Test fixtures are generated or CC0.
- Licence obligations (AGPL via Essentia.js, CC-BY for piano samples, LGPL MP3 encoder) are documented in `04-ENGINEERING.md` §9 and must be respected.
