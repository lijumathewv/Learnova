# Architecture and Repository Layout

## Topology
- Next.js web app and Expo React Native mobile app use a versioned NestJS API over HTTPS.
- Modular monolith runs stateless API processes and separate BullMQ worker processes from the same codebase.
- PostgreSQL is the system of record; Redis supports caching, job processing and short-lived locks; S3-compatible object storage holds protected attachments.
- External adapters: AI providers, payment gateway(s), LiveKit, email/SMS/push. External adapters have typed interfaces, timeouts, retry rules and circuit breakers.
- WebSockets for application events, not authoritative financial state. Reconnect via REST snapshot.
- Deploy separate dev, staging and production environments. Managed database with PITR, encryption and monitored backups.

## Suggested pnpm monorepo
```text
apps/web/                 Next.js student/parent/teacher/admin interfaces
apps/mobile/              Expo Android/iOS student/parent/teacher interfaces
apps/api/                 NestJS HTTP + WebSocket modules
apps/worker/              BullMQ consumers and scheduled tasks
packages/db/              Prisma schema, migrations, typed repositories
packages/contracts/       OpenAPI-generated clients, DTOs and validators
packages/ui-web/          Web-only UI primitives
packages/domain/          Pure business rules and state machines
packages/config/          Typed environment validation
infra/                    Docker, IaC, deployment and observability
docs/                     PRD, architecture, decisions, runbooks
AGENTS.md                 Shared coding agent rules
```

## Bounded modules
identity; guardianship-consent; curriculum; learning; ai-tutor; ai-usage; entitlements; wallets; billing; teacher-verification; teacher-catalog; scheduling; bookings; classrooms; messaging-moderation; settlements; notifications; admin-audit; analytics.
Each module owns its tables and domain services; cross-module writes use explicit application services and transactions, never arbitrary imports of repositories.

## Contract boundaries
- Client requests authenticated with short-lived access tokens; rotate refresh sessions, revoke on logout; use server-enforced RBAC and resource ownership.
- Only API service can grant LiveKit room tokens after checking booking, role and time window.
- All provider secrets and AI API keys remain server-side.
- Payment webhooks verify provider signatures on raw payload; state changes are idempotent.
- Public teacher profile DTOs must never expose private contact fields.

## Cross-platform feature parity
Web and mobile: signup, guardian consent, student onboarding, AI chat, history, credit balance, quizzes, teacher search, bookings, classroom, payment status. Admin functions web-first. Purchase UX may differ based on platform policy; feature parity does not mean identical payment mechanisms.

## Scaling triggers
Scale stateless API and workers separately. Add read replicas or extracted services only after measured performance or ownership needs; avoid microservices for initial build.
