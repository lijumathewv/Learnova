import type { Env } from "./app-config.js";

export interface AiConfig {
  gatewayBaseUrl: string;
  gatewayApiKey: string;
  tutorModel: string;
}

export function resolveAiConfig(env: Env = process.env): AiConfig {
  const gatewayBaseUrl = env.AI_GATEWAY_BASE_URL?.trim();
  const gatewayApiKey = env.AI_GATEWAY_API_KEY?.trim();
  const tutorModel = env.AI_TUTOR_MODEL?.trim();

  if (!gatewayBaseUrl) {
    throw new Error("AI_GATEWAY_BASE_URL is required.");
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
    throw new Error("AI_GATEWAY_BASE_URL must not contain credentials, query parameters, or fragments.");
  }

  if (!gatewayApiKey) {
    throw new Error("AI_GATEWAY_API_KEY is required.");
  }

  if (!tutorModel) {
    throw new Error("AI_TUTOR_MODEL is required.");
  }

  return {
    gatewayBaseUrl: gatewayBaseUrl.replace(/\/+$/, ""),
    gatewayApiKey,
    tutorModel,
  };
}
