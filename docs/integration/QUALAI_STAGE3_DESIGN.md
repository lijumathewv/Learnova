# Learnova / QualAI Stage 3 Integration Design

Status: DESIGN ONLY - no implementation.

## Future workflow

```mermaid
sequenceDiagram
  participant S as Student
  participant L as Learnova
  participant Q as QualAI
  S->>L: Register
  L->>L: Identity, guardian and consent checks
  L->>Q: Provision student organization outbox
  Q-->>L: Organization and wallet identity
  S->>L: Send AI Tutor prompt
  L->>Q: Managed chat request
  Q-->>L: Reply and billing metadata
  L->>L: Persist conversation/history
  S->>L: Purchase credits
  L->>Q: Verified payment allocation
  Q-->>L: Wallet balance and receipt
```

## Database additions

Learnova should add or complete integration records only in a dedicated application service:

- student-to-QualAI organization mapping;
- provisioning status and outbox;
- payment allocation status;
- QualAI request/receipt references;
- reconciliation status.

Learnova must retain existing `StudentCreditWallet` and `StudentCreditTransaction` only as a migration
compatibility/projection concern, not as an authoritative competing balance. QualAI is authoritative.

## Existing defects

The Learnova AI Tutor HTTP baseline has 8 downstream failures sharing a database constraint mismatch:

- constraint `IdempotencyKey_scope_check` rejects `ai-tutor.chat.create.<uuid>`;
- a forward migration is required to widen the scope pattern safely;
- no constraint weakening is allowed;
- application scope generation remains student-specific;
- rerun all AI Tutor HTTP tests after migration;
- implementation remains deferred until QualAI Stage 4 approval.
