import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState } from 'react';
import { fetchMlHealth, type MlHealthResponse, type StemModelId } from '../../ml/client.js';
import type { Asset } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { runStemSeparation } from './separate-stems.js';

interface SeparateStemsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  asset: Asset;
}

export function SeparateStemsDialog({ open, onOpenChange, asset }: SeparateStemsDialogProps) {
  const assets = useStudioStore((s) => s.project.assets);
  const mlOnline = useStudioStore((s) => s.ui.mlOnline);
  const setUi = useStudioStore((s) => s.setUi);

  const [model, setModel] = useState<StemModelId>('htdemucs');
  const [health, setHealth] = useState<MlHealthResponse | null>(null);

  useEffect(() => {
    if (!open) return;
    void fetchMlHealth().then((h) => {
      setHealth(h);
      setUi({ mlOnline: Boolean(h) });
    });
  }, [open, setUi]);

  const existingSameModel = Object.values(assets).filter(
    (a) =>
      a.kind === 'stem' &&
      a.origin?.parentAssetId === asset.id &&
      a.origin?.stemModel === model,
  );

  const secPerMin = health?.benchmark?.secondsPerAudioMinute?.[model];
  const estSeconds = secPerMin ? Math.max(2, Math.round((asset.durationSec / 60) * secPerMin)) : undefined;

  const startSeparation = () => {
    onOpenChange(false);
    void runStemSeparation(asset.id, model);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content" data-testid="separate-stems-dialog">
          <Dialog.Title style={{ margin: '0 0 12px', fontSize: 16 }}>
            Separate Stems · {asset.name}
          </Dialog.Title>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
            {!mlOnline && (
              <div
                data-testid="stems-offline-banner"
                style={{
                  padding: 10,
                  background: 'rgba(239, 68, 68, 0.12)',
                  border: '1px solid var(--status-err)',
                  borderRadius: 'var(--radius-sm)',
                  color: 'var(--status-err)',
                }}
              >
                Local ML service is offline. Start <code>synpler_ml</code> on{' '}
                <code>http://127.0.0.1:8765</code> or configure URL in Settings.
              </div>
            )}

            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="radio"
                name="stem-model"
                checked={model === 'htdemucs'}
                onChange={() => setModel('htdemucs')}
              />
              <span>4 stems (Vocals, Drums, Bass, Other) — default</span>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="radio"
                name="stem-model"
                checked={model === 'htdemucs_6s'}
                onChange={() => setModel('htdemucs_6s')}
              />
              <span>6 stems (adds Guitar &amp; Piano)</span>
            </label>

            <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {estSeconds !== undefined
                ? `Estimated processing time: ~${estSeconds}s (estimate on ${health?.gpu?.name ?? health?.device})`
                : 'Estimated processing time: estimate available when ML service reports benchmark.'}
            </div>

            {existingSameModel.length > 0 && (
              <div
                data-testid="stems-reuse-prompt"
                style={{
                  padding: 10,
                  background: 'var(--bg-2)',
                  borderRadius: 'var(--radius-sm)',
                  fontSize: 12,
                }}
              >
                This asset already has {existingSameModel.length} stems from <code>{model}</code>. You
                can use the existing stems in Audio Lab or separate again.
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
              <Dialog.Close asChild>
                <button type="button">Cancel</button>
              </Dialog.Close>

              {existingSameModel.length > 0 && (
                <button
                  type="button"
                  data-testid="stems-use-existing-btn"
                  onClick={() => onOpenChange(false)}
                >
                  Use existing stems
                </button>
              )}

              <button
                type="button"
                disabled={!mlOnline}
                data-testid="stems-start-btn"
                onClick={startSeparation}
                style={{ borderColor: 'var(--accent-lab)' }}
              >
                {existingSameModel.length > 0 ? 'Separate again' : 'Separate stems'}
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
