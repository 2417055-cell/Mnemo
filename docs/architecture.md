# Mnemo 2.0 — Architecture

```mermaid
flowchart TD
  UI[React dashboard<br/>9 sections + onboarding] --> API[Express API :8787]
  API --> AUTH[Accounts and workspaces<br/>scrypt + hashed session tokens]
  AUTH --> WSA[Private workspace A<br/>data/workspaces/ws_x.json]
  AUTH --> WSB[Private workspace B<br/>data/workspaces/ws_y.json]
  API --> DEMO[Shared demo workspace<br/>data/mnemo.json]
  WSA --> ORCH[Memory Orchestrator]
  WSB --> ORCH2[Memory Orchestrator]
  DEMO --> ORCH3[Memory Orchestrator]

  ORCH --> CHAT[Conversational runtime<br/>intent -> extract -> write -> read -> answer]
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
  STORE --> CHATH[Conversation log]
  STORE --> FILE[(JSON file per workspace)]

  API --> PSP[Memory Passport<br/>checksum + WebCrypto]
  API --> BRIDGE[Agent A -> Agent B demo]
  EVA --> LAB[Twelve scenarios<br/>measured metrics]
```

## Responsibilities

- **API** validates input, resolves one workspace per request and persists state.
- **Account service** hashes passwords with scrypt, stores only SHA-256 hashes of session tokens, and hands out one engine per account.
- **Orchestrator** is the only entry point for memory writes, reads and deletion.
- **Agents** are code paths in `shared/`, each with one job.
- **Storage abstraction** exposes the memory table plus every derived layer that deletion must clear.

## Trust boundaries

- The LLM key lives only in the server process environment.
- The browser never calls a model directly.
- A session token maps to exactly one account and one workspace. The client cannot choose a workspace id.
- Permission checks happen in the engine, before scoring.
- Passports are validated entry by entry before import.
- The demo workspace has no authentication on purpose. The UI labels it as shared.
