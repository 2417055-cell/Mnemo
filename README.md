# Mnemo 2.0 — The Self-Governing Memory Agent

A long-term memory layer that an AI agent can actually use. Mnemo decides what to keep, when to update, who may read it, and when to forget it.

Mnemo stores facts with provenance, confidence and time windows. It detects contradictions before they overwrite anything, blocks agents that should not see a memory, deletes data across every derived store, and moves memory between isolated agent instances in a portable, optionally encrypted passport.

This is a working prototype, not a mock. Every number in the Memory Intelligence Lab comes from executing the engine.

---

## 1. Project overview

Mnemo separates memory from the model. A memory outlives a chat session, a model version or a vendor. The system is organised around a **Memory Orchestrator** with seven functional agents plus a conversational runtime:

| Agent | Responsibility | Where the logic lives |
| --- | --- | --- |
| Memory Acquisition | Turn text into candidate memories, from the user or a model | `shared/classify.ts`, `shared/llm.ts`, `engine.ingest` |
| Memory Classification | Assign category, subject key, tags, origin, confidence | `shared/classify.ts` |
| Memory Retrieval | Hybrid scoring with validity and permission filters | `shared/retrieval.ts`, `engine.retrieve` |
| Memory Conflict Resolution | Detect duplicates, corrections, preference changes, temporary exceptions | `shared/contradiction.ts`, `engine.addMemory`, `engine.confirmConflict` |
| Memory Governance | Context firewall, grants, approvals, access log | `engine.canAccess`, `engine.setAgentPermissions`, `engine.requestPermission` |
| Memory Forgetting | Expiry detection, redundancy, verified deletion and receipts | `engine.lifecyclePreview`, `engine.forget`, `engine.verifyDeletion` |
| Memory Evaluation | Runs the lab scenarios and measures the metrics | `shared/lab.ts` |
| Conversational runtime | One chat turn: intent → extraction → governed write → governed read → answer | `shared/agent.ts`, `server/index.ts` |

Each agent is executable code. None is a UI label.

---

## 2. Alignment with PS08 (LearningPanda National AI Agent Hackathon)

PS08 asks for **persistent and portable long-term memory for AI agents** with user control over remembering, updating, retrieving and forgetting.

| PS08 requirement | Mnemo 2.0 implementation |
| --- | --- |
| Persistent memory across sessions | Per-workspace JSON store behind a small storage interface; survives restart |
| An agent that uses the memory | Agent Chat stores facts from natural language, retrieves before answering, shows its memory activity |
| Portable memory | Versioned, checksummed Memory Passport, one-click Agent A → Agent B demo |
| User control over remembering | Explicit vs inferred origin, confidence, approve/reject on conflicts, per-item edit and delete |
| Updating without losing history | Version chain with effective-from / effective-until windows |
| Retrieval by agents | Four specialist agents plus owner, all passing the context firewall |
| Forgetting that actually forgets | Eight-layer deletion verification and content-free receipts |
| Privacy and isolation | Per-account workspaces, scrypt passwords, hashed session tokens, category firewall, audit log |
| Measurable evidence | Twelve executed lab scenarios, an extraction measurement and two baseline comparisons |

---

## 3. Problem statement

Agents forget between sessions, or they remember everything and drown in stale text. Storing a transcript is not memory:

- Old facts return as if they were current.
- A correction becomes a duplicate, not an update.
- Any agent can read anything, including health or private notes.
- "Delete" removes one row and leaves the same text in indexes, caches and summaries.
- Memory cannot move to another tool or model.

## 4. Proposed solution

A governed memory layer with five guarantees:

1. **Every memory has a time window.** The current version answers questions; the old version stays as history.
2. **Every memory has a provenance record.** Direct user statements are marked explicit. Model guesses are marked inferred and never silently promoted.
3. **Conflicts are decisions, not overwrites.** Protected categories (identity, preference, health) need confirmation.
4. **Access is filtered before scoring.** A blocked memory is never ranked, never returned, and the attempt is logged.
5. **Deletion is verified.** The engine scans eight storage layers and reports residue honestly.

---

## 5. Architecture

