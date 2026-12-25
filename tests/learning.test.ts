import { describe, expect, it } from 'vitest';
import { handleTurn } from '../shared/agent';
import { extractDeterministic } from '../shared/classify';
import { MnemoEngine } from '../shared/engine';
import { MnemoStore } from '../shared/store';
import { buildLearningProfile, topicSlug } from '../shared/learning';
import { buildPassport, importPassport } from '../shared/passport';

function engine(): MnemoEngine {
  const e = new MnemoEngine(MnemoStore.empty());
  e.seedAgents();
  return e;
}

/** The GATE 2028 scenario used in the demo. */
async function gateSessionOne(e: MnemoEngine) {
  await handleTurn(e, { message: 'Remember that I am preparing for GATE 2028.' });
  await handleTurn(e, { message: 'I prefer explanations with Python examples.' });
  await handleTurn(e, { message: 'I am comfortable with Python.' });
  await handleTurn(e, { message: 'I am struggling with machine learning.' });
  await handleTurn(e, { message: 'I completed neural networks.' });
}

describe('learning memory extraction', () => {
  it('classifies goals, strengths, difficult topics and completed topics', () => {
    const goal = extractDeterministic('Remember that I am preparing for GATE 2028.');
    expect(goal[0].subject).toBe('user.exam_preparation');
    expect(goal[0].category).toBe('study');

    const strength = extractDeterministic('I am comfortable with Python.');
    expect(strength[0].subject).toBe('user.strength');
    expect(strength[0].tags).toContain('strength');

    const hard = extractDeterministic('I am struggling with backpropagation.');
    expect(hard[0].subject).toBe('learning.topic.backpropagation');
    expect(hard[0].tags).toContain('struggling');
    expect(hard[0].origin).toBe('explicit');

    const done = extractDeterministic('I completed neural networks.');
    expect(done[0].subject).toBe('learning.topic.neural-networks');
    expect(done[0].tags).toContain('completed');

    const pending = extractDeterministic('I need to revise linear algebra.');
    expect(pending[0].subject).toBe('learning.topic.linear-algebra');
    expect(pending[0].tags).toContain('pending');
  });

  it('splits a strength and a weakness in one sentence', () => {
    const found = extractDeterministic('I understand Python but find statistics difficult.');
    const subjects = found.map((c) => c.subject);
    expect(subjects).toContain('user.strength');
    expect(subjects.some((s) => s.startsWith('learning.topic.'))).toBe(true);
    const weak = found.find((c) => c.subject.startsWith('learning.topic.'))!;
    expect(topicSlug(weak.subject)).toBe('statistics');
    expect(weak.tags).toContain('struggling');
  });

  it('keeps the existing explanation-preference rule', () => {
    const preference = extractDeterministic('I prefer explanations with Python examples.');
    expect(preference[0].subject).toBe('user.answer_style');
    expect(preference[0].category).toBe('preference');
  });
});

describe('learning profile', () => {
  it('builds goals, strengths, difficult and completed topics from memories', async () => {
    const e = engine();
    await gateSessionOne(e);

    const profile = e.learningProfile('owner');
    expect(profile.hasData).toBe(true);
    expect(profile.goals[0].content).toMatch(/GATE 2028/);
    expect(profile.preferences[0].content).toMatch(/Python examples/);
    expect(profile.strengths[0].content).toMatch(/Python/);
    expect(profile.struggling.map((t) => t.topic)).toContain('machine learning');
    expect(profile.completed.map((t) => t.topic)).toContain('neural networks');
    expect(profile.blockedCount).toBe(0);
  });

  it('is derived from memories only, never invented', () => {
    const e = engine();
    const empty = buildLearningProfile(e.state.memories);
    expect(empty.hasData).toBe(false);
    expect(empty.topics).toHaveLength(0);
  });
});

