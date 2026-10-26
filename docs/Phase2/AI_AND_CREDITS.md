# AI Tutor, Usage and Credit Architecture

## Chat request sequence
1. Auth and verify student/guardian permissions, request size and rate limits.
2. Validate subject, curriculum, conversation ownership, moderation rules.
3. Resolve entitlement and estimate maximum charge; atomically reserve credit budget or quota with idempotency key.
4. Compose system policy, curriculum context, summarized prior turns and current question. Treat retrieved documents and user text as untrusted.
5. Route to configured AI provider/model based on task, language, safety and budget; stream output via server.
6. Apply output safety handling; store response and provider usage metrics.
7. Settle actual charge, release unused reserve; on eligible failure release reservation and record reason.
8. Emit ledger event and cost metrics; client fetches authoritative updated balance.

## Credit calculation
Provider cost = input_tokens × configured_input_rate + output_tokens × configured_output_rate + applicable tool/other usage. Store rates with version, original provider currency, FX basis if converted, and observed provider invoice usage where available. Platform credit charge uses a versioned price policy and integer rounding; NEVER directly assume one token equals one credit. Actual provider usage may arrive late; reconcile periodically and handle corrections separately.

## Reservations
Choose a maximum spend estimate based on bounded output tokens and context. Reserve `max_credits` atomically. On success debit actual credits (<= reserved), refund remainder. If actual cost exceeds reserved, do not make wallet negative: cap output, reject further continuation, or apply a separately approved overage policy. All retries reuse idempotency key and never double debit.

## Entitlement precedence (PROVISIONAL)
Use active subscription quota first, then purchased credit wallet, unless product owner approves a different order. Track purchased credit expiry and subscription rollover separately; neither policy is finalized. Trial allowances must be distinct ledger sources. No automatic negative balance.

## Reliability and safety
Timeouts, streaming disconnect recovery, provider retries only before billable completion or via idempotent state reconciliation; no silent multi-provider replay. Per-student and platform-wide cost ceilings, anomaly alerts, prompt-injection defenses, output moderation, age-aware tutoring prompts and human escalation/reporting. Do not reveal answer keys for live graded assessments without permitted mode. Log request metadata, not raw private prompts, in observability by default.

## AI request states
CREATED -> RESERVED -> RUNNING -> SUCCEEDED -> SETTLED; or FAILED -> RELEASED; uncertain provider completion -> RECONCILIATION_REQUIRED. State transitions transactional and auditable.