```mermaid
flowchart TD
  UI[React dashboard<br/>9 sections] --> API[Express API]
  API --> AUTH[Accounts and workspaces<br/>scrypt + hashed tokens]
  AUTH --> WS1[Private workspace A]
  AUTH --> WS2[Private workspace B]
  API --> DEMO[Shared demo workspace]
  WS1 --> ORCH[Memory Orchestrator]

  ORCH --> CHAT[Conversational runtime]
  ORCH --> ACQ[Acquisition Agent]
  ORCH --> CLS[Classification Agent]
  ORCH --> RET[Retrieval Agent]
  ORCH --> CFT[Conflict Resolution Agent]
  ORCH --> GOV[Governance Agent]
  ORCH --> FRG[Forgetting Agent]
  ORCH --> EVA[Evaluation Agent]

  CHAT --> ACQ
  CHAT --> CFT
  CHAT --> RET
  CHAT --> GOV

  ACQ --> LLM{LLM_API_KEY set?}
  LLM -- yes --> ADP[LLM adapter<br/>server-side key]
  LLM -- no --> DET[Deterministic extractor]

  ORCH --> STORE[(Storage abstraction)]
  STORE --> TABLE[Memory table]
  STORE --> INDEX[Token index]
  STORE --> SUM[Summary store]
  STORE --> CACHE[Retrieval cache]
  STORE --> LOG[Access log]
  STORE --> CHATH[Chat history]
  STORE --> FILE[(JSON database per workspace)]

  API --> PSP[Memory Passport<br/>checksum + WebCrypto]
  EVA --> LAB[Synthetic scenarios<br/>measured metrics]
```

### Data flow

```mermaid
sequenceDiagram
  participant U as User
  participant API as API
  participant O as Orchestrator
  participant C as Conflict Agent
  participant S as Store

  U->>API: "From now on, give short answers."
  API->>O: addMemory(input)
  O->>O: classify (preference, user.answer_style)
  O->>C: compare with live memories
  C-->>O: preference_change, protected category
  O->>S: store as pending_review
  O-->>U: confirmation required
  U->>API: confirm
  API->>O: confirmConflict(accept)
  O->>S: supersede old version, activate new
  O-->>U: applied, history kept

  U->>API: chat("What should I study today?")
  API->>O: handleTurn
  O->>S: retrieve, filter validity + permission
  O->>S: append access log
  O-->>U: answer + memory activity + blocked list
```

---

## 6. Modules

### Module A — Temporal memory intelligence
Every memory has `createdAt`, `updatedAt`, `effectiveFrom`, `effectiveUntil`, `expiresAt`, and a version array. `resolveVersion` answers with the version valid at a given time. A past `at` on retrieval returns the historical version. Superseded memories stay retrievable **as history**, never as current facts.

### Module B — Confidence and provenance engine
Each memory carries an ID, content, category, source (kind, agent, evidence), confidence, timestamps, status, and an explicit/inferred classification. The UI shows the rationale per version. An inference that the user later confirms is promoted in a new version, with the promotion recorded.

### Module C — Contradiction detective
`analyzeChange` compares an incoming fact with the standing memory on the same subject and classifies it as duplicate, correction, preference change, temporary exception or refinement. It computes token similarity, extracts cues ("from now on", "for now", "actually") and decides whether a human must confirm. Protected categories and inference-over-explicit cases always require confirmation. Rejection removes the proposal and keeps the current fact.

### Module D — Context firewall and agent permissions
Four specialist agents: Personal Assistant, Study, Career and General Research. Rules combine category grants, category denies, an "explicit statements only" switch, and per-memory access lists. Every allowed read and every blocked attempt is written to the access log with a reason. A permission change requires an explicit approval flag; the UI approval is recorded as a decision.

### Module E — Intelligent forgetting engine
The lifecycle preview lists expired, expiring, stale and redundant memories. Deletion removes the record, token index entries, summaries, cached result sets, audit query text, open permission requests and quotes inside the chat history. The receipt stores a content hash, the category, a subject hash, the reason and the result of a scan across eight layers: memory table, search index, summary store, retrieval cache, access log, permission requests, conversation log and the serialized state. Re-verification can run again at any time.

