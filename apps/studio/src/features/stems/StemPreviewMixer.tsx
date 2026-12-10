import { useEffect, useRef, useState } from 'react';
import { dbToGain } from '../../audio/dsp/time.js';
import { bufferCache } from '../../audio/engine/buffer-cache.js';
import { ensureAudioContextRunning } from '../../audio/engine/context.js';
import { transportEngine } from '../../audio/engine/transport.js';
import { sendAssetToNewTrackAction } from '../../state/actions/daw.js';
import { setSamplerSourceAction } from '../../state/actions/lab.js';
import { sendAllStemsToDawAction } from '../../state/actions/stems.js';
import type { Asset } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { downloadAssetOriginal } from '../import/import-files.js';

interface StemPreviewMixerProps {
  stems: Asset[];
}

interface StemMixerChannel {
  gainDb: number;
  mute: boolean;
  solo: boolean;
}

export function StemPreviewMixer({ stems }: StemPreviewMixerProps) {
  const project = useStudioStore((s) => s.project);
  const projectId = project.id;
  const transportBeat = useStudioStore((s) => s.ui.transportBeat);
  const setUi = useStudioStore((s) => s.setUi);

  const [channels, setChannels] = useState<Record<string, StemMixerChannel>>({});
  const [playing, setPlaying] = useState(false);
  const [addedNotice, setAddedNotice] = useState<string | null>(null);

  const liveNodesRef = useRef<
    Array<{ id: string; source: AudioBufferSourceNode; gain: GainNode }>
  >([]);
  const stemIdsKey = stems.map((s) => s.id).join(',');

  const stopMixer = () => {
    for (const item of liveNodesRef.current) {
      try {
        item.source.stop();
      } catch {
        // Ignore
      }
      item.source.disconnect();
      item.gain.disconnect();
    }
    liveNodesRef.current = [];
    setPlaying(false);
  };

  const stopMixerRef = useRef(stopMixer);
  stopMixerRef.current = stopMixer;

  useEffect(() => {
    const unregister = transportEngine.registerExternalStopHandler(() => stopMixerRef.current());
    return () => {
      unregister();
      stopMixerRef.current();
    };
  }, []);

  useEffect(() => {
    return () => stopMixerRef.current();
  }, [stemIdsKey]);

  const anySolo = stems.some((s) => channels[s.id]?.solo);

  // Sync live GainNodes when Mute/Solo/Volume changes
  useEffect(() => {
    for (const item of liveNodesRef.current) {
      const cfg = channels[item.id] ?? { gainDb: 0, mute: false, solo: false };
      const audible = !cfg.mute && (!anySolo || cfg.solo);
      item.gain.gain.value = audible ? dbToGain(cfg.gainDb) : 0;
    }
  }, [channels, anySolo]);

  if (stems.length === 0) return null;

  const startMixer = async () => {
    transportEngine.pause();
    transportEngine.stopPreview();
    if (useStudioStore.getState().ui.transportPlaying) {
      transportEngine.pauseLab();
    }
    stopMixer();
    const ctx = await ensureAudioContextRunning();
    const { moduleBus } = await transportEngine.getModuleBuses();
    const buffers = await Promise.all(
      stems.map((s) => bufferCache.getBuffer(projectId, s)),
    );

    const startAt = ctx.currentTime + 0.03;
    const nodes: Array<{ id: string; source: AudioBufferSourceNode; gain: GainNode }> = [];
    setPlaying(true);

    for (let i = 0; i < stems.length; i++) {
      const s = stems[i]!;
      const cfg = channels[s.id] ?? { gainDb: 0, mute: false, solo: false };
      const audible = !cfg.mute && (!anySolo || cfg.solo);

      const src = ctx.createBufferSource();
      src.buffer = buffers[i]!;
      const g = ctx.createGain();
      g.gain.value = audible ? dbToGain(cfg.gainDb) : 0;
      src.connect(g);
      g.connect(moduleBus);
      if (i === 0) {
        src.onended = () => {
          stopMixer();
        };
      }
      src.start(startAt);
      nodes.push({ id: s.id, source: src, gain: g });
    }
    liveNodesRef.current = nodes;
  };

  const parentAssetId = stems[0]?.origin?.parentAssetId;
  const sourceClip = parentAssetId
    ? Object.values(project.daw.clips).find((c) => c.assetId === parentAssetId)
    : undefined;
  const targetStartBeat = sourceClip ? sourceClip.startBeat : transportBeat;

  return (
    <div
      data-testid="stem-preview-mixer"
      className="studio-card"
      style={{
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <strong style={{ color: 'var(--accent-lab)' }}>
            Separated Stems ({stems.length})
          </strong>
          {addedNotice && (
            <span className="badge-chip" data-testid="stems-added-notice" style={{ color: '#86efac' }}>
              {addedNotice}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="btn-pill btn-compact btn-cyan"
            data-testid="stem-mixer-play-btn"
            onClick={() => (playing ? stopMixer() : void startMixer())}
          >
            {playing ? 'Stop Stems' : 'Play Stems Synced'}
          </button>
          <button
            type="button"
            className="btn-pill btn-compact btn-primary"
            data-testid="send-all-stems-daw-btn"
            onClick={() => {
              stopMixer();
              const ids = sendAllStemsToDawAction(stems, targetStartBeat);
              setAddedNotice(`Added ${stems.length} stem tracks to Arrangement`);
              if (ids.length > 0) {
                setUi({ selectedClipIds: ids });
              }
            }}
          >
            Add Stems to Arrangement
          </button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
        {stems.map((s) => {
          const ch = channels[s.id] ?? { gainDb: 0, mute: false, solo: false };
          return (
            <div
              key={s.id}
              data-testid={`stem-channel-${s.origin?.stemType ?? s.id}`}
              style={{
                background: 'var(--bg-2)',
                borderRadius: 'var(--radius-sm)',
                padding: 8,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                fontSize: 12,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ textTransform: 'capitalize' }}>
                  {s.origin?.stemType ?? s.name}
                </strong>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    onClick={() =>
                      setChannels((m) => ({
                        ...m,
                        [s.id]: { ...ch, mute: !ch.mute },
                      }))
                    }
                    style={{
                      padding: '1px 6px',
                      fontSize: 10,
                      background: ch.mute ? 'var(--status-warn)' : undefined,
                      color: ch.mute ? '#000' : undefined,
                    }}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setChannels((m) => ({
                        ...m,
                        [s.id]: { ...ch, solo: !ch.solo },
                      }))
                    }
                    style={{
                      padding: '1px 6px',
                      fontSize: 10,
                      background: ch.solo ? 'var(--accent-daw)' : undefined,
                      color: ch.solo ? '#000' : undefined,
                    }}
                  >
                    S
                  </button>
                </div>
              </div>

              <input
                type="range"
                aria-label={`${s.origin?.stemType ?? s.name} Volume`}
                min={-60}
                max={6}
                step={0.5}
                value={ch.gainDb}
                onChange={(e) =>
                  setChannels((m) => ({
                    ...m,
                    [s.id]: { ...ch, gainDb: Number(e.target.value) },
                  }))
                }
              />

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                <button
                  type="button"
                  style={{ fontSize: 10, padding: '2px 6px' }}
                  onClick={() => void downloadAssetOriginal(projectId, s)}
                >
                  WAV
                </button>
                <button
                  type="button"
                  style={{ fontSize: 10, padding: '2px 6px' }}
                  onClick={() => setSamplerSourceAction(s.id)}
                >
                  To Sampler
                </button>
                <button
                  type="button"
                  style={{ fontSize: 10, padding: '2px 6px' }}
                  onClick={() => sendAssetToNewTrackAction(s.id, transportBeat)}
                >
                  To DAW
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
