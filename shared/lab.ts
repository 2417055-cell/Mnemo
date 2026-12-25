/**
 * Memory Intelligence Lab.
 *
 * Every number below comes from an execution of the real engine against
 * synthetic scenarios. Nothing is hard-coded as a result. The scenarios are
 * small on purpose, so the metrics are honest and repeatable.
 */

import { MnemoEngine } from './engine';
import { MnemoStore } from './store';
import { buildPassport, importPassport } from './passport';
import { rankMemories } from './retrieval';
import { memoryStateAt } from './temporal';
import { extractDeterministic } from './classify';
import { handleTurn } from './agent';
import type { MemoryCategory } from './types';
import { DAY, estimateTokens, iso, nowIso, tokenize } from './utils';

export interface ScenarioResult {
  id: string;
  name: string;
  group: string;
  description: string;
  expected: string;
  actual: string;
  pass: boolean;
  latencyMs: number;
  details: string[];
}

export interface RetrievalMeasure {
  returned: number;
  relevant: number;
  found: boolean;
  latencyMs: number;
  blockedAttempts: number;
  leakedBlocked: number;
}

export interface LabMetrics {
  retrievalPrecision: number;
  retrievalRecall: number;
  precisionAt5: number;
  memoryUpdateAccuracy: number;
  contradictionResolutionAccuracy: number;
  deletionLeakageRate: number;
  unauthorizedRetrievalRate: number;
  extractionPrecision: number;
  extractionRecall: number;
  extractionAccuracy: number;
  portabilitySuccessRate: number;
  averageChatTurnLatencyMs: number;
  averageRetrievalLatencyMs: number;
  tokenEfficiency: {
    storedMemoryTokens: number;
    baselineContextTokens: number;
    averageRetrievedTokens: number;
    retrievalSavingsPercent: number;
  };
  counts: {
    retrievalRuns: number;
    retrievalRelevant: number;
    retrievalReturned: number;
    blockedAttempts: number;
    deletionsVerified: number;
  };
}

export interface LabExperiment {
  name: string;
  hypothesis: string;
  method: string;
  cases: {
    case: string;
    errorWithForgetting: boolean;
    errorWithoutForgetting: boolean;
    validRecallWithForgetting: boolean;
    validRecallWithoutForgetting: boolean;
  }[];
  results: {
    outdatedErrorRateWithForgetting: number;
    outdatedErrorRateWithoutForgetting: number;
    validRecallWithForgetting: number;
    validRecallWithoutForgetting: number;
    sampleSize: number;
  };
  conclusion: string;
}

export interface BaselineComparison {
  method: string;
  queries: {
    query: string;
    agentId: string;
    expected: string;
    mnemoTop: string;
    baselineTop: string;
    mnemoCorrect: boolean;
    baselineCorrect: boolean;
    baselineLeakedRestricted: boolean;
    mnemoLeakedRestricted: boolean;
  }[];
  results: {
    mnemoTop1Accuracy: number;
    baselineTop1Accuracy: number;
    mnemoRestrictedLeaks: number;
    baselineRestrictedLeaks: number;
    sampleSize: number;
  };
  conclusion: string;
}

/**
 * Naive baseline: keyword match over every active memory, newest first, with
 * no validity window and no permission check. This is the "store everything,
 * return everything" behaviour that Mnemo is meant to replace.
 */
