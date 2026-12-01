import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import {
  parseAiTutorChatRequest,
  parseIdempotencyKey,
  serializeAiTutorChatResponse,
  type AiTutorChatResponse,
} from "@learnpassport/contracts";
import { AI_TUTOR_MESSAGES, ApiException } from "../common/api-errors";
import { resolveTrustedProxyConfig } from "../common/app-config";
import { readHeader, resolveRequestContext } from "../common/request-context";
import { PrismaService } from "../prisma/prisma.service";
import { RegistrationIdempotencyService } from "../auth/registration-idempotency.service";
import {
  AuthorizationContextService,
  assertAccountEligible,
} from "../authorization/authorization-context.service";
import type { AuthorizationRequest } from "../authorization/authorization-context";
import { ResourceAuthorizationService } from "../authorization/resource-authorization.service";
import { AiGatewayService } from "./ai-gateway.service";
import type { AiMessage } from "./ai-gateway.types";
import { resolveAiTutorConfig } from "./ai-tutor-config";

const CHAT_ROUTE = "ai-tutor.chat.create";

/** Idempotency scope is bound to the authenticated student, not just the key. */
function aiTutorChatScope(userId: string): string {
  const scope = `ai-tutor.chat.create.${userId}`;

  // The database CHECK allows at most 100 characters; a UUID scope is 47.
  if (scope.length > 100) {
    throw new Error("ai-tutor.chat.create scope exceeds the IdempotencyKey bound.");
  }

  return scope;
}

/**
 * Authenticated AI Tutor chat (Phase 4.3).
 *
 * Persists conversation history and token usage, but never reserves, charges or
 * mutates student credits: student credit billing is disabled and `credits`
 * stays null. The only writes are `AiTutorConversation`, `AiTutorMessage` and
 * `AiTutorUsage`, all inside one transaction together with the idempotency row.
 */
