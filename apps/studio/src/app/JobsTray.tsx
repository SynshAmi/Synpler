import { useState } from 'react';
import { useJobsStore } from '../jobs/registry.js';

export function JobsTray() {
  const { jobs, cancelJob, dismissJob, clearFinished } = useJobsStore();
  const [open, setOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const runningCount = jobs.filter((j) => j.status === 'running').length;
  const failedCount = jobs.filter((j) => j.status === 'failed').length;

  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        data-testid="jobs-tray-btn"
        title="Background audio tasks (analysis, stem separation, export)"
        style={{
          borderColor: failedCount > 0 ? 'var(--status-err)' : runningCount > 0 ? 'var(--accent-lab)' : undefined,
        }}
      >
        Tasks {runningCount > 0 ? `(${runningCount})` : jobs.length > 0 ? `(${jobs.length})` : ''}
      </button>

      {open && (
        <div
          data-testid="jobs-tray-panel"
          style={{
            position: 'absolute',
            right: 0,
            top: 'calc(100% + 6px)',
            width: 340,
            maxHeight: 380,
            overflow: 'auto',
            background: 'var(--bg-1)',
            border: '1px solid var(--border-strong)',
            borderRadius: 'var(--radius-md)',
            padding: 10,
            zIndex: 90,
            boxShadow: '0 12px 30px rgba(0,0,0,0.45)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <strong>Background Tasks</strong>
            {jobs.some((j) => j.status !== 'running') && (
              <button type="button" onClick={clearFinished} style={{ fontSize: 11, padding: '2px 6px' }}>
                Clear finished
              </button>
            )}
          </div>

          {jobs.length === 0 && (
            <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>No active or recent jobs.</div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {jobs.map((job) => (
              <div
                key={job.id}
                style={{
                  background: 'var(--bg-2)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-sm)',
                  padding: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 500, wordBreak: 'break-word' }}>{job.label}</span>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                    {job.status === 'running'
                      ? `${job.stage ? `${job.stage} · ` : ''}${job.progress !== undefined ? `${Math.round(job.progress * 100)}%` : 'running'}`
                      : job.status}
                  </span>
                </div>

                {job.status === 'running' && (
                  <div style={{ height: 4, background: 'var(--bg-0)', marginTop: 6, borderRadius: 2 }}>
                    <div
                      style={{
                        height: '100%',
                        width: `${Math.round((job.progress ?? 0.3) * 100)}%`,
                        background: 'var(--accent-lab)',
                        borderRadius: 2,
                      }}
                    />
                  </div>
                )}

                {job.error && (
                  <div style={{ marginTop: 6, color: 'var(--status-err)', fontSize: 12 }}>
                    <div>{job.error.message}</div>
                    {job.error.detail && (
                      <button
                        type="button"
                        onClick={() => setExpandedId(expandedId === job.id ? null : job.id)}
                        style={{ fontSize: 11, padding: '2px 6px', marginTop: 4 }}
                      >
                        {expandedId === job.id ? 'Hide detail' : 'Show detail'}
                      </button>
                    )}
                    {expandedId === job.id && job.error.detail && (
                      <pre style={{ fontSize: 11, whiteSpace: 'pre-wrap', color: 'var(--text-secondary)', marginTop: 4 }}>
                        {job.error.detail}
                      </pre>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  {job.status === 'running' && job.cancel && (
                    <button type="button" onClick={() => cancelJob(job.id)} style={{ fontSize: 11 }}>
                      Cancel
                    </button>
                  )}
                  {job.status === 'failed' && job.retry && (
                    <button type="button" onClick={job.retry} style={{ fontSize: 11 }}>
                      Retry
                    </button>
                  )}
                  {job.status === 'done' && job.actionLabel && job.onAction && (
                    <button type="button" onClick={job.onAction} style={{ fontSize: 11 }}>
                      {job.actionLabel}
                    </button>
                  )}
                  {job.status !== 'running' && (
                    <button type="button" onClick={() => dismissJob(job.id)} style={{ fontSize: 11 }}>
                      Dismiss
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