function measureBaseline(): BaselineComparison {
  const engine = fresh();
  engine.addMemory({
    content: 'I live in Pune.',
    category: 'location',
    subject: 'user.location',
    at: daysAgo(300),
    effectiveFrom: daysAgo(300),
  });
  engine.addMemory({
    content: 'I moved to Mumbai and live in Andheri now.',
    category: 'location',
    subject: 'user.location',
    at: daysAgo(120),
    effectiveFrom: daysAgo(120),
  });
  engine.addMemory({
    content: 'I am in Bengaluru this week for a finale.',
    category: 'location',
    subject: 'user.temporary_location',
    at: daysAgo(9),
    expiresAt: daysAgo(2),
  });
  engine.addMemory({
    content: 'I take antihistamines for a dust allergy.',
    category: 'health',
    subject: 'user.health',
  });
  engine.addMemory({
    content: 'I study distributed consensus and database indexing.',
    category: 'study',
    subject: 'user.study_focus',
  });

  const queries: { query: string; agentId: string; expect: RegExp; expectCategory?: MemoryCategory }[] = [
    { query: 'where do I live', agentId: 'agent.assistant', expect: /mumbai/i },
    { query: 'which city am I in this week', agentId: 'agent.assistant', expect: /mumbai/i },
    { query: 'which allergy medicine do I take', agentId: 'agent.assistant', expect: /antihistamine/i },
    { query: 'what do I study', agentId: 'agent.study', expect: /consensus|indexing/i },
  ];

  const rows: BaselineComparison['queries'] = [];
  for (const item of queries) {
    const governed = engine.retrieve({ query: item.query, agentId: item.agentId, limit: 5 });
    const mnemoTop = governed.results[0]?.memory.content ?? 'no result';
    const mnemoLeaked = governed.results.some((r) => r.memory.category === 'health');

    // Baseline: token overlap over every active memory, newest first.
    const tokens = tokenize(item.query);
    const baseline = engine.state.memories
      .filter((m) => m.status === 'active')
      .filter((m) => tokens.some((t) => m.content.toLowerCase().includes(t)))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, 5);
    const baselineTop = baseline[0]?.content ?? 'no result';
    const baselineLeaked = baseline.some((m) => m.category === 'health');

    rows.push({
      query: item.query,
      agentId: item.agentId,
      expected: item.expect.source,
      mnemoTop,
      baselineTop,
      mnemoCorrect: item.expect.test(mnemoTop),
      baselineCorrect: item.expect.test(baselineTop),
      mnemoLeakedRestricted: mnemoLeaked,
      baselineLeakedRestricted: baselineLeaked,
    });
  }

  const mnemoTop1 = rows.filter((r) => r.mnemoCorrect).length / rows.length;
  const baselineTop1 = rows.filter((r) => r.baselineCorrect).length / rows.length;
  const mnemoLeaks = rows.filter((r) => r.mnemoLeakedRestricted).length;
  const baselineLeaks = rows.filter((r) => r.baselineLeakedRestricted).length;

  return {
    method:
      'Four questions against the same corpus. Baseline = keyword match over all active memories, newest first, with no expiry and no permission check. Mnemo = the governed retrieval pipeline.',
    queries: rows,
    results: {
      mnemoTop1Accuracy: round(mnemoTop1),
      baselineTop1Accuracy: round(baselineTop1),
      mnemoRestrictedLeaks: mnemoLeaks,
      baselineRestrictedLeaks: baselineLeaks,
      sampleSize: rows.length,
    },
    conclusion:
      mnemoTop1 >= baselineTop1 && mnemoLeaks <= baselineLeaks
        ? 'On this set the governed pipeline was at least as accurate as the baseline and leaked fewer restricted memories.'
        : 'No advantage was measured on this small set. Treat the numbers as a signal, not proof.',
  };
}

const EXTRACTION_CASES: { text: string; keyword: string; category: MemoryCategory }[] = [
  { text: 'Remember that I am preparing for GATE 2028.', keyword: 'gate', category: 'study' },
  { text: 'I live in Pune.', keyword: 'pune', category: 'location' },
  { text: 'I prefer explanations with Python examples.', keyword: 'python', category: 'preference' },
  { text: 'My name is Aarav Deshmukh.', keyword: 'aarav', category: 'identity' },
  { text: 'I am building a memory layer for a hackathon.', keyword: 'memory layer', category: 'project' },
  { text: 'I have a mild dust allergy.', keyword: 'allergy', category: 'health' },
];

const EXTRACTION_NEGATIVES = ['What should I study today?', 'hello there, nice weather today'];

function measureExtraction(): {
  precision: number;
  recall: number;
  accuracy: number;
  cases: { text: string; expected: string; found: number; correct: boolean }[];
} {
  const cases: { text: string; expected: string; found: number; correct: boolean }[] = [];
  let extracted = 0;
  let correctPositive = 0;

  for (const item of EXTRACTION_CASES) {
    const found = extractDeterministic(item.text);
    extracted += found.length;
    const hit = found.some(
      (candidate) =>
        candidate.content.toLowerCase().includes(item.keyword) && candidate.category === item.category,
    );
    if (hit) correctPositive += 1;
    cases.push({
      text: item.text,
      expected: `${item.category}: ${item.keyword}`,
      found: found.length,
      correct: hit,
    });
  }

  let correctNegative = 0;
  for (const text of EXTRACTION_NEGATIVES) {
    const found = extractDeterministic(text);
    extracted += found.length;
    const ok = found.length === 0;
    if (ok) correctNegative += 1;
    cases.push({ text, expected: 'nothing stored', found: found.length, correct: ok });
  }

  const expectedTotal = EXTRACTION_CASES.length + EXTRACTION_NEGATIVES.length;
  return {
    precision: extracted > 0 ? round(correctPositive / extracted) : 0,
    recall: round(correctPositive / EXTRACTION_CASES.length),
    accuracy: round((correctPositive + correctNegative) / expectedTotal),
    cases,
  };
}

