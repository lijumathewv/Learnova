# Phase 3 setup and verification
Prerequisites: Node.js 22 (or newer; `process.loadEnvFile` is required), Corepack/pnpm 9.15.9, Docker Compose, Android Studio/Xcode as applicable.
1. `corepack enable && corepack prepare pnpm@9.15.9 --activate`
2. `pnpm install` (first install creates pnpm-lock.yaml; commit it)
3. `Copy-Item .env.example .env` (Windows PowerShell; `cp` on other shells), then fill in the secrets:
   - `AUTH_ACCESS_TOKEN_SECRET` (required, at least 32 characters):
     `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
   - `AUDIT_IP_HASH_SECRET` (required in production, at least 32 characters there; generate the same way)
   - `DATABASE_URL` must match the port `docker compose` publishes (5436).
4. `docker compose up -d` (PostgreSQL 16 on 5436, Redis 7 on 6379)
5. `pnpm db:generate && pnpm db:migrate` (create first migration in local dev only)
   The Prisma CLI reads `packages/db/.env`, not the root `.env`; keep `DATABASE_URL`/`REDIS_URL` in sync there (Phase 4.2.3.1 documents this as the one remaining split).
6. In separate terminals: `pnpm dev:api`, `pnpm dev:web`, `pnpm dev:mobile`
   `apps/api` loads the root `.env` automatically (it never overwrites an existing process variable and skips the file entirely when `NODE_ENV` is `production` or `test`). The startup log prints the file path and how many variables it supplied - the count is often 0 because Prisma Client loads `.env` at import time first. That Prisma behaviour also applies in production, so never ship a `.env` in a deployment artifact.
7. Verify `http://localhost:4000/api/v1/health`, `http://localhost:3000`, Expo emulator/device.
8. `pnpm typecheck && pnpm lint && pnpm test && pnpm build`
   `pnpm lint` covers `apps/web` (eslint-config-next) and `apps/api` (typescript-eslint flat config).
9. Fix all dependency/version or type errors before merging. Update TASK_STATUS.md with actual evidence.
Notes: mobile devices cannot reach host localhost; use LAN/tunnel URL. Do not publish dev database ports or passwords. CI temporarily uses no-frozen-lockfile for bootstrapping; switch to frozen after committing the lockfile. CI provisions PostgreSQL 16 and Redis 7 service containers with health checks, runs `pnpm typecheck`, `pnpm lint`, `pnpm test` (with `REQUIRE_DATABASE_TESTS=1` and `REQUIRE_REDIS_TESTS=1`, so a missing service fails the job instead of skipping a suite) and `pnpm build`. Expo SDK package versions should be checked with `pnpm --filter @learnpassport/mobile exec expo install --check` after install.
