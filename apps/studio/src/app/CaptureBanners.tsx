import { formatDuration } from '../audio/dsp/time.js';
import { captureManager } from '../capture/capture-manager.js';
import { useStudioStore } from '../state/store.js';

export function CaptureBanners() {
  const ui = useStudioStore((s) => s.ui);
  const setUi = useStudioStore((s) => s.setUi);

  const hasContent =
    ui.pendingCaptureRecoveries.length > 0 ||
    Boolean(ui.captureNeedsGesture) ||
    ui.captureSessionState !== 'idle' ||
    Boolean(ui.captureNotice);

  if (!hasContent) return null;

  return (
    <div
      data-testid="capture-banners"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '8px 16px',
        background: 'var(--bg-2)',
        borderBottom: '1px solid var(--border-subtle)',
        fontSize: 12,
      }}
    >
      {ui.captureNeedsGesture && (
        <div
          data-testid="capture-gesture-banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'rgba(245, 158, 11, 0.12)',
            border: '1px solid rgba(245, 158, 11, 0.45)',
            borderRadius: 'var(--radius-md)',
            padding: '8px 12px',
          }}
        >
          <span>
            Browser autoplay paused audio start for <strong>{ui.captureNeedsGesture.source.title}</strong>.
          </span>
          <button
            type="button"
            className="btn-pill btn-compact"
            data-testid="capture-gesture-btn"
            onClick={() => captureManager.requestGestureResolvedCapture()}
            style={{ borderColor: 'var(--status-warn)', color: '#fcd34d' }}
          >
            Click to start capture
          </button>
        </div>
      )}

      {ui.pendingCaptureRecoveries.map((rec) => (
        <div
          key={rec.sessionId}
          data-testid={`capture-recovery-${rec.sessionId}`}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            background: 'rgba(45, 212, 255, 0.08)',
            border: '1px solid rgba(45, 212, 255, 0.35)',
            borderRadius: 'var(--radius-md)',
            padding: '8px 12px',
          }}
        >
          <span>
            Recover unsaved capture &ldquo;{rec.title}&rdquo; ({formatDuration(rec.durationSec)})?
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn-pill btn-compact btn-cyan"
              data-testid={`capture-recover-btn-${rec.sessionId}`}
              onClick={() => void captureManager.recoverPendingCapture(rec.sessionId)}
            >
              Recover
            </button>
            <button
              type="button"
              className="btn-pill btn-compact"
              data-testid={`capture-discard-btn-${rec.sessionId}`}
              onClick={() => void captureManager.discardPendingCapture(rec.sessionId)}
            >
              Discard
            </button>
          </div>
        </div>
      ))}

      {ui.captureSessionState !== 'idle' && (
        <div
          data-testid="capture-active-bar"
          className="studio-well"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '8px 12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {ui.captureSessionState.includes('recording') && (
              <span
                data-testid="capturing-badge"
                style={{ color: 'var(--accent-primary)', fontWeight: 700 }}
              >
                ● Capturing: {ui.captureSourceTitle || 'Tab'} ({formatDuration(ui.captureElapsedSec)})
              </span>
            )}
            {ui.captureSessionState.includes('listening') && (
              <span
                data-testid="listening-badge"
                style={{ color: 'var(--accent-lab)', fontWeight: 700 }}
              >
                ◎ Listening: {ui.captureSourceTitle || 'Tab'} (30s buffer)
              </span>
            )}
            <span className="badge-chip mono" style={{ color: '#7ee7ff' }}>
              {ui.captureLevelDb > -119 ? `${ui.captureLevelDb.toFixed(1)} dBFS` : '-∞ dBFS'}
            </span>
            {ui.captureSilentWarning && (
              <span data-testid="capture-silent-warning" style={{ color: 'var(--status-warn)' }}>
                No audio detected. The tab may be paused or muted, or this site may block capture (DRM).
              </span>
            )}
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            {ui.captureSessionState === 'listening' && (
              <button
                type="button"
                className="btn-pill btn-compact btn-primary"
                data-testid="capture-record-btn"
                onClick={() => void captureManager.recordStartWhileListening()}
              >
                Record
              </button>
            )}
            {ui.captureSessionState.includes('listening') && (
              <button
                type="button"
                className="btn-pill btn-compact btn-cyan"
                data-testid="capture-save-30s-btn"
                onClick={() => void captureManager.saveListenSnapshot()}
              >
                Save last 30 s
              </button>
            )}
            {ui.captureSessionState.includes('recording') && (
              <button
                type="button"
                className="btn-pill btn-compact btn-danger"
                data-testid="capture-stop-record-btn"
                onClick={() => void captureManager.stopRecording()}
              >
                Stop Recording
              </button>
            )}
            {ui.captureSessionState.includes('listening') && (
              <button
                type="button"
                className="btn-pill btn-compact"
                data-testid="capture-stop-listen-btn"
                onClick={() => void captureManager.stopListening()}
              >
                Stop Listening
              </button>
            )}
          </div>
        </div>
      )}

      {ui.captureNotice && (
        <div
          data-testid="capture-notice"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            color: '#7ee7ff',
            padding: '4px 6px',
          }}
        >
          <span>{ui.captureNotice}</span>
          <button
            type="button"
            className="btn-pill btn-compact"
            onClick={() => setUi({ captureNotice: undefined })}
            style={{ fontSize: 11, padding: '2px 10px' }}
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}
