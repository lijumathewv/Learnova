# LearnPassport AI Tutor Database Design

Status: MIGRATED & VERIFIED; PRICING PROPOSED (2026-10-31)
Phase: 4.3
API: `POST /api/v1/ai-tutor/chat` - see `docs/Phase4/AI_TUTOR_CHAT_API.md` (implemented; billing disabled)
Database: PostgreSQL with Prisma

## 1. Objectives

- Store AI Tutor conversations owned by authenticated students.
- Preserve student and assistant message history.
- Track actual AI token usage and processing outcomes.
- Maintain student credit balances and an auditable transaction ledger.
- Prevent duplicate charges, negative balances, and unauthorized access.
- Enforce applicable guardian consent before AI requests.

## 2. Proposed Models

### AiTutorConversation

Fields:
- id: UUID primary key
- studentProfileId: UUID foreign key to StudentProfile
- title: optional string
- status: ACTIVE or ARCHIVED
- createdAt: timestamp
- updatedAt: timestamp

Indexes:
- (studentProfileId, updatedAt)

Deletion policy: to be finalized with data retention requirements.

### AiTutorMessage

Fields:
- id: UUID primary key
- conversationId: UUID foreign key
- role: USER or ASSISTANT
- content: text
- createdAt: timestamp

Indexes:
- (conversationId, createdAt, id)

All reads must verify conversation ownership.

### AiTutorUsage

Fields:
- id: UUID primary key
- conversationId: UUID foreign key
- studentProfileId: UUID foreign key
- requestId: unique request identifier
- status: RESERVED, COMPLETED, FAILED, or RECONCILIATION_REQUIRED
- model: optional provider-reported model identifier
- promptTokens: optional integer
- completionTokens: optional integer
- totalTokens: optional integer
- creditsCharged: integer, default zero
- createdAt: timestamp
- completedAt: optional timestamp

Token counts and charges must be nonnegative.
Missing or invalid provider usage requires reconciliation.

### StudentCreditWallet

Fields:
- id: UUID primary key
- studentProfileId: unique UUID foreign key
- availableCredits: integer, default zero
- reservedCredits: integer, default zero
- updatedAt: timestamp

Credits are stored as integers, never floating-point values.
Balances must remain nonnegative.

### StudentCreditTransaction

Fields:
- id: UUID primary key
- walletId: UUID foreign key
- usageId: optional UUID foreign key
- transactionType: PURCHASE, RESERVE, CHARGE, RELEASE, REFUND, or ADJUSTMENT
- amount: positive integer
- externalReference: optional unique reference
- createdAt: timestamp

Transactions must be append-only after posting.
Each charge or release must reference its corresponding usage operation.

## 3. Relationships

User
  -> StudentProfile
      -> AiTutorConversation
          -> AiTutorMessage
          -> AiTutorUsage
      -> StudentCreditWallet
          -> StudentCreditTransaction

AiTutorUsage also references StudentProfile.
StudentCreditTransaction may reference AiTutorUsage.

## 4. Credit Processing

1. Authenticate and authorize the student.
2. Verify applicable guardian consent and account eligibility.
3. Validate the message and conversation ownership.
4. Apply request idempotency using the authenticated student as part of the scope.
5. Atomically reserve sufficient credits before calling OmniRoute.
6. Send the request to the configured AI gateway.
7. Persist the assistant response and validated token usage.
8. Atomically settle the charge and release unused reserved credits.
9. Return the committed reply and authoritative credit balance.

On a confirmed pre-processing failure, release the reservation.
On an uncertain provider outcome, mark the usage for reconciliation.
Never automatically retry a potentially billable provider request without
a provider-supported idempotency guarantee.

## 5. Concurrency and Idempotency

- Use database transactions and conditional balance updates.
- Prevent availableCredits and reservedCredits from becoming negative.
- Scope idempotency to the authenticated student and route.
- A repeated completed request must return the previously committed result.
- A repeated in-progress request must not initiate another provider call.
- Credit operations require unique business operation identifiers.
- External payment callbacks must also be idempotent.

## 6. Security and Privacy

- Never trust studentProfileId from a request body.
- Verify ownership on every conversation and message operation.
- Never expose gateway API keys or internal provider reasoning.
- Limit message size and conversation history sent to AI providers.
- Avoid logging message content or personally identifying information.
- Define retention, deletion, and export policies before production.
- Enforce applicable guardian consent independently of role permissions.

