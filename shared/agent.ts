/**
 * Conversational agent runtime.
 *
 * This is the part that turns Mnemo from a memory dashboard into a memory
 * system an agent can use. One turn runs a fixed pipeline:
 *
 *   intent -> extraction -> governed write -> governed retrieval -> answer
 *
 * The default path is deterministic: extraction uses keyword rules, retrieval
 * uses the engine's lexical + temporal + permission pipeline, and the answer is
 * built from the memories that were actually retrieved. If a model is
 * configured (server-side key), the same turn can use model extraction and a
 * model-written answer; the reply then says `llm`. Nothing is faked.
 */

import type {
  ChatMemoryUse,
  ChatMessage,
  ChatSource,
  ChatTraceStep,
  Conversation,
  Memory,
  NewMemoryInput,
} from './types';
import type { MnemoEngine } from './engine';
import { extractDeterministic, isQuestion } from './classify';
import { adaptLearningRecall, formatLearningContext } from './learning';
import {
  composeDocumentExcerpts,
  formatDocumentContext,
  sourceLabel,
  wantsDocumentContext,
  sourceFor,
  sourcesFromChunks,
  verifyCitations,
  type DocumentChunk,
  type DocumentSearchResult,
} from './documents';
import { id, nowIso } from './utils';
import { detectStudyTask, studyFallbackNote } from './study';

export type ExtractorLabel = 'llm' | 'deterministic';

export interface TurnOptions {
  message: string;
  agentId?: string;
  conversationId?: string;
  /** Model extraction, when a key is configured. Falls back to rules on throw. */
  extractor?: (text: string) => Promise<NewMemoryInput[]>;
  extractorLabel?: ExtractorLabel;
  fallbackReason?: string | null;
  /**
   * Model answer composition. Receives only the memories retrieval allowed,
   * plus a factual learning summary when learning memories exist, plus the
   * recent turns of this conversation. An empty memory list is valid: the
   * model then answers a general question with no personal facts.
   */
  composer?: (
    question: string,
    memories: Memory[],
    learningContext?: string,
    history?: { role: 'user' | 'agent'; text: string }[],
    documentContext?: string,
  ) => Promise<string>;
  /**
   * Document retrieval for this workspace. Called only for a question, and the
   * result is filtered by the acting agent before any text is returned.
   */
  documents?: { search: (question: string) => DocumentSearchResult };
  at?: string;
}

export interface TurnResult {
  conversation: Conversation;
  userMessage: ChatMessage;
  assistantMessage: ChatMessage;
  extractor: ExtractorLabel;
  fallbackReason: string | null;
}

