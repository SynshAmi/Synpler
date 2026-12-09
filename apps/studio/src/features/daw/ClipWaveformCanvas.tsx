import { useEffect, useRef } from 'react';
import { deserializePeaks, type PeaksData } from '../../audio/dsp/peaks.js';
import { readPeaksBytes } from '../../storage/opfs.js';

const peaksMemCache = new Map<string, PeaksData>();

interface ClipWaveformCanvasProps {
  projectId: string;
  assetId: string;
  durationSec: number;
  sourceStartSec: number;
  sourceEndSec: number;
  reverse: boolean;
  widthPx: number;
  heightPx: number;
  color: string;
}

export function ClipWaveformCanvas({
  projectId,
  assetId,
  durationSec,
  sourceStartSec,
  sourceEndSec,
  reverse,
  widthPx,
  heightPx,
  color,
}: ClipWaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;

    const w = Math.max(8, Math.round(widthPx));
    const h = Math.max(16, Math.round(heightPx));
    canvas.width = w;
    canvas.height = h;

    const draw = (peaks: PeaksData | null) => {
      if (cancelled) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      const mid = h / 2;

      if (!peaks || durationSec <= 0) {
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(0, mid);
        ctx.lineTo(w, mid);
        ctx.stroke();
        return;
      }

      const startRatio = Math.max(0, Math.min(1, sourceStartSec / durationSec));
      const endRatio = Math.max(startRatio + 0.001, Math.min(1, sourceEndSec / durationSec));
      const startB = Math.floor(startRatio * peaks.bucketCount);
      const endB = Math.max(startB + 1, Math.floor(endRatio * peaks.bucketCount));
      const spanB = endB - startB;

      ctx.fillStyle = color;
      ctx.globalAlpha = 0.72;
      for (let x = 0; x < w; x++) {
        const frac = reverse ? 1 - x / w : x / w;
        const b = Math.min(peaks.bucketCount - 1, Math.max(0, startB + Math.floor(frac * spanB)));
        const idx = b * peaks.channels * 2;
        const mn = peaks.data[idx]! / 32767;
        const mx = peaks.data[idx + 1]! / 32767;
        const yTop = mid - mx * (mid - 2);
        const yBot = mid - mn * (mid - 2);
        ctx.fillRect(x, yTop, 1, Math.max(1, yBot - yTop));
      }
      ctx.globalAlpha = 1;
    };

    const key = `${projectId}:${assetId}`;
    const cached = peaksMemCache.get(key);
    if (cached) {
      draw(cached);
    } else {
      void readPeaksBytes(projectId, assetId).then((bytes) => {
        if (bytes) {
          const parsed = deserializePeaks(bytes);
          peaksMemCache.set(key, parsed);
          draw(parsed);
        } else {
          draw(null);
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [projectId, assetId, durationSec, sourceStartSec, sourceEndSec, reverse, widthPx, heightPx, color]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: '100%', height: '100%', display: 'block', pointerEvents: 'none' }}
    />
  );
}
