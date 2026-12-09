# 02 — Architecture

## 1. Overview

Three deployable parts, one repository:

```
┌──────────────────────────── Chrome (desktop) ─────────────────────────────┐
│                                                                            │
│  Target tab (YouTube, …)                                                   │
│        ▲  tabCapture stream (consumerTabId = studio tab)                   │
│        │                                                                   │
│  Extension (MV3)                                                           │
│    popup ── service worker ── content script (studio origin only)          │
│                                     │ window.postMessage                   │
│  Studio tab (React SPA)  ◄──────────┘                                      │
│    UI (React) ── store (Zustand+Immer) ── audio engine (Tone.js/Web Audio) │
│    Workers: analysis (Essentia.js) · MIDI (Basic Pitch) · codec · zip ·     │
│             capture writer                                                 │
│    Storage: OPFS (audio files) · IndexedDB (project JSON)                  │
└──────────────────────┬─────────────────────────────────────────────────────┘
                       │ HTTP, optional (default http://127.0.0.1:8765)
             ML service (FastAPI + Demucs, CUDA)  — stem separation only
```

| Part | Responsibility | Must not |
|---|---|---|
| **Studio** (`apps/studio`) | All UI, audio playback/rendering, analysis, MIDI transcription, persistence, export, **recording of captured streams** | Depend on the backend for anything but stems |
| **Extension** (`apps/extension`) | Start/stop capture on the tab the user invoked it on; open/find the studio tab; hand the stream ID to the studio; show capture status | Store or process audio; inject into any page other than the studio origin |
| **ML service** (`services/ml`) | Stem separation jobs | Keep user data beyond job lifetime; be required for other features |
| **Shared** (`packages/shared`) | TypeScript types for the extension↔studio protocol | Contain runtime logic beyond tiny type guards |

No other services. No database server. No microservices.

---

## 2. Technology choices

| Area | Choice | Why | Rejected alternatives |
|---|---|---|---|
| Studio framework | React 18 + TypeScript (strict) + Vite | Owner's choice; mature; fast dev server | Next.js (SSR not needed) |
| State | Zustand + Immer (with patches) | Minimal boilerplate; Immer patches give cheap, precise undo/redo | Redux Toolkit (heavier), MobX |
| Audio engine | Tone.js on a single Web Audio context (48 kHz) | Transport/scheduling, effects, `Tone.Offline` for export with the **same graph code** | Raw Web Audio only (rebuilds transport), howler (not a DAW engine) |
| Waveform (Lab, Sampler) | wavesurfer.js v7 + Regions plugin, fed precomputed peaks | Proven zoom/regions UI | Building from scratch for these views |
| Waveform (DAW clips, hit lanes, piano roll) | Custom `<canvas>` rendering from stored peaks | wavesurfer is single-track; DAW needs many small views | Many wavesurfer instances (too heavy) |
| Analysis | Essentia.js (WASM) in a worker | Best in-browser BPM/key/onset/loudness quality | Permissive JS beat detectors (weaker, no key) |
| MIDI transcription | `@spotify/basic-pitch` (TF.js) in a worker | Runs locally; small model; Apache-2.0 | Backend transcription (unnecessary dependency) |
| Pitch/time | `signalsmith-stretch` (WASM/AudioWorklet), used **offline** | MIT, good quality, independent pitch & rate | SoundTouch (LGPL, lower quality), Rubber Band (GPL) |
| MIDI files | `@tonejs/midi` | Read/write .mid; MIT | — |
| MP3 encoding | lamejs (maintained fork, pinned) in a worker | Pure JS, works offline | Server-side encoding |
| ZIP | fflate (streaming) in a worker | Fast, small, streams large files | JSZip (slower, memory-heavy) |
| Storage | OPFS for audio bytes; IndexedDB (`idb`) for project JSON | OPFS handles large binary files efficiently; IDB for structured state | Storing audio blobs in IDB (slower, quota-heavy) |
| Validation | zod | Validate imported ZIPs and backend responses | — |
| Worker RPC | Comlink | Tiny, typed worker calls | Hand-rolled postMessage protocols |
| UI primitives | Radix UI primitives (dialog, menu, tooltip, slider) + CSS Modules + CSS variables | Accessible primitives, no heavy component framework | MUI/Chakra (heavy), Tailwind (owner may choose later; not needed) |
| Extension build | Vite (multi-entry) + manifest generated from template at build time | Same toolchain as studio | CRXJS plugin (extra moving part) |
| Backend | Python 3.11, FastAPI, Uvicorn, Demucs (htdemucs / htdemucs_6s), PyTorch CUDA, soundfile | Owner's choice; Demucs is MIT, well understood, fits 6 GB on paper (verify, A-004) | BS-RoFormer (scattered checkpoints; FUTURE), python-audio-separator (pulls large UVR stack) |
| Tests | Vitest (unit), Playwright (Chromium integration/E2E, extension manual flows), pytest (backend) | Audio integration tests must run in real Chromium | jsdom for audio (no Web Audio) |

