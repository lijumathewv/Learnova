import {
  Get,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { AiTutorChatResponse } from "@learnpassport/contracts";
import { AccessTokenGuard } from "../auth/access-token.guard";
import { AccountEligibilityGuard } from "../authorization/account-eligibility.guard";
import type { AuthorizationRequest } from "../authorization/authorization-context";
import {
  ProtectedRoute,
  RequirePermissions,
  RequireRoles,
} from "../authorization/authorization.decorators";
import { PermissionsGuard } from "../authorization/permissions.guard";
import { RolesGuard } from "../authorization/roles.guard";
import { AiTutorChatService } from "./ai-tutor-chat.service";
import { QualaiProvisioningService } from "./qualai-provisioning.service";

/**
 * AI Tutor chat endpoint (Phase 4.3).
 *
 * `POST /ai-tutor/chat` runs the full protected pipeline: `AccessTokenGuard`
 * (live session) -> `AccountEligibilityGuard` (account state) -> `RolesGuard`
 * (STUDENT, read from the database) -> `PermissionsGuard` (`student:ai:use`)
 * -> ownership, consent and idempotency checks in `AiTutorChatService`.
 *
 * The student is resolved from the session; there is no user, profile or
 * conversation owner id in the body. An `Idempotency-Key` header is required
 * because a retried send must replay the first answer instead of creating a
 * second conversation/message pair.
 *
 * The handler answers 200, not the POST default 201: the client addresses the
 * conversation it already knows, and a replay must look identical to the first
 * success.
 */
@Controller("ai-tutor")
@UseGuards(AccessTokenGuard, AccountEligibilityGuard, RolesGuard, PermissionsGuard)
export class AiTutorChatController {
  constructor(
    @Inject(AiTutorChatService) private readonly chatService: AiTutorChatService,
    @Inject(QualaiProvisioningService)
    private readonly qualaiProvisioning: QualaiProvisioningService,
  ) {}

  @Get("qualai-status")
  @RequireRoles("STUDENT")
  @RequirePermissions("student:ai:use")
  @ProtectedRoute("ai-tutor.qualai-status")
  qualaiStatus(@Req() request: AuthorizationRequest): Promise<unknown> {
    return this.qualaiProvisioning.status(request);
  }

  @Get("conversations")
  @RequireRoles("STUDENT")
  @RequirePermissions("student:ai:use")
  @ProtectedRoute("ai-tutor.conversations.list")
  conversations(@Req() request: AuthorizationRequest): Promise<unknown[]> {
    return this.chatService.listConversations(request);
  }

  @Get("conversations/:conversationId")
  @RequireRoles("STUDENT")
  @RequirePermissions("student:ai:use")
  @ProtectedRoute("ai-tutor.conversations.read")
  conversation(
    @Param("conversationId") conversationId: string,
    @Req() request: AuthorizationRequest,
  ): Promise<unknown> {
    return this.chatService.getConversation(conversationId, request);
  }

  @Post("qualai-provision")
  @HttpCode(HttpStatus.OK)
  @RequireRoles("STUDENT")
  @RequirePermissions("student:ai:use")
  @ProtectedRoute("ai-tutor.qualai-provision")
  qualaiProvision(@Req() request: AuthorizationRequest): Promise<unknown> {
    return this.qualaiProvisioning.provision(request);
  }

  @Post("chat")
  @HttpCode(HttpStatus.OK)
  @RequireRoles("STUDENT")
  @RequirePermissions("student:ai:use")
  @ProtectedRoute("ai-tutor.chat.create")
  chat(
    @Body() body: unknown,
    @Req() request: AuthorizationRequest,
  ): Promise<AiTutorChatResponse> {
    return this.chatService.chat(body, request);
  }
}
