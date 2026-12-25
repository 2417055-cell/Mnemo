import { describe, expect, it } from 'vitest';
import { handleTurn, validateMessage } from '../shared/agent';
import { MnemoEngine } from '../shared/engine';
import { MnemoStore } from '../shared/store';

function engine(): MnemoEngine {
  const e = new MnemoEngine(MnemoStore.empty());
  e.seedAgents();
  return e;
}

describe('conversational memory agent', () => {
  it('stores a fact from natural language and retrieves it later', async () => {
    const e = engine();
    const stored = await handleTurn(e, { message: 'Remember that I am preparing for GATE 2028.' });
    expect(stored.assistantMessage.text).toMatch(/GATE 2028/);
    expect(e.state.memories).toHaveLength(1);
    expect(e.state.memories[0].origin).toBe('explicit');

    const answer = await handleTurn(e, {
      message: 'What am I preparing for?',
      conversationId: stored.conversation.id,
    });
    expect(answer.assistantMessage.text).toMatch(/GATE 2028/);
    expect(answer.assistantMessage.usedMemories?.length).toBeGreaterThan(0);
    expect(answer.assistantMessage.mode).toBe('deterministic');
    expect(answer.conversation.messages).toHaveLength(4);
  });

  it('stores a stated preference and uses it to answer a question', async () => {
    const e = engine();
    await handleTurn(e, { message: 'I prefer explanations with Python examples.' });
    await handleTurn(e, { message: 'Remember that I am studying database indexing this week.' });
    expect(e.state.memories.some((m) => m.category === 'preference')).toBe(true);

    const answer = await handleTurn(e, { message: 'What am I studying?' });
    expect(answer.assistantMessage.text).toMatch(/indexing/i);
    expect(answer.assistantMessage.text).toMatch(/you told me/i);
  });

  it('does not duplicate a repeated statement', async () => {
    const e = engine();
    await handleTurn(e, { message: 'I prefer explanations with short examples.' });
    const second = await handleTurn(e, { message: 'I prefer explanations with short examples.' });
    expect(e.state.memories).toHaveLength(1);
    expect(second.assistantMessage.text).toMatch(/already had/i);
  });

  it('updates a corrected fact and keeps the earlier version as history', async () => {
    const e = engine();
    await handleTurn(e, { message: 'I live in Pune.' });
    const update = await handleTurn(e, { message: 'Actually, I moved to Mumbai.' });
    expect(update.assistantMessage.text).toMatch(/kept as history|history/i);
    expect(e.state.memories).toHaveLength(2);
    const pune = e.state.memories.find((m) => /Pune/.test(m.content))!;
    expect(pune.status).toBe('superseded');

    const answer = await handleTurn(e, { message: 'Where do I live?' });
    expect(answer.assistantMessage.text).toMatch(/Mumbai/);
    expect(answer.assistantMessage.text).not.toMatch(/Pune/);
  });

  it('asks for confirmation on a protected change and applies it only after confirm', async () => {
    const e = engine();
    await handleTurn(e, { message: 'I prefer detailed answers with examples.' });
    const change = await handleTurn(e, { message: 'From now on, give short answers.' });
    expect(change.assistantMessage.pendingMemoryIds?.length).toBe(1);
    const pending = e.state.memories.find((m) => m.status === 'pending_review')!;
    expect(pending).toBeTruthy();
    expect(e.state.memories.find((m) => /detailed/.test(m.content))!.status).toBe('active');

    const confirmed = await handleTurn(e, {
      message: 'confirm',
      conversationId: change.conversation.id,
    });
    expect(confirmed.assistantMessage.text).toMatch(/Confirmed/i);
    expect(e.state.memories.find((m) => m.status === 'pending_review')).toBeUndefined();
    const answer = await handleTurn(e, { message: 'How should you answer me?' });
    expect(answer.assistantMessage.text).toMatch(/short answers/i);
  });

  it('deletes a memory on request and scrubs every layer including chat history', async () => {
    const e = engine();
    const stored = await handleTurn(e, { message: 'Remember that my old office address is Shivajinagar, Pune.' });
    expect(stored.assistantMessage.text).toMatch(/Shivajinagar/);

    const forgotten = await handleTurn(e, {
      message: 'Forget that my old office address is Shivajinagar, Pune.',
      conversationId: stored.conversation.id,
    });
    expect(forgotten.assistantMessage.receiptId).toBeTruthy();
    expect(forgotten.assistantMessage.text).toMatch(/No copy remains/i);
    expect(e.state.memories).toHaveLength(0);

    const receipt = e.state.receipts[0];
    expect(receipt.verifiedAbsent).toBe(true);
    expect(receipt.leakageCount).toBe(0);
    expect(receipt.layersChecked.some((l) => l.layer === 'conversation_log')).toBe(true);
    const history = JSON.stringify(e.state.conversations);
    expect(history).not.toContain('Shivajinagar');

    const after = await handleTurn(e, { message: 'Where is my old office?' });
    expect(after.assistantMessage.usedMemories ?? []).toHaveLength(0);
  });

  it('blocks a restricted category instead of answering with it', async () => {
    const e = engine();
    await handleTurn(e, { message: 'Remember that I take antihistamines for a dust allergy.' });
    const answer = await handleTurn(e, {
      message: 'Which allergy medicine do I take?',
      agentId: 'agent.assistant',
    });
    expect(answer.assistantMessage.text).not.toMatch(/antihistamines/i);
    expect(answer.assistantMessage.text).toMatch(/Context Firewall blocked/i);
    expect(answer.assistantMessage.blocked?.length).toBeGreaterThan(0);
    const denied = e.state.accessLogs.filter((l) => !l.allowed && l.agentId === 'agent.assistant');
    expect(denied.length).toBeGreaterThan(0);
  });

  it('keeps memories and conversations after a reload of the stored state', async () => {
    const e = engine();
    await handleTurn(e, { message: 'Remember that my favourite editor is Neovim.' });
    const saved = JSON.parse(JSON.stringify(e.snapshot()));
    const reloaded = new MnemoEngine(MnemoStore.fromJSON(saved));
    expect(reloaded.state.memories).toHaveLength(1);
    expect(reloaded.state.conversations).toHaveLength(1);

    const answer = await handleTurn(reloaded, { message: 'What is my favourite editor?' });
    expect(answer.assistantMessage.text).toMatch(/Neovim/);
  });

  it('stores nothing for small talk', async () => {
    const e = engine();
    const reply = await handleTurn(e, { message: 'hello there, nice weather today' });
    expect(e.state.memories).toHaveLength(0);
    expect(reply.assistantMessage.text).toMatch(/help|durable fact/i);
  });

  it('falls back to deterministic extraction when the model call fails', async () => {
    const e = engine();
    const result = await handleTurn(e, {
      message: 'Remember that I am preparing for GATE 2028.',
      extractor: async () => {
        throw new Error('model endpoint down');
      },
      extractorLabel: 'llm',
    });
    expect(result.extractor).toBe('deterministic');
    expect(result.fallbackReason).toMatch(/model endpoint down/);
    expect(e.state.memories).toHaveLength(1);
    expect(result.assistantMessage.trace?.some((s) => s.label === 'Deterministic extraction')).toBe(true);
  });

  it('labels a reply as llm only when a model extractor actually ran', async () => {
    const e = engine();
    const result = await handleTurn(e, {
      message: 'I am learning Rust for systems work.',
      extractor: async () => [
        {
          content: 'I am learning Rust for systems work.',
          category: 'study',
          subject: 'user.study_focus',
          origin: 'explicit',
          confidence: 0.9,
          source: { kind: 'llm' },
        },
      ],
      extractorLabel: 'llm',
    });
    expect(result.extractor).toBe('llm');
    expect(result.assistantMessage.mode).toBe('llm');
    expect(result.assistantMessage.trace?.some((s) => s.label === 'Model extraction')).toBe(true);
  });

  it('composes a model answer from retrieved memories and falls back on error', async () => {
    const e = engine();
    await handleTurn(e, { message: 'Remember that I am preparing for GATE 2028.' });

    const ok = await handleTurn(e, {
      message: 'What am I preparing for?',
      composer: async (_question, memories) => `Model answer using: ${memories.map((m) => m.content).join(' | ')}`,
    });
    expect(ok.assistantMessage.mode).toBe('llm');
    expect(ok.assistantMessage.usedMemories?.length).toBe(1);
    expect(ok.assistantMessage.text).toMatch(/^Model answer using: /);

    const failed = await handleTurn(e, {
      message: 'What am I preparing for?',
      composer: async () => {
        throw new Error('timeout');
      },
      extractorLabel: 'llm',
    });
    expect(failed.assistantMessage.mode).toBe('deterministic');
    expect(failed.assistantMessage.text).toMatch(/GATE 2028/);
  });

  it('validates the message', () => {
    expect(validateMessage('')).toMatch(/at least 2/);
    expect(validateMessage(42)).toMatch(/string/);
    expect(validateMessage('hi')).toBe('');
    expect(validateMessage('x'.repeat(5000))).toMatch(/at most/);
  });
});