### Module F — Portable memory passport
A package is `kind: mnemo.memory.passport`, `schemaVersion: 3`, and contains memories, version history, provenance, relationships, permission metadata, agents and a checksum. Export accepts a memory selection. Import is a two-step process: `preview` validates entries, finds duplicates by content and conflicts by subject, and reports what will happen; `import` applies a policy (`newer_wins`, `keep_existing`, `skip_conflicts`) and never overwrites a protected memory silently. Encryption is AES-256-GCM with PBKDF2-SHA256 (210,000 iterations) through WebCrypto. The Passport section runs a real **Agent A → Agent B** demo: export from this workspace, validate, import into a brand-new engine, then retrieve as Agent B.

### Module G — Memory intelligence lab
Twelve scenarios run against a fresh in-memory engine: accurate retrieval, long-term retention, temporal update, contradiction detection, duplicate detection, selective forgetting, privacy access control, cross-agent permissions, portability, retrieval after many interactions, extraction accuracy and a full agent turn. Metrics come from those runs:

- retrieval precision, recall and precision@5
- memory update accuracy and contradiction resolution accuracy
- deletion leakage rate and unauthorized retrieval rate
- extraction precision, recall and accuracy against hand-labelled messages
- portability success rate, average agent-turn latency, average retrieval latency (in-process)
- storage and token efficiency (estimated at ~4 characters per token)

**Baseline comparisons:** one controlled experiment compares expiry-enforced retrieval with a store-everything baseline on outdated-answer rate. A second compares the governed retrieval pipeline with naive keyword search on top-1 accuracy and restricted-category leaks. Both conclusions are written from the measured result, not assumed.

### Module H — Conversational agent (`shared/agent.ts`)
One turn runs a fixed pipeline:

1. **Intent**: remember, ask, correct, confirm or forget.
2. **Extraction**: keyword rules by default; a server-side model when `LLM_API_KEY` is set.
3. **Governed write**: duplicates merge, protected changes become a proposal that waits for the user, temporary statements expire.
4. **Governed read**: the query goes through `engine.retrieve`, so expiry, validity and permissions apply.
5. **Answer**: built only from retrieved memories, with reasons. The reply is labelled `deterministic` or `llm`.

Commands work in natural language: "Remember that …", "Actually, I moved to …", "confirm", "reject", "Forget …", "What do you know about …". Every reply exposes a memory-activity panel showing extraction, write decisions, retrieval reasons and blocked reads.

### Module I — Learning Memory Mode (`shared/learning.ts`)
A focused use of the same engine, not a second store. Learning facts are normal memories:

| Learning fact | Subject | Tags |
| --- | --- | --- |
| Goal or exam target | `user.exam_preparation` | `exam` |
| Explanation style | `user.answer_style` | `communication` |
| Strength | `user.strength` | `learning`, `strength` |
| Topic progress | `learning.topic.<slug>` | `learning`, `completed` / `struggling` / `pending` |

`engine.learningProfile(agentId)` builds the profile on demand from active, valid and permitted memories only, so the Context Firewall still applies; blocked learning memories are counted, never shown. The latest active memory per topic wins, and the normal contradiction rules keep the earlier version as history, so "I am struggling with backpropagation" → "I now understand backpropagation" is a supersede with a closed validity window.

The deterministic answer adapts from memory (goal, preference, strengths, difficult and completed topics) and says it cannot write a concept explanation without a model key. It never invents one. When a model is configured, the profile is added to the prompt as learning context. The **Agent Chat** side panel shows a read-only learning profile. Learning memories travel in the Memory Passport like any other memory.

### Module J — Student dashboard (`src/App.tsx`, `src/sections/*`)
The learning workspace has nine sections: Dashboard, AI Chat, My Files, Study Space, Practice & Quiz, My Notes, My Progress, Learning Memory and Settings.

