import { describe, expect, it } from 'vitest';
import { computeClipSegments } from '../../src/audio/dsp/segments.js';
import { createDefaultProject, type Asset, type Clip } from '../../src/state/schema.js';

function makeProjectWithClip(clipOverrides: Partial<Clip> = {}, assetDurationSec = 4.0) {
  const project = createDefaultProject('Segments Test', 120); // 1 beat = 0.5 s
  const trackId = project.daw.trackOrder[0]!;
  const asset: Asset = {
    id: 'a1',
    name: 'Test',
    kind: 'import',
    file: { name: 'a1.wav', mime: 'audio/wav', bytes: 1000 },
    durationSec: assetDurationSec,
    sampleRate: 48000,
    channels: 2,
    inbox: false,
    createdAt: '2026-12-09T00:00:00.000Z',
  };
  project.assets['a1'] = asset;
  project.daw.clips['c1'] = {
    id: 'c1',
    trackId,
    assetId: 'a1',
    startBeat: 4,
    sourceStartSec: 0,
    sourceEndSec: 2, // 4 beats at 120 BPM
    loop: false,
    gainDb: 0,
    fadeInSec: 0.01,
    fadeOutSec: 0.01,
    reverse: false,
    ...clipOverrides,
  };
  return project;
}

describe('computeClipSegments', () => {
  it('computes plain clip segment', () => {
    const project = makeProjectWithClip();
    const segs = computeClipSegments(project, 0, 16);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({
      startBeat: 4,
      durationBeats: 4,
      offsetSec: 0,
      durationSec: 2,
      fadeInSec: 0.01,
      fadeOutSec: 0.01,
    });
  });

  it('handles playback starting mid-clip without re-triggering fadeIn', () => {
    const project = makeProjectWithClip();
    const segs = computeClipSegments(project, 6, 16);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({
      startBeat: 6,
      durationBeats: 2,
      offsetSec: 1,
      durationSec: 1,
      fadeInSec: 0,
      fadeOutSec: 0.01,
    });
  });

  it('cuts clip cleanly at loop region end without fadeOut', () => {
    const project = makeProjectWithClip();
    const segs = computeClipSegments(project, 4, 6);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({
      startBeat: 4,
      durationBeats: 2,
      offsetSec: 0,
      durationSec: 1,
      fadeInSec: 0.01,
      fadeOutSec: 0,
    });
  });

  it('expands looped clip iterations and cuts final partial loop', () => {
    const project = makeProjectWithClip({
      startBeat: 0,
      sourceStartSec: 0.5,
      sourceEndSec: 1.5, // 2 beats per loop at 120 BPM
      loop: true,
      loopLengthBeats: 5, // 2.5 repetitions
    });
    const segs = computeClipSegments(project, 0, 8);
    expect(segs).toHaveLength(3);
    expect(segs[0]).toMatchObject({ startBeat: 0, durationBeats: 2, offsetSec: 0.5, durationSec: 1 });
    expect(segs[1]).toMatchObject({ startBeat: 2, durationBeats: 2, offsetSec: 0.5, durationSec: 1 });
    expect(segs[2]).toMatchObject({ startBeat: 4, durationBeats: 1, offsetSec: 0.5, durationSec: 0.5 });
  });

  it('maps offset correctly for reversed trimmed clips', () => {
    // Asset is 4.0s. sourceStartSec=1.0, sourceEndSec=2.5 (1.5s = 3 beats).
    // In reversed buffer, index 0 = original t=4.0, so sourceEndSec=2.5 maps to offset 4.0 - 2.5 = 1.5s
    const project = makeProjectWithClip({
      startBeat: 0,
      sourceStartSec: 1.0,
      sourceEndSec: 2.5,
      reverse: true,
    });
    const segs = computeClipSegments(project, 1, 3);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({
      startBeat: 1,
      durationBeats: 2,
      offsetSec: 2.0, // 1.5s + 0.5s skipped (1 beat)
      durationSec: 1.0,
      reverse: true,
    });
  });
});
