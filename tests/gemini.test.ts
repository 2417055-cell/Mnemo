import { describe, expect, it } from 'vitest';
import {
  composeAnswerWithLlm,
  extractWithLlm,
  GEMINI_FALLBACK_MODELS,
  llmStatus,
  readLlmConfig,
  type LlmConfig,
} from '../shared/llm';
import { handleTurn } from '../shared/agent';
import { MnemoEngine } from '../shared/engine';
import { MnemoStore } from '../shared/store';

function geminiConfig(overrides: Record<string, string | undefined> = {}): LlmConfig {
  const config = readLlmConfig({
    GEMINI_API_KEY: 'test-key-not-real',
    GEMINI_MODEL: 'gemini-test-model',
    LLM_RETRIES: '1',
    LLM_TIMEOUT_MS: '5000',
    ...overrides,
  });
  config.retryDelayMs = 0;
  return config;
}

function geminiReply(text: string): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function engine(): MnemoEngine {
  const e = new MnemoEngine(MnemoStore.empty());
  e.seedAgents();
  return e;
}

describe('Gemini provider adapter', () => {
  it('reads GEMINI_API_KEY first and reports the provider without the key', () => {
    const config = geminiConfig();
    expect(config.provider).toBe('gemini');
    expect(config.model).toBe('gemini-test-model');
    const status = llmStatus(config);
    expect(status.mode).toBe('llm');
    expect(status.provider).toBe('gemini');
    expect(JSON.stringify(status)).not.toContain('test-key-not-real');

    const off = llmStatus(readLlmConfig({}));
    expect(off.mode).toBe('deterministic');
    expect(off.configured).toBe(false);
    expect(off.keyName).toBe('GEMINI_API_KEY');
  });

  it('sends the key in a header, not the body, and answers from Gemini', async () => {
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({
        url,
        headers: init.headers as Record<string, string>,
        body: String(init.body),
      });
      return geminiReply('Machine learning is a way to find patterns in data.');
    }) as unknown as typeof fetch;

    const answer = await composeAnswerWithLlm(
      'Explain machine learning in simple language with an example.',
      [],
      geminiConfig(),
      fetchImpl,
      undefined,
      [{ role: 'user', text: 'I am preparing for GATE 2028.' }],
    );

    expect(answer).toMatch(/patterns in data/);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/models/gemini-test-model:generateContent');
    expect(calls[0].headers['x-goog-api-key']).toBe('test-key-not-real');
    expect(calls[0].body).not.toContain('test-key-not-real');
    const body = JSON.parse(calls[0].body) as Record<string, unknown>;
    expect(body.systemInstruction).toBeTruthy();
    expect(JSON.stringify(body)).toContain('GATE 2028');
    expect(JSON.stringify(body)).toContain('No stored memory matched');
  });

  it('retries a transient 503 and then succeeds', async () => {
    let attempts = 0;
    const fetchImpl = (async () => {
      attempts += 1;
      if (attempts === 1) return new Response('overloaded', { status: 503 });
      return geminiReply('Second attempt answer.');
    }) as unknown as typeof fetch;
    const answer = await composeAnswerWithLlm('Explain indexing.', [], geminiConfig(), fetchImpl);
    expect(answer).toBe('Second attempt answer.');
    expect(attempts).toBe(2);
  });

  it('does not retry a rejected key and never echoes the key', async () => {
    let attempts = 0;
    const fetchImpl = (async () => {
      attempts += 1;
      return new Response('API key not valid: test-key-not-real', { status: 400 });
    }) as unknown as typeof fetch;
    await expect(
      composeAnswerWithLlm('Explain indexing.', [], geminiConfig(), fetchImpl),
    ).rejects.toThrow(/rejected the API key \(400\)/);
    expect(attempts).toBe(1);

    const unauthorized = (async () => {
      attempts += 1;
      return new Response('unauthorized', { status: 401 });
    }) as unknown as typeof fetch;
    attempts = 0;
    const error = await composeAnswerWithLlm('Explain indexing.', [], geminiConfig(), unauthorized).catch(
      (e: Error) => e.message,
    );
    expect(error).toMatch(/rejected the API key \(401\)/);
    expect(error).not.toContain('test-key-not-real');
    expect(attempts).toBe(1);
  });

  it('reports a Gemini 400 API_KEY_INVALID as a rejected key', async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }),
        { status: 400 },
      )) as unknown as typeof fetch;
    const error = await composeAnswerWithLlm('Explain indexing.', [], geminiConfig(), fetchImpl).catch(
      (e: Error) => e.message,
    );
    expect(error).toMatch(/rejected the API key \(400\)/);
    expect(error).toContain('GEMINI_API_KEY');
  });

  it('reports a timeout and a silent provider clearly', async () => {
    const timeout = (async () => {
      const error = new Error('The operation was aborted due to timeout');
      error.name = 'TimeoutError';
      throw error;
    }) as unknown as typeof fetch;
    await expect(
      composeAnswerWithLlm('Explain indexing.', [], geminiConfig(), timeout),
    ).rejects.toThrow(/did not answer within 5000 ms/);

    const blocked = (async () =>
      new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), { status: 200 })) as unknown as typeof fetch;
    await expect(
      composeAnswerWithLlm('Explain indexing.', [], geminiConfig(), blocked),
    ).rejects.toThrow(/blocked the request \(SAFETY\)/);
  });

  it('extracts memory candidates from fenced JSON', async () => {
    const fetchImpl = (async () =>
      geminiReply(
        '```json\n{"memories":[{"content":"I am preparing for GATE 2028.","category":"study","subject":"user.exam_preparation","origin":"explicit","confidence":0.95,"rationale":"direct statement"}]}\n```',
      )) as unknown as typeof fetch;
    const candidates = await extractWithLlm(
      'Remember that I am preparing for GATE 2028.',
      geminiConfig(),
      fetchImpl,
    );
    expect(candidates).toHaveLength(1);
    const first = candidates[0]!;
    expect(first.subject).toBe('user.exam_preparation');
    expect(first.category).toBe('study');
    expect(first.origin).toBe('explicit');
    expect(first.source?.kind).toBe('llm');
  });

  it('moves to the next supported model when the first one is unavailable', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.includes('gemini-test-model')) {
        return new Response(
          JSON.stringify({ error: { code: 404, message: 'models/gemini-test-model is not found' } }),
          { status: 404 },
        );
      }
      return geminiReply('Fallback model answer.');
    }) as unknown as typeof fetch;

    const answer = await composeAnswerWithLlm('Explain indexing.', [], geminiConfig(), fetchImpl);
    expect(answer).toBe('Fallback model answer.');
    expect(urls[0]).toContain('gemini-test-model');
    expect(urls[1]).toContain(GEMINI_FALLBACK_MODELS[0]!);
  });

  it('moves to the next model when the first model times out', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.includes('gemini-test-model')) {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }
      return geminiReply('Answer after the timeout.');
    }) as unknown as typeof fetch;

    const answer = await composeAnswerWithLlm('Explain indexing.', [], geminiConfig(), fetchImpl);
    expect(answer).toBe('Answer after the timeout.');
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain(GEMINI_FALLBACK_MODELS[0]!);
  });

  it('moves to the next model when the model is overloaded with high demand', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.includes('gemini-test-model')) {
        return new Response(
          JSON.stringify({
            error: {
              code: 503,
              message: 'This model is currently experiencing high demand.',
              status: 'UNAVAILABLE',
            },
          }),
          { status: 503 },
        );
      }
      return geminiReply('Answer from the next model.');
    }) as unknown as typeof fetch;

    const answer = await composeAnswerWithLlm('Explain indexing.', [], geminiConfig(), fetchImpl);
    expect(answer).toBe('Answer from the next model.');
    expect(urls.at(-1)).toContain(GEMINI_FALLBACK_MODELS[0]!);
  });

  it('moves to the next model when the quota of the first one is exhausted', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      if (url.includes('gemini-test-model')) {
        return new Response(
          JSON.stringify({ error: { code: 429, message: 'You exceeded your current quota', status: 'RESOURCE_EXHAUSTED' } }),
          { status: 429 },
        );
      }
      return geminiReply('Answer from a model with quota left.');
    }) as unknown as typeof fetch;

    const answer = await composeAnswerWithLlm('Explain indexing.', [], geminiConfig(), fetchImpl);
    expect(answer).toBe('Answer from a model with quota left.');
    expect(urls.at(-1)).toContain(GEMINI_FALLBACK_MODELS[0]!);
  });

  it('keeps the exam subject key stable so a correction supersedes the old memory', async () => {
    const fetchImpl = (async () =>
      geminiReply(
        JSON.stringify({
          memories: [
            {
              content: 'I am now preparing for a different examination.',
              category: 'study',
              subject: 'study.current_goal',
              origin: 'explicit',
              confidence: 0.9,
              rationale: 'direct statement',
            },
          ],
        }),
      )) as unknown as typeof fetch;
    const candidates = await extractWithLlm(
      'Actually, I am now preparing for a different examination.',
      geminiConfig(),
      fetchImpl,
    );
    expect(candidates[0]!.subject).toBe('user.exam_preparation');
  });

  it('throws a clear error without a key instead of calling out', async () => {
    await expect(
      composeAnswerWithLlm('Explain indexing.', [], readLlmConfig({})),
    ).rejects.toThrow(/GEMINI_API_KEY is not set/);
  });
});