- **Study Space** runs eight study tools (summary, simple and detailed explanation, exam questions, revision notes, practical examples, comparison, terminology) through the existing chat pipeline, using only the selected documents.
- **Practice & Quiz** calls `POST /api/practice/generate`. The model must name the excerpt it used (`S1`, `S2` …), and the server maps that to the real page or slide. Questions without a valid source are dropped. In local mode a deterministic builder makes cloze MCQs and viva prompts from the same excerpts. MCQ mode scores the set, shows the correct answer and explanation, and allows a retry.
- **My Notes** stores notes per workspace in `data/notes/` (`server/note-store.ts`). Notes are not memories. Any AI answer can be saved to notes.
- **My Files** reuses the existing private document store. Search, type filter, upload and delete call the same routes as before.
- **My Progress** and the Dashboard are built only from stored learning memories. There are no invented percentages or streaks.
- **Learning Memory** shows goals, preferences, strengths and topic progress, with correct and forget actions. Its tabs host the existing Timeline, Memory Quality, Permissions, Deletions, Passport and Lab tools.
- The visual theme is a soft purple and warm cream palette defined in `src/styles.css`.

---

## 7. Technology stack

| Layer | Choice | Why |
| --- | --- | --- |
| UI | React 18 + TypeScript + Vite | Fast, typed, no heavy UI framework |
| API | Express 4 | Small surface, easy to read |
| Domain logic | TypeScript in `shared/` | Same code in server, tests and lab |
| Storage | JSON file per workspace behind `MnemoStore` | Honest persistence with a replaceable interface |
| Retrieval | IDF-weighted hybrid scoring + subject aliases | Deterministic, explainable, no external service |
| Crypto | scrypt passwords, SHA-256 token hashes; WebCrypto AES-256-GCM + PBKDF2 for passports | Works in Node and the browser |
| LLM | OpenAI-compatible adapter, server-side only | Provider independent, optional |
| Tests | Vitest | Unit tests for memory, agent, accounts, conflict, permission, deletion, passport, lab and learning mode |

---

## 8. Installation

```bash
npm install
npm run dev:all      # API on :8787 and UI on :3000
```

Production build:

```bash
npm run build
npm start            # serves dist and the API on :8787
```

Tests:

```bash
npm test             # 139 tests across 14 suites
```

Node 20 or newer is required (WebCrypto and `AbortSignal.timeout`).

## 9. Environment configuration

Copy `.env.example` to `.env`.

| Variable | Purpose |
| --- | --- |
| `PORT` | API port, default 8787 |
| `GEMINI_API_KEY` | Optional. Enables live Gemini answers and extraction. Sent only from the server, never to the browser. |
| `GEMINI_MODEL` | Gemini model, default `gemini-3.5-flash`; falls back to `gemini-3.8-flash`, `gemini-3.5-flash-lite`, then `gemini-2.5-flash` if unavailable or overloaded |
| `GEMINI_BASE_URL` | Gemini API base, default `https://generativelanguage.googleapis.com/v1beta` |
| `LLM_API_KEY` | Optional fallback: any OpenAI-compatible endpoint. Used only when `GEMINI_API_KEY` is empty. |
| `LLM_BASE_URL` | OpenAI-compatible base URL |
| `LLM_MODEL` | Model name, default `gpt-4o-mini` |
| `LLM_TIMEOUT_MS` | Timeout per model attempt, default 25000 |
| `LLM_RETRIES` | Extra attempts for a timeout, `429` or `5xx`, default 1 |
| `MNEMO_DATA_FILE` | Demo workspace database, default `data/mnemo.json` |
| `MNEMO_ACCOUNTS_FILE` | Account and session file, default `data/accounts.json` |
| `MNEMO_WORKSPACE_DIR` | Private memory files, default `data/workspaces/` |
| `MNEMO_DOCS_DIR` | Private parsed documents, default `data/documents/` |

### Verifying the live model path

With `GEMINI_API_KEY` set, Mnemo calls Gemini from the API server only. To check the ten chat flows end to end against a running server:

```bash
node scripts/verify-live.mjs gemini main
node scripts/verify-live.mjs gemini persist <email-from-the-first-run>
```

Without a key, `node scripts/standin-gemini.mjs` serves a local stand-in endpoint. Point `GEMINI_BASE_URL` at it to test the transport, retry, timeout and error paths. The stand-in is not Gemini, and replies from it say so.

