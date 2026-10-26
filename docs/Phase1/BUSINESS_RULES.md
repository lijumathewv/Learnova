# Business Rules v1.0 (approved direction; operational policies pending)
## Roles and visibility
- Student, parent/guardian, teacher, admin, super admin are distinct roles; all privileged actions checked server-side.
- Teacher personal phone/email/address must not appear in public profiles or in normal student-facing APIs.
- Contact information may still be exchanged verbally; no technical guarantee of complete prevention is possible.

## Approved commercial model
- Launch in India; support school learners in Classes 1–12.
- Revenue includes AI credit packs, subscriptions, and teacher lesson commission.
- Credits and subscriptions must have explicit entitlement and consumption precedence, avoiding double charging.
- Subscription cancellation, renewal, unused-credit rollover, expiry, and refunds require product decisions before implementation.
- Web and iOS/Android payment journeys must be reviewed for applicable app-store billing rules and Indian legal/tax obligations.

## AI credits
- Credits are an internal accounting unit, not the same as provider tokens.
- Admin configures rate cards by model, input/output token, and optional tool usage; store rate-card version per request.
- Before request: atomically reserve an estimated maximum credit amount; on completion: settle actual usage and release remainder.
- On failed/unbilled requests: reverse reservation. On provider uncertainty: reconcile asynchronously, never double-charge.
- Use append-only ledger entries and idempotency keys; expose balance from authoritative ledger/transactional snapshot.
- Free allowances, expiry, subscription benefits, credit rollover, taxes and pricing remain undecided.

## Teacher onboarding
- Application requires identity and qualification review; approval is never automatic solely because a fee was paid.
- One-time fee amount, refundability, and timing require legal/business approval; payment cannot imply guaranteed teacher acceptance.

## Booking and lessons
- Bookings require confirmed slot availability and valid payment authorization.
- Prevent double booking with database constraints/locks; cancellation and no-show rules configurable.
- Classroom access uses short-lived authorization, only for booked participants and approved support staff.
- Recording is off by default pending consent and policy decisions.

## Money flows
- Student checkout handled by compliant payment provider; only verified server webhooks update final payment status.
- Platform commission based on documented eligible transaction base; taxes, gateway fees, refunds, and chargebacks must be explicitly modeled.
- Teacher earnings become payable after a configurable settlement hold; payouts must be reconciled and auditable.
- Do not build an unregulated stored-value wallet or manually hold teacher funds without legal/payment-provider review.

## Safety and privacy
- Age checks and guardian consent as applicable to target jurisdictions.
- Report/block workflows, moderation logs, data retention/deletion and access audit.
- Text/file contact-detail detection is best effort and can have false positives; no absolute off-platform prevention claim.
