import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState } from 'react';
import {
  ensureMlServiceOnline,
  fetchMlHealth,
  type EnsureMlResult,
  type MlHealthResponse,
  type StemModelId,
} from '../../ml/client.js';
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
  const [startingMl, setStartingMl] = useState(false);
  const [launchStatus, setLaunchStatus] = useState<EnsureMlResult | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const refreshOrAutoStart = async (allowAutoStart: boolean) => {
    setLaunchStatus(null);
    const h = await fetchMlHealth(1800);
    if (h) {
      setHealth(h);
      setUi({ mlOnline: true });
      return;
    }
    setUi({ mlOnline: false });
    if (!allowAutoStart || window.location.protocol !== 'chrome-extension:') {
      return;
    }

    setStartingMl(true);
    try {
      const res = await ensureMlServiceOnline();
      setLaunchStatus(res);
      if (res.ok && res.health) {
        setHealth(res.health);
        setUi({ mlOnline: true });
      }
    } finally {
      setStartingMl(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setCopiedCmd(false);
    void refreshOrAutoStart(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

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

  const setupCmd = launchStatus?.extensionId
    ? `powershell -ExecutionPolicy Bypass -File scripts\\setup-local-ai.ps1 -ExtensionId ${launchStatus.extensionId}`
    : 'powershell -ExecutionPolicy Bypass -File scripts\\setup-local-ai.ps1';

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content" data-testid="separate-stems-dialog">
          <Dialog.Title style={{ margin: '0 0 12px', fontSize: 16 }}>
            Separate Stems · {asset.name}
          </Dialog.Title>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
            {startingMl && (
              <div
                data-testid="stems-starting-banner"
                style={{
                  padding: 10,
                  background: 'rgba(45, 212, 255, 0.12)',
                  border: '1px solid rgba(45, 212, 255, 0.35)',
                  borderRadius: 'var(--radius-sm)',
                  color: '#7ee7ff',
                }}
              >
                Starting local AI stem engine (GPU/CPU)… Please wait a few seconds.
              </div>
            )}

            {!mlOnline && !startingMl && (
              <div
                data-testid="stems-offline-banner"
                style={{
                  padding: 10,
                  background: 'rgba(239, 68, 68, 0.12)',
                  border: '1px solid var(--status-err)',
                  borderRadius: 'var(--radius-sm)',
                  color: '#fca5a5',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div>
                  {launchStatus?.needsSetup
                    ? 'One-time Windows setup required so Synpler can auto-start the local AI engine without terminal commands:'
                    : 'Local AI stem engine is offline.'}
                </div>
                {launchStatus?.needsSetup && (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <code
                      className="mono"
                      style={{
                        flex: 1,
                        fontSize: 11,
                        padding: '5px 8px',
                        background: 'var(--bg-0)',
                        borderRadius: 6,
                        overflowX: 'auto',
                        whiteSpace: 'nowrap',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {setupCmd}
                    </code>
                    <button
                      type="button"
                      className="btn-pill btn-compact"
                      onClick={() => {
                        void navigator.clipboard?.writeText(setupCmd);
                        setCopiedCmd(true);
                      }}
                    >
                      {copiedCmd ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                )}
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn-pill btn-compact btn-cyan"
                    data-testid="stems-retry-connect-btn"
                    onClick={() => void refreshOrAutoStart(true)}
                  >
                    Start / Retry Local AI
                  </button>
                  {launchStatus?.error && (
                    <span style={{ fontSize: 11, opacity: 0.85 }}>{launchStatus.error}</span>
                  )}
                </div>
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
