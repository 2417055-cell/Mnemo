import { useCallback, useEffect, useState } from 'react';
import { api, type Snapshot } from '../api';
import type { SectionProps } from '../section-props';
import type { DocumentSummary } from '../../shared/documents';
import type { ChatSource } from '../../shared/types';
import { MessageText } from '../markdown';
import { Badge, Banner, Empty, Panel } from '../ui';
import { Icon } from '../icons';
import { sourceLabel } from '../../shared/documents';

const TOOLS = [
  { id: 'summarise', label: 'Document summary', icon: 'files', prompt: 'Summarise this document in 6 short bullet points. Cite the page or slide for each point.' },
  { id: 'simple', label: 'Simple explanation', icon: 'book', prompt: 'Explain the main topic of this document in simple language, as if I am new to it.' },
  { id: 'detailed', label: 'Detailed explanation', icon: 'book', prompt: 'Give a detailed, step-by-step explanation of the main topic in this document.' },
  { id: 'exam-questions', label: 'Exam questions', icon: 'quiz', prompt: 'Generate 8 important exam questions from this document, with short model answers.' },
  { id: 'revision', label: 'Revision notes', icon: 'note', prompt: 'Create revision notes from this document, grouped by topic.' },
  { id: 'examples', label: 'Practical examples', icon: 'chat', prompt: 'Explain the key concepts in this document with practical examples.' },
  { id: 'compare', label: 'Topic comparison', icon: 'progress', prompt: 'Compare the main topics or concepts in this document. Use a point-by-point list of similarities and differences, and say when to use each.' },
  { id: 'terminology', label: 'Key terminology', icon: 'files', prompt: 'List the key terms in this document. For each term give a one-sentence definition and an example.' },
];

interface StudyAnswer {
  text: string;
  sources: ChatSource[];
  mode?: 'llm' | 'deterministic';
  tool: string;
}

