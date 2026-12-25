import { useState } from 'react';
import { api } from '../api';
import type { SectionProps } from '../section-props';
import type { Memory } from '../../shared/types';
import { Panel, Badge, Banner, Empty, MemoryRow, Stat, timeAgo } from '../ui';
import { shortDate } from '../../shared/utils';

export default function Forgetting({ snap, setSnap, notify }: SectionProps) {
  const { lifecycle, state } = snap;
  const [reason, setReason] = useState('Expired temporary memory.');
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);

  const forget = async (memory: Memory, why: string) => {
    setBusy(true);
    try {
      const result = await api.forget(memory.id, why);
      setSnap(result.state);
      notify(
        result.receipt.verifiedAbsent
          ? `Deleted. ${result.receipt.layersChecked.length} storage layers verified empty.`
          : `Deleted, but residue remains in ${result.receipt.layersChecked.filter((l) => l.present).length} layer(s).`,
        !result.receipt.verifiedAbsent,
      );
      setSelected('');
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const reverify = async (receiptId: string) => {
    setBusy(true);
    try {
      const result = await api.verifyReceipt(receiptId);
      setSnap(result.state);
      notify(result.receipt.verifiedAbsent ? 'Re-check passed: no residue found.' : 'Re-check found residue.', !result.receipt.verifiedAbsent);
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const sections: { title: string; sub: string; items: { memory: Memory; reason: string }[]; tone: 'warn' | 'bad' | 'info' }[] = [
    { title: 'Expired', sub: 'Past their expiry date, hidden from retrieval', items: lifecycle.expired, tone: 'bad' },
    { title: 'Expiring soon', sub: 'Within three days', items: lifecycle.expiringSoon, tone: 'warn' },
    { title: 'Stale', sub: 'Not verified for more than 90 days', items: lifecycle.stale, tone: 'warn' },
    { title: 'Historical', sub: 'Superseded or expired records', items: lifecycle.historical.slice(0, 8), tone: 'info' },
  ];

  return (
    <>
      <div className="grid cols-4">
        <Stat label="Active" value={state.memories.filter((m) => m.status === 'active').length} />
        <Stat label="Expired" value={lifecycle.expired.length} hint="ready to forget" />
        <Stat label="Deleted receipts" value={state.receipts.length} hint={`${snap.stats.verifiedDeletions} verified`} />
        <Stat label="Redundant pairs" value={lifecycle.redundant.length} hint="duplicate content" />
      </div>

      <div className="grid cols-2">
        {sections.map((group) => (
          <Panel key={group.title} title={group.title} sub={group.sub} right={<Badge tone={group.tone}>{group.items.length}</Badge>}>
            {group.items.length === 0 ? (
              <Empty>Nothing here.</Empty>
            ) : (
              <div className="stack scroll-y">
                {group.items.map(({ memory, reason: why }) => (
                  <MemoryRow
                    key={memory.id}
                    memory={memory}
                    showConfidence={false}
                    footer={<div className="small" style={{ color: 'var(--warn)' }}>{why}</div>}
                    actions={
                      <>
                        {memory.status === 'active' ? (
                          <button className="btn small" onClick={() => void api.verifyMemory(memory.id).then((r) => { setSnap(r.state); notify('Re-verified.'); }).catch((e: Error) => notify(e.message, true))}>
                            Verify
                          </button>
                        ) : null}
                        <button className="btn danger small" onClick={() => void forget(memory, group.title === 'Expired' ? 'Expired temporary memory.' : why)} disabled={busy}>
                          Forget
                        </button>
                      </>
                    }
                  />
                ))}
              </div>
            )}
          </Panel>
        ))}
      </div>

      <div className="split">
        <Panel title="Forget a specific memory" sub="Manual deletion with a reason">
          <div className="stack">
            <select className="input" value={selected} onChange={(e) => setSelected(e.target.value)}>
              <option value="">Select a memory…</option>
              {state.memories.map((m) => (
                <option key={m.id} value={m.id}>{m.content.slice(0, 80)}</option>
              ))}
            </select>
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this forgotten?" />
            <button
              className="btn danger"
              disabled={busy || !selected}
              onClick={() => {
                const memory = state.memories.find((m) => m.id === selected);
                if (memory) void forget(memory, reason);
              }}
            >
              Forget and verify deletion
            </button>
            <Banner>
              Deletion removes the record, token index entries, cached result sets, derived summaries, audit query text and open permission requests. A receipt keeps only a content hash and the check results.
            </Banner>
            <Banner tone="warn">
              A receipt is not a guarantee for backups you control outside Mnemo. The verification covers the layers listed here.
            </Banner>
          </div>
        </Panel>

        <Panel title="Redundant memories" sub="Same subject, near-identical content">
          {lifecycle.redundant.length === 0 ? (
            <Empty>No redundancy detected.</Empty>
          ) : (
            <div className="stack">
              {lifecycle.redundant.map((pair) => (
                <div key={`${pair.keep}-${pair.drop.id}`} className="memory">
                  <div className="top">
                    <Badge tone="violet">similarity {pair.similarity}</Badge>
                    <span className="mono-sm dim">keep {pair.keep}</span>
                  </div>
                  <div className="content">{pair.drop.content}</div>
                  <div className="actions">
                    <button
                      className="btn danger small"
                      disabled={busy}
                      onClick={() => {
                        const memory = state.memories.find((m) => m.id === pair.drop.id);
                        if (memory) void forget(memory, 'Redundant duplicate.');
                      }}
                    >
                      Forget duplicate
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      <Panel title="Deletion audit receipts" sub="Proof of deletion without the deleted content">
        {state.receipts.length === 0 ? (
          <Empty>No deletions yet.</Empty>
        ) : (
          <div className="stack">
            {[...state.receipts].reverse().map((receipt) => (
              <div key={receipt.id} className="memory">
                <div className="top">
                  <Badge tone={receipt.verifiedAbsent ? 'good' : 'bad'}>
                    {receipt.verifiedAbsent ? 'verified absent' : `${receipt.leakageCount} residue matches`}
                  </Badge>
                  <span className="mono-sm dim">{receipt.id}</span>
                  <span className="dim small">{timeAgo(receipt.deletedAt)}</span>
                  <Badge>{receipt.category}</Badge>
                </div>
                <div className="meta">
                  <span>memory {receipt.memoryId}</span>
                  <span>content hash {receipt.contentHash}</span>
                  <span>reason: {receipt.reason}</span>
                </div>
                <div className="checklist">
                  {receipt.layersChecked.map((layer) => (
                    <div key={layer.layer} className="check-row">
                      <span className={`check-mark ${layer.present ? 'no' : 'ok'}`}>{layer.present ? '✕' : '✓'}</span>
                      <span className="mono-sm">{layer.layer}</span>
                      <span className="dim small">{layer.present ? `${layer.matches} match(es) — ${layer.note}` : layer.note}</span>
                    </div>
                  ))}
                </div>
                <div className="actions">
                  <button className="btn small" onClick={() => void reverify(receipt.id)} disabled={busy}>
                    Re-run verification
                  </button>
                  <span className="dim small" style={{ alignSelf: 'center' }}>deleted {shortDate(receipt.deletedAt)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </>
  );
}
