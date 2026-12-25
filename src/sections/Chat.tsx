import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { api, type Snapshot } from '../api';
import type { SectionProps } from '../section-props';
import type { ChatMessage } from '../../shared/types';
import { sourceLabel, type DocumentSummary } from '../../shared/documents';
import { STUDY_ACTIONS } from '../../shared/study';
import { buildLearningProfile, formatLearningContext } from '../../shared/learning';
import { Badge, Banner, Empty, Panel, timeAgo } from '../ui';
import { MessageText } from '../markdown';

const LAST_KEY = 'mnemo.chat.last';

const AGENT_CHOICES = [
  { id: 'owner', label: 'You (owner)' },
  { id: 'agent.assistant', label: 'Personal Assistant' },
  { id: 'agent.study', label: 'Study Agent' },
  { id: 'agent.career', label: 'Career Agent' },
  { id: 'agent.research', label: 'Research Agent' },
];

const MEMORY_EXAMPLES = [
  'Remember that I am preparing for GATE 2028.',
  'I am struggling with backpropagation.',
  'I now understand backpropagation.',
  'What should I study today?',
];

interface Props extends SectionProps {
  openAuth: () => void;
}

/** Turn a raw error into a sentence a student can act on. */
function friendlyError(message: string): string {
  if (/cannot reach the mnemo api/i.test(message)) {
    return 'Cannot reach the Mnemo server. Check that it is running, then try again.';
  }
  if (/quota|resource_exhausted|429/i.test(message)) {
    return 'The model has reached its limit for now. Try again in a few minutes, or turn the model off to use local mode.';
  }
  if (/rejected the api key/i.test(message)) {
    return 'The server model key was rejected. Ask the owner to check GEMINI_API_KEY on the server.';
  }
  if (/timed out|did not answer within/i.test(message)) {
    return 'The model took too long to answer. Try a shorter question.';
  }
  if (/file is too large|15 mb/i.test(message)) {
    return 'That file is too large. Upload one file of at most 15 MB.';
  }
  return message;
}