Rule: **no `SharedArrayBuffer`** (keeps static hosting free of COOP/COEP header requirements). If a library needs it, log a decision first.

---

## 3. Repository layout

```
synpler/
├─ apps/
│  ├─ studio/
│  │  ├─ public/instruments/piano/      # bundled piano samples (CC-BY, attributed)
│  │  ├─ src/
│  │  │  ├─ app/              # shell: layout, tabs, top bar, jobs tray, projects screen, settings
│  │  │  ├─ features/
│  │  │  │  ├─ library/
│  │  │  │  ├─ lab/
│  │  │  │  ├─ sampler/
│  │  │  │  ├─ sequencer/
│  │  │  │  ├─ midi/
│  │  │  │  ├─ daw/
│  │  │  │  ├─ stems/
│  │  │  │  ├─ capture/       # extension bridge UI, inbox, recovery prompt
│  │  │  │  └─ export/
│  │  │  ├─ state/            # store, slices, actions, undo, schema, migrations
│  │  │  ├─ audio/
│  │  │  │  ├─ engine/        # context, transport, graph builder, scheduler, voices, renderer
│  │  │  │  ├─ dsp/           # pure functions: zero-crossing, fades, peaks, reverse, wav codec, swing/quantize math
│  │  │  │  └─ instruments/   # built-in drum voices, piano, synth
│  │  │  ├─ capture/          # recorder worklet, ring buffer, silence detector, protocol client
│  │  │  ├─ storage/          # OPFS asset store, IDB project store, autosave, GC, zip
│  │  │  ├─ workers/          # analysis, midi, codec, zip, capture-writer (+ Comlink wrappers)
│  │  │  ├─ ml/               # backend client
│  │  │  ├─ jobs/             # job registry
│  │  │  └─ ui/               # shared controls: knob, fader, meter, waveform canvas, pad
│  │  └─ tests/               # Playwright integration/E2E + fixture generator
│  └─ extension/
│     ├─ src/ (background.ts, popup/, content.ts)
│     └─ manifest.template.json
├─ packages/shared/src/protocol.ts
├─ services/ml/
│  ├─ synpler_ml/ (main.py, config.py, jobs.py, worker.py, separation.py, audio_io.py)
│  ├─ tests/
│  ├─ bench/ (benchmark script for spike S3)
│  └─ pyproject.toml
├─ docs/
└─ package.json (pnpm workspaces)
```

### Studio dependency rules

- `audio/`, `storage/`, `capture/`, `workers/`, `ml/` contain **no React**.
- `features/*` may import from `state/`, `audio/`, `storage/`, `ui/`, `jobs/`, `ml/`; features do not import each other except through `state/` actions (e.g. "send to DAW" is a state action + an engine render call, not a sampler→daw import).
- React components never create or connect `AudioNode`s directly; they call engine functions.
- Project state is plain, serialisable data (no class instances, no AudioBuffers, no Blobs).

---

## 4. Data model

All IDs are `nanoid()` strings. Times: **timeline positions are in beats** (quarter notes, 4 per bar); positions inside audio files are in **seconds**.