@Injectable()
export class AiTutorChatService {
  private readonly hops = resolveTrustedProxyConfig().hops;
  private readonly config = resolveAiTutorConfig();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthorizationContextService)
    private readonly context: AuthorizationContextService,
    @Inject(ResourceAuthorizationService)
    private readonly resources: ResourceAuthorizationService,
    @Inject(AiGatewayService) private readonly gateway: AiGatewayService,
    @Inject(RegistrationIdempotencyService)
    private readonly idempotency: RegistrationIdempotencyService,
  ) {}

  async listConversations(request: AuthorizationRequest): Promise<unknown[]> {
    const profile = await this.studentProfile(request);
    const rows = await this.prisma.aiTutorConversation.findMany({
      where: { studentProfileId: profile.id },
      orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
      select: { id: true, createdAt: true, updatedAt: true },
    });
    return rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async getConversation(
    conversationId: string,
    request: AuthorizationRequest,
  ): Promise<unknown> {
    const profile = await this.studentProfile(request);
    await this.requireOwnedConversation(
      profile.id,
      conversationId,
      resolveRequestContext(request, this.hops).requestId,
    );
    const conversation = await this.prisma.aiTutorConversation.findUnique({
      where: { id: conversationId },
      select: {
        id: true,
        createdAt: true,
        updatedAt: true,
        messages: {
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true, role: true, content: true, createdAt: true },
        },
      },
    });
    if (!conversation) {
      throw ApiException.notFound(resolveRequestContext(request, this.hops).requestId);
    }
    return {
      id: conversation.id,
      createdAt: conversation.createdAt.toISOString(),
      updatedAt: conversation.updatedAt.toISOString(),
      messages: conversation.messages.map((message) => ({
        id: message.id,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt.toISOString(),
      })),
    };
  }

  private async studentProfile(request: AuthorizationRequest): Promise<{ id: string }> {
    await this.context.resolve(request);
    return this.resources.requireStudentProfile(request, CHAT_ROUTE);
  }

  async chat(body: unknown, request: AuthorizationRequest): Promise<AiTutorChatResponse> {
    const context = resolveRequestContext(request, this.hops);
    const actor = await this.context.resolve(request);

    // Account state and email verification are checked before the body is read so
    // an ineligible account cannot probe validation details either.
    assertAccountEligible(actor, context.requestId);

    const parsed = parseAiTutorChatRequest(body);

    if (!parsed.ok) {
      throw ApiException.validation(context.requestId, parsed.errors);
    }

    // The contract accepts up to 8000 characters; the runtime limit may be lower.
    if (parsed.value.message.length > this.config.maxMessageChars) {
      throw ApiException.validation(context.requestId, [
        {
          field: "message",
          message: `Keep the message under ${this.config.maxMessageChars} characters.`,
        },
      ]);
    }

    const key = parseIdempotencyKey(readHeader(request, "idempotency-key"));

    if (!key.ok) {
      throw ApiException.validation(context.requestId, key.errors);
    }

    const profile = await this.resources.requireStudentProfile(request, CHAT_ROUTE);

    await this.requireAiTutorConsent(profile.id, context.requestId);

    const scope = aiTutorChatScope(actor.userId);

    const reservation = await this.idempotency.reserve({
      scope,
      key: key.value,
      requestHash: this.idempotency.fingerprint(scope, {
        message: parsed.value.message,
        conversationId: parsed.value.conversationId ?? null,
      }),
    });

    if (reservation.status === "REPLAY") {
      return reservation.responseBody as AiTutorChatResponse;
    }

    if (reservation.status === "REUSED") {
      throw ApiException.idempotencyConflict(
        context.requestId,
        "REUSED",
        AI_TUTOR_MESSAGES.idempotencyReused,
      );
    }

    if (reservation.status === "IN_PROGRESS") {
      throw ApiException.idempotencyConflict(
        context.requestId,
        "IN_PROGRESS",
        AI_TUTOR_MESSAGES.idempotencyInProgress,
      );
    }

    try {
      return await this.chatWithin({
        reservationId: reservation.recordId,
        studentProfileId: profile.id,
        grade: profile.grade,
        preferredLanguage: profile.preferredLanguage,
        message: parsed.value.message,
        conversationId: parsed.value.conversationId,
        requestId: context.requestId,
      });
    } catch (error) {
      // The reservation must not keep a lock on a request that produced nothing.
      await this.idempotency.release(reservation.recordId);
      throw error;
    }
  }

  /**
   * Runs the chat after the idempotency reservation is held.
   *
   * Only this method writes AI Tutor rows; `chat` wraps it and releases the
   * reservation when any step throws. Nothing here touches `StudentCreditWallet`
   * or `StudentCreditTransaction`: billing is disabled, so `creditsCharged` is
   * recorded as 0 and no wallet row is reserved.
   */
  private async chatWithin(input: {
    reservationId: string;
    studentProfileId: string;
    grade: number;
    preferredLanguage: string;
    message: string;
    conversationId?: string;
    requestId: string;
  }): Promise<AiTutorChatResponse> {
    const ownedConversationId = input.conversationId
      ? await this.requireOwnedConversation(
          input.studentProfileId,
          input.conversationId,
          input.requestId,
        )
      : null;

    const history = ownedConversationId
      ? await this.loadHistory(ownedConversationId)
      : [];

    const messages: AiMessage[] = [
      {
        role: "system",
        content:
          `You are a LearnPassport AI tutor for a student in grade ${input.grade} ` +
          `who prefers ${input.preferredLanguage}. Explain clearly, encourage the ` +
          `student to think, and never ask for personal contact details.`,
      },
      ...history,
      { role: "user", content: input.message },
    ];

    // The gateway call happens before any write: a failed completion must leave
    // no half-written conversation behind, and the reservation is released by
    // `chat` so the student can retry with the same key.
    const qualaiMapping = await this.prisma.qualaiStudentMapping.findUnique({
      where: { studentProfileId: input.studentProfileId },
      select: { externalRef: true, status: true, qualaiOrganizationId: true },
    });
    const qualaiManagedMode =
      process.env.AI_TUTOR_MANAGED_MODE?.trim().toLowerCase() === "qualai";
    if (
      qualaiManagedMode &&
      (
        !qualaiMapping ||
        qualaiMapping.status !== "COMPLETED" ||
        !qualaiMapping.qualaiOrganizationId
      )
    ) {
      throw ApiException.of(
        HttpStatus.SERVICE_UNAVAILABLE,
        "SERVICE_UNAVAILABLE",
        "The AI Tutor is temporarily unavailable. Please try again shortly.",
        input.requestId,
        { headers: { "Retry-After": "5" } },
      );
    }
    const completion = await this.callGateway(
      messages,
      input.requestId,
      qualaiMapping?.externalRef,
      input.reservationId,
    );

    const response = await this.prisma.$transaction(async (tx) => {
      const conversationId =
        ownedConversationId ??
        (
          await tx.aiTutorConversation.create({
            data: { studentProfileId: input.studentProfileId },
            select: { id: true },
          })
        ).id;

      // `updatedAt` is the conversation's last-activity stamp and the ordering
      // column of `(studentProfileId, updatedAt)`, so reuse must bump it.
      if (ownedConversationId) {
        await tx.aiTutorConversation.update({
          where: { id: conversationId },
          data: { updatedAt: new Date() },
          select: { id: true },
        });
      }

      await tx.aiTutorMessage.create({
        data: { conversationId, role: "USER", content: input.message },
        select: { id: true },
      });

      const reply = await tx.aiTutorMessage.create({
        data: { conversationId, role: "ASSISTANT", content: completion.content },
        select: { id: true },
      });

      await tx.aiTutorUsage.create({
        data: {
          // One row per completion; the uuid also gives staff a stable handle for
          // reconciliation without exposing the student's conversation id.
          requestId: randomUUID(),
          conversationId,
          studentProfileId: input.studentProfileId,
          status: "COMPLETED",
          model: completion.model,
          promptTokens: completion.usage?.promptTokens ?? null,
          completionTokens: completion.usage?.completionTokens ?? null,
          totalTokens: completion.usage?.totalTokens ?? null,
          creditsCharged:
            completion.billing?.settledCredits ?? 0,
        },
        select: { id: true },
      });

      const body = serializeAiTutorChatResponse({
        conversationId,
        messageId: reply.id,
        reply: completion.content,
        usage: completion.usage,
        credits:
          completion.billing?.settledCredits != null &&
          completion.billing?.walletBalanceCredits != null
            ? {
                creditsCharged: completion.billing.settledCredits,
                creditsRemaining: completion.billing.walletBalanceCredits,
              }
            : null,
      });

      // The response commits with the rows it describes, so a replay can only
      // ever return a message id that really exists.
      await this.idempotency.completeInTransaction(tx, input.reservationId, 200, {
        ...body,
      });

      return body;
    });

    return response;
  }

  /**
   * Resolves a client-supplied conversation id against the caller's profile.
   *
   * A conversation owned by another student must be indistinguishable from one
   * that does not exist, so both cases answer 404 with no ownership detail.
   */
  private async requireOwnedConversation(
    studentProfileId: string,
    conversationId: string,
    requestId: string,
  ): Promise<string> {
    const conversation = await this.prisma.aiTutorConversation.findFirst({
      where: { id: conversationId, studentProfileId },
      select: { id: true },
    });

    if (!conversation) {
      throw ApiException.notFound(requestId);
    }

    return conversation.id;
  }

  /**
   * Reads the newest `contextMessages` rows and restores chronological order.
   *
   * Bounded in SQL by `take` so a long conversation cannot grow the prompt
   * without limit.
   */
  private async loadHistory(conversationId: string): Promise<AiMessage[]> {
    const rows = await this.prisma.aiTutorMessage.findMany({
      where: { conversationId },
      // Both rows of one turn are written by the same transaction, and
      // `AiTutorMessage.createdAt` defaults to `CURRENT_TIMESTAMP` (the
      // transaction timestamp), so `createdAt` alone cannot order a USER
      // message before its ASSISTANT reply. The `role` enum is declared
      // USER, ASSISTANT, so `desc` yields reverse-chronological order
      // (reply first) that the `reverse()` below turns back into a prompt.
      orderBy: [{ createdAt: "desc" }, { role: "desc" }],
      take: this.config.contextMessages,
      select: { role: true, content: true },
    });

    return rows.reverse().map((row) => ({
      role: row.role === "USER" ? "user" : "assistant",
      content: row.content,
    }));
  }

  /**
   * Requires an active, verified guardian relationship with `AI_TUTORING`
   * consent. A student may hold many consent rows; one current grant is enough.
   */
  private async requireAiTutorConsent(
    studentProfileId: string,
    requestId: string,
  ): Promise<void> {
    const consent = await this.prisma.guardianConsentRecord.findFirst({
      where: {
        studentProfileId,
        purpose: "AI_TUTORING",
        status: "GRANTED",
        revokedAt: null,
        relationship: {
          status: "ACTIVE",
          verificationStatus: "VERIFIED",
          verifiedAt: { not: null },
          revokedAt: null,
        },
      },
      orderBy: { recordedAt: "desc" },
      select: { id: true },
    });

    if (!consent) {
      throw ApiException.forbidden(requestId);
    }
  }

  /**
   * Calls the gateway and maps every failure onto one content-free 503.
   *
   * Provider errors can contain model names, upstream URLs or partial prompts;
   * none of that is safe to return to a student, so the cause is dropped here.
   */
  private async callGateway(
    messages: AiMessage[],
    requestId: string,
    organizationExternalRef?: string,
    idempotencyKey?: string,
  ): Promise<Awaited<ReturnType<AiGatewayService["complete"]>>> {
    try {
      return await this.gateway.complete({
        messages,
        maxTokens: this.config.maxOutputTokens,
        organizationExternalRef,
        idempotencyKey,
      });
    } catch {
      throw ApiException.of(
        HttpStatus.SERVICE_UNAVAILABLE,
        "SERVICE_UNAVAILABLE",
        AI_TUTOR_MESSAGES.unavailable,
        requestId,
        { headers: { "retry-after": "5" } },
      );
    }
  }
}