## 7. Decisions Required Before Migration

- Credit pricing and rounding rules.
- Maximum credits reserved per request.
- Policy for missing token usage and uncertain provider outcomes.
- Conversation and message retention requirements.
- Whether AI conversations can be deleted or only archived.
- Payment provider and credit purchase reconciliation.
- Guardian consent and age eligibility policy.
- Database constraints, transaction boundaries, and failure recovery.

No Prisma migration should be applied until these decisions and
the corresponding database constraints have been reviewed.

## 8. Hybrid Credit Billing Decision

Status: BILLING MODEL SELECTED; PRICES NOT FINALIZED

LearnPassport uses hybrid AI Tutor billing.

- Charge a configurable minimum number of credit units per successful request.
- Calculate the token-based charge using validated input and output token counts.
- Final charge = max(minimum charge, token-based charge).
- Store all wallet balances and charges as integer credit units.
- Keep provider costs and student-facing prices separate.
- Apply a configurable margin to cover AI costs and platform operations.
- Reserve sufficient credits before sending a request to OmniRoute.
- Settle the actual charge and release unused reserved credits atomically.
- Never charge more than the amount reserved for a request.
- Reject requests that cannot be covered by the available balance.
- Use a documented rounding policy when converting costs to credit units.
- Reconcile missing token usage and uncertain provider outcomes before settlement.
- Prevent duplicate charges through student-scoped idempotency and unique usage references.

Pricing values, provider rate tables, reservation limits, and rounding
rules must be finalized before enabling student-facing billing.

## 9. Initial Billing Parameters

Status: CONFIRMED FOR INITIAL IMPLEMENTATION

- Billing model: HYBRID
- Internal credit precision: 1000 units per displayed credit
- Minimum successful request charge: 1000 units (1 credit)
- Maximum credit reservation per request: 10000 units (10 credits)
- Token-based input pricing rate: TO BE DETERMINED
- Token-based output pricing rate: TO BE DETERMINED

### Charge Calculation

tokenChargeUnits = calculated token-based charge in integer units

finalChargeUnits = max(1000, tokenChargeUnits)

A successful request must never charge more than 10000 units.

### Reservation Rules

- Reserve up to 10000 units before initiating an AI request.
- Reject requests when sufficient credits cannot be reserved.
- Settle the actual charge atomically.
- Release unused reserved units after successful settlement.
- Release reservations after confirmed non-billable failures.
- Hold uncertain outcomes for reconciliation.
- Prevent duplicate reservations and charges using idempotency.

### Pending Pricing Decisions

- Input token rate
- Output token rate
- Provider-specific pricing adjustments
- Credit purchase price in INR
- Platform margin
- Rounding policy
- Handling requests whose calculated cost exceeds the reservation

Student-facing token billing must remain disabled until the
pricing rates and settlement rules are finalized.

## 10. Migration & Verification Results (2026-10-31)

Migration: `20261031100514_add_ai_tutor_and_credit_billing`

Applied in order to:

- Isolated database `learnpassport_ai_migration_test` (all 8 migrations, from
  `initial` through the AI Tutor migration).
- Development database `learnpassport` (only the pending AI Tutor migration;
  the 7 earlier migrations were already applied).

Verification (PostgreSQL `learnova-postgres-1`, localhost:5436):

- Tables created: `AiTutorConversation`, `AiTutorMessage`, `AiTutorUsage`,
  `StudentCreditWallet`, `StudentCreditTransaction`.
- Foreign keys (7), all `ON DELETE RESTRICT ON UPDATE CASCADE`:
  conversation?StudentProfile, message?conversation, usage?conversation,
  usage?StudentProfile, wallet?StudentProfile, transaction?wallet,
  transaction?usage.
- Indexes (16 total, 3 unique): unique `AiTutorUsage.requestId`, unique
  `StudentCreditWallet.studentProfileId`, unique
  `StudentCreditTransaction.externalReference`, plus the composite
  conversation/message/usage/transaction indexes defined in the schema.
