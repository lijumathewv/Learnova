import { HttpException, HttpStatus } from "@nestjs/common";
import type { ApiErrorBody, ApiErrorCode, FieldIssue } from "@learnpassport/contracts";
import { createApiError, toValidationApiError } from "@learnpassport/contracts";

/**
 * Guardrail messages for the registration endpoints.
 *
 * Every message below is client-safe: it never names a stored value, a database
 * detail or whether a specific email address exists.
 */
export const REGISTRATION_MESSAGES = {
  validation: "Some details are not valid. Please check the highlighted fields.",
  duplicate:
    "We could not create an account with these details. If you already registered, sign in instead.",
  idempotencyReused:
    "This Idempotency-Key was already used for a different registration attempt.",
  idempotencyInProgress:
    "A registration with this Idempotency-Key is still being processed. Retry shortly.",
  rateLimited:
    "Too many registration attempts. Please wait before trying again.",
  throttleUnavailable:
    "Registration is temporarily unavailable. Please try again shortly.",
  /** The subject catalogue and the published contract disagree. */
  subjectsUnavailable:
    "Registration is temporarily unavailable. Please try again shortly.",
  internal: "Something went wrong. Please try again.",
} as const;

/** A response header the global filter must apply when it renders this error. */
export type ApiErrorHeaders = Record<string, string>;

/**
 * Typed HTTP error carrying the shared error envelope.
 *
 * Services throw this instead of calling `res.status()`, so controllers stay
 * thin and every failure travels through the same global filter.
 */
export class ApiException extends HttpException {
  readonly body: ApiErrorBody;
  readonly headers: ApiErrorHeaders | undefined;

  constructor(
    status: HttpStatus,
    body: ApiErrorBody,
    headers?: ApiErrorHeaders,
  ) {
    super(body, status);
    this.body = body;
    this.headers = headers;
  }

  static validation(requestId: string, issues: readonly FieldIssue[]): ApiException {
    return new ApiException(
      HttpStatus.BAD_REQUEST,
      toValidationApiError(issues, requestId),
    );
  }

  static of(
    status: HttpStatus,
    code: ApiErrorCode,
    message: string,
    requestId: string,
    options: { details?: FieldIssue[]; headers?: ApiErrorHeaders } = {},
  ): ApiException {
    return new ApiException(
      status,
      createApiError(code, message, requestId, options.details),
      options.headers,
    );
  }

  /** 409: an account for these details already exists (or cannot be created). */
  static duplicate(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.CONFLICT,
      "CONFLICT",
      REGISTRATION_MESSAGES.duplicate,
      requestId,
    );
  }

  static idempotencyConflict(
    requestId: string,
    reason: "REUSED" | "IN_PROGRESS",
  ): ApiException {
    return ApiException.of(
      HttpStatus.CONFLICT,
      "IDEMPOTENCY_CONFLICT",
      reason === "REUSED"
        ? REGISTRATION_MESSAGES.idempotencyReused
        : REGISTRATION_MESSAGES.idempotencyInProgress,
      requestId,
      // A retry of an in-flight request may succeed as soon as the first one
      // finishes; a reused key never will.
      reason === "IN_PROGRESS" ? { headers: { "retry-after": "1" } } : {},
    );
  }

  static rateLimited(requestId: string, retryAfterSeconds: number): ApiException {
    return ApiException.of(
      HttpStatus.TOO_MANY_REQUESTS,
      "RATE_LIMITED",
      REGISTRATION_MESSAGES.rateLimited,
      requestId,
      {
        headers: {
          "retry-after": String(Math.max(1, Math.ceil(retryAfterSeconds))),
        },
      },
    );
  }

  /** 503: a security control (the shared throttle store) is unavailable. */
  static throttleUnavailable(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.SERVICE_UNAVAILABLE,
      "SERVICE_UNAVAILABLE",
      REGISTRATION_MESSAGES.throttleUnavailable,
      requestId,
      { headers: { "retry-after": "5" } },
    );
  }

  static internal(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.INTERNAL_SERVER_ERROR,
      "INTERNAL_ERROR",
      REGISTRATION_MESSAGES.internal,
      requestId,
    );
  }
}
