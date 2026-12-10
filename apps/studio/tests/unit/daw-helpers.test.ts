import { describe, expect, it } from 'vitest';
import {
  FX_PRESETS,
  computeDawLoopSelection,
  computeSnappedClipTrimLeft,
  computeSnappedClipTrimRight,
  computeTempoMatchRatio,
  mapPlayedBeatsToTimelineBeat,
  sliceLoopPlaybackSegments,
  snapDawBeat,
  trimRenderTailFrames,
} from '../../src/audio/dsp/daw-helpers.js';

describe('M5 DAW helpers', () => {
  it('snaps beats accurately to bar, beat, 1/8, 1/16, and off', () => {
    expect(snapDawBeat(3.7, 'bar')).toBe(4);
    expect(snapDawBeat(1.62, 'beat')).toBe(2);
    expect(snapDawBeat(1.38, '1/8')).toBe(1.5);
    expect(snapDawBeat(1.36, '1/16')).toBe(1.25);
    expect(snapDawBeat(1.3812, 'off')).toBe(1.381);
  });

  it('trims silent tail below -80 dBFS back to minimum frames', () => {
    const sr = 48000;
    const minFrames = sr * 2;
    const total = sr * 5;
    const ch = new Float32Array(total);
    // Reverb tail active until 2.5s (-40 dBFS = 0.01)
    for (let i = 0; i < sr * 2.5; i++) ch[i] = 0.01;
    // Ultra-quiet floor (-100 dBFS) after 2.5s
    for (let i = sr * 2.5; i < total; i++) ch[i] = 0.00001;

    const trimmed = trimRenderTailFrames([ch], minFrames, -80);
    expect(trimmed).toBe(sr * 2.5);
  });

  it('validates tempo-match ratio within 0.5x..2.0x', () => {
    expect(computeTempoMatchRatio(undefined, 120).ok).toBe(false);
    expect(computeTempoMatchRatio(50, 120).ok).toBe(false);
    expect(computeTempoMatchRatio(250, 120).ok).toBe(false);
    const valid = computeTempoMatchRatio(100, 120);
    expect(valid.ok).toBe(true);
    if (valid.ok) expect(valid.ratio).toBeCloseTo(1.2, 4);
  });

  it('defines all 6 required FX presets', () => {
    expect(FX_PRESETS.map((p) => p.name)).toEqual([
      'Lo-fi',
      'Telephone',
      'Underwater',
      'Dub delay',
      'Big room',
      'Warm',
    ]);
  });

  it('snaps left and right clip trimming consistently on bar, beat, and off grids', () => {
    // At 120 BPM, 1 beat = 0.5s, 1 bar = 2.0s.
    // Right trim non-looped clip onto Beat grid
    const rightBeat = computeSnappedClipTrimRight({
      origStartBeat: 0,
      origSourceStartSec: 0,
      origSourceEndSec: 2, // 4 beats
      origLoopLengthBeats: 4,
      assetDurationSec: 8,
      dxBeats: 1.35,
      bpm: 120,
      snap: 'beat',
      loop: false,
    });
    expect(rightBeat.sourceEndSec).toBeCloseTo(2.5, 4); // Beat 5 (2.5s)

    // Right trim non-looped clip onto Bar grid
    const rightBar = computeSnappedClipTrimRight({
      origStartBeat: 0,
      origSourceStartSec: 0,
      origSourceEndSec: 2, // 4 beats
      origLoopLengthBeats: 4,
      assetDurationSec: 8,
      dxBeats: 2.6, // 6.6 -> 8 beats (4s)
      bpm: 120,
      snap: 'bar',
      loop: false,
    });
    expect(rightBar.sourceEndSec).toBeCloseTo(4.0, 4);

    // Right trim with snap Off stays continuous
    const rightOff = computeSnappedClipTrimRight({
      origStartBeat: 0,
      origSourceStartSec: 0,
      origSourceEndSec: 2,
      origLoopLengthBeats: 4,
      assetDurationSec: 8,
      dxBeats: 1.37,
      bpm: 120,
      snap: 'off',
      loop: false,
    });
    expect(rightOff.sourceEndSec).toBeCloseTo(2.685, 3);

    // Looped clip right trim snaps end beat to Bar boundary
    const rightLoopBar = computeSnappedClipTrimRight({
      origStartBeat: 4,
      origSourceStartSec: 0,
      origSourceEndSec: 2,
      origLoopLengthBeats: 4, // endBeat = 8
      dxBeats: 2.3, // target endBeat 10.3 -> 12 => len 8
      bpm: 120,
      snap: 'bar',
      loop: true,
    });
    expect(rightLoopBar.loopLengthBeats).toBe(8);

    // Left trim snaps to Beat grid and never drags earlier than sourceStartSec=0
    const leftBeat = computeSnappedClipTrimLeft({
      origStartBeat: 2,
      origSourceStartSec: 1.0, // 2 beats of headroom left
      origSourceEndSec: 4.0,
      dxBeats: -0.7, // target beat 1.3 -> snaps to 1
      bpm: 120,
      snap: 'beat',
    });
    expect(leftBeat.startBeat).toBe(1);
    expect(leftBeat.sourceStartSec).toBeCloseTo(0.5, 4);

    const leftClamped = computeSnappedClipTrimLeft({
      origStartBeat: 4,
      origSourceStartSec: 0, // already at start of file!
      origSourceEndSec: 4.0,
      dxBeats: -2.0,
      bpm: 120,
      snap: 'bar',
    });
    expect(leftClamped.startBeat).toBe(4);
    expect(leftClamped.sourceStartSec).toBe(0);
  });

  it('snaps loop region endpoints cleanly without off-by-0.25 overshoot and allows free placement when disabled', () => {
    expect(
      computeDawLoopSelection({
        anchorBeatRaw: 0.1,
        currentBeatRaw: 7.85,
        snap: 'bar',
        loopSnapEnabled: true,
      }),
    ).toEqual({ startBeat: 0, endBeat: 8 });

    expect(
      computeDawLoopSelection({
        anchorBeatRaw: 3.1,
        currentBeatRaw: 1.9,
        snap: 'beat',
        loopSnapEnabled: true,
      }),
    ).toEqual({ startBeat: 2, endBeat: 3 });

    expect(
      computeDawLoopSelection({
        anchorBeatRaw: 0.05,
        currentBeatRaw: 0.12,
        snap: 'beat',
        loopSnapEnabled: true,
      }),
    ).toEqual({ startBeat: 0, endBeat: 1 });

    // Even when clip Snap is Off, Loop Snap falls back to Beat
    expect(
      computeDawLoopSelection({
        anchorBeatRaw: 1.85,
        currentBeatRaw: 5.15,
        snap: 'off',
        loopSnapEnabled: true,
      }),
    ).toEqual({ startBeat: 2, endBeat: 5 });

    // Free placement when Loop Snap disabled
    expect(
      computeDawLoopSelection({
        anchorBeatRaw: 1.125,
        currentBeatRaw: 5.425,
        snap: 'bar',
        loopSnapEnabled: false,
      }),
    ).toEqual({ startBeat: 1.125, endBeat: 5.425 });
  });

  it('maps played beats and slices short/multi-pass loop segments without drift or overhang', () => {
    // Linear pre-loop arrival from beat 0 into [4, 8), then repeating continuously
    expect(
      mapPlayedBeatsToTimelineBeat({
        startOriginBeat: 0,
        playedBeats: 3.5,
        loopActive: true,
        loopStart: 4,
        loopEnd: 8,
      }),
    ).toBeCloseTo(3.5, 5);
    expect(
      mapPlayedBeatsToTimelineBeat({
        startOriginBeat: 0,
        playedBeats: 8.0,
        loopActive: true,
        loopStart: 4,
        loopEnd: 8,
      }),
    ).toBeCloseTo(4.0, 5);
    expect(
      mapPlayedBeatsToTimelineBeat({
        startOriginBeat: 0,
        playedBeats: 10.5,
        loopActive: true,
        loopStart: 4,
        loopEnd: 8,
      }),
    ).toBeCloseTo(6.5, 5);

    // Short 1-beat loop [2, 3) spanning 2.5 played beats produces 3 contiguous slices
    const slices = sliceLoopPlaybackSegments({
      startOriginBeat: 2,
      fromPlayedBeat: 0,
      untilPlayedBeat: 2.5,
      loopActive: true,
      loopStart: 2,
      loopEnd: 3,
    });
    expect(slices).toEqual([
      { fromBeat: 2, untilBeat: 3, playedStartOffset: 0 },
      { fromBeat: 2, untilBeat: 3, playedStartOffset: 1 },
      { fromBeat: 2, untilBeat: 2.5, playedStartOffset: 2 },
    ]);
  });
});
