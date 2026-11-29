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
