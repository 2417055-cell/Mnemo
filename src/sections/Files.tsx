import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { DocumentSummary } from '../../shared/documents';
import type { SectionProps } from '../section-props';
import { Badge, Banner, Empty, Panel } from '../ui';
import { Icon } from '../icons';
import { docExtent, fileSize, savedStudyAction, savedStudyDocument } from '../format';
import { shortDate } from '../../shared/utils';

const TYPES = ['all', 'pdf', 'pptx', 'ppt', 'docx'] as const;

export default function Files({ snap, setSnap, notify, go, openAuth }: SectionProps) {
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [query, setQuery] = useState('');
  const [type, setType] = useState<(typeof TYPES)[number]>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const needsAccount = snap.principal.kind !== 'account';

  const load = useCallback(async () => {
    try {
      const result = await api.listDocuments();
      setDocuments(result.documents);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, snap.principal.email]);

  const upload = async (file: File) => {
    if (needsAccount) {
      openAuth?.();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.uploadDocument(file);
      setDocuments(result.documents);
      notify(`Uploaded ${result.document.name}.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (doc: DocumentSummary) => {
    if (!window.confirm(`Delete “${doc.name}”? Its extracted text and any answers that quoted it are removed.`)) return;
    setBusy(true);
    try {
      const result = await api.deleteDocument(doc.id);
      setDocuments(result.documents);
      setSnap(await api.getState());
      notify(`Deleted ${result.removed.name}.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const study = (doc: DocumentSummary) => {
    savedStudyDocument(doc.id);
    savedStudyAction('summarise');
    go('study');
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return documents
      .filter((doc) => (type === 'all' ? true : doc.kind === type))
      .filter((doc) => (q.length === 0 ? true : doc.name.toLowerCase().includes(q)));
  }, [documents, query, type]);

  return (
    <>
      <Panel
        title="My Files"
        sub="PDF, PPT, PPTX and DOCX. Private to this workspace."
        right={
          <button className="btn primary" onClick={() => (needsAccount ? openAuth?.() : fileRef.current?.click())} disabled={busy}>
            {busy ? 'Working…' : 'Upload file'}
          </button>
        }
      >
        <input
          ref={fileRef}
          type="file"
          accept=".pdf,.ppt,.pptx,.docx"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void upload(file);
          }}
        />
        {needsAccount ? (
          <Banner tone="warn">
            You are in the shared demo workspace. <button className="link-btn" onClick={openAuth}>Sign in or create an account</button> to
            upload documents. They stay private to your account.
          </Banner>
        ) : (
          <p className="small muted" style={{ marginTop: 0 }}>
            Up to 15 MB per file and 20 documents per workspace. Mnemo reads the text and keeps it separate from your
            personal memory. Text-only extraction: scanned images are not read.
          </p>
        )}
        {error ? <Banner tone="warn">{error}</Banner> : null}

        <div className="filter-row">
          <input
            className="input"
            placeholder="Search documents by name"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select className="input" value={type} onChange={(e) => setType(e.target.value as (typeof TYPES)[number])}>
            {TYPES.map((option) => (
              <option key={option} value={option}>{option === 'all' ? 'All types' : option.toUpperCase()}</option>
            ))}
          </select>
        </div>

        {documents.length === 0 ? (
          <Empty>
            No documents yet. Upload a chapter PDF, a lecture deck or your notes. Then you can summarise, explain and
            practice from them.
          </Empty>
        ) : filtered.length === 0 ? (
          <Empty>No document matches this search.</Empty>
        ) : (
          <div className="file-grid">
            {filtered.map((doc) => (
              <article key={doc.id} className="file-card">
                <div className="file-card-top">
                  <span className={`file-type ${doc.kind}`}>{doc.kind.toUpperCase()}</span>
                  <Badge>{docExtent(doc)}</Badge>
                </div>
                <strong className="file-name" title={doc.name}>{doc.name}</strong>
                {doc.title && doc.title !== doc.name ? <span className="small muted">{doc.title}</span> : null}
                <span className="dim small">
                  {fileSize(doc.size)} · {doc.wordCount.toLocaleString()} words · uploaded {shortDate(doc.uploadedAt)}
                </span>
                {doc.warnings.length > 0 ? <span className="dim small">{doc.warnings[0]}</span> : null}
                <div className="inline file-actions">
                  <button className="btn small" onClick={() => study(doc)}>Study this file</button>
                  <button className="btn danger small" onClick={() => void remove(doc)} disabled={busy}>Delete</button>
                </div>
              </article>
            ))}
          </div>
        )}
      </Panel>

      <Panel title="How your files are used" sub="Readable only by you and the study agents you allow">
        <div className="grid cols-3">
          <div className="info-card">
            <Icon name="book" />
            <strong>Questions and study tasks</strong>
            <p className="small muted">Answers use only the excerpts that match your question, and show the page or slide.</p>
          </div>
          <div className="info-card">
            <Icon name="quiz" />
            <strong>Practice questions</strong>
            <p className="small muted">MCQs and viva questions are generated from your selected files. Each one cites its source.</p>
          </div>
          <div className="info-card">
            <Icon name="memory" />
            <strong>Separate from memory</strong>
            <p className="small muted">File text never becomes a personal memory. Deleting a file removes its text and the answers that quoted it.</p>
          </div>
        </div>
      </Panel>
    </>
  );
}
