# Mnemo 2.0 — Data flow

## Agent turn (the main path)

```mermaid
sequenceDiagram
  participant U as User
  participant API as API
  participant A as Agent runtime
  participant G as Governance
  participant S as Store

  U->>API: chat("What should I study today?", agentId)
  API->>API: resolve workspace from session token
  API->>A: handleTurn
  A->>A: classify intent (remember / ask / correct / confirm / forget)
  A->>S: load conversation history
  alt durable statement
    A->>A: extract candidates (rules or model)
    A->>S: addMemory -> duplicate / supersede / pending review
  else question
    A->>S: candidate memories by token index
    A->>G: canAccess for each candidate
    G-->>A: allowed or reason
    A->>S: log allowed reads and blocked attempts
    A->>A: score relevance + subject + recency + confidence
    A->>U: answer from retrieved memories only, labelled deterministic or llm
  end
  A->>S: save conversation (user turn + agent turn + trace)
```

## Write path (with contradiction)

```mermaid
sequenceDiagram
  participant U as User
  participant API as API
  participant O as Orchestrator
  participant C as Conflict Agent
  participant S as Store

  U->>API: "From now on, give short answers."
  API->>O: addMemory(input)
  O->>O: validate + classify (preference, user.answer_style)
  O->>C: compare with live memories
  C-->>O: preference_change, protected category
  O->>S: store as pending_review
  O-->>U: confirmation required
  U->>API: confirm
  API->>O: confirmConflict(accept)
  O->>S: supersede old version, activate new
  O-->>U: applied, history kept
```

## Read path (with the context firewall)

```mermaid
sequenceDiagram
  participant A as Agent
  participant O as Orchestrator
  participant G as Governance
  participant R as Retrieval scorer
  participant S as Store

  A->>O: retrieve(query, agentId, at)
  O->>S: token candidates (content, subject aliases, tags)
  O->>O: drop invalid, expired and pending memories
  O->>G: canAccess(memory, agent)
  G-->>O: allowed or reason
  O->>S: log allowed reads and blocked attempts
  O->>R: score permitted memories
  R-->>O: ranked results with reasons
  O-->>A: results + blocked list + latency + tokens
```

Note: the cache is keyed by agent, query, category and the hour bucket. Deleting or updating a memory purges every cache entry that references it.

## Delete path (verified, eight layers)

```mermaid
flowchart LR
  D[forget(memoryId)] --> T[remove from memory table]
  T --> I[clear token index]
  I --> SM[clear summary store]
  SM --> CA[purge cached result sets]
  CA --> LO[redact audit query text]
  LO --> PR[drop open permission requests]
  PR --> CH[scrub chat quotes and conversation title]
  CH --> SC[scan 8 layers for residue]
  SC --> RC[receipt: hash + layer results, no content]
```

If any layer still reports a match, the receipt says `verifiedAbsent: false` and counts the residue. The UI shows that result as it is.

## Portability demo

```mermaid
sequenceDiagram
  participant A as Agent A workspace
  participant API as API
  participant P as Passport
  participant B as Agent B (new engine)

  A->>API: POST /portability/demo
  API->>P: buildPassport(selected active memories)
  P-->>API: package + checksum
  API->>P: importPassport(json) into Agent B
  P-->>API: import report (imported, skipped, merged)
  API->>B: retrieve(test query, owner)
  B-->>API: results with scores and reasons
  API-->>A: package summary + report + retrieved facts + latency
```
