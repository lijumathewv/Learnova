import type { Env } from "./app-config.js";

export interface AiConfig {
  gatewayBaseUrl: string;
  gatewayApiKey: string;
  tutorModel: string;
  qualaiBaseUrl: string | null;
  qualaiApiKey: string | null;
  qualaiProductSlug: string | null;
  managedMode: boolean;
}

export function resolveAiConfig(env: Env = process.env): AiConfig {
  const gatewayBaseUrl = env.AI_GATEWAY_BASE_URL?.trim() || null;
  const gatewayApiKey = env.AI_GATEWAY_API_KEY?.trim() || null;
  const tutorModel = env.AI_TUTOR_MODEL?.trim();
  const qualaiBaseUrl = env.QUALAI_BASE_URL?.trim() || null;
  const qualaiApiKey = env.QUALAI_AI_SERVICE_API_KEY?.trim() || null;
  const qualaiProductSlug = env.QUALAI_PRODUCT_SLUG?.trim() || null;
  const managedMode =
    env.AI_TUTOR_MANAGED_MODE?.trim().toLowerCase() === "qualai";
  if (managedMode && (!qualaiBaseUrl || !qualaiApiKey || !qualaiProductSlug)) {
    throw new Error(
      "QUALAI managed AI mode requires QUALAI_BASE_URL, QUALAI_AI_SERVICE_API_KEY and QUALAI_PRODUCT_SLUG.",
    );
  }

  if (!tutorModel) {
    throw new Error("AI_TUTOR_MODEL is required.");
  }

  if (!managedMode) {
    if (!gatewayBaseUrl) {
      throw new Error("AI_GATEWAY_BASE_URL is required.");
    }
    if (!gatewayApiKey) {
      throw new Error("AI_GATEWAY_API_KEY is required.");
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(gatewayBaseUrl);
    } catch {
      throw new Error("AI_GATEWAY_BASE_URL must be a valid URL.");
    }
    if (
      parsedUrl.protocol !== "https:" &&
      !(
        parsedUrl.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(parsedUrl.hostname) &&
        env.NODE_ENV !== "production"
      )
    ) {
      throw new Error(
        "AI_GATEWAY_BASE_URL must use HTTPS, except localhost in development.",
      );
    }
    if (parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
      throw new Error(
        "AI_GATEWAY_BASE_URL must not contain credentials, query parameters, or fragments.",
      );
    }
  }

  return {
    gatewayBaseUrl: gatewayBaseUrl?.replace(/\/+$/, "") ?? "",
    gatewayApiKey: gatewayApiKey ?? "",
    tutorModel,
    qualaiBaseUrl: qualaiBaseUrl?.replace(/\/+$/, "") ?? null,
    qualaiApiKey,
    qualaiProductSlug,
    managedMode,
  };
}
