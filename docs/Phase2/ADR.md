# Architecture Decision Records (Proposed)

| ADR | Proposal | Status | Reason |
|---|---|---|---|
| ADR-001 | Modular monolith with bounded modules | Proposed | Lower operational overhead, simpler agent handoffs |
| ADR-002 | Next.js for web | Proposed | Mature TypeScript ecosystem |
| ADR-003 | React Native + Expo for Android/iOS | Proposed | Shared mobile code and rapid iteration |
| ADR-004 | NestJS REST + SSE + WebSocket | Proposed | Clear module boundaries and real-time UX |
| ADR-005 | PostgreSQL + Prisma, raw SQL for exclusion constraints | Proposed | Transactions, integrity, developer productivity |
| ADR-006 | Redis + BullMQ | Proposed | Async workflows and expiring reservations |
| ADR-007 | AI provider adapter and versioned pricing | Proposed | Provider flexibility and auditable credits |
| ADR-008 | LiveKit for classrooms | Proposed | Managed WebRTC and short-lived access tokens |
| ADR-009 | Provider-adapter payments, platform-specific checkout | Proposed | Store policy and local payment compliance |
| ADR-010 | Append-only credit/earnings ledger | Proposed | Financial auditability and safe reconciliation |

Every ADR must be approved or explicitly revised before implementation of its affected module.
