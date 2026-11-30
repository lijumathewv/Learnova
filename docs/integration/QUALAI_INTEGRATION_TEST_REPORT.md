# Learnova / QualAI Integration Test Report

## Infrastructure

- Docker Desktop and WSL 2 are operational.
- Docker Engine 29.9.3, Compose v5.7.1, Linux containers.
- PostgreSQL test container `learnova-dev-postgres16-test` is healthy on loopback port 55433.
- Database `learnova_integration_test`, role `learnova_test`, PostgreSQL 16.16.
- Redis test container `learnova-dev-redis7-test` is healthy on loopback port 6380.
- Credentials remain outside Git in session-state files.
- Existing PostgreSQL 18 service was not used.

## Migrations

- Prisma schema validation: PASS.
- Prisma client generation: PASS.
- `prisma migrate deploy`: PASS.
- 8 migrations applied.
- `prisma migrate status`: up to date.

## Test Results

| Command | Result |
|---|---|
| `pnpm lint` | PASS |
| `pnpm typecheck` | PASS |
| `pnpm build` | PASS |
| `pnpm test` contract package | 56 passed |
| `pnpm test` Prisma DB package | 43 passed, 0 failed |
| `pnpm test` web package | 30 passed |
| AI Tutor targeted HTTP suite | 6 passed, 8 failed |

The AI Tutor suite used a mocked local HTTP gateway. No live provider was invoked.

## AI Tutor Baseline Defect

The first successful-path test receives HTTP 500 `INTERNAL_ERROR` because:

`IdempotencyKey_scope_check` rejects `ai-tutor.chat.create.<student-user-id>`.

The migration constraint permits only the narrower authentication scope pattern. The eight downstream failures share this first reservation failure and are not evidence of separate application defects until the first failure is fixed and rerun.

Classification:

- `TEST_FIXTURE_DEFECT` / `EXISTING_APPLICATION_DEFECT`
- Mapped to the Learnova AI Tutor implementation baseline.
- No data loss; test cleanup executed and the temporary diagnostic was reverted.

## Security

Learnova `pnpm audit --prod` found 87 vulnerabilities: 1 critical, 46 high, 32 moderate, 8 low. No forced upgrades or lockfile changes were made.

## Remaining Blockers

- AI Tutor idempotency migration constraint must be corrected before that suite can be considered green.
- Full API suite summary was stopped after the targeted diagnosis; rerun is required after the baseline defect is corrected.
- Dependency upgrades require approval.

## Stage 12 Frontend Verification

- Learnova web route `/dashboard/ai-tutor` added for QualAI provisioning and managed AI chat.
- Learnova web route `/dashboard/credits` added for package listing and simulated purchase initiation.
- Dashboard cards now link to both routes.
- No live provider or payment operation is invoked by the frontend.
- `node <pnpm.cjs> --filter @learnpassport/web typecheck`: PASS.
- `node <pnpm.cjs> --filter @learnpassport/web test`: PASS, 30 tests, 0 failures.
- `node <pnpm.cjs> --filter @learnpassport/web build`: PASS, 17 static/dynamic routes emitted.

The pnpm shim was absent from `PATH` during this verification, so the Corepack-resolved pnpm CLI was invoked by absolute path.
