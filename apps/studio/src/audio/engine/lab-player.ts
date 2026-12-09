import { getAudioContext } from './context.js';
import { createMasterChain } from './master.js';

export interface LabLoopRegion {
  startSec: number;
  endSec: number;
}

export interface LabPlayOptions {
  offsetSec?: number;
  region?: LabLoopRegion | null;
  loopRegion: boolean;
  onPosition?: (sec: number) => void;
  onEnded?: () => void;
}

export class LabPlayer {
  private source: AudioBufferSourceNode | null = null;
  private rafId: number | null = null;
  private playing = false;
  private startCtxTime = 0;
  private startOffsetSec = 0;
  private pausedAtSec = 0;
  private durationSec = 0;
  private loopActive = false;
  private loopStartSec = 0;
  private loopEndSec = 0;
  private activeBuffer: AudioBuffer | null = null;
  private activeTarget: AudioNode | null = null;
  private onPositionCb?: (sec: number) => void;
  private onEndedCb?: () => void;

  isPlaying(): boolean {
    return this.playing;
  }

  getPositionSec(): number {
    if (!this.playing) return this.pausedAtSec;
    const ctx = getAudioContext();
    const elapsed = Math.max(0, ctx.currentTime - this.startCtxTime);

    if (this.loopActive && this.loopEndSec > this.loopStartSec) {
      const loopLen = this.loopEndSec - this.loopStartSec;
      if (this.startOffsetSec < this.loopStartSec) {
        const preLen = this.loopStartSec - this.startOffsetSec;
        if (elapsed < preLen) return this.startOffsetSec + elapsed;
        return this.loopStartSec + ((elapsed - preLen) % loopLen);
      }
      return this.loopStartSec + (((this.startOffsetSec - this.loopStartSec) + elapsed) % loopLen);
    }

    return Math.min(this.durationSec, this.startOffsetSec + elapsed);
  }

  play(buffer: AudioBuffer, targetNode: AudioNode, opts: LabPlayOptions): void {
    this.stopSourceOnly();

    const ctx = getAudioContext();
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(targetNode);

    const hasValidRegion =
      Boolean(opts.region) && opts.region!.endSec - opts.region!.startSec > 0.005;
    const loopActive = opts.loopRegion && hasValidRegion;

    let offset = opts.offsetSec ?? this.pausedAtSec;
    if (offset < 0 || offset >= buffer.duration - 0.002) {
      offset = 0;
    }
    if (loopActive && opts.region) {
      if (offset < opts.region.startSec || offset >= opts.region.endSec) {
        offset = opts.region.startSec;
      }
      src.loop = true;
      src.loopStart = Math.max(0, opts.region.startSec);
      src.loopEnd = Math.min(buffer.duration, opts.region.endSec);
    }

    const startTime = ctx.currentTime;
    this.source = src;
    this.activeBuffer = buffer;
    this.activeTarget = targetNode;
    this.durationSec = buffer.duration;
    this.startCtxTime = startTime;
    this.startOffsetSec = offset;
    this.pausedAtSec = offset;
    this.loopActive = loopActive;
    this.loopStartSec = loopActive && opts.region ? src.loopStart : 0;
    this.loopEndSec = loopActive && opts.region ? src.loopEnd : 0;
    this.playing = true;
    this.onPositionCb = opts.onPosition;
    this.onEndedCb = opts.onEnded;

    src.onended = () => {
      if (this.source === src) {
        this.stopRafOnly();
        this.source.disconnect();
        this.source = null;
        this.playing = false;
        this.pausedAtSec = 0;
        this.onPositionCb?.(0);
        this.onEndedCb?.();
      }
    };

    src.start(startTime, offset);
    this.startRaf();
  }

  updateLoop(loopRegion: boolean, region?: LabLoopRegion | null): void {
    const hasValid = Boolean(region) && region!.endSec - region!.startSec > 0.005;
    const nextActive = loopRegion && hasValid;
    if (this.source && this.playing) {
      if (nextActive && region) {
        const pos = this.getPositionSec();
        if (pos < region.startSec || pos >= region.endSec) {
          if (this.activeBuffer && this.activeTarget) {
            this.play(this.activeBuffer, this.activeTarget, {
              offsetSec: region.startSec,
              region,
              loopRegion: true,
              onPosition: this.onPositionCb,
              onEnded: this.onEndedCb,
            });
            return;
          }
        }
        this.source.loop = true;
        this.source.loopStart = Math.max(0, region.startSec);
        this.source.loopEnd = Math.min(this.durationSec, region.endSec);
        this.loopActive = true;
        this.loopStartSec = this.source.loopStart;
        this.loopEndSec = this.source.loopEnd;
      } else {
        this.source.loop = false;
        this.loopActive = false;
        this.loopStartSec = 0;
        this.loopEndSec = 0;
      }
    }
  }

  pause(): number {
    if (!this.playing) return this.pausedAtSec;
    const pos = this.getPositionSec();
    this.stopSourceOnly();
    this.playing = false;
    this.pausedAtSec = pos;
    this.onPositionCb?.(pos);
    return pos;
  }

  stop(resetToSec = 0): number {
    this.stopSourceOnly();
    this.playing = false;
    this.pausedAtSec = Math.max(0, resetToSec);
    this.onPositionCb?.(this.pausedAtSec);
    return this.pausedAtSec;
  }

  seek(sec: number, opts?: Omit<LabPlayOptions, 'offsetSec'>): void {
    const clamped = Math.max(0, sec);
    this.pausedAtSec = clamped;
    if (this.playing && this.activeBuffer && this.activeTarget && opts) {
      this.play(this.activeBuffer, this.activeTarget, { ...opts, offsetSec: clamped });
    } else {
      this.onPositionCb?.(clamped);
    }
  }

  private startRaf(): void {
    this.stopRafOnly();
    const tick = () => {
      if (!this.playing) return;
      this.onPositionCb?.(this.getPositionSec());
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopRafOnly(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private stopSourceOnly(): void {
    this.stopRafOnly();
    if (this.source) {
      const s = this.source;
      this.source = null;
      s.onended = null;
      try {
        s.stop();
      } catch {
        // Ignore already stopped
      }
      s.disconnect();
    }
  }
}

export async function renderLabRegionOffline(
  channels: readonly Float32Array[],
  sampleRate: number,
  region: LabLoopRegion,
  renderDurationSec: number,
  masterGainDb = 0,
): Promise<AudioBuffer> {
  const numChannels = Math.max(1, Math.min(2, channels.length));
  const length = Math.max(1, Math.ceil(renderDurationSec * sampleRate));
  const offline = new OfflineAudioContext(2, length, sampleRate);
  const master = createMasterChain(offline, undefined, masterGainDb, offline.destination);

  const srcLen = channels[0]?.length ?? 1;
  const buf = offline.createBuffer(numChannels, srcLen, sampleRate);
  for (let ch = 0; ch < numChannels; ch++) {
    buf.copyToChannel(new Float32Array(channels[ch]!), ch);
  }

  const src = offline.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  src.loopStart = Math.max(0, region.startSec);
  src.loopEnd = Math.min(srcLen / sampleRate, region.endSec);
  src.connect(master.moduleBus);
  src.start(0, src.loopStart);

  const rendered = await offline.startRendering();
  master.dispose();
  return rendered;
}
