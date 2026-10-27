import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { AuthorizationContextService, assertAccountEligible, requestIdOf } from "./authorization-context.service";
import type { AuthorizationRequest } from "./authorization-context";

/**
 * Second gate of the protected pipeline (Phase 4.2.5).
 *
 * `AccessTokenGuard` answers "is there a live session?". This guard answers "may
 * this account use protected routes at all?", reading the answer from `User`
 * rather than from the token: disabled, suspended, unverified and
 * pending-verification accounts are refused with the same error codes the
 * sign-in flow already uses, so a client has one vocabulary for account state.
 *
 * It runs before the role and permission guards so an ineligible account is
 * never told which role it is missing.
 */
@Injectable()
export class AccountEligibilityGuard implements CanActivate {
  constructor(
    @Inject(AuthorizationContextService)
    private readonly context: AuthorizationContextService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthorizationRequest>();
    const actor = await this.context.resolve(request);

    assertAccountEligible(actor, requestIdOf(request));

    return true;
  }
}