```ts
// state/schema.ts
export const SCHEMA_VERSION = 1;

export interface Project {
  schemaVersion: 1;
  id: string;
  name: string;
  createdAt: string;            // ISO
  updatedAt: string;
  bpm: number;                  // 40–240
  assets: Record<string, Asset>;
  sampler: SamplerState;
  sequencer: SequencerState;
  midi: MidiState;
  daw: DawState;
}

export type AssetKind =
  | 'capture' | 'import' | 'crop' | 'stem'
  | 'render' | 'resample' | 'tempo-match';

export interface Asset {
  id: string;
  name: string;
  kind: AssetKind;
  file: { name: string; mime: string; bytes: number }; // OPFS path derived from ids
  durationSec: number;
  sampleRate: number;
  channels: 1 | 2;
  inbox: boolean;
  createdAt: string;
  origin?: {
    parentAssetId?: string;                // stems, crops, tempo-match
    stemType?: 'vocals' | 'drums' | 'bass' | 'other' | 'guitar' | 'piano';
    stemModel?: 'htdemucs' | 'htdemucs_6s';
    sourceRef?: SourceRef;                 // renders
    capture?: { title: string; url: string; startedAt: string; silent: boolean };
    tempoMatch?: { fromBpm: number; toBpm: number };
    region?: { startSec: number; endSec: number }; // crops
  };
  analysis?: Analysis;
  overrides?: { bpm?: number; key?: string; scale?: 'major' | 'minor' };
}

export type SourceRef =
  | { kind: 'samplerPattern'; id: string }
  | { kind: 'sequence'; id: string }
  | { kind: 'midiClip'; id: string };

export interface Analysis {
  status: 'pending' | 'done' | 'failed';
  error?: string;
  peakDb?: number;
  loudnessLufs?: number;
  bpm?: number;
  bpmConfidence?: number;          // raw value from Essentia
  bpmConfidenceLevel?: 'low' | 'medium' | 'high';
  beatsSec?: number[];
  firstDownbeatSec?: number;
  key?: string;                    // 'A'
  scale?: 'major' | 'minor';
  keyStrength?: number;            // 0–1
  onsetsSec?: number[];
  analyzerVersion: string;
}

// ---------- Sampler ----------
export type PadId = `${'A' | 'B' | 'C' | 'D'}${1|2|3|4|5|6|7|8|9|10|11|12|13|14|15|16}`;

export interface Slice { id: string; assetId: string; startSec: number; endSec: number; name?: string }

export interface Pad {
  id: PadId;
  name?: string;
  region?: { assetId: string; startSec: number; endSec: number };
  random?: { assetId: string };                 // Random slice mode (uses that asset's slices)
  gainDb: number; pan: number;                  // pan −1..1
  attackMs: number; releaseMs: number;
  reverse: boolean;
  mode: 'oneshot' | 'gate' | 'loop';
  poly: boolean;
  chokeGroup: number;                           // 0 = none, 1–8
  pitchMode: 'classic' | 'independent';
  semitones: number; cents: number;             // classic & independent
  speed: number;                                // independent only, 0.25–4
}

export interface PadEvent { id: string; padId: PadId; startBeat: number; durationBeats?: number }

export interface SamplerPattern {
  id: string; name: string;
  lengthBars: 1 | 2 | 4 | 8;
  events: PadEvent[];                            // raw (unquantised) times
  quantize: 'off' | '1/4' | '1/8' | '1/16' | '1/32';
  swing: number;                                 // 50–75
}

export interface SamplerState {
  sourceAssetId?: string;
  slicesByAsset: Record<string, Slice[]>;
  pads: Record<PadId, Pad>;                      // all 64 always present
  patterns: Record<string, SamplerPattern>;
  activePatternId?: string;
  snapToZero: boolean;
}

// ---------- Sequencer ----------
export type BuiltinVoice = 'kick' | 'snare' | 'clap' | 'hatClosed' | 'hatOpen' | 'tomLow' | 'tomHigh' | 'rim';
export type RowSource =
  | { kind: 'builtin'; voice: BuiltinVoice; tune: number; decay: number }
  | { kind: 'pad'; padId: PadId }
  | { kind: 'asset'; assetId: string; startSec: number; endSec: number };

export interface SeqRow {
  id: string; name: string; source: RowSource;
  steps: (0 | 1 | 2)[];                          // length 16; 0 off, 1 on, 2 accent
  gainDb: number; pan: number; mute: boolean; solo: boolean;
}
export interface Sequence { id: string; name: string; swing: number; rows: SeqRow[] }
export interface SequencerState { sequences: Record<string, Sequence>; activeSequenceId?: string }

// ---------- MIDI ----------
export interface Note { id: string; pitch: number; startBeat: number; durationBeats: number; velocity: number } // velocity 0–1
export interface MidiClip {
  id: string; name: string;
  lengthBars: number;                            // 1–64
  instrument: 'piano' | 'synth';
  gainDb: number;
  notes: Note[];
  sourceAssetId?: string;
  experimental: boolean;
  transcription?: { onsetThreshold: number; frameThreshold: number; minNoteMs: number; minHz?: number; maxHz?: number };
}
export interface MidiState { clips: Record<string, MidiClip>; activeClipId?: string }

// ---------- DAW ----------
export interface FxChain {
  filter: { enabled: boolean; type: 'lowpass' | 'highpass' | 'bandpass'; freq: number; q: number };
  eq:     { enabled: boolean; lowDb: number; midDb: number; highDb: number; lowFreq: number; highFreq: number };
  delay:  { enabled: boolean; time: '1/4' | '1/8' | '1/8d' | '1/16'; feedback: number; mix: number };
  reverb: { enabled: boolean; decaySec: number; preDelaySec: number; mix: number };
}
export interface AutomationLane { param: 'gain' | 'pan' | 'filterFreq'; points: { beat: number; value: number }[] }
export interface Track {
  id: string; name: string; color: string;
  gainDb: number; pan: number; mute: boolean; solo: boolean;
  fx: FxChain;
  automation: AutomationLane[];
}
export interface Clip {
  id: string; trackId: string; assetId: string;
  startBeat: number;                 // timeline position
  sourceStartSec: number;            // region of the asset (trim)
  sourceEndSec: number;
  loop: boolean;
  loopLengthBeats?: number;          // total clip length on timeline when loop = true
  gainDb: number;
  fadeInSec: number;                 // ≥ 0.005
  fadeOutSec: number;                // ≥ 0.005
  reverse: boolean;
}
export interface DawState {
  trackOrder: string[];
  tracks: Record<string, Track>;
  clips: Record<string, Clip>;
  loopRegion: { enabled: boolean; startBeat: number; endBeat: number };
  masterGainDb: number;
}
```