export default function StudySpace({ snap, setSnap, notify, go, openAuth }: SectionProps) {
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [busyTool, setBusyTool] = useState<string | null>(null);
  const [answer, setAnswer] = useState<StudyAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pendingTool, setPendingTool] = useState<string | null>(null);
  const needsAccount = snap.principal.kind !== 'account';

  const load = useCallback(async () => {
    try {
      const result = await api.listDocuments();
      setDocuments(result.documents);
      const saved = (() => {
        try {
          return localStorage.getItem('mnemo.study.doc');
        } catch {
          return null;
        }
      })();
      try {
        localStorage.removeItem('mnemo.study.doc');
      } catch {
        // ignore
      }
      const savedValid = saved && result.documents.some((doc) => doc.id === saved);
      setSelected(savedValid ? [saved] : result.documents.map((doc) => doc.id));
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, snap.principal.email]);

  useEffect(() => {
    const action = (() => {
      try {
        return localStorage.getItem('mnemo.study.action');
      } catch {
        return null;
      }
    })();
    if (!action) return;
    try {
      localStorage.removeItem('mnemo.study.action');
    } catch {
      // ignore
    }
    // Opens the matching tool once documents are loaded.
    const tool = TOOLS.find((item) => item.id === action);
    if (tool) setPendingTool(tool.id);
  }, []);

  const runTool = async (tool: (typeof TOOLS)[number]) => {
    if (documents.length === 0) return;
    setPendingTool(null);
    setBusyTool(tool.id);
    setError(null);
    try {
      const result = await api.chat({
        message: tool.prompt,
        agentId: 'owner',
        useLlm: true,
        documentIds: selected.length > 0 ? selected : undefined,
      });
      setAnswer({
        text: result.assistantMessage.text,
        sources: result.assistantMessage.sources ?? [],
        mode: result.assistantMessage.mode,
        tool: tool.label,
      });
      setSnap(result.state as Snapshot);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyTool(null);
    }
  };

  // A quick action from the Dashboard starts the tool as soon as files are ready.
  useEffect(() => {
    if (!pendingTool || documents.length === 0 || busyTool) return;
    const tool = TOOLS.find((item) => item.id === pendingTool);
    if (tool) void runTool(tool);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingTool, documents.length]);

  const saveAnswer = async () => {
    if (!answer) return;
    setSaving(true);
    try {
      await api.createNote({
        title: `${answer.tool}${selected.length === 1 ? ` — ${documents.find((doc) => doc.id === selected[0])?.name ?? ''}` : ''}`.slice(0, 110),
        content: answer.text,
        subject: documents.filter((doc) => selected.includes(doc.id)).map((doc) => doc.name).join(', ').slice(0, 60) || 'Study Space',
        origin: 'chat',
      });
      notify('Saved to My Notes.');
    } catch (err) {
      notify((err as Error).message, true);
    } finally {
      setSaving(false);
    }
  };

  const toggle = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((value) => value !== id) : [...prev, id]));
  };

  if (documents.length === 0) {
    return (
      <Panel title="Study Space" sub="Study from your own uploaded material">
        <div className="empty-state">
          <span className="empty-icon"><Icon name="book" size={28} /></span>
          <h3>Add a document to start studying</h3>
          <p className="muted small">
            Upload a PDF, PPTX or DOCX file. Then Mnemo can summarise it, explain it, make exam questions and write
            revision notes, with page or slide citations.
          </p>
          <button className="btn primary" onClick={() => (needsAccount ? openAuth?.() : go('files'))}>
            {needsAccount ? 'Sign in to upload' : 'Go to My Files'}
          </button>
        </div>
      </Panel>
    );
  }

  return (
    <>
      <div className="study-layout">
        <Panel title="Choose material" sub="Only the selected files are used">
          <div className="stack">
            <div className="inline">
              <button className="btn small" onClick={() => setSelected(documents.map((doc) => doc.id))}>Select all</button>
              <button className="btn ghost small" onClick={() => setSelected([])}>Clear</button>
            </div>
            {documents.map((doc) => (
              <label key={doc.id} className={`doc-check ${selected.includes(doc.id) ? 'on' : ''}`}>
                <input type="checkbox" checked={selected.includes(doc.id)} onChange={() => toggle(doc.id)} />
                <span className={`file-type ${doc.kind}`}>{doc.kind.toUpperCase()}</span>
                <span className="doc-check-main">
                  <strong>{doc.name}</strong>
                  <span className="dim small">
                    {doc.pageCount ? `${doc.pageCount} pages` : doc.slideCount ? `${doc.slideCount} slides` : `${doc.sectionCount} sections`}
                    {' · '}{doc.wordCount.toLocaleString()} words
                  </span>
                </span>
              </label>
            ))}
            <button className="link-btn small" onClick={() => go('files')}>Manage files</button>
          </div>
        </Panel>

        <div className="study-main">
          <Panel title="Study tools" sub="A task runs on the selected documents">
            <div className="tool-grid">
              {TOOLS.map((tool) => (
                <button key={tool.id} className="tool-card" onClick={() => void runTool(tool)} disabled={busyTool !== null || selected.length === 0}>
                  <span className="quick-icon"><Icon name={tool.icon} /></span>
                  <span>{tool.label}</span>
                </button>
              ))}
            </div>
            {selected.length === 0 ? <p className="small muted">Select at least one document first.</p> : null}
          </Panel>

          {error ? <Banner tone="warn">{error}</Banner> : null}

          {busyTool ? (
            <Panel title="Working on it" sub="Reading the selected pages">
              <div className="typing-dots" aria-label="Answer in progress"><span /><span /><span /></div>
              <p className="small muted">This can take up to a minute for a long answer.</p>
            </Panel>
          ) : null}

          {answer && !busyTool ? (
            <Panel
              title={answer.tool}
              sub={answer.mode === 'deterministic' ? 'Local mode: quoted document text' : 'Written from your document'}
              right={
                <>
                  <Badge tone={answer.mode === 'llm' ? 'good' : 'warn'}>{answer.mode ?? 'answer'}</Badge>
                  <button className="btn small" onClick={() => void saveAnswer()} disabled={saving}>
                    {saving ? 'Saving…' : 'Save to notes'}
                  </button>
                </>
              }
            >
              <MessageText text={answer.text} />
              {answer.sources.length > 0 ? (
                <div className="source-block">
                  <div className="dim small">From your documents</div>
                  <div className="inline">
                    {answer.sources.map((source, index) => (
                      <span key={`${source.docId}-${source.page ?? source.slide ?? index}`} className="source-badge">
                        {sourceLabel(source)}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
            </Panel>
          ) : null}

          {!answer && !busyTool ? (
            <Panel title="Ready to study" sub="Pick a tool above">
              <Empty>
                A summary opens with the topic and short points. An explanation moves from simple to detailed. Exam
                questions and revision notes are built from this document only.
              </Empty>
            </Panel>
          ) : null}
        </div>
      </div>
    </>
  );
}
