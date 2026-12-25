import { useState } from 'react';
import type { SectionProps } from '../section-props';
import { buildTimeline } from '../../shared/temporal';
import { Panel, Badge, Empty, statusTone } from '../ui';
import { shortDate } from '../../shared/utils';

export default function Timeline({ snap }: SectionProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const timeline = buildTimeline(snap.state.memories);
  const detail = snap.state.memories.find((m) => m.id === selected) ?? null;
  const superseded = snap.state.memories.filter((m) => m.status === 'superseded').length;

  return (
    <>
      <Panel
        title="How facts changed over time"
        sub={`${timeline.length} subjects · ${superseded} superseded versions kept as history`}
      >
        {timeline.length === 0 ? (
          <Empty>No memories yet.</Empty>
        ) : (
          <div className="stack">
            {timeline.map((group) => (
              <div key={group.subject} className="panel" style={{ background: 'var(--panel-2)' }}>
                <div className="panel-head">
                  <h2 className="mono-sm" style={{ fontSize: 12 }}>{group.subject}</h2>
                  <span className="sub">{group.entries.length} version{group.entries.length === 1 ? '' : 's'}</span>
                </div>
                <div className="timeline">
                  {group.entries.map((entry) => (
                    <div
                      key={entry.memoryId}
                      className={`timeline-row clickable ${entry.status === 'active' ? 'current' : entry.status === 'expired' ? 'expired' : 'historical'}`}
                      onClick={() => setSelected(entry.memoryId)}
                    >
                      <div>
                        <div className="timeline-date">{shortDate(entry.from)}</div>
                        <div className="timeline-date">{entry.until ? `→ ${shortDate(entry.until)}` : '→ open'}</div>
                      </div>
                      <div>
                        <div className="inline">
                          <Badge tone={statusTone(entry.status)}>{entry.status.replace('_', ' ')}</Badge>
                          <span className="dim mono-sm">{entry.memoryId}</span>
                        </div>
                        <div className="small" style={{ marginTop: 3 }}>{entry.content}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>

      <Panel title="Version history" sub={detail ? detail.subject : 'Select a memory above'}>
        {!detail ? (
          <Empty>Select a memory to inspect every stored version.</Empty>
        ) : (
          <div className="stack">
            {detail.versions.map((version) => (
              <div key={version.version} className="memory">
                <div className="top">
                  <Badge tone="info">v{version.version}</Badge>
                  <Badge tone={version.origin === 'explicit' ? 'good' : 'warn'}>{version.origin}</Badge>
                  <Badge>{version.changeReason}</Badge>
                  <span className="dim mono-sm">{version.source.kind}</span>
                </div>
                <div className="content">{version.content}</div>
                <div className="meta">
                  <span>effective {shortDate(version.effectiveFrom)} → {version.effectiveUntil ? shortDate(version.effectiveUntil) : 'open'}</span>
                  <span>confidence {version.confidence.toFixed(2)}</span>
                  <span>created {shortDate(version.createdAt)}</span>
                </div>
                <div className="small muted">{version.rationale}</div>
                {version.supersededBy ? <div className="dim small">Replaced by {version.supersededBy}</div> : null}
              </div>
            ))}
          </div>
        )}
      </Panel>
    </>
  );
}
