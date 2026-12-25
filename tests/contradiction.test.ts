import { describe, expect, it } from 'vitest';
import { MnemoEngine } from '../shared/engine';
import { MnemoStore } from '../shared/store';
import { analyzeChange } from '../shared/contradiction';

function engine(): MnemoEngine {
  const e = new MnemoEngine(MnemoStore.empty());
  e.seedAgents();
  return e;
}

describe('contradiction detective', () => {
  it('flags a preference change and waits for confirmation', () => {
    const e = engine();
    const old = e.addMemory({ content: 'I prefer detailed answers with examples.', category: 'preference', subject: 'user.answer_style' });
    const outcome = e.addMemory({ content: 'From now on, give short answers.', category: 'preference' });

    expect(outcome.status).toBe('pending_confirmation');
    expect(outcome.conflict?.type).toBe('preference_change');
    expect(outcome.conflict?.requiresConfirmation).toBe(true);
    expect(e.store.get(old.memory!.id)!.status).toBe('active');
    expect(e.state.decisions.some((d) => d.type === 'ask_confirmation')).toBe(true);
  });

  it('applies the change only after the user confirms', () => {
    const e = engine();
    e.addMemory({ content: 'I prefer detailed answers with examples.', category: 'preference', subject: 'user.answer_style' });
    const pending = e.addMemory({ content: 'From now on, give short answers.', category: 'preference' });
    const pendingId = pending.memory!.id;

    const accepted = e.confirmConflict(pendingId, true);
    expect(accepted.status).toBe('superseded');
    const memory = e.store.get(pendingId)!;
    expect(memory.status).toBe('active');
    expect(memory.pendingConflict).toBeUndefined();
    const active = e.state.memories.filter((m) => m.status === 'active' && m.subject === 'user.answer_style');
    expect(active).toHaveLength(1);
    expect(active[0].content).toContain('short answers');
  });

  it('keeps the current fact when the user rejects the change', () => {
    const e = engine();
    const old = e.addMemory({ content: 'I prefer detailed answers with examples.', category: 'preference', subject: 'user.answer_style' });
    const pending = e.addMemory({ content: 'From now on, give short answers.', category: 'preference' });
    e.confirmConflict(pending.memory!.id, false);
    expect(e.store.get(old.memory!.id)!.status).toBe('active');
    expect(e.store.get(pending.memory!.id)).toBeUndefined();
  });

  it('updates an unprotected fact automatically and keeps the revision', () => {
    const e = engine();
    const first = e.addMemory({ content: 'I live in Pune.', category: 'location', subject: 'user.location' });
    const second = e.addMemory({ content: 'I now live in Mumbai.', category: 'location' });
    expect(second.status).toBe('superseded');
    expect(e.store.get(first.memory!.id)!.status).toBe('superseded');
    expect(second.memory!.relationships.some((r) => r.type === 'supersedes')).toBe(true);
  });

  it('treats a temporary statement as an exception, not a replacement', () => {
    const e = engine();
    const standing = e.addMemory({ content: 'I live in Mumbai.', category: 'location', subject: 'user.location' });
    const outcome = e.addMemory({ content: 'I am in Pune for now.', category: 'location' });
    expect(outcome.status).toBe('created');
    expect(outcome.conflict?.type).toBe('temporary_exception');
    expect(e.store.get(standing.memory!.id)!.status).toBe('active');
    expect(outcome.memory!.expiresAt).toBeTruthy();
  });

  it('never lets an inference overwrite an explicit user statement', () => {
    const e = engine();
    const explicit = e.addMemory({ content: 'I live in Mumbai.', category: 'location', subject: 'user.location', origin: 'explicit' });
    const outcome = e.addMemory({ content: 'The user probably lives in Delhi.', category: 'location', subject: 'user.location', origin: 'inferred' });
    expect(outcome.status).toBe('pending_confirmation');
    expect(outcome.conflict?.requiresConfirmation).toBe(true);
    expect(e.store.get(explicit.memory!.id)!.status).toBe('active');
  });

  it('detects duplicates by text similarity with the pure analyser', () => {
    const e = engine();
    const created = e.addMemory({ content: 'I keep my notes in Obsidian.', category: 'general', subject: 'user.notes' });
    const analysis = analyzeChange(created.memory!, {
      content: 'I keep my notes in Obsidian today.',
      category: 'general',
      subject: 'user.notes',
      origin: 'explicit',
      confidence: 0.9,
    });
    expect(analysis.type).toBe('duplicate');
  });
});