Derived rules:
- Non-looping clip length in beats = `(sourceEndSec − sourceStartSec) × bpm / 60`.
- Looping clip length in beats = `loopLengthBeats`; the region repeats back-to-back at native speed and is cut at the end.
- Reverse plays the region reversed (the engine caches a reversed `AudioBuffer` per asset).

**App settings** (not part of a project; stored in `localStorage`): ML base URL override, latency offset (ms), decoded-audio memory budget (MB), metronome volume, waveform stereo/summed, "capture notice seen".

**Not persisted**: undo history, jobs, transport position, selection, zoom, decoded buffers, peaks cache in memory.

---

## 5. Storage

### 5.1 Layout

- IndexedDB database `synpler`, stores: `projects` (key = project id, value = `Project`), `meta` (last opened project id, etc.).
- OPFS:
  ```
  /projects/<projectId>/assets/<assetId>.<ext>   # immutable audio bytes
  /projects/<projectId>/peaks/<assetId>.bin      # derived; regenerated if missing
  /capture-tmp/<sessionId>.pcm + .json            # in-progress capture (crash recovery)
  ```

### 5.2 Write ordering (asset safety)

1. Write the asset file to OPFS and close it.
2. Only then dispatch the state action that adds the `Asset` record.
3. Autosave persists the project JSON (debounced 1 s; flush on `visibilitychange` → hidden and `pagehide`).

### 5.3 Garbage collection

