import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ExtensionUiState } from '../background.js';

function formatElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m.toString().padStart(2, '0')}:${r.toString().padStart(2, '0')}`;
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

function extractDomain(url?: string): string {
  if (!url) return 'Browser tab';
  try {
    return new URL(url).hostname || 'Browser tab';
  } catch {
    return 'Browser tab';
  }
}

const LED_COUNT = 18;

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
  const litSegments = Math.round((meterPct / 100) * LED_COUNT);
  const activeTitle =
    uiState.sourceTitle && uiState.captureState !== 'idle' ? uiState.sourceTitle : tabInfo.title;
  const activeHost = extractDomain(
    uiState.sourceUrl && uiState.captureState !== 'idle' ? uiState.sourceUrl : tabInfo.url,
  );

  return (
    <div
      style={{
        width: 344,
        padding: 14,
        fontFamily: "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif",
        background: '#10131a',
        color: '#f1f5f9',
        display: 'flex',
        flexDirection: 'column',
        gap: 11,
        boxSizing: 'border-box',
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <span
            style={{
              width: 28,
              height: 28,
              borderRadius: 8,
              background: 'linear-gradient(135deg, #ff6a45 0%, #ff4726 100%)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.32), 0 4px 12px rgba(255,86,52,0.3)',
            }}
          >
            <svg width="17" height="17" viewBox="0 0 20 20" fill="none">
              <rect x="2" y="7" width="2.6" height="6" rx="1.3" fill="#fff" opacity="0.9" />
              <rect x="6.5" y="3" width="2.6" height="14" rx="1.3" fill="#fff" />
              <rect x="11" y="5.5" width="2.6" height="9" rx="1.3" fill="#fff" opacity="0.95" />
              <rect x="15.5" y="2" width="2.6" height="16" rx="1.3" fill="#fff" />
            </svg>
          </span>
          <strong style={{ fontSize: 15, letterSpacing: 0.4, fontWeight: 700 }}>SYNPLER</strong>
        </div>

        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 10px',
            borderRadius: 9999,
            fontSize: 11,
            fontWeight: 600,
            background: uiState.studioConnected ? 'rgba(34,197,94,0.14)' : 'rgba(255,255,255,0.06)',
            border: `1px solid ${uiState.studioConnected ? 'rgba(34,197,94,0.4)' : 'rgba(255,255,255,0.1)'}`,
            color: uiState.studioConnected ? '#86efac' : '#94a3b8',
          }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: uiState.studioConnected ? '#22c55e' : '#64748b',
              boxShadow: uiState.studioConnected ? '0 0 8px #22c55e' : undefined,
            }}
          />
          {uiState.studioConnected ? 'Studio connected' : 'Ready to launch'}
        </span>
      </div>

      {/* Active Tab & Level Meter Card */}
      <div
        style={{
          background: '#191b23',
          border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: 12,
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.04)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              background: '#252832',
              border: '1px solid rgba(255,255,255,0.08)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#2dd4ff',
              flexShrink: 0,
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 18V5l12-2v13" />
              <circle cx="6" cy="18" r="3" />
              <circle cx="18" cy="16" r="3" />
            </svg>
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: '#f1f5f9',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={activeTitle}
            >
              {activeTitle}
            </div>
            <div style={{ fontSize: 11, color: '#94a3b8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {activeHost}
            </div>
          </div>
        </div>

        {/* Segmented LED VU meter */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11 }}>
            <span style={{ color: '#94a3b8' }}>Input Level</span>
            <span
              style={{
                fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                fontVariantNumeric: 'tabular-nums',
                color: uiState.silentWarning ? '#f59e0b' : '#2dd4ff',
                fontWeight: 600,
              }}
            >
              {uiState.levelDb > -119 ? `${uiState.levelDb.toFixed(1)} dBFS` : '-∞ dBFS'}
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: `repeat(${LED_COUNT}, 1fr)`, gap: 3 }}>
            {Array.from({ length: LED_COUNT }, (_, idx) => {
              const active = idx < litSegments;
              const segColor =
                idx >= LED_COUNT - 3 ? '#ff5634' : idx >= LED_COUNT - 6 ? '#22c55e' : '#2dd4ff';
              return (
                <span
                  key={idx}
                  style={{
                    height: 5,
                    borderRadius: 2,
                    background: active ? segColor : '#0b0e15',
                    border: '1px solid rgba(255,255,255,0.06)',
                    transition: 'background 70ms linear',
                  }}
                />
              );
            })}
          </div>
        </div>
      </div>

      {/* Capture Actions */}
      {unsupported ? (
        <div
          style={{
            fontSize: 12,
            color: '#fbbf24',
            background: 'rgba(245,158,11,0.12)',
            border: '1px solid rgba(245,158,11,0.35)',
            padding: '10px 12px',
            borderRadius: 10,
            lineHeight: 1.45,
          }}
        >
          {unsupported}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {/* Primary Coral-Orange Record Tab Audio CTA */}
          <button
            type="button"
            onClick={() => send(isRecording ? 'CMD_STOP_RECORD' : 'CMD_RECORD')}
            style={{
              width: '100%',
              padding: '11px 14px',
              borderRadius: 12,
              border: '1px solid rgba(255,140,115,0.45)',
              background: isRecording
                ? 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)'
                : 'linear-gradient(135deg, #ff6947 0%, #ff4d29 100%)',
              color: '#ffffff',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28), 0 6px 18px rgba(255,86,52,0.28)',
              textAlign: 'left',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: isRecording ? 3 : '50%',
                  background: '#ffffff',
                  boxShadow: isRecording ? '0 0 8px rgba(255,255,255,0.8)' : undefined,
                }}
              />
              <div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>
                  {isRecording ? 'Stop Recording' : 'Record Tab Audio'}
                </div>
                <div style={{ fontSize: 11, opacity: 0.9 }}>
                  {isRecording ? 'Capturing directly to Captures Inbox' : 'Max 10:00 · Saves directly to Studio'}
                </div>
              </div>
            </div>
            <span
              style={{
                fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                fontVariantNumeric: 'tabular-nums',
                fontSize: 12,
                fontWeight: 600,
                padding: '4px 8px',
                borderRadius: 9999,
                background: 'rgba(11,14,21,0.34)',
                border: '1px solid rgba(255,255,255,0.2)',
              }}
            >
              {formatElapsed(isRecording ? uiState.elapsedSec : 0)}
            </span>
          </button>

          {/* Listen Rolling Buffer Card */}
          <div
            style={{
              background: isListening ? 'rgba(45,212,255,0.08)' : '#191b23',
              border: `1px solid ${isListening ? 'rgba(45,212,255,0.45)' : 'rgba(255,255,255,0.08)'}`,
              borderRadius: 12,
              padding: '10px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <button
                type="button"
                onClick={() => send(isListening ? 'CMD_LISTEN_STOP' : 'CMD_LISTEN_START')}
                style={{
                  flex: 1,
                  padding: 0,
                  border: 'none',
                  background: 'transparent',
                  color: '#f1f5f9',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  textAlign: 'left',
                }}
              >
                <span
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 8,
                    background: isListening ? 'rgba(45,212,255,0.2)' : '#252832',
                    color: '#2dd4ff',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
                    <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
                  </svg>
                </span>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>
                    {isListening ? 'Listening (Buffer Active)' : 'Listen (Rolling Buffer)'}
                  </div>
                  <div style={{ fontSize: 11, color: '#94a3b8' }}>
                    Max 10:00 · Grab last 30s anytime
                  </div>
                </div>
              </button>

              <span
                style={{
                  fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                  fontVariantNumeric: 'tabular-nums',
                  fontSize: 11,
                  padding: '3px 8px',
                  borderRadius: 9999,
                  background: '#0b0e15',
                  border: '1px solid rgba(45,212,255,0.35)',
                  color: '#2dd4ff',
                }}
              >
                {formatElapsed(isListening ? uiState.elapsedSec : 30)}
              </span>
            </div>

            {isListening && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  paddingTop: 8,
                  borderTop: '1px solid rgba(255,255,255,0.08)',
                }}
              >
                <span style={{ fontSize: 11, color: '#94a3b8' }}>Buffer rolling</span>
                <button
                  type="button"
                  onClick={() => send('CMD_LISTEN_SAVE')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: 9999,
                    border: '1px solid rgba(45,212,255,0.55)',
                    background: 'rgba(45,212,255,0.16)',
                    color: '#7ee7ff',
                    cursor: 'pointer',
                    fontWeight: 600,
                    fontSize: 12,
                  }}
                >
                  Save last 30 s
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {uiState.silentWarning && (
        <div
          style={{
            fontSize: 11,
            color: '#fbbf24',
            background: 'rgba(245,158,11,0.12)',
            border: '1px solid rgba(245,158,11,0.3)',
            borderRadius: 8,
            padding: '7px 10px',
          }}
        >
          No audio detected. The tab may be paused or muted, or this site may block capture (DRM).
        </div>
      )}

      {uiState.lastError && (
        <div
          style={{
            fontSize: 11,
            color: '#fca5a5',
            background: 'rgba(239,68,68,0.12)',
            border: '1px solid rgba(239,68,68,0.3)',
            borderRadius: 8,
            padding: '7px 10px',
          }}
        >
          {uiState.lastError.message}
        </div>
      )}

      {uiState.lastSavedMessage && (
        <div
          style={{
            fontSize: 11,
            color: '#86efac',
            background: 'rgba(34,197,94,0.12)',
            border: '1px solid rgba(34,197,94,0.3)',
            borderRadius: 8,
            padding: '7px 10px',
          }}
        >
          {uiState.lastSavedMessage}
        </div>
      )}

      {/* Footer: DRM hint + Prominent Open Studio CTA */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 2 }}>
        <span style={{ fontSize: 11, color: '#64748b', textAlign: 'center' }}>
          DRM sites (Spotify/Apple Music) may restrict capture
        </span>
        <button
          type="button"
          onClick={() => send('CMD_OPEN_STUDIO')}
          style={{
            width: '100%',
            padding: '9px 14px',
            borderRadius: 9999,
            border: '1px solid rgba(255,255,255,0.14)',
            background: '#1d2027',
            color: '#f1f5f9',
            cursor: 'pointer',
            fontSize: 13,
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.08)',
          }}
        >
          <span>Open Studio</span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#ff5634" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
            <polyline points="15 3 21 3 21 9" />
            <line x1="10" y1="14" x2="21" y2="3" />
          </svg>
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
