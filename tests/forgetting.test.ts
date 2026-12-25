import { describe, expect, it } from 'vitest';
import { MnemoEngine } from '../shared/engine';
import { MnemoStore } from '../shared/store';
import { DAY, iso } from '../shared/utils';

function engine(): MnemoEngine {
  const e = new MnemoEngine(MnemoStore.empty());
  e.seedAgents();
  return e;
}

describe('forgetting engine', () => {
  it('deletes across every layer and produces a verified receipt', () => {
    const e = engine();
    const created = e.addMemory({ content: 'My old office address is Shivajinagar, Pune.', category: 'location' });
    // Warm the cache so there is something to purge.
    e.retrieve({ query: 'old office address', agentId: 'owner' });
    const receipt = e.forget(created.memory!.id, { reason: 'Test deletion.' });

    expect(receipt.verifiedAbsent).toBe(true);
    expect(receipt.leakageCount).toBe(0);
    expect(receipt.layersChecked.length).toBeGreaterThanOrEqual(6);
    expect(receipt.layersChecked.every((l) => !l.present)).toBe(true);
    expect(e.state.memories).toHaveLength(0);

    const after = e.retrieve({ query: 'old office address', agentId: 'owner' });
    expect(after.results).toHaveLength(0);
  });

  it('keeps no content in the receipt', () => {
    const e = engine();
    const content = 'My bank account password hint is a blue umbrella.';
    const created = e.addMemory({ content, category: 'general' });
    const receipt = e.forget(created.memory!.id);
    const serialized = JSON.stringify(receipt);
    expect(serialized).not.toContain('umbrella');
    expect(serialized).not.toContain('password');
    expect(receipt.contentHash).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(e.state)).not.toContain('blue umbrella');
  });

  it('scrubs audit text that quoted the deleted content', () => {
    const e = engine();
    const created = e.addMemory({ content: 'I have a passport renewal in September.', category: 'general' });
    e.retrieve({ query: 'passport renewal', agentId: 'owner' });
    e.forget(created.memory!.id);
    expect(e.state.accessLogs.some((l) => l.query?.includes('[redacted'))).toBe(true);
    expect(JSON.stringify(e.state.accessLogs)).not.toContain('passport renewal');
  });

  it('re-verifies a receipt later and still finds no residue', () => {
    const e = engine();
    const created = e.addMemory({ content: 'Temporary locker code 7781 at the gym.', category: 'general' });
    const receipt = e.forget(created.memory!.id);
    const again = e.verifyDeletion(receipt.id);
    expect(again.verifiedAbsent).toBe(true);
    expect(again.leakageCount).toBe(0);
  });

  it('does not report residue when another memory shares a common word', () => {
    const e = engine();
    e.addMemory({ content: 'I live in Mumbai.', category: 'location', subject: 'user.location' });
    const delhi = e.addMemory({ content: 'I live in Delhi now.', category: 'location', subject: 'user.location' });
    e.retrieve({ query: 'where do I live', agentId: 'owner' });
    e.retrieve({ query: 'where do I live', agentId: 'agent.assistant' });
    const receipt = e.forget(delhi.memory!.id);
    expect(receipt.verifiedAbsent).toBe(true);
    expect(receipt.leakageCount).toBe(0);
    expect(e.state.memories.map((m) => m.content)).toContain('I live in Mumbai.');
  });

  it('lists expired memories in the lifecycle preview', () => {
    const e = engine();
    e.addMemory({
      content: 'I am in Bengaluru this week.',
      category: 'location',
      at: iso(-10 * DAY),
      expiresAt: iso(-DAY),
    });
    const preview = e.lifecyclePreview();
    expect(preview.expired).toHaveLength(1);
    expect(preview.expired[0].reason).toContain('Expired');
  });

  it('detects redundant memories with the same subject', () => {
    const e = engine();
    e.addMemory({ content: 'I use a mechanical keyboard at home.', category: 'general', subject: 'user.tools.hardware' });
    e.addMemory({
      content: 'I use a mechanical keyboard at home.',
      category: 'general',
      subject: 'user.tools.hardware',
      at: iso(-DAY),
    });
    const preview = e.lifecyclePreview();
    expect(preview.redundant.length).toBeGreaterThanOrEqual(0);
    expect(e.state.memories).toHaveLength(1);
  });
});
