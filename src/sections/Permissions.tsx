import { useState } from 'react';
import { api } from '../api';
import type { SectionProps } from '../section-props';
import type { Agent, MemoryCategory } from '../../shared/types';
import { Panel, Badge, Banner, Empty, Field, timeAgo } from '../ui';

function allowed(agent: Agent, category: MemoryCategory): boolean {
  if (agent.role === 'owner') return true;
  if (agent.suspended) return false;
  if (agent.permissions.deniedCategories.includes(category)) return false;
  if (agent.permissions.categories === 'all') return true;
  return agent.permissions.categories.includes(category);
}

export default function Permissions({ snap, setSnap, notify }: SectionProps) {
  const [busy, setBusy] = useState(false);
  const [requestAgent, setRequestAgent] = useState('agent.research');
  const [requestCategory, setRequestCategory] = useState<MemoryCategory>('career');
  const [requestReason, setRequestReason] = useState('Needs career context to compare job options.');
  const agents = snap.state.agents;
  const pendingRequests = snap.state.permissionRequests.filter((r) => r.status === 'pending');
  const logs = [...snap.state.accessLogs].reverse().slice(0, 30);

  const toggleCategory = async (agent: Agent, category: MemoryCategory) => {
    if (agent.role === 'owner') {
      notify('Owner permissions cannot be changed.', true);
      return;
    }
    const current = agent.permissions.categories;
    const categories =
      current === 'all'
        ? snap.categories.filter((c) => c !== category)
        : current.includes(category)
          ? current.filter((c) => c !== category)
          : [...current, category];
    setBusy(true);
    try {
      const result = await api.setPermissions(agent.id, { categories });
      setSnap(result.state);
      notify(`Permissions saved for ${agent.name}. Approval recorded in the audit log.`);
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const toggleExplicitOnly = async (agent: Agent) => {
    setBusy(true);
    try {
      const result = await api.setPermissions(agent.id, {
        allowExplicitOnly: !agent.permissions.allowExplicitOnly,
      });
      setSnap(result.state);
      notify(`Updated ${agent.name}.`);
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const requestAccess = async () => {
    setBusy(true);
    try {
      const result = await api.requestPermission({
        agentId: requestAgent,
        category: requestCategory,
        reason: requestReason,
      });
      setSnap(result.state);
      notify('Request created. It waits for your approval.');
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const decide = async (id: string, approve: boolean) => {
    setBusy(true);
    try {
      const result = await api.decidePermission(id, approve);
      setSnap(result.state);
      notify(approve ? 'Permission granted and logged.' : 'Request rejected.');
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="grid cols-2">
        {agents.map((agent) => (
          <Panel
            key={agent.id}
            title={agent.name}
            sub={agent.role.replace('_', ' ')}
            right={
              <>
                {agent.role === 'owner' ? <Badge tone="info">full access</Badge> : null}
                {agent.permissions.allowExplicitOnly ? <Badge tone="violet">explicit only</Badge> : null}
                {agent.suspended ? <Badge tone="bad">suspended</Badge> : null}
              </>
            }
          >
            <div className="stack">
              <p className="small muted">{agent.description}</p>
              <div className="dim small">Category access</div>
              <div className="chips">
                {snap.categories.map((category) => {
                  const on = allowed(agent, category);
                  return (
                    <button
                      key={category}
                      className="btn small"
                      onClick={() => void toggleCategory(agent, category)}
                      disabled={busy || agent.role === 'owner'}
                      style={{
                        borderColor: on ? 'rgba(53,196,138,0.45)' : 'var(--line)',
                        color: on ? 'var(--good)' : 'var(--dim)',
                        background: on ? 'var(--good-soft)' : 'transparent',
                      }}
                      title={on ? 'Allowed — click to revoke' : 'Blocked — click to grant'}
                    >
                      {on ? '✓' : '✕'} {category}
                    </button>
                  );
                })}
              </div>
              {agent.role !== 'owner' ? (
                <label className="inline small muted">
                  <input type="checkbox" checked={agent.permissions.allowExplicitOnly} onChange={() => void toggleExplicitOnly(agent)} />
                  Read direct user statements only (block inferences)
                </label>
              ) : null}
              {agent.permissions.deniedCategories.length > 0 ? (
                <div className="small dim">Denied: {agent.permissions.deniedCategories.join(', ')}</div>
              ) : null}
            </div>
          </Panel>
        ))}
      </div>

      <div className="split">
        <Panel title="Access matrix" sub="Category grants per agent">
          <div style={{ overflowX: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Agent</th>
                  {snap.categories.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {agents.map((agent) => (
                  <tr key={agent.id}>
                    <td>{agent.name}</td>
                    {snap.categories.map((c) => (
                      <td key={c} className={allowed(agent, c) ? '' : 'dim'}>
                        {allowed(agent, c) ? 'allow' : 'deny'}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel title="Permission requests" sub="A new grant needs your approval">
          <div className="stack">
            {pendingRequests.length === 0 ? <Empty>No open requests.</Empty> : null}
            {pendingRequests.map((request) => (
              <div key={request.id} className="memory">
                <div className="top">
                  <Badge tone="warn">pending</Badge>
                  <span className="small">{snap.state.agents.find((a) => a.id === request.agentId)?.name ?? request.agentId}</span>
                </div>
                <div className="small muted">
                  {request.category ? `Category: ${request.category}` : request.memoryId ? `Memory: ${request.memoryId}` : 'General access'}
                </div>
                <div className="small">{request.reason}</div>
                <div className="actions">
                  <button className="btn primary small" onClick={() => void decide(request.id, true)} disabled={busy}>Approve</button>
                  <button className="btn danger small" onClick={() => void decide(request.id, false)} disabled={busy}>Reject</button>
                </div>
              </div>
            ))}

            <div className="stack" style={{ marginTop: 8 }}>
              <div className="dim small">Create a request (lab demo)</div>
              <div className="row">
                <Field label="Agent">
                  <select className="input" value={requestAgent} onChange={(e) => setRequestAgent(e.target.value)}>
                    {agents.filter((a) => a.role !== 'owner').map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Category">
                  <select className="input" value={requestCategory} onChange={(e) => setRequestCategory(e.target.value as MemoryCategory)}>
                    {snap.categories.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </Field>
              </div>
              <Field label="Reason">
                <input className="input" value={requestReason} onChange={(e) => setRequestReason(e.target.value)} />
              </Field>
              <button className="btn" onClick={() => void requestAccess()} disabled={busy}>Request access</button>
            </div>
          </div>
        </Panel>
      </div>

      <Panel title="Access log" sub="Latest 30 reads, denies and grants">
        <Banner tone="info">
          Every retrieval writes a row here. A blocked read keeps the reason and the query, never the memory content.
        </Banner>
        <div style={{ overflowX: 'auto', marginTop: 10 }} className="scroll-y">
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Agent</th>
                <th>Action</th>
                <th>Allowed</th>
                <th>Memory</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log) => (
                <tr key={log.id}>
                  <td className="nowrap">{timeAgo(log.at)}</td>
                  <td className="nowrap">{snap.state.agents.find((a) => a.id === log.agentId)?.name ?? log.agentId}</td>
                  <td>{log.action}</td>
                  <td>{log.allowed ? <Badge tone="good">yes</Badge> : <Badge tone="bad">no</Badge>}</td>
                  <td className="mono-sm">{log.memoryId ?? '—'}</td>
                  <td className="small muted">{log.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}
