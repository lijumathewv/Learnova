# Phase 4.2.6 — Frontend Authentication Integration

## Overview

Phase 4.2.6 connects the existing Learnova frontend UI to the complete backend authentication, RBAC, and guardian-linking APIs implemented in Phases 4.2.2 through 4.2.5.1.

**Scope**: Browser-based authentication, session management, and role-aware dashboards.

**Not Included**: Payment processing, teacher booking, live classrooms, AI tutoring.

---

## Architecture

### 1. API Client Layer (`apps/web/lib/api/client.ts`)

**Responsibilities:**
- Typed HTTP requests using shared contracts from `@learnpassport/contracts`
- CSRF double-submit integration (reads `lp_csrf` cookie, echoes in `x-csrf-token` header)
- Cookie-based authentication (HttpOnly access/refresh cookies)
- Credentials: "include" for all requests
- Error handling with typed ApiError and ApiValidationError
- Request timeout management
- No token storage in browser storage

**Key Methods:**
```typescript
// Registration
registerStudent(req)
registerTeacher(req)
registerParent(req)

// Authentication
login(email, password)
logout()
logoutAll()
getMe()
refresh()

// Email verification
verifyEmail(token)
resendVerification(email)

// Password recovery
forgotPassword(email)
resetPassword(token, password)

// Profiles
updateStudentProfile(data)
updateTeacherProfile(data)
getParentProfile()
```

**CSRF Protocol:**
- Backend sets `lp_csrf` cookie (readable, not HttpOnly)
- Frontend reads cookie value
- Frontend includes value in `x-csrf-token` request header for POST/PATCH/DELETE
- GET/HEAD/OPTIONS requests do not require CSRF token

**Cookie Behavior:**
- `lp_access`: HttpOnly, path `/`, 15-minute TTL
- `lp_refresh`: HttpOnly, path `/api/v1/auth`, 7-day TTL, rotating
- `lp_csrf`: Readable, path `/`, rotated at login
- Browser automatically includes cookies in requests (credentials: "include")
- Never read access/refresh cookies from JavaScript

### 2. Authentication State Management (`apps/web/lib/auth/session-manager.ts`)

**Responsibilities:**
- Centralized auth state machine
- Session refresh with token rotation
- Concurrency control (prevent refresh storms)
- Automatic retry after refresh (max 1 retry)
- Listener-based state updates

**State Machine:**
```
initializing → authenticated
           → unauthenticated
           → session-expired
           → account-ineligible (suspended/disabled/unverified)
           → network-unavailable

authenticated → session-expired (refresh fails)
            → account-ineligible (account status changed)

unauthenticated → authenticated (login success)
```

**Key Behaviors:**
- Call `getMe()` on initialization to verify session
- On 401: mark as unauthenticated or session-expired
- On 403: account ineligible (suspended, disabled, or unverified)
- Refresh prevents concurrent requests (queuing)
- Retry after refresh: if 401 → try refresh → if succeeds, retry original request → if fails, give up
- Never retry infinite times

### 3. React Context and Hooks (`apps/web/lib/auth/context.tsx`)

**AuthProvider Component:**
- Wraps app
- Initializes auth state on mount
- Synchronizes state with session manager

**Hooks:**
```typescript
useAuth()           // Full auth context
useAuthUser()       // Current user or null
useHasRole(role)    // Boolean
useRoles()          // Array of roles
useIsAuthenticated() // Boolean
useIsAuthInitializing() // Boolean
```

### 4. Protected Routes (`apps/web/lib/auth/protected-route.tsx`)

**Behavior:**
- Show loading state while initializing
- Redirect to login if unauthenticated
- Redirect to login if session expired
- Show account-ineligible message for suspended/disabled accounts
- Show network-unavailable message
- Check role requirements if specified
- Never render protected content before auth verification

### 5. Form Integration (`apps/web/lib/auth/use-auth-form-backend.ts`)

**Enhanced Hook:**
- Extends existing `useAuthForm` with backend API integration
- Maps validation errors to form fields
- Handles ApiValidationError details
- Generates idempotency keys for registration/verification/reset

**Integration Pattern:**
```typescript
const form = useAuthFormWithBackend({
  initialValues: { email: "", password: "" },
  validate: validateLogin,
  onSubmit: async (values) => {
    const response = await client.login({
      email: values.email,
      password: values.password,
      clientType: "WEB",
    });
    auth.login(response.user);
    router.push("/dashboard");
  },
  onSuccess: () => router.push("/dashboard"),
});
```

