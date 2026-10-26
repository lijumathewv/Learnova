# Phase 3+ Agent-ready Backlog

Each task requires a PR, tests and human approval. Dependencies must be respected.

| ID | Task | Depends on | Acceptance gate |
|---|---|---|---|
| F01 | Initialize pnpm monorepo, Docker and CI | ADR approval | Lint/typecheck/test CI green |
| F02 | Typed config, secrets and health endpoints | F01 | Invalid env fails fast; no secrets logged |
| F03 | Prisma schema and migrations | F01, data model approval | Fresh DB migrates; constraints tested |
| F04 | Auth and session lifecycle | F02,F03 | Token rotation, logout and RBAC tested |
| F05 | Guardian links and versioned consent | F04, legal policy | Minor cannot bypass consent gates |
| F06 | Curriculum/subject read APIs | F03, curriculum pilot | Grade/subject filters verified |
| F07 | AI provider adapter and mock | F02,F04 | Mock stream, timeout and usage fixtures |
| F08 | Credit ledger and reservation engine | F03 | Concurrent debits never overdraw; replay safe |
| F09 | AI conversation API and streaming | F05,F06,F07,F08 | One request, one settlement; recovery tested |
| F10 | Web and mobile design systems | F01 | Shared contracts, responsive and accessible UI |
| F11 | Student onboarding/chat/history | F04,F05,F09,F10 | Web/mobile end-to-end chat with mock AI |
| F12 | Quiz/progress module | F06,F11 | Results scoped to student |
| F13 | Payment provider sandbox adapter | F03, billing policy | Signed webhook and replay tested |
| F14 | Subscriptions and entitlement grants | F08,F13 | Renewal/cancel/expiry tested |
| F15 | Teacher verification and catalog | F04,F05 | Public API omits private fields |
| F16 | Availability and booking holds | F15 | Concurrent slot booking blocked by DB |
| F17 | Paid bookings, cancellations and refunds | F13,F16, policy | No confirmation before verified payment |
| F18 | Classroom tokens, chat moderation | F17 | Only authorized users can join |
| F19 | Earnings, commission and payout ledger | F17, payout policy | Reconciliation and reversals tested |
| F20 | Admin/audit and operational dashboards | F04,F09,F19 | RBAC, audit, redaction verified |
| F21 | Security, load, backups and beta release | All MVP tasks | Release checklist signed off |

## Agent task template
Task ID; goal; references; scope and excluded scope; files/modules; API/DB changes; edge cases; acceptance tests; actual test evidence; risk and rollback; handoff notes.