Mnemo uses **Gemini** when `GEMINI_API_KEY` is set: the model writes chat answers from the memories retrieval allowed, and it extracts new memories. Without a key, Mnemo runs in **deterministic mode**, and the UI says so in the sidebar, on the chat panel and on every answer and extraction. Retrieved memories are always scored by the local deterministic engine; no model call is made during retrieval.

A model call never touches the memory database. It reads the permitted memories and returns text. Every write, update, confirmation and deletion still goes through the governed engine.

---

## 10. API documentation

All routes are under `/api`. Send `Authorization: Bearer <token>` for a private workspace; without it the shared demo workspace is used. Errors return `400` with `{ error, issues }`, `401`/`409` for account problems, `429` for rate limits and `500` otherwise.

### Accounts and workspaces

| Method | Path | Description |
| --- | --- | --- |
| POST | `/auth/register` | `{ email, password, firstName }` → token + private workspace |
| POST | `/auth/login` | `{ email, password }` → token |
| POST | `/auth/logout` | End the current session |
| GET | `/auth/me` | Current account or demo principal |
| PATCH | `/auth/profile` | `{ firstName }` → save a first name for an older account |

### Memory and agent

| Method | Path | Description |
| --- | --- | --- |
| GET | `/health` | Server time, extraction mode, account count |
| GET | `/state` | Full snapshot: state, stats, lifecycle, LLM status, principal |
| POST | `/chat` | `{ message, agentId?, conversationId?, useLlm? }` → turn result + memory activity |
| GET | `/conversations` | Saved conversations in this workspace |
| GET | `/conversations/:id` | One conversation with all messages |
| DELETE | `/conversations/:id` | Remove a conversation |
| POST | `/memories` | Add a memory (goes through conflict detection) |
| PATCH | `/memories/:id` | Edit a memory; creates a new version |
| POST | `/memories/:id/confirm` | Accept or reject a pending conflict (`{ accept }`) |
| POST | `/memories/:id/verify` | Mark the memory verified |
| POST | `/memories/:id/forget` | Delete and verify (`{ reason }`) |
| POST | `/receipts/:id/verify` | Re-run deletion verification |
| POST | `/retrieve` | `{ query, agentId, limit?, at?, category? }` |
| POST | `/ingest` | Extract candidates from text and store them (`{ text, useLlm }`) |
| POST | `/agents/:id/permissions` | Update permissions (`{ permissions, approved: true }`) |
| POST | `/permission-requests` | Create a request (`{ agentId, category, reason }`) |
| POST | `/permission-requests/:id/decide` | Approve or reject (`{ approve }`) |
| GET | `/lifecycle` | Expired, expiring, stale, redundant, historical |
| POST | `/passport/export` | `{ memoryIds?, passphrase?, includeAgents?, includeHistory? }` |
| POST | `/passport/preview` | `{ package, passphrase? }`, read-only |
| POST | `/passport/import` | `{ package, passphrase?, policy? }` |
| POST | `/portability/demo` | Export → import into a new Agent B instance → retrieve |
| POST | `/lab/run` | Execute the lab and return measured metrics |
| POST | `/demo/reset` | Restore the demo data, or clear a signed-in workspace |

Examples:

```bash
curl -X POST localhost:8787/api/retrieve \
  -H 'content-type: application/json' \
  -d '{"query":"where do I live","agentId":"agent.assistant"}'

curl -X POST localhost:8787/api/chat \
  -H 'content-type: application/json' \
  -d '{"message":"Remember that I am preparing for GATE 2028.","agentId":"owner"}'
```

---

## 11. Security and privacy

Implemented and covered by tests:

