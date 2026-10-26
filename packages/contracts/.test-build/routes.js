"use strict";
/**
 * Versioned authentication route registry.
 *
 * The single source of truth for paths, access levels and idempotency
 * expectations lives in this file and is asserted by the contract tests.
 *
 * Implemented so far: the three public registration routes (Phase 4.2.2) and
 * login/refresh/me/logout/logout-all (Phase 4.2.3). The remaining entries are
 * still contracts only; no handler exists for them yet.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.AUTH_ROUTES = exports.AUTH_API_PREFIX = void 0;
exports.findAuthRoute = findAuthRoute;
exports.AUTH_API_PREFIX = "/api/v1";
exports.AUTH_ROUTES = Object.freeze([
    {
        id: "auth.register.student",
        method: "POST",
        path: `${exports.AUTH_API_PREFIX}/auth/register/student`,
        access: "PUBLIC",
        idempotency: "REQUIRED",
        requestContract: "StudentRegistrationRequest",
        responseContract: "RegistrationAcceptedResponse",
        summary: "Create a PENDING_VERIFICATION student account and profile.",
    },
    {
        id: "auth.register.teacher",
        method: "POST",
        path: `${exports.AUTH_API_PREFIX}/auth/register/teacher`,
        access: "PUBLIC",
        idempotency: "REQUIRED",
        requestContract: "TeacherRegistrationRequest",
        responseContract: "RegistrationAcceptedResponse",
        summary: "Create a PENDING_VERIFICATION teacher account with NOT_SUBMITTED verification.",
    },
    {
        id: "auth.register.parent",
        method: "POST",
        path: `${exports.AUTH_API_PREFIX}/auth/register/parent`,
        access: "PUBLIC",
        idempotency: "REQUIRED",
        requestContract: "ParentRegistrationRequest",
        responseContract: "RegistrationAcceptedResponse",
        summary: "Create a PENDING_VERIFICATION parent account and profile.",
    },
    {
        id: "auth.login",
        method: "POST",
        path: `${exports.AUTH_API_PREFIX}/auth/login`,
        access: "PUBLIC",
        idempotency: "NONE",
        requestContract: "LoginRequest",
        responseContract: "LoginResponse",
        summary: "Authenticate and open a session. Web receives HttpOnly cookies; mobile receives a token pair.",
    },
    {
        id: "auth.logout",
        method: "POST",
        path: `${exports.AUTH_API_PREFIX}/auth/logout`,
        access: "AUTHENTICATED",
        idempotency: "NONE",
        requestContract: "LogoutRequest",
        responseContract: "LogoutResponse",
        summary: "Revoke the current session, or every session when allDevices is true.",
    },
    {
        id: "auth.logout-all",
        method: "POST",
        path: `${exports.AUTH_API_PREFIX}/auth/logout-all`,
        access: "AUTHENTICATED",
        idempotency: "NONE",
        requestContract: null,
        responseContract: "LogoutResponse",
        summary: "Revoke every active session for the caller and invalidate their refresh tokens.",
    },
    {
        id: "auth.refresh",
        method: "POST",
        path: `${exports.AUTH_API_PREFIX}/auth/refresh`,
        access: "PUBLIC",
        idempotency: "NONE",
        requestContract: "RefreshRequest",
        responseContract: "RefreshResponse",
        summary: "Rotate a refresh token. Replaying a consumed token revokes the session chain.",
    },
    {
        id: "auth.me",
        method: "GET",
        path: `${exports.AUTH_API_PREFIX}/auth/me`,
        access: "AUTHENTICATED",
        idempotency: "NONE",
        requestContract: null,
        responseContract: "UserResponse",
        summary: "Return the safe public representation of the current user.",
    },
    {
        id: "auth.verify-email",
        method: "POST",
        path: `${exports.AUTH_API_PREFIX}/auth/verify-email`,
        access: "PUBLIC",
        idempotency: "REQUIRED",
        requestContract: "VerifyEmailRequest",
        responseContract: "GenericAcceptedResponse",
        summary: "Consume a single-use EMAIL_VERIFICATION token and activate the account.",
    },
    {
        id: "auth.resend-verification",
        method: "POST",
        path: `${exports.AUTH_API_PREFIX}/auth/resend-verification`,
        access: "PUBLIC",
        idempotency: "NONE",
        requestContract: "ResendVerificationRequest",
        responseContract: "GenericAcceptedResponse",
        summary: "Always return the same accepted response so account existence is not revealed.",
    },
    {
        id: "auth.forgot-password",
        method: "POST",
        path: `${exports.AUTH_API_PREFIX}/auth/forgot-password`,
        access: "PUBLIC",
        idempotency: "NONE",
        requestContract: "ForgotPasswordRequest",
        responseContract: "GenericAcceptedResponse",
        summary: "Always return the same accepted response so account existence is not revealed.",
    },
    {
        id: "auth.reset-password",
        method: "POST",
        path: `${exports.AUTH_API_PREFIX}/auth/reset-password`,
        access: "PUBLIC",
        idempotency: "REQUIRED",
        requestContract: "ResetPasswordRequest",
        responseContract: "GenericAcceptedResponse",
        summary: "Consume a single-use PASSWORD_RESET token, rotate the credential and revoke sessions.",
    },
    {
        id: "auth.sessions.list",
        method: "GET",
        path: `${exports.AUTH_API_PREFIX}/auth/sessions`,
        access: "AUTHENTICATED",
        idempotency: "NONE",
        requestContract: null,
        responseContract: "SessionListResponse",
        summary: "List the caller's sessions without exposing token digests.",
    },
    {
        id: "auth.sessions.revoke",
        method: "DELETE",
        path: `${exports.AUTH_API_PREFIX}/auth/sessions/:id`,
        access: "AUTHENTICATED",
        idempotency: "NONE",
        requestContract: null,
        responseContract: "RevokeSessionResponse",
        summary: "Revoke one of the caller's own sessions by id.",
    },
]);
function findAuthRoute(id) {
    return exports.AUTH_ROUTES.find((route) => route.id === id);
}
