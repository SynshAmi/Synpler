import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ExtensionUiState } from '../background.js';

function formatElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

function getUnsupportedReason(url?: string): string | null {
  if (!url) return 'No active tab detected.';
  const lower = url.toLowerCase();
  if (
    lower.startsWith('chrome://') ||
    lower.startsWith('edge://') ||
    lower.startsWith('about:') ||
    lower.startsWith('chrome-extension://') ||
    lower.startsWith('https://chrome.google.com/webstore') ||
    lower.startsWith('https://chromewebstore.google.com/') ||
    lower.endsWith('.pdf') ||
    lower.includes('.pdf?')
  ) {
    return 'Capture is unavailable on browser system pages, Chrome Web Store, extensions, or PDF viewers.';
  }
  return null;
}

function Popup() {
  const portRef = useRef<chrome.runtime.Port | null>(null);
  const [tabInfo, setTabInfo] = useState<{ id?: number; title: string; url?: string }>({
    title: 'Active Tab',
  });
  const [uiState, setUiState] = useState<ExtensionUiState>({
    studioConnected: false,
    captureState: 'idle',
    elapsedSec: 0,
    levelDb: -120,
    silentWarning: false,
  });

  useEffect(() => {
    void chrome.tabs.query({ active: true, currentWindow: true }).then((tabs) => {
      const t = tabs[0];
      if (t) {
        setTabInfo({ id: t.id, title: t.title ?? 'Active Tab', url: t.url });
      }
    });

    const p = chrome.runtime.connect({ name: 'synpler-popup' });
    portRef.current = p;
    p.onMessage.addListener((msg: { type?: string; state?: ExtensionUiState }) => {
      if (msg.type === 'STATE_UPDATE' && msg.state) {
        setUiState(msg.state);
      }
    });
    return () => {
      p.disconnect();
      portRef.current = null;
    };
  }, []);

  const send = (type: string) => {
    portRef.current?.postMessage({ type, tabId: tabInfo.id });
  };

  const unsupported = getUnsupportedReason(tabInfo.url);
  const isRecording = uiState.captureState.includes('recording');
  const isListening = uiState.captureState.includes('listening');
  const meterPct = Math.max(0, Math.min(100, ((uiState.levelDb + 70) / 70) * 100));

  return (
    <div
      style={{
        width: 310,
        padding: 14,
        fontFamily: 'system-ui, sans-serif',
        background: '#131722',
        color: '#e9edf5',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong style={{ color: '#48c9b0', letterSpacing: 0.5 }}>SYNPLER</strong>
        <span style={{ fontSize: 11, color: uiState.studioConnected ? '#38d399' : '#9aa4b2' }}>
          {uiState.studioConnected ? '● Studio connected' : '○ Studio idle'}
        </span>
      </div>

      <div
        style={{
          fontSize: 12,
          padding: '6px 8px',
          background: '#1a1f2e',
          borderRadius: 6,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
        title={tabInfo.title}
      >
        {uiState.sourceTitle && uiState.captureState !== 'idle' ? uiState.sourceTitle : tabInfo.title}
      </div>

      {unsupported ? (
        <div
          style={{
            fontSize: 12,
            color: '#f5a524',
            background: 'rgba(245,165,36,0.12)',
            padding: 8,
            borderRadius: 6,
          }}
        >
          {unsupported}
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              onClick={() => send(isRecording ? 'CMD_STOP_RECORD' : 'CMD_RECORD')}
              style={{
                flex: 1,
                padding: '7px 10px',
                borderRadius: 6,
                border: '1px solid',
                borderColor: isRecording ? '#ef4444' : '#48c9b0',
                background: isRecording ? 'rgba(239,68,68,0.2)' : '#1e2536',
                color: '#e9edf5',
                cursor: 'pointer',
                fontWeight: 600,
              }}
            >
              {isRecording ? `Stop (${formatElapsed(uiState.elapsedSec)})` : 'Record'}
            </button>

            <button
              type="button"
              onClick={() => send(isListening ? 'CMD_LISTEN_STOP' : 'CMD_LISTEN_START')}
              style={{
                flex: 1,
                padding: '7px 10px',
                borderRadius: 6,
                border: '1px solid',
                borderColor: isListening ? '#48c9b0' : '#333b4f',
                background: isListening ? 'rgba(72,201,176,0.16)' : '#1e2536',
                color: '#e9edf5',
                cursor: 'pointer',
              }}
            >
              {isListening ? 'Listen: ON' : 'Listen Mode'}
            </button>
          </div>

          {isListening && (
            <button
              type="button"
              onClick={() => send('CMD_LISTEN_SAVE')}
              style={{
                padding: '6px 10px',
                borderRadius: 6,
                border: '1px solid #48c9b0',
                background: '#1a2733',
                color: '#48c9b0',
                cursor: 'pointer',
                fontWeight: 600,
              }}
            >
              Save last 30 s
            </button>
          )}
        </>
      )}

      {/* Level meter */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div
          style={{
            height: 6,
            background: '#0b0d12',
            borderRadius: 3,
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${meterPct}%`,
              height: '100%',
              background: uiState.silentWarning ? '#f5a524' : '#48c9b0',
              transition: 'width 80ms linear',
            }}
          />
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#9aa4b2' }}>
          <span>Level: {uiState.levelDb > -119 ? `${uiState.levelDb.toFixed(1)} dBFS` : '-∞ dBFS'}</span>
          <span>Max 10:00</span>
        </div>
      </div>

      {uiState.silentWarning && (
        <div style={{ fontSize: 11, color: '#f5a524' }}>
          No audio detected. The tab may be paused or muted, or this site may block capture (DRM).
        </div>
      )}

      {uiState.lastError && (
        <div style={{ fontSize: 11, color: '#ef4444' }}>{uiState.lastError.message}</div>
      )}

      {uiState.lastSavedMessage && (
        <div style={{ fontSize: 11, color: '#38d399' }}>{uiState.lastSavedMessage}</div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 4, borderTop: '1px solid #262e42' }}>
        <span style={{ fontSize: 10, color: '#7d8898' }}>
          DRM sites (Spotify/Apple Music) may restrict capture
        </span>
        <button
          type="button"
          onClick={() => send('CMD_OPEN_STUDIO')}
          style={{
            padding: '4px 8px',
            borderRadius: 5,
            border: '1px solid #333b4f',
            background: '#1a1f2e',
            color: '#e9edf5',
            cursor: 'pointer',
            fontSize: 11,
          }}
        >
          Open Studio
        </button>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Popup />
  </StrictMode>,
);