- **Per-user isolation.** Each account has its own workspace id and JSON file. A token resolves to one account and one engine; there is no route that accepts a workspace id from the client.
- **Password handling.** Passwords are hashed with scrypt and a 16-byte salt. Plaintext passwords are never stored or logged.
- **Session handling.** Session tokens are 32 random bytes; only their SHA-256 hash is stored on disk. Sessions expire after 30 days. Logout deletes the session.
- **Login limits.** Registration and failed sign-in attempts are rate limited per IP and email in memory.
- **Input validation.** Memory content, dates, confidence, categories, agent ids, permission patches, chat messages, passport packages and query length are all validated. JSON bodies are limited to 1 MB.
- **Secret exposure.** The LLM key is read only in the server process. The browser bundle contains no key and no model call.
- **Passport safety.** Imports validate kind, schema version, checksum and every entry before writing. Unknown ids are remapped. Protected conflicts still require confirmation.
- **Deletion correctness.** A receipt is only `verifiedAbsent` when every scanned layer is empty. Chat quotes are scrubbed. The receipt keeps hashes, not content.

Limitations, stated honestly:

- The demo workspace is **shared** and open, so a judge can try the product without an account. Do not put private data in it. The UI warns about this.
- Accounts live in a JSON file. There is no email verification, password reset or OAuth.
- Tokens are held in `localStorage`, which is readable by script on the same origin. A production build should move to httpOnly cookies with CSRF protection.
- There is no TLS termination in the app. Use a reverse proxy in production.
- File permissions are set to `0600` where the filesystem supports it.

---

## 12. Evaluation methodology

- Scenarios are synthetic, small and repeatable. Each one builds a fresh engine, so results do not leak between cases.
- Expected outcomes are assertions in the scenario body, not stored numbers.
- Precision is `relevant returned / returned`. Recall is `scenarios answered correctly / retrieval scenarios`. Precision@5 uses the top five returns.
- Extraction precision, recall and accuracy use six labelled statements and two messages that must store nothing.
- Deletion leakage is computed from the actual layer scan of the deletion receipt.
- The unauthorized retrieval rate is the count of blocked memories that still appeared in results, divided by blocked attempts.
- Latency is measured in-process with `performance.now()`; it does not include network time.
- Token counts are estimates at about four characters per token.
- Baseline arms use identical corpora and identical scoring where the hypothesis requires it. The keyword baseline deliberately omits expiry and permissions, which is what a store-everything memory layer does.
- All three experiments print their own conclusion from the measured data, including a negative result.

Reproduce with `npm test` (asserts each scenario passes and metrics stay in valid ranges) or the **Memory Intelligence Lab** section.

---

## 13. Demonstration script (2–3 minutes)

1. **Open Agent Chat.** Say: "Remember that I am preparing for GATE 2028." Show "I'll remember that…" and open **Memory activity**: extraction, write, provenance.
2. Say: "I prefer explanations with Python examples." Then ask: "What should I study today?" Show that the answer is built from retrieved memories, with reasons, and labelled deterministic.
3. Say: "Actually, I'm preparing for GATE 2029." Open **Memory Intelligence** and confirm the change. Show the old version in **Temporal Timeline**.
3b. **Learning Memory Mode.** Say: "I am comfortable with Python." then "I am struggling with backpropagation." The **Learning profile** panel lists one strength and one difficult topic. Ask: "Explain backpropagation." The answer uses the stored goal and preference and says it cannot write the concept without a model key. Then say: "I now understand backpropagation." The topic moves to *Completed*; the earlier statement stays in the timeline.
4. Open **Learning Memory → Privacy** and show that the Context Firewall blocks agents that are not allowed a category. In chat you always act as the workspace owner.
5. Say: "Forget my old office address." Open **Forgetting Centre** and show the receipt: eight layers checked, hash only, no content.
6. Open **Memory Passport** and run **Agent A → Agent B**. Show the package checksum, the import report and the fact Agent B retrieved.
7. Open **Memory Intelligence Lab**, run it, and read the pass rate, extraction accuracy, baseline comparison and forgetting experiment.
8. Refresh the page. The conversation and memories are still there. Sign in with an account to show a separate private workspace.

---

## 14. Known limitations