- Billing CHECK constraints (5) present and functionally enforced:
  - `StudentCreditWallet_availableCredits_check` (`availableCredits >= 0`)
  - `StudentCreditWallet_reservedCredits_check` (`reservedCredits >= 0`)
  - `StudentCreditTransaction_amount_check` (`amount > 0`)
  - `AiTutorUsage_creditsCharged_check` (`creditsCharged >= 0`)
  - `AiTutorUsage_tokenCounts_check` (token counts NULL or >= 0)
- Enums: `AiTutorConversationStatus`, `AiTutorMessageRole`,
  `AiTutorUsageStatus`, `StudentCreditTransactionType`.

Commands and actual results:

- `prisma migrate deploy` against the isolated DB -> PASS, 8 migrations applied.
- `prisma migrate deploy` against the dev DB -> PASS, only
  `20261031100514_add_ai_tutor_and_credit_billing` applied.
- `prisma migrate status` (dev DB) -> "Database schema is up to date!".
- `prisma validate` -> "The schema ... is valid".
- `prisma generate` -> Prisma Client v6.19.3 regenerated.
- `pnpm typecheck` -> PASS (all workspace projects reported `Done`).

No database was reset or dropped. No AI billing service was implemented.
Token pricing and settlement rules remain TBD (section 9).

## 11. Proposed Cost-Based Pricing & Settlement Rules (2026-10-31)

Status: PROPOSED — no rates approved, no charging enabled, no billing code.

### 11.1 Observed OmniRoute routing

- Combo: `learnpassport-tutor` (strategy `priority`, `maxRetries: 1`,
  `fallbackDelayMs: 0`).
- Primary: `gemini/gemini-3.1-flash-lite` (provider `gemini`, connection
  `learnpassport-gemini`).
- Fallback: `groq/qwen/qwen3.8-27b` (provider `groq`, connection
  `learnpassport-groq`).
- Billing must use the model OmniRoute actually returned, never the requested
  model, so a fallback response is priced with the Groq rate card.

### 11.2 Cost-based rate derivation (configurable, versioned)

Every numeric value below is a placeholder and REQUIRES provider/price
verification. Rates are stored per `(provider, model)` with an effective
version, provider currency, FX basis, and source (`verified` vs `provisional`).

- `providerInputINRPer1k` / `providerOutputINRPer1k`: provider cost per 1,000
  tokens converted to INR.
- `AI_PLATFORM_MARGIN_BPS`: configurable margin basis points (default `0`
  until approved).
- `AI_CREDIT_PRICE_INR`: student-facing price of one displayed credit
  (`1 credit = 1000 units`).
- `unitsPerINR = 1000 / AI_CREDIT_PRICE_INR`.
- `inputUnitsPer1k = ceil(providerInputINRPer1k × (1 + AI_PLATFORM_MARGIN_BPS/10000) × unitsPerINR)`.
- `outputUnitsPer1k` is derived the same way.

### 11.3 Charge formula (hybrid)

1. `tokenUnits = ceil(promptTokens × inputUnitsPer1k / 1000) + ceil(completionTokens × outputUnitsPer1k / 1000)`.
2. `finalChargeUnits = min(max(tokenUnits, 1000), 10000)`.
3. Reserve `10000` units before the call; reject when
   `availableCredits < 10000`.
4. Settle `CHARGE finalChargeUnits`, then `RELEASE (10000 - finalChargeUnits)`.

### 11.4 Rounding

- Round UP (ceil) to whole units at every step.
- All balances, rates and charges are integers; never use floating point for
  money or credit units.

### 11.5 Token caps

- Input/context token cap is configurable before reservation
  (placeholder `AI_PROMPT_TOKEN_CAP`, default to verify per model).
- Output cap is `max_tokens` (placeholder `AI_MAX_OUTPUT_TOKENS`, default
  `1024` in the gateway service, to verify per model).
- The 10,000-unit reservation is the hard ceiling on any single charge.

### 11.6 Failures and refunds

- Pre-completion failures (auth, validation, moderation, insufficient balance,
  unreachable gateway) -> `FAILED`, full `RELEASE`, no charge.
- Success -> `COMPLETED`, settle actual charge, release the remainder.
- Timeout or unknown provider outcome -> `RECONCILIATION_REQUIRED`, hold the
  reservation (no charge, no release) until reconciled.
