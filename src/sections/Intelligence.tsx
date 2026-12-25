import { useState } from 'react';
import { api } from '../api';
import type { SectionProps } from '../section-props';
import { Panel, Badge, Banner, Empty, MemoryRow, ConfidenceBar, statusTone } from '../ui';
import { shortDate } from '../../shared/utils';

export default function Intelligence({ snap, setSnap, notify }: SectionProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = snap.state.memories.filter((m) => m.status === 'pending_review');
  const explicit = snap.state.memories.filter((m) => m.origin === 'explicit').length;
  const inferred = snap.state.memories.filter((m) => m.origin === 'inferred').length;
  const detail = snap.state.memories.find((m) => m.id === selected) ?? snap.state.memories[0] ?? null;
  const conflicts = snap.state.decisions.filter((d) => ['ask_confirmation', 'supersede', 'merge_duplicate', 'confirm_accept', 'confirm_reject'].includes(d.type)).reverse().slice(0, 12);

  const decide = async (memoryId: string, accept: boolean) => {
    setBusy(true);
    try {
      const result = await api.confirmConflict(memoryId, accept);
      setSnap(result.state);
      notify(result.outcome.message);
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const confidenceBuckets = [
    { label: '0.80 – 1.00', test: (v: number) => v >= 0.8 },
    { label: '0.60 – 0.79', test: (v: number) => v >= 0.6 && v < 0.8 },
    { label: 'below 0.60', test: (v: number) => v < 0.6 },
  ];

  return (
    <>
      <Panel
        title="Contradictions waiting for you"
        sub="Protected memories are never overwritten silently"
        right={<Badge tone={pending.length > 0 ? 'warn' : 'good'}>{pending.length} open</Badge>}
      >
        {pending.length === 0 ? (
          <Empty>No open contradictions. New conflicting statements will appear here for confirmation.</Empty>
        ) : (
          <div className="stack">
            {pending.map((memory) => {
              const target = memory.pendingConflict ? snap.state.memories.find((m) => m.id === memory.pendingConflict!.targetId) : undefined;
              return (
                <div key={memory.id} className="memory">
                  <div className="top">
                    <Badge tone="warn">{memory.pendingConflict?.type.replace('_', ' ')}</Badge>
                    <Badge>similarity {memory.pendingConflict?.similarity.toFixed(2)}</Badge>
                    <span className="dim mono-sm">{memory.subject}</span>
                  </div>
                  <div className="content">New: {memory.content}</div>
                  {target ? <div className="small muted">Current: {target.content}</div> : null}
                  <div className="small" style={{ color: 'var(--warn)' }}>{memory.pendingConflict?.reason}</div>
                  <div className="actions">
                    <button className="btn primary small" onClick={() => void decide(memory.id, true)} disabled={busy}>
                      Confirm change
                    </button>
                    <button className="btn danger small" onClick={() => void decide(memory.id, false)} disabled={busy}>
                      Reject and keep current
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      <div className="split">
        <Panel title="Provenance explorer" sub="Why a memory exists and where it came from">
          <div className="stack">
            <select className="input" value={detail?.id ?? ''} onChange={(e) => setSelected(e.target.value)}>
              {snap.state.memories.map((m) => (
                <option key={m.id} value={m.id}>{m.content.slice(0, 70)}</option>
              ))}
            </select>
            {!detail ? (
              <Empty>No memory to inspect.</Empty>
            ) : (
              <>
                <MemoryRow memory={detail} />
                <table className="table">
                  <tbody>
                    <tr><td className="dim">Source kind</td><td className="right">{detail.source.kind}</td></tr>
                    <tr><td className="dim">Contributing agent</td><td className="right">{detail.source.agentId ?? 'owner'}</td></tr>
                    <tr><td className="dim">Evidence</td><td className="right">{detail.source.evidence ?? '—'}</td></tr>
                    <tr><td className="dim">Origin</td><td className="right">{detail.origin === 'explicit' ? 'direct user statement' : 'AI inference — not a confirmed fact'}</td></tr>
                    <tr><td className="dim">Created</td><td className="right">{shortDate(detail.createdAt)}</td></tr>
                    <tr><td className="dim">Last verified</td><td className="right">{detail.lastVerifiedAt ? shortDate(detail.lastVerifiedAt) : 'never'}</td></tr>
                    <tr><td className="dim">Access list</td><td className="right">{detail.allowedAgents === 'inherit' ? 'inherit from agent rules' : detail.allowedAgents.join(', ')}</td></tr>
                    <tr><td className="dim">Status</td><td className="right">{detail.status}</td></tr>
                  </tbody>
                </table>
                <div>
                  <div className="dim small" style={{ marginBottom: 4 }}>Stored rationale (latest version)</div>
                  <div className="small muted">{detail.versions[detail.versions.length - 1]?.rationale}</div>
                </div>
                {detail.relationships.length > 0 ? (
                  <div>
                    <div className="dim small" style={{ marginBottom: 4 }}>Relationships</div>
                    <div className="stack">
                      {detail.relationships.map((r, i) => (
                        <div key={`${r.type}-${i}`} className="inline">
                          <Badge tone="violet">{r.type.replace('_', ' ')}</Badge>
                          <span className="mono-sm">{r.targetId}</span>
                          {r.note ? <span className="small dim">{r.note}</span> : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </Panel>

        <div className="stack">
          <Panel title="Confidence engine">
            <div className="grid cols-2">
              <div>
                <div className="dim small">Explicit facts</div>
                <div style={{ fontSize: 24, fontWeight: 600 }}>{explicit}</div>
              </div>
              <div>
                <div className="dim small">Inferred</div>
                <div style={{ fontSize: 24, fontWeight: 600, color: 'var(--warn)' }}>{inferred}</div>
              </div>
            </div>
            <Banner tone="warn">
              Inferred memories stay labelled. The engine will not promote one to a user fact unless the user states it directly.
            </Banner>
            <div className="stack" style={{ marginTop: 12 }}>
              {confidenceBuckets.map((bucket) => {
                const list = snap.state.memories.filter((m) => bucket.test(m.confidence));
                return (
                  <div key={bucket.label}>
                    <div className="inline" style={{ justifyContent: 'space-between' }}>
                      <span className="small muted">{bucket.label}</span>
                      <span className="dim small">{list.length}</span>
                    </div>
                    {list.slice(0, 2).map((m) => (
                      <div key={m.id} style={{ marginTop: 4 }}>
                        <ConfidenceBar value={m.confidence} />
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </Panel>

          <Panel title="Conflict history" sub="Every resolution is recorded">
            {conflicts.length === 0 ? (
              <Empty>No conflict decisions yet.</Empty>
            ) : (
              <div className="stack">
                {conflicts.map((decision) => (
                  <div key={decision.id} className="inline">
                    <Badge tone={statusTone(decision.type === 'confirm_reject' ? 'expired' : 'active')}>{decision.type.replace('_', ' ')}</Badge>
                    <span className="small muted">{decision.summary}</span>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
