import { HttpException, HttpStatus } from "@nestjs/common";
import type { ApiErrorBody, ApiErrorCode, FieldIssue } from "@learnpassport/contracts";
import {
  AUTHORIZATION_ERROR_MESSAGE,
  createApiError,
  GENERIC_AUTH_ERROR_MESSAGE,
  RESOURCE_NOT_FOUND_MESSAGE,
  toValidationApiError,
} from "@learnpassport/contracts";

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

/**
 * Guardrail messages for the authentication endpoints (Phase 4.2.3).
 *
 * Every message is client-safe. Credential failures share one body so a caller
 * cannot learn whether an address exists; account-state failures are only
 * reachable after a correct password, which is the accepted OWASP tradeoff.
 */
export const AUTH_MESSAGES = {
  invalidCredentials: GENERIC_AUTH_ERROR_MESSAGE,
  emailNotVerified:
    "Verify your email address before signing in. Check your inbox for the verification link.",
  accountSuspended:
    "This account is suspended. Contact support if you believe this is a mistake.",
  accountDisabled:
    "This account is disabled. Contact support if you believe this is a mistake.",
  authenticationRequired: "Authentication is required.",
  sessionInvalid: "Your session has ended. Sign in again.",
  tokenInvalid: "This session is not valid any more. Sign in again.",
  tokenExpired: "This session has expired. Sign in again.",
  tokenConsumed: "This session was refreshed from another request. Use the newest token.",
  csrfRejected:
    "This request was blocked by a security check. Reload the page and try again.",
  loginRateLimited: "Too many sign-in attempts. Please wait before trying again.",
  refreshRateLimited:
    "Too many session refresh attempts. Please wait before trying again.",
  /** Phase 4.2.4: verification and recovery endpoints. */
  verifyRateLimited:
    "Too many verification attempts. Please wait before trying again.",
  resendRateLimited:
    "Too many verification emails were requested. Please wait before trying again.",
  forgotRateLimited:
    "Too many password reset requests. Please wait before trying again.",
  resetRateLimited:
    "Too many password reset attempts. Please wait before trying again.",
  emailLinkInvalid: "This link is not valid any more. Request a new one.",
  emailLinkExpired: "This link has expired. Request a new one.",
  emailLinkUsed:
    "This link has already been used. Sign in, or request a new link.",
  emailVerified: "Your email address is verified. You can sign in now.",
  passwordChanged:
    "Your password has been changed. Sign in with your new password.",
  unavailable: "Sign-in is temporarily unavailable. Please try again shortly.",
  internal: "Something went wrong. Please try again.",
} as const;

/**
 * Guardrail messages for the guardian-link workflow (Phase 4.2.5.1).
 *
 * Every message is client-safe and non-disclosing: none of them names a student,
 * an account, an email address or tells the caller whether a challenge digest
 * exists for a different account.
 */
export const GUARDIAN_MESSAGES = {
  challengeInvalid:
    "This invitation code is not valid. Ask your parent or guardian for a new one.",
  challengeExpired:
    "This invitation code has expired. Ask your parent or guardian for a new one.",
  challengeUsed: "This invitation code has already been used.",
  requestRateLimited: "Too many invitation requests. Please wait before trying again.",
  consumeRateLimited: "Too many invitation attempts. Please wait before trying again.",
  unavailable: "Guardian links are temporarily unavailable. Please try again shortly.",
  /** Fails closed when no approved consent policy version is configured. */
  consentUnavailable:
    "Consent cannot be recorded yet because the approved consent policy is not configured.",
  requestConflict:
    "Another invitation was created for this account just now. Reload before trying again.",
  requestAlreadyUsed: "This invitation was already used and cannot be cancelled.",
  idempotencyReused:
    "This Idempotency-Key was already used for a different invitation attempt.",
  idempotencyInProgress:
    "An invitation attempt with this Idempotency-Key is still being processed. Retry shortly.",
} as const;

/**
 * Guardrail messages for the AI Tutor chat endpoint (Phase 4.3).
 *
 * Client-safe and non-disclosing: none of them names a model, a provider, a
 * student, a conversation id or a credit balance. Billing is disabled, so no
 * message mentions credits being spent.
 */