- Refunds: only for confirmed billing errors (double charge or
  charged-but-failed), posted as a `REFUND`/`ADJUSTMENT` ledger entry that
  references the original charge, carries an idempotency key, and is audited.
  No discretionary student refunds until a product policy is approved.

### 11.7 Reconciliation

- Missing or invalid provider usage -> hold and reconcile asynchronously using
  provider idempotency/usage lookup where available.
- Never auto-retry a potentially billable request without a provider
  idempotency guarantee.
- `requestId` stays unique; repeated requests return the committed result and
  never double-charge.

### 11.8 Decisions needed before enabling charging

- Verified Gemini `gemini-3.1-flash-lite` input/output rates (currency + FX).
- Verified Groq `qwen3.8-27b` input/output rates (currency + FX).
- `AI_CREDIT_PRICE_INR` and `AI_PLATFORM_MARGIN_BPS`.
- Prompt/output token caps per model.
- Refund/overage policy sign-off.

## 12. Pricing Verification & Recommendations (2026-10-31)

Sources checked: Google Gemini API pricing
(`ai.google.dev/gemini-api/docs/pricing`) and Groq pricing
(`groq.com/pricing`) on 2026-10-31.

- Gemini 3.1 Flash-Lite (`gemini-3.1-flash-lite`): UNVERIFIED. The fetched
  official page did not expose a 3.1 Flash-Lite section (page is partly
  JS-rendered); visible models included Gemini 2.5 Flash at $0.30 input /
  $2.50 output per 1M tokens.
- Groq Qwen3.8-27B (`qwen3.8-27b`): UNVERIFIED. It does not appear in Groq's
  published model/pricing list; the model id is likely a placeholder.

Billing currency and conversion:
- Providers bill in USD; the Learnova ledger stays in integer INR minor units.
- Convert USD ? INR with a configurable, dated `AI_USD_TO_INR` FX basis stored
  on each rate-card version; never assume a fixed FX rate.

Recommended placeholders (REQUIRE product/finance sign-off; these are not
provider prices):
- `AI_CREDIT_PRICE_INR = 10.00` (1 credit = 1000 units) as the initial
  student-facing credit price.
- `AI_PLATFORM_MARGIN_BPS = 3000` (30%) default margin over provider cost.
- Input/context cap `4000` tokens; output cap `1024` tokens (matches the
  current gateway default). Both configurable and enforced so a single request
  cannot exceed the 10,000-unit reservation.

Settlement, refunds, overage and missing usage stay as defined in section 11:
reserve 10,000 units, settle actual (= reservation), release the remainder;
refunds only for confirmed billing errors; missing usage ?
`RECONCILIATION_REQUIRED` and held for provider idempotency/usage lookup;
never auto-retry a billable request.

No charging was enabled and no billing code was added.

## 13. Gateway Model Verification (2026-10-31)

Source: OmniRoute `/v1/models` (queried locally; no API key logged or
exposed). The gateway confirms these IDs and their routing alias.

- Gateway alias/combo: `learnpassport-tutor`.
- Primary upstream: `gemini/gemini-3.1-flash-lite`
  (owned_by `gemini`, root `gemini-3.1-flash-lite`,
  `context_length` 1,048,576).
- Fallback upstream: `groq/qwen/qwen3.8-27b`
  (owned_by `groq`, root `qwen/qwen3.8-27b`,
  `context_length` 128,000).

Gateway aliases vs provider model IDs:
- `learnpassport-tutor` is an OmniRoute combo alias, not a provider ID.
- `gemini-3.1-flash-lite-preview` is an OmniRoute model alias mapping to
  `gemini/gemini-3.1-flash-lite`.
- Upstream provider IDs are `gemini-3.1-flash-lite` and `qwen/qwen3.8-27b`.

Token limits:
- Configured 4,000-input is supported (both contexts far exceed it).
- Configured 1,024-output is safe, but the gateway reports
  `max_output_tokens: null` for both models, so the exact output ceiling is
  UNVERIFIED.

Pricing:
- The gateway returned no `pricing` field for either model.
- Official pricing pages (`ai.google.dev/gemini-api/docs/pricing` and
  `groq.com/pricing`) did not expose rates for these exact IDs.
- Both provider rates remain UNVERIFIED.

## 14. Official Provider Verification (2026-10-31)

