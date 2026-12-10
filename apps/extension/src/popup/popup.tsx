import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { StagedCaptureResult, StudioProjectSummaryLite } from '@synpler/shared';
import type { ExtensionUiState } from '../background.js';
import { listExistingStudioProjects, readStagedCaptureWav } from '../lib/staged-opfs.js';

function formatElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m.toString().padStart(2, '0')}:${r.toString().padStart(2, '0')}`;
}

function getUnsupportedReason(url?: string, hasTab?: boolean): string | null {
  if (!url) return hasTab ? null : 'No active tab detected.';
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

function defaultProjectNameFromTitle(title?: string): string {
  const cleaned = (title ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Captured Beat';
  return cleaned.length > 32 ? `${cleaned.slice(0, 32).trim()}…` : cleaned;
}

function ResultWaveform({
  bars,
  progress,
  onSeek,
}: {
  bars: number[];
  progress: number;
  onSeek: (fraction: number) => void;
}) {
  const safeBars = bars.length > 0 ? bars : new Array<number>(64).fill(0.12);
  return (
    <div
      data-testid="popup-result-waveform"
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.width > 0) {
          onSeek(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
        }
      }}
      style={{
        height: 48,
        background: '#0b0e15',
        border: '1px solid rgba(255,255,255,0.08)',
        borderRadius: 10,
        padding: '6px 8px',
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        cursor: 'pointer',
        position: 'relative',
      }}
      title="Click waveform to seek preview"
    >
      {safeBars.map((val, idx) => {
        const frac = idx / Math.max(1, safeBars.length - 1);
        const passed = frac <= progress;
        const hPct = Math.max(12, Math.min(100, Math.round(val * 100)));
        return (
          <span
            key={idx}
            style={{
              flex: 1,
              height: `${hPct}%`,
              borderRadius: 2,
              background: passed ? '#ff5634' : '#2dd4ff',
              opacity: passed ? 1 : 0.65,
              transition: 'background 60ms linear',
            }}
          />
        );
      })}
    </div>
  );
}

function Popup() {
  const portRef = useRef<chrome.runtime.Port | null>(null);
  const [tabInfo, setTabInfo] = useState<{ id?: number; title: string; url?: string }>({
    title: 'Active Tab',
  });
  const [uiState, setUiState] = useState<ExtensionUiState>({
    phase: 'idle',
    elapsedSec: 0,
    levelDb: -120,
    liveWaveBars: [],
    silentWarning: false,
  });

  // Preview audio state (Screen 3)
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioBufRef = useRef<AudioBuffer | null>(null);
  const loadedCaptureIdRef = useRef<string | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const playStartCtxRef = useRef(0);
  const playOffsetRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewSec, setPreviewSec] = useState(0);

  // Studio destination picker state (Screen 4)
  const [choosingStudio, setChoosingStudio] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [existingProjects, setExistingProjects] = useState<StudioProjectSummaryLite[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);

  const stopPreviewAudio = (resetOffset = false) => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (sourceRef.current) {
      try {
        sourceRef.current.onended = null;
        sourceRef.current.stop();
      } catch {
        // Ignore
      }
      sourceRef.current.disconnect();
      sourceRef.current = null;
    }
    if (resetOffset) {
      playOffsetRef.current = 0;
      setPreviewSec(0);
    }
    setPreviewPlaying(false);
  };

  useEffect(() => {
    const tabParam = Number(new URLSearchParams(window.location.search).get('tabId'));
    if (Number.isFinite(tabParam) && tabParam > 0) {
      void chrome.tabs.get(tabParam).then((t) => {
        if (t) setTabInfo({ id: t.id, title: t.title ?? 'Active Tab', url: t.url });
      }).catch(() => {});
    } else {
      void chrome.tabs.query({ active: true, currentWindow: true }).then((tabs) => {
        const t = tabs[0];
        if (t) {
          setTabInfo({ id: t.id, title: t.title ?? 'Active Tab', url: t.url });
        }
      });
    }

    const p = chrome.runtime.connect({ name: 'synpler-popup' });
    portRef.current = p;
    p.onMessage.addListener((msg: { type?: string; state?: ExtensionUiState }) => {
      if (msg.type === 'STATE_UPDATE' && msg.state) {
        setUiState(msg.state);
      }
    });

    return () => {
      stopPreviewAudio(false);
      void audioCtxRef.current?.close().catch(() => {});
      p.disconnect();
      portRef.current = null;
    };
  }, []);

  // Reset cached preview buffer if captureId changes
  useEffect(() => {
    const cid = uiState.result?.captureId ?? null;
    if (cid !== loadedCaptureIdRef.current) {
      stopPreviewAudio(true);
      audioBufRef.current = null;
      loadedCaptureIdRef.current = cid;
    }
    if (uiState.phase !== 'result') {
      setChoosingStudio(false);
    }
  }, [uiState.phase, uiState.result?.captureId]);

  const send = (payload: Record<string, unknown>) => {
    portRef.current?.postMessage(payload);
  };

  const handleRecordClick = () => {
    if (tabInfo.id === undefined) return;
    const tabId = tabInfo.id;
    // Request tabCapture streamId directly on user click gesture when available
    try {
      chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
        const err = chrome.runtime.lastError;
        send({
          type: 'CMD_START_RECORD',
          tabId,
          title: tabInfo.title,
          url: tabInfo.url,
          streamId: err ? undefined : streamId,
          countdownSec: 3,
        });
      });
    } catch {
      send({
        type: 'CMD_START_RECORD',
        tabId,
        title: tabInfo.title,
        url: tabInfo.url,
        countdownSec: 3,
      });
    }
  };

  const startPreviewFromOffset = async (result: StagedCaptureResult, offsetSec: number) => {
    stopPreviewAudio(false);
    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioContext();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (!audioBufRef.current) {
      const wav = await readStagedCaptureWav(result.captureId);
      if (!wav) return;
      const copy = new Uint8Array(wav.byteLength);
      copy.set(wav);
      audioBufRef.current = await ctx.decodeAudioData(copy.buffer);
    }
    const buf = audioBufRef.current;
    const clampedOffset = Math.max(0, Math.min(Math.max(0, buf.duration - 0.02), offsetSec));
    playOffsetRef.current = clampedOffset;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.onended = () => {
      if (sourceRef.current === src) {
        sourceRef.current = null;
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        playOffsetRef.current = 0;
        setPreviewSec(0);
        setPreviewPlaying(false);
      }
    };
    sourceRef.current = src;
    playStartCtxRef.current = ctx.currentTime;
    setPreviewPlaying(true);
    src.start(0, clampedOffset);

    const tick = () => {
      if (!audioCtxRef.current || !sourceRef.current) return;
      const cur = playOffsetRef.current + (audioCtxRef.current.currentTime - playStartCtxRef.current);
      setPreviewSec(Math.min(buf.duration, Math.max(0, cur)));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const togglePreviewPlay = async () => {
    const result = uiState.result;
    if (!result) return;
    if (previewPlaying) {
      const cur = audioCtxRef.current
        ? playOffsetRef.current + (audioCtxRef.current.currentTime - playStartCtxRef.current)
        : previewSec;
      playOffsetRef.current = cur;
      stopPreviewAudio(false);
      setPreviewSec(cur);
    } else {
      const startAt = previewSec >= result.durationSec - 0.05 ? 0 : previewSec;
      await startPreviewFromOffset(result, startAt);
    }
  };

  const openStudioPicker = async () => {
    const r = uiState.result;
    setNewProjectName(defaultProjectNameFromTitle(r?.title));
    setChoosingStudio(true);
    setLoadingProjects(true);
    try {
      const list = await listExistingStudioProjects();
      setExistingProjects(list);
    } finally {
      setLoadingProjects(false);
    }
  };

  const launchStudio = (mode: 'new' | 'existing', projectId?: string) => {
    const r = uiState.result;
    if (!r) return;
    stopPreviewAudio(false);
    send({
      type: 'CMD_OPEN_STUDIO',
      handoff: {
        captureId: r.captureId,
        mode,
        projectId,
        projectName: mode === 'new' ? newProjectName.trim() || 'Captured Beat' : undefined,
        requestedAt: new Date().toISOString(),
      },
    });
    setTimeout(() => {
      try {
        window.close();
      } catch {
        // Ignore outside popup window
      }
    }, 150);
  };

  const unsupported = getUnsupportedReason(tabInfo.url, tabInfo.id !== undefined);
  const activeTitle =
    uiState.sourceTitle && (uiState.phase === 'countdown' || uiState.phase === 'recording')
      ? uiState.sourceTitle
      : tabInfo.title;
  const activeHost = extractDomain(
    uiState.sourceUrl && (uiState.phase === 'countdown' || uiState.phase === 'recording')
      ? uiState.sourceUrl
      : tabInfo.url,
  );
  const result = uiState.result;

  return (
    <div
      style={{
        width: 356,
        padding: 15,
        fontFamily: "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif",
        background: '#10131a',
        color: '#f1f5f9',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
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
            fontSize: 11,
            fontWeight: 600,
            padding: '3px 9px',
            borderRadius: 9999,
            background:
              uiState.phase === 'recording'
                ? 'rgba(239,68,68,0.16)'
                : uiState.phase === 'countdown'
                  ? 'rgba(245,158,11,0.16)'
                  : 'rgba(255,255,255,0.06)',
            border: `1px solid ${
              uiState.phase === 'recording'
                ? 'rgba(239,68,68,0.45)'
                : uiState.phase === 'countdown'
                  ? 'rgba(245,158,11,0.45)'
                  : 'rgba(255,255,255,0.1)'
            }`,
            color:
              uiState.phase === 'recording'
                ? '#fca5a5'
                : uiState.phase === 'countdown'
                  ? '#fcd34d'
                  : '#94a3b8',
          }}
        >
          {uiState.phase === 'recording'
            ? 'Recording'
            : uiState.phase === 'countdown'
              ? 'Get Ready'
              : uiState.phase === 'result'
                ? choosingStudio
                  ? 'Choose Project'
                  : 'Captured'
                : 'Tab Recorder'}
        </span>
      </div>

      {/* Screen 1: Idle — Before Recording */}
      {uiState.phase === 'idle' && (
        <>
          <div
            style={{
              background: '#191b23',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 12,
              padding: 12,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 9,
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
              <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 2 }}>Source tab</div>
              <div
                data-testid="popup-tab-title"
                style={{
                  fontSize: 13.5,
                  fontWeight: 600,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={activeTitle}
              >
                {activeTitle}
              </div>
              <div style={{ fontSize: 11, color: '#64748b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {activeHost}
              </div>
            </div>
          </div>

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
            <button
              type="button"
              data-testid="popup-record-btn"
              onClick={handleRecordClick}
              style={{
                width: '100%',
                padding: '14px 16px',
                borderRadius: 14,
                border: '1px solid rgba(255,140,115,0.5)',
                background: 'linear-gradient(135deg, #ff6947 0%, #ff4726 100%)',
                color: '#ffffff',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 10,
                fontSize: 14,
                fontWeight: 700,
                boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28), 0 8px 20px rgba(255,86,52,0.32)',
              }}
            >
              <span
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: '50%',
                  background: '#ffffff',
                  boxShadow: '0 0 8px rgba(255,255,255,0.7)',
                }}
              />
              <span>Record Tab Audio</span>
            </button>
          )}
        </>
      )}

      {/* Screen 2A: Countdown */}
      {uiState.phase === 'countdown' && (
        <div
          style={{
            background: '#191b23',
            border: '1px solid rgba(245,158,11,0.35)',
            borderRadius: 14,
            padding: '22px 14px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 12,
            textAlign: 'center',
          }}
        >
          <div style={{ fontSize: 12, color: '#94a3b8' }}>
            Starting recording of <strong style={{ color: '#f1f5f9' }}>{activeHost}</strong>
          </div>
          <div
            data-testid="popup-countdown"
            style={{
              width: 68,
              height: 68,
              borderRadius: '50%',
              background: 'rgba(255,86,52,0.16)',
              border: '2px solid #ff5634',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 30,
              fontWeight: 800,
              color: '#ff6947',
              fontFamily: "'JetBrains Mono', ui-monospace, monospace",
            }}
          >
            {uiState.countdownLeft ?? 3}
          </div>
          <div style={{ fontSize: 11.5, color: '#94a3b8' }}>
            You can switch to the tab and press Play — recording will continue.
          </div>
          <button
            type="button"
            data-testid="popup-cancel-btn"
            onClick={() => send({ type: 'CMD_CANCEL_COUNTDOWN' })}
            style={{
              padding: '6px 16px',
              borderRadius: 9999,
              border: '1px solid rgba(255,255,255,0.15)',
              background: '#252832',
              color: '#f1f5f9',
              cursor: 'pointer',
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            Cancel
          </button>
        </div>
      )}

      {/* Screen 2B: Recording Live */}
      {uiState.phase === 'recording' && (
        <div
          style={{
            background: '#191b23',
            border: '1px solid rgba(239,68,68,0.45)',
            borderRadius: 14,
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: '50%',
                  background: '#ef4444',
                  boxShadow: '0 0 10px #ef4444',
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  fontSize: 12.5,
                  fontWeight: 600,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={activeTitle}
              >
                {activeTitle}
              </span>
            </div>
            <span
              data-testid="popup-elapsed"
              style={{
                fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                fontVariantNumeric: 'tabular-nums',
                fontSize: 13,
                fontWeight: 700,
                color: '#fca5a5',
              }}
            >
              {formatElapsed(uiState.elapsedSec)}
            </span>
          </div>

          {/* Live scrolling waveform bars */}
          <div
            data-testid="popup-live-waveform"
            style={{
              height: 44,
              background: '#0b0e15',
              border: '1px solid rgba(255,255,255,0.06)',
              borderRadius: 9,
              padding: '6px 8px',
              display: 'flex',
              alignItems: 'center',
              gap: 3,
            }}
          >
            {(uiState.liveWaveBars.length > 0
              ? uiState.liveWaveBars
              : new Array<number>(28).fill(0.06)
            ).map((val, idx) => (
              <span
                key={idx}
                style={{
                  flex: 1,
                  height: `${Math.max(10, Math.min(100, Math.round(val * 100)))}%`,
                  borderRadius: 2,
                  background: val > 0.72 ? '#ff5634' : '#2dd4ff',
                  transition: 'height 80ms linear',
                }}
              />
            ))}
          </div>

          {uiState.silentWarning && (
            <div
              style={{
                fontSize: 11,
                color: '#fbbf24',
                background: 'rgba(245,158,11,0.12)',
                border: '1px solid rgba(245,158,11,0.3)',
                borderRadius: 8,
                padding: '6px 9px',
              }}
            >
              Tab is quiet right now — press Play in the tab whenever you are ready.
            </div>
          )}

          <button
            type="button"
            data-testid="popup-stop-btn"
            onClick={() => send({ type: 'CMD_STOP_RECORD' })}
            style={{
              width: '100%',
              padding: '12px 14px',
              borderRadius: 12,
              border: '1px solid rgba(252,165,165,0.45)',
              background: 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)',
              color: '#ffffff',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 9,
              fontSize: 13.5,
              fontWeight: 700,
            }}
          >
            <span style={{ width: 11, height: 11, borderRadius: 2, background: '#ffffff' }} />
            <span>Stop Recording</span>
          </button>
        </div>
      )}

      {/* Screen 3: Recording Completed (Result) */}
      {uiState.phase === 'result' && result && !choosingStudio && (
        <div
          data-testid="popup-result-screen"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 11,
          }}
        >
          <div
            style={{
              background: '#191b23',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 12,
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={result.title}
              >
                {result.title}
              </div>
              <span
                data-testid="popup-result-duration"
                style={{
                  fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                  fontSize: 11.5,
                  color: '#94a3b8',
                  flexShrink: 0,
                }}
              >
                {formatElapsed(previewPlaying ? previewSec : result.durationSec)} /{' '}
                {formatElapsed(result.durationSec)}
              </span>
            </div>

            <ResultWaveform
              bars={result.waveformBars}
              progress={result.durationSec > 0 ? previewSec / result.durationSec : 0}
              onSeek={(frac) => {
                const target = frac * result.durationSec;
                playOffsetRef.current = target;
                setPreviewSec(target);
                if (previewPlaying) {
                  void startPreviewFromOffset(result, target);
                }
              }}
            />

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                data-testid="popup-preview-play-btn"
                onClick={() => void togglePreviewPlay()}
                style={{
                  padding: '6px 14px',
                  borderRadius: 9999,
                  border: '1px solid rgba(45,212,255,0.5)',
                  background: previewPlaying ? 'rgba(255,86,52,0.18)' : 'rgba(45,212,255,0.15)',
                  color: previewPlaying ? '#ffb4a4' : '#7ee7ff',
                  cursor: 'pointer',
                  fontSize: 12,
                  fontWeight: 700,
                }}
              >
                {previewPlaying ? 'Pause' : 'Preview Play'}
              </button>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {result.bpm !== undefined && (
                  <span
                    data-testid="popup-result-bpm"
                    style={{
                      fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                      fontSize: 11,
                      fontWeight: 600,
                      padding: '3px 8px',
                      borderRadius: 9999,
                      background: 'rgba(45,212,255,0.14)',
                      color: '#7ee7ff',
                      border: '1px solid rgba(45,212,255,0.35)',
                    }}
                  >
                    {result.bpm.toFixed(1)} BPM
                  </span>
                )}
                {result.key && (
                  <span
                    data-testid="popup-result-key"
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      padding: '3px 8px',
                      borderRadius: 9999,
                      background: 'rgba(183,109,255,0.16)',
                      color: '#ddb7ff',
                      border: '1px solid rgba(183,109,255,0.35)',
                    }}
                  >
                    {result.key} {result.scale ?? ''}
                  </span>
                )}
              </div>
            </div>

            {result.analysisNote && (
              <div data-testid="popup-analysis-note" style={{ fontSize: 11, color: '#94a3b8' }}>
                {result.analysisNote}
              </div>
            )}
          </div>

          {/* Strictly two primary actions */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              type="button"
              data-testid="popup-open-editor-btn"
              onClick={() => {
                stopPreviewAudio(false);
                send({ type: 'CMD_OPEN_EDITOR', captureId: result.captureId });
                setTimeout(() => {
                  try {
                    window.close();
                  } catch {
                    // Ignore outside popup window
                  }
                }, 150);
              }}
              style={{
                padding: '11px 10px',
                borderRadius: 11,
                border: '1px solid rgba(45,212,255,0.45)',
                background: '#191b23',
                color: '#7ee7ff',
                cursor: 'pointer',
                fontSize: 12.5,
                fontWeight: 700,
              }}
            >
              Open in Editor
            </button>

            <button
              type="button"
              data-testid="popup-open-studio-btn"
              onClick={() => void openStudioPicker()}
              style={{
                padding: '11px 10px',
                borderRadius: 11,
                border: '1px solid rgba(255,140,115,0.5)',
                background: 'linear-gradient(135deg, #ff6947 0%, #ff4726 100%)',
                color: '#ffffff',
                cursor: 'pointer',
                fontSize: 12.5,
                fontWeight: 700,
              }}
            >
              Open in Studio
            </button>
          </div>

          <button
            type="button"
            data-testid="popup-record-again-btn"
            onClick={() => {
              stopPreviewAudio(true);
              send({ type: 'CMD_RECORD_AGAIN' });
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 7,
              width: '100%',
              background: '#171922',
              border: '1px solid rgba(148, 163, 184, 0.25)',
              borderRadius: 10,
              color: '#cbd5e1',
              cursor: 'pointer',
              fontSize: 12,
              fontWeight: 600,
              padding: '8px 12px',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: '#ef4444',
                flexShrink: 0,
              }}
            />
            <span>Record Another Clip</span>
          </button>
        </div>
      )}

      {/* Screen 4: Open in Studio Destination Chooser */}
      {uiState.phase === 'result' && result && choosingStudio && (
        <div
          data-testid="popup-studio-destination"
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <button
              type="button"
              onClick={() => setChoosingStudio(false)}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#94a3b8',
                cursor: 'pointer',
                fontSize: 12,
                padding: 0,
              }}
            >
              ← Back
            </button>
            <span style={{ fontSize: 11, color: '#94a3b8' }}>
              {formatElapsed(result.durationSec)}
              {result.bpm ? ` · ${result.bpm.toFixed(0)} BPM` : ''}
            </span>
          </div>

          <div
            style={{
              background: '#191b23',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 12,
              padding: 11,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 700, color: '#f1f5f9' }}>New Project</div>
            <input
              type="text"
              data-testid="popup-new-project-name"
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              placeholder="Project name..."
              style={{
                background: '#0b0e15',
                border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: 8,
                color: '#f1f5f9',
                padding: '7px 10px',
                fontSize: 12.5,
              }}
            />
            <button
              type="button"
              data-testid="popup-studio-new-btn"
              onClick={() => launchStudio('new')}
              style={{
                padding: '9px 12px',
                borderRadius: 10,
                border: '1px solid rgba(255,140,115,0.45)',
                background: 'linear-gradient(135deg, #ff6947 0%, #ff4726 100%)',
                color: '#ffffff',
                cursor: 'pointer',
                fontSize: 12.5,
                fontWeight: 700,
              }}
            >
              Create &amp; Open in Studio
            </button>
          </div>

          <div
            style={{
              background: '#191b23',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 12,
              padding: 11,
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 700, color: '#f1f5f9' }}>Existing Project</div>
            {loadingProjects ? (
              <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Loading projects…</div>
            ) : existingProjects.length === 0 ? (
              <div style={{ fontSize: 11.5, color: '#64748b' }}>
                No existing projects saved yet.
              </div>
            ) : (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  maxHeight: 156,
                  overflowY: 'auto',
                }}
              >
                {existingProjects.map((proj) => (
                  <button
                    key={proj.id}
                    type="button"
                    data-testid={`popup-existing-project-${proj.id}`}
                    onClick={() => launchStudio('existing', proj.id)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '8px 10px',
                      borderRadius: 9,
                      border: '1px solid rgba(255,255,255,0.08)',
                      background: '#12141c',
                      color: '#f1f5f9',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {proj.name}
                    </span>
                    <span style={{ fontSize: 10.5, color: '#94a3b8', flexShrink: 0 }}>
                      Add clip →
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {uiState.lastError && (
        <div
          data-testid="popup-error-banner"
          style={{
            fontSize: 11.5,
            color: '#fca5a5',
            background: 'rgba(239,68,68,0.12)',
            border: '1px solid rgba(239,68,68,0.32)',
            borderRadius: 8,
            padding: '7px 10px',
          }}
        >
          {uiState.lastError.message}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Popup />
  </StrictMode>,
);
