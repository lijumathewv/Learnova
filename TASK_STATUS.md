# Task Status
## PH3-001: Initial repository scaffold
Status: scaffold generated, NOT dependency-installed or runtime-verified.
Scope: pnpm workspace, Next.js, Expo, NestJS health endpoint, Prisma foundation, Docker Compose, CI, agent instructions.
Verification: static checks only; install/build/device execution still required.
Blockers: Node packages not installed in authoring environment; Docker and pnpm not available in authoring environment.
Next: install dependencies, generate lockfile, verify apps, fix compatibility issues, commit lockfile and run CI.
Superseded: dependencies are installed and workspace typecheck/lint/test/build now pass (see PH4-01-05 evidence below).
## PH4-01-05: Role-aware authentication UI (web)
Status: implemented; validated by typecheck, lint, unit tests, production build and a production HTTP smoke test. No backend identity integration.
Branch: work is in the `main` working tree, uncommitted. Create `feat/phase-4-1-5-auth-ui` and open a single PR for this task before merging.
Scope:
- Reusable form primitives in `@learnpassport/ui-web` (FormField, SelectField, TextareaField, CheckboxField/Group, PasswordInput, PasswordStrengthIndicator, FormError, NoticeBanner, Button `getButtonClassName`) with CSS Modules and design tokens.
- Client-side validation module for login, student/teacher/parent registration, forgot password and reset password, including password confirmation, class/subject selection, experience range, introduction length, terms and guardian acknowledgement.
- `useAuthForm` hook: field values, blur validation, submit validation, focus-first-invalid-field, `idle`/`submitting`/`integration-pending` states, clear-on-edit.
- Route group `apps/web/app/(auth)`: `/login`, `/register`, `/register/student`, `/register/teacher`, `/register/parent`, `/forgot-password`, `/reset-password` (token read from `searchParams`), `/verify-email`, plus `/auth-demo` (returns 404 in production builds).
- Home page create-account / log-in entry points.
- Copy is honest: no screen claims a session, account, email or verification exists. Guardian acknowledgement is explicitly not legal proof; teacher onboarding lists verification, one-time fee and approval as future backend steps.
Out of scope (unchanged by design):
- No auth API calls, cookies, sessions, tokens, email delivery, payments, refunds, payouts, teacher verification or guardian-consent implementation. No pricing or policy copy was invented. No student data or credentials are sent anywhere.
Files added/changed:
- `apps/web/app/(auth)/**` (layout + 9 pages), `apps/web/app/page.tsx`.
- `apps/web/components/auth/**` (AuthLayout, AuthCard, AuthPageHeader, RoleSelectionCard/List, AuthFormNotice, AuthPendingMessage, AuthSuccessMessage, `forms/*` + CSS Modules).
- `apps/web/lib/auth/{validation,useAuthForm,messages,roles,navigation,query,selection}.ts`.
- `apps/web/tests/{auth-validation,auth-config}.test.mjs`, `apps/web/package.json` (`test` script, `@learnpassport/ui-web` dependency).
- `packages/ui-web/src/components/**`, `packages/ui-web/src/tokens.css`, `packages/ui-web/src/index.ts`, `packages/ui-web/{package.json,tsconfig.json}`.
Commands run (repo root, Windows PowerShell, 2026-10-26) and actual results:
- `pnpm.cmd typecheck` -> PASS. `pnpm -r --if-present typecheck`, 9 projects, every project reported `Done` (includes `packages/ui-web` and `apps/web`).
- `pnpm.cmd lint` -> PASS. `apps/web lint: Done` (only project with a lint script); 0 errors, 0 warnings.
- `pnpm.cmd test` -> PASS. `apps/api` 1 test passed; `apps/web` 30 tests passed, 0 failed (Node test runner).
- `pnpm.cmd --filter @learnpassport/web build` -> PASS. Next.js 15.5.28, "Compiled successfully", 15/15 static pages, routes `/login`, `/register`, `/register/student`, `/register/teacher`, `/register/parent`, `/forgot-password`, `/reset-password` (dynamic), `/verify-email`, `/auth-demo` all emitted.
- Production smoke test (`pnpm --filter @learnpassport/web start`, then HTTP GET): `/login`, `/register`, `/register/student`, `/register/teacher`, `/register/parent`, `/forgot-password`, `/reset-password`, `/reset-password?token=abc123`, `/verify-email` returned 200; `/auth-demo` returned 404, confirming the development-only gate.
- Rendered-HTML spot checks: login shows the "Development preview" notice; `/reset-password` without a token shows "This reset link is incomplete"; teacher registration lists verification, the one-time fee and approval as future steps.
Blockers: none for this task.
Risks / follow-ups:
- All validation is client-side only; it is not authorization and must be re-validated by the backend.
- `/auth-demo` relies on `NODE_ENV === "production"`; a dedicated admin-only showcase should replace it once the backend exists.
- `apps/web` tests import `.ts` files directly through Node type stripping and log `MODULE_TYPELESS_PACKAGE_JSON` warnings; harmless, no test failure.
Blocked decisions (need product owner): guardian-consent mechanics, teacher verification process and fee, refunds/payouts, app-store billing.
Next task: define the backend identity contract (registration, login, email verification, single-use reset token) with transactions, idempotency keys and audit trails, then wire these forms to it and replace the preview notices with real states.
## Agent handoff template
Task ID | Branch | Files changed | Commands run/results | Risks | Blocked decisions | Next step
