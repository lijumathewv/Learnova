# User Stories and Acceptance Criteria
## US-001 Student registration
As a student, I can create an account and onboard so the app personalizes learning.
Acceptance: duplicate accounts handled; password/auth provider security; student role enforced; age/guardian gate applied when configured.

## US-002 AI question
As a student, I can ask a subject-specific question and get a streamed answer.
Acceptance: authenticated conversation; grade/subject context applied; cancel/error states handled; history accessible only to authorized account.

## US-003 Credit charge
As a student, I can see the credits used for each AI request.
Acceptance: concurrent requests cannot overspend; request retries do not duplicate ledger charges; failures release reservations; usage event includes provider/model and price version.

## US-004 Quiz
As a student, I can take a quiz and review explanations and scores.
Acceptance: answers validated server-side; attempts saved; progress visible to authorized student/guardian.

## US-005 Teacher application
As a teacher, I can apply and track verification status.
Acceptance: draft/submitted/under_review/approved/rejected states; fee and verification tracked separately; no unapproved teacher searchable.

## US-006 Book a lesson
As a student, I can reserve a teacher slot and pay.
Acceptance: overlapping bookings rejected; booking confirmation only after verified payment; webhook replay has no duplicate booking/payment.

## US-007 Attend lesson
As a student or teacher, I can enter my scheduled classroom.
Acceptance: short-lived access token; unauthorized user denied; expired/ended session denied; attendance tracked.

## US-008 Teacher payout
As a teacher, I can view net earnings and payout status.
Acceptance: gross, fees, commission, refunds and net are itemized; no duplicate payout; admin reconciliation exists.

## US-009 Report contact-sharing abuse
As a student or teacher, I can report a user or message.
Acceptance: report recorded privately; moderation access audited; blocking and escalation supported; users informed of relevant policy.

## US-010 Admin audit
As an admin, I can inspect financial and AI usage events without exposing unnecessary student content.
Acceptance: access role-gated; audit trail; configurable redaction and retention.

## US-011 Cross-platform access
As a learner, I can access my account, AI conversation history, and credit balance from web and mobile.
Acceptance: server is authoritative; session handling is platform appropriate; state sync tested across web/iOS/Android; guardian restrictions are consistent.

## US-012 Subscription management
As a paying guardian or eligible user, I can subscribe, view entitlements, and cancel according to disclosed terms.
Acceptance: verified payment events drive subscription status; renewals and webhook retries are idempotent; credits are not charged twice; cancellation and refund rules are testable.