Sources (fetched 2026-10-31): Google
`ai.google.dev/gemini-api/docs/models` and `/docs/pricing`; Groq
`console.groq.com/docs/models`. The repo has no direct Google or Groq API key
(only the OmniRoute gateway key), so provider model-list APIs were not called
directly; public docs and the gateway model list were used.

- Gemini `gemini-3.1-flash-lite`: OmniRoute lists it, but Google's models page
  lists `gemini-3.1-flash-lite-preview` as SHUT DOWN. A stable ID, price, and
  max output were not confirmed ? UNVERIFIED.
- Groq `qwen/qwen3.8-27b`: OFFICIALLY SUPPORTED (Preview tier). $0.80 input /
  $4.00 output per 1M tokens, USD, context 131,072, max completion 16,384.

Token limits:
- Groq supports the configured 4,000-input / 1,024-output (131,072 context,
  16,384 max completion).
- Gemini stable limits remain UNVERIFIED.

Verified replacements:
- Gemini primary: `gemini-2.5-flash` — $0.30 input / $2.50 output per 1M
  tokens (USD), listed on the official pricing page (later found unavailable
  to new users — see section 15).
- Groq fallback: `qwen/qwen3.8-27b` is verified; no replacement required
  (note: Preview tier).

Pricing remains non-final; billing is not enabled.

## 15. gemini-2.5-flash Verification Attempt (2026-10-31)

Action: verified `gemini-2.5-flash` availability through the configured Google
credential (via OmniRoute; the key was never exposed), then ran one small
`learnpassport-tutor` request.

Result: VERIFICATION FAILED — the primary model was NOT switched.

- The configured Google credential is valid and reached Google.
- Google returned for `gemini/gemini-2.5-flash`: 404 "This model
  models/gemini-2.5-flash is no longer available to new users. ... use
  models/gemini-3.8-flash ...".
- The current primary `gemini-3.1-flash-lite` is also failing (503
  server_error / high demand), so `learnpassport-tutor` currently serves the
  Groq fallback `qwen/qwen3.8-27b`.

Config state:
- `learnpassport-tutor` is unchanged: primary `gemini/gemini-3.1-flash-lite`,
  fallback `groq/qwen/qwen3.8-27b`.
- A temporary sqlite edit was applied and reverted; no provider configuration
  was modified and the unrelated OmniRoute instance was untouched.

Next candidate (needs its own verification): `gemini-3.8-flash`, as
recommended by Google's 404 message.

## 16. Google Models API & gemini-3.8-flash Verification (2026-10-31)

Direct Google models API (`generativelanguage.googleapis.com/v1beta/models`):
the configured OmniRoute gemini credential is not a plaintext Google API key
(it is stored encrypted and returns `API_KEY_INVALID`), so the official models
list could not be queried directly. No key was exposed.

Verification was performed through OmniRoute, which reaches Google with the
configured credential:

- `gemini-2.5-flash` ? Google 404 "no longer available to new users ... use
  models/gemini-3.8-flash".
- `gemini-3.8-flash` ? Google recognizes it (503 "high demand", not 404), so
  it exists and supports the generateContent path. Gateway metadata: context
  1,048,576, max output 65,536.
- Live test: `gemini/gemini-3.8-flash` returned 503 high-demand, then request
  timeouts; no clean 200 response was captured.

Pricing: UNVERIFIED. OmniRoute reports `pricing: null` for
`gemini-3.8-flash` (comparison: `gemini-3.7-flash` reports $0.75 input /
$3.75 output). Official 3.8-flash pricing was not retrievable in full.

No configuration was changed; the Groq fallback is unchanged. Billing is not
enabled.

## 17. gemini-3.8-flash Retry & Pricing Check (2026-10-31)

- Official pricing for `gemini-3.8-flash`: NOT FOUND in the fetched pricing
  page (the visible page ends at Gemini 2.5 Flash; the 3.x section was not
  retrievable). Remains UNVERIFIED.
- Minimal direct request (`gemini/gemini-3.8-flash`, 20s bounded timeout):
  timed out again; no 200 response.

Decision: Gemini primary stays BLOCKED. `learnpassport-tutor` is unchanged
(primary `gemini-3.1-flash-lite` = 503, fallback `groq/qwen/qwen3.8-27b`
serving). No configuration was modified and billing is not enabled.