At startup (history is empty then): for each project, delete asset/peak files not referenced in that project's `assets`; delete project folders with no IDB record; leave `/capture-tmp` alone (recovery prompt handles it). Never delete a file referenced by state.

### 5.4 Quota

`navigator.storage.persist()` on first project creation; `navigator.storage.estimate()` for the settings display and the 80% warning.

### 5.5 ZIP format

```
project.json            # Project (schemaVersion), validated with zod on import
assets/<assetId>.<ext>
app.json                # { app: "synpler", appVersion, exportedAt }
```
Audio entries stored (no compression); JSON deflated. Import assigns new project and asset IDs (rewriting all references) and runs migrations for older schema versions.

---

## 6. Capture design

### 6.1 Sequence (manual record)

```
User clicks extension on target tab T (grants activeTab on T)
popup → SW: START {mode:'record', tabId:T}
SW: find studio tab S (tabs.query by studio origin) or create it (active:false)
SW ⇄ content script in S ⇄ studio: wait for READY (≤ 10 s)
SW: streamId = chrome.tabCapture.getMediaStreamId({targetTabId:T, consumerTabId:S})
SW → studio: CAPTURE_START {streamId, mode, source}
studio: getUserMedia({audio:{mandatory:{chromeMediaSource:'tab', chromeMediaSourceId:streamId}}})
studio: MediaStreamSource → (a) monitor gain → destination   (keeps tab audible)
                          → (b) recorder AudioWorklet → capture-writer worker → OPFS /capture-tmp
                          → (c) level/silence meter
studio → SW: CAPTURE_STARTED, then STATUS every 250 ms (keeps SW alive, feeds popup)
...
popup → SW: STOP → studio: CAPTURE_STOP
studio: finalise WAV (header + PCM16) → move to project assets → add Asset{kind:'capture', inbox:true}
studio → SW: CAPTURE_SAVED {assetId, durationSec, silent}
```

- Stream IDs expire within seconds: the SW requests the ID only **after** READY.
- The recorder worklet converts Float32 → interleaved Int16 and posts ~100 ms chunks; the capture-writer worker appends them to OPFS using a `FileSystemSyncAccessHandle`. Memory stays flat.
- Every 1 s the writer updates `/capture-tmp/<id>.json` (frames written, source info) for crash recovery.
- **Listen Mode**: same stream; the worklet also maintains a 30 s Float32 stereo ring buffer (~11.5 MB at 48 kHz). `LISTEN_SAVE` copies the ring buffer to a new asset. Recording and listening can run on the same stream at once.
- **Autoplay (A-003)**: if the studio's `AudioContext` is `suspended` when `CAPTURE_START` arrives, the studio replies `CAPTURE_ERROR {code:'NEEDS_GESTURE'}`; the SW focuses the studio tab; the studio shows "Click to start capture"; on click it resumes the context, then asks the SW for a fresh stream ID (`REQUEST_STREAM`).
- **Fallback if A-001 fails** (studio cannot consume the stream): the extension records in an offscreen document and transfers PCM16 to the studio in base64 chunks over the content-script port. This is an architecture change → stop and get owner approval first.

### 6.2 Protocol (`packages/shared/src/protocol.ts`)

Transport: studio page ⇄ `window.postMessage` ⇄ content script ⇄ `chrome.runtime.Port` ⇄ service worker. Envelope:

```ts
interface Envelope<T extends string, P> {
  ns: 'synpler'; v: 1;
  from: 'studio' | 'ext';
  type: T; id?: string;        // id for request/response correlation
  payload: P;
}
```

| Direction | Type | Payload |
|---|---|---|
| ext→studio | `EXT_PRESENT` | `{ extVersion }` (content script on load) |
| studio→ext | `READY` | `{ appVersion, projectOpen: boolean }` |
| ext→studio | `CAPTURE_START` | `{ streamId, mode: 'record' \| 'listen', source: { tabId, title, url } }` |
| studio→ext | `CAPTURE_STARTED` | `{ mode }` |
| ext→studio | `RECORD_START` | `{}` (start recording while already listening) |
| ext→studio | `CAPTURE_STOP` | `{}` |
| ext→studio | `LISTEN_SAVE` | `{}` |
| ext→studio | `LISTEN_STOP` | `{}` |
| studio→ext | `CAPTURE_SAVED` | `{ assetId, durationSec, silent }` |
| studio→ext | `STATUS` | `{ state: 'idle' \| 'recording' \| 'listening' \| 'recording+listening', elapsedSec, levelDb, silentWarning }` |
| studio→ext | `REQUEST_STREAM` | `{ mode }` |
| studio→ext | `CAPTURE_ERROR` | `{ code, message }` |

