declare module 'signalsmith-stretch' {
  export interface SignalsmithStretchSchedule {
    active?: boolean;
    output?: number;
    input?: number;
    rate?: number;
    semitones?: number;
    tonalityLimit?: number;
  }

  export interface SignalsmithStretchNode {
    addBuffers(channels: Float32Array[]): Promise<void>;
    schedule(params: SignalsmithStretchSchedule): void;
    connect(destination: AudioNode): void;
    disconnect(): void;
  }

  export default function SignalsmithStretch(
    ctx: BaseAudioContext,
  ): Promise<SignalsmithStretchNode>;
}
