import { nanoid } from 'nanoid';
import { createDefaultTrack, TRACK_COLORS, type Asset } from '../schema.js';
import { useStudioStore } from '../store.js';

export function addStemAssetsAction(parentName: string, stems: Asset[]): void {
  if (stems.length === 0) return;
  useStudioStore.getState().mutateProject(`Separate stems (${parentName})`, (draft) => {
    for (const s of stems) {
      draft.assets[s.id] = s;
    }
  });
}

export function sendAllStemsToDawAction(stems: Asset[], startBeat = 0): string[] {
  if (stems.length === 0) return [];
  const createdClipIds: string[] = [];

  useStudioStore.getState().mutateProject('Send all stems to DAW', (draft) => {
    const start = Math.max(0, startBeat);
    for (const s of stems) {
      const idx = draft.daw.trackOrder.length;
      const track = createDefaultTrack(s.name, TRACK_COLORS[idx % TRACK_COLORS.length]!);
      draft.daw.tracks[track.id] = track;
      draft.daw.trackOrder.push(track.id);

      const cid = nanoid();
      createdClipIds.push(cid);
      draft.daw.clips[cid] = {
        id: cid,
        trackId: track.id,
        assetId: s.id,
        startBeat: start,
        sourceStartSec: 0,
        sourceEndSec: s.durationSec,
        loop: false,
        gainDb: 0,
        fadeInSec: 0.005,
        fadeOutSec: 0.005,
        reverse: false,
      };
    }
  });

  return createdClipIds;
}
