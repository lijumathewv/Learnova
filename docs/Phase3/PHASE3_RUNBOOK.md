# Phase 3 setup and verification
Prerequisites: Node.js 22, Corepack/pnpm 9.15.9, Docker Compose, Android Studio/Xcode as applicable.
1. `corepack enable && corepack prepare pnpm@9.15.9 --activate`
2. `pnpm install` (first install creates pnpm-lock.yaml; commit it)
3. `cp .env.example .env`
4. `docker compose up -d`
5. `pnpm db:generate && pnpm db:migrate` (create first migration in local dev only)
6. In separate terminals: `pnpm dev:api`, `pnpm dev:web`, `pnpm dev:mobile`
7. Verify `http://localhost:4000/api/v1/health`, `http://localhost:3000`, Expo emulator/device.
8. `pnpm typecheck && pnpm test && pnpm build`
9. Fix all dependency/version or type errors before merging. Update TASK_STATUS.md with actual evidence.
Notes: mobile devices cannot reach host localhost; use LAN/tunnel URL. Do not publish dev database ports or passwords. CI temporarily uses no-frozen-lockfile for bootstrapping; switch to frozen after committing the lockfile. Web lint command is intentionally omitted from CI until ESLint config is added. Expo SDK package versions should be checked with `pnpm --filter @learnpassport/mobile exec expo install --check` after install.
