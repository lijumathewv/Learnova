# Master Prompt for Antigravity / Cline / Codex / Copilot
You are working on LearnPassport, an AI tutoring and human teacher marketplace platform.

Before doing anything:
1. Read PRD.md, FEATURES.md, BUSINESS_RULES.md, USER_STORIES.md, OPEN_DECISIONS.md, TASKS.md, TASK_STATUS.md.
2. Treat approved product direction as fixed: India, Classes 1–12, web + iOS/Android, AI credits + subscriptions + teacher commission. Do not invent other approvals or fixed pricing.
3. Phase 1 product direction is baselined. For Phase 2, design architecture and contracts only; do not generate production application code or provision paid services until authorized.

Your assignment:
- Check consistency across all documents and report contradictions.
- Identify missing user journeys, safety/privacy requirements, payment and refund edge cases.
- Convert the Phase 1 draft into an approval-ready specification, retaining all unresolved decisions in OPEN_DECISIONS.md.
- Produce a traceability matrix linking user stories -> features -> acceptance criteria -> planned tests.
- Propose prioritized, independently verifiable epics for Phase 2 onward.
- Do not change product scope without explicitly labeling the proposal.
- Update TASK_STATUS.md with changes and remaining decisions.

Constraints:
- Target initial architecture: web + iOS/Android, shared modular backend, PostgreSQL, provider-independent AI layer; final stack decision is Phase 2.
- No assumption that contact sharing can be completely prevented in live lessons.
- Minor safety, consent, moderation, data minimization and compliance must be included.
- Credit and payment operations must be idempotent and auditable.
- Prefer clear Markdown with IDs and testable acceptance criteria.

Output:
1. Summary of changes.
2. Requirements gaps and risks.
3. Proposed amendments as explicit diffs or edited Markdown files.
4. Questions requiring product-owner approval (prioritized).
5. Phase 1 readiness checklist and handoff to Phase 2.
