import { useEffect, useState } from 'react';
import { shouldIgnoreStudioShortcut } from '../../app/shortcuts.js';
import { onSamplerSoundingChange } from '../../audio/engine/sampler-engine.js';
import { setSamplerSourceAction } from '../../state/actions/lab.js';
import { setTrackSamplerSourceAction } from '../../state/actions/project.js';
import { setSamplerPlaybackModeAction } from '../../state/actions/sampler.js';
import { PAD_BANKS, type PadId, type Track } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { PadEditorPanel } from './PadEditorPanel.js';
import { PadGridPanel } from './PadGridPanel.js';
import { PatternPanel } from './PatternPanel.js';
import { SourceSliceView } from './SourceSliceView.js';
import { performPadDown, performPadUp } from './sampler-actions.js';

const KEY_CODE_TO_PAD_INDEX: Record<string, number> = {
  Digit1: 0,
  Digit2: 1,
  Digit3: 2,
  Digit4: 3,
  KeyQ: 4,
  KeyW: 5,
  KeyE: 6,
  KeyR: 7,
  KeyA: 8,
  KeyS: 9,
  KeyD: 10,
  KeyF: 11,
  KeyZ: 12,
  KeyX: 13,
  KeyC: 14,
  KeyV: 15,
};

interface SamplerViewProps {
  trackContext?: Track;
}

export function SamplerView({ trackContext }: SamplerViewProps = {}) {
  const project = useStudioStore((s) => s.project);
  const ui = useStudioStore((s) => s.ui);
  const setUi = useStudioStore((s) => s.setUi);

  const [selectedSliceId, setSelectedSliceId] = useState<string | null>(null);
  const [soundingPads, setSoundingPads] = useState<Set<PadId>>(() => new Set());

  const resolvedSourceId = trackContext
    ? trackContext.samplerSourceAssetId ?? project.sampler.sourceAssetId
    : project.sampler.sourceAssetId;
  const sourceAsset = resolvedSourceId ? project.assets[resolvedSourceId] : undefined;
  const slices = sourceAsset ? project.sampler.slicesByAsset[sourceAsset.id] ?? [] : [];
  const playbackMode = project.sampler.playbackMode ?? 'poly';

  // Keep Sampler source state aligned to selected Sampler Track when switching tracks
  useEffect(() => {
    if (
      trackContext?.samplerSourceAssetId &&
      project.sampler.sourceAssetId !== trackContext.samplerSourceAssetId &&
      project.assets[trackContext.samplerSourceAssetId]
    ) {
      setTrackSamplerSourceAction(trackContext.id, trackContext.samplerSourceAssetId);
    }
  }, [trackContext?.id, trackContext?.samplerSourceAssetId, project.sampler.sourceAssetId, project.assets]);

  useEffect(() => {
    return onSamplerSoundingChange((next) => setSoundingPads(new Set(next)));
  }, []);

  // Keyboard mapping for physical keys 1234/QWER/ASDF/ZXCV + [/] bank switch
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (shouldIgnoreStudioShortcut(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.repeat) return;

      if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
        e.preventDefault();
        const bank = useStudioStore.getState().ui.samplerActiveBank;
        const idx = PAD_BANKS.indexOf(bank);
        const nextIdx =
          e.code === 'BracketLeft'
            ? (idx - 1 + PAD_BANKS.length) % PAD_BANKS.length
            : (idx + 1) % PAD_BANKS.length;
        setUi({ samplerActiveBank: PAD_BANKS[nextIdx]! });
        return;
      }

      const padOffset = KEY_CODE_TO_PAD_INDEX[e.code];
      if (padOffset !== undefined) {
        e.preventDefault();
        const bank = useStudioStore.getState().ui.samplerActiveBank;
        const padId = `${bank}${padOffset + 1}` as PadId;
        setUi({ samplerSelectedPadId: padId });
        void performPadDown(padId);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const padOffset = KEY_CODE_TO_PAD_INDEX[e.code];
      if (padOffset !== undefined) {
        const bank = useStudioStore.getState().ui.samplerActiveBank;
        const padId = `${bank}${padOffset + 1}` as PadId;
        performPadUp(padId);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [setUi]);

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
      data-testid="sampler-view"
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes('application/x-synpler-clip') ||
          e.dataTransfer.types.includes('application/x-synpler-asset')
        ) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        if (e.defaultPrevented) return;
        const aid = e.dataTransfer.getData('application/x-synpler-asset');
        if (aid) {
          e.preventDefault();
          setSamplerSourceAction(aid);
        }
      }}
    >
      <SourceSliceView
        projectId={project.id}
        sourceAsset={sourceAsset}
        slices={slices}
        snapToZero={project.sampler.snapToZero}
        activeBank={ui.samplerActiveBank}
        selectedPadId={ui.samplerSelectedPadId}
        selectedSliceId={selectedSliceId}
        onSelectSlice={setSelectedSliceId}
      />

      <div
        data-testid="sampler-playback-mode-bar"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          padding: '8px 14px',
          borderRadius: 'var(--radius-md)',
          background: 'var(--bg-1)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>Pad Playback Mode</span>
          <div
            role="group"
            aria-label="Sampler Playback Mode"
            style={{ display: 'inline-flex', gap: 4 }}
          >
            <button
              type="button"
              data-testid="sampler-mode-poly-btn"
              aria-pressed={playbackMode === 'poly'}
              onClick={() => setSamplerPlaybackModeAction('poly')}
              style={{
                fontSize: 12,
                padding: '4px 10px',
                borderColor:
                  playbackMode === 'poly' ? 'var(--accent-sampler)' : 'var(--border-subtle)',
                background: playbackMode === 'poly' ? 'rgba(245, 165, 36, 0.16)' : undefined,
                fontWeight: playbackMode === 'poly' ? 600 : 400,
              }}
            >
              Polyphonic
            </button>
            <button
              type="button"
              data-testid="sampler-mode-mono-btn"
              aria-pressed={playbackMode === 'mono'}
              onClick={() => setSamplerPlaybackModeAction('mono')}
              style={{
                fontSize: 12,
                padding: '4px 10px',
                borderColor:
                  playbackMode === 'mono' ? 'var(--accent-sampler)' : 'var(--border-subtle)',
                background: playbackMode === 'mono' ? 'rgba(245, 165, 36, 0.16)' : undefined,
                fontWeight: playbackMode === 'mono' ? 600 : 400,
              }}
            >
              Monophonic
            </button>
          </div>
        </div>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          {playbackMode === 'mono'
            ? 'Triggering a pad immediately stops any currently playing pad.'
            : 'Multiple pads can ring out and overlap at once.'}
        </span>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(340px, 1fr) minmax(360px, 1.15fr)',
          gap: 14,
          alignItems: 'start',
        }}
      >
        <PadGridPanel
          activeBank={ui.samplerActiveBank}
          selectedPadId={ui.samplerSelectedPadId}
          soundingPads={soundingPads}
          onSelectBank={(bank) => setUi({ samplerActiveBank: bank })}
          onSelectPad={(padId) => setUi({ samplerSelectedPadId: padId })}
        />

        <PadEditorPanel padId={ui.samplerSelectedPadId} />
      </div>

      <PatternPanel />
    </div>
  );
}
