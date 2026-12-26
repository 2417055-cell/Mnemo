import { useCallback, useEffect, useRef, useState } from 'react';
import { api, setSessionToken, type PublicAccount, type Snapshot } from './api';
import type { MemoryTab, SectionId, SectionProps } from './section-props';
import { LEGACY_TAB, NAV_ITEMS, SECTION_META } from './section-props';
import Chat from './sections/Chat';
import Dashboard from './sections/Dashboard';
import Files from './sections/Files';
import StudySpace from './sections/StudySpace';
import Practice from './sections/Practice';
import Notes from './sections/Notes';
import Progress from './sections/Progress';
import LearningMemory from './sections/LearningMemory';
import Settings from './sections/Settings';
import { Icon } from './icons';

interface Toast {
  message: string;
  error: boolean;
}

const ONBOARD_KEY = 'mnemo.onboarded';

export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [section, setSection] = useState<SectionId>('dashboard');
  const [memoryTab, setMemoryTab] = useState<MemoryTab>('overview');
  const [toast, setToast] = useState<Toast | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authFirstName, setAuthFirstName] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [account, setAccount] = useState<PublicAccount | null>(null);
  // Ask for a first name when an older account has none. The "Later" choice
  // lasts for this page session, so the prompt is not repeated on every load.
  const [namePromptOpen, setNamePromptOpen] = useState(false);
  const [nameDismissed, setNameDismissed] = useState(false);
  const [nameValue, setNameValue] = useState('');
  const [nameSaving, setNameSaving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [onboarding, setOnboarding] = useState(() => {
    try {
      return localStorage.getItem(ONBOARD_KEY) !== '1';
    } catch {
      return true;
    }
  });
  const timer = useRef<number | null>(null);

  const notify = useCallback((message: string, isError = false) => {
    setToast({ message, error: isError });
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), 5200);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const next = await api.getState();
      setSnap(next);
      setFatal(null);
      const me = await api.me();
      setAccount(me.account);
      if (me.account && !me.account.firstName) {
        setNameValue((current) => current || me.account?.firstName || '');
        setNamePromptOpen(true);
      }
    } catch (error) {
      setFatal((error as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [refresh]);

  const dismissOnboarding = useCallback(() => {
    setOnboarding(false);
    try {
      localStorage.setItem(ONBOARD_KEY, '1');
    } catch {
      // ignore
    }
  }, []);

  const go = useCallback((next: SectionId) => {
    const tab = LEGACY_TAB[next];
    if (tab) {
      setMemoryTab(tab);
      setSection('memory');
    } else {
      setSection(next);
    }
    setNavOpen(false);
  }, []);

  const submitAuth = async () => {
    setBusy(true);
    setAuthError(null);
    try {
      const result =
        authMode === 'register'
          ? await api.register(authEmail.trim(), authPassword, authFirstName)
          : await api.login(authEmail.trim(), authPassword);
      setSessionToken(result.token);
      setAccount(result.account);
      setSnap(result.state);
      setAuthOpen(false);
      setAuthPassword('');
      setSection('dashboard');
      setNameDismissed(false);
      if (!result.account.firstName) {
        setNameValue('');
        setNamePromptOpen(true);
        notify('Signed in. Please tell Mnemo your first name so it can greet you.');
      } else {
        notify(`Welcome back, ${result.account.firstName}! This is your private workspace.`);
      }
    } catch (error) {
      setAuthError((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveFirstName = async () => {
    setNameSaving(true);
    setNameError(null);
    try {
      const result = await api.setFirstName(nameValue);
      setAccount(result.account);
      setNamePromptOpen(false);
      setNameValue('');
      notify(`Thanks, ${result.account.firstName}! Mnemo will greet you by name.`);
    } catch (error) {
      setNameError((error as Error).message);
    } finally {
      setNameSaving(false);
    }
  };

  const signOut = async () => {
    try {
      await api.logout();
    } catch {
      // The local token is cleared anyway.
    }
    setSessionToken(null);
    setAccount(null);
    setNamePromptOpen(false);
    setNameDismissed(false);
    await refresh();
    setSection('dashboard');
    notify('Signed out. You are back in the shared demo workspace.');
  };

  const resetDemo = async () => {
    setBusy(true);
    try {
      const result = await api.resetDemo();
      setSnap(result.state);
      setAccount(null);
      notify(account ? 'Your workspace memory was cleared.' : 'Demo data reset.');
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  if (!snap) {
    return (
      <div className="loading">
        {fatal ? (
          <div className="stack" style={{ maxWidth: 520, margin: '0 auto' }}>
            <strong>Cannot reach the Mnemo API.</strong>
            <span className="muted small">
              Start the server with <span className="mono">npm run server</span> (or use <span className="mono">npm run dev:all</span>), then reload.
            </span>
            <span className="dim small mono">{fatal}</span>
          </div>
        ) : (
          'Loading Mnemo…'
        )}
      </div>
    );
  }

  const meta = SECTION_META.find((item) => item.id === section) ?? SECTION_META[0];
  const props: SectionProps = {
    snap,
    setSnap,
    notify,
    go,
    account,
    openAuth: () => {
      setAuthMode(account ? 'login' : 'register');
      setAuthOpen(true);
    },
    signOut,
    resetWorkspace: resetDemo,
  };
  const displayName = account ? account.firstName || account.email.split('@')[0] : 'Demo student';
  const initial = (account?.firstName ?? account?.email ?? 'Demo')[0]?.toUpperCase() ?? 'M';

  return (
    <div className="app">
      <aside className={`sidebar ${navOpen ? 'open' : ''}`}>
        <div className="brand">
          <div className="brand-mark">M</div>
          <div className="brand-text">
            <strong>Mnemo</strong>
            <span>Learning workspace</span>
          </div>
          <button className="icon-btn sidebar-close" onClick={() => setNavOpen(false)} aria-label="Close menu">
            <Icon name="close" />
          </button>
        </div>

        <nav className="nav" aria-label="Sections">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              className={section === item.id ? 'active' : ''}
              onClick={() => go(item.id)}
              aria-current={section === item.id ? 'page' : undefined}
            >
              <Icon name={item.icon} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-card">
          <div className="sidebar-card-title">Learning memory</div>
          <p className="small muted">
            Mnemo remembers your goals, completed topics and difficult topics to shape each answer.
          </p>
          <button className="link-btn small" onClick={() => go('memory')}>Review what is stored</button>
        </div>

        <div className="sidebar-foot">
          <div className="profile">
            <span className="avatar">{initial}</span>
            <div className="profile-text">
              <strong>{displayName}</strong>
              <span className="dim small">{account ? account.email : 'Shared workspace'}</span>
            </div>
          </div>
          {account ? (
            <button className="btn ghost small" onClick={() => void signOut()}>Sign out</button>
          ) : (
            <button className="btn small" onClick={props.openAuth}>Sign in</button>
          )}
          <button className="btn ghost small" onClick={() => setOnboarding(true)}>How Mnemo works</button>
        </div>
      </aside>

      {navOpen ? <div className="nav-scrim" onClick={() => setNavOpen(false)} /> : null}

      <div className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setNavOpen(true)} aria-label="Open menu">
            <Icon name="menu" />
          </button>
          <div className="topbar-title">
            <h1>{meta.label}</h1>
            <div className="sub">{meta.sub}</div>
          </div>
          <div className="topbar-actions">
            <span className="mode-pill">
              <span className={`dot ${snap.llm.mode === 'llm' ? '' : 'warn'}`} />
              {snap.llm.mode === 'llm' ? 'AI active' : 'Local mode'}
            </span>
            <button className="icon-btn" title="Refresh data" onClick={() => void refresh()}>
              <Icon name="progress" />
            </button>
          </div>
        </header>

        <main className="content">
          {section === 'dashboard' ? <Dashboard {...props} /> : null}
          {section === 'chat' ? <Chat {...props} openAuth={props.openAuth!} /> : null}
          {section === 'files' ? <Files {...props} /> : null}
          {section === 'study' ? <StudySpace {...props} /> : null}
          {section === 'practice' ? <Practice {...props} /> : null}
          {section === 'notes' ? <Notes {...props} /> : null}
          {section === 'progress' ? <Progress {...props} /> : null}
          {section === 'memory' ? <LearningMemory {...props} tab={memoryTab} setTab={setMemoryTab} /> : null}
          {section === 'settings' ? <Settings {...props} busy={busy} /> : null}
        </main>
      </div>

      {onboarding ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="How Mnemo works">
          <div className="modal">
            <div className="inline" style={{ justifyContent: 'space-between' }}>
              <h2>Mnemo remembers, so your study does not start from zero.</h2>
              <button className="btn ghost small" onClick={dismissOnboarding}>Close</button>
            </div>
            <p className="muted small">
              Mnemo is a learning workspace with long-term memory. You talk to an AI, study from your own files, and
              practice. Mnemo decides what is worth keeping, checks new facts against old ones, and returns only the
              memories the agent may read.
            </p>
            <div className="grid cols-3 tour-grid">
              <div className="tour-card">
                <strong>1. Upload and study</strong>
                <p className="small muted">Add a PDF, PPTX or DOCX. Ask for a summary, an explanation or revision notes, with page or slide citations.</p>
              </div>
              <div className="tour-card">
                <strong>2. Practice</strong>
                <p className="small muted">Generate MCQs or viva questions from your documents. Get a score, the correct answers and the reason for each.</p>
              </div>
              <div className="tour-card">
                <strong>3. Keep control</strong>
                <p className="small muted">Your goals and progress are ordinary memories. Inspect them, correct them or delete them, and check the permission rules.</p>
              </div>
            </div>
            <div className="inline">
              <button className="btn primary" onClick={() => { dismissOnboarding(); setSection('chat'); }}>Start with the AI</button>
              <button className="btn" onClick={() => { dismissOnboarding(); setSection('files'); }}>Upload a document</button>
              <button className="btn ghost" onClick={dismissOnboarding}>Explore the demo</button>
            </div>
            <p className="dim small">
              Document text stays separate from personal memory. In local mode, answers are marked deterministic and
              no text is presented as AI output.
            </p>
          </div>
        </div>
      ) : null}

      {authOpen ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Sign in">
          <div className="modal narrow">
            <div className="inline" style={{ justifyContent: 'space-between' }}>
              <h2>{authMode === 'register' ? 'Create your private workspace' : 'Sign in'}</h2>
              <button className="btn ghost small" onClick={() => setAuthOpen(false)}>Close</button>
            </div>
            <p className="small muted">
              Each account has its own memory file, documents and notes. Passwords are hashed with scrypt and session
              tokens are stored as hashes. The demo workspace stays shared.
            </p>
            <form
              className="stack"
              onSubmit={(event) => {
                event.preventDefault();
                void submitAuth();
              }}
            >
              {authMode === 'register' ? (
                <label className="field">
                  <span>First name</span>
                  <input
                    className="input"
                    type="text"
                    autoComplete="given-name"
                    value={authFirstName}
                    onChange={(e) => setAuthFirstName(e.target.value)}
                    maxLength={40}
                    required
                  />
                </label>
              ) : null}
              <label className="field">
                <span>Email</span>
                <input
                  className="input"
                  type="email"
                  autoComplete="email"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  required
                />
              </label>
              <label className="field">
                <span>Password (8 characters or more)</span>
                <input
                  className="input"
                  type="password"
                  autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  minLength={8}
                  required
                />
              </label>
              {authError ? <div className="banner warn small">{authError}</div> : null}
              <div className="inline">
                <button className="btn primary" type="submit" disabled={busy}>
                  {busy ? 'Please wait…' : authMode === 'register' ? 'Create account' : 'Sign in'}
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => { setAuthMode(authMode === 'register' ? 'login' : 'register'); setAuthError(null); }}
                >
                  {authMode === 'register' ? 'I already have an account' : 'Create an account instead'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {namePromptOpen && account && !account.firstName && !nameDismissed ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Your first name">
          <div className="modal narrow">
            <h2>What should Mnemo call you?</h2>
            <p className="small muted">
              Add your first name so greetings feel personal. It is saved only in your private account.
            </p>
            <form
              className="stack"
              onSubmit={(event) => {
                event.preventDefault();
                void saveFirstName();
              }}
            >
              <label className="field">
                <span>First name</span>
                <input
                  className="input"
                  type="text"
                  autoComplete="given-name"
                  value={nameValue}
                  onChange={(e) => setNameValue(e.target.value)}
                  maxLength={40}
                  required
                  autoFocus
                />
              </label>
              {nameError ? <div className="banner warn small">{nameError}</div> : null}
              <div className="inline">
                <button className="btn primary" type="submit" disabled={nameSaving}>
                  {nameSaving ? 'Saving…' : 'Save name'}
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => {
                    setNamePromptOpen(false);
                    setNameDismissed(true);
                    setNameError(null);
                  }}
                >
                  Later
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {toast ? <div className={`toast ${toast.error ? 'error' : ''}`}>{toast.message}</div> : null}
    </div>
  );
}
