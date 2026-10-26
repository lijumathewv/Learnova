"use strict";
/**
 * Standard error envelope for `/api/v1`.
 *
 * Shape: `{ code, message, requestId, details? }` as agreed in
 * docs/Phase2/API_CONTRACTS.md. Messages returned to clients must stay generic
 * for authentication failures so they cannot be used for account enumeration.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.GENERIC_EMAIL_ACCEPTED_MESSAGE = exports.GENERIC_AUTH_ERROR_MESSAGE = exports.API_ERROR_CODES = void 0;
exports.createApiError = createApiError;
exports.toValidationApiError = toValidationApiError;
exports.API_ERROR_CODES = [
    "VALIDATION_FAILED",
    "INVALID_CREDENTIALS",
    "EMAIL_NOT_VERIFIED",
    "ACCOUNT_SUSPENDED",
    "ACCOUNT_DISABLED",
    "TOKEN_INVALID",
    "TOKEN_EXPIRED",
    "TOKEN_ALREADY_CONSUMED",
    "SESSION_INVALID",
    "FORBIDDEN",
    "NOT_FOUND",
    "CONFLICT",
    "IDEMPOTENCY_CONFLICT",
    "RATE_LIMITED",
    /**
     * A dependency the request cannot proceed without (for example the shared
     * rate-limit store) is unavailable. Added in Phase 4.2.2 so a fail-closed
     * security control is never reported as `INTERNAL_ERROR`.
     */
    "SERVICE_UNAVAILABLE",
    "INTERNAL_ERROR",
];
exports.GENERIC_AUTH_ERROR_MESSAGE = "We could not sign you in with those details.";
exports.GENERIC_EMAIL_ACCEPTED_MESSAGE = "If an account matches that email address, we have sent the next step.";
function createApiError(code, message, requestId, details) {
    return details && details.length > 0
        ? { code, message, requestId, details }
        : { code, message, requestId };
}
function toValidationApiError(errors, requestId) {
    return createApiError("VALIDATION_FAILED", "Some details are not valid. Please check the highlighted fields.", requestId, errors.map((error) => ({ field: error.field, message: error.message })));
}