- Storage is JSON per workspace. One writer process is assumed; there is no cross-process locking. The interface (`MnemoStore`) is the upgrade point for SQLite, Postgres or a vector database.
- Retrieval is lexical (IDF-weighted) with subject, recency, confidence and provenance signals plus a small hand-written alias table. There are no embeddings, so paraphrase recall is limited.
- The deterministic extractor uses keyword rules. It can miss facts or over-extract; every result is labelled deterministic.
- The LLM path has been run against live Gemini. A key is still required for model-written answers; without it, answers are deterministic and say so.
- Document retrieval is lexical. It does not use embeddings, so a paraphrase with no shared words can miss the right section.
- Scanned PDFs need OCR. Mnemo rejects them with a clear message instead of pretending to read them.
- DOCX files do not store page numbers, so their references name the document and section. Legacy binary .ppt files do not keep reliable slide boundaries, so their references name the document only.
- The upload limit is 15 MB per file, 20 documents per workspace, 400 PDF pages and 300 slides. There is no background job: a large upload is parsed during the request.
- Token counts are estimates, not tokenizer output.
- Deletion verification covers the layers inside Mnemo. It cannot verify external backups, browser caches or screenshots.
- Contradiction cues are English-only.
- Permission enforcement is in the engine, not in a separate service. Any code that reads the store directly bypasses the log, so all reads must go through `engine.retrieve`.
- The demo workspace is shared and unauthenticated by design.
- Latency numbers are in-process and will be small.
- The lab's scenario count is small. Treat the numbers as a regression harness and a demonstration, not a benchmark.

## 15. Future scope

- Embedding-based hybrid retrieval with a local model, keeping the deterministic scorer as fallback.
- SQLite + vector index storage adapter with transactions.
- httpOnly cookie sessions, CSRF tokens, email verification and password reset.
- Signed passports and key rotation; selective disclosure of memory fields.
- Delegated agents with expiring grants and per-memory consent screens.
- Conflict resolution policy editor per category.
- Integration of LongMemEval and MemoryAgentBench style task suites with an importable test format.
- Server-sent events so the dashboard reflects background expiry sweeps.

---

## 16. Project layout

```
shared/     schema, classification, contradiction, temporal, retrieval, engine,
            forgetting, passport, lab, agent runtime, LLM adapter
server/     Express API, JSON persistence, accounts and workspaces
src/        React dashboard (9 sections, onboarding, chat)
tests/      Vitest suites (memory, agent, accounts, contradiction, permissions,
            forgetting, passport, lab)
docs/       architecture and data-flow diagrams
```

Architecture and data-flow diagrams are in `docs/architecture.md` and `docs/data-flow.md`, kept in sync with the Mermaid blocks above.

---

## 17. Document intelligence (Phase 2)

Mnemo can read a student's own study material and answer from it without mixing it into personal memory.

### Supported formats

| Format | Extracted structure | Reference |
| --- | --- | --- |
| PDF | Text, paragraphs, headings, metadata, real page numbers | `[Doc: notes.pdf, p. 3]` |
| PPTX | Slide text, titles, slide numbers, core metadata | `[Doc: lecture.pptx, slide 2]` |
| PPT (legacy binary) | Text atoms; slide boundaries are not reliable | `[Doc: old.ppt]`, no slide number claimed |
| DOCX | Paragraphs, heading styles, core metadata | `[Doc: notes.docx]` plus the section heading |

File type comes from the bytes, not the name: `%PDF-` for PDF, ZIP with `word/document.xml` for DOCX, ZIP with `ppt/presentation.xml` for PPTX, and an OLE container with a PowerPoint stream for PPT. A mismatch is rejected with a message that says what to do.

### Processing and storage

1. `POST /api/documents` accepts one file in a `multipart/form-data` field named `file`. It requires a signed-in account. The shared demo cannot upload.
2. Multer holds the file in memory with a 15 MB limit. Nothing is written before validation.
3. `server/document-parse.ts` parses the file into sections. Each section keeps its page, slide, heading and text.
4. `server/document-store.ts` writes one JSON record per document under `data/documents/<workspaceId>/` with directory mode `0700` and file mode `0600`. The client name is never used as a path.
5. The record is loaded only through the caller's workspace. Another account gets an empty list, a 404 on delete, and no context in chat.
6. Removing a document deletes its record and its retrieval index (the index is derived from the record), then removes earlier chat answers that cited it.

### Asking questions

