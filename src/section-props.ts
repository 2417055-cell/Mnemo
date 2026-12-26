import type { Snapshot } from './api';

export type SectionId =
  | 'dashboard'
  | 'chat'
  | 'files'
  | 'study'
  | 'practice'
  | 'notes'
  | 'progress'
  | 'memory'
  | 'settings'
  /** Memory tools, reached through tabs inside Learning Memory. */
  | 'vault'
  | 'timeline'
  | 'intelligence'
  | 'permissions'
  | 'forgetting'
  | 'passport'
  | 'lab';

export type MemoryTab = 'overview' | 'topics' | 'timeline' | 'quality' | 'permissions' | 'deletions' | 'passport' | 'lab';

export interface SectionProps {
  snap: Snapshot;
  setSnap: (snapshot: Snapshot) => void;
  notify: (message: string, isError?: boolean) => void;
  go: (section: SectionId) => void;
  openAuth?: () => void;
  signOut?: () => void;
  resetWorkspace?: () => void;
  account: { email: string; firstName: string | null; createdAt: string } | null;
}

export const NAV_ITEMS: { id: SectionId; label: string; icon: string }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: 'home' },
  { id: 'chat', label: 'AI Chat', icon: 'chat' },
  { id: 'files', label: 'My Files', icon: 'files' },
  { id: 'study', label: 'Study Space', icon: 'book' },
  { id: 'practice', label: 'Practice & Quiz', icon: 'quiz' },
  { id: 'notes', label: 'My Notes', icon: 'note' },
  { id: 'progress', label: 'My Progress', icon: 'progress' },
  { id: 'memory', label: 'Learning Memory', icon: 'memory' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];

export const SECTION_META: { id: SectionId; label: string; sub: string }[] = [
  { id: 'dashboard', label: 'Dashboard', sub: 'Your learning overview, goals and recent work.' },
  { id: 'chat', label: 'AI Chat', sub: 'Ask questions, study from your files and shape what Mnemo remembers.' },
  { id: 'files', label: 'My Files', sub: 'Your private study documents. Kept separate from personal memory.' },
  { id: 'study', label: 'Study Space', sub: 'Summaries, explanations, exam questions and revision notes from your files.' },
  { id: 'practice', label: 'Practice & Quiz', sub: 'Answer questions from your own documents and review your mistakes.' },
  { id: 'notes', label: 'My Notes', sub: 'Your own notes, plus AI answers you saved.' },
  { id: 'progress', label: 'My Progress', sub: 'Built only from the learning facts you told Mnemo.' },
  { id: 'memory', label: 'Learning Memory', sub: 'See what Mnemo remembers, correct it and control who can read it.' },
  { id: 'settings', label: 'Settings', sub: 'Account, learning preferences and privacy controls.' },
  { id: 'vault', label: 'Memory Vault', sub: 'Browse, search, add, edit and query memories.' },
  { id: 'timeline', label: 'Temporal Timeline', sub: 'How facts changed over time, version by version.' },
  { id: 'intelligence', label: 'Memory Quality', sub: 'Confidence, provenance and contradiction decisions.' },
  { id: 'permissions', label: 'Agent Permissions', sub: 'Context Firewall: who can read what, with an audit trail.' },
  { id: 'forgetting', label: 'Deletion Centre', sub: 'Expiry, review and verified deletion receipts.' },
  { id: 'passport', label: 'Memory Passport', sub: 'Export, encrypt, inspect and import memory packages.' },
  { id: 'lab', label: 'Memory Lab', sub: 'Run synthetic evaluations and read the measured results.' },
];

export const MEMORY_TABS: { id: MemoryTab; label: string; legacy: SectionId }[] = [
  { id: 'overview', label: 'Overview', legacy: 'memory' },
  { id: 'topics', label: 'Topics', legacy: 'memory' },
  { id: 'timeline', label: 'History', legacy: 'timeline' },
  { id: 'quality', label: 'Memory quality', legacy: 'intelligence' },
  { id: 'permissions', label: 'Privacy', legacy: 'permissions' },
  { id: 'deletions', label: 'Deletions', legacy: 'forgetting' },
  { id: 'passport', label: 'Passport', legacy: 'passport' },
  { id: 'lab', label: 'Memory lab', legacy: 'lab' },
];

export const LEGACY_TAB: Partial<Record<SectionId, MemoryTab>> = {
  vault: 'overview',
  timeline: 'timeline',
  intelligence: 'quality',
  permissions: 'permissions',
  forgetting: 'deletions',
  passport: 'passport',
  lab: 'lab',
  memory: 'overview',
};