Error codes: `NO_STUDIO`, `NEEDS_GESTURE`, `STREAM_FAILED`, `ALREADY_CAPTURING`, `TAB_CLOSED`, `MAX_DURATION`, `UNSUPPORTED_PAGE`, `STORAGE_FULL`.

The content script only accepts messages from `window` with `ns === 'synpler'` and `event.origin` equal to the studio origin.

### 6.3 Extension details

- Permissions: `tabCapture`, `activeTab`, `storage`; `host_permissions` and `content_scripts.matches` = studio origin(s) from build-time `STUDIO_URLS` (default `http://localhost:5173/*`).
- Service worker keeps session state in `chrome.storage.session` (it may be restarted); while capturing, STATUS messages over the port keep it alive.
- The popup is a thin view over SW state; closing it never stops a capture.

---

## 7. Audio engine

### 7.1 Context and buses

- One `AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })`, set as Tone's context. Created/resumed on first user gesture.
- Live graph:

```
DAW tracks ─┐
Module bus ─┼─► master gain ─► limiter (−1 dBFS) ─► safety clipper (−0.3 dBFS) ─► meter ─► destination
(Lab, Sampler, Sequencer, MIDI previews)
Metronome ─────────────────────────────────────────────────────────────────────────────► destination
Capture monitor ───────────────────────────────────────────────────────────────────────► destination
```

- Per DAW track: `clip voices → track input → filter → EQ3 → delay (dry/wet) → reverb (dry/wet) → track gain (automation) → panner (automation) → mute/solo gate → master`.
- Reverb is a `ConvolverNode` whose impulse response is generated from `(decaySec, preDelaySec, sampleRate)` using a **seeded** PRNG and cached by those parameters. Never use randomly generated IRs (breaks playback/export parity).

### 7.2 One graph, two contexts

```ts
// audio/engine/graph.ts
buildDawGraph(ctx: BaseAudioContext, project: Project, buffers: BufferSource): DawGraph
scheduleDaw(graph: DawGraph, project: Project, fromBeat: number, untilBeat: number, startAt: number): void
// audio/engine/render.ts
renderDaw(project, range, opts): Promise<AudioBuffer>   // Tone.Offline → buildDawGraph + scheduleDaw
```

- Live playback and every offline render (export, resample, pattern/sequence/MIDI renders, pad exports) call the **same** build/schedule functions. Only the metronome and capture monitor are live-only.
- Automation is scheduled with `setValueAtTime` / `linearRampToValueAtTime` from the breakpoint list for the scheduled range (same code live and offline).
- Live DAW playback schedules clip segments ahead in a sliding window (e.g. 2 s lookahead, refreshed every 250 ms) and on loop wrap; offline rendering schedules the whole range at once. Both use the same segment computation (`computeClipSegments(project, fromBeat, toBeat)` — pure function, unit tested).

### 7.3 Voices (pads, sequencer rows, MIDI)

```ts
// audio/engine/voices.ts
triggerPad(ctx, out, pad, when, opts?): VoiceHandle
releaseVoice(handle, when): void
stopAll(when): void
```
- Implements modes, poly/mono, choke groups, attack/release envelopes, reverse, classic pitch (`playbackRate = 2^((semitones + cents/100)/12)`), and independent pitch (plays the pre-rendered buffer).
- Works on any `BaseAudioContext`, so pattern/sequence renders reuse it.
- Live pad hits start at `ctx.currentTime` (no lookahead). Pattern/sequence playback uses transport scheduling.
- Random-slice pads in patterns: slice chosen by a PRNG seeded from the event ID.

