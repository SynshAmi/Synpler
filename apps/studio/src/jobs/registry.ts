import { nanoid } from 'nanoid';
import { create } from 'zustand';

export type JobStatus = 'running' | 'done' | 'failed' | 'cancelled';

export interface Job {
  id: string;
  kind: string;
  label: string;
  status: JobStatus;
  progress?: number;
  stage?: string;
  startedAt: number;
  error?: { message: string; detail?: string };
  cancel?: () => void;
  retry?: () => void;
  actionLabel?: string;
  onAction?: () => void;
}

interface JobsStore {
  jobs: Job[];
  startJob: (input: {
    kind: string;
    label: string;
    progress?: number;
    stage?: string;
    cancel?: () => void;
  }) => string;
  updateJob: (id: string, patch: Partial<Omit<Job, 'id'>>) => void;
  completeJob: (id: string, opts?: { actionLabel?: string; onAction?: () => void }) => void;
  failJob: (id: string, message: string, detail?: string, retry?: () => void) => void;
  cancelJob: (id: string) => void;
  dismissJob: (id: string) => void;
  clearFinished: () => void;
}

export const useJobsStore = create<JobsStore>((set, get) => ({
  jobs: [],

  startJob: ({ kind, label, progress, stage, cancel }) => {
    const id = nanoid();
    set((s) => ({
      jobs: [
        {
          id,
          kind,
          label,
          status: 'running',
          progress,
          stage,
          startedAt: Date.now(),
          cancel,
        },
        ...s.jobs,
      ],
    }));
    return id;
  },

  updateJob: (id, patch) => {
    set((s) => ({
      jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)),
    }));
  },

  completeJob: (id, opts) => {
    set((s) => ({
      jobs: s.jobs.map((j) =>
        j.id === id
          ? {
              ...j,
              status: 'done',
              progress: 1,
              cancel: undefined,
              actionLabel: opts?.actionLabel,
              onAction: opts?.onAction,
            }
          : j,
      ),
    }));
  },

  failJob: (id, message, detail, retry) => {
    set((s) => ({
      jobs: s.jobs.map((j) =>
        j.id === id
          ? {
              ...j,
              status: 'failed',
              cancel: undefined,
              error: { message, detail },
              retry,
            }
          : j,
      ),
    }));
  },

  cancelJob: (id) => {
    const job = get().jobs.find((j) => j.id === id);
    job?.cancel?.();
    set((s) => ({
      jobs: s.jobs.map((j) =>
        j.id === id ? { ...j, status: 'cancelled', cancel: undefined } : j,
      ),
    }));
  },

  dismissJob: (id) => {
    set((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) }));
  },

  clearFinished: () => {
    set((s) => ({ jobs: s.jobs.filter((j) => j.status === 'running') }));
  },
}));
