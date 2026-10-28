import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import type {
  GuardianChallengeConsumedResponse,
  GuardianLinkRequestCancelledResponse,
  GuardianLinkRequestCreatedResponse,
  GuardianLinkRequestStatusResponse,
} from "@learnpassport/contracts";
import { AccessTokenGuard } from "../auth/access-token.guard";
import { AccountEligibilityGuard } from "./account-eligibility.guard";
import type { AuthorizationRequest } from "./authorization-context";
import { ProtectedRoute, RequirePermissions, RequireRoles } from "./authorization.decorators";
import { GuardianChallengeService } from "./guardian-challenge.service";
import { GuardianLinkService } from "./guardian-link.service";
import { PermissionsGuard } from "./permissions.guard";
import { RolesGuard } from "./roles.guard";

/**
 * Guardian-link invitation endpoints (Phase 4.2.5.1).
 *
 *   1. `POST   /guardian-links/requests`            - parent opens an invitation
 *   2. `GET    /guardian-links/requests/:requestId` - parent reads its own state
 *   3. `DELETE /guardian-links/requests/:requestId` - parent cancels it
 *   4. `POST   /guardian-links/challenges/consume`  - student redeems the secret
 *
 * Two different actors, two different guards. Creating, reading and cancelling an
 * invitation is a `PARENT` action (`guardian:link:request`); redeeming one is a
 * `STUDENT` action (`guardian:link:confirm`) and always targets the caller's own
 * profile. Neither role is sufficient on its own: the handlers resolve the caller's
 * own parent or student profile and refuse anything else, and the invitation row is
 * addressed by its owner.
 *
 * The response to (1) is the only place a raw secret appears. It is never logged and
 * never returned again; (2) reports state only.
 */
@Controller("guardian-links")
@UseGuards(AccessTokenGuard, AccountEligibilityGuard, RolesGuard, PermissionsGuard)
export class GuardianLinkController {
  constructor(
    @Inject(GuardianLinkService) private readonly links: GuardianLinkService,
    @Inject(GuardianChallengeService)
    private readonly challenges: GuardianChallengeService,
  ) {}

  @Post("requests")
  @RequireRoles("PARENT")
  @RequirePermissions("guardian:link:request")
  @ProtectedRoute("guardian-links.requests.create")
  createRequest(
    @Req() request: AuthorizationRequest,
  ): Promise<GuardianLinkRequestCreatedResponse> {
    return this.links.createRequest(request);
  }

  @Get("requests/:requestId")
  @RequireRoles("PARENT")
  @RequirePermissions("guardian:link:request")
  @ProtectedRoute("guardian-links.requests.read")
  readRequest(
    @Param("requestId") requestId: unknown,
    @Req() request: AuthorizationRequest,
  ): Promise<GuardianLinkRequestStatusResponse> {
    return this.links.readRequest(request, requestId);
  }

  @Delete("requests/:requestId")
  @RequireRoles("PARENT")
  @RequirePermissions("guardian:link:request")
  @ProtectedRoute("guardian-links.requests.cancel")
  cancelRequest(
    @Param("requestId") requestId: unknown,
    @Req() request: AuthorizationRequest,
  ): Promise<GuardianLinkRequestCancelledResponse> {
    return this.links.cancelRequest(request, requestId);
  }

  @Post("challenges/consume")
  // 200, not the POST default 201: nothing is created that the client addresses, and
  // a retried redemption must be indistinguishable from the first success.
  @HttpCode(HttpStatus.OK)
  @RequireRoles("STUDENT")
  @RequirePermissions("guardian:link:confirm")
  @ProtectedRoute("guardian-links.challenges.consume")
  consumeChallenge(
    @Body() body: unknown,
    @Req() request: AuthorizationRequest,
  ): Promise<GuardianChallengeConsumedResponse> {
    return this.challenges.consume(body, request);
  }
}