### 7.4 Pre-rendered variants

`audio/engine/variants.ts` caches derived buffers in memory, keyed by `(assetId, startSec, endSec, semitones, cents, speed)`:
- Independent-pitch pad renders via `signalsmith-stretch` inside an `OfflineAudioContext` (A-006).
- Reversed buffers.
- Match-to-tempo renders become real assets (persisted), not cache entries.

### 7.5 Buffer cache and memory

- `getBuffer(assetId)` decodes on demand (from OPFS bytes) and keeps buffers in an LRU with a byte budget (default 768 MB, setting).
- Buffers used by the currently playing context are pinned. Opening the DAW pre-decodes buffers referenced by its clips, with a job progress indicator.
- Peaks: computed once in the codec worker (min/max per 256 frames per channel), stored in OPFS, loaded for drawing without decoding audio.

### 7.6 Latency compensation

Pattern recording subtracts `ctx.outputLatency + ctx.baseLatency + settings.latencyOffsetMs/1000` from hit times (`outputLatency` may be 0/unsupported; then only base latency + offset).

---

## 8. Workers

| Worker | Library | API (Comlink) |
|---|---|---|
| `analysis.worker` | Essentia.js | `analyze(pcmMono: Float32Array, sampleRate) → Analysis`; `onsets(pcmMono, sampleRate, sensitivity) → number[]` |
| `midi.worker` | Basic Pitch + TF.js | `transcribe(pcmMono22050: Float32Array, opts, onProgress) → Note events (sec)` |
| `codec.worker` | WAV codec, lamejs | `encodeWav(channels, sampleRate, bitDepth)`, `encodeMp3(channels, sampleRate, kbps, onProgress)`, `peaks(channels, framesPerPeak)` |
| `zip.worker` | fflate | `exportZip(projectJson, assetRefs, onProgress) → Blob`, `importZip(blob, onProgress) → {projectJson, files}` |
| `capture-writer.worker` | OPFS sync access handle | `open(sessionId, sampleRate, channels)`, `append(int16Chunk)`, `finalize() → {path, frames}`, `recover(sessionId)` |

Workers receive audio as transferable `Float32Array`s. Decoding with `decodeAudioData` happens on the main thread's `AudioContext` (cheap) or `OfflineAudioContext`; heavy loops happen in workers.

---

## 9. ML service

### 9.1 Process model

- One FastAPI process (Uvicorn, single worker), bound to `127.0.0.1` by default.
- One long-lived **separation worker process** (`multiprocessing`, spawn) that loads models lazily and keeps them in GPU memory. Jobs run one at a time from a FIFO queue (max queued: 5 → `429`).
- Progress flows back over a `multiprocessing.Queue`. **Cancel** = terminate the worker process and respawn it (frees GPU memory reliably).
- CUDA out-of-memory → retry once with half the segment length → otherwise fail the job with code `GPU_OOM`.
- Files: `ML_WORK_DIR/<jobId>/input.wav`, `stems/<name>.wav`; deleted on job `DELETE` or after `ML_RESULT_TTL_SEC`.

### 9.2 Input/output contract

- Studio sends **WAV, PCM16, 44.1 kHz, stereo** (it resamples/upmixes before upload; Demucs models are trained at 44.1 kHz). Max duration `ML_MAX_DURATION_SEC` (600), max size `ML_MAX_UPLOAD_MB` (200).
- Stems returned as WAV PCM16 44.1 kHz stereo, same frame count as input.

### 9.3 API

| Method & path | Request | Response |
|---|---|---|
| `GET /health` | — | `{ status:'ok', version, device:'cuda'\|'cpu', gpu?: {name, vramTotalMb}, busy: boolean, queueLength, models:[{id:'htdemucs', stems:[…]}, {id:'htdemucs_6s', stems:[…]}], limits:{maxDurationSec, maxUploadMb}, benchmark?: {secondsPerAudioMinute: {htdemucs, htdemucs_6s}} }` |
| `POST /jobs` | multipart: `file` (WAV), `model` (`htdemucs` default) | `202 { jobId }` · `400` bad audio · `413` too large/long · `429` queue full |
| `GET /jobs/{jobId}` | — | `{ jobId, status:'queued'\|'running'\|'done'\|'failed'\|'cancelled', queuePosition?, progress: 0–1, stage, error?: {code, message}, stems?: [{ name, url, bytes }] }` |
| `GET /jobs/{jobId}/stems/{name}` | — | `audio/wav` |
| `DELETE /jobs/{jobId}` | — | `204` (cancels if running; deletes files) |