`shared/documents.ts` chunks each section (about 1,200 characters with overlap) and ranks chunks with IDF-weighted lexical matching. At most six chunks, three per document and 9,000 characters go to Gemini for one answer. A question that names a document searches that document only. A summarise or revision-notes request uses the leading sections of the named document.

In the chat, the student can also pick the documents in scope with “Ask about”. The optional `documentIds` field on `POST /api/chat` filters retrieval to those documents, after the agent permission check and inside the caller's workspace. A selected document that is gone returns no chunks; it never falls back to another document.

When the model answers, it must cite the exact page or slide, label document content separately from general knowledge, and say clearly when the excerpts do not contain the answer. After the answer returns, every inline reference is checked against the retrieved pages and slides. A made-up page is replaced with `[unverified reference removed]`, and the trace reports it. The source list under an answer comes from the retrieved sections, not from the model's claims.

Document text is never passed to `engine.ingest` and never becomes a memory. The extraction step sees only the student's message. When a document question is answered, the trace says the two stores are separate. Uploading a document creates no memory.

### Live verification

With the server running and `GEMINI_API_KEY` set:

```bash
API_URL=http://127.0.0.1:8791 node scripts/verify-documents.mjs main
# Against a server started with a deliberately bad key:
API_URL=http://127.0.0.1:8792 node scripts/verify-documents.mjs failure
```

The main phase uploads PDF, PPTX, DOCX and a 5,074-word DOCX, rejects false and corrupt files, asks real Gemini questions, checks page and slide sources, checks multi-document retrieval, memory separation, account isolation and deletion. The failure phase checks that a real Gemini key rejection produces a deterministic excerpt with a real page, not an invented answer. Fixtures are built by `node scripts/make-fixtures.mjs`.

### Limits

- 15 MB per upload, 20 documents per workspace, 400 PDF pages, 300 slides, 2,000,000 extracted characters.
- No OCR. A scanned PDF is rejected.
- No embeddings. Retrieval is lexical, so wording matters.
- Document reads are allowed for the owner, the Study Agent and the Research Agent. The Assistant and Career agents are refused, and the trace shows why.
- Answer text is a paraphrase and can contain a short quote. Deleting the source document removes the answers that cited it, not only the file.

---

## 18. Study chat (Phase 3)

Agent Chat now works as a study assistant, not only a memory demo.

### Study tasks

`shared/study.ts` maps the student's message to one task and gives the model the answer shape it needs:

| Task | Answer shape |
| --- | --- |
| Summary | One-line topic, 5 to 8 ordered bullets, a citation per point |
| Simple explanation | Short sentences, each term defined once, one everyday example |
| Detailed explanation | Headings: what it is, how it works, step by step, worked example, common mistakes |
| Exam questions | Numbered questions, model answers, likely marks |
| MCQs | Four options, `Answer:`, `Why:` and a page or slide for each question |
| Viva | Spoken-style questions, an answer and a follow-up |
| Revision notes | Topic groups, one-line bullets, a “Remember this” list |
| Practical examples | Definition plus one everyday and one exam-style example per concept |

The eight tasks also appear as one-click study actions above the chat input. They are enabled when the workspace has at least one document.

### Chat interface

- The composer holds the file input: attach PDF, PPT, PPTX or DOCX, or drag a file onto the chat.
- “Ask about” shows every uploaded document. Click one or more to keep the answer inside them; “All documents” clears the scope.
- Each source badge under an answer gives the real file name and page or slide. Inline citations are checked by the server as before.
- A typing indicator names the document scope while the answer is built.
- Errors are rewritten as sentences a student can act on: server down, model limit, rejected key, timeout, file too large.
- History opens the previous conversations in the chat header; the side panel keeps the full list. Every chat can be reopened or deleted.
- The layout is one column on laptops below 1080 px and on phones; the study actions scroll sideways on small screens.

### Personalisation

On a document or study question, the answer prompt receives the learning profile that the agent is allowed to read: academic goal, preferred explanation style, completed topics and difficult topics. The prompt connects the answer to the goal in one line, follows the preferred style, treats completed topics as revision, and adds an extra example and a check question for a difficult topic. It may not claim progress that the profile does not show. The profile is still derived from governed memories, so the Context Firewall and deletion rules apply unchanged.
