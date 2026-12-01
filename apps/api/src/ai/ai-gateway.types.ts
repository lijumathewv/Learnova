export type AiMessageRole = "system" | "user" | "assistant";

export interface AiMessage {
  role: AiMessageRole;
  content: string;
}

export interface AiCompletionRequest {
  messages: AiMessage[];
  maxTokens?: number;
  temperature?: number;
  organizationExternalRef?: string;
  idempotencyKey?: string;
}

export interface AiTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface AiCompletionResult {
  content: string;
  model: string;
  finishReason: string | null;
  usage: AiTokenUsage | null;
  billing?: {
    charged: boolean;
    settlementStatus: string | null;
    settledCredits: number | null;
    walletBalanceCredits: number | null;
  } | null;
}

export interface OmniRouteChatResponse {
  model: string;
  choices: Array<{
    index: number;
    finish_reason: string | null;
    message: {
      role: string;
      content: string | null;
      reasoning_content?: string | null;
    };
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}
