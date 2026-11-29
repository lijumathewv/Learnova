# AI Tutor Chat API

Status: IMPLEMENTED (2026-10-31) — student credit billing disabled.
Phase: 4.3
Database: `AiTutorConversation`, `AiTutorMessage`, `AiTutorUsage`, `GuardianConsentRecord`
Related: `docs/Phase4/AI_TUTOR_DATABASE_DESIGN.md`, `docs/Phase4/RBAC_AUTHORIZATION.md`

## 1. Scope

This document describes the first student-facing AI Tutor endpoint:

| Method | Path | Route id | Roles | Permission |
| --- | --- | --- | --- | --- |
| POST | `/api/v1/ai-tutor/chat` | `ai-tutor.chat.create` | `STUDENT` | `student:ai:use` |

It sends one student message and returns one tutor answer, persisting both
messages and one usage row.

Not in scope: credit pricing, wallet reservation, charging, refunds,
reconciliation, teacher verification, moderation, streaming, conversation list
or conversation read/delete endpoints.

## 2. Request pipeline

```
AccessTokenGuard      live session (cookie or bearer) -> 401
AccountEligibilityGuard ACTIVE + verified email       -> 403
RolesGuard            STUDENT, read from the database -> 403
PermissionsGuard      student:ai:use                  -> 403
AiTutorChatService    body, profile, consent, ownership, idempotency
```

The controller is `AiTutorChatController` (`apps/api/src/ai/ai-tutor-chat.controller.ts`),
registered by `AiModule`. The route id is declared in `AUTHORIZATION_ROUTES`
(`packages/contracts/src/authorization.ts`) with `idempotency: "REQUIRED"`, so the
registry-coverage tests assert that the route is mounted behind the guard
pipeline, requires a session, and refuses a roleless account.

## 3. Request contract

```jsonc
{
  "conversationId": "3f6c0b1e-2a4d-4c8b-9a11-6d0f7c2e9b31", // optional UUID
  "message": "Explain why 3/4 is bigger than 2/3"              // required
}
```

- `message` is trimmed; it must be 1..8000 characters
  (`AI_TUTOR_MAX_MESSAGE_CHARS`) and may be lower at runtime.
- `conversationId` is optional. Omit it to start a new conversation.
- Any other field is rejected: `studentProfileId`, `role`, `credits`,
  `userId`, `status` and similar names must never be accepted from a body.
- The header `Idempotency-Key` is required (16-128 characters, letters, digits,
  `.`, `_`, `:` or `-`).

## 4. Response contract

```jsonc
{
  "conversationId": "…",
  "messageId": "…",              // id of the stored ASSISTANT message
  "reply": "…",
  "usage": { "promptTokens": 11, "completionTokens": 5, "totalTokens": 16 },
  "credits": null                // null while billing is disabled
}
```

- `usage` is `null` when the gateway reports no token counts.
- `credits` is always `null`: this endpoint never reads or writes a wallet.
- The handler answers `200`, not the POST default `201`, so a replay is
  indistinguishable from the first success.
- No conversation owner id, profile id, model name, provider payload or cost is
  returned.

## 5. Ownership

`AiTutorChatService` resolves the caller's own `StudentProfile` through
`ResourceAuthorizationService.requireStudentProfile` — the row is found by the
session's `userId`, never by an id in the body. A supplied `conversationId` is
then matched with `findFirst({ where: { id, studentProfileId } })`.

A conversation that belongs to another student and a conversation that does not
exist produce the same answer: `404 NOT_FOUND`, with no ownership detail. The
gateway is not called and nothing is written.

## 6. Guardian consent

AI tutoring requires an active, verified guardian link that carries
`AI_TUTORING` consent:

```ts
prisma.guardianConsentRecord.findFirst({
  where: {
    studentProfileId,
    purpose: "AI_TUTORING",
    status: "GRANTED",
    revokedAt: null,
    relationship: {
      status: "ACTIVE",
      verificationStatus: "VERIFIED",
      verifiedAt: { not: null },
      revokedAt: null,
    },
  },
});
```

Missing consent produces `403 FORBIDDEN` **before** an idempotency key is
reserved or the model is called, so an unconsented request costs nothing and
touches nothing. The check mirrors the `isActiveGuardianRelationship` predicate
in `@learnpassport/contracts`.

## 7. Persistence

One Prisma transaction writes, in this order:

1. `AiTutorConversation` — created when the request starts a new conversation, or
   bumped (`updatedAt`) when an existing one is reused, so the
   `(studentProfileId, updatedAt)` index orders conversations by real activity;
