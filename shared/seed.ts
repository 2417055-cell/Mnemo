/**
 * Demonstration seed: a realistic profile with a move, a preference change
 * that is waiting for confirmation, a protection case and expired data.
 * Every seed memory goes through the normal engine path.
 */

import { MnemoEngine } from './engine';
import { MnemoStore } from './store';
import { DAY, iso } from './utils';

export function buildDemoEngine(): MnemoEngine {
  const engine = new MnemoEngine(MnemoStore.empty());
  engine.seedAgents();

  const daysAgo = (n: number) => iso(-n * DAY);

  engine.addMemory({
    content: 'My name is Aarav Deshmukh. I am a final-year computer engineering student.',
    category: 'identity',
    subject: 'user.name',
    origin: 'explicit',
    confidence: 0.97,
    source: { kind: 'user', evidence: 'My name is Aarav Deshmukh.' },
    rationale: 'Direct first-person statement about the user.',
    at: daysAgo(320),
  });

  engine.addMemory({
    content: 'I live in Pune.',
    category: 'location',
    subject: 'user.location',
    origin: 'explicit',
    confidence: 0.9,
    source: { kind: 'user', evidence: 'I live in Pune.' },
    rationale: 'Direct first-person statement about residence.',
    at: daysAgo(300),
    effectiveFrom: daysAgo(300),
  });

  engine.addMemory({
    content: 'I moved to Mumbai for my internship. I live in Andheri now.',
    category: 'location',
    subject: 'user.location',
    origin: 'explicit',
    confidence: 0.93,
    source: { kind: 'user', evidence: 'I moved to Mumbai for my internship.' },
    rationale: 'Direct statement that reports a move. The Pune memory stays as history.',
    at: daysAgo(200),
    effectiveFrom: daysAgo(200),
  });

  engine.addMemory({
    content: 'I prefer detailed answers with examples and a short summary at the end.',
    category: 'preference',
    subject: 'user.answer_style',
    origin: 'explicit',
    confidence: 0.88,
    source: { kind: 'user' },
    rationale: 'Stated preference about answer format.',
    at: daysAgo(180),
  });

  engine.addMemory({
    content: 'I am building Mnemo, a memory layer for AI agents, for the PS08 hackathon.',
    category: 'project',
    subject: 'user.project',
    origin: 'explicit',
    confidence: 0.95,
    source: { kind: 'user' },
    rationale: 'Ongoing project the user works on.',
    at: daysAgo(14),
  });

  engine.addMemory({
    content: 'I study distributed systems and database internals for my final semester exam.',
    category: 'study',
    subject: 'user.study_focus',
    origin: 'explicit',
    confidence: 0.86,
    source: { kind: 'user' },
    rationale: 'Current study focus.',
    at: daysAgo(9),
  });

  engine.addMemory({
    content: 'I am preparing for backend engineering interviews at product companies.',
    category: 'career',
    subject: 'user.career_goal',
    origin: 'explicit',
    confidence: 0.84,
    source: { kind: 'user' },
    rationale: 'Career goal stated by the user.',
    at: daysAgo(30),
  });

  engine.addMemory({
    content: 'I have a mild dust allergy and take antihistamines in the dry season.',
    category: 'health',
    subject: 'user.health',
    origin: 'explicit',
    confidence: 0.9,
    source: { kind: 'user' },
    rationale: 'Health fact. This category is protected and access is restricted.',
    at: daysAgo(120),
  });

  engine.addMemory({
    content: 'The user probably uses Python for data work.',
    category: 'preference',
    subject: 'user.tool_preference',
    origin: 'inferred',
    confidence: 0.55,
    source: { kind: 'agent', agentId: 'agent.research', note: 'Inferred from a code snippet.' },
    rationale: 'Inference from an earlier session. Not a confirmed fact.',
    at: daysAgo(40),
  });

  engine.addMemory({
    content: 'I am in Bengaluru this week for a hackathon finale.',
    category: 'location',
    subject: 'user.temporary_location',
    origin: 'explicit',
    confidence: 0.8,
    source: { kind: 'user' },
    rationale: 'Temporary state. It expires automatically.',
    at: daysAgo(6),
    expiresAt: iso(-1 * DAY),
  });

  // A preference conflict that needs a human decision.
  engine.addMemory({
    content: 'From now on, give short answers.',
    category: 'preference',
    subject: 'user.answer_style',
    origin: 'explicit',
    confidence: 0.9,
    source: { kind: 'user', evidence: 'From now on, give short answers.' },
    rationale: 'Conflicting preference change detected. Waiting for confirmation.',
    at: daysAgo(2),
  });

  // Access log examples: an allowed read and a blocked one.
  engine.retrieve({ query: 'where do I live', agentId: 'agent.assistant', limit: 3 });
  engine.retrieve({ query: 'what medication do I take for my allergy', agentId: 'agent.assistant', limit: 3 });
  engine.retrieve({ query: 'what is my study plan', agentId: 'agent.study', limit: 3 });
  engine.retrieve({ query: 'which backend roles should I apply for', agentId: 'agent.career', limit: 3 });
  engine.retrieve({ query: 'what city is the user in', agentId: 'agent.research', limit: 3 });

  return engine;
}