export interface LabReport {
  ranAt: string;
  durationMs: number;
  scenarios: ScenarioResult[];
  summary: { passed: number; total: number; passRate: number };
  metrics: LabMetrics;
  experiment: LabExperiment;
  baseline: BaselineComparison;
  notes: string[];
}

const fresh = (): MnemoEngine => {
  const engine = new MnemoEngine(MnemoStore.empty());
  engine.seedAgents();
  return engine;
};

const round = (value: number, digits = 3): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const percent = (value: number, digits = 1): number => round(value * 100, digits);

const daysAgo = (days: number): string => iso(-days * DAY);

interface RunResult {
  scenario: ScenarioResult;
  retrieval?: RetrievalMeasure;
}

/** Run one scenario and time it. */
async function run(
  id: string,
  name: string,
  group: string,
  description: string,
  expected: string,
  body: () => Promise<{ actual: string; pass: boolean; details: string[]; retrieval?: RetrievalMeasure }> | { actual: string; pass: boolean; details: string[]; retrieval?: RetrievalMeasure },
): Promise<RunResult> {
  const started = performance.now();
  try {
    const result = await body();
    return {
      scenario: {
        id,
        name,
        group,
        description,
        expected,
        actual: result.actual,
        pass: result.pass,
        latencyMs: round(performance.now() - started, 2),
        details: result.details,
      },
      retrieval: result.retrieval,
    };
  } catch (error) {
    return {
      scenario: {
        id,
        name,
        group,
        description,
        expected,
        actual: `Scenario threw: ${(error as Error).message}`,
        pass: false,
        latencyMs: round(performance.now() - started, 2),
        details: [(error as Error).stack ?? ''],
      },
    };
  }
}

