import { useEffect, useState } from 'react';
import { api } from '../api';
import type { DocumentSummary } from '../../shared/documents';
import type { SectionProps } from '../section-props';
import { buildLearningProfile } from '../../shared/learning';
import { Badge, Empty, Panel, timeAgo } from '../ui';
import { Icon } from '../icons';
import { docExtent, openSavedConversation, savedStudyAction } from '../format';

interface ConversationRow {
  id: string;
  title: string;
  messages: number;
  updatedAt: string;
}

const QUICK_ACTIONS = [
  { id: 'summarise', title: 'Summarize a document', hint: 'Short bullet points with page citations', icon: 'files' },
  { id: 'simple', title: 'Explain a topic', hint: 'Simple words, with an everyday example', icon: 'book' },
  { id: 'mcq', title: 'Generate MCQs', hint: 'Four options, answer and reason', icon: 'quiz' },
  { id: 'revision', title: 'Create revision notes', hint: 'Grouped by topic, ready to revise', icon: 'note' },
];

export default function Dashboard({ snap, go, account, openAuth }: SectionProps) {
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [conversations, setConversations] = useState<ConversationRow[]>([]);

  useEffect(() => {
    void (async () => {
      try {
        const result = await api.listDocuments();
        setDocuments(result.documents);
      } catch {
        setDocuments([]);
      }
      try {
        const result = await api.listConversations();
        setConversations(result.conversations);
      } catch {
        setConversations([]);
      }
    })();
  }, [snap.principal.email]);

  const learning = buildLearningProfile(snap.state.memories);
  const name = account ? account.firstName || account.email.split('@')[0] : 'student';
  const recentConversations = [...conversations]
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, 4);
  const recentDocuments = documents.slice(0, 4);
  const recentActivity = [...snap.state.decisions].reverse().slice(0, 4);

  const startStudy = (action: string) => {
    // MCQs need the scored quiz flow, which lives in Practice & Quiz.
    if (action === 'mcq') {
      go('practice');
      return;
    }
    savedStudyAction(action);
    go('study');
  };

  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">Your learning workspace</span>
          <h2>Welcome back, {name}.</h2>
          <p>
            Study from your own documents, practice with real questions, and let Mnemo remember your goals and the
            topics you find hard.
          </p>
          <div className="hero-actions">
            <button className="btn primary" onClick={() => go('chat')}>
              Start a new conversation <Icon name="arrow" size={16} />
            </button>
            <button className="btn" onClick={() => go('files')}>Upload a document</button>
          </div>
        </div>
        <div className="hero-side">
          <div className="hero-stat">
            <span className="dim small">Documents</span>
            <strong>{documents.length}</strong>
          </div>
          <div className="hero-stat">
            <span className="dim small">Conversations</span>
            <strong>{conversations.length}</strong>
          </div>
          <div className="hero-stat">
            <span className="dim small">Learning topics</span>
            <strong>{learning.topics.length}</strong>
          </div>
        </div>
      </section>

      <Panel title="Quick actions" sub="Start a study task from your documents">
        <div className="quick-grid">
          {QUICK_ACTIONS.map((action) => (
            <button key={action.id} className="quick-card" onClick={() => startStudy(action.id)}>
              <span className="quick-icon"><Icon name={action.icon} /></span>
              <strong>{action.title}</strong>
              <span className="small muted">{action.hint}</span>
            </button>
          ))}
        </div>
      </Panel>

      <div className="dash-grid">
        <Panel
          title="Continue learning"
          sub="Recent documents, conversations and topics"
          right={<button className="btn small" onClick={() => go('files')}>All files</button>}
        >
          <div className="stack">
            <div className="sub-head">Recent documents</div>
            {recentDocuments.length === 0 ? (
              <Empty>
                No documents yet.{' '}
                {snap.principal.kind === 'account' ? (
                  <button className="link-btn" onClick={() => go('files')}>Upload your first file</button>
                ) : (
                  <button className="link-btn" onClick={openAuth}>Sign in to upload your first file</button>
                )}
                .
              </Empty>
            ) : (
              recentDocuments.map((doc) => (
                <button
                  key={doc.id}
                  className="row-item"
                  onClick={() => {
                    savedStudyAction('summarise');
                    try {
                      localStorage.setItem('mnemo.study.doc', doc.id);
                    } catch {
                      // ignore
                    }
                    go('study');
                  }}
                >
                  <span className="file-dot">{doc.kind.toUpperCase()}</span>
                  <span className="row-item-main">
                    <strong>{doc.name}</strong>
                    <span className="dim small">{docExtent(doc)} · {timeAgo(doc.uploadedAt)}</span>
                  </span>
                  <Icon name="arrow" size={15} />
                </button>
              ))
            )}

            <div className="sub-head">Previous conversations</div>
            {recentConversations.length === 0 ? (
              <Empty>No conversations yet. <button className="link-btn" onClick={() => go('chat')}>Ask your first question</button>.</Empty>
            ) : (
              recentConversations.map((conversation) => (
                <button
                  key={conversation.id}
                  className="row-item"
                  onClick={() => {
                    openSavedConversation(conversation.id);
                    go('chat');
                  }}
                >
                  <span className="file-dot chat-dot"><Icon name="chat" size={14} /></span>
                  <span className="row-item-main">
                    <strong>{conversation.title}</strong>
                    <span className="dim small">{conversation.messages} messages · {timeAgo(conversation.updatedAt)}</span>
                  </span>
                  <Icon name="arrow" size={15} />
                </button>
              ))
            )}

            <div className="sub-head">Unfinished topics</div>
            {learning.pending.length === 0 && learning.struggling.length === 0 ? (
              <Empty>
                Nothing pending. Tell the AI a topic you are working on, or a topic you find difficult.
              </Empty>
            ) : (
              <div className="inline">
                {[...learning.pending, ...learning.struggling].slice(0, 6).map((topic) => (
                  <Badge key={topic.memoryId} tone={topic.status === 'struggling' ? 'warn' : 'info'}>
                    {topic.topic}
                  </Badge>
                ))}
              </div>
            )}
          </div>
        </Panel>

        <Panel
          title="Learning overview"
          sub="From your stored learning memories"
          right={<button className="btn small" onClick={() => go('progress')}>My Progress</button>}
        >
          <div className="overview-list">
            <div>
              <span className="dim small">Current goals</span>
              {learning.goals.length === 0 ? <p className="small muted">No goal recorded yet.</p> : learning.goals.map((goal) => (
                <p key={goal.memoryId} className="small">{goal.content}</p>
              ))}
            </div>
            <div className="topic-counts">
              <div><strong>{learning.completed.length}</strong><span className="dim small">Completed</span></div>
              <div><strong>{learning.pending.length}</strong><span className="dim small">Pending</span></div>
              <div><strong>{learning.struggling.length}</strong><span className="dim small">Difficult</span></div>
            </div>
            <div>
              <span className="dim small">Recent learning activity</span>
              {recentActivity.length === 0 ? (
                <p className="small muted">No activity yet.</p>
              ) : (
                <ul className="activity-list">
                  {recentActivity.map((decision) => (
                    <li key={decision.id}>
                      <span className="small">{decision.summary}</span>
                      <span className="dim small">{timeAgo(decision.at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {!learning.hasData ? (
              <p className="small muted">
                Your overview fills up when you tell the AI things like “I am preparing for my exams” or “I finished
                the chapter on cell division”.
              </p>
            ) : null}
          </div>
        </Panel>
      </div>
    </>
  );
}
