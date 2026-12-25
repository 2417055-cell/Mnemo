import type { SectionProps } from '../section-props';
import { buildLearningProfile } from '../../shared/learning';
import { Badge, Empty, Panel, timeAgo } from '../ui';

export default function Progress({ snap, go }: SectionProps) {
  const profile = buildLearningProfile(snap.state.memories);
  const topics = [...profile.topics].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  if (!profile.hasData) {
    return (
      <Panel title="My Progress" sub="Built from what you tell Mnemo">
        <div className="empty-state">
          <span className="empty-icon">📈</span>
          <h3>Your progress starts with one sentence</h3>
          <p className="muted small">
            Mnemo does not guess your progress. Tell the AI things like “I am preparing for my semester exams”, “I
            finished the chapter on photosynthesis”, or “I still find integration by parts difficult”.
          </p>
          <button className="btn primary" onClick={() => go('chat')}>Tell the AI about your studies</button>
        </div>
      </Panel>
    );
  }

  return (
    <>
      <div className="progress-grid">
        <Panel title="Goals" sub="What you said you are working towards">
          {profile.goals.length === 0 ? (
            <Empty>No goal recorded yet. Say what exam or course you are preparing for.</Empty>
          ) : (
            <div className="stack">
              {profile.goals.map((goal) => (
                <div key={goal.memoryId} className="goal-card">
                  <p>{goal.content}</p>
                  <span className="dim small">Updated {timeAgo(goal.updatedAt)} · confidence {goal.confidence.toFixed(2)}</span>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel title="Preferred learning style" sub="How Mnemo should explain things">
          {profile.preferences.length === 0 ? (
            <Empty>No preference recorded. Tell the AI how you like explanations.</Empty>
          ) : (
            <ul className="plain-list">
              {profile.preferences.map((preference) => (
                <li key={preference.memoryId}>{preference.content}</li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <div className="grid cols-3">
        <Panel title="Completed topics" sub={`${profile.completed.length} recorded`}>
          {profile.completed.length === 0 ? <Empty>None yet.</Empty> : (
            <div className="stack">
              {profile.completed.map((topic) => (
                <div key={topic.memoryId} className="inline" style={{ justifyContent: 'space-between' }}>
                  <span className="small">{topic.topic}</span>
                  <Badge tone="good">done</Badge>
                </div>
              ))}
            </div>
          )}
        </Panel>
        <Panel title="Pending topics" sub={`${profile.pending.length} recorded`}>
          {profile.pending.length === 0 ? <Empty>None yet.</Empty> : (
            <div className="stack">
              {profile.pending.map((topic) => (
                <div key={topic.memoryId} className="inline" style={{ justifyContent: 'space-between' }}>
                  <span className="small">{topic.topic}</span>
                  <Badge tone="info">pending</Badge>
                </div>
              ))}
            </div>
          )}
        </Panel>
        <Panel title="Difficult topics" sub={`${profile.struggling.length} recorded`}>
          {profile.struggling.length === 0 ? <Empty>None recorded. Say if a topic still feels hard.</Empty> : (
            <div className="stack">
              {profile.struggling.map((topic) => (
                <div key={topic.memoryId}>
                  <div className="inline" style={{ justifyContent: 'space-between' }}>
                    <span className="small">{topic.topic}</span>
                    <Badge tone="warn">needs work</Badge>
                  </div>
                  <span className="dim small">{topic.content}</span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      <div className="progress-grid">
        <Panel title="Recently studied" sub="Topics you mentioned, newest first">
          {topics.length === 0 ? <Empty>No topic recorded yet.</Empty> : (
            <div className="stack">
              {topics.slice(0, 8).map((topic) => (
                <div key={topic.memoryId} className="inline" style={{ justifyContent: 'space-between' }}>
                  <span className="small">{topic.topic}</span>
                  <span className="dim small">{timeAgo(topic.updatedAt)}</span>
                </div>
              ))}
            </div>
          )}
        </Panel>
        <Panel title="Strengths" sub="Topics you said you understand well">
          {profile.strengths.length === 0 ? (
            <Empty>No strength recorded yet.</Empty>
          ) : (
            <ul className="plain-list">
              {profile.strengths.map((strength) => <li key={strength.memoryId}>{strength.content}</li>)}
            </ul>
          )}
        </Panel>
      </div>

      <Panel title="Where this comes from" sub="No percentages, streaks or invented achievements">
        <p className="small muted">
          Every item on this page is a stored memory that you stated or confirmed. There are no calculated scores
          here. Open Learning Memory to inspect a fact, correct it or delete it.
        </p>
        <button className="btn small" onClick={() => go('memory')}>Open Learning Memory</button>
      </Panel>
    </>
  );
}
