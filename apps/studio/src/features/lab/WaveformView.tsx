import { useCallback, useEffect, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin, { type Region } from 'wavesurfer.js/dist/plugins/regions.esm.js';
import { computePeaks, deserializePeaks, peaksToWaveSurferChannels } from '../../audio/dsp/peaks.js';
import { bufferCache } from '../../audio/engine/buffer-cache.js';
import { transportEngine } from '../../audio/engine/transport.js';
import type { Asset } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { readPeaksBytes } from '../../storage/opfs.js';

interface WaveformViewProps {
  projectId: string;
  asset: Asset;
  zoomPxPerSec: number; // 0 = fit container
  stereoView: boolean;
  showBeatGrid: boolean;
  showOnsets: boolean;
  region: { startSec: number; endSec: number } | null;
  onRegionChange: (next: { startSec: number; endSec: number } | null) => void;
}

export function WaveformView({
  projectId,
  asset,
  zoomPxPerSec,
  stereoView,
  showBeatGrid,
  showOnsets,
  region,
  onRegionChange,
}: WaveformViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionsPluginRef = useRef<ReturnType<typeof RegionsPlugin.create> | null>(null);
  const activeRegionRef = useRef<Region | null>(null);
  const suppressRegionEmitRef = useRef(false);
  const onRegionChangeRef = useRef(onRegionChange);
  onRegionChangeRef.current = onRegionChange;

  const [wsReady, setWsReady] = useState(false);
  const wsLoadedRef = useRef(false);
  const [finePeaks, setFinePeaks] = useState<Float32Array[] | null>(null);

  const labPositionSec = useStudioStore((s) => s.ui.labPositionSec);

  const drawOverlay = useCallback(() => {
    const canvas = overlayCanvasRef.current;
    const ws = wsRef.current;
    if (!canvas || !ws) return;

    const wrapper = ws.getWrapper();
    const width = Math.max(1, wrapper.clientWidth);
    const height = Math.max(1, wrapper.clientHeight);
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const dur = Math.max(0.001, asset.durationSec);
    const scrollLeft = ws.getScroll();
    const viewW = ws.getWidth();
    const visibleStartSec = (scrollLeft / width) * dur;
    const visibleEndSec = ((scrollLeft + viewW) / width) * dur;

    if (showBeatGrid && asset.analysis?.beatsSec) {
      const firstDownbeat = asset.analysis.firstDownbeatSec ?? asset.analysis.beatsSec[0] ?? 0;
      for (let i = 0; i < asset.analysis.beatsSec.length; i++) {
        const t = asset.analysis.beatsSec[i]!;
        if (t < visibleStartSec - 0.1 || t > visibleEndSec + 0.1) continue;
        const x = (t / dur) * width;
        const isDownbeat = Math.abs(t - firstDownbeat) < 0.02 || i % 4 === 0;
        ctx.strokeStyle = isDownbeat ? 'rgba(91, 141, 239, 0.7)' : 'rgba(91, 141, 239, 0.28)';
        ctx.lineWidth = isDownbeat ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
    }

    if (showOnsets && asset.analysis?.onsetsSec) {
      ctx.strokeStyle = 'rgba(245, 165, 36, 0.75)';
      ctx.lineWidth = 1;
      for (const t of asset.analysis.onsetsSec) {
        if (t < visibleStartSec - 0.1 || t > visibleEndSec + 0.1) continue;
        const x = (t / dur) * width;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, 12);
        ctx.stroke();
      }
    }
  }, [asset.analysis, asset.durationSec, showBeatGrid, showOnsets]);

  // Upgrade to finer peaks (32 frames/peak) when zoomed closely (~1px = 32 samples)
  useEffect(() => {
    let cancelled = false;
    setFinePeaks(null);
    if (zoomPxPerSec < 250) return;

    void bufferCache.getBuffer(projectId, asset).then((buf) => {
      if (cancelled) return;
      const chs: Float32Array[] = [];
      for (let i = 0; i < buf.numberOfChannels; i++) chs.push(buf.getChannelData(i));
      const p = computePeaks(chs, 32);
      setFinePeaks(peaksToWaveSurferChannels(p, !stereoView));
    });

    return () => {
      cancelled = true;
    };
  }, [projectId, asset, zoomPxPerSec, stereoView]);

  // Create/rebuild WaveSurfer instance when asset or stereoView changes
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    wsLoadedRef.current = false;
    setWsReady(false);

    const regionsPlugin = RegionsPlugin.create();
    regionsPluginRef.current = regionsPlugin;

    const splitChannels =
      stereoView && asset.channels === 2
        ? [
            { waveColor: '#48c9b0', progressColor: '#76e0cc' },
            { waveColor: '#3aa892', progressColor: '#66cfb9' },
          ]
        : undefined;

    const ws = WaveSurfer.create({
      container,
      height: stereoView && asset.channels === 2 ? 180 : 140,
      waveColor: '#48c9b0',
      progressColor: '#76e0cc',
      cursorColor: '#e9edf5',
      cursorWidth: 2,
      minPxPerSec: zoomPxPerSec,
      fillParent: true,
      autoScroll: true,
      autoCenter: false,
      interact: true,
      duration: asset.durationSec,
      peaks: [new Float32Array([0, 0])],
      splitChannels,
      plugins: [regionsPlugin],
    });
    wsRef.current = ws;

    // Attach canvas overlay inside WaveSurfer's scrollable wrapper
    const wrapper = ws.getWrapper();
    wrapper.style.position = 'relative';
    const canvas = document.createElement('canvas');
    canvas.style.position = 'absolute';
    canvas.style.top = '0';
    canvas.style.left = '0';
    canvas.style.pointerEvents = 'none';
    canvas.style.zIndex = '4';
    wrapper.appendChild(canvas);
    overlayCanvasRef.current = canvas;

    regionsPlugin.enableDragSelection({
      color: 'rgba(72, 201, 176, 0.22)',
      drag: true,
      resize: true,
    });

    const handleRegionSync = (reg: Region) => {
      // Keep single active selection region cleanly
      for (const r of regionsPlugin.getRegions()) {
        if (r.id !== reg.id) {
          r.remove();
        }
      }
      activeRegionRef.current = reg;
      if (suppressRegionEmitRef.current) return;
      onRegionChangeRef.current({
        startSec: Math.max(0, Number(reg.start.toFixed(4))),
        endSec: Math.min(asset.durationSec, Number(reg.end.toFixed(4))),
      });
    };

    regionsPlugin.on('region-created', handleRegionSync);
    regionsPlugin.on('region-updated', handleRegionSync);

    ws.on('interaction', (newTime) => {
      transportEngine.seekLab(newTime);
    });

    ws.on('scroll', () => drawOverlay());
    ws.on('zoom', () => drawOverlay());
    ws.on('redrawcomplete', () => drawOverlay());

    void (async () => {
      let wsPeaks: Float32Array[];
      const opfsPeaks = await readPeaksBytes(projectId, asset.id);
      if (disposed) return;

      if (opfsPeaks) {
        const parsed = deserializePeaks(opfsPeaks);
        wsPeaks = peaksToWaveSurferChannels(parsed, !stereoView);
      } else {
        const buf = await bufferCache.getBuffer(projectId, asset);
        if (disposed) return;
        const chs: Float32Array[] = [];
        for (let i = 0; i < buf.numberOfChannels; i++) chs.push(buf.getChannelData(i));
        wsPeaks = peaksToWaveSurferChannels(computePeaks(chs), !stereoView);
      }

      if (disposed) return;
      try {
        await ws.load('', wsPeaks, asset.durationSec);
      } catch {
        return;
      }
      if (disposed) return;
      wsLoadedRef.current = true;
      setWsReady(true);
      drawOverlay();
    })();

    return () => {
      disposed = true;
      wsLoadedRef.current = false;
      overlayCanvasRef.current = null;
      activeRegionRef.current = null;
      regionsPluginRef.current = null;
      wsRef.current = null;
      ws.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, asset.id, asset.channels, asset.durationSec, stereoView]);

  // Swap fine peaks when high zoom decoded them
  useEffect(() => {
    const ws = wsRef.current as (WaveSurfer & { replacePeaks?: (p: Float32Array[], d: number) => boolean }) | null;
    if (!ws || !wsReady || !wsLoadedRef.current || !finePeaks || !ws.getDecodedData()) return;
    ws.replacePeaks?.(finePeaks, asset.durationSec);
  }, [finePeaks, wsReady, asset.durationSec]);

  // Apply zoom changes cleanly
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || !wsReady || !wsLoadedRef.current || !ws.getDecodedData()) return;
    ws.zoom(zoomPxPerSec);
    drawOverlay();
  }, [zoomPxPerSec, wsReady, drawOverlay]);

  // Redraw overlay whenever analysis or overlay toggles change
  useEffect(() => {
    if (wsReady && wsLoadedRef.current) drawOverlay();
  }, [wsReady, drawOverlay, showBeatGrid, showOnsets, asset.analysis]);

  // Sync WaveSurfer playhead cursor to Lab audio clock position
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || !wsReady || !wsLoadedRef.current) return;
    ws.setTime(Math.max(0, Math.min(asset.durationSec, labPositionSec)));
  }, [labPositionSec, wsReady, asset.durationSec]);

  // Keep WaveSurfer Region synced when numeric inputs or state change
  useEffect(() => {
    const plugin = regionsPluginRef.current;
    const ws = wsRef.current;
    if (!plugin || !ws || !wsReady || !wsLoadedRef.current) return;

    const current = activeRegionRef.current;
    if (!region) {
      if (current) {
        suppressRegionEmitRef.current = true;
        current.remove();
        activeRegionRef.current = null;
        suppressRegionEmitRef.current = false;
      }
      return;
    }

    if (
      current &&
      Math.abs(current.start - region.startSec) < 0.002 &&
      Math.abs(current.end - region.endSec) < 0.002
    ) {
      return;
    }

    suppressRegionEmitRef.current = true;
    for (const r of plugin.getRegions()) r.remove();
    activeRegionRef.current = plugin.addRegion({
      start: region.startSec,
      end: region.endSec,
      color: 'rgba(72, 201, 176, 0.22)',
      drag: true,
      resize: true,
    });
    suppressRegionEmitRef.current = false;
  }, [region, wsReady]);

  return (
    <div
      data-testid="lab-waveform-container"
      style={{
        background: 'var(--bg-0)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-md)',
        padding: 10,
      }}
    >
      <div ref={containerRef} />
    </div>
  );
}
