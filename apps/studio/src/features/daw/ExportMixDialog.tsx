import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState } from 'react';
import { exportDawMix } from './export-mix.js';

interface ExportMixDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hasLoopRegion: boolean;
}

export function ExportMixDialog({ open, onOpenChange, hasLoopRegion }: ExportMixDialogProps) {
  const [range, setRange] = useState<'arrangement' | 'loop'>('arrangement');
  const [format, setFormat] = useState<'wav16' | 'wav24' | 'mp3_320' | 'mp3_192'>('wav16');

  useEffect(() => {
    if (!hasLoopRegion && range === 'loop') {
      setRange('arrangement');
    }
  }, [open, hasLoopRegion, range]);

  const handleExport = () => {
    onOpenChange(false);
    if (format === 'wav16') {
      void exportDawMix({ range, format: 'wav', wavBitDepth: 16 });
    } else if (format === 'wav24') {
      void exportDawMix({ range, format: 'wav', wavBitDepth: 24 });
    } else if (format === 'mp3_320') {
      void exportDawMix({ range, format: 'mp3', mp3Kbps: 320 });
    } else {
      void exportDawMix({ range, format: 'mp3', mp3Kbps: 192 });
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content" data-testid="export-mix-dialog">
          <Dialog.Title style={{ margin: '0 0 12px', fontSize: 16 }}>Export Mix</Dialog.Title>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span>Range</span>
              <select
                data-testid="export-range-select"
                value={range}
                onChange={(e) => setRange(e.target.value as 'arrangement' | 'loop')}
              >
                <option value="arrangement">Whole arrangement (with tail)</option>
                <option value="loop" disabled={!hasLoopRegion}>
                  Loop region only
                </option>
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span>Format (48 kHz)</span>
              <select
                data-testid="export-format-select"
                value={format}
                onChange={(e) =>
                  setFormat(e.target.value as 'wav16' | 'wav24' | 'mp3_320' | 'mp3_192')
                }
              >
                <option value="wav16">WAV · 16-bit PCM (default)</option>
                <option value="wav24">WAV · 24-bit PCM</option>
                <option value="mp3_320">MP3 · 320 kbps CBR (default MP3)</option>
                <option value="mp3_192">MP3 · 192 kbps CBR</option>
              </select>
            </label>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
              <Dialog.Close asChild>
                <button type="button">Cancel</button>
              </Dialog.Close>
              <button
                type="button"
                data-testid="export-confirm-btn"
                onClick={handleExport}
                style={{ borderColor: 'var(--accent-daw)' }}
              >
                Export
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
