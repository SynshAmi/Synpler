import {
  assignSingleSliceToPadAction,
  setSamplerPlaybackModeAction,
  shuffleBankPadsAction,
  updatePadAction,
} from '../../state/actions/sampler.js';
import {
  PAD_BANKS,
  type Pad,
  type PadBank,
  type PadId,
  type Slice,
} from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { exportBankZip, performPadDown, performPadUp } from './sampler-actions.js';

export const PAD_KEY_LABELS = [
  '1', '2', '3', '4',
  'Q', 'W', 'E', 'R',
  'A', 'S', 'D', 'F',
  'Z', 'X', 'C', 'V',
] as const;

const PAD_ROW_ACCENTS = [
  { hex: '#ff5634', bg: 'rgba(255, 86, 52, 0.14)', border: 'rgba(255, 86, 52, 0.45)', glow: 'rgba(255, 86, 52, 0.34)' },
  { hex: '#2dd4ff', bg: 'rgba(45, 212, 255, 0.12)', border: 'rgba(45, 212, 255, 0.42)', glow: 'rgba(45, 212, 255, 0.32)' },
  { hex: '#b76dff', bg: 'rgba(183, 109, 255, 0.13)', border: 'rgba(183, 109, 255, 0.42)', glow: 'rgba(183, 109, 255, 0.32)' },
  { hex: '#22c55e', bg: 'rgba(34, 197, 94, 0.12)', border: 'rgba(34, 197, 94, 0.42)', glow: 'rgba(34, 197, 94, 0.3)' },
] as const;

interface PadGridPanelProps {
  activeBank: PadBank;
  selectedPadId: PadId;
  soundingPads: Set<PadId>;
  onSelectBank: (bank: PadBank) => void;
  onSelectPad: (padId: PadId) => void;
}

