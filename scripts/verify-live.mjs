// End-to-end verification of the ten live tests against a running Mnemo API.
//
// Usage:
//   API=http://localhost:8787 node scripts/verify-live.mjs [standin|gemini]
//
// `standin` talks to the local stand-in provider (no real Gemini call).
// `gemini` is the same script against the real provider; the answer text then
// comes from Gemini, so the memory/learning checks stay the same.
const API = process.env.API ?? 'http://localhost:8787';
const MODE = process.argv[2] ?? 'standin';
const results = [];
let token = null;

function record(name, passed, detail) {
  results.push({ name, passed, detail });
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}\n      ${String(detail).replace(/\n/g, '\n      ')}`);
}

async function call(path, init = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${API}/api${path}`, { headers, ...init });
  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  return { status: response.status, body, raw: text };
}

const chat = (message, extra = {}) =>
  call('/chat', { method: 'POST', body: JSON.stringify({ message, useLlm: true, ...extra }) });

async function main() {
  const email = `verify-${Date.now()}@example.com`;
  const registered = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'verify-password-123', firstName: 'Verifier' }),
  });
  token = registered.body.token;
  record('Sign-in for an isolated workspace', registered.status === 201, `${email} status ${registered.status}`);

  // ---- Test 1: general AI response
  const general = await chat('Explain machine learning in simple language with an example.');
  const generalMode = general.body.assistantMessage?.mode;
  const generalText = general.body.assistantMessage?.text ?? '';
  record(
    'Test 1 general answer',
    generalMode === 'llm' &&
      generalText.length > 200 &&
      /machine learning/i.test(generalText) &&
      !/could not reach the model/i.test(generalText),
    `mode=${generalMode}, no memory used=${(general.body.assistantMessage?.usedMemories ?? []).length}, length=${generalText.length}\n${generalText}`,
  );

  // ---- Test 2: memory storage
  const stored = await chat('Remember that I am preparing for GATE 2028.');
  const afterStore = await call('/state');
  const gate = afterStore.body.state.memories.find((m) => /GATE 2028/.test(m.content));
  record(
    'Test 2 memory storage',
    Boolean(gate) && gate.status === 'active',
    `stored=${gate ? `${gate.id} ${gate.subject} ${gate.status}` : 'nothing'}\nreply: ${stored.body.assistantMessage?.text}`,
  );

  // ---- Test 3: memory retrieval
  const retrieve = await chat('Which examination am I preparing for?');
  record(
    'Test 3 memory retrieval',
    (retrieve.body.assistantMessage?.usedMemories ?? []).some((m) => /GATE 2028/.test(m.content)) &&
      retrieve.body.assistantMessage?.mode === 'llm',
    `mode=${retrieve.body.assistantMessage?.mode}\n${retrieve.body.assistantMessage?.text}`,
  );

  // ---- Test 4: memory correction
  const correction = await chat('Actually, I am now preparing for a different examination.');
  const afterCorrection = await call('/state');
  const examMemories = afterCorrection.body.state.memories.filter((m) => m.subject === 'user.exam_preparation');
  record(
    'Test 4 memory correction',
    examMemories.length >= 2,
    `outcomes=${correction.body.conversation.messages.at(-1)?.trace?.filter((s) => s.phase === 'store').map((s) => s.label).join(', ')}\n` +
      `exam memories: ${examMemories.map((m) => `${m.status}:${m.content}`).join(' | ')}\nreply: ${correction.body.assistantMessage?.text}`,
  );

  // ---- Test 5: learning memory update
  await chat('I am struggling with backpropagation.');
  const learned = await chat('I now understand backpropagation.');
  const afterLearning = await call('/state');
  const topicMemories = afterLearning.body.state.memories.filter((m) => m.subject === 'learning.topic.backpropagation');
  const completed = topicMemories.find((m) => m.status === 'active' && m.tags.includes('completed'));
  const history = topicMemories.find((m) => m.status !== 'active' || m.tags.includes('struggling'));
  record(
    'Test 5 learning memory',
    Boolean(completed) && topicMemories.length >= 2,
    `topic memories: ${topicMemories.map((m) => `${m.status}/${m.tags.join('+')}`).join(' | ')}\nreply: ${learned.body.assistantMessage?.text}`,
  );
  void history;

  // ---- Test 6: personalised explanation
  await chat('I prefer step-by-step explanations.');
  const explain = await chat('Explain backpropagation.');
  const explainText = explain.body.assistantMessage?.text ?? '';
  const explainTrace = explain.body.assistantMessage?.trace ?? [];
  // The stand-in provider echoes what it was given. Gemini answers in its own
  // words, so a real run is judged by the learning-context trace step and by an
  // answer that follows the stored step-by-step preference.
  const learningStep = explainTrace.find((s) => s.label === 'Learning context');
  const contextReached =
    MODE === 'gemini'
      ? Boolean(learningStep) && /topic|preference|goal/i.test(learningStep.detail ?? '')
      : /Learning context I was given: yes/.test(explainText);
  record(
    'Test 6 personalised explanation',
    explain.body.assistantMessage?.mode === 'llm' &&
      contextReached &&
      /backpropagation/i.test(explainText) &&
      /step[- ]by[- ]step|\d\.|###/i.test(explainText),
    `mode=${explain.body.assistantMessage?.mode}\n` +
      `trace: ${learningStep ? learningStep.detail : 'no learning context step'}\n${explainText}`,
  );

  // ---- Test 8: privacy / firewall (before the restart, so the fact exists)
  await chat('Remember that I take antihistamines for a dust allergy.');
  const blocked = await chat('Which allergy medicine do I take?', { agentId: 'agent.assistant' });
  record(
    'Test 8 privacy',
    /Context Firewall blocked/i.test(blocked.body.assistantMessage?.text ?? '') &&
      !/antihistamines/i.test(blocked.body.assistantMessage?.text ?? ''),
    `mode=${blocked.body.assistantMessage?.mode}\n${blocked.body.assistantMessage?.text}`,
  );

  return { email, generalMode };
}

