/**
 * Standard error envelope for `/api/v1`.
 *
 * Shape: `{ code, message, requestId, details? }` as agreed in
 * docs/Phase2/API_CONTRACTS.md. Messages returned to clients must stay generic
 * for authentication failures so they cannot be used for account enumeration.
 */

export const API_ERROR_CODES = [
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
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export interface ApiErrorDetail {
  /** Control id from the client form, when the issue maps to one field. */
  field?: string;
  message: string;
}

export interface ApiErrorBody {
  code: ApiErrorCode;
  message: string;
  requestId: string;
  details?: ApiErrorDetail[];
}

export interface FieldIssue {
  field: string;
  message: string;
}

export type ContractResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: FieldIssue[] };

export const GENERIC_AUTH_ERROR_MESSAGE =
  "We could not sign you in with those details.";

export const GENERIC_EMAIL_ACCEPTED_MESSAGE =
  "If an account matches that email address, we have sent the next step.";

/**
 * Authorization failures (Phase 4.2.5).
 *
 * One message for every denied action: the caller learns that they may not do
 * this, never which record exists, who owns it or what the missing relationship
 * is. `NOT_FOUND` uses the same principle for records the caller may not see.
 */
export const AUTHORIZATION_ERROR_MESSAGE =
  "You do not have permission to perform this action.";

export const RESOURCE_NOT_FOUND_MESSAGE = "The requested resource was not found.";

export function createApiError(
  code: ApiErrorCode,
  message: string,
  requestId: string,
  details?: ApiErrorDetail[],
): ApiErrorBody {
  return details && details.length > 0
    ? { code, message, requestId, details }
    : { code, message, requestId };
}

export function toValidationApiError(
  errors: readonly FieldIssue[],
  requestId: string,
): ApiErrorBody {
  return createApiError(
    "VALIDATION_FAILED",
    "Some details are not valid. Please check the highlighted fields.",
    requestId,
    errors.map((error) => ({ field: error.field, message: error.message })),
  );
}

/** Enumeration-safe success body for verification and reset requests. */
export interface GenericAcceptedResponse {
  accepted: true;
  message: string;
}