export default function Chat({ snap, setSnap, notify, go, openAuth }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(LAST_KEY);
    } catch {
      return null;
    }
  });
  const [conversations, setConversations] = useState<{ id: string; title: string; messages: number; updatedAt: string }[]>([]);
  const [agentId, setAgentId] = useState('owner');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [useLlm, setUseLlm] = useState(true);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [documentsNeedAccount, setDocumentsNeedAccount] = useState(false);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [savingNote, setSavingNote] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const refreshList = useCallback(async () => {
    try {
      const result = await api.listConversations();
      setConversations(result.conversations);
      return result.conversations;
    } catch {
      return [];
    }
  }, []);

  const openConversation = useCallback(async (id: string) => {
    try {
      const result = await api.getConversation(id);
      setMessages(result.conversation.messages);
      setConversationId(id);
      setAgentId(result.conversation.agentId);
      setShowHistory(false);
      try {
        localStorage.setItem(LAST_KEY, id);
      } catch {
        // ignore storage limits
      }
    } catch {
      setConversationId(null);
      setMessages([]);
    }
  }, []);

  const refreshDocuments = useCallback(async () => {
    try {
      const result = await api.listDocuments();
      setDocuments(result.documents);
      setDocumentsNeedAccount(result.requiresAccount);
      setSelectedDocIds((prev) => prev.filter((id) => result.documents.some((doc) => doc.id === id)));
    } catch {
      // A document list is not needed for memory chat.
    }
  }, []);

  useEffect(() => {
    void refreshDocuments();
  }, [refreshDocuments, snap.principal.email]);

  useEffect(() => {
    void (async () => {
      const list = await refreshList();
      const saved = conversationId;
      if (saved && list.some((c) => c.id === saved)) await openConversation(saved);
      else if (saved) {
        setConversationId(null);
        try {
          localStorage.removeItem(LAST_KEY);
        } catch {
          // ignore
        }
      }
    })();
    // Only on mount: the list refresh runs after each turn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, busy]);

  const send = async (text: string) => {
    const message = text.trim();
    if (message.length < 2 || busy) return;
    setBusy(true);
    setError(null);
    setShowHistory(false);
    // Optimistic user bubble so typing feels immediate.
    const optimistic: ChatMessage = {
      id: `local_${Date.now()}`,
      conversationId: conversationId ?? 'pending',
      role: 'user',
      text: message,
      at: new Date().toISOString(),
      agentId,
    };
    setMessages((prev) => [...prev, optimistic]);
    setDraft('');
    try {
      const result = await api.chat({
        message,
        agentId,
        conversationId: conversationId ?? undefined,
        useLlm,
        documentIds: selectedDocIds.length > 0 ? selectedDocIds : undefined,
      });
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== optimistic.id),
        result.userMessage,
        result.assistantMessage,
      ]);
      setConversationId(result.conversation.id);
      try {
        localStorage.setItem(LAST_KEY, result.conversation.id);
      } catch {
        // ignore
      }
      setSnap(result.state as Snapshot);
      await refreshList();
    } catch (err) {
      const friendly = friendlyError((err as Error).message);
      setMessages((prev) => prev.filter((m) => m.id !== optimistic.id));
      setDraft(message);
      setError(friendly);
      notify(friendly, true);
    } finally {
      setBusy(false);
    }
  };

  const uploadFile = async (file: File) => {
    if (documentsNeedAccount) {
      setDocError('Sign in to upload study documents. They stay private to your account.');
      openAuth();
      return;
    }
    setUploading(true);
    setDocError(null);
    try {
      const result = await api.uploadDocument(file);
      setDocuments(result.documents);
      // Ask about the new file by default, so "summarise this" works at once.
      setSelectedDocIds((prev) => [...new Set([...prev, result.document.id])]);
      notify(`Uploaded ${result.document.name}. Its text is ready for questions, and it is not a personal memory.`);
    } catch (err) {
      const message = friendlyError((err as Error).message);
      setDocError(message);
      notify(message, true);
    } finally {
      setUploading(false);
    }
  };

  const removeFile = async (doc: DocumentSummary) => {
    if (!window.confirm(`Remove "${doc.name}"? Its extracted text and retrieval index are deleted.`)) return;
    setDocError(null);
    try {
      const result = await api.deleteDocument(doc.id);
      setDocuments(result.documents);
      setSelectedDocIds((prev) => prev.filter((id) => id !== doc.id));
      setSnap(await api.getState());
      if (conversationId) await openConversation(conversationId);
      notify(
        `Removed ${result.removed.name}. ${result.answersRemoved} earlier answer(s) that quoted it were removed too.`,
      );
    } catch (err) {
      const message = friendlyError((err as Error).message);
      setDocError(message);
      notify(message, true);
    }
  };

  const toggleDoc = (id: string) => {
    setSelectedDocIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const startNew = () => {
    setMessages([]);
    setConversationId(null);
    setError(null);
    setShowHistory(false);
    try {
      localStorage.removeItem(LAST_KEY);
    } catch {
      // ignore
    }
  };

  const removeConversation = async (id: string) => {
    try {
      await api.deleteConversation(id);
      if (id === conversationId) startNew();
      await refreshList();
    } catch (err) {
      notify(friendlyError((err as Error).message), true);
    }
  };

  const confirm = async (id: string, accept: boolean) => {
    setBusy(true);
    try {
      const result = await api.confirmConflict(id, accept);
      setSnap(result.state);
      setMessages((prev) =>
        prev.map((m) =>
          m.pendingMemoryIds?.includes(id)
            ? { ...m, pendingMemoryIds: m.pendingMemoryIds.filter((x) => x !== id) }
            : m,
        ),
      );
      notify(result.outcome.message);
    } catch (err) {
      notify(friendlyError((err as Error).message), true);
    } finally {
      setBusy(false);
    }
  };

  const saveAsNote = async (message: ChatMessage) => {
    const firstLine = message.text.split('\n').find((line) => line.trim().length > 0) ?? 'Saved answer';
    const title = firstLine.replace(/^#+\s*/, '').replace(/\*\*/g, '').slice(0, 90) || 'Saved answer';
    setSavingNote(message.id);
    try {
      await api.createNote({
        title,
        content: message.text,
        subject:
          documents
            .filter((doc) => selectedDocIds.includes(doc.id))
            .map((doc) => doc.name)
            .join(', ')
            .slice(0, 60) || 'AI chat',
        origin: 'chat',
      });
      notify('Saved to My Notes.');
    } catch (err) {
      notify(friendlyError((err as Error).message), true);
    } finally {
      setSavingNote(null);
    }
  };

  const modeLabel = snap.llm.mode === 'llm' ? snap.llm.model ?? 'AI active' : 'Deterministic mode';

  // Read-only view of the learning memories recorded by this agent.
  const learning = buildLearningProfile(snap.state.memories);
  const learningLines = learning.hasData ? formatLearningContext(learning).split('\n').filter(Boolean) : [];

  const scopeNames = documents.filter((doc) => selectedDocIds.includes(doc.id)).map((doc) => doc.name);
  const scopeLabel =
    scopeNames.length === 0 ? 'All documents' : scopeNames.length === 1 ? scopeNames[0] : `${scopeNames.length} documents`;
  const suggestions = documents.length > 0 ? STUDY_ACTIONS : [];
  const textareaRows = Math.min(7, Math.max(1, draft.split('\n').length));

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void uploadFile(file);
  };

  return (
    <div className="chat-layout">
      <div className="chat-main">
        <Panel
          title="Talk to the Mnemo agent"
          sub="Study from your own material, or talk about what it remembers."
          right={
            <>
              <Badge tone={snap.llm.mode === 'llm' ? 'good' : 'warn'}>{modeLabel}</Badge>
              <span className="history-wrap">
                <button
                  className={`btn small ${showHistory ? 'active' : ''}`}
                  onClick={() => setShowHistory((v) => !v)}
                  aria-expanded={showHistory}
                >
                  History ({conversations.length})
                </button>
                {showHistory ? (
                  <div className="history-pop">
                    <div className="inline" style={{ justifyContent: 'space-between' }}>
                      <strong className="small">Previous conversations</strong>
                      <button className="btn small" onClick={startNew}>New</button>
                    </div>
                    {conversations.length === 0 ? (
                      <Empty>No saved conversations yet.</Empty>
                    ) : (
                      conversations.map((conversation) => (
                        <div key={conversation.id} className="history-row">
                          <button
                            className={`conv-row ${conversation.id === conversationId ? 'active' : ''}`}
                            onClick={() => void openConversation(conversation.id)}
                          >
                            <span>{conversation.title}</span>
                            <span className="dim small">{conversation.messages} turns · {timeAgo(conversation.updatedAt)}</span>
                          </button>
                          <button
                            className="btn danger small"
                            title="Delete this conversation"
                            onClick={() => void removeConversation(conversation.id)}
                          >
                            ×
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                ) : null}
              </span>
              <button className="btn small" onClick={startNew}>New conversation</button>
            </>
          }
          className="chat-panel"
        >
          {snap.principal.kind === 'demo' ? (
            <Banner tone="warn">
              You are in the shared demo workspace. Anyone with the link sees this memory.{' '}
              <button className="link-btn" onClick={openAuth}>Sign in or create an account</button> to get a private workspace and upload documents.
            </Banner>
          ) : null}

          <div className="chat-controls">
            <label className="field" style={{ flex: '0 0 220px' }}>
              <span>Acting as</span>
              <select className="input" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
                {AGENT_CHOICES.map((choice) => (
                  <option key={choice.id} value={choice.id}>{choice.label}</option>
                ))}
              </select>
            </label>
            <label className="inline small muted" style={{ marginTop: 18 }}>
              <input type="checkbox" checked={useLlm} onChange={(e) => setUseLlm(e.target.checked)} />
              Use the model when a server key exists
            </label>
          </div>

          <div
            className={`chat-body ${dragging ? 'drop-target' : ''}`}
            aria-live="polite"
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            {messages.length === 0 ? (
              <div className="chat-welcome">
                <Empty>
                  Ask a question about your uploaded notes, or tell the agent something worth remembering. Each
                  document answer shows its page or slide, and its source is listed under the reply.
                </Empty>
              </div>
            ) : null}

            {messages.map((message) => (
              <article key={message.id} className={`bubble ${message.role}`}>
                <div className="bubble-head">
                  <strong>{message.role === 'user' ? 'You' : AGENT_CHOICES.find((a) => a.id === message.agentId)?.label ?? message.agentId}</strong>
                  <span className="dim small">{timeAgo(message.at)}</span>
                  {message.mode ? <Badge tone={message.mode === 'llm' ? 'good' : 'warn'}>{message.mode}</Badge> : null}
                </div>
                {message.role === 'user' ? <p className="bubble-text">{message.text}</p> : <MessageText text={message.text} />}

                {message.sources && message.sources.length > 0 ? (
                  <div className="source-block">
                    <div className="dim small">From your documents · not personal memory</div>
                    <div className="inline" style={{ flexWrap: 'wrap' }}>
                      {message.sources.map((source, index) => (
                        <span
                          key={`${source.docId}-${source.page ?? source.slide ?? index}`}
                          className="source-badge"
                          title={source.heading ?? source.documentName}
                        >
                          {sourceLabel(source)}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}

                {message.pendingMemoryIds && message.pendingMemoryIds.length > 0 ? (
                  <div className="bubble-actions">
                    {message.pendingMemoryIds.map((id) => (
                      <span key={id} className="inline">
                        <button className="btn primary small" disabled={busy} onClick={() => void confirm(id, true)}>Confirm change</button>
                        <button className="btn danger small" disabled={busy} onClick={() => void confirm(id, false)}>Keep old memory</button>
                      </span>
                    ))}
                  </div>
                ) : null}

                {message.role === 'agent' ? (
                  <div className="bubble-actions">
                    <button
                      className="btn small"
                      onClick={() => void saveAsNote(message)}
                      disabled={savingNote === message.id}
                    >
                      {savingNote === message.id ? 'Saving…' : 'Save to My Notes'}
                    </button>
                  </div>
                ) : null}

                {message.role === 'agent' && message.trace && message.trace.length > 0 ? (
                  <details className="activity">
                    <summary>
                      Memory activity: {message.usedMemories?.length ?? 0} used
                      {message.blocked?.length ? `, ${message.blocked.length} blocked` : ''}
                      {message.sources?.length ? `, ${message.sources.length} document section(s)` : ''}
                      {`, ${message.trace.length} steps`}
                    </summary>
                    <ol className="trace">
                      {message.trace.map((step, index) => (
                        <li key={`${step.phase}-${index}`} className={step.ok ? 'ok' : 'warn'}>
                          <span className="mono-sm">{step.phase}</span>
                          <strong>{step.label}</strong>
                          <span className="small muted">{step.detail}</span>
                        </li>
                      ))}
                    </ol>
                    {message.usedMemories && message.usedMemories.length > 0 ? (
                      <div className="stack" style={{ marginTop: 8 }}>
                        <div className="dim small">Why these memories were used</div>
                        {message.usedMemories.map((memory) => (
                          <div key={memory.memoryId} className="memory-chip">
                            <div className="inline">
                              <Badge>{memory.category}</Badge>
                              <Badge tone={memory.origin === 'explicit' ? 'info' : 'warn'}>{memory.origin}</Badge>
                              <span className="dim mono-sm">{memory.memoryId}</span>
                            </div>
                            <div className="small">{memory.content}</div>
                            <div className="dim small">{memory.reasons.join(' · ')}</div>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {message.blocked && message.blocked.length > 0 ? (
                      <div className="stack" style={{ marginTop: 8 }}>
                        <div className="dim small">Blocked by the Context Firewall</div>
                        {message.blocked.map((block) => (
                          <div key={block.memoryId} className="small bad-text">
                            {block.memoryId}: {block.reason}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </details>
                ) : null}
              </article>
            ))}

            {busy ? (
              <div className="bubble agent typing">
                <div className="bubble-head"><strong>Mnemo</strong><span className="dim small">working…</span></div>
                <div className="typing-dots" aria-label="Answer in progress"><span /><span /><span /></div>
                <p className="bubble-text muted">
                  {selectedDocIds.length > 0 ? `Reading ${scopeLabel}…` : 'Reading your question and memories…'}
                </p>
              </div>
            ) : null}
            <div ref={endRef} />
          </div>

          {error ? (
            <Banner tone="warn">
              {error}{' '}
              {draft.trim().length > 1 ? (
                <button className="link-btn" onClick={() => void send(draft)} disabled={busy}>Try again</button>
              ) : null}
            </Banner>
          ) : null}

          {suggestions.length > 0 ? (
            <div className="suggest-row" aria-label="Suggested study actions">
              <span className="dim small">Study actions</span>
              {suggestions.map((action) => (
                <button
                  key={action.id}
                  className="chip"
                  disabled={busy}
                  title={action.prompt}
                  onClick={() => void send(action.prompt)}
                >
                  {action.label}
                </button>
              ))}
            </div>
          ) : (
            <div className="suggest-row" aria-label="Suggested messages">
              <span className="dim small">Try this</span>
              {MEMORY_EXAMPLES.map((example) => (
                <button key={example} className="chip" disabled={busy} onClick={() => void send(example)}>
                  {example}
                </button>
              ))}
            </div>
          )}

          <div
            className={`composer ${dragging ? 'drop-target' : ''}`}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <div className="composer-scope">
              <span className="dim small">Ask about</span>
              <button
                className={`chip ${selectedDocIds.length === 0 ? 'on' : ''}`}
                onClick={() => setSelectedDocIds([])}
                title="Search every uploaded document"
              >
                All documents
              </button>
              {documents.map((doc) => (
                <button
                  key={doc.id}
                  className={`chip ${selectedDocIds.includes(doc.id) ? 'on' : ''}`}
                  onClick={() => toggleDoc(doc.id)}
                  title={selectedDocIds.includes(doc.id) ? 'Remove from this question' : 'Use this document'}
                >
                  {doc.name}
                </button>
              ))}
              {documents.length === 0 ? <span className="dim small">No documents uploaded yet</span> : null}
            </div>

            <textarea
              className="input composer-input"
              value={draft}
              rows={textareaRows}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send(draft);
                }
              }}
              placeholder="Ask about your notes, or say what you want to remember. Enter sends, Shift+Enter adds a line."
              maxLength={4000}
            />

            <div className="composer-actions">
              <input
                ref={fileRef}
                type="file"
                accept=".pdf,.ppt,.pptx,.docx"
                style={{ display: 'none' }}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void uploadFile(file);
                }}
              />
              <button
                className="btn small attach-btn"
                onClick={() => (documentsNeedAccount ? openAuth() : fileRef.current?.click())}
                disabled={uploading}
                title={
                  documentsNeedAccount
                    ? 'Sign in to upload study documents'
                    : 'Upload PDF, PPT, PPTX or DOCX'
                }
              >
                {uploading ? 'Reading file…' : '📎 Attach PDF, PPT or DOCX'}
              </button>
              <span className="dim small">
                {selectedDocIds.length > 0 ? `Scope: ${scopeLabel}` : 'Drag a file here to upload'}
              </span>
              <button
                className="btn primary"
                onClick={() => void send(draft)}
                disabled={busy || draft.trim().length < 2}
              >
                {busy ? 'Sending…' : 'Send'}
              </button>
            </div>
          </div>

          <p className="dim small" style={{ marginTop: 8 }}>
            {snap.llm.mode === 'llm'
              ? 'A server-side model writes the answer. Your learning profile shapes the explanation, and document text stays out of personal memory.'
              : 'No model key is set. Answers quote stored memory or extracted document text and are labelled deterministic. This is a working memory demo, not a model demo.'}
          </p>
        </Panel>

        <Panel title="Memory this agent can use" sub="A quick view of the current store">
          <div className="inline">
            <Badge tone="good">{snap.stats.active} active</Badge>
            <Badge tone="warn">{snap.stats.pending} awaiting your decision</Badge>
            <Badge>{snap.stats.chatTurns} chat turns stored</Badge>
            <button className="btn small" onClick={() => go('vault')}>Open Memory Vault</button>
            <button className="btn small" onClick={() => go('permissions')}>Review permissions</button>
          </div>
        </Panel>
      </div>

      <aside className="chat-side">
        <Panel
          title="Study documents"
          sub="Private to this workspace. Kept separate from personal memory."
          right={
            <button
              className="btn small"
              onClick={() => (documentsNeedAccount ? openAuth() : fileRef.current?.click())}
              disabled={uploading}
            >
              {uploading ? 'Reading…' : 'Upload'}
            </button>
          }
        >
          {documentsNeedAccount ? (
            <Banner tone="warn">
              <button className="link-btn" onClick={openAuth}>Sign in</button> to upload PDF, PPT, PPTX or DOCX
              study material. Documents are private to an account and are never put in the shared demo.
            </Banner>
          ) : (
            <p className="dim small" style={{ marginTop: 0 }}>
              PDF, PPT, PPTX or DOCX. Up to 15 MB each. Mnemo extracts pages, slides, headings and text for
              questions. Uploaded text is not saved as a personal memory.
            </p>
          )}
          {docError ? <Banner tone="warn">{docError}</Banner> : null}
          {documents.length === 0 && !documentsNeedAccount ? (
            <Empty>No documents yet. Upload your notes, a chapter PDF or a lecture deck.</Empty>
          ) : null}
          <div className="stack">
            {documents.map((doc) => (
              <div key={doc.id} className="memory-chip">
                <div className="inline" style={{ justifyContent: 'space-between', gap: 8 }}>
                  <span className="small">{doc.name}</span>
                  <Badge>{doc.kind}</Badge>
                </div>
                <div className="dim small">
                  {doc.pageCount ? `${doc.pageCount} pages` : doc.slideCount ? `${doc.slideCount} slides` : `${doc.sectionCount} text sections`}
                  {` · ${doc.wordCount.toLocaleString()} words`}
                  {selectedDocIds.includes(doc.id) ? ' · in scope' : ''}
                </div>
                {doc.warnings.length > 0 ? <div className="dim small">{doc.warnings[0]}</div> : null}
                <div className="inline" style={{ justifyContent: 'flex-end' }}>
                  <button className="btn small" onClick={() => toggleDoc(doc.id)}>
                    {selectedDocIds.includes(doc.id) ? 'Deselect' : 'Select'}
                  </button>
                  <button className="btn danger small" onClick={() => void removeFile(doc)}>Remove</button>
                </div>
              </div>
            ))}
          </div>
        </Panel>

        <Panel title="Learning profile" sub="Read-only, built from stored memories">
          {learningLines.length === 0 ? (
            <Empty>
              No learning memories yet. Tell the agent a study goal, a topic you completed or a topic you find
              difficult, and it appears here.
            </Empty>
          ) : (
            <ul className="small" style={{ margin: 0, paddingLeft: 16 }}>
              {learningLines.map((line) => (
                <li key={line}>
                  {line}
                  {line.startsWith('Difficult topic') ? <> <Badge tone="warn">needs work</Badge></> : null}
                  {line.startsWith('Completed topic') ? <> <Badge tone="good">done</Badge></> : null}
                </li>
              ))}
            </ul>
          )}
          {learning.hasData ? (
            <p className="dim small" style={{ marginTop: 8 }}>
              {learning.topics.length} topic(s). Progress updates when you say you completed a topic or still find
              it hard. Updates go through the normal memory rules.
            </p>
          ) : null}
        </Panel>

        <Panel title="Conversations" sub="Stored in this workspace">
          {conversations.length === 0 ? (
            <Empty>No saved conversations yet.</Empty>
          ) : (
            <div className="stack">
              {conversations.map((conversation) => (
                <button
                  key={conversation.id}
                  className={`conv-row ${conversation.id === conversationId ? 'active' : ''}`}
                  onClick={() => void openConversation(conversation.id)}
                >
                  <span>{conversation.title}</span>
                  <span className="dim small">{conversation.messages} turns · {timeAgo(conversation.updatedAt)}</span>
                </button>
              ))}
            </div>
          )}
        </Panel>

        <Panel title="What happens in one turn" sub="The same pipeline for every message">
          <ol className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
            <li>Intent: remember, ask, correct, confirm or forget.</li>
            <li>Extraction: keyword rules, or the server model when a key exists.</li>
            <li>Governed write: duplicates merge, protected changes wait for you.</li>
            <li>Retrieval: relevance, recency, confidence, then the permission check.</li>
            <li>Documents: only the picked files, ranked by the question, with page or slide.</li>
            <li>Answer: built from the retrieved memories and document sections only.</li>
          </ol>
        </Panel>
        <Panel title="Try this">
          <div className="stack small muted">
            <span>1. Upload a chapter PDF or lecture deck.</span>
            <span>2. Pick it under “Ask about”, then use a study action.</span>
            <span>3. Check the page or slide in each answer and the sources below it.</span>
            <span>4. Store a fact and open “Memory activity”.</span>
            <span>5. Remove the document and confirm its text is gone.</span>
          </div>
        </Panel>
      </aside>
    </div>
  );
}
