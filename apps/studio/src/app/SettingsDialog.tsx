import * as Dialog from '@radix-ui/react-dialog';
import { useState } from 'react';
import { useStudioStore } from '../state/store.js';
import { refreshQuotaInfo } from '../storage/bootstrap.js';
import { loadSettings, saveSettings, type AppSettings } from '../storage/settings.js';

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined) return '—';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  const [form, setForm] = useState<AppSettings>(() => loadSettings());
  const ui = useStudioStore((s) => s.ui);
  const sourceUrl = import.meta.env.VITE_SOURCE_URL || 'https://github.com/example/synpler';

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setForm(loadSettings());
      void refreshQuotaInfo();
    }
    onOpenChange(next);
  };

  const handleSave = () => {
    saveSettings(form);
    onOpenChange(false);
  };

  const ratio =
    ui.storageQuotaBytes && ui.storageQuotaBytes > 0 && ui.storageUsedBytes !== undefined
      ? ui.storageUsedBytes / ui.storageQuotaBytes
      : 0;

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content">
          <Dialog.Title style={{ margin: '0 0 14px', fontSize: 16 }}>Settings</Dialog.Title>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span>ML Service URL</span>
              <input
                type="text"
                value={form.mlBaseUrl}
                onChange={(e) => setForm({ ...form, mlBaseUrl: e.target.value })}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span>ML API Token (optional)</span>
              <input
                type="text"
                value={form.mlApiToken}
                onChange={(e) => setForm({ ...form, mlApiToken: e.target.value })}
              />
            </label>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span>Recording latency offset (ms)</span>
                <input
                  type="number"
                  value={form.latencyOffsetMs}
                  onChange={(e) => setForm({ ...form, latencyOffsetMs: Number(e.target.value) || 0 })}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span>Audio memory budget (MB)</span>
                <input
                  type="number"
                  min={128}
                  max={4096}
                  value={form.decodedBufferBudgetMb}
                  onChange={(e) =>
                    setForm({ ...form, decodedBufferBudgetMb: Math.max(128, Number(e.target.value) || 768) })
                  }
                />
              </label>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={form.waveformStereo}
                onChange={(e) => setForm({ ...form, waveformStereo: e.target.checked })}
              />
              <span>Show stereo waveforms (2 lanes)</span>
            </label>

            <div
              style={{
                background: 'var(--bg-2)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                padding: 10,
              }}
            >
              <div style={{ fontWeight: 600, marginBottom: 4 }}>Browser Storage</div>
              <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Used: {formatBytes(ui.storageUsedBytes)} / {formatBytes(ui.storageQuotaBytes)} (
                {ui.storagePersisted ? 'Persistent' : 'Best-effort'})
              </div>
              {ratio >= 0.8 && (
                <div style={{ color: 'var(--status-warn)', marginTop: 4, fontSize: 12 }}>
                  Storage usage is above 80% of browser quota. Export project ZIPs as backup.
                </div>
              )}
            </div>

            <div
              style={{
                background: 'var(--bg-2)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                padding: 10,
                fontSize: 12,
                color: 'var(--text-secondary)',
              }}
            >
              <div>
                <strong>Synpler</strong> · Licensed under <strong>AGPL-3.0-or-later</strong>
              </div>
              <div style={{ marginTop: 4 }}>
                Source code:{' '}
                <a href={sourceUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--accent-lab)' }}>
                  {sourceUrl}
                </a>
              </div>
              <div style={{ marginTop: 4 }}>
                Uses Essentia.js (AGPL-3.0), Tone.js (MIT), @spotify/basic-pitch (Apache-2.0),
                signalsmith-stretch (MIT), lamejs (LGPL-3.0), and Salamander Grand Piano samples
                (Alexander Holm, CC BY 3.0).
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
            <Dialog.Close asChild>
              <button type="button" className="btn-pill">Cancel</button>
            </Dialog.Close>
            <button type="button" className="btn-pill btn-primary" onClick={handleSave}>
              Save
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