describe('agent with a live-style composer', () => {
  it('answers a general question with no stored memory', async () => {
    const e = engine();
    const result = await handleTurn(e, {
      message: 'Explain machine learning in simple language with an example.',
      composer: async (question, memories) => {
        expect(memories).toHaveLength(0);
        return `Model answer to: ${question}`;
      },
    });
    expect(result.assistantMessage.mode).toBe('llm');
    expect(result.assistantMessage.text).toMatch(/^Model answer to: /);
    expect(e.state.memories).toHaveLength(0);
  });

  it('passes the learning context and the conversation history to the model', async () => {
    const e = engine();
    await handleTurn(e, { message: 'Remember that I am preparing for GATE 2028.' });
    await handleTurn(e, { message: 'I prefer step-by-step explanations.' });
    const stored = await handleTurn(e, { message: 'I am struggling with backpropagation.' });

    let seen = { learning: '', history: [] as { role: string; text: string }[] };
    const answer = await handleTurn(e, {
      message: 'Explain backpropagation.',
      conversationId: stored.conversation.id,
      composer: async (_question, memories, learningContext, history) => {
        seen = { learning: learningContext ?? '', history: history ?? [] };
        return `Personalised answer from ${memories.length} memories.`;
      },
    });

    expect(answer.assistantMessage.mode).toBe('llm');
    expect(seen.learning).toMatch(/backpropagation/i);
    expect(seen.learning).toMatch(/GATE 2028/);
    expect(seen.history.some((m) => m.text.includes('struggling with backpropagation'))).toBe(true);
  });

  it('does not call the model when the firewall blocked every related memory', async () => {
    const e = engine();
    await handleTurn(e, { message: 'Remember that I take antihistamines for a dust allergy.' });
    let called = false;
    const result = await handleTurn(e, {
      message: 'Which allergy medicine do I take?',
      agentId: 'agent.assistant',
      composer: async () => {
        called = true;
        return 'should not run';
      },
    });
    expect(called).toBe(false);
    expect(result.assistantMessage.text).toMatch(/Context Firewall blocked/i);
    expect(result.assistantMessage.text).not.toMatch(/antihistamines/i);
  });

  it('falls back to a clear deterministic answer when the composer fails', async () => {
    const e = engine();
    const result = await handleTurn(e, {
      message: 'Explain machine learning.',
      composer: async () => {
        throw new Error('Gemini did not answer within 25000 ms.');
      },
    });
    expect(result.assistantMessage.mode).toBe('deterministic');
    expect(result.assistantMessage.text).toMatch(/could not reach the model/i);
    expect(result.assistantMessage.text).toMatch(/did not answer within/);
    expect(result.assistantMessage.trace?.some((s) => s.label === 'Deterministic answer')).toBe(true);
  });
});