async function persistenceCheck(email) {
  // ---- Test 7: continuity after a server restart (caller restarts the API)
  const login = await call('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'verify-password-123' }),
  });
  token = login.body.token;
  const before = await call('/state');
  const storedMemo = before.body.state.memories.filter((m) => m.status === 'active');
  const answer = await chat('Which examination am I preparing for?');
  const text = answer.body.assistantMessage?.text ?? '';
  const recalled = (answer.body.assistantMessage?.usedMemories ?? []).filter((m) =>
    /examination/i.test(m.content ?? ''),
  );
  // The model may paraphrase the stored fact, so continuity is judged by the
  // memory that came back after the restart, not by exact wording. The answer
  // style memory is the second proof, because it is not touched by later steps.
  const styleAnswer = await chat('What is my explanation preference?');
  const styleRecalled = (styleAnswer.body.assistantMessage?.usedMemories ?? []).some((m) =>
    /step-by-step|explanation/i.test(m.content ?? ''),
  );
  record(
    'Test 7 persistence after restart',
    before.status === 200 &&
      recalled.length > 0 &&
      answer.body.assistantMessage?.mode === 'llm' &&
      styleRecalled,
    `account memories after restart: ${
      storedMemo.map((m) => `${m.subject}=${m.content}`).join(' | ') || 'none'
    }\n` +
      `exam memory recalled: ${recalled.map((m) => m.content).join(' | ') || 'nothing'}\n` +
      `answer style recalled: ${styleRecalled}\n${text}`,
  );

  // ---- Test 9: forgetting
  const forgotten = await chat('Forget that I am preparing for a different examination.');
  const state = await call('/state');
  const gone = !state.body.state.memories.some((m) => /different examination/.test(m.content));
  const later = await chat('Which examination am I preparing for?');
  record(
    'Test 9 forgetting',
    gone && !/different examination/.test(later.body.assistantMessage?.text ?? ''),
    `removed=${gone}\nreceipt=${forgotten.body.assistantMessage?.receiptId ?? 'none'}\nlater reply: ${later.body.assistantMessage?.text}`,
  );
}

// Failure-mode checks are driven by the caller with the stand-in provider.
async function failureCheck(label, expect) {
  const registered = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: `failure-${Date.now()}@example.com`, password: 'verify-password-123', firstName: 'Verifier' }),
  });
  token = registered.body.token;
  const answer = await chat('Explain machine learning with an example.');
  const message = answer.body.assistantMessage;
  const passed = message?.mode === 'deterministic' && expect.test(message?.text ?? '');
  record(label, passed, `mode=${message?.mode}\ntext: ${message?.text}`);
}

const phase = process.argv[3] ?? 'main';

function summary() {
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed (${MODE})`);
  if (failed > 0) process.exitCode = 1;
}

if (phase === 'main') {
  main()
    .then(({ email }) => {
      summary();
      process.stdout.write(`__EMAIL__${email}\n`);
    })
    .catch((error) => {
      console.error('verification failed:', error);
      process.exitCode = 1;
    });
} else if (phase === 'persist') {
  persistenceCheck(process.argv[4])
    .catch((error) => {
      console.error('persistence check failed:', error);
      process.exitCode = 1;
    })
    .finally(() => {
      summary();
    });
} else if (phase === 'failure') {
  failureCheck(process.argv[4] ?? 'Test 10 failure', new RegExp(process.argv[5] ?? 'model')).finally(() => {
    summary();
  });
}
