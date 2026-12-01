import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { resolveAiConfig, type AiConfig } from "../common/ai-config";
import type {
  AiCompletionRequest,
  AiCompletionResult,
  OmniRouteChatResponse,
} from "./ai-gateway.types";

@Injectable()
export class AiGatewayService {
  private readonly config: AiConfig;

  constructor() {
    this.config = resolveAiConfig();
  }

  async complete(request: AiCompletionRequest): Promise<AiCompletionResult> {
    if (
      !request.messages.length ||
      request.messages.some(
        (message) =>
          !["system", "user", "assistant"].includes(message.role) ||
          typeof message.content !== "string" ||
          !message.content.trim(),
      )
    ) {
      throw new Error("AI completion requires valid, non-empty messages.");
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);

    try {
      if (this.config.managedMode) {
        if (!request.organizationExternalRef) {
          throw new ServiceUnavailableException(
            "AI tutor is temporarily unavailable.",
          );
        }
        const qualaiBaseUrl = this.config.qualaiBaseUrl;
        const qualaiApiKey = this.config.qualaiApiKey;
        if (!qualaiBaseUrl || !qualaiApiKey) {
          throw new ServiceUnavailableException(
            "AI tutor is temporarily unavailable.",
          );
        }
        const response = await fetch(
          `${qualaiBaseUrl}/api/v1/ai/chat`,
          {
            method: "POST",
            headers: {
              "X-QualAI-Key": qualaiApiKey,
              "X-Organization-Ref": request.organizationExternalRef,
              "Idempotency-Key": request.idempotencyKey ?? "",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              messages: request.messages,
              max_output_tokens: request.maxTokens ?? 1024,
              temperature: request.temperature ?? 0.7,
              idempotency_key: request.idempotencyKey ?? null,
            }),
            signal: controller.signal,
          },
        );
        if (!response.ok) {
          throw new ServiceUnavailableException(
            "AI tutor is temporarily unavailable.",
          );
        }
        const data = await response.json() as {
          provider?: string;
          model?: string;
          response?: { text?: string; finish_reason?: string | null };
          usage?: {
            source?: string;
            input_tokens?: number;
            output_tokens?: number;
            total_tokens?: number;
          } | null;
          billing?: {
            charged?: boolean;
            settlement_status?: string | null;
            settled_credits?: number | null;
            wallet_balance_credits?: number | null;
          } | null;
        };
        if (
          typeof data.response?.text !== "string" ||
          !data.response.text.trim()
        ) {
          throw new ServiceUnavailableException(
            "AI tutor returned an invalid response.",
          );
        }
        const usage = data.usage;
        return {
          content: data.response.text,
          model: data.model ?? this.config.tutorModel,
          finishReason: data.response.finish_reason ?? null,
          usage:
            usage &&
            typeof usage.input_tokens === "number" &&
            typeof usage.output_tokens === "number" &&
            typeof usage.total_tokens === "number" &&
            Number.isSafeInteger(usage.input_tokens) &&
            Number.isSafeInteger(usage.output_tokens) &&
            Number.isSafeInteger(usage.total_tokens) &&
            usage.input_tokens >= 0 &&
            usage.output_tokens >= 0 &&
            usage.total_tokens >= 0
              ? {
                  promptTokens: usage.input_tokens,
                  completionTokens: usage.output_tokens,
                  totalTokens: usage.total_tokens,
                }
              : null,
          billing:
            data.billing
              ? {
                  charged: data.billing.charged === true,
                  settlementStatus: data.billing.settlement_status ?? null,
                  settledCredits:
                    typeof data.billing.settled_credits === "number"
                      ? data.billing.settled_credits
                      : null,
                  walletBalanceCredits:
                    typeof data.billing.wallet_balance_credits === "number"
                      ? data.billing.wallet_balance_credits
                      : null,
                }
              : null,
        };
      }
      const response = await fetch(
        `${this.config.gatewayBaseUrl}/chat/completions`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.config.gatewayApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: this.config.tutorModel,
            messages: request.messages,
            max_tokens: request.maxTokens ?? 1024,
            temperature: request.temperature ?? 0.7,
            stream: false,
          }),
          signal: controller.signal,
        },
      );

      if (!response.ok) {
        // Do not expose provider responses, which may contain sensitive data.
        throw new ServiceUnavailableException(
          "AI tutor is temporarily unavailable.",
        );
      }

      const data: OmniRouteChatResponse = await response.json();

      const choice = data.choices?.[0];

      if (
        !choice ||
        typeof choice.message?.content !== "string" ||
        typeof data.model !== "string"
      ) {
        throw new ServiceUnavailableException(
          "AI tutor returned an invalid response.",
        );
      }

      const usage = data.usage;

      return {
        content: choice.message.content,
        model: data.model,
        finishReason: choice.finish_reason ?? null,
        usage:
          usage &&
          Number.isSafeInteger(usage.prompt_tokens) &&
          Number.isSafeInteger(usage.completion_tokens) &&
          Number.isSafeInteger(usage.total_tokens) &&
          usage.prompt_tokens >= 0 &&
          usage.completion_tokens >= 0 &&
          usage.total_tokens >= 0
            ? {
                promptTokens: usage.prompt_tokens,
                completionTokens: usage.completion_tokens,
                totalTokens: usage.total_tokens,
              }
            : null,
      };
    } catch {
      // Avoid leaking API keys, prompt contents, or provider error details.
      throw new ServiceUnavailableException(
        "AI tutor is temporarily unavailable.",
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}
