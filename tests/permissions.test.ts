import { describe, expect, it } from 'vitest';
import { MnemoEngine, MnemoValidationError } from '../shared/engine';
import { MnemoStore } from '../shared/store';

function engine(): MnemoEngine {
  const e = new MnemoEngine(MnemoStore.empty());
  e.seedAgents();
  return e;
}

describe('context firewall', () => {
  it('blocks a category that the agent does not have', () => {
    const e = engine();
    e.addMemory({ content: 'I take antihistamines for a dust allergy.', category: 'health', subject: 'user.health' });
    const response = e.retrieve({ query: 'which allergy medicine do I take', agentId: 'agent.assistant' });
    expect(response.results).toHaveLength(0);
    expect(response.blocked.length).toBeGreaterThan(0);
    expect(response.blocked[0].reason).toContain('denied');
    expect(e.state.accessLogs.some((l) => !l.allowed)).toBe(true);
  });

  it('blocks inferred memories for an explicit-only agent', () => {
    const e = engine();
    const inferred = e.addMemory({
      content: 'The user probably uses Python for data work.',
      category: 'general',
      subject: 'user.tool_preference',
      origin: 'inferred',
    });
    const response = e.retrieve({ query: 'does the user use python', agentId: 'agent.research' });
    expect(response.results.some((r) => r.memory.id === inferred.memory!.id)).toBe(false);
    expect(response.blocked.some((b) => b.reason.includes('direct user statements'))).toBe(true);
  });

  it('respects a per-memory access list', () => {
    const e = engine();
    const stored = e.addMemory({
      content: 'My exam covers distributed consensus algorithms.',
      category: 'study',
      subject: 'user.study_focus',
      allowedAgents: ['agent.study'],
    });
    const study = e.retrieve({ query: 'what does my exam cover', agentId: 'agent.study' });
    const career = e.retrieve({ query: 'what does my exam cover', agentId: 'agent.career' });
    expect(study.results.some((r) => r.memory.id === stored.memory!.id)).toBe(true);
    expect(career.results).toHaveLength(0);
    expect(career.blocked[0].reason).toContain('explicit access list');
  });

  it('rejects a permission change without approval', () => {
    const e = engine();
    expect(() =>
      e.setAgentPermissions('agent.study', { categories: ['health'] }, { actorId: 'agent.study', approved: false }),
    ).toThrow(MnemoValidationError);
  });

  it('grants a category only after the owner approves the request', () => {
    const e = engine();
    e.addMemory({ content: 'I trained for backend interviews last month.', category: 'career', subject: 'user.career_goal' });
    const before = e.retrieve({ query: 'backend interviews', agentId: 'agent.study' });
    expect(before.results).toHaveLength(0);

    const request = e.requestPermission({ agentId: 'agent.study', category: 'career', reason: 'Needs career context.' });
    expect(request.status).toBe('pending');

    e.decidePermissionRequest(request.id, true);
    const after = e.retrieve({ query: 'backend interviews', agentId: 'agent.study' });
    expect(after.results.length).toBeGreaterThan(0);
    expect(e.state.accessLogs.some((l) => l.action === 'grant')).toBe(true);
  });

  it('logs allowed reads with the query and the agent', () => {
    const e = engine();
    e.addMemory({ content: 'I live in Mumbai.', category: 'location', subject: 'user.location' });
    e.retrieve({ query: 'where do I live', agentId: 'agent.assistant' });
    const log = e.state.accessLogs.find((l) => l.agentId === 'agent.assistant' && l.allowed);
    expect(log?.action).toBe('read');
    expect(log?.query).toContain('where do I live');
  });
});