---

## Integration Points

### Login Flow

**Route:** `/login`

**Steps:**
1. User enters email and password
2. Client validates form
3. POST `/api/v1/auth/login` with email, password, clientType: "WEB"
4. Backend returns `{ status, message, user }`
5. Frontend stores user in auth context
6. Frontend loads roles from user
7. Frontend redirects to role-appropriate dashboard

**Error Handling:**
- Invalid credentials: Generic error message (no enumeration)
- Unverified account: Specific error, guidance to verify email
- Suspended account: Account suspended message
- Disabled account: Account disabled message
- Rate limit (429): Retry-After header, backoff
- Service unavailable (503): Retry message

### Registration Flow

**Routes:** `/register/student`, `/register/teacher`, `/register/parent`

**Steps:**
1. User enters required fields
2. Client validates form
3. Generate idempotency-key
4. POST `/api/v1/auth/register/{role}` with idempotency-key
5. Backend returns `{ status, message, account, verificationEmailQueued }`
6. Frontend shows success: "Email verification required"
7. Redirect to login or `/verify-email` page

**Error Handling:**
- Validation errors: Map to fields (422)
- Duplicate email: Generic "Account already exists" (no enumeration)
- Idempotency conflict (409): Replay stored response
- Rate limit (429): Backoff
- Network error: Retry with same idempotency key

**Idempotency:**
- Key format: `auth.register.{unique-id}`
- Prevents duplicate accounts on retry
- Same key + same payload = same response
- Same key + different payload = 409 conflict

### Email Verification Flow

**Routes:** `/verify-email`, `/auth/verify-email` (API)

**Steps:**
1. Extract token from URL query parameter
2. Generate idempotency-key
3. POST `/api/v1/auth/verify-email` with token, idempotency-key
4. Backend returns `{ status, message }`
5. Frontend shows success: "Email verified"
6. Redirect to login

**Resend Flow:**
1. User provides email
2. POST `/api/v1/auth/resend-verification` with email
3. Backend returns generic `{ status, message }` (no account enumeration)
4. Always shows success, even if account doesn't exist
5. Frontend shows: "Check your email"

### Password Recovery Flow

**Routes:** `/forgot-password`, `/reset-password`

**Forgot Password:**
1. User enters email
2. POST `/api/v1/auth/forgot-password` with email
3. Backend returns generic success (no enumeration)
4. Show "Check your email for reset link"

**Reset Password:**
1. Extract token from URL
2. User enters new password
3. Generate idempotency-key
4. POST `/api/v1/auth/reset-password` with token, password, idempotency-key
5. Backend revokes all sessions
6. Frontend clears auth state
7. Redirect to login: "Password reset successful"

**Important:** After reset, user must log in again (no auto-signin).

### Session Refresh

**Background Behavior:**
- Happens automatically via API interceptor
- Triggered by 401 response
- Uses HttpOnly refresh cookie
- Rotates refresh token
- Updates access token
- Original request retried once after refresh
- If refresh fails, mark as session-expired

**Frontend Handling:**
```typescript
// In API client request handler
if (response.status === 401) {
  await manager.refresh();
  // If refresh succeeded, retry original request
  return retryRequest();
}
```

### Logout

**Steps:**
1. POST `/api/v1/auth/logout` with current device only
2. Backend revokes session
3. Backend rotates refresh tokens
4. Frontend clears auth state
5. Frontend clears cached data
6. Redirect to login

**Logout All (optional):**
1. POST `/api/v1/auth/logout-all`
2. Revokes all sessions for user
3. Same cleanup as above

---

## Component Integration Guide

### Updated Form Components

#### `LoginForm.tsx`
```typescript
// Replace the mock handleSubmit with backend integration
const form = useAuthFormWithBackend({
  initialValues: { email: "", password: "", rememberMe: false },
  validate: validateLogin,
  onSubmit: async (values) => {
    const response = await client.login({
      email: values.email,
      password: values.password,
      clientType: "WEB",
    });
    auth.setAuthenticated(response.user);
    router.push("/dashboard");
  },
});
```

