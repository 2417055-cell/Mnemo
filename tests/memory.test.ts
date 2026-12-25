import { describe, expect, it } from 'vitest';
import { MnemoEngine, MnemoValidationError } from '../shared/engine';
import { MnemoStore } from '../shared/store';
import { DAY, iso } from '../shared/utils';

function engine(): MnemoEngine {
  const e = new MnemoEngine(MnemoStore.empty());
  e.seedAgents();
  return e;
}

describe('memory creation and validation', () => {
  it('stores a memory with id, provenance, confidence and timestamps', () => {
    const e = engine();
    const outcome = e.addMemory({
      content: 'I live in Mumbai.',
      category: 'location',
      origin: 'explicit',
      confidence: 0.9,
      source: { kind: 'user', evidence: 'I live in Mumbai.' },
    });
    expect(outcome.status).toBe('created');
    const memory = outcome.memory!;
    expect(memory.id).toMatch(/^mem_/);
    expect(memory.origin).toBe('explicit');
    expect(memory.confidence).toBeCloseTo(0.9, 5);
    expect(memory.versions).toHaveLength(1);
    expect(memory.effectiveFrom).toBeTruthy();
    expect(memory.createdAt).toBeTruthy();
    expect(memory.lastVerifiedAt).toBeTruthy();
    expect(memory.source.evidence).toBe('I live in Mumbai.');
  });

  it('rejects invalid input', () => {
    const e = engine();
    expect(() => e.addMemory({ content: '' })).toThrow(MnemoValidationError);
    expect(() => e.addMemory({ content: 'valid text', confidence: 4 })).toThrow(MnemoValidationError);
    expect(() => e.addMemory({ content: 'valid text', effectiveFrom: 'not-a-date' })).toThrow(MnemoValidationError);
    expect(() =>
      e.addMemory({
        content: 'valid text',
        effectiveFrom: iso(0),
        effectiveUntil: iso(-DAY),
      }),
    ).toThrow(MnemoValidationError);
  });

  it('labels inferred memory and never promotes it without a user statement', () => {
    const e = engine();
    const inferred = e.addMemory({ content: 'The user probably likes Rust.', origin: 'inferred', confidence: 0.5 });
    expect(inferred.memory!.origin).toBe('inferred');
    const duplicate = e.addMemory({ content: 'The user probably likes Rust.', origin: 'inferred', confidence: 0.55 });
    expect(duplicate.status).toBe('duplicate');
    expect(duplicate.memory!.origin).toBe('inferred');
  });
});

describe('temporal memory', () => {
  it('keeps the old fact as history and answers with the new fact', () => {
    const e = engine();
    e.addMemory({
      content: 'I live in Pune.',
      category: 'location',
      subject: 'user.location',
      at: iso(-300 * DAY),
      effectiveFrom: iso(-300 * DAY),
    });
    const move = e.addMemory({
      content: 'I moved to Mumbai. I live in Andheri now.',
      category: 'location',
      subject: 'user.location',
      at: iso(-200 * DAY),
      effectiveFrom: iso(-200 * DAY),
    });
    expect(move.status).toBe('superseded');

    const memories = e.state.memories;
    expect(memories).toHaveLength(2);
    const pune = memories.find((m) => m.content.includes('Pune'))!;
    expect(pune.status).toBe('superseded');
    expect(pune.effectiveUntil).toBeTruthy();

    const current = e.retrieve({ query: 'where do I live', agentId: 'owner' });
    expect(current.results[0].memory.content).toContain('Mumbai');

    const historical = e.retrieve({ query: 'where do I live', agentId: 'owner', at: iso(-250 * DAY) });
    expect(historical.results[0].memory.content).toContain('Pune');
  });

  it('marks versions with effective windows', () => {
    const e = engine();
    const created = e.addMemory({ content: 'I prefer detailed answers.', category: 'preference', subject: 'user.answer_style' });
    e.updateMemory(created.memory!.id, { content: 'I prefer short answers with one example.' });
    const memory = e.store.get(created.memory!.id)!;
    expect(memory.versions).toHaveLength(2);
    expect(memory.versions[0].effectiveUntil).toBeTruthy();
    expect(memory.versions[1].changeReason).toBe('revised');
  });

  it('hides expired temporary memories from retrieval', () => {
    const e = engine();
    e.addMemory({
      content: 'I am in Bengaluru this week.',
      category: 'location',
      subject: 'user.temporary_location',
      at: iso(-10 * DAY),
      expiresAt: iso(-1 * DAY),
    });
    const response = e.retrieve({ query: 'am I in Bengaluru', agentId: 'owner' });
    expect(response.results).toHaveLength(0);
  });
});

describe('duplicates and confidence', () => {
  it('merges a duplicate instead of storing it twice', () => {
    const e = engine();
    e.addMemory({ content: 'I prefer dark mode in every editor.', category: 'preference', subject: 'user.tool_preference' });
    const second = e.addMemory({ content: 'I prefer dark mode in all my editors.', category: 'preference', subject: 'user.tool_preference' });
    expect(second.status).toBe('duplicate');
    expect(e.state.memories).toHaveLength(1);
  });

  it('raises confidence a little when the user re-verifies', () => {
    const e = engine();
    const created = e.addMemory({ content: 'My mentor is Professor Iyer.', confidence: 0.7 });
    const verified = e.verifyMemory(created.memory!.id);
    expect(verified.confidence).toBeGreaterThan(0.7);
    expect(verified.lastVerifiedAt).toBeTruthy();
  });

  it('reports store statistics', () => {
    const e = engine();
    e.addMemory({ content: 'I live in Mumbai.', category: 'location' });
    const stats = e.stats();
    expect(stats.active).toBe(1);
    expect(stats.tokensStored).toBeGreaterThan(0);
  });
});
