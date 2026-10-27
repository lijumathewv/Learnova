import { Body, Controller, Inject, Post, Req, Res } from "@nestjs/common";
import type { GenericAcceptedResponse } from "@learnpassport/contracts";
import type { RequestLike } from "../common/request-context";
import type { AccountLifecycleResult } from "./account-lifecycle";
import { PasswordRecoveryService } from "./password-recovery.service";
import { VerificationService } from "./verification.service";

/**
 * The minimal response surface this controller needs.
 *
 * Kept structural instead of importing `@types/express`, exactly like
 * `RegistrationController`: `@Res({ passthrough: true })` only needs `status()`
 * and the body is still serialized by the framework.
 */
interface MutableResponse {
  status(code: number): unknown;
}

/**
 * Account lifecycle endpoints (Phase 4.2.4).
 *
 *   1. `POST /auth/verify-email`         - 200, consuming the verification token
 *   2. `POST /auth/resend-verification`  - 202, always the same generic body
 *   3. `POST /auth/forgot-password`      - 202, always the same generic body
 *   4. `POST /auth/reset-password`       - 200, no session, no cookie
 *
 * Paths match the `AUTH_ROUTES` registry entries exactly; the `api/v1` prefix is
 * applied once in `main.ts`. None of these handlers sets a cookie or puts a token
 * in a response body: a link can change state, but it can never sign someone in.
 */
@Controller("auth")
export class AccountLifecycleController {
  constructor(
    @Inject(VerificationService)
    private readonly verification: VerificationService,
    @Inject(PasswordRecoveryService)
    private readonly recovery: PasswordRecoveryService,
  ) {}

  @Post("verify-email")
  async verifyEmail(
    @Body() body: unknown,
    @Req() request: RequestLike,
    @Res({ passthrough: true }) response: MutableResponse,
  ): Promise<GenericAcceptedResponse> {
    return respond(await this.verification.verifyEmail(body, request), response);
  }

  @Post("resend-verification")
  async resendVerification(
    @Body() body: unknown,
    @Req() request: RequestLike,
    @Res({ passthrough: true }) response: MutableResponse,
  ): Promise<GenericAcceptedResponse> {
    return respond(await this.verification.resendVerification(body, request), response);
  }

  @Post("forgot-password")
  async forgotPassword(
    @Body() body: unknown,
    @Req() request: RequestLike,
    @Res({ passthrough: true }) response: MutableResponse,
  ): Promise<GenericAcceptedResponse> {
    return respond(await this.recovery.forgotPassword(body, request), response);
  }

  @Post("reset-password")
  async resetPassword(
    @Body() body: unknown,
    @Req() request: RequestLike,
    @Res({ passthrough: true }) response: MutableResponse,
  ): Promise<GenericAcceptedResponse> {
    return respond(await this.recovery.resetPassword(body, request), response);
  }
}

/**
 * Applies the result's status. An idempotent replay carries the status stored with
 * the original attempt, so a retry is indistinguishable from the first response.
 */
function respond(
  result: AccountLifecycleResult,
  response: MutableResponse,
): GenericAcceptedResponse {
  response.status(result.status);

  return result.body;
}
