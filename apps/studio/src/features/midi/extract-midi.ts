import { nanoid } from 'nanoid';
import { convertTranscribedSecondsToClip } from '../../audio/dsp/midi-editor.js';
import { bufferCache } from '../../audio/engine/buffer-cache.js';
import { toAppError } from '../../errors.js';
import { useJobsStore } from '../../jobs/registry.js';
import { addExtractedMidiClipAction } from '../../state/actions/midi.js';
import { addTrackAction } from '../../state/actions/project.js';
import type { MidiClip } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { runMidiTranscriptionWorker } from '../../workers/midi-client.js';

export interface ExtractMidiParams {
  assetId: string;
  region?: { startSec: number; endSec: number } | null;
  onsetThreshold: number;
  frameThreshold: number;
  minNoteMs: number;
  minHz?: number;
  maxHz?: number;
}

export const BASIC_PITCH_DEFAULTS = {
  onsetThreshold: 0.5,
  frameThreshold: 0.3,
  minNoteMs: 127, // ~11 Basic Pitch model frames (~256 samples / 22050 Hz * 11)
} as const;

async function resampleRegionToMono22k(
  buf: AudioBuffer,
  startSec: number,
  endSec: number,
): Promise<Float32Array> {
  const safeStart = Math.max(0, Math.min(buf.duration - 0.05, startSec));
  const safeEnd = Math.max(safeStart + 0.05, Math.min(buf.duration, endSec));
  const dur = safeEnd - safeStart;
  const targetLen = Math.max(1024, Math.ceil(dur * 22050));

  const offline = new OfflineAudioContext(1, targetLen, 22050);
  const src = offline.createBufferSource();
  src.buffer = buf;
  src.connect(offline.destination);
  src.start(0, safeStart, dur);
  const rendered = await offline.startRendering();
  return new Float32Array(rendered.getChannelData(0));
}

export async function runMidiExtraction(params: ExtractMidiParams): Promise<MidiClip | null> {
  const { project } = useStudioStore.getState();
  const asset = project.assets[params.assetId];
  if (!asset) return null;

  const ac = new AbortController();
  const jobId = useJobsStore.getState().startJob({
    kind: 'midi',
    label: `Extracting MIDI from ${asset.name}`,
    progress: 0.05,
    stage: 'resampling',
    cancel: () => ac.abort(),
  });

  try {
    const buf = await bufferCache.getBuffer(project.id, asset);
    if (ac.signal.aborted) return null;

    const startSec = params.region ? params.region.startSec : 0;
    const endSec = params.region ? params.region.endSec : asset.durationSec;
    const pcm22k = await resampleRegionToMono22k(buf, startSec, endSec);
    if (ac.signal.aborted) return null;

    const minNoteLenFrames = Math.max(
      1,
      Math.round((params.minNoteMs / 1000) * (22050 / 256)),
    );

    useJobsStore.getState().updateJob(jobId, { progress: 0.15, stage: 'transcribing' });

    const out = await runMidiTranscriptionWorker({
      pcm22050: pcm22k,
      options: {
        onsetThreshold: params.onsetThreshold,
        frameThreshold: params.frameThreshold,
        minNoteLenFrames,
        minHz: params.minHz,
        maxHz: params.maxHz,
      },
      onProgress: (pct) => {
        useJobsStore.getState().updateJob(jobId, {
          progress: 0.15 + pct * 0.8,
          stage: `transcribing ${Math.round(pct * 100)}%`,
        });
      },
      signal: ac.signal,
    });

    if (ac.signal.aborted) return null;

    const { notes, lengthBars } = convertTranscribedSecondsToClip(
      out.notes,
      project.bpm,
      endSec - startSec,
    );

    const clip: MidiClip = {
      id: nanoid(),
      name: `${asset.name} MIDI`,
      lengthBars,
      instrument: 'piano',
      gainDb: 0,
      notes,
      sourceAssetId: asset.id,
      experimental: asset.kind !== 'stem',
      transcription: {
        onsetThreshold: params.onsetThreshold,
        frameThreshold: params.frameThreshold,
        minNoteMs: params.minNoteMs,
        minHz: params.minHz,
        maxHz: params.maxHz,
      },
    };

    addExtractedMidiClipAction(clip);
    const tid = addTrackAction(clip.name, 'instrument');
    if (tid) {
      useStudioStore.getState().mutateProject('Link extracted MIDI to Instrument track', (draft) => {
        const t = draft.daw.tracks[tid];
        if (t) {
          t.midiClipId = clip.id;
          t.instrument = clip.instrument;
        }
      });
      useStudioStore.getState().setUi({
        selectedTrackId: tid,
        bottomEditorOpen: true,
        bottomEditorMode: 'editor',
      });
    }
    useJobsStore.getState().completeJob(jobId, {
      actionLabel: 'Open MIDI',
      onAction: () => {
        if (tid) {
          useStudioStore.getState().setUi({
            selectedTrackId: tid,
            bottomEditorOpen: true,
            bottomEditorMode: 'editor',
          });
        }
      },
    });
    return clip;
  } catch (err) {
    if (ac.signal.aborted) return null;
    const appErr = toAppError(err, 'WORKER_ERROR', 'MIDI extraction failed');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail, () => {
      void runMidiExtraction(params);
    });
    return null;
  }
}
