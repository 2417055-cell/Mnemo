import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { Note } from '../../shared/notes';
import type { SectionProps } from '../section-props';
import { Badge, Banner, Empty, Panel, timeAgo } from '../ui';
import { Icon } from '../icons';

interface Draft {
  id: string | null;
  title: string;
  content: string;
  subject: string;
}

const EMPTY_DRAFT: Draft = { id: null, title: '', content: '', subject: '' };

export default function Notes({ notify }: SectionProps) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [query, setQuery] = useState('');
  const [subject, setSubject] = useState('all');
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const result = await api.listNotes();
        setNotes(result.notes);
      } catch (err) {
        setError((err as Error).message);
      }
    })();
  }, []);

  const subjects = useMemo(
    () => [...new Set(notes.map((note) => note.subject).filter(Boolean))].sort(),
    [notes],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes
      .filter((note) => (subject === 'all' ? true : note.subject === subject))
      .filter((note) => (q.length === 0 ? true : `${note.title} ${note.content}`.toLowerCase().includes(q)));
  }, [notes, query, subject]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = draft.id
        ? await api.updateNote(draft.id, { title: draft.title, content: draft.content, subject: draft.subject })
        : await api.createNote({ title: draft.title, content: draft.content, subject: draft.subject, origin: 'manual' });
      setNotes(result.notes);
      setEditing(false);
      setDraft(EMPTY_DRAFT);
      notify(draft.id ? 'Note updated.' : 'Note saved.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (note: Note) => {
    if (!window.confirm(`Delete “${note.title}”? This cannot be undone.`)) return;
    try {
      const result = await api.deleteNote(note.id);
      setNotes(result.notes);
      if (openId === note.id) setOpenId(null);
      notify('Note deleted.');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const open = notes.find((note) => note.id === openId) ?? null;

  return (
    <>
      <Panel
        title="My Notes"
        sub="Private to your workspace"
        right={<button className="btn primary" onClick={() => { setDraft(EMPTY_DRAFT); setEditing(true); setOpenId(null); }}>New note</button>}
      >
        {error ? <Banner tone="warn">{error}</Banner> : null}
        <div className="filter-row">
          <input className="input" placeholder="Search notes" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select className="input" value={subject} onChange={(e) => setSubject(e.target.value)}>
            <option value="all">All subjects</option>
            {subjects.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </div>

        {editing || open ? (
          <div className="note-editor">
            {editing ? (
              <>
                <label className="field">
                  <span>Title</span>
                  <input
                    className="input"
                    value={draft.title}
                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                    maxLength={120}
                    placeholder="Cell division: key points"
                  />
                </label>
                <label className="field">
                  <span>Subject</span>
                  <input
                    className="input"
                    value={draft.subject}
                    onChange={(e) => setDraft({ ...draft, subject: e.target.value })}
                    maxLength={60}
                    placeholder="Biology"
                  />
                </label>
                <label className="field">
                  <span>Note</span>
                  <textarea
                    className="input"
                    rows={9}
                    value={draft.content}
                    onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                    placeholder="Write your note here. You can also save any AI answer from the chat."
                  />
                </label>
                <div className="inline">
                  <button className="btn primary" onClick={() => void save()} disabled={busy || draft.title.trim().length === 0 || draft.content.trim().length === 0}>
                    {busy ? 'Saving…' : draft.id ? 'Save changes' : 'Save note'}
                  </button>
                  <button className="btn ghost" onClick={() => { setEditing(false); setDraft(EMPTY_DRAFT); }}>Cancel</button>
                </div>
              </>
            ) : open ? (
              <>
                <div className="inline" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <h3>{open.title}</h3>
                    <span className="dim small">
                      {open.subject || 'No subject'} · {open.origin === 'chat' ? 'Saved from AI' : 'Written by you'} · updated {timeAgo(open.updatedAt)}
                    </span>
                  </div>
                  <div className="inline">
                    <button className="btn small" onClick={() => { setDraft({ id: open.id, title: open.title, content: open.content, subject: open.subject }); setEditing(true); }}>
                      Edit
                    </button>
                    <button className="btn danger small" onClick={() => void remove(open)}>Delete</button>
                    <button className="btn ghost small" onClick={() => setOpenId(null)}>Close</button>
                  </div>
                </div>
                <p className="note-body">{open.content}</p>
              </>
            ) : null}
          </div>
        ) : null}

        {notes.length === 0 ? (
          <div className="empty-state">
            <span className="empty-icon"><Icon name="note" size={28} /></span>
            <h3>Your notes live here</h3>
            <p className="muted small">
              Write a note, or save a useful AI answer from the chat or Study Space. Notes are private and are not
              personal memories.
            </p>
          </div>
        ) : filtered.length === 0 ? (
          <Empty>No note matches this search.</Empty>
        ) : (
          <div className="note-grid">
            {filtered.map((note) => (
              <button key={note.id} className="note-card" onClick={() => { setOpenId(note.id); setEditing(false); }}>
                <div className="inline" style={{ justifyContent: 'space-between' }}>
                  <Badge tone={note.origin === 'chat' ? 'violet' : 'info'}>{note.origin === 'chat' ? 'AI answer' : 'Note'}</Badge>
                  {note.subject ? <span className="dim small">{note.subject}</span> : null}
                </div>
                <strong>{note.title}</strong>
                <span className="note-preview">{note.content.replace(/[#*`]/g, '').slice(0, 160)}</span>
                <span className="dim small">Updated {timeAgo(note.updatedAt)}</span>
              </button>
            ))}
          </div>
        )}
      </Panel>

      <Panel title="Notes and memory are different" sub="One stays a document, the other shapes answers">
        <p className="small muted">
          A note keeps your writing and saved answers exactly as they are. A personal memory is a short fact that
          Mnemo may retrieve later, such as your exam goal or a topic you find difficult. Saving a note never changes
          a memory, and deleting a note never deletes a memory.
        </p>
      </Panel>
    </>
  );
}
