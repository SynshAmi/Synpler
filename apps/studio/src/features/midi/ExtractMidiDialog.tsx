import * as Dialog from '@radix-ui/react-dialog';
import { useState } from 'react';
import type { Asset } from '../../state/schema.js';
import { BASIC_PITCH_DEFAULTS, runMidiExtraction } from './extract-midi.js';

interface ExtractMidiDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  asset: Asset;
  region?: { startSec: number; endSec: number } | null;
  onRequestSeparateStems?: () => void;
}

export function ExtractMidiDialog({
  open,
  onOpenChange,
  asset,
  region,
  onRequestSeparateStems,
}: ExtractMidiDialogProps) {
  const [onsetThreshold, setOnsetThreshold] = useState<number>(BASIC_PITCH_DEFAULTS.onsetThreshold);
  const [frameThreshold, setFrameThreshold] = useState<number>(BASIC_PITCH_DEFAULTS.frameThreshold);
  const [minNoteMs, setMinNoteMs] = useState<number>(BASIC_PITCH_DEFAULTS.minNoteMs);
  const [minHz, setMinHz] = useState<string>('');
  const [maxHz, setMaxHz] = useState<string>('');
  const [useRegion, setUseRegion] = useState<boolean>(true);

  const isFullMix = asset.kind !== 'stem';
  const isDrumsStem = asset.kind === 'stem' && asset.origin?.stemType === 'drums';
  const hasRegion = Boolean(region && region.endSec - region.startSec > 0.05);

  const parsedMinHz = minHz.trim() ? Number(minHz) : undefined;
  const parsedMaxHz = maxHz.trim() ? Number(maxHz) : undefined;
  let hzError: string | null = null;
  if (parsedMinHz !== undefined && (!Number.isFinite(parsedMinHz) || parsedMinHz <= 0)) {
    hzError = 'Min Hz must be a positive number.';
  } else if (parsedMaxHz !== undefined && (!Number.isFinite(parsedMaxHz) || parsedMaxHz <= 0)) {
    hzError = 'Max Hz must be a positive number.';
  } else if (parsedMinHz !== undefined && parsedMaxHz !== undefined && parsedMinHz >= parsedMaxHz) {
    hzError = 'Min Hz must be less than Max Hz.';
  }

  const handleStart = () => {
    if (hzError) return;
    onOpenChange(false);
    void runMidiExtraction({
      assetId: asset.id,
      region: hasRegion && useRegion ? region : null,
      onsetThreshold,
      frameThreshold,
      minNoteMs,
      minHz: parsedMinHz,
      maxHz: parsedMaxHz,
    });
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content" data-testid="extract-midi-dialog">
          <Dialog.Title style={{ margin: '0 0 12px', fontSize: 16 }}>
            Extract MIDI · {asset.name}
          </Dialog.Title>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
            {isFullMix && (
              <div
                data-testid="midi-fullmix-warning"
                style={{
                  padding: 10,
                  background: 'rgba(245, 158, 11, 0.14)',
                  border: '1px solid var(--status-warn)',
                  borderRadius: 'var(--radius-sm)',
                  color: 'var(--text-primary)',
                }}
              >
                Full-mix transcription is experimental and usually inaccurate. For better results,
                separate stems first and transcribe the bass, vocals or other stem.
              </div>
            )}

            {isDrumsStem && (
              <div
                data-testid="midi-drums-warning"
                style={{
                  padding: 10,
                  background: 'rgba(245, 158, 11, 0.14)',
                  border: '1px solid var(--status-warn)',
                  borderRadius: 'var(--radius-sm)',
                  color: 'var(--text-primary)',
                }}
              >
                Drum transcription isn&apos;t supported. Use the Sampler to chop drums instead.
              </div>
            )}

            {hasRegion && region && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  checked={useRegion}
                  onChange={(e) => setUseRegion(e.target.checked)}
                />
                <span>
                  Transcribe selected Lab region only ({region.startSec.toFixed(2)}s –{' '}
                  {region.endSec.toFixed(2)}s)
                </span>
              </label>
            )}

            <details>
              <summary style={{ cursor: 'pointer', color: 'var(--text-secondary)' }}>
                Advanced options (Basic Pitch defaults)
              </summary>
              <div
                style={{
                  marginTop: 8,
                  padding: 10,
                  background: 'var(--bg-2)',
                  borderRadius: 'var(--radius-sm)',
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 8,
                  fontSize: 12,
                }}
              >
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span>Onset threshold ({onsetThreshold})</span>
                  <input
                    type="number"
                    min={0.1}
                    max={0.95}
                    step={0.05}
                    value={onsetThreshold}
                    onChange={(e) => setOnsetThreshold(Number(e.target.value) || 0.5)}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span>Frame threshold ({frameThreshold})</span>
                  <input
                    type="number"
                    min={0.1}
                    max={0.95}
                    step={0.05}
                    value={frameThreshold}
                    onChange={(e) => setFrameThreshold(Number(e.target.value) || 0.3)}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span>Min note length (ms)</span>
                  <input
                    type="number"
                    min={20}
                    max={1000}
                    step={10}
                    value={minNoteMs}
                    onChange={(e) => setMinNoteMs(Number(e.target.value) || 127)}
                  />
                </label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 3, flex: 1 }}>
                    <span>Min Hz</span>
                    <input
                      type="number"
                      placeholder="auto"
                      value={minHz}
                      onChange={(e) => setMinHz(e.target.value)}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 3, flex: 1 }}>
                    <span>Max Hz</span>
                    <input
                      type="number"
                      placeholder="auto"
                      value={maxHz}
                      onChange={(e) => setMaxHz(e.target.value)}
                    />
                  </label>
                </div>
              </div>
            </details>

            {hzError && (
              <div data-testid="midi-hz-error" style={{ color: 'var(--status-err)', fontSize: 12 }}>
                {hzError}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
              <Dialog.Close asChild>
                <button type="button">Cancel</button>
              </Dialog.Close>

              {isFullMix && onRequestSeparateStems && (
                <button
                  type="button"
                  data-testid="midi-separate-first-btn"
                  onClick={() => {
                    onOpenChange(false);
                    onRequestSeparateStems();
                  }}
                >
                  Separate stems first
                </button>
              )}

              <button
                type="button"
                disabled={Boolean(hzError)}
                data-testid="midi-continue-btn"
                onClick={handleStart}
                style={{ borderColor: 'var(--accent-midi)' }}
              >
                {isFullMix ? 'Continue anyway' : 'Extract MIDI'}
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
