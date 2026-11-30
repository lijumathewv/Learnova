# Learnova / QualAI Integration Plan

## Scope

- Repository: `D:\Projects\Learnova`
- Branch: `feature/qualai-ai-tutor-integration`
- QualAI branch: `fix/qualai-live-activation-corrections`

## Stage Gate

| Stage | Status | Dependencies |
|---|---|---|
| 8 Learnova readiness audit | IN_PROGRESS | Static/DB baseline complete; AI Tutor idempotency constraint remains |
| 9 Student registration integration | NOT_STARTED | QualAI organization provisioning contract |
| 10 AI Tutor integration | NOT_STARTED | Generic managed chat and student keys |
| 11 Credit purchase integration | NOT_STARTED | QualAI payment allocation contract |
| 12 Frontend integration | NOT_STARTED | Backend contracts and auth |
| 13 Security verification | NOT_STARTED | Stages 9-12 |
| 14 End-to-end tests | NOT_STARTED | Stages 9-13 |
| 15 Documentation and operations | NOT_STARTED | Verified behavior |
| 16 Pull request | NOT_STARTED | Stage 15 |

## Test Environment Blocker

Learnova's Compose configuration specifies PostgreSQL 16. Docker is unavailable in the current environment; an existing PostgreSQL 18 service was deliberately not reused. No test database, role, credential, or environment file has been created. Resume after an isolated PostgreSQL 16 service and dedicated test credentials are available.
