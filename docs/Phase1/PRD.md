# LearnPassport Product Requirements Document
Version: 1.0 baseline | Date: 2026-10-26 | Status: Product direction approved; policy decisions pending

## Approved product direction
- Initial market: India.
- Target learners: school students in Classes 1–12.
- Initial platforms: web application and mobile applications (iOS and Android); shared backend and consistent core workflows.
- Monetization: prepaid AI credits, subscriptions, and commission on teacher lessons.
- Mobile and web are launch-scope targets; release sequencing and app-store readiness remain to be planned.

## 1. Vision
A unified education platform where learners can obtain AI-guided help and book verified human tutors without needing to leave the application.

## 2. Goals
- Offer accessible subject-aware AI learning support.
- Enable trusted teacher discovery, scheduling, lessons, and platform-managed payments.
- Provide auditable credit usage and teacher settlements.
- Support safe, privacy-conscious use by minors.

## 3. Personas
- Student: asks questions, learns, practices, books teachers, attends sessions.
- Parent/guardian: consents where needed, funds learning, manages child access, views permitted progress.
- Teacher: applies, verifies identity/qualifications, configures offerings and slots, teaches, receives payouts.
- Admin: verifies teachers, moderates reports, manages refunds and operational rules.
- Super admin: controls roles, global configuration, finance permissions, audit access.

## 4. MVP scope (P0)
- Registration/login, roles, student/guardian linkage and permissions.
- Student onboarding: grade, curriculum, subjects, preferred language.
- AI text chat with streamed responses and subject context.
- Conversation history, basic safety checks, model/provider error handling.
- Credit wallet, reserve/settle/refund logic, usage ledger, configurable limits.
- Basic practice quizzes and progress summaries.
- Admin visibility into users, AI usage, errors and spending.
- Observability, backup, rate limiting, privacy/consent mechanisms.

## 5. Marketplace scope (P1-P2)
- Teacher application, one-time fee policy, verification, admin approval.
- Teacher profile, subjects, pricing, availability, discovery and filters.
- Booking, payment, cancellation/rescheduling, reminders, session status.
- In-app chat and live video classroom; attendance, reports and moderation.
- Commission, settlement, refunds, payout tracking, reconciliation.

## 6. Out of scope for first MVP
- Voice AI, autonomous lesson generation, public social feeds. Native mobile applications are in scope from initial platform planning; live classrooms and payouts remain later marketplace releases.

## 7. Primary user journeys
### Student AI learning
Sign up -> complete onboarding -> choose subject -> ask question -> receive AI response -> usage recorded -> credit settled -> save history -> practice quiz.
### Student human tutoring
Find approved teacher -> inspect profile and price -> select slot -> pay -> booking confirmed -> join in-app classroom -> session completed -> leave feedback.
### Teacher
Apply -> submit qualifications -> complete fee if policy requires -> undergo verification -> receive approval -> set availability -> accept/fulfil bookings -> review earnings -> request payout.
### Admin
Review teacher application -> approve/reject -> review disputes/reports -> authorize refund/settlement -> monitor usage and costs.

## 8. Functional requirements
FR-001 Users can register/login and recover accounts.
FR-002 Backend enforces role permissions on every protected endpoint.
FR-003 Guardian consent/permissions apply when legally required.
FR-004 Students can configure curriculum, grade, subject and language.
FR-005 Students can initiate, continue, list and archive AI conversations.
FR-006 AI replies can stream, be cancelled, and report failures gracefully.
FR-007 Every chargeable AI request has a unique usage event and ledger entries.
FR-008 Credit balances cannot become negative from concurrent requests.
FR-009 Students can complete quizzes and view historical results.
FR-010 Admin can configure model policy, credit rates and user limits.
FR-011 Teachers can submit applications and evidence for review.
FR-012 Only approved teachers appear in public search.
FR-013 Booking must prevent overlapping confirmed slots.
FR-014 Payment confirmation comes from verified server-side provider events.
FR-015 Students and teachers can join only their authorized classroom sessions.
FR-016 Commission, refunds and payout entries are traceable to source transactions.
FR-017 In-app messages and attachments undergo proportionate privacy/safety controls.
FR-018 Users can report abuse and request data access/deletion under applicable policy.

## 9. Nonfunctional requirements
- Security: least privilege, secret management, encrypted transit, secure storage, audit logging.
- Reliability: idempotent payment/credit operations, retries with limits, backups and restore drills.
- Performance targets (initial): p95 ordinary API response < 800ms excluding third-party calls; measure and revise during beta.
- Accessibility: aim for WCAG 2.2 AA on core flows.
- Privacy: data minimization, retention schedules, guardian controls, consent and deletion workflows.
- Scalability: modular monolith initially, asynchronous jobs for expensive/background work.

## 10. Success metrics
Activation (first completed AI lesson), D7 retention, paid conversion, AI cost per active student, tutoring booking conversion, lesson completion rate, refunds/disputes, teacher earnings and satisfaction, safety incident resolution time.

## 11. Release acceptance
MVP: new student can register, obtain consent where required, ask an AI question, see a correct ledger charge, revisit history and complete a quiz. Automated tests pass; usage and costs observable.
Marketplace: approved teacher can be discovered, booked and paid; only authorized participants enter class; commission and settlement reconcile.

## 12. Open decisions
See OPEN_DECISIONS.md. No agent should silently treat proposed pricing, market or age policy as approved.