describe('learning context in chat', () => {
  it('uses the learning profile in a later session and does not invent a concept', async () => {
    const e = engine();
    await gateSessionOne(e);
    await handleTurn(e, { message: 'New conversation.' });

    const answer = await handleTurn(e, { message: 'Explain how backpropagation works in a neural network.' });
    expect(answer.assistantMessage.mode).toBe('deterministic');
    expect(answer.assistantMessage.text).toMatch(/Learning context I am using/);
    expect(answer.assistantMessage.text).toMatch(/GATE 2028/);
    expect(answer.assistantMessage.text).toMatch(/difficult topic: machine learning/i);
    expect(answer.assistantMessage.text).toMatch(/cannot write a concept explanation without a model key/i);
    expect(answer.assistantMessage.trace?.some((s) => s.label === 'Learning context')).toBe(true);
  });

  it('retrieves a learning memory when the question names the topic', async () => {
    const e = engine();
    await gateSessionOne(e);
    const answer = await handleTurn(e, { message: 'Which topic am I struggling with?' });
    expect(answer.assistantMessage.usedMemories?.some((m) => m.content.match(/machine learning/i))).toBe(true);
    expect(answer.assistantMessage.text).toMatch(/difficult topic: machine learning/i);
  });

  it('passes the learning context to the model composer', async () => {
    const e = engine();
    await gateSessionOne(e);
    let seen = '';
    const result = await handleTurn(e, {
      message: 'What am I preparing for?',
      composer: async (_question, _memories, learningContext) => {
        seen = learningContext ?? '';
        return 'Model answer.';
      },
      extractorLabel: 'llm',
    });
    expect(result.assistantMessage.mode).toBe('llm');
    expect(seen).toMatch(/GATE 2028/);
    expect(seen).toMatch(/Explanation preference/);
  });
});

describe('learning progress updates', () => {
  it('moves a topic from struggling to completed and keeps history', async () => {
    const e = engine();
    await handleTurn(e, { message: 'I am struggling with backpropagation.' });
    const old = e.state.memories[0];
    expect(old.status).toBe('active');

    await handleTurn(e, { message: 'I now understand backpropagation.' });
    const all = e.state.memories.filter((m) => m.subject === 'learning.topic.backpropagation');
    expect(all).toHaveLength(2);
    const previous = all.find((m) => m.id === old.id)!;
    const current = all.find((m) => m.id !== old.id)!;
    expect(previous.status).toBe('superseded');
    expect(previous.effectiveUntil).not.toBeNull();
    expect(current.status).toBe('active');
    expect(current.tags).toContain('completed');
    expect(current.relationships.some((r) => r.type === 'supersedes' && r.targetId === old.id)).toBe(true);

    const profile = e.learningProfile('owner');
    expect(profile.completed.map((t) => t.topic)).toContain('backpropagation');
    expect(profile.struggling.map((t) => t.topic)).not.toContain('backpropagation');
    expect(profile.topics.find((t) => t.topic === 'backpropagation')!.versions).toBe(1);

    const timeline = JSON.stringify(e.state.memories);
    expect(timeline).toContain('struggling with backpropagation');
  });

  it('marks a reported difficulty again without losing the completed record', async () => {
    const e = engine();
    await handleTurn(e, { message: 'I completed graph theory.' });
    await handleTurn(e, { message: 'I am struggling with graph theory again.' });
    const profile = e.learningProfile('owner');
    expect(profile.struggling.map((t) => t.topic)).toContain('graph theory');
    expect(profile.completed.map((t) => t.topic)).not.toContain('graph theory');
    expect(e.state.memories.filter((m) => m.subject === 'learning.topic.graph-theory')).toHaveLength(2);
  });
});

describe('learning memories obey the existing rules', () => {
  it('keeps the Context Firewall for an agent without study access', async () => {
    const e = engine();
    await gateSessionOne(e);
    const career = e.learningProfile('agent.career');
    expect(career.hasData).toBe(false);
    expect(career.blockedCount).toBeGreaterThan(0);
    expect(career.topics).toHaveLength(0);
    expect(e.state.accessLogs.some((l) => !l.allowed && l.query === 'learning profile')).toBe(true);
  });

  it('removes a learning memory on forget and verifies the deletion', async () => {
    const e = engine();
    await handleTurn(e, { message: 'I am struggling with machine learning.' });
    const memory = e.state.memories[0];
    const receipt = e.forget(memory.id, { reason: 'test deletion' });
    expect(receipt.verifiedAbsent).toBe(true);
    const profile = e.learningProfile('owner');
    expect(profile.topics).toHaveLength(0);
    expect(profile.hasData).toBe(false);
  });
});

describe('learning memory portability', () => {
  it('survives a passport transfer from Agent A to Agent B', async () => {
    const source = engine();
    await gateSessionOne(source);
    const pkg = buildPassport(source);
    expect(pkg.memories.some((m) => m.subject.startsWith('learning.topic.'))).toBe(true);

    const target = engine();
    const report = await importPassport(target, pkg);
    expect(report.imported).toBe(pkg.memories.length);

    const profile = target.learningProfile('owner');
    expect(profile.goals[0].content).toMatch(/GATE 2028/);
    expect(profile.struggling.map((t) => t.topic)).toContain('machine learning');
    expect(profile.completed.map((t) => t.topic)).toContain('neural networks');

    // Agent B answers from the imported learning memories.
    const answer = await handleTurn(target, { message: 'Which topic am I struggling with?' });
    expect(answer.assistantMessage.text).toMatch(/machine learning/i);
  });
});