export function PadGridPanel({
  activeBank,
  selectedPadId,
  soundingPads,
  onSelectBank,
  onSelectPad,
}: PadGridPanelProps) {
  const pads = useStudioStore((s) => s.project.sampler.pads);
  const assets = useStudioStore((s) => s.project.assets);
  const playbackMode = useStudioStore((s) => s.project.sampler.playbackMode ?? 'poly');

  const bankPadIds = Array.from({ length: 16 }, (_, i) => `${activeBank}${i + 1}` as PadId);

  return (
    <div
      data-testid="sampler-pad-grid-panel"
      className="studio-card"
      style={{
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ fontFamily: 'var(--font-display)', fontSize: 14, fontWeight: 600 }}>Pad Matrix</strong>
          <div style={{ display: 'flex', gap: 4 }}>
            {PAD_BANKS.map((bank) => (
              <button
                key={bank}
                type="button"
                className={activeBank === bank ? 'btn-pill btn-compact btn-primary' : 'btn-pill btn-compact'}
                data-testid={`sampler-bank-btn-${bank}`}
                onClick={() => onSelectBank(bank)}
                style={{ padding: '4px 10px', fontSize: 12 }}
              >
                Bank {bank}
              </button>
            ))}
          </div>

          <div
            data-testid="sampler-playback-mode-bar"
            role="group"
            aria-label="Sampler Playback Mode"
            title={
              playbackMode === 'mono'
                ? 'Monophonic: triggering a pad stops any currently playing pad'
                : 'Polyphonic: multiple pads can overlap'
            }
            style={{
              display: 'inline-flex',
              gap: 2,
              padding: 2,
              background: 'var(--bg-0)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <button
              type="button"
              data-testid="sampler-mode-poly-btn"
              aria-pressed={playbackMode === 'poly'}
              onClick={() => setSamplerPlaybackModeAction('poly')}
              style={{
                fontSize: 11.5,
                padding: '3px 9px',
                borderRadius: 'var(--radius-sm)',
                border: 'none',
                boxShadow: 'none',
                background: playbackMode === 'poly' ? 'var(--bg-4)' : 'transparent',
                color: playbackMode === 'poly' ? 'var(--text-primary)' : 'var(--text-secondary)',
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
                fontSize: 11.5,
                padding: '3px 9px',
                borderRadius: 'var(--radius-sm)',
                border: 'none',
                boxShadow: 'none',
                background: playbackMode === 'mono' ? 'var(--bg-4)' : 'transparent',
                color: playbackMode === 'mono' ? 'var(--text-primary)' : 'var(--text-secondary)',
                fontWeight: playbackMode === 'mono' ? 600 : 400,
              }}
            >
              Monophonic
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button
            type="button"
            className="btn-pill btn-compact"
            data-testid="sampler-shuffle-bank-btn"
            onClick={() => shuffleBankPadsAction(activeBank)}
            style={{ fontSize: 11.5, padding: '4px 10px' }}
          >
            Shuffle bank
          </button>
          <button
            type="button"
            className="btn-pill btn-compact"
            data-testid="sampler-export-bank-btn"
            onClick={() => void exportBankZip(activeBank)}
            style={{ fontSize: 11.5, padding: '4px 10px' }}
          >
            Export Bank ZIP
          </button>
        </div>
      </div>

      {/* 4x4 Pad Grid matching 1234 / QWER / ASDF / ZXCV */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(84px, 1fr))',
          gap: 10,
        }}
      >
        {bankPadIds.map((padId, idx) => {
          const pad: Pad = pads[padId];
          const isSelected = selectedPadId === padId;
          const isSounding = soundingPads.has(padId);
          const hasAudio = Boolean(pad.region || pad.random);
          const accent = PAD_ROW_ACCENTS[Math.floor(idx / 4) % PAD_ROW_ACCENTS.length]!;
          const labelText =
            pad.name || (pad.region ? assets[pad.region.assetId]?.name : undefined) || 'Empty';

          return (
            <button
              key={padId}
              type="button"
              data-testid={`sampler-pad-${padId}`}
              data-sounding={isSounding ? 'true' : 'false'}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                onSelectPad(padId);
                void performPadDown(padId);
              }}
              onPointerUp={() => performPadUp(padId)}
              onPointerCancel={() => performPadUp(padId)}
              onDragOver={(e) => {
                if (
                  e.dataTransfer.types.includes('application/x-synpler-slice') ||
                  e.dataTransfer.types.includes('application/x-synpler-asset')
                ) {
                  e.preventDefault();
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                const sliceRaw = e.dataTransfer.getData('application/x-synpler-slice');
                if (sliceRaw) {
                  try {
                    const sl = JSON.parse(sliceRaw) as Slice;
                    assignSingleSliceToPadAction(padId, sl);
                    onSelectPad(padId);
                  } catch {
                    // Ignore
                  }
                  return;
                }
                const aid = e.dataTransfer.getData('application/x-synpler-asset');
                if (aid && assets[aid]) {
                  updatePadAction(padId, {
                    name: assets[aid]!.name,
                    random: undefined,
                    region: { assetId: aid, startSec: 0, endSec: assets[aid]!.durationSec },
                  });
                  onSelectPad(padId);
                }
              }}
              style={{
                height: 82,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                padding: '8px 10px',
                background: isSounding
                  ? accent.hex
                  : hasAudio
                    ? 'var(--bg-2)'
                    : 'var(--bg-0)',
                border: `1.5px solid ${
                  isSounding
                    ? '#ffffff'
                    : isSelected
                      ? accent.hex
                      : hasAudio
                        ? 'var(--border-strong)'
                        : 'var(--border-subtle)'
                }`,
                borderRadius: 'var(--radius-md)',
                boxShadow: isSounding
                  ? 'inset 0 1px 0 rgba(255,255,255,0.35)'
                  : 'inset 0 1px 0 rgba(255,255,255,0.04)',
                color: isSounding ? '#ffffff' : undefined,
                textAlign: 'left',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', fontSize: 10 }}>
                <span className="mono" style={{ fontWeight: 700, color: isSounding ? '#ffffff' : accent.hex }}>
                  {padId}
                </span>
                <span
                  className="mono"
                  style={{
                    fontSize: 9,
                    padding: '1px 6px',
                    borderRadius: 9999,
                    background: isSounding ? 'rgba(0,0,0,0.28)' : 'rgba(11,14,21,0.55)',
                    color: isSounding ? '#ffffff' : 'var(--text-secondary)',
                  }}
                >
                  {pad.chokeGroup > 0 ? `MG${pad.chokeGroup}` : pad.mode}
                  {pad.random ? ' · RND' : ''}
                </span>
              </div>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  width: '100%',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  color: isSounding ? '#ffffff' : hasAudio ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                {labelText}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                <span
                  className="status-dot"
                  style={{
                    width: 6,
                    height: 6,
                    background: hasAudio ? accent.hex : 'var(--text-muted)',
                    boxShadow: hasAudio ? `0 0 6px ${accent.hex}` : undefined,
                  }}
                />
                <span className="mono" style={{ fontSize: 10, color: isSounding ? '#ffffff' : 'var(--text-secondary)' }}>
                  [{PAD_KEY_LABELS[idx]}]
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
