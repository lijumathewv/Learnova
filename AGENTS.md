# LearnPassport agent instructions
Read docs/PHASE1_PRD.md, docs/PHASE2_ARCHITECTURE.md, docs/PHASE2_DECISIONS.md and TASK_STATUS.md before editing.
- One scoped task, one branch, one pull request. List expected files and tests before editing.
- Do not invent pricing, guardian-consent, teacher verification, refunds, payout or app-store billing policy.
- Never send production student data or secrets to AI agents. Never use live payment or AI credentials without explicit authorization.
- Backend owns identity authorization, credits, payments, and bookings. Use transactions, idempotency keys, and audit trails for financial mutations.
- Preserve public teacher contact privacy. Never expose contact details in public DTOs.
- No cross-module repository writes without an explicit application service.
- Run relevant typechecks/tests; report actual results. Never claim an unrun check passed.
- Update TASK_STATUS.md with scope, changes, blockers, commands, evidence, and next task.
- Never run schema reset or destructive migrations against nonlocal databases.
