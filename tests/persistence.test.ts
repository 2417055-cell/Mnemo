import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MnemoStore } from '../shared/store';
import { attachPersistence } from '../server/persistence';

describe('JSON persistence', () => {
  it('writes a pending change on detach instead of waiting for the debounce', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mnemo-persist-'));
    const filePath = join(dir, 'state.json');
    const store = MnemoStore.empty();

    const stop = attachPersistence(store, { filePath, debounceMs: 60_000 });
    store.notify();
    stop();

    const saved = JSON.parse(readFileSync(filePath, 'utf8')) as { meta: { instanceId: string } };
    expect(saved.meta.instanceId).toBe(store.state.meta.instanceId);
  });

  it('keeps the newest write when the store is saved twice before the debounce', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mnemo-persist-'));
    const filePath = join(dir, 'state.json');
    const store = MnemoStore.empty();

    const stop = attachPersistence(store, { filePath, debounceMs: 60_000 });
    store.notify();
    store.state.memories.push({
      id: 'mem_test',
      subject: 'user.exam_preparation',
      content: 'Preparing for GATE 2028.',
      category: 'study',
      tags: ['exam'],
      confidence: 0.9,
      origin: 'explicit',
      source: { kind: 'user' },
      status: 'active',
      createdAt: store.state.meta.createdAt,
      updatedAt: store.state.meta.createdAt,
      lastVerifiedAt: store.state.meta.createdAt,
      effectiveFrom: store.state.meta.createdAt,
      effectiveUntil: null,
      expiresAt: null,
      versions: [],
      relationships: [],
      allowedAgents: 'inherit',
    });
    store.notify();
    stop();

    const saved = JSON.parse(readFileSync(filePath, 'utf8')) as { memories: { content: string }[] };
    expect(saved.memories.map((m) => m.content)).toEqual(['Preparing for GATE 2028.']);
  });
});
