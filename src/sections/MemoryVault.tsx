import { useMemo, useState } from 'react';
import { api } from '../api';
import type { SectionProps } from '../section-props';
import type { Memory, MemoryCategory, Origin, RetrievalResponse } from '../../shared/types';
import { Panel, Badge, MemoryRow, Field, Banner, Empty, statusTone } from '../ui';
import { shortDate } from '../../shared/utils';

export default function MemoryVault({ snap, setSnap, notify }: SectionProps) {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');

  // add form
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('general');
  const [origin, setOrigin] = useState<Origin>('explicit');
  const [confidence, setConfidence] = useState('0.9');
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [busy, setBusy] = useState(false);

  // ingest
  const [text, setText] = useState('');
  const [useLlm, setUseLlm] = useState(true);
  const [ingestInfo, setIngestInfo] = useState<string | null>(null);
  const [ingestOutcomes, setIngestOutcomes] = useState<{ status: string; message: string }[]>([]);

  // ask
  const [askQuery, setAskQuery] = useState('where do I live');
  const [askAgent, setAskAgent] = useState('agent.assistant');
  const [askCategory, setAskCategory] = useState('all');
  const [askAt, setAskAt] = useState('');
  const [answer, setAnswer] = useState<RetrievalResponse | null>(null);

  // edit
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');

  const memories = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...snap.state.memories]
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .filter((m) => (statusFilter === 'all' ? true : m.status === statusFilter))
      .filter((m) => (categoryFilter === 'all' ? true : m.category === categoryFilter))
      .filter((m) =>
        q.length === 0
          ? true
          : `${m.content} ${m.subject} ${m.tags.join(' ')} ${m.source.note ?? ''}`.toLowerCase().includes(q),
      );
  }, [snap.state.memories, query, statusFilter, categoryFilter]);

  const addMemory = async () => {
    setBusy(true);
    try {
      const result = await api.addMemory({
        content,
        category,
        origin,
        confidence: Number(confidence),
        effectiveFrom: effectiveFrom ? new Date(effectiveFrom).toISOString() : undefined,
        source: { kind: 'user', note: 'added from the Memory Vault', evidence: content },
      });
      setSnap(result.state);
      notify(result.outcome.message);
      setContent('');
      setEffectiveFrom('');
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const ingest = async () => {
    setBusy(true);
    try {
      const result = await api.ingest(text, useLlm);
      setSnap(result.state);
      setIngestInfo(
        result.extractor === 'llm'
          ? 'Extracted by the configured LLM adapter.'
          : `Deterministic extractor. ${result.fallbackReason ?? ''}`,
      );
      setIngestOutcomes(result.outcomes.map((o) => ({ status: o.status, message: o.message })));
      if (result.refusal) notify(result.refusal);
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const ask = async () => {
    setBusy(true);
    try {
      const result = await api.retrieve({
        query: askQuery,
        agentId: askAgent,
        category: askCategory === 'all' ? undefined : askCategory,
        at: askAt ? new Date(askAt).toISOString() : undefined,
        limit: 5,
      });
      setAnswer(result.response);
      setSnap(result.state);
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (memory: Memory) => {
    setBusy(true);
    try {
      const result = await api.updateMemory(memory.id, { content: editText });
      setSnap(result.state);
      setEditingId(null);
      notify('Edit saved as a new version.');
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const verify = async (memory: Memory) => {
    try {
      const result = await api.verifyMemory(memory.id);
      setSnap(result.state);
      notify('Memory re-verified. Confidence increased slightly.');
    } catch (error) {
      notify((error as Error).message, true);
    }
  };

  return (
    <>
      <div className="split">
        <Panel title="Add a memory" sub="Stored through the acquisition and conflict agents">
          <div className="stack">
            <Field label="Content">
              <textarea
                className="input"
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="I moved to Mumbai and live in Andheri now."
              />
            </Field>
            <div className="row">
              <Field label="Category">
                <select className="input" value={category} onChange={(e) => setCategory(e.target.value as MemoryCategory)}>
                  {snap.categories.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </Field>
              <Field label="Origin">
                <select className="input" value={origin} onChange={(e) => setOrigin(e.target.value as Origin)}>
                  <option value="explicit">explicit (user statement)</option>
                  <option value="inferred">inferred (AI assumption)</option>
                </select>
              </Field>
              <Field label="Confidence (0–1)">
                <input className="input" type="number" min="0" max="1" step="0.01" value={confidence} onChange={(e) => setConfidence(e.target.value)} />
              </Field>
              <Field label="Effective from (optional)">
                <input className="input" type="datetime-local" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
              </Field>
            </div>
            {content.trim().length > 0 && snap.state.memories.some((m) => m.category === category) ? (
              <p className="dim small">
                Pre-check: the orchestrator will compare this with existing {category} memories and may ask for confirmation.
              </p>
            ) : null}
            <div className="inline">
              <button className="btn primary" onClick={() => void addMemory()} disabled={busy || content.trim().length < 3}>
                Add memory
              </button>
            </div>
          </div>
        </Panel>

        <Panel title="Remember free text" sub="Acquisition agent">
          <div className="stack">
            <textarea
              className="input"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="I live in Mumbai. I study database internals. I am preparing for backend interviews."
            />
            <label className="inline small muted">
              <input type="checkbox" checked={useLlm} onChange={(e) => setUseLlm(e.target.checked)} />
              Use the configured LLM adapter when available
            </label>
            <div className="inline">
              <button className="btn primary" onClick={() => void ingest()} disabled={busy || text.trim().length < 3}>
                Extract and store
              </button>
            </div>
            {ingestInfo ? <Banner tone={ingestInfo.startsWith('Deterministic') ? 'warn' : 'info'}>{ingestInfo}</Banner> : null}
            {ingestOutcomes.length > 0 ? (
              <div className="stack">
                {ingestOutcomes.map((o, index) => (
                  <div key={index} className="inline">
                    <Badge tone={o.status === 'created' ? 'good' : o.status === 'pending_confirmation' ? 'warn' : 'info'}>
                      {o.status.replace('_', ' ')}
                    </Badge>
                    <span className="small muted">{o.message}</span>
                  </div>
                ))}
              </div>
            ) : null}
            <p className="dim small">
              LLM: {snap.llm.mode === 'llm' ? snap.llm.model : 'not configured — deterministic rules run and are labelled as such'}. API keys stay on the server.
            </p>
          </div>
        </Panel>
      </div>

      <Panel title="Ask memory as an agent" sub="Retrieval agent with the context firewall">
        <div className="row">
          <Field label="Question" grow>
            <input className="input" value={askQuery} onChange={(e) => setAskQuery(e.target.value)} />
          </Field>
          <Field label="Agent">
            <select className="input" value={askAgent} onChange={(e) => setAskAgent(e.target.value)}>
              {snap.state.agents.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Category filter">
            <select className="input" value={askCategory} onChange={(e) => setAskCategory(e.target.value)}>
              <option value="all">any</option>
              {snap.categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </Field>
          <Field label="As of (optional, past date = history)">
            <input className="input" type="datetime-local" value={askAt} onChange={(e) => setAskAt(e.target.value)} />
          </Field>
          <button className="btn primary" onClick={() => void ask()} disabled={busy || askQuery.trim().length < 2}>
            Retrieve
          </button>
        </div>

        {answer ? (
          <div className="stack" style={{ marginTop: 14 }}>
            <div className="inline">
              <Badge tone="info">{answer.results.length} results</Badge>
              <Badge>{answer.blocked.length} blocked</Badge>
              <Badge>{answer.latencyMs} ms</Badge>
              <Badge>{answer.tokensReturned} tokens returned</Badge>
              {answer.cacheHit ? <Badge tone="violet">cache hit</Badge> : null}
              <span className="dim small">candidates scanned: {answer.candidateCount}</span>
            </div>
            {answer.results.length === 0 ? <Empty>No permitted, currently-valid memory matched this question.</Empty> : null}
            {answer.results.map((r) => (
              <div key={r.memory.id} className="memory">
                <div className="top">
                  <Badge tone="good">score {r.score.toFixed(3)}</Badge>
                  <Badge>{r.memory.category}</Badge>
                  <Badge tone={r.memory.origin === 'explicit' ? 'info' : 'warn'}>{r.memory.origin}</Badge>
                  <span className="dim mono-sm">{r.memory.id}</span>
                </div>
                <div className="content">{r.memory.content}</div>
                <div className="meta">{r.reasons.join(' · ')}</div>
              </div>
            ))}
            {answer.blocked.length > 0 ? (
              <div>
                <div className="dim small" style={{ marginBottom: 4 }}>Blocked by the context firewall:</div>
                <div className="stack">
                  {answer.blocked.map((b, i) => (
                    <div key={`${b.memoryId}-${i}`} className="inline">
                      <Badge tone="bad">blocked</Badge>
                      <span className="mono-sm">{b.memoryId}</span>
                      <span className="small muted">{b.reason}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="dim small" style={{ marginTop: 10 }}>
            Run a question to see scores, allowed reads and blocked attempts.
          </p>
        )}
      </Panel>

      <Panel
        title="All memories"
        sub={`${memories.length} shown of ${snap.state.memories.length}`}
        right={
          <>
            <input className="input" style={{ width: 220 }} placeholder="Search content, subject, tags" value={query} onChange={(e) => setQuery(e.target.value)} />
            <select className="input" style={{ width: 150 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">all statuses</option>
              <option value="active">active</option>
              <option value="pending_review">pending review</option>
              <option value="superseded">superseded</option>
              <option value="expired">expired</option>
            </select>
            <select className="input" style={{ width: 130 }} value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
              <option value="all">all categories</option>
              {snap.categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </>
        }
      >
        {memories.length === 0 ? (
          <Empty>No memory matches these filters.</Empty>
        ) : (
          <div className="stack scroll-y">
            {memories.map((memory) => (
              <MemoryRow
                key={memory.id}
                memory={memory}
                footer={
                  editingId === memory.id ? (
                    <div className="stack">
                      <textarea className="input" value={editText} onChange={(e) => setEditText(e.target.value)} />
                      <div className="inline">
                        <button className="btn primary small" onClick={() => void saveEdit(memory)} disabled={busy}>Save new version</button>
                        <button className="btn small" onClick={() => setEditingId(null)}>Cancel</button>
                      </div>
                    </div>
                  ) : null
                }
                actions={
                  <>
                    <button
                      className="btn small"
                      onClick={() => {
                        setEditingId(memory.id);
                        setEditText(memory.content);
                      }}
                    >
                      Edit
                    </button>
                    <button className="btn small" onClick={() => void verify(memory)} disabled={memory.status !== 'active'}>
                      Verify
                    </button>
                    <span className="dim small" style={{ alignSelf: 'center' }}>
                      {shortDate(memory.effectiveFrom)} → {memory.effectiveUntil ? shortDate(memory.effectiveUntil) : 'open'}
                    </span>
                    <Badge tone={statusTone(memory.status)}>{memory.status.replace('_', ' ')}</Badge>
                  </>
                }
              />
            ))}
          </div>
        )}
      </Panel>
    </>
  );
}
