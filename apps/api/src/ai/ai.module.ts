import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AuthorizationModule } from "../authorization/authorization.module";
import { AiGatewayService } from "./ai-gateway.service";
import { AiTutorChatController } from "./ai-tutor-chat.controller";
import { AiTutorChatService } from "./ai-tutor-chat.service";
import { QualaiProvisioningService } from "./qualai-provisioning.service";

/**
 * AI Tutor integration.
 *
 * Routes AI requests through OmniRoute, which manages the primary model and its
 * fallback. Phase 4.3 adds the authenticated chat endpoint:
 *
 *   1. `POST /ai-tutor/chat` - send one student message and get one answer
 *
 * `AuthModule` supplies `AccessTokenGuard` and the durable idempotency ledger;
 * `AuthorizationModule` supplies the guard pipeline and the resource-level
 * services that prove the caller owns the student profile and holds AI tutoring
 * consent. Both dependencies point one way: neither module imports this one.
 */
@Module({
  imports: [AuthModule, AuthorizationModule],
  controllers: [AiTutorChatController],
  providers: [AiGatewayService, AiTutorChatService, QualaiProvisioningService],
  exports: [AiGatewayService],
})
export class AiModule {}