2. `AiTutorMessage` `USER` — the student's message;
3. `AiTutorMessage` `ASSISTANT` — the reply, whose id becomes `messageId`;
4. `AiTutorUsage` — `status: COMPLETED`, model, token counts, `creditsCharged: 0`;
5. the `IdempotencyKey` row, through `completeInTransaction`.

The gateway call happens **before** the transaction. A provider failure
therefore leaves no half-written conversation, and a transaction failure stores
no response for a call that produced nothing.

No wallet row (`StudentCreditWallet`) and no `StudentCreditTransaction` is
created, updated or read.

## 8. Idempotency

The ledger is `RegistrationIdempotencyService` (`IdempotencyKey` table), reused
as a route-agnostic mechanism.

- Scope: `ai-tutor.chat.create.<userId>` — the user id is part of the scope, so
  two students who pick the same client key can never replay each other's
  answer. The scope stays inside the 100-character database bound.
- Fingerprint: the scope plus `{ message, conversationId }` (no secret, no
  session data).
- `REPLAY` → the stored body is returned unchanged, with no model call.
- `REUSED` → `409 IDEMPOTENCY_KEY_REUSED` (same key, different payload).
- `IN_PROGRESS` → `409 IDEMPOTENCY_KEY_IN_PROGRESS`.
- Any failure after `RESERVED` releases the reservation, so a retried send with
  the same key starts real work instead of waiting for the lock to expire.

## 9. Limits

| Setting | Default | Range | Meaning |
| --- | --- | --- | --- |
| `AI_TUTOR_MAX_MESSAGE_CHARS` | 4000 | 1..8000 | One student message |
| `AI_TUTOR_MAX_OUTPUT_TOKENS` | 1024 | 1..8192 | `max_tokens` for the reply |
| `AI_TUTOR_CONTEXT_MESSAGES` | 20 | 0..100 | Prior messages sent as context |

Values are read once at start-up by `resolveAiTutorConfig` with the same
"reject, never clamp" rule used elsewhere in the API. History is bounded in SQL
(`orderBy createdAt desc`, `take`), then reversed into chronological order, so a
long conversation cannot grow the prompt without limit.

## 10. Error mapping

| Condition | Status | Code |
| --- | --- | --- |
| Invalid body / key / oversize message | 400 | `VALIDATION_FAILED` |
| No session | 401 | `SESSION_INVALID` |
| Ineligible account, missing consent, other role or permission | 403 | `FORBIDDEN` (or the specific account-state code) |
| Conversation not owned or not found | 404 | `NOT_FOUND` |
| Key reused / still running | 409 | `IDEMPOTENCY_CONFLICT` (+ `Retry-After: 1` while in progress) |
| Gateway or provider failure | 503 | `SERVICE_UNAVAILABLE` + `Retry-After: 5` |

Provider messages, model names, upstream URLs and partial prompts are never
returned to the client; `callGateway` drops the cause.

## 11. Tests

- `packages/contracts/tests/ai-tutor.test.mjs` — parser and serializer: trimmed
  message, UUID conversation id, non-object body, empty/oversize message,
  unknown fields, multi-field error reporting, `credits: null`, null usage.
- `apps/api/tests/ai-tutor-chat.test.mjs` — application service with replaced
  Prisma/gateway/ledger: new conversation and usage row with `creditsCharged: 0`,
  owned conversation with bounded ordered history, not-owned conversation → 404
  with no gateway call, missing consent → 403 before reservation, replay,
  `REUSED` → 409, gateway failure → 503 and reservation release, invalid
  conversation id and malformed key, runtime message limit.
- Registry coverage (database-backed suites) exercises the new route through
  `AUTHORIZATION_ROUTES`: roleless → 403, no session → 401.

Run:

```powershell
pnpm --filter @learnpassport/contracts build
pnpm --filter @learnpassport/contracts test
pnpm --filter @learnpassport/api typecheck
pnpm --filter @learnpassport/api test
```

## 12. Known gaps (explicitly not implemented)

- **Student credit billing** — pricing, reservation, charging, refunds and
  reconciliation remain unsettled; `credits` stays `null` and
  `creditsCharged` stays `0`.
- **Per-student rate limiting** — no AI-specific throttle exists yet; only input,
  output and context bounds apply. Cost control depends on those bounds plus the
  required idempotency key.
- **Moderation / prompt-injection filtering** — the system prompt asks the tutor
  not to request personal contact details, but no automated content policy runs.
- **Conversation management** — listing, renaming, archiving and deleting
  conversations are not exposed.
- **Retention** — message and usage retention periods are not defined.