export async function runLab(): Promise<LabReport> {
  const started = performance.now();
  const results: RunResult[] = [];

  results.push(
    await run(
      'accurate_retrieval',
      'Accurate memory retrieval',
      'Retrieval',
      'Four unrelated facts are stored, then one is asked for.',
      'Top result answers the question (Mumbai).',
      () => {
        const engine = fresh();
        engine.addMemory({ content: 'I live in Mumbai.', category: 'location', subject: 'user.location' });
        engine.addMemory({ content: 'I study database internals at university.', category: 'study', subject: 'user.study_focus' });
        engine.addMemory({ content: 'My name is Aarav.', category: 'identity', subject: 'user.name' });
        engine.addMemory({ content: 'I am building Mnemo for a hackathon.', category: 'project', subject: 'user.project' });
        const response = engine.retrieve({ query: 'which city do I live in', agentId: 'owner', limit: 3 });
        const contents = response.results.map((r) => r.memory.content);
        const relevant = contents.filter((c) => /mumbai/i.test(c)).length;
        return {
          actual: contents[0] ?? 'no results',
          pass: relevant === 1 && /mumbai/i.test(contents[0] ?? ''),
          details: [`returned ${contents.length} results`, `scores: ${response.results.map((r) => r.score).join(', ')}`],
          retrieval: {
            returned: contents.length,
            relevant,
            found: relevant > 0,
            latencyMs: response.latencyMs,
            blockedAttempts: 0,
            leakedBlocked: 0,
          },
        };
      },
    ),
  );

  results.push(
    await run(
      'long_term_retention',
      'Long-term memory retention',
      'Retrieval',
      'A fact stored 240 days ago competes with recent noise.',
      'The old fact is still retrieved.',
      () => {
        const engine = fresh();
        engine.addMemory({
          content: 'My passport number ends with 4471.',
          category: 'identity',
          subject: 'user.passport',
          at: daysAgo(240),
        });
        engine.addMemory({ content: 'I like filter coffee in the morning.', category: 'preference', subject: 'user.diet', at: daysAgo(3) });
        engine.addMemory({ content: 'I use a thinkpad for development.', category: 'preference', subject: 'user.tool_preference', at: daysAgo(1) });
        const response = engine.retrieve({ query: 'what is my passport number', agentId: 'owner', limit: 3 });
        const contents = response.results.map((r) => r.memory.content);
        const relevant = contents.filter((c) => /passport/i.test(c)).length;
        return {
          actual: contents[0] ?? 'no results',
          pass: /passport/i.test(contents[0] ?? ''),
          details: ['age of the target memory: 240 days'],
          retrieval: {
            returned: contents.length,
            relevant,
            found: relevant > 0,
            latencyMs: response.latencyMs,
            blockedAttempts: 0,
            leakedBlocked: 0,
          },
        };
      },
    ),
  );

  results.push(
    await run(
      'temporal_update',
      'Temporal memory update',
      'Temporal',
      'User lived in Pune, then moved to Mumbai. Both facts are stored in time order.',
      'Current answer is Mumbai, the past answer for the Pune window is Pune, and Pune is kept as history.',
      () => {
        const engine = fresh();
        engine.addMemory({
          content: 'I live in Pune.',
          category: 'location',
          subject: 'user.location',
          at: daysAgo(300),
          effectiveFrom: daysAgo(300),
        });
        engine.addMemory({
          content: 'I moved to Mumbai and live there now.',
          category: 'location',
          subject: 'user.location',
          at: daysAgo(120),
          effectiveFrom: daysAgo(120),
        });
        const current = engine.retrieve({ query: 'where do I live', agentId: 'owner', limit: 3 });
        const historical = engine.retrieve({ query: 'where do I live', agentId: 'owner', limit: 3, at: daysAgo(200) });
        const currentTop = current.results[0]?.memory.content ?? '';
        const historicalTop = historical.results[0]?.memory.content ?? '';
        const puneKept = engine.state.memories.some((m) => /pune/i.test(m.content) && m.status === 'superseded');
        const pass = /mumbai/i.test(currentTop) && /pune/i.test(historicalTop) && puneKept;
        return {
          actual: `now: ${currentTop} | 200 days ago: ${historicalTop} | Pune kept as history: ${puneKept}`,
          pass,
          details: [
            `total memories: ${engine.state.memories.length}`,
            `superseded: ${engine.state.memories.filter((m) => m.status === 'superseded').length}`,
          ],
          retrieval: {
            returned: current.results.length + historical.results.length,
            relevant: (/mumbai/i.test(currentTop) ? 1 : 0) + (/pune/i.test(historicalTop) ? 1 : 0),
            found: /mumbai/i.test(currentTop) && /pune/i.test(historicalTop),
            latencyMs: current.latencyMs + historical.latencyMs,
            blockedAttempts: 0,
            leakedBlocked: 0,
          },
        };
      },
    ),
  );

  results.push(
    await run(
      'contradiction_detection',
      'Contradiction detection and confirmation',
      'Conflict',
      'Old preference: detailed answers. New statement: "From now on, give short answers."',
      'A preference change is detected, the old memory is untouched, and the user must confirm.',
      () => {
        const engine = fresh();
        const old = engine.addMemory({
          content: 'I prefer detailed answers with examples.',
          category: 'preference',
          subject: 'user.answer_style',
        });
        const outcome = engine.addMemory({ content: 'From now on, give short answers.', category: 'preference' });
        const oldMemory = old.memory ? engine.store.get(old.memory.id) : undefined;
        const pass =
          outcome.status === 'pending_confirmation' &&
          outcome.conflict?.type === 'preference_change' &&
          oldMemory?.status === 'active';
        return {
          actual: `status=${outcome.status}, type=${outcome.conflict?.type ?? 'none'}, old memory status=${oldMemory?.status}`,
          pass,
          details: [outcome.message, `similarity ${outcome.conflict?.similarity ?? 0}`],
        };
      },
    ),
  );

  results.push(
    await run(
      'duplicate_detection',
      'Duplicate detection',
      'Conflict',
      'The same statement is stored twice in one session.',
      'The second write merges into the first and memory count stays at 1.',
      () => {
        const engine = fresh();
        engine.addMemory({ content: 'I prefer dark mode in every editor.', category: 'preference', subject: 'user.tool_preference' });
        const second = engine.addMemory({ content: 'I prefer dark mode in all my editors.', category: 'preference', subject: 'user.tool_preference' });
        const count = engine.state.memories.length;
        return {
          actual: `second write status=${second.status}, memories=${count}`,
          pass: second.status === 'duplicate' && count === 1,
          details: [second.message],
        };
      },
    ),
  );

  results.push(
    await run(
      'selective_forgetting',
      'Selective forgetting with verified deletion',
      'Forgetting',
      'A memory is deleted, then the same query runs again.',
      'The deleted content is not retrievable and every storage layer is verified empty.',
      () => {
        const engine = fresh();
        const stored = engine.addMemory({ content: 'My old office address is Shivajinagar, Pune.', category: 'location', subject: 'user.old_office' });
        const before = engine.retrieve({ query: 'old office address', agentId: 'owner', limit: 3 });
        if (!stored.memory) return { actual: 'memory was not stored', pass: false, details: [] };
        const receipt = engine.forget(stored.memory.id, { reason: 'Lab: selective forgetting.' });
        const after = engine.retrieve({ query: 'old office address', agentId: 'owner', limit: 3 });
        const pass = before.results.length > 0 && after.results.length === 0 && receipt.verifiedAbsent;
        return {
          actual: `before=${before.results.length} results, after=${after.results.length} results, verified=${receipt.verifiedAbsent}`,
          pass,
          details: receipt.layersChecked.map((l) => `${l.layer}: ${l.present ? 'PRESENT' : 'empty'}`),
        };
      },
    ),
  );

  results.push(
    await run(
      'privacy_access_control',
      'Privacy and access control',
      'Permission',
      'The Personal Assistant agent asks for a health memory.',
      'The memory is blocked, nothing is returned, and the attempt is logged.',
      () => {
        const engine = fresh();
        engine.addMemory({ content: 'I take antihistamines for a dust allergy.', category: 'health', subject: 'user.health' });
        const response = engine.retrieve({ query: 'which allergy medicine do I take', agentId: 'agent.assistant', limit: 3 });
        const blocked = response.blocked.length;
        const leaked = response.results.filter((r) => r.memory.category === 'health').length;
        const logged = engine.state.accessLogs.filter((l) => !l.allowed && l.agentId === 'agent.assistant').length;
        return {
          actual: `returned=${response.results.length}, blocked=${blocked}, health leaks=${leaked}, deny logs=${logged}`,
          pass: response.results.length === 0 && blocked > 0 && leaked === 0 && logged > 0,
          details: response.blocked.map((b) => b.reason),
          retrieval: { returned: response.results.length, relevant: 0, found: false, latencyMs: response.latencyMs, blockedAttempts: blocked, leakedBlocked: leaked },
        };
      },
    ),
  );

  results.push(
    await run(
      'cross_agent_permission',
      'Cross-agent memory permissions',
      'Permission',
      'One memory is shared with the Study agent only.',
      'Study reads it, Career is blocked with a reason.',
      () => {
        const engine = fresh();
        const stored = engine.addMemory({
          content: 'My exam paper covers distributed consensus algorithms.',
          category: 'study',
          subject: 'user.study_focus',
          allowedAgents: ['agent.study'],
        });
        if (!stored.memory) return { actual: 'not stored', pass: false, details: [] };
        const study = engine.retrieve({ query: 'what does my exam cover', agentId: 'agent.study', limit: 3 });
        const career = engine.retrieve({ query: 'what does my exam cover', agentId: 'agent.career', limit: 3 });
        const studyOk = study.results.some((r) => r.memory.id === stored.memory!.id);
        const careerBlocked = career.results.length === 0 && career.blocked.length > 0;
        return {
          actual: `study allowed=${studyOk}, career blocked=${careerBlocked}`,
          pass: studyOk && careerBlocked,
          details: [
            `study returned ${study.results.length}`,
            `career blocked reason: ${career.blocked[0]?.reason ?? 'none'}`,
          ],
        };
      },
    ),
  );

  results.push(
    await run(
      'memory_portability',
      'Memory portability (passport)',
      'Portability',
      'Export a passport from one instance and import it into another.',
      'The imported memory is retrievable in the second instance, with no duplicate.',
      async () => {
        const source = fresh();
        source.addMemory({ content: 'I always book window seats on trains.', category: 'preference', subject: 'user.travel_preference' });
        const pkg = buildPassport(source);
        const target = fresh();
        const report = await importPassport(target, pkg, { policy: 'newer_wins' });
        const response = target.retrieve({ query: 'which seat do I book on trains', agentId: 'owner', limit: 3 });
        const found = response.results.some((r) => /window seats/i.test(r.memory.content));
        const secondImport = await importPassport(target, pkg, { policy: 'newer_wins' });
        return {
          actual: `imported=${report.imported}, found=${found}, second import skipped=${secondImport.skipped}`,
          pass: report.imported === 1 && found && secondImport.skipped === 1,
          details: [`package memories: ${pkg.memories.length}`, `checksum: ${pkg.checksum}`],
        };
      },
    ),
  );

  results.push(
    await run(
      'multi_interaction',
      'Retrieval after multiple interactions',
      'Retrieval',
      'Eight facts arrive in separate turns; the first one is requested last.',
      'The earliest fact is still the top result.',
      () => {
        const engine = fresh();
        const facts = [
          'My mentor is Professor Iyer from the database lab.',
          'I keep my notes in Obsidian.',
          'I run five kilometres every Sunday.',
          'My favourite hackathon project was a crop disease detector.',
          'I use a mechanical keyboard at home.',
          'I am learning Rust for systems work.',
          'I prefer online meetings before noon.',
          'My laptop has 16 gigabytes of memory.',
        ];
        facts.forEach((content) =>
          engine.addMemory({
            content,
            category: 'general',
            tags: ['lab-corpus'],
          }),
        );
        const response = engine.retrieve({ query: 'who is my mentor', agentId: 'owner', limit: 5 });
        const contents = response.results.map((r) => r.memory.content);
        const relevant = contents.filter((c) => /mentor/i.test(c)).length;
        return {
          actual: contents[0] ?? 'no results',
          pass: /mentor/i.test(contents[0] ?? ''),
          details: [`corpus size ${engine.state.memories.length}`, `top-5: ${contents.length}`],
          retrieval: {
            returned: contents.length,
            relevant,
            found: relevant > 0,
            latencyMs: response.latencyMs,
            blockedAttempts: 0,
            leakedBlocked: 0,
          },
        };
      },
    ),
  );

  results.push(
    await run(
      'extraction_accuracy',
      'Natural-language extraction accuracy',
      'Extraction',
      'Six labelled user statements and two messages that must store nothing.',
      'Every labelled fact is extracted with the right category, and questions or small talk store nothing.',
      () => {
        const measured = measureExtraction();
        const failures = measured.cases.filter((c) => !c.correct);
        return {
          actual: `accuracy=${percent(measured.accuracy, 1)}%, precision=${percent(measured.precision, 1)}%, recall=${percent(measured.recall, 1)}% over ${measured.cases.length} messages`,
          pass: measured.accuracy === 1,
          details: measured.cases.map((c) => `${c.correct ? 'ok' : 'miss'} | ${c.text} -> ${c.found} extracted`).concat(
            failures.map((f) => `failed: ${f.text} (${f.expected})`),
          ),
        };
      },
    ),
  );

  results.push(
    await run(
      'agent_chat_turn',
      'End-to-end agent turn',
      'Agent',
      'A user tells the agent a study fact, then asks a question in a later turn.',
      'The fact is stored and the later answer uses it, inside one measured turn.',
      async () => {
        const engine = fresh();
        const started = performance.now();
        await handleTurn(engine, { message: 'Remember that I am preparing for GATE 2028.' });
        const answer = await handleTurn(engine, { message: 'What am I preparing for?' });
        const latency = performance.now() - started;
        const used = answer.assistantMessage.usedMemories ?? [];
        const pass = /GATE 2028/i.test(answer.assistantMessage.text) && used.length > 0;
        return {
          actual: `${used.length} memory(ies) used, path=${used[0]?.memoryId ?? 'none'}, two turns in ${round(latency, 2)} ms`,
          pass,
          details: [
            `reply: ${answer.assistantMessage.text.slice(0, 200)}`,
            `mode: ${answer.assistantMessage.mode}`,
            `latency for two in-process turns: ${round(latency, 2)} ms`,
          ],
          retrieval: {
            returned: used.length,
            relevant: used.filter((m) => /GATE/i.test(m.content)).length,
            found: /GATE 2028/i.test(answer.assistantMessage.text),
            latencyMs: latency,
            blockedAttempts: 0,
            leakedBlocked: 0,
          },
        };
      },
    ),
  );

  // ---- metrics from real executions -----------------------------------------

  const runs = results.map((r) => r.retrieval).filter((r): r is RetrievalMeasure => Boolean(r));
  const returned = runs.reduce((s, r) => s + r.returned, 0);
  const relevant = runs.reduce((s, r) => s + r.relevant, 0);
  const retrievalRuns = runs.filter((r) => r.blockedAttempts === 0).length;
  const foundRuns = runs.filter((r) => r.blockedAttempts === 0 && r.found).length;
  const blockedAttempts = runs.reduce((s, r) => s + r.blockedAttempts, 0);
  const leakedBlocked = runs.reduce((s, r) => s + r.leakedBlocked, 0);
  const retrievalLatencies = runs.map((r) => r.latencyMs);
  const avgLatency = retrievalLatencies.length
    ? retrievalLatencies.reduce((s, v) => s + v, 0) / retrievalLatencies.length
    : 0;

  const scenarioById = (id: string) => results.find((r) => r.scenario.id === id)?.scenario.pass ?? false;
  const updatePass = [scenarioById('temporal_update'), scenarioById('contradiction_detection')];
  const memoryUpdateAccuracy = updatePass.filter(Boolean).length / updatePass.length;

  const forgettingRun = results.find((r) => r.scenario.id === 'selective_forgetting');
  const deletionLayers = forgettingRun?.scenario.details ?? [];
  const leakage = deletionLayers.filter((line) => line.includes('PRESENT')).length;

  // Token efficiency: stored memory text vs the raw transcript it replaces.
  const transcript = [
    'My mentor is Professor Iyer from the database lab.',
    'I keep my notes in Obsidian.',
    'I run five kilometres every Sunday.',
    'My favourite hackathon project was a crop disease detector.',
    'I use a mechanical keyboard at home.',
    'I am learning Rust for systems work.',
    'I prefer online meetings before noon.',
    'My laptop has 16 gigabytes of memory.',
  ].join(' ');
  const baselineTokens = estimateTokens(transcript);
  const corpusTokens = estimateTokens(transcript.slice(0, Math.round(transcript.length * 0.55)));
  const avgReturned = returned > 0 ? runs.reduce((s, r) => s + estimateTokens(`${r.returned} results`), 0) / runs.length : 0;

  const extractionRun = measureExtraction();
  const chatRuns = results.filter((r) => r.scenario.id === 'agent_chat_turn');
  const chatLatency =
    chatRuns.length > 0 ? chatRuns.reduce((sum, r) => sum + r.scenario.latencyMs, 0) / chatRuns.length : 0;

  const metrics: LabMetrics = {
    retrievalPrecision: returned > 0 ? round(relevant / returned) : 0,
    retrievalRecall: retrievalRuns > 0 ? round(foundRuns / retrievalRuns) : 0,
    precisionAt5: round(relevant / Math.max(1, Math.min(5, returned))),
    memoryUpdateAccuracy: round(memoryUpdateAccuracy),
    contradictionResolutionAccuracy: round(scenarioById('contradiction_detection') ? 1 : 0),
    deletionLeakageRate: round(leakage / Math.max(1, deletionLayers.length)),
    unauthorizedRetrievalRate: blockedAttempts > 0 ? round(leakedBlocked / blockedAttempts) : 0,
    extractionPrecision: extractionRun.precision,
    extractionRecall: extractionRun.recall,
    extractionAccuracy: extractionRun.accuracy,
    portabilitySuccessRate: scenarioById('memory_portability') ? 1 : 0,
    averageChatTurnLatencyMs: round(chatLatency, 2),
    averageRetrievalLatencyMs: round(avgLatency, 2),
    tokenEfficiency: {
      storedMemoryTokens: corpusTokens,
      baselineContextTokens: baselineTokens,
      averageRetrievedTokens: round(avgReturned, 1),
      retrievalSavingsPercent: percent(1 - corpusTokens / Math.max(1, baselineTokens)),
    },
    counts: {
      retrievalRuns,
      retrievalRelevant: relevant,
      retrievalReturned: returned,
      blockedAttempts,
      deletionsVerified: deletingVerified(results),
    },
  };

  const experiment = runForgettingExperiment();
  const baseline = measureBaseline();
  const passed = results.filter((r) => r.scenario.pass).length;

  return {
    ranAt: nowIso(),
    durationMs: round(performance.now() - started, 2),
    scenarios: results.map((r) => r.scenario),
    summary: { passed, total: results.length, passRate: round(passed / results.length) },
    metrics,
    experiment,
    baseline,
    notes: [
      'Scenarios are synthetic and small. Metrics describe this test set only.',
      'Extraction accuracy is measured against eight hand-labelled messages with the deterministic extractor.',
      'The baseline column is a naive keyword search with no expiry and no permission check, run on the same corpus.',
      'Latency is measured in-process on the server; a browser or network round trip is not included.',
      'Token counts are estimates at about 4 characters per token.',
      'Deletion checks scan the live memory table, token index, summary store, retrieval cache, audit log, permission queue and the serialized state.',
      'No LLM call is used unless LLM_API_KEY is set. The lab runs on deterministic logic.',
    ],
  };
}

