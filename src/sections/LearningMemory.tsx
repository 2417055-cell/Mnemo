import { useState } from 'react';
import { api } from '../api';
import type { MemoryTab, SectionProps } from '../section-props';
import { MEMORY_TABS } from '../section-props';
import { buildLearningProfile, isLearningMemory } from '../../shared/learning';
import { Badge, Banner, Empty, MemoryRow, Panel, timeAgo } from '../ui';
import { Icon } from '../icons';
import Timeline from './Timeline';
import Intelligence from './Intelligence';
import Permissions from './Permissions';
import Forgetting from './Forgetting';
import Passport from './Passport';
import Lab from './Lab';

interface Props extends SectionProps {
  tab: MemoryTab;
  setTab: (tab: MemoryTab) => void;
}

export default function LearningMemory(props: Props) {
  const { snap, setSnap, notify, go, tab, setTab } = props;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [busy, setBusy] = useState(false);

  const memories = snap.state.memories;
  const learningMemories = [...memories]
    .filter(isLearningMemory)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const profile = buildLearningProfile(memories);
  const activeLearning = learningMemories.filter((memory) => memory.status === 'active');

  const saveEdit = async (id: string) => {
    if (editText.trim().length < 3) return;
    setBusy(true);
    try {
      const result = await api.updateMemory(id, { content: editText.trim() });
      setSnap(result.state);
      setEditingId(null);
      notify('Memory corrected. The older version stays in the timeline.');
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    const reason = window.prompt('Why should Mnemo forget this? The reason is kept on the deletion receipt.');
    if (reason === null) return;
    setBusy(true);
    try {
      const result = await api.forget(id, reason.trim() || 'Deleted from Learning Memory');
      setSnap(result.state);
      notify(`Memory deleted and checked in ${result.receipt.layersChecked.length} storage layers. Receipt ${result.receipt.id}.`);
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const banner =
    tab === 'overview' || tab === 'topics' ? (
      <div className="memory-intro">
        <div className="inline">
          <span className="memory-intro-icon"><Icon name="memory" /></span>
          <div>
            <strong>Mnemo remembers what helps your study</strong>
            <p className="small muted">
              Goals, learning preferences, strengths and topic progress are ordinary memories. You can inspect each
              one, correct it or delete it. The Context Firewall decides which agent may read it.
            </p>
          </div>
        </div>
      </div>
    ) : null;

  return (
    <>
      <div className="tabs" role="tablist" aria-label="Learning memory tools">
        {MEMORY_TABS.map((item) => (
          <button
            key={item.id}
            role="tab"
            aria-selected={tab === item.id}
            className={tab === item.id ? 'on' : ''}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {banner}

      {tab === 'overview' ? (
        <>
          <div className="grid cols-3">
            <Panel title="Goals" sub="Academic direction">
              {profile.goals.length === 0 ? <Empty>No goal yet. Say what you are preparing for.</Empty> : (
                <ul className="plain-list">
                  {profile.goals.map((goal) => <li key={goal.memoryId}>{goal.content}</li>)}
                </ul>
              )}
            </Panel>
            <Panel title="Learning preferences" sub="How answers are shaped">
              {profile.preferences.length === 0 ? <Empty>No preference yet.</Empty> : (
                <ul className="plain-list">
                  {profile.preferences.map((preference) => <li key={preference.memoryId}>{preference.content}</li>)}
                </ul>
              )}
            </Panel>
            <Panel title="Strengths" sub="What you understand well">
              {profile.strengths.length === 0 ? <Empty>No strength recorded.</Empty> : (
                <ul className="plain-list">
                  {profile.strengths.map((strength) => <li key={strength.memoryId}>{strength.content}</li>)}
                </ul>
              )}
            </Panel>
          </div>

          <div className="grid cols-4">
            <div className="mini-stat"><span className="dim small">Topics tracked</span><strong>{profile.topics.length}</strong></div>
            <div className="mini-stat"><span className="dim small">Completed</span><strong>{profile.completed.length}</strong></div>
            <div className="mini-stat"><span className="dim small">Pending</span><strong>{profile.pending.length}</strong></div>
            <div className="mini-stat"><span className="dim small">Difficult</span><strong>{profile.struggling.length}</strong></div>
          </div>

          <Panel
            title="Stored learning memories"
            sub="Inspect, correct or delete any fact"
            right={<button className="btn small" onClick={() => setTab('timeline')}>See history</button>}
          >
            {learningMemories.length === 0 ? (
              <Empty>
                Nothing is stored yet. In the chat, say “Remember that I am preparing for my final exams” or “I find
                recursion difficult”. Each statement becomes a memory you can see here.
              </Empty>
            ) : (
              <div className="stack">
                {learningMemories.map((memory) => (
                  <MemoryRow
                    key={memory.id}
                    memory={memory}
                    footer={
                      memory.source.evidence ? (
                        <span className="dim small">Evidence: “{memory.source.evidence.slice(0, 200)}”</span>
                      ) : null
                    }
                    actions={
                      editingId === memory.id ? (
                        <>
                          <textarea
                            className="input"
                            rows={2}
                            value={editText}
                            onChange={(event) => setEditText(event.target.value)}
                          />
                          <button className="btn primary small" disabled={busy} onClick={() => void saveEdit(memory.id)}>
                            Save correction
                          </button>
                          <button className="btn ghost small" onClick={() => setEditingId(null)}>Cancel</button>
                        </>
                      ) : (
                        <>
                          <button className="btn small" onClick={() => { setEditingId(memory.id); setEditText(memory.content); }}>
                            Correct
                          </button>
                          <button className="btn danger small" disabled={busy} onClick={() => void remove(memory.id)}>
                            Forget
                          </button>
                        </>
                      )
                    }
                  />
                ))}
              </div>
            )}
          </Panel>

          <Panel title="How this memory is used" sub="The path for every answer">
            <ol className="plain-list numbered">
              <li>Only active memories that the acting agent may read are retrieved.</li>
              <li>Retrieval ranks relevance, recency and confidence, then the Context Firewall filters the result.</li>
              <li>The learning profile turns those facts into a short personalisation note for the answer.</li>
              <li>A correction adds a new version. The old value stays in History, marked superseded.</li>
              <li>A deletion removes the content and issues a receipt that records the checks.</li>
            </ol>
            <div className="inline">
              <button className="btn small" onClick={() => setTab('permissions')}>Open privacy rules</button>
              <button className="btn small" onClick={() => setTab('deletions')}>Deletion receipts</button>
              <button className="btn small" onClick={() => go('chat')}>Open AI Chat</button>
            </div>
          </Panel>
        </>
      ) : null}

      {tab === 'topics' ? (
        <Panel title="Topic progress" sub="One latest entry per topic">
          {profile.topics.length === 0 ? (
            <Empty>No topics yet. Tell the AI which topics you finished, are working on, or find difficult.</Empty>
          ) : (
            <table className="table">
              <thead>
                <tr><th>Topic</th><th>Status</th><th>Confidence</th><th>Versions</th><th>Updated</th></tr>
              </thead>
              <tbody>
                {profile.topics.map((topic) => (
                  <tr key={topic.memoryId}>
                    <td>{topic.topic}</td>
                    <td>
                      <Badge tone={topic.status === 'completed' ? 'good' : topic.status === 'struggling' ? 'warn' : 'info'}>
                        {topic.status}
                      </Badge>
                    </td>
                    <td>{topic.confidence.toFixed(2)}</td>
                    <td>{topic.versions}</td>
                    <td className="dim">{timeAgo(topic.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {activeLearning.length > 0 ? (
            <p className="dim small" style={{ marginTop: 10 }}>
              {activeLearning.length} active learning memory item(s). Corrections keep the full history.
            </p>
          ) : null}
        </Panel>
      ) : null}

      {tab === 'timeline' ? <Timeline {...props} /> : null}
      {tab === 'quality' ? <Intelligence {...props} /> : null}
      {tab === 'permissions' ? <Permissions {...props} /> : null}
      {tab === 'deletions' ? <Forgetting {...props} /> : null}
      {tab === 'passport' ? <Passport {...props} /> : null}
      {tab === 'lab' ? <Lab {...props} /> : null}

      {tab !== 'overview' && tab !== 'topics' ? <Banner tone="info">These tools read the same store as the rest of Mnemo. Nothing is copied or rebuilt.</Banner> : null}
    </>
  );
}
