import { useMemo, useState } from 'react';
import { api, type PortabilityDemo } from '../api';
import type { SectionProps } from '../section-props';
import type { ImportPreview, ImportReport } from '../../shared/types';
import { Panel, Badge, Banner, Field, Empty as EmptyState } from '../ui';

export default function Passport({ snap, setSnap, notify }: SectionProps) {
  const [selected, setSelected] = useState<string[]>(() =>
    snap.state.memories.filter((m) => m.status === 'active').map((m) => m.id),
  );
  const [passphrase, setPassphrase] = useState('');
  const [includeAgents, setIncludeAgents] = useState(true);
  const [includeHistory, setIncludeHistory] = useState(true);
  const [exported, setExported] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [importText, setImportText] = useState('');
  const [importPassphrase, setImportPassphrase] = useState('');
  const [policy, setPolicy] = useState<'newer_wins' | 'keep_existing' | 'skip_conflicts'>('newer_wins');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [demo, setDemo] = useState<PortabilityDemo | null>(null);
  const [demoQuery, setDemoQuery] = useState('');

  const runAgentDemo = async () => {
    setBusy(true);
    setDemo(null);
    try {
      const result = await api.portabilityDemo({
        memoryIds: selected.length > 0 ? selected : undefined,
        query: demoQuery.trim() || undefined,
      });
      setDemo(result);
      notify(`Agent B imported ${result.report.imported} memories and retrieved ${result.agentB.results.length} for the test query.`);
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const selectable = useMemo(
    () => snap.state.memories.filter((m) => m.status === 'active' || m.status === 'superseded'),
    [snap.state.memories],
  );

  const toggle = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const doExport = async () => {
    setBusy(true);
    try {
      const result = await api.exportPassport({
        memoryIds: selected,
        passphrase: passphrase.trim() || undefined,
        includeAgents,
        includeHistory,
      });
      setExported(result.json);
      setSnap(result.state);
      notify(result.encrypted ? 'Encrypted passport created.' : 'Passport created.');
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const download = () => {
    if (!exported) return;
    const blob = new Blob([exported], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `mnemo-passport-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const doPreview = async () => {
    setBusy(true);
    setReport(null);
    try {
      const parsed = JSON.parse(importText) as unknown;
      const result = await api.previewImport({ package: parsed, passphrase: importPassphrase || undefined });
      setPreview(result.preview);
      notify(result.preview.valid ? 'Package validated. Review it, then import.' : 'Package has errors.', !result.preview.valid);
    } catch (error) {
      notify(`Cannot read the package JSON: ${(error as Error).message}`, true);
      setPreview(null);
    } finally {
      setBusy(false);
    }
  };

  const doImport = async () => {
    setBusy(true);
    try {
      const parsed = JSON.parse(importText) as unknown;
      const result = await api.importPassport({ package: parsed, passphrase: importPassphrase || undefined, policy });
      setReport(result.report);
      setSnap(result.state);
      notify(`Import finished: ${result.report.imported} added, ${result.report.skipped} skipped.`);
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (file: File | null) => {
    if (!file) return;
    setImportText(await file.text());
    setPreview(null);
    notify('File loaded. Run the preview next.');
  };

  return (
    <>
      <Panel
        title="Agent A → Agent B portability demo"
        sub="Export from this workspace, import into a brand-new instance, then retrieve as Agent B"
        right={
          <button className="btn primary" onClick={() => void runAgentDemo()} disabled={busy || selected.length === 0}>
            {busy ? 'Running…' : 'Run portability demo'}
          </button>
        }
      >
        <div className="stack">
          <Banner tone="info">
            Agent B is a separate engine created in this process with an empty memory table. The package goes through
            validation, conflict handling and import before Agent B can retrieve it. Nothing is simulated.
          </Banner>
          <Field label="Question for Agent B (optional)">
            <input
              className="input"
              value={demoQuery}
              onChange={(e) => setDemoQuery(e.target.value)}
              placeholder="Example: What is my study focus?"
            />
          </Field>
          {demo ? (
            <div className="stack">
              <div className="inline">
                <Badge tone="good">package valid</Badge>
                <Badge>{demo.package.memories} memories</Badge>
                <Badge>schema v{demo.package.schemaVersion}</Badge>
                <Badge>{demo.package.bytes} bytes</Badge>
                <Badge tone="info">{demo.latencyMs} ms end to end</Badge>
              </div>
              <div className="small">
                <span className="muted">imported: </span>{demo.report.imported}
                {' · '}<span className="muted">skipped: </span>{demo.report.skipped}
                {' · '}<span className="muted">merged: </span>{demo.report.merged}
                {' · '}<span className="muted">Agent B memories: </span>{demo.agentB.memories}
                {' · '}<span className="muted">checksum: </span><span className="mono">{demo.package.checksum}</span>
              </div>
              <div className="dim small">Agent B instance {demo.agentB.instanceId}</div>
              <div className="dim small">Query sent to Agent B: “{demo.query}”</div>
              {demo.agentB.results.length === 0 ? (
                <EmptyState>Agent B returned no memory. Try a query that matches an exported fact.</EmptyState>
              ) : (
                <div className="stack">
                  {demo.agentB.results.map((result) => (
                    <div key={result.content} className="memory-chip">
                      <div className="inline">
                        <Badge tone="good">score {result.score}</Badge>
                        <Badge>{result.origin}</Badge>
                      </div>
                      <div className="small">{result.content}</div>
                      <div className="dim small">{result.reasons.join(' · ')}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <EmptyState>
              Select memories above, then run the demo. The result shows the package summary, the import report and
              what the second agent actually retrieved.
            </EmptyState>
          )}
        </div>
      </Panel>

      <div className="split">
        <Panel
          title="Export a passport"
          sub="Memo package with provenance, version history and permissions"
          right={<Badge tone="info">{selected.length} selected</Badge>}
        >
          <div className="stack">
            <div className="row">
              <button className="btn small" onClick={() => setSelected(selectable.map((m) => m.id))}>Select all</button>
              <button className="btn small" onClick={() => setSelected([])}>Clear</button>
            </div>
            <div className="stack scroll-y" style={{ maxHeight: 240 }}>
              {selectable.map((memory) => (
                <label key={memory.id} className="inline small">
                  <input type="checkbox" checked={selected.includes(memory.id)} onChange={() => toggle(memory.id)} />
                  <Badge>{memory.category}</Badge>
                  <span>{memory.content.slice(0, 90)}</span>
                </label>
              ))}
              {selectable.length === 0 ? <EmptyState>No memories to export.</EmptyState> : null}
            </div>
            <label className="inline small muted">
              <input type="checkbox" checked={includeAgents} onChange={(e) => setIncludeAgents(e.target.checked)} />
              Include agent permission metadata
            </label>
            <label className="inline small muted">
              <input type="checkbox" checked={includeHistory} onChange={(e) => setIncludeHistory(e.target.checked)} />
              Include full version history
            </label>
            <Field label="Encryption passphrase (optional, at least 8 characters)">
              <input className="input" type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} placeholder="Leave empty for a readable package" />
            </Field>
            <div className="inline">
              <button className="btn primary" onClick={() => void doExport()} disabled={busy || selected.length === 0}>
                Export passport
              </button>
              <button className="btn" onClick={download} disabled={!exported}>Download JSON</button>
              <button
                className="btn"
                disabled={!exported}
                onClick={() => {
                  if (exported) void navigator.clipboard.writeText(exported).then(() => notify('Copied to clipboard.')).catch(() => notify('Clipboard is not available.', true));
                }}
              >
                Copy
              </button>
            </div>
            <Banner>
              Encryption uses AES-256-GCM with PBKDF2-SHA256 (210,000 iterations) through WebCrypto. A passport has no dependency on any model provider.
            </Banner>
            {exported ? (
              <textarea className="input mono" style={{ minHeight: 150 }} readOnly value={exported.slice(0, 4000)} />
            ) : null}
          </div>
        </Panel>

        <Panel title="Import a passport" sub="Preview first, then apply">
          <div className="stack">
            <textarea
              className="input mono"
              style={{ minHeight: 130 }}
              value={importText}
              onChange={(e) => {
                setImportText(e.target.value);
                setPreview(null);
              }}
              placeholder="Paste a Mnemo passport JSON package here."
            />
            <div className="row">
              <input className="input" type="file" accept="application/json,.json" onChange={(e) => void onFile(e.target.files?.[0] ?? null)} style={{ flex: '1 1 200px' }} />
            </div>
            <Field label="Passphrase (only for encrypted packages)">
              <input className="input" type="password" value={importPassphrase} onChange={(e) => setImportPassphrase(e.target.value)} />
            </Field>
            <Field label="Conflict policy">
              <select className="input" value={policy} onChange={(e) => setPolicy(e.target.value as typeof policy)}>
                <option value="newer_wins">newer_wins — keep the most recently updated memory</option>
                <option value="keep_existing">keep_existing — never change local memories</option>
                <option value="skip_conflicts">skip_conflicts — do not import conflicting subjects</option>
              </select>
            </Field>
            <div className="inline">
              <button className="btn" onClick={() => void doPreview()} disabled={busy || importText.trim().length === 0}>
                Preview package
              </button>
              <button className="btn primary" onClick={() => void doImport()} disabled={busy || !preview?.valid}>
                Import
              </button>
            </div>
            {preview ? (
              <div className="stack">
                {preview.package ? (
                  <div className="inline">
                    <Badge tone={preview.valid ? 'good' : 'bad'}>{preview.valid ? 'valid' : 'invalid'}</Badge>
                    <Badge>schema v{preview.package.schemaVersion}</Badge>
                    <Badge>{preview.package.memories} memories</Badge>
                    <Badge>{preview.package.encryption}</Badge>
                    <span className="dim small">exported by {preview.package.exportedBy}</span>
                  </div>
                ) : null}
                {preview.errors.length > 0 ? (
                  <Banner tone="warn">{preview.errors.join(' ')}</Banner>
                ) : null}
                <div className="small">
                  <span className="muted">new: </span>{preview.add.length} · <span className="muted">duplicates: </span>{preview.duplicates.length} ·{' '}
                  <span className="muted">conflicts: </span>{preview.conflicts.length} · <span className="muted">agents: </span>{preview.agents.length}
                </div>
                {preview.conflicts.length > 0 ? (
                  <table className="table">
                    <thead>
                      <tr><th>Subject</th><th>Resolution</th><th>Reason</th></tr>
                    </thead>
                    <tbody>
                      {preview.conflicts.map((conflict, index) => (
                        <tr key={`${conflict.incomingId}-${index}`}>
                          <td className="mono-sm">{conflict.subject}</td>
                          <td>{conflict.resolution}</td>
                          <td className="small muted">{conflict.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
              </div>
            ) : null}
            {report ? (
              <Banner tone="info">
                Imported {report.imported}, skipped {report.skipped}, merged {report.merged}, agents added {report.agentsAdded}. Remapped ids: {Object.keys(report.remappedIds).length}.
              </Banner>
            ) : null}
          </div>
        </Panel>
      </div>

      <Panel title="Portability rules" sub="What travels and what stays local">
        <div className="grid cols-3">
          <div>
            <div className="dim small">Travels</div>
            <p className="small muted">Approved memories, categories, timestamps, provenance, confidence, versions, relationships, permission metadata and the schema version.</p>
          </div>
          <div>
            <div className="dim small">Stays local</div>
            <p className="small muted">Access logs, deletion receipts, retrieval cache, pending conflicts and the token index. These are instance state, not user memory.</p>
          </div>
          <div>
            <div className="dim small">Import safety</div>
            <p className="small muted">Duplicate detection runs on content, conflicts on subject, and protected categories (identity, preference, health) still require confirmation.</p>
          </div>
        </div>
      </Panel>
    </>
  );
}