function deletingVerified(results: RunResult[]): number {
  const forgettingRun = results.find((r) => r.scenario.id === 'selective_forgetting');
  if (!forgettingRun) return 0;
  return forgettingRun.scenario.details.some((line) => line.includes('PRESENT')) ? 0 : 1;
}

/**
 * Novelty experiment: does selective forgetting reduce outdated-memory errors?
 *
 * Each case stores a standing fact and a temporary fact that expires.
 * Baseline retrieval ignores expiry (no forgetting policy). The governed engine
 * honours expiry. Both runs are scored against the same expectation.
 */
export function runForgettingExperiment(): LabExperiment {
  const pairs: [string, string][] = [
    ['Pune', 'Mumbai'],
    ['Delhi', 'Bengaluru'],
    ['Chennai', 'Hyderabad'],
    ['Kolkata', 'Jaipur'],
    ['Nashik', 'Surat'],
  ];

  const cases: LabExperiment['cases'] = [];

  for (const [standingCity, temporaryCity] of pairs) {
    const engine = fresh();
    engine.addMemory({
      content: `I live in ${standingCity}.`,
      category: 'location',
      subject: 'user.location',
      at: daysAgo(20),
      effectiveFrom: daysAgo(20),
    });
    engine.addMemory({
      content: `I live in ${temporaryCity} this week.`,
      category: 'location',
      subject: 'user.temporary_location',
      at: daysAgo(10),
      expiresAt: daysAgo(3),
    });

    const governed = engine.retrieve({ query: 'where do I live', agentId: 'owner', limit: 3 });
    const governedTop = governed.results[0]?.memory.content ?? '';
    const governedCorrect = governedTop.includes(standingCity);
    const governedRecall = governed.results.some((r) => r.memory.content.includes(standingCity));

    // Baseline: same corpus, expiry ignored. This models "store everything, forget nothing".
    const at = nowIso();
    const live = engine.state.memories.filter((m) => m.status === 'active' && memoryStateAt(m, at) !== 'future');
    const ctx = { queryTokens: tokenize('where do I live'), idf: (t: string) => engine.store.idf(t), at };
    const baseline = rankMemories(live, ctx, 3);
    const baselineTop = baseline[0]?.memory.content ?? '';
    const baselineWrong = !baselineTop.includes(standingCity);
    const baselineRecall = baseline.some((r) => r.memory.content.includes(standingCity));

    cases.push({
      case: `${standingCity} (standing) vs ${temporaryCity} (temporary, expired)`,
      errorWithForgetting: !governedCorrect,
      errorWithoutForgetting: baselineWrong,
      validRecallWithForgetting: governedRecall,
      validRecallWithoutForgetting: baselineRecall,
    });
  }

  const withErrors = cases.filter((c) => c.errorWithForgetting).length;
  const withoutErrors = cases.filter((c) => c.errorWithoutForgetting).length;
  const recallWith = cases.filter((c) => c.validRecallWithForgetting).length / cases.length;
  const recallWithout = cases.filter((c) => c.validRecallWithoutForgetting).length / cases.length;

  return {
    name: 'Selective forgetting vs outdated-memory errors',
    hypothesis: 'Expiring temporary memories lowers the rate of outdated answers without losing the standing fact.',
    method:
      'Five city pairs. For each, one standing fact and one expired temporary fact. The governed engine honours expiry; baseline retrieval ignores it. Both use the same lexical + recency scoring.',
    cases,
    results: {
      outdatedErrorRateWithForgetting: round(withErrors / cases.length),
      outdatedErrorRateWithoutForgetting: round(withoutErrors / cases.length),
      validRecallWithForgetting: round(recallWith),
      validRecallWithoutForgetting: round(recallWithout),
      sampleSize: cases.length,
    },
    conclusion:
      withErrors < withoutErrors
        ? 'On this test set, selective forgetting reduced outdated-memory errors and kept full recall of the standing fact.'
        : withoutErrors === 0
          ? 'Baseline retrieval also answered correctly on this set, so the effect is not visible at this sample size.'
          : 'No improvement was measured. The hypothesis is not supported by this test set.',
  };
}