const REMEMBER_INTENT = /^(please\s+)?(remember|note|keep in mind|save|store)\b|\b(don'?t forget|do not forget)\b/i;
const FORGET_INTENT = /^(please\s+)?(forget|delete|remove|erase)\b/i;
const CONFIRM_INTENT = /^(confirm|accept|approve|reject|deny|discard)\b/i;
const HELP_INTENT = /^(help|hi|hello|hey|what can you do)\b/i;
/** A study task written as an instruction, not a question: "Summarise this PDF". */
const STUDY_REQUEST = /^(please\s+)?(summari[sz]e|summary|explain|describe|generate|create|make|write|give|list|compare|contrast|define|show|teach|solve|prepare|draft|outline)\b/i;

const MAX_MESSAGE = 4000;

export function validateMessage(message: unknown): string {
  if (typeof message !== 'string') return 'Message must be a string.';
  const trimmed = message.trim();
  if (trimmed.length < 2) return 'Message must be at least 2 characters.';
  if (trimmed.length > MAX_MESSAGE) return `Message must be at most ${MAX_MESSAGE} characters.`;
  return '';
}

function toInputs(text: string): NewMemoryInput[] {
  return extractDeterministic(text).map((candidate) => ({
    content: candidate.content,
    category: candidate.category,
    subject: candidate.subject,
    tags: candidate.tags,
    origin: candidate.origin,
    confidence: candidate.confidence,
    source: candidate.source,
    rationale: candidate.rationale,
  }));
}

function getConversation(engine: MnemoEngine, conversationId: string | undefined, agentId: string, at: string, firstMessage: string): Conversation {
  if (conversationId) {
    const existing = engine.store.conversation(conversationId);
    if (existing) return existing;
  }
  const conversation: Conversation = {
    id: id('conv'),
    agentId,
    title: firstMessage.slice(0, 56) + (firstMessage.length > 56 ? '…' : ''),
    createdAt: at,
    updatedAt: at,
    messages: [],
  };
  engine.store.saveConversation(conversation);
  return conversation;
}

function trace(phase: ChatTraceStep['phase'], label: string, detail: string, ok = true): ChatTraceStep {
  return { phase, label, detail, ok };
}

/** Strip the command word so "forget where I live" searches for "where I live". */
function forgetQuery(message: string): string {
  return message
    .replace(FORGET_INTENT, '')
    .replace(/\b(that|about|the memory|my memory|memory|please)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function handleTurn(engine: MnemoEngine, opts: TurnOptions): Promise<TurnResult> {
  const at = opts.at ?? nowIso();
  const agentId = opts.agentId ?? 'owner';
  engine.authenticate(agentId);

  const text = opts.message.trim();
  const conversation = getConversation(engine, opts.conversationId, agentId, at, text);
  const userMessage: ChatMessage = {
    id: id('msg'),
    conversationId: conversation.id,
    role: 'user',
    text,
    at,
    agentId,
  };
  conversation.messages.push(userMessage);

  const steps: ChatTraceStep[] = [];
  let mode: ExtractorLabel = opts.extractorLabel ?? 'deterministic';
  let fallbackReason = opts.fallbackReason ?? null;
  let replyText = '';
  const usedMemories: ChatMemoryUse[] = [];
  const blocked: { memoryId: string; reason: string }[] = [];
  const pendingMemoryIds: string[] = [];
  const sources: ChatSource[] = [];
  let documentChunks: DocumentChunk[] = [];
  let receiptId: string | undefined;

  const rememberCue = REMEMBER_INTENT.test(text);
  // A question can start with a phrase ("In this PDF, what does slide 2 say?") or
  // be written as an instruction ("Summarise this document."). Both ask for an answer.
  const question =
    isQuestion(text) ||
    STUDY_REQUEST.test(text) ||
    (wantsDocumentContext(text) && /\b(what|how|why|which|who|whom|whose|when|where)\b/i.test(text));
  const studyTask = detectStudyTask(text);

  if (CONFIRM_INTENT.test(text)) {
    // ---- confirmation of a pending contradiction -------------------------
    const accept = !/^(reject|deny|discard)/i.test(text);
    const explicitId = text.match(/mem_[a-z0-9]+/i)?.[0];
    const candidate = explicitId
      ? engine.state.memories.find((m) => m.id === explicitId)
      : [...engine.state.memories].reverse().find((m) => m.status === 'pending_review');
    if (!candidate) {
      replyText = 'There is no memory waiting for your confirmation right now.';
      steps.push(trace('conflict', 'No open conflict', 'No pending memory was found.', false));
    } else if (candidate.status !== 'pending_review') {
      replyText = `Memory ${candidate.id} is not waiting for confirmation.`;
      steps.push(trace('conflict', 'Nothing to confirm', `Status is ${candidate.status}.`, false));
    } else {
      const outcome = engine.confirmConflict(candidate.id, accept, agentId);
      steps.push(
        trace(
          'conflict',
          accept ? 'Change confirmed' : 'Change rejected',
          `${candidate.id}: ${outcome.message}`,
        ),
      );
      replyText = accept
        ? `Confirmed. ${outcome.message} The earlier version stays in the timeline with a closed validity window.`
        : `Rejected. ${outcome.message}`;
    }
  } else if (FORGET_INTENT.test(text) && !question) {
    // ---- governed deletion ------------------------------------------------
    const query = forgetQuery(text) || text;
    const direct = text.match(/mem_[a-z0-9]+/i)?.[0];
    const response = direct ? null : engine.retrieve({ query, agentId: 'owner', limit: 5, at });
    const matches = response?.results ?? [];
    steps.push(
      trace(
        'forget',
        'Deletion request',
        `Search terms: ${query.split(/\s+/).filter(Boolean).length}. Candidate memories matched: ${matches.length}.`,
        true,
      ),
    );

    const target = direct ? engine.store.get(direct) : matches[0]?.memory;
    const ambiguous = !direct && matches.length > 1 && matches[0].score - matches[1].score < 0.06;

    if (!target) {
      replyText = direct
        ? `I could not find memory ${direct}. It may already be deleted.`
        : `I could not find a stored memory that matches "${query}". Tell me the topic again, or pick the memory in the Memory Vault.`;
      steps.push(trace('forget', 'Nothing deleted', 'No matching memory, so nothing was removed.', false));
    } else if (ambiguous) {
      replyText =
        `I found more than one memory about that. Which one should I delete?\n` +
        matches
          .slice(0, 3)
          .map((r) => `• ${r.memory.content} (${r.memory.id})`)
          .join('\n') +
        `\nReply with: forget <memory id>.`;
      steps.push(trace('forget', 'Ambiguous request', 'Top two matches were too close to choose safely.', false));
    } else {
      const receipt = engine.forget(target.id, { reason: `Chat deletion request: ${query}`, actorId: agentId });
      receiptId = receipt.id;
      const absent = receipt.verifiedAbsent;
      steps.push(
        trace(
          'forget',
          'Deletion verified',
          `Checked ${receipt.layersChecked.length} layers. Residue: ${receipt.leakageCount}. Verified absent: ${absent}.`,
          absent,
        ),
      );
      for (const layer of receipt.layersChecked) {
        steps.push(trace('forget', `Layer ${layer.layer}`, layer.present ? `PRESENT (${layer.matches})` : 'empty', !layer.present));
      }
      replyText =
        `Deleted that ${target.category} memory. I do not repeat its text in this chat.\n` +
        `I checked ${receipt.layersChecked.length} storage layers ` +
        `(${receipt.layersChecked.map((l) => l.layer.replace(/_/g, ' ')).join(', ')}). ` +
        (absent
          ? `No copy remains. Receipt ${receipt.id} keeps a content hash, not the text.`
          : `Residue was found in ${receipt.leakageCount} place(s). Receipt ${receipt.id} records it.`);
    }
  } else {
    // ---- extraction -------------------------------------------------------
    let candidates: NewMemoryInput[] = [];
    const extractor = opts.extractor;
    if (extractor) {
      try {
        candidates = await extractor(text);
        mode = 'llm';
        steps.push(trace('extract', 'Model extraction', `${candidates.length} candidate memory(ies).`));
      } catch (error) {
        fallbackReason = (error as Error).message;
        mode = 'deterministic';
        candidates = toInputs(text);
        steps.push(
          trace('extract', 'Deterministic extraction', `The model call failed, so keyword rules ran. ${fallbackReason}`, false),
        );
      }
    } else {
      candidates = toInputs(text);
      steps.push(
        trace(
          'extract',
          'Deterministic extraction',
          `${candidates.length} candidate memory(ies) from keyword rules.`,
        ),
      );
    }

    const shouldRemember = candidates.length > 0 && (!question || rememberCue);

    if (shouldRemember) {
      const result = engine.ingest(text, candidates, agentId);
      for (const outcome of result.outcomes) {
        steps.push(
          trace('store', `Write: ${outcome.status.replace('_', ' ')}`, outcome.message, outcome.status !== 'refused'),
        );
        const memory = outcome.memory;
        if (!memory) continue;
        if (outcome.status === 'pending_confirmation') {
          pendingMemoryIds.push(memory.id);
          steps.push(
            trace('conflict', 'Confirmation required', outcome.conflict?.reason ?? outcome.message, false),
          );
        }
        if (memory.status === 'active') {
          usedMemories.push({
            memoryId: memory.id,
            content: memory.content,
            category: memory.category,
            origin: memory.origin,
            confidence: memory.confidence,
            score: 1,
            reasons: ['stored in this turn'],
          });
        }
      }

      const created = result.outcomes.filter((o) => o.status === 'created');
      const updated = result.outcomes.filter((o) => o.status === 'superseded');
      const duplicates = result.outcomes.filter((o) => o.status === 'duplicate');
      const pending = result.outcomes.filter((o) => o.status === 'pending_confirmation');

      const lines: string[] = [];
      if (created.length > 0) {
        lines.push(
          `I'll remember ${created.length === 1 ? 'that' : 'these'}: ` +
            created.map((o) => `"${o.memory?.content ?? ''}"`).join(' '),
        );
      }
      if (updated.length > 0) {
        lines.push(
          `Updated an earlier memory with: ` +
            updated.map((o) => `"${o.memory?.content ?? ''}"`).join(' ') +
            ` The old version stays in the timeline as history, with a closed validity window.`,
        );
      }
      if (duplicates.length > 0) {
        lines.push(
          `I already had this stored: ${duplicates.map((o) => `"${o.memory?.content ?? ''}"`).join(' ')} I confirmed it instead of duplicating it.`,
        );
      }
      if (pending.length > 0) {
        for (const outcome of pending) {
          lines.push(
            `This looks like a ${outcome.conflict?.type.replace('_', ' ')} of something you told me earlier (${outcome.conflict?.reason}). ` +
              `I stored it as a proposal and left the old memory active. Reply "confirm" or "reject" to decide.`,
          );
        }
      }
      if (lines.length === 0) lines.push(result.refusal ?? 'Nothing durable was stored.');
      replyText = lines.join('\n\n');
    } else if (question) {
      // ---- governed retrieval ---------------------------------------------
      const response = engine.retrieve({ query: text, agentId, limit: 5, at });
      steps.push(
        trace(
          'retrieve',
          'Memory retrieval',
          `${response.results.length} allowed, ${response.blocked.length} blocked, ${response.candidateCount} candidates, ${response.latencyMs} ms.`,
        ),
      );
      for (const result of response.results) {
        steps.push(
          trace('retrieve', 'Match', `${result.memory.content} — ${result.reasons.join('; ')}`, true),
        );
        usedMemories.push({
          memoryId: result.memory.id,
          content: result.memory.content,
          category: result.memory.category,
          origin: result.memory.origin,
          confidence: result.memory.confidence,
          score: result.score,
          reasons: result.reasons,
        });
      }
      for (const block of response.blocked) {
        blocked.push(block);
        steps.push(trace('permission', 'Blocked', block.reason, false));
      }

      // Learning Memory Mode: derive the profile from the same permitted
      // memories. The Context Firewall and the temporal state already applied.
      const learning = engine.learningProfile(agentId, at);
      const learningContext = learning.hasData ? formatLearningContext(learning) : '';
      if (learning.hasData) {
        steps.push(
          trace(
            'answer',
            'Learning context',
            `${learning.goals.length} goal(s), ${learning.preferences.length} preference(s), ${learning.strengths.length} strength(s), ` +
              `${learning.topics.length} topic(s): ${learning.completed.length} completed, ${learning.struggling.length} struggling, ${learning.pending.length} pending.` +
              (learning.blockedCount > 0 ? ` ${learning.blockedCount} learning memory(ies) blocked.` : ''),
          ),
        );
      } else if (learning.blockedCount > 0) {
        steps.push(
          trace(
            'permission',
            'Learning context blocked',
            `${learning.blockedCount} learning memory(ies) are not readable by ${agentId}.`,
            false,
          ),
        );
      }
      const recall = (memories: Memory[]) =>
        learning.hasData
          ? adaptLearningRecall(text, memories, learning, response.blocked.length, composeRecall)
          : composeRecall(text, memories, response.blocked.length);

      // ---- document retrieval (same workspace, permission checked first) ----
      const documentResult = opts.documents?.search(text) ?? null;
      let documentContext = '';
      if (documentResult?.blockedReason) {
        steps.push(trace('permission', 'Document access blocked', documentResult.blockedReason, false));
      } else if (documentResult && documentResult.chunks.length > 0) {
        documentChunks = documentResult.chunks;
        const documentCount = new Set(documentChunks.map((chunk) => chunk.docId)).size;
        steps.push(
          trace(
            'retrieve',
            'Document retrieval',
            `${documentChunks.length} section(s) from ${documentCount} uploaded document(s), ${documentChunks.reduce(
              (sum, chunk) => sum + chunk.text.length,
              0,
            )} characters.`,
          ),
        );
        for (const chunk of documentChunks.slice(0, 4)) {
          steps.push(
            trace(
              'retrieve',
              'Document section',
              `${sourceLabel(sourceFor(chunk))}${chunk.heading ? ` — ${chunk.heading}` : ''}`,
            ),
          );
        }
        documentContext = formatDocumentContext(documentChunks);
        if (studyTask !== 'general') {
          steps.push(
            trace(
              'answer',
              `Study task: ${studyTask.replace(/-/g, ' ')}`,
              'The answer follows the shape this task needs, and every document fact keeps its page or slide.',
            ),
          );
        }
        steps.push(
          trace(
            'answer',
            'Memory and documents kept separate',
            `${documentChunks.length} document section(s) are answer context only. No document text was written to personal memory.`,
          ),
        );
      } else if (documentResult && documentResult.available > 0 && documentResult.documentIntent) {
        documentContext =
          'The workspace has uploaded documents, but no section matched this question. Tell the student that the uploaded documents do not contain an answer to this question. Do not invent document content.';
        steps.push(
          trace(
            'retrieve',
            'No document section matched',
            'The question refers to the uploaded documents, but no section matched its terms.',
            false,
          ),
        );
      }

      // The model may answer with or without memories. It must not answer when
      // the firewall blocked every related memory: that would hide the block.
      const mayCompose = response.results.length > 0 || response.blocked.length === 0;
      const history = conversation.messages
        .slice(-7, -1)
        .map((m) => ({ role: m.role, text: m.text }));

      if (mayCompose && opts.composer) {
        try {
          replyText = await opts.composer(
            text,
            response.results.map((r) => r.memory),
            learningContext || undefined,
            history,
            documentContext || undefined,
          );
          mode = 'llm';
          steps.push(
            trace(
              'answer',
              'Model answer',
              [
                response.results.length > 0
                  ? 'Answer written by the model from the allowed memories only.'
                  : 'No stored memory was used, so no personal fact was supplied.',
                documentChunks.length > 0 ? `${documentChunks.length} retrieved document section(s) were supplied.` : '',
              ]
                .filter(Boolean)
                .join(' '),
            ),
          );
          if (documentChunks.length > 0) {
            const check = verifyCitations(replyText, documentChunks);
            replyText = check.text;
            if (check.rejected.length > 0) {
              steps.push(
                trace(
                  'answer',
                  'Unverified document references removed',
                  `${check.rejected.length} reference(s) did not match a retrieved page or slide, so they were removed.`,
                  false,
                ),
              );
            } else if (check.cited.length > 0) {
              steps.push(
                trace(
                  'answer',
                  'Document references checked',
                  `${check.cited.length} citation(s) match a retrieved page or slide.`,
                ),
              );
            }
            sources.push(...sourcesFromChunks(documentChunks));
            if (sources.length > 0) {
              replyText = `${replyText}\n\nDocument sections retrieved for this answer:\n${sources
                .map((source) => `• ${sourceLabel(source)}`)
                .join('\n')}`;
            }
          }
        } catch (error) {
          fallbackReason = (error as Error).message;
          mode = 'deterministic';
          if (documentChunks.length > 0) {
            replyText = `${composeDocumentExcerpts(text, documentChunks)}\n\n${studyFallbackNote(studyTask)}\n\nReason: ${fallbackReason}`;
            sources.push(...sourcesFromChunks(documentChunks));
          } else if (response.results.length > 0) {
            replyText = recall(response.results.map((r) => r.memory));
          } else if (learning.hasData) {
            replyText = adaptLearningRecall(
              text,
              [],
              learning,
              response.blocked.length,
              () => 'I could not reach the model, and no stored memory answers the concept itself.',
            );
          } else {
            replyText =
              `I could not reach the model, and I have no stored memory that answers that yet.\n` +
              `Reason: ${fallbackReason}\n` +
              `Set the model key on the server for general answers, or tell me the fact with "remember that …".`;
          }
          steps.push(
            trace('answer', 'Deterministic answer', `The model answer failed, so a local answer was used. ${fallbackReason}`, false),
          );
        }
      } else if (response.blocked.length > 0) {
        // A blocked read is reported even when a learning profile or a document
        // exists: the firewall must never be hidden behind another answer.
        replyText =
          `I have related memories, but the Context Firewall blocked all ${response.blocked.length} of them for ${agentId}.\n` +
          `Reason: ${response.blocked[0].reason}\n` +
          `You can grant access in Agent Permissions, or ask with the owner identity.`;
        steps.push(trace('answer', 'Blocked answer', 'No permitted memory, so no content was returned.', false));
      } else if (documentChunks.length > 0) {
        replyText = composeDocumentExcerpts(text, documentChunks);
        const note = studyFallbackNote(studyTask);
        if (note) replyText = `${replyText}\n\n${note}`;
        sources.push(...sourcesFromChunks(documentChunks));
        steps.push(
          trace(
            'answer',
            'Document excerpts',
            'No model call. The reply quotes retrieved document sections and gives their page or slide.',
          ),
        );
      } else if (response.results.length > 0) {
        replyText = recall(response.results.map((r) => r.memory));
        steps.push(trace('answer', 'Deterministic answer', 'Answer built from retrieved memories. No model call.'));
      } else if (learning.hasData) {
        replyText = adaptLearningRecall(
          text,
          [],
          learning,
          response.blocked.length,
          () => 'No stored memory answers the concept itself, so I will not invent an explanation.',
        );
        steps.push(
          trace(
            'answer',
            'Learning-only answer',
            'No topical memory matched, so the reply uses the learning profile only.',
          ),
        );
      } else {
        replyText =
          `I have no stored memory that answers that yet. Tell me the fact with "remember that …" and I will keep it for the next session.`;
        steps.push(trace('answer', 'No memory', 'Retrieval returned nothing for this query.', false));
      }
    } else if (HELP_INTENT.test(text)) {
      replyText =
        'I am the Mnemo agent. I keep durable facts across sessions.\n' +
        '• "Remember that I am preparing for GATE 2028." stores a fact.\n' +
        '• "What should I study today?" retrieves only the memories this agent may read.\n' +
        '• "Actually, I moved to Mumbai." updates a fact and keeps the old version.\n' +
        '• "Forget my old office address." deletes it and verifies every storage layer.';
      steps.push(trace('answer', 'Help', 'Explained the supported memory commands.'));
    } else {
      replyText =
        'I did not find a durable fact in that message, so I stored nothing. ' +
        'Say "remember that …" when you want me to keep something.';
      steps.push(trace('extract', 'No durable fact', 'No candidate passed the extraction rules.', false));
    }
  }

  const assistantMessage: ChatMessage = {
    id: id('msg'),
    conversationId: conversation.id,
    role: 'agent',
    text: replyText,
    at: nowIso(),
    agentId,
    mode,
    trace: steps,
    usedMemories,
    blocked,
    pendingMemoryIds,
    receiptId,
    sources,
  };
  conversation.messages.push(assistantMessage);
  conversation.updatedAt = assistantMessage.at;
  engine.store.saveConversation(conversation);

  return {
    conversation,
    userMessage,
    assistantMessage,
    extractor: mode,
    fallbackReason,
  };
}

/** Template answer for retrieval. Always quotes only permitted memories. */
export function composeRecall(query: string, memories: Memory[], blockedCount: number): string {
  const lines = memories.map((memory) => {
    const tag = memory.origin === 'explicit' ? 'you told me' : 'I inferred';
    return `• ${memory.content} (${tag}, confidence ${memory.confidence.toFixed(2)})`;
  });
  const parts = [
    `Here is what I remember that relates to "${query}":`,
    lines.join('\n'),
    'I used only these stored facts. I did not invent an answer.',
  ];
  if (blockedCount > 0) {
    parts.push(
      `${blockedCount} related memory(ies) were blocked by the Context Firewall for this agent.`,
    );
  }
  return parts.join('\n');
}
