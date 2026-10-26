# API Surface: Draft v1
All routes prefixed `/api/v1`; authentication and authorization enforced server-side. JSON errors use `{code,message,requestId,details?}`. Paginated lists use opaque cursor. Request IDs and idempotency keys required for mutating financial and AI operations.

| Method | Endpoint | Purpose |
|---|---|---|
| POST | /auth/register | Register user or initiate guardian onboarding |
| POST | /auth/login | Authenticate |
| POST | /auth/refresh | Rotate refresh token |
| GET | /me | Current user and roles |
| POST | /guardians/links | Request/approve guardian link |
| POST | /consents | Record versioned consent |
| GET | /curricula | Boards and grade coverage |
| GET | /subjects?gradeId= | Available subjects |
| POST | /ai/conversations | Create subject-aware conversation |
| GET | /ai/conversations | List authorized conversations |
| POST | /ai/conversations/{id}/messages | Stream tutor response; Idempotency-Key header |
| GET | /ai/requests/{id} | Request status and usage |
| GET | /credits/balance | Wallet and entitlement summary |
| GET | /credits/ledger | Credit activity |
| GET | /plans | Public plans and prices |
| POST | /orders | Create checkout order; Idempotency-Key |
| POST | /payments/webhooks/{provider} | Signed provider webhook, raw body |
| GET | /subscriptions | Active and historical subscriptions |
| GET | /teachers | Search approved teachers |
| POST | /teachers/applications | Teacher application |
| GET | /teachers/{id}/availability | Bookable slots |
| POST | /booking-holds | Reserve teacher slot |
| POST | /bookings | Confirm booking after verified payment |
| GET | /bookings | Authorized bookings |
| POST | /bookings/{id}/cancel | Policy-controlled cancellation |
| POST | /classrooms/{bookingId}/join | Short-lived room token |
| GET | /teachers/me/earnings | Private teacher earnings |
| POST | /moderation/reports | Report user/content |
| GET | /admin/audit | Privileged audit events |

## Example request
`POST /api/v1/ai/conversations/{id}/messages` with header `Idempotency-Key: <uuid>` and body `{ "message": "Explain fractions", "subjectId": "<uuid>", "maxOutputTokens": 800 }`.

Response uses SSE events: `message.started`, `message.delta`, `message.completed`, `usage.settled`, `message.failed`. `message.completed` must not imply wallet settlement unless `usage.settled` is received; clients can query request status after reconnect.

Generate OpenAPI 3.1 schema and typed web/mobile SDK during Phase 3; do not implement endpoints solely from this high-level list without DTO validation and permission matrix.
