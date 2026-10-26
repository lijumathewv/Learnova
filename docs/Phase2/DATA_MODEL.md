# Logical Data Model and Database Rules

## Conventions
UUID primary keys; timestamptz UTC; `created_at`, `updated_at`; money in integer minor units plus ISO currency (INR); token counts integer; no floating point money. Use explicit unique constraints and foreign keys. Sensitive PII encrypted where appropriate; segregate from public profile records. Soft deletion only where retention obligations require it.

## Core entities (fields abbreviated)
| Entity | Key fields / relationships |
|---|---|
| users | id, status, login_identity_ref, created_at |
| user_roles | user_id, role, scope; composite unique |
| student_profiles | user_id unique, grade_id, curriculum_id, language_code |
| guardian_links | guardian_user_id, student_user_id, relationship, status, verified_at |
| consents | subject_user_id, guardian_user_id?, policy_version, purpose, status, granted_at, revoked_at, evidence_ref |
| teacher_profiles | user_id unique, public_slug unique, bio, verification_status, approval_status |
| teacher_private_details | teacher_id unique, encrypted_contact, verification_reference |
| teacher_qualifications | teacher_id, qualification, verification_status |
| teacher_subjects | teacher_id, subject_id, grade_min, grade_max, language_code |
| curricula | id, board_code, version, active |
| grades | id, number (1..12) |
| subjects | id, curriculum_id, grade_id, title |
| chapters | id, subject_id, position, title |
| topics | id, chapter_id, position, title |
| learning_sessions | id, student_id, subject_id, started_at, ended_at |
| ai_conversations | id, student_id, subject_id, language_code, status |
| ai_messages | id, conversation_id, sender, body_ref/text, safety_state, created_at |
| ai_requests | id, student_id, conversation_id, idempotency_key unique per student, model, provider, status, prompt_tokens, completion_tokens, actual_cost_minor, credit_charge, created_at |
| credit_wallets | id, student_id unique, currency_code='LP_CREDIT', available, reserved, version |
| credit_ledger | id, wallet_id, event_type, amount_signed, reservation_id?, source_type, source_id, created_at |
| credit_reservations | id, wallet_id, ai_request_id unique, amount, status, expires_at |
| plans | id, code unique, entitlement_policy_json, active |
| subscriptions | id, payer_user_id, beneficiary_student_id, plan_id, status, period_start, period_end, provider_ref |
| entitlements | id, student_id, source_type, source_id, quota, consumed, expires_at |
| orders | id, buyer_id, product_type, amount_minor, currency, status, provider, provider_order_ref |
| payments | id, order_id, provider_payment_ref unique, status, amount_minor, verified_at |
| webhook_events | id, provider, provider_event_id, payload_hash, status; unique(provider,provider_event_id) |
| teacher_offerings | id, teacher_id, subject_id, duration_minutes, price_minor, currency, active |
| teacher_availability | id, teacher_id, timezone, recurring_rule, exception_dates |
| booking_holds | id, offering_id, student_id, start_at, end_at, expires_at, status |
| bookings | id, teacher_id, student_id, offering_id, start_at, end_at, status, order_id? |
| classroom_sessions | id, booking_id unique, room_ref, started_at, ended_at, attendance_status |
| chat_threads | id, booking_id?, status |
| chat_messages | id, thread_id, sender_id, filtered_body, moderation_state |
| moderation_reports | id, reporter_id, target_type, target_id, reason, status |
| teacher_earnings | id, booking_id unique, gross_minor, commission_minor, tax_minor, net_minor, status |
| payout_batches | id, provider_ref, status, created_at |
| payout_items | id, batch_id, teacher_id, earning_id unique, amount_minor, status |
| audit_events | id, actor_id?, action, resource_type, resource_id, request_id, metadata_redacted, created_at |

## Essential constraints
- Booking intervals for the same teacher must not overlap for active/confirmed states. Enforce at DB level using a PostgreSQL exclusion constraint on a timestamp range with appropriate partial predicate, plus a short-lived hold strategy.
- Unique idempotency key for AI requests, orders, provider events, booking confirmation and payouts.
- `credit_wallets.available >= 0`, `reserved >= 0`; reservations and ledger entries written transactionally under row lock or optimistic concurrency.
- Append-only financial ledger and audit trail; corrections are compensating entries.
- Ensure every `student_id` query checks guardianship/ownership access, not just a supplied ID.

## Schema evolution
Prisma migrations reviewed in PR; raw SQL migrations allowed for exclusion constraints and indexes Prisma cannot express. Never reset production database. Use expand/migrate/contract for breaking schema changes.

## Retention
Define retention and deletion schedules before launch; guardian consent evidence and financial records may require distinct retention policies. Avoid putting raw student chat content in analytics events.