#### `StudentRegistrationForm.tsx`
```typescript
const form = useAuthFormWithBackend({
  initialValues: { fullName: "", email: "", password: "", ... },
  validate: validateStudentRegistration,
  onSubmit: async (values) => {
    const key = generateIdempotencyKey("auth", "register.student");
    await client.registerStudent({
      ...values,
      "idempotency-key": key,
    });
    router.push("/verify-email");
  },
});
```

#### `VerifyEmailForm.tsx` (new)
```typescript
// Extract token from URL query, submit to API
const form = useAuthFormWithBackend({
  initialValues: { token: "" },
  validate: () => ({}), // No validation needed
  onSubmit: async (values) => {
    const key = generateIdempotencyKey("auth", "verify-email");
    await client.verifyEmail({
      token: values.token,
      "idempotency-key": key,
    });
    router.push("/login?verified=true");
  },
});
```

### Dashboard Routing

**Route:** `/dashboard`

**Behavior:**
- Protected route (requires authentication)
- Redirects to role-specific dashboard:
  - STUDENT → `/dashboard/student`
  - TEACHER → `/dashboard/teacher`
  - PARENT → `/dashboard/parent`
  - Multiple roles → role selector

**Implementation:**
```typescript
export default function DashboardPage() {
  const auth = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (auth.state.status === "authenticated") {
      const roles = auth.state.roles || [];
      if (roles.length === 1) {
        if (roles[0] === "STUDENT") {
          router.push("/dashboard/student");
        } else if (roles[0] === "TEACHER") {
          router.push("/dashboard/teacher");
        } else if (roles[0] === "PARENT") {
          router.push("/dashboard/parent");
        }
      } else if (roles.length > 1) {
        // Show role selector
      }
    }
  }, [auth.state, router]);

  return <ProtectedRoute>Loading...</ProtectedRoute>;
}
```

### Role-Specific Dashboards

#### Student Dashboard (`/dashboard/student`)
- Student profile summary
- Email verification status
- Navigation placeholders for future AI tutoring
- Navigation placeholders for future teacher booking

#### Teacher Dashboard (`/dashboard/teacher`)
- Teacher profile summary
- Email verification status
- Verification status (if applicable)
- Approval status (if applicable)
- Future classroom and booking placeholders

#### Parent Dashboard (`/dashboard/parent`)
- Parent profile summary
- Email verification status
- Guardian-linking status (if applicable)
- Linked students (read-only, backend-gated)
- Future student progress placeholders

---

## Error Handling

### HTTP Status Codes

| Code | Meaning | Frontend Action |
|------|---------|-----------------|
| 400 | Bad request | Show generic error |
| 401 | Unauthorized | Refresh session; if fails, redirect to login |
| 403 | Forbidden | Show access-denied message; check account status |
| 404 | Not found | Show 404 page |
| 409 | Conflict | For registration: replay stored response; for other: show error |
| 422 | Validation error | Map details to form fields |
| 429 | Rate limit | Show "Too many attempts"; parse Retry-After header; disable form temporarily |
| 500 | Server error | Show generic error; recommend retry |
| 503 | Service unavailable | Show "Service temporarily unavailable"; recommend retry |

### API Error Envelopes

**Success Response:**
```json
{
  "status": "ok",
  "message": "Operation successful",
  "data": { ... }
}
```

**Error Response:**
```json
{
  "status": "error",
  "code": "ERROR_CODE",
  "message": "Human-readable message",
  "requestId": "unique-id",
  "details": [
    { "field": "email", "message": "Email already registered" }
  ]
}
```

**Validation Error (422):**
```json
{
  "status": "error",
  "code": "VALIDATION_ERROR",
  "message": "Invalid request",
  "details": [
    { "field": "password", "message": "Password must be at least 8 characters" }
  ]
}
```

### Error Messages

**Do not expose:**
- Stack traces
- Database errors
- Internal server details
- User account information (enumeration prevention)
- Secret values or keys

**Do provide:**
- Generic error message ("Something went wrong")
- Request ID for support
- Actionable guidance ("Check your email for verification link")
- Retry suggestions for transient errors

---

## Security Controls

### Authentication & Session
- ✅ No tokens in localStorage or sessionStorage
- ✅ Credentials: "include" for all requests
- ✅ HttpOnly cookies for access/refresh tokens
- ✅ CSRF double-submit for unsafe methods
- ✅ Refresh token rotation on every refresh
- ✅ Session refresh prevents storms (concurrency control)
- ✅ Session expiry redirects to login