- Optional bearer token: if `ML_API_TOKEN` is set, every request needs `Authorization: Bearer <token>` (for future hosting; off locally).
- CORS allowlist from `ML_ALLOWED_ORIGINS`.
- Error codes: `BAD_AUDIO`, `TOO_LONG`, `TOO_LARGE`, `QUEUE_FULL`, `GPU_OOM`, `MODEL_LOAD_FAILED`, `INTERNAL`, `CANCELLED`.
- `benchmark` values come from the S3 benchmark results file if present; the studio uses them to display time estimates labelled "estimate".

### 9.4 Studio client

`ml/client.ts`: `health()`, `createJob(wavBlob, model, onUploadProgress)` (XHR for upload progress), `pollJob(id)` every 1 s, `downloadStem(url, onProgress)`, `cancel(id)`. After all stems are saved to OPFS, the client calls `DELETE /jobs/{id}`. Health is polled every 10 s while any stems UI is visible, and on demand.

---

## 10. Key data flows

**Import** → read file → `decodeAudioData` (validate, get duration/rate/channels) → write original bytes to OPFS → add Asset → peaks (codec worker) → analysis (analysis worker) → cache results on asset.

**Stems** → decode asset → resample to 44.1 kHz stereo via `OfflineAudioContext` → encode WAV (codec worker) → upload → poll → download stems → write to OPFS → add stem Assets (one undo step) → peaks + analysis for each.

**MIDI** → decode → mono 22.05 kHz via `OfflineAudioContext` → midi worker → notes (sec) → convert to beats at project BPM → add MidiClip.

**Send pattern to DAW** → `renderSamplerPattern` (offline, 2 × length, keep second half) → encode WAV → OPFS → add render Asset (`sourceRef`) → add Track + Clip. All state changes in one undo step.

**Update in DAW** → render → new Asset → for every clip whose asset has the same `sourceRef`, set `assetId` to the new asset (positions, lengths, loops unchanged) → one undo step.

**Export mix** → `renderDaw(range)` → (WAV) codec worker encode / (MP3) lamejs in codec worker → Blob → download.

**Resample** → `renderDaw(loopRegion, {tracks?})` → WAV → OPFS → resample Asset.

**Match to tempo** → ratio = projectBpm / assetBpm → Signalsmith offline render (rate = ratio, pitch 0) → WAV → OPFS → tempo-match Asset (→ optionally replace clip asset, scaling source offsets by 1/ratio).

---

## 11. Jobs

`jobs/registry.ts` (in-memory Zustand store, not persisted):

```ts
interface Job { id; kind; label; status: 'running'|'done'|'failed'|'cancelled'; progress?: number; startedAt; error?: {message; detail?}; cancel?: () => void; retry?: () => void }
```
Every long operation registers a job. Workers and the ML client report progress through it. The Jobs tray renders this store.

---

## 12. Security and privacy

- All user audio stays local (OPFS) except files explicitly sent to the ML service, which deletes them after the job.
- The extension has no host access except the studio origin; it never reads page content.
- The ML service binds to localhost by default; CORS allowlist; optional token for future hosting.
- No analytics, no telemetry.

---

## 13. Licensing architecture

- Essentia.js is **AGPL-3.0**, and the studio bundles it, so the studio is distributed under **AGPL-3.0-or-later**. Simplest consistent choice: license the whole repository AGPL-3.0-or-later. Details and obligations in `04-ENGINEERING.md` §9.
- Use only Essentia.js **algorithms** (core WASM). Do **not** use Essentia's pretrained TensorFlow models: they are licensed CC BY-NC-ND (non-commercial).
