import type { GenericAcceptedResponse } from "@learnpassport/contracts";
import { ApiException } from "../common/api-errors";
import {
  readHeader,
  resolveRequestContext,
  type RequestLike,
} from "../common/request-context";
import type { ConsumeOutcome } from "./auth-token.repository";

/**
 * Shared response shape for the four account-lifecycle endpoints
 * (Phase 4.2.4).
 *
 * All four answer with `GenericAcceptedResponse`. Keeping the mapping in one place
 * means a token failure can never accidentally return a body that reveals whether
 * an account exists: the only differences are the error codes below, which
 * describe the *link*, not the account.
 */
export interface AccountLifecycleResult {
  status: number;
  body: GenericAcceptedResponse;
}

/** A successful verification changes state, so it answers 200. */
export const VERIFY_EMAIL_STATUS = 200;
/** A mail-request acknowledgement answers 202: work is queued, not done. */
export const EMAIL_REQUEST_ACCEPTED_STATUS = 202;

export function acceptedBody(message: string): GenericAcceptedResponse {
  return { accepted: true, message };
}

export interface AccountLifecycleContext {
  requestId: string;
  clientIp: string;
  idempotencyKey: string | null;
}

/**
 * Request id, client address and the optional `Idempotency-Key` header.
 *
 * Shared by verification and recovery so both read the same values the audit and
 * throttle layers use, rather than each re-deriving them.
 */
export function resolveAccountLifecycleContext(
  request: RequestLike,
  hops: number,
): AccountLifecycleContext {
  const resolved = resolveRequestContext(request, hops);

  return {
    requestId: resolved.requestId,
    clientIp: resolved.clientIp,
    idempotencyKey: readHeader(request, "idempotency-key") ?? null,
  };
}

/**
 * Narrows a stored idempotency body back to the accepted-response contract.
 *
 * A row that does not satisfy it must not become a fabricated success, so it
 * fails as an internal error instead.
 */
export function readAcceptedBody(
  value: unknown,
  requestId: string,
): GenericAcceptedResponse {
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;

    if (record.accepted === true && typeof record.message === "string") {
      return { accepted: true, message: record.message };
    }
  }

  throw ApiException.internal(requestId);
}

/**
 * Maps a failed token consumption onto the public error envelope.
 *
 * `WRONG_PURPOSE` is reported as `TOKEN_INVALID` on purpose: telling a caller that
 * a reset token was used for verification would confirm the token was real. A
 * revoked token is likewise indistinguishable from a forged one.
 */
export function throwForConsumeOutcome(
  outcome: ConsumeOutcome,
  requestId: string,
): never {
  switch (outcome.status) {
    case "ALREADY_CONSUMED":
      throw ApiException.emailLinkAlreadyUsed(requestId);
    case "EXPIRED":
      throw ApiException.emailLinkExpired(requestId);
    case "CONSUMED":
      // Not a failure: the caller only reaches this when it misuses the helper.
      throw ApiException.internal(requestId);
    default:
      throw ApiException.emailLinkInvalid(requestId);
  }
}