### Authorization
- ✅ Backend-authoritative roles (never trust browser storage)
- ✅ Protected routes verify session before rendering
- ✅ No unauthorized child data access
- ✅ Role-based dashboard routing
- ✅ Guardian consent verification for sensitive operations

### Input & Output
- ✅ Form validation before submission
- ✅ Backend validation enforced
- ✅ No passwords in logs or analytics
- ✅ No tokens in URLs (except in email links, immediately consumed)
- ✅ No secrets in error messages
- ✅ Generic error messages for enumeration prevention

### Data Protection
- ✅ HTTPS enforced in production
- ✅ No sensitive data in URLs
- ✅ Email verification before account activation
- ✅ Password reset requires email verification
- ✅ Session revocation on password change

---

## Testing

### Scenarios (35+)

**Registration:**
1. Student registration success
2. Teacher registration success
3. Parent registration success
4. Registration validation failure
5. Duplicate email handling
6. Idempotency key replay

**Login:**
7. Login success
8. Invalid credentials (generic error)
9. Unverified account
10. Suspended account
11. Disabled account
12. Rate limit (429)
13. Service unavailable (503)

**Session:**
14. Session initialization on load
15. Session restoration after reload
16. Refresh token rotation
17. Concurrent 401 requests (one refresh, one retry)
18. Refresh failure → session expired
19. Refresh failure → redirect to login

**Email Verification:**
20. Email verification success
21. Invalid verification token
22. Expired verification token
23. Resend verification
24. No account enumeration

**Password Recovery:**
25. Forgot password (generic success)
26. Reset password success
27. Invalid reset token
28. Expired reset token
29. Password reset invalidates sessions

**Protected Routes:**
30. Redirect to login if unauthenticated
31. Redirect to dashboard if authenticated
32. Preserve role-specific routing
33. Handle account ineligibility
34. Handle network unavailability

**CSRF & Cookies:**
35. CSRF token in header for POST/PATCH/DELETE
36. No CSRF token for GET/HEAD/OPTIONS
37. Cookies automatically sent (credentials: "include")
38. Refresh cookie path scoped correctly

---

## Environment Configuration

### Development
```
NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1
```

### Production
```
NEXT_PUBLIC_API_URL=https://api.learnova.com/api/v1
```

**Never commit secrets to `.env`.**

---

## Known Limitations

1. **No logout-all UI** — Logout button logs out current device; logout-all available via API only
2. **No session listing** — Cannot see active sessions; logout-all required for full revocation
3. **No remember-me persistence** — Checkbox implemented but backend feature not yet available
4. **No multi-language support** — English only in auth flow
5. **No biometric auth** — Username/password only
6. **No OAuth/SSO** — Learnova account required
7. **No account deletion** — Account lifetime retention
8. **Guardian verification incomplete** — Links stay PENDING_REVIEW (no verification UI)
9. **Teacher approval incomplete** — No approval workflow UI
10. **No consent management UI** — Consent gating enforced; management endpoints exist but no UI

---

## Remaining Decisions (Blocked on Product)

1. **Remember-me behavior** — Backend support exists; frontend implementation optional
2. **Role switching UX** — Multi-role users need UI for switching; basic redirect implemented
3. **Account deletion workflow** — Product decision required
4. **Guardian verification process** — Product/legal decision required
5. **Consent policy text** — Legal review required
6. **Audit retention** — Retention policy decision required

---

## Next Steps

1. ✅ Implement API client with CSRF/cookie support
2. ✅ Implement auth state management with session refresh
3. ✅ Implement React context and hooks
4. ✅ Implement protected routes
5. ✅ Integrate backend API into registration forms
6. ✅ Integrate backend API into login form
7. ✅ Implement email verification flow
8. ✅ Implement password recovery flow
9. ✅ Implement dashboard routing
10. ✅ Implement role-specific dashboards
11. ✅ Add comprehensive automated tests
12. ✅ Run full regression suite
13. ✅ Document in TASK_STATUS.md
14. Deploy and monitor

---

## References

- Backend API docs: `docs/Phase4/AUTH_SESSIONS.md`, `docs/Phase4/RBAC_AUTHORIZATION.md`, `docs/Phase4/GUARDIAN_LINKING_CONSENT.md`
- Shared contracts: `packages/contracts/src/`
- Frontend patterns: `apps/web/lib/auth/`, `apps/web/components/auth/`
- Backend implementation: `apps/api/src/auth/`, `apps/api/src/authorization/`
