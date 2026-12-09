import {
  assignSingleSliceToPadAction,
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

  const bankPadIds = Array.from({ length: 16 }, (_, i) => `${activeBank}${i + 1}` as PadId);

  return (
    <div
      data-testid="sampler-pad-grid-panel"
      style={{
        background: 'var(--bg-1)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-md)',
        padding: 12,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', gap: 4 }}>
          {PAD_BANKS.map((bank) => (
            <button
              key={bank}
              type="button"
              data-testid={`sampler-bank-btn-${bank}`}
              onClick={() => onSelectBank(bank)}
              style={{
                borderColor: activeBank === bank ? 'var(--accent-sampler)' : undefined,
                color: activeBank === bank ? 'var(--accent-sampler)' : undefined,
                fontWeight: activeBank === bank ? 700 : 400,
              }}
            >
              Bank {bank}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            data-testid="sampler-shuffle-bank-btn"
            onClick={() => shuffleBankPadsAction(activeBank)}
            style={{ fontSize: 11, padding: '3px 8px' }}
          >
            Shuffle bank
          </button>
          <button
            type="button"
            data-testid="sampler-export-bank-btn"
            onClick={() => void exportBankZip(activeBank)}
            style={{ fontSize: 11, padding: '3px 8px' }}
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
          gap: 8,
        }}
      >
        {bankPadIds.map((padId, idx) => {
          const pad: Pad = pads[padId];
          const isSelected = selectedPadId === padId;
          const isSounding = soundingPads.has(padId);
          const hasAudio = Boolean(pad.region || pad.random);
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
                height: 76,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                padding: 8,
                background: isSounding
                  ? 'rgba(245, 165, 36, 0.36)'
                  : hasAudio
                    ? 'var(--bg-2)'
                    : 'var(--bg-0)',
                border: `2px solid ${
                  isSounding
                    ? '#ffd17a'
                    : isSelected
                      ? 'var(--accent-sampler)'
                      : 'var(--border-subtle)'
                }`,
                borderRadius: 'var(--radius-sm)',
                textAlign: 'left',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', fontSize: 10, color: 'var(--text-secondary)' }}>
                <span className="mono">{padId}</span>
                <span className="mono" style={{ color: 'var(--accent-sampler)' }}>
                  {PAD_KEY_LABELS[idx]}
                </span>
              </div>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  width: '100%',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  color: hasAudio ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                {labelText}
              </div>
              <div className="mono" style={{ fontSize: 9, color: 'var(--text-secondary)' }}>
                {pad.mode}
                {pad.chokeGroup > 0 ? ` · C${pad.chokeGroup}` : ''}
                {pad.random ? ' · RND' : ''}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
