import type { ReactNode } from 'react';
import type { Memory, MemoryCategory } from '../shared/types';
import { shortDate } from '../shared/utils';

export function Panel(props: { title: string; sub?: string; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${props.className ?? ''}`}>
      <div className="panel-head">
        <h2>{props.title}</h2>
        {props.sub ? <span className="sub">{props.sub}</span> : null}
        {props.right ? <div className="right">{props.right}</div> : null}
      </div>
      {props.children}
    </section>
  );
}

export function Stat(props: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="stat">
      <div className="label">{props.label}</div>
      <div className="value">{props.value}</div>
      {props.hint ? <div className="hint">{props.hint}</div> : null}
    </div>
  );
}

export function Badge(props: { children: ReactNode; tone?: 'good' | 'warn' | 'bad' | 'info' | 'violet' }) {
  return <span className={`badge ${props.tone ?? ''}`}>{props.children}</span>;
}

export const statusTone = (status: string): 'good' | 'warn' | 'bad' | 'info' | 'violet' => {
  switch (status) {
    case 'active':
      return 'good';
    case 'pending_review':
      return 'warn';
    case 'superseded':
      return 'violet';
    case 'expired':
      return 'bad';
    default:
      return 'info';
  }
};

export const categoryTone = (category: MemoryCategory): 'good' | 'warn' | 'bad' | 'info' | 'violet' => {
  switch (category) {
    case 'identity':
      return 'info';
    case 'preference':
      return 'violet';
    case 'health':
      return 'bad';
    case 'study':
    case 'career':
      return 'good';
    default:
      return 'warn';
  }
};

export function ConfidenceBar(props: { value: number }) {
  const tone = props.value >= 0.8 ? 'good' : props.value >= 0.6 ? 'warn' : 'bad';
  return (
    <div className={`bar ${tone}`} title={`Confidence ${props.value.toFixed(2)}`}>
      <span style={{ width: `${Math.round(props.value * 100)}%` }} />
    </div>
  );
}

export function MemoryRow(props: {
  memory: Memory;
  actions?: ReactNode;
  footer?: ReactNode;
  showConfidence?: boolean;
}) {
  const { memory } = props;
  return (
    <div className="memory">
      <div className="top">
        <Badge tone={statusTone(memory.status)}>{memory.status.replace('_', ' ')}</Badge>
        <Badge tone={categoryTone(memory.category)}>{memory.category}</Badge>
        <Badge tone={memory.origin === 'explicit' ? 'info' : 'warn'}>
          {memory.origin === 'explicit' ? 'explicit' : 'inferred'}
        </Badge>
        <span className="dim mono-sm">{memory.subject}</span>
      </div>
      <div className="content">{memory.content}</div>
      <div className="meta">
        <span>created {shortDate(memory.createdAt)}</span>
        <span>updated {shortDate(memory.updatedAt)}</span>
        <span>verified {memory.lastVerifiedAt ? shortDate(memory.lastVerifiedAt) : 'never'}</span>
        <span>v{memory.versions.length}</span>
        <span>source: {memory.source.kind}</span>
        {memory.expiresAt ? <span>expires {shortDate(memory.expiresAt)}</span> : null}
      </div>
      {props.showConfidence !== false ? (
        <div className="inline">
          <span className="dim small">confidence {memory.confidence.toFixed(2)}</span>
          <div style={{ flex: 1, minWidth: 80 }}>
            <ConfidenceBar value={memory.confidence} />
          </div>
        </div>
      ) : null}
      {props.footer}
      {props.actions ? <div className="actions">{props.actions}</div> : null}
    </div>
  );
}

export function Field(props: { label: string; children: ReactNode; grow?: boolean }) {
  return (
    <label className={`field ${props.grow ? 'grow' : ''}`}>
      <span>{props.label}</span>
      {props.children}
    </label>
  );
}

export function Banner(props: { tone?: 'info' | 'warn'; children: ReactNode }) {
  return <div className={`banner ${props.tone ?? ''}`}>{props.children}</div>;
}

export function Empty(props: { children: ReactNode }) {
  return <p className="dim small">{props.children}</p>;
}

export function timeAgo(isoTime: string): string {
  const diff = Date.now() - Date.parse(isoTime);
  if (Number.isNaN(diff)) return '—';
  const mins = Math.round(diff / 60000);
  if (Math.abs(mins) < 1) return 'just now';
  if (Math.abs(mins) < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (Math.abs(hours) < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 45) return `${days} d ago`;
  return shortDate(isoTime);
}

export function percent(value: number, digits = 0): string {
  return `${(value * 100).toFixed(digits)}%`;
}
