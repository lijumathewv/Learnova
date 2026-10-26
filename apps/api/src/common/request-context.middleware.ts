import { Injectable, type NestMiddleware } from "@nestjs/common";
import { resolveTrustedProxyConfig } from "./app-config";
import {
  resolveClientIp,
  resolveRequestId,
  type RequestLike,
  type ResponseLike,
} from "./request-context";

/**
 * Attaches a request id and the resolved client IP to every request and echoes
 * the request id back through `x-request-id`.
 *
 * IP resolution lives here (not in a guard) so the rate limiter and the audit
 * trail share one trusted value per request.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  private readonly hops = resolveTrustedProxyConfig().hops;

  use(
    request: RequestLike,
    response: ResponseLike,
    next: (error?: unknown) => void,
  ): void {
    const requestId = resolveRequestId(request);

    request.requestId = requestId;
    request.clientIp = resolveClientIp(request, this.hops);

    try {
      response.setHeader("x-request-id", requestId);
    } catch {
      // Header already sent (for example a streamed response): ignore.
    }

    next();
  }
}
