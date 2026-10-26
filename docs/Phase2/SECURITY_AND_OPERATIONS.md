# Security, Privacy, Operations and Quality Gates

## Children and consent
Treat Classes 1–12 as potentially minors. Implement configurable age/guardian workflows, consent versioning, revocation and parent access controls. Obtain India-specific privacy/legal review (including applicable DPDP rules and effective dates) before production. Minimize collection of student identifiers and chat content. Establish escalation for harmful AI content and teacher misconduct.

## Authentication and authorization
Rate-limited login, verified recovery, MFA for admin/teacher payouts, rotating sessions, RBAC plus per-resource authorization, CSRF protection where cookie auth is used. Audit privileged actions. Prevent insecure direct object reference across students and teachers.

## Contact privacy
Public profiles omit email/phone; chat scans for contact details and links; files require restricted MIME types, malware scanning and expiring signed URLs. Classroom audio/video cannot fully stop verbal or visual contact sharing. Clearly communicate realistic limitations.

## Financial security
Never trust client-side totals, balances or payment completion. Verify webhook signatures and replay protection; use transactional idempotency, reconciliation jobs, immutable ledgers and separated payout approvals. Store no card details. Review tax, refunds, KYC and marketplace payment obligations with professionals.

## Observability
Structured logs with redaction, trace IDs, metrics for API latency, provider errors, AI token usage, INR spend, credit discrepancies, booking conflicts, webhook retries, payout failures. Alert on spend caps and reconciliation failures. Define SLOs before beta.

## Data protection
TLS, encryption at rest, secrets manager, scoped cloud IAM, least privilege, backups and restore drills, data export/deletion requests, explicit retention policy, incident response runbook. No production student data in development or coding-agent prompts.

## Testing gates
- Unit tests for entitlement precedence, credit reserve/settle/release and commission calculation.
- Integration tests for database constraints, payment webhook replay and booking race conditions.
- E2E web/mobile tests for guardian onboarding, AI chat, checkout, teacher booking and classroom join.
- Security tests for privilege escalation, prompt injection, file uploads and moderation bypass.
- Load tests for concurrent AI streams and booking holds; restore drill and staged rollout.
