import { useState } from 'react';
import { api } from '../api';
import type { SectionProps } from '../section-props';
import { buildLearningProfile } from '../../shared/learning';
import { Badge, Banner, Empty, Panel, timeAgo } from '../ui';

interface Props extends SectionProps {
  busy: boolean;
}

export default function Settings({ snap, setSnap, notify, go, account, signOut, resetWorkspace, openAuth }: Props) {
  const [preference, setPreference] = useState('');
  const [saving, setSaving] = useState(false);
  const learning = buildLearningProfile(snap.state.memories);

  const addPreference = async () => {
    if (preference.trim().length < 3) return;
    setSaving(true);
    try {
      const result = await api.addMemory({
        content: preference.trim(),
        category: 'preference',
        subject: 'user.answer_style',
        origin: 'explicit',
        confidence: 0.9,
        tags: ['learning'],
        source: { kind: 'user', note: 'set in Settings' },
      });
      setSnap(result.state);
      setPreference('');
      notify(result.outcome.message);
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="settings-grid">
        <Panel title="Account" sub="Your workspace and session">
          {account ? (
            <div className="stack">
              <div className="settings-row"><span className="dim">First name</span><span>{account.firstName ?? 'Not set'}</span></div>
              <div className="settings-row"><span className="dim">Email</span><span>{account.email}</span></div>
              <div className="settings-row"><span className="dim">Workspace</span><span>Private</span></div>
              <div className="settings-row"><span className="dim">Account created</span><span>{new Date(account.createdAt).toLocaleDateString()}</span></div>
              <div className="settings-row"><span className="dim">Conversations</span><span>{snap.stats.conversations} stored in this workspace</span></div>
              <div className="inline">
                <button className="btn" onClick={() => void signOut?.()}>Sign out</button>
              </div>
            </div>
          ) : (
            <div className="stack">
              <Banner tone="warn">
                You are using the shared demo workspace. Create an account to get private memory, documents and notes.
              </Banner>
              <button className="btn primary" onClick={openAuth}>Create account or sign in</button>
            </div>
          )}
        </Panel>

        <Panel title="System" sub="What is doing the work">
          <div className="stack">
            <div className="settings-row">
              <span className="dim">Answer mode</span>
              <Badge tone={snap.llm.mode === 'llm' ? 'good' : 'warn'}>
                {snap.llm.mode === 'llm' ? 'AI active' : 'Local mode'}
              </Badge>
            </div>
            <div className="settings-row"><span className="dim">Model</span><span className="mono-sm">{snap.llm.model ?? 'none'}</span></div>
            <div className="settings-row"><span className="dim">Memory schema</span><span>v{snap.state.meta.schemaVersion}</span></div>
            <div className="settings-row"><span className="dim">Active memories</span><span>{snap.stats.active}</span></div>
            <p className="dim small">
              API keys stay on the server. The browser never receives a key, and no key is shown here.
            </p>
          </div>
        </Panel>
      </div>

      <Panel title="Learning preferences" sub="Mnemo uses these to shape explanations">
        <div className="stack">
          {learning.preferences.length === 0 ? (
            <Empty>No preference yet. For example: “Explain with short examples first”.</Empty>
          ) : (
            <div className="stack">
              {learning.preferences.map((item) => (
                <div key={item.memoryId} className="settings-row">
                  <span>{item.content}</span>
                  <span className="dim small">updated {timeAgo(item.updatedAt)}</span>
                </div>
              ))}
            </div>
          )}
          <label className="field">
            <span>Add a preference</span>
            <div className="inline">
              <input
                className="input grow"
                value={preference}
                onChange={(event) => setPreference(event.target.value)}
                maxLength={240}
                placeholder="Prefer step-by-step explanations with one example"
              />
              <button className="btn primary" onClick={() => void addPreference()} disabled={saving || preference.trim().length < 3}>
                {saving ? 'Saving…' : 'Save preference'}
              </button>
            </div>
          </label>
          <p className="dim small">
            A preference is a protected memory. Mnemo may ask you to confirm a change instead of replacing the old one.
            Edit or delete it in Learning Memory.
          </p>
          <button className="link-btn small" onClick={() => go('memory')}>Open Learning Memory</button>
        </div>
      </Panel>

      <Panel title="Privacy controls" sub="You decide what is kept and who can read it">
        <div className="settings-grid inner">
          <div className="info-card">
            <strong>Context Firewall</strong>
            <p className="small muted">Each agent has a category access list. Blocked reads are logged.</p>
            <button className="btn small" onClick={() => go('permissions')}>Review permissions</button>
          </div>
          <div className="info-card">
            <strong>Delete a memory</strong>
            <p className="small muted">Deletion checks every storage layer and issues a receipt.</p>
            <button className="btn small" onClick={() => go('memory')}>Open memories</button>
          </div>
          <div className="info-card">
            <strong>Deletion receipts</strong>
            <p className="small muted">See what was removed and when, with no content left behind.</p>
            <button className="btn small" onClick={() => go('forgetting')}>Open receipts</button>
          </div>
          <div className="info-card">
            <strong>Memory Passport</strong>
            <p className="small muted">Export your memory, optionally encrypted, or import a package.</p>
            <button className="btn small" onClick={() => go('passport')}>Open Passport</button>
          </div>
        </div>
      </Panel>

      <Panel title="Danger zone" sub="These actions cannot be undone">
        {!account ? (
          <p className="small muted">Resetting the shared demo data is controlled by the demo owner.</p>
        ) : (
          <div className="stack">
            <p className="small muted">
              Clearing this workspace deletes its memories, documents, notes and conversations. Deletion receipts are
              removed as well.
            </p>
            <button
              className="btn danger"
              onClick={() => {
                if (window.confirm('Clear this workspace? Memories, documents, notes and conversations will be deleted.')) {
                  void resetWorkspace?.();
                }
              }}
            >
              Clear my workspace
            </button>
          </div>
        )}
      </Panel>
    </>
  );
}
