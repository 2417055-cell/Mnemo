import type { SectionProps } from '../section-props';
import { Panel, Stat, Badge, timeAgo, percent, Empty } from '../ui';

export default function Overview({ snap, go }: SectionProps) {
  const { state, stats, lifecycle, llm } = snap;
  const active = state.memories.filter((m) => m.status === 'active');
  const categoryCounts = snap.categories
    .map((category) => ({ category, count: state.memories.filter((m) => m.category === category).length }))
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count);
  const maxCategory = Math.max(1, ...categoryCounts.map((c) => c.count));
  const recent = [...state.decisions].reverse().slice(0, 10);

  return (
    <>
      <div className="banner info inline" style={{ justifyContent: 'space-between' }}>
        <span>
          Start with the agent: say a fact, ask a question later, and watch Mnemo store and retrieve it with a visible
          memory activity trail.
        </span>
        <button className="btn primary small" onClick={() => go('chat')}>Open Agent Chat</button>
      </div>

      <div className="grid cols-4">
        <Stat label="Active memories" value={stats.active} hint={`${stats.total} total stored`} />
        <Stat label="Needs confirmation" value={stats.pending} hint="Contradictions waiting for you" />
        <Stat label="Verified deletions" value={stats.verifiedDeletions} hint={`${stats.receipts} receipts`} />
        <Stat label="Average confidence" value={stats.avgConfidence.toFixed(2)} hint={`${stats.explicit} explicit · ${stats.inferred} inferred`} />
      </div>

      <div className="split">
        <Panel title="Memory lifecycle" sub="Live counts from the store">
          <div className="grid cols-3">
            <Stat label="Current" value={stats.active} />
            <Stat label="Historical" value={stats.superseded} hint="Superseded, kept for history" />
            <Stat label="Expired" value={lifecycle.expired.length} hint="Temporary memories past expiry" />
          </div>
          <div className="stack" style={{ marginTop: 14 }}>
            <div className="inline">
              <Badge tone="warn">{lifecycle.stale.length} stale, not verified for 90+ days</Badge>
              <Badge tone="info">{lifecycle.expiringSoon.length} expiring in 3 days</Badge>
              <Badge tone="violet">{lifecycle.redundant.length} redundant pairs</Badge>
            </div>
            <div className="chips">
              <button className="btn small" onClick={() => go('forgetting')}>Open Forgetting Centre</button>
              <button className="btn small" onClick={() => go('timeline')}>Open Timeline</button>
              <button className="btn small" onClick={() => go('chat')}>Ask memory as an agent</button>
            </div>
          </div>
        </Panel>

        <Panel title="System status">
          <div className="stack">
            <div className="inline">
              <Badge tone={llm.mode === 'llm' ? 'good' : 'warn'}>
                {llm.mode === 'llm' ? 'Live AI active' : 'Deterministic mode'}
              </Badge>
              {llm.mode === 'llm' ? <span className="mono-sm">{llm.model}</span> : null}
            </div>
            <p className="small muted">
              {llm.mode === 'llm'
                ? `${llm.provider === 'gemini' ? 'Gemini' : 'The configured model'} writes answers and extracts new text from the memories this agent may read. Retrieved memories are still scored by the local deterministic engine, and the firewall is applied before any memory reaches the model.`
                : `GEMINI_API_KEY is not set. Answers and extraction use local rules and every item is labelled deterministic. Nothing is presented as AI output.`}
            </p>
            <table className="table">
              <tbody>
                <tr><td className="dim">Memory agents</td><td className="right">{state.agents.length}</td></tr>
                <tr><td className="dim">Stored conversations</td><td className="right">{stats.conversations}</td></tr>
                <tr><td className="dim">Chat turns</td><td className="right">{stats.chatTurns}</td></tr>
                <tr><td className="dim">Access log entries</td><td className="right">{state.accessLogs.length}</td></tr>
                <tr><td className="dim">Blocked reads</td><td className="right">{state.accessLogs.filter((l) => !l.allowed).length}</td></tr>
                <tr><td className="dim">Open permission requests</td><td className="right">{state.permissionRequests.filter((r) => r.status === 'pending').length}</td></tr>
                <tr><td className="dim">Stored memory tokens (est.)</td><td className="right">{stats.tokensStored}</td></tr>
                <tr><td className="dim">Workspace</td><td className="right mono-sm">{snap.principal.kind === 'account' ? snap.principal.email : 'shared demo'}</td></tr>
              </tbody>
            </table>
          </div>
        </Panel>
      </div>

      <div className="split">
        <Panel title="Recent activity" sub="Decisions made by the orchestrator">
          {recent.length === 0 ? (
            <Empty>No activity yet. Add a memory in the Memory Vault.</Empty>
          ) : (
            <div className="stack">
              {recent.map((decision) => (
                <div key={decision.id} className="timeline-row">
                  <div className="timeline-date">{timeAgo(decision.at)}</div>
                  <div>
                    <div className="inline">
                      <Badge tone="info">{decision.type.replace('_', ' ')}</Badge>
                      <span className="dim mono-sm">{decision.actorId}</span>
                    </div>
                    <div className="small" style={{ marginTop: 4 }}>{decision.summary}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel title="Memories by category" sub={`${active.length} current`}>
          {categoryCounts.length === 0 ? (
            <Empty>No memories yet.</Empty>
          ) : (
            <div className="stack">
              {categoryCounts.map(({ category, count }) => (
                <div key={category}>
                  <div className="inline" style={{ justifyContent: 'space-between' }}>
                    <span className="small">{category}</span>
                    <span className="dim small">{count}</span>
                  </div>
                  <div className="bar">
                    <span style={{ width: percent(count / maxCategory, 0) }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