export const AI_TUTOR_MESSAGES = {
  idempotencyReused:
    "This Idempotency-Key was already used for a different AI Tutor message.",
  idempotencyInProgress:
    "An AI Tutor message with this Idempotency-Key is still being processed. Retry shortly.",
  unavailable: "The AI Tutor is temporarily unavailable. Please try again shortly.",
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
    message?: string,
  ): ApiException {
    return ApiException.of(
      HttpStatus.CONFLICT,
      "IDEMPOTENCY_CONFLICT",
      message ??
        (reason === "REUSED"
          ? REGISTRATION_MESSAGES.idempotencyReused
          : REGISTRATION_MESSAGES.idempotencyInProgress),
      requestId,
      // A retry of an in-flight request may succeed as soon as the first one
      // finishes; a reused key never will.
      reason === "IN_PROGRESS" ? { headers: { "retry-after": "1" } } : {},
    );
  }

  static rateLimited(
    requestId: string,
    retryAfterSeconds: number,
    message: string = REGISTRATION_MESSAGES.rateLimited,
  ): ApiException {
    return ApiException.of(
      HttpStatus.TOO_MANY_REQUESTS,
      "RATE_LIMITED",
      message,
      requestId,
      {
        headers: {
          "retry-after": String(Math.max(1, Math.ceil(retryAfterSeconds))),
        },
      },
    );
  }

  /** 503: a security control (the shared throttle store) is unavailable. */
  static throttleUnavailable(
    requestId: string,
    message: string = REGISTRATION_MESSAGES.throttleUnavailable,
  ): ApiException {
    return ApiException.of(
      HttpStatus.SERVICE_UNAVAILABLE,
      "SERVICE_UNAVAILABLE",
      message,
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

  /**
   * 401 for any failed credential check: unknown address, wrong password and
   * every other "could not sign you in" case share this body.
   */
  static invalidCredentials(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.UNAUTHORIZED,
      "INVALID_CREDENTIALS",
      AUTH_MESSAGES.invalidCredentials,
      requestId,
    );
  }

  static emailNotVerified(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.FORBIDDEN,
      "EMAIL_NOT_VERIFIED",
      AUTH_MESSAGES.emailNotVerified,
      requestId,
    );
  }

  static accountSuspended(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.FORBIDDEN,
      "ACCOUNT_SUSPENDED",
      AUTH_MESSAGES.accountSuspended,
      requestId,
    );
  }

  static accountDisabled(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.FORBIDDEN,
      "ACCOUNT_DISABLED",
      AUTH_MESSAGES.accountDisabled,
      requestId,
    );
  }

  /** 401 when no usable session proof is present at all. */
  static authenticationRequired(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.UNAUTHORIZED,
      "SESSION_INVALID",
      AUTH_MESSAGES.authenticationRequired,
      requestId,
    );
  }

  static sessionInvalid(
    requestId: string,
    message: string = AUTH_MESSAGES.sessionInvalid,
  ): ApiException {
    return ApiException.of(
      HttpStatus.UNAUTHORIZED,
      "SESSION_INVALID",
      message,
      requestId,
    );
  }

  static tokenInvalid(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.UNAUTHORIZED,
      "TOKEN_INVALID",
      AUTH_MESSAGES.tokenInvalid,
      requestId,
    );
  }

  static tokenExpired(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.UNAUTHORIZED,
      "TOKEN_EXPIRED",
      AUTH_MESSAGES.tokenExpired,
      requestId,
    );
  }

  static tokenAlreadyConsumed(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.UNAUTHORIZED,
      "TOKEN_ALREADY_CONSUMED",
      AUTH_MESSAGES.tokenConsumed,
      requestId,
    );
  }

  /**
   * 409 for a replay that arrives inside the rotation grace window: it is
   * almost certainly the same client double-submitting, so the session is kept
   * and the client is told to retry with the token it already received.
   */
  static refreshInProgress(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.CONFLICT,
      "TOKEN_ALREADY_CONSUMED",
      AUTH_MESSAGES.tokenConsumed,
      requestId,
    );
  }

  /** 403 when the Origin allowlist or the CSRF double submit rejects a request. */
  static securityCheckFailed(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.FORBIDDEN,
      "FORBIDDEN",
      AUTH_MESSAGES.csrfRejected,
      requestId,
    );
  }

  /**
   * 401 for a verification or reset token that is not usable.
   *
   * These are deliberately separate from the session factories above: telling a
   * user "your session ended" when they clicked an email link would be wrong,
   * and the shared error codes keep the envelope stable for clients.
   */
  static emailLinkInvalid(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.UNAUTHORIZED,
      "TOKEN_INVALID",
      AUTH_MESSAGES.emailLinkInvalid,
      requestId,
    );
  }

  /** 401 for a token that existed but is past `expiresAt`. */
  static emailLinkExpired(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.UNAUTHORIZED,
      "TOKEN_EXPIRED",
      AUTH_MESSAGES.emailLinkExpired,
      requestId,
    );
  }

  /**
   * 401 for a token that was already consumed.
   *
   * Single use is enforced, so a second click of the same link fails loudly
   * instead of silently verifying twice. A retried request with the same
   * `Idempotency-Key` never reaches this path - it replays the first response.
   */
  static emailLinkAlreadyUsed(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.UNAUTHORIZED,
      "TOKEN_ALREADY_CONSUMED",
      AUTH_MESSAGES.emailLinkUsed,
      requestId,
    );
  }

  /**
   * 403 for an authenticated caller who may not perform this action
   * (Phase 4.2.5).
   *
   * The body is identical whether the caller lacks the role, the permission, the
   * account state or the resource relationship, so a denial cannot be used to
   * probe other accounts.
   */
  static forbidden(
    requestId: string,
    message: string = AUTHORIZATION_ERROR_MESSAGE,
  ): ApiException {
    return ApiException.of(HttpStatus.FORBIDDEN, "FORBIDDEN", message, requestId);
  }

  /**
   * 404 for a record the caller may not address.
   *
   * Resource-level checks answer "not found" rather than "forbidden" when the
   * caller has no relationship to the record, so the response cannot be used to
   * confirm that an unrelated id exists.
   */
  static notFound(
    requestId: string,
    message: string = RESOURCE_NOT_FOUND_MESSAGE,
  ): ApiException {
    return ApiException.of(HttpStatus.NOT_FOUND, "NOT_FOUND", message, requestId);
  }

  /**
   * 401 for an invitation secret that is not usable (Phase 4.2.5.1).
   *
   * The three outcomes are distinguished for the *student* redeeming their own
   * invitation, never for a stranger probing: an unknown digest, an expired one
   * and a cancelled one all answer `TOKEN_INVALID`, so a wrong guess cannot be
   * used to learn that some other account holds an invitation.
   */
  static guardianChallengeInvalid(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.UNAUTHORIZED,
      "TOKEN_INVALID",
      GUARDIAN_MESSAGES.challengeInvalid,
      requestId,
    );
  }

  static guardianChallengeExpired(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.UNAUTHORIZED,
      "TOKEN_EXPIRED",
      GUARDIAN_MESSAGES.challengeExpired,
      requestId,
    );
  }

  static guardianChallengeUsed(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.UNAUTHORIZED,
      "TOKEN_ALREADY_CONSUMED",
      GUARDIAN_MESSAGES.challengeUsed,
      requestId,
    );
  }

  /**
   * 503 when consent capture is requested but no approved policy version is
   * configured.
   *
   * This is the fail-closed path required by Phase 4.2.5.1: the storage and the
   * validation exist, but nothing is recorded until an operator supplies an
   * approved policy version. It is deliberately not a 403 - the caller did nothing
   * wrong, and the response must not imply that a consent policy exists.
   */
  static consentPolicyUnavailable(requestId: string): ApiException {
    return ApiException.of(
      HttpStatus.SERVICE_UNAVAILABLE,
      "SERVICE_UNAVAILABLE",
      GUARDIAN_MESSAGES.consentUnavailable,
      requestId,
    );
  }
}
