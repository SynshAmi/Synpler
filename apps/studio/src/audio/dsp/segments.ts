import type { Clip, Project } from '../../state/schema.js';
import { beatsToSec, secToBeats } from './time.js';

export interface ScheduledSegment {
  clipId: string;
  trackId: string;
  assetId: string;
  /** Beat on the project timeline where this segment begins playing */
  startBeat: number;
  /** Duration of this segment in beats */
  durationBeats: number;
  /** Offset in seconds inside the (possibly reversed) audio buffer */
  offsetSec: number;
  /** Duration in seconds to read from the audio buffer */
  durationSec: number;
  gainDb: number;
  reverse: boolean;
  /** Fade-in in seconds at the start of this segment (0 if cut mid-clip) */
  fadeInSec: number;
  /** Fade-out in seconds at the end of this segment (0 if cut before clip end) */
  fadeOutSec: number;
}

export function getClipLengthBeats(clip: Clip, bpm: number): number {
  if (clip.loop && clip.loopLengthBeats !== undefined) {
    return clip.loopLengthBeats;
  }
  const regionSec = Math.max(0, clip.sourceEndSec - clip.sourceStartSec);
  return secToBeats(regionSec, bpm);
}

/**
 * Pure scheduler helper used identically by both live lookahead playback and offline rendering.
 * Computes all audio buffer slices overlapping `[fromBeat, toBeat)` for every DAW clip.
 */
export function computeClipSegments(
  project: Project,
  fromBeat: number,
  toBeat: number,
): ScheduledSegment[] {
  if (toBeat <= fromBeat) return [];
  const bpm = project.bpm;
  const segments: ScheduledSegment[] = [];

  for (const trackId of project.daw.trackOrder) {
    // Include all tracks here; mute/solo gating happens in the track node or caller
    for (const clip of Object.values(project.daw.clips)) {
      if (clip.trackId !== trackId) continue;
      const asset = project.assets[clip.assetId];
      if (!asset) continue;

      const regionSec = Math.max(0, clip.sourceEndSec - clip.sourceStartSec);
      if (regionSec <= 0) continue;

      const clipTotalBeats = getClipLengthBeats(clip, bpm);
      if (clipTotalBeats <= 0) continue;

      const clipEndBeat = clip.startBeat + clipTotalBeats;
      if (clipEndBeat <= fromBeat || clip.startBeat >= toBeat) continue;

      const singlePassBeats = secToBeats(regionSec, bpm);
      const numIterations = clip.loop ? Math.ceil(clipTotalBeats / singlePassBeats) : 1;

      for (let iter = 0; iter < numIterations; iter++) {
        const iterStartBeat = clip.startBeat + iter * singlePassBeats;
        const iterEndBeat = Math.min(clipEndBeat, iterStartBeat + singlePassBeats);
        if (iterEndBeat <= iterStartBeat) continue;

        const overlapStart = Math.max(fromBeat, iterStartBeat);
        const overlapEnd = Math.min(toBeat, iterEndBeat);
        if (overlapEnd <= overlapStart) continue;

        const skipBeats = overlapStart - iterStartBeat;
        const playBeats = overlapEnd - overlapStart;
        const skipSec = beatsToSec(skipBeats, bpm);
        const playSec = beatsToSec(playBeats, bpm);

        // When reversed, buffer is stored reversed: buffer[0] corresponds to assetEnd
        const offsetSec = clip.reverse
          ? asset.durationSec - clip.sourceEndSec + skipSec
          : clip.sourceStartSec + skipSec;

        const atIterationStart = Math.abs(overlapStart - iterStartBeat) < 1e-6;
        const atIterationEnd = Math.abs(overlapEnd - iterEndBeat) < 1e-6;

        // Clamp fades to half segment length if segment is shorter than fadeIn + fadeOut
        let fadeInSec = atIterationStart ? clip.fadeInSec : 0;
        let fadeOutSec = atIterationEnd ? clip.fadeOutSec : 0;
        if (fadeInSec + fadeOutSec > playSec) {
          const scale = playSec / Math.max(1e-6, fadeInSec + fadeOutSec);
          fadeInSec *= scale;
          fadeOutSec *= scale;
        }

        segments.push({
          clipId: clip.id,
          trackId: clip.trackId,
          assetId: clip.assetId,
          startBeat: overlapStart,
          durationBeats: playBeats,
          offsetSec: Math.max(0, offsetSec),
          durationSec: playSec,
          gainDb: clip.gainDb,
          reverse: clip.reverse,
          fadeInSec,
          fadeOutSec,
        });
      }
    }
  }

  return segments;
}
