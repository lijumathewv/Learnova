import {
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from "@nestjs/common";
import type { ApiErrorBody, ApiErrorCode } from "@learnpassport/contracts";
import { createApiError } from "@learnpassport/contracts";
import { ApiException, REGISTRATION_MESSAGES } from "./api-errors";
import {
  createRequestId,
  resolveRequestId,
  type RequestLike,
  type ResponseLike,
} from "./request-context";

interface WritableResponse extends ResponseLike {
  status(code: number): { send(body: unknown): unknown };
}

interface RenderedError {
  status: number;
  body: ApiErrorBody;
  headers?: Record<string, string>;
}

interface FallbackError {
  code: ApiErrorCode;
  message: string;
  field?: string;
}

/**
 * Fallbacks for framework-generated exceptions (body parser, routing).
 *
 * The original exception message is never forwarded: the JSON parser echoes
 * fragments of the offending body, and routing errors name internal handlers.
 */
const HTTP_FALLBACK_ERRORS: Record<number, FallbackError> = {
  [HttpStatus.BAD_REQUEST]: {
    code: "VALIDATION_FAILED",
    message: REGISTRATION_MESSAGES.validation,
    field: "body",
  },
  [HttpStatus.UNAUTHORIZED]: {
    code: "FORBIDDEN",
    message: "Authentication is required.",
  },
  [HttpStatus.FORBIDDEN]: {
    code: "FORBIDDEN",
    message: "You do not have access to this resource.",
  },
  [HttpStatus.NOT_FOUND]: { code: "NOT_FOUND", message: "Resource not found." },
  [HttpStatus.METHOD_NOT_ALLOWED]: {
    code: "NOT_FOUND",
    message: "Method not allowed for this resource.",
  },
  [HttpStatus.PAYLOAD_TOO_LARGE]: {
    code: "VALIDATION_FAILED",
    message: "Request body is too large.",
    field: "body",
  },
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: {
    code: "VALIDATION_FAILED",
    message: "Content-Type must be application/json.",
    field: "content-type",
  },
  [HttpStatus.TOO_MANY_REQUESTS]: {
    code: "RATE_LIMITED",
    message: REGISTRATION_MESSAGES.rateLimited,
  },
};

/**
 * Renders every failure as the shared `{ code, message, requestId, details? }`
 * envelope.
 *
 * Security rules enforced here:
 * - a 5xx never forwards the exception message (database or driver text can leak
 *   schema details), so unhandled errors collapse to a generic body;
 * - request bodies and headers are never logged;
 * - headers attached to an `ApiException` (for example `Retry-After`) survive.
 */
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger("ApiErrorFilter");

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<WritableResponse>();
    const request = http.getRequest<RequestLike | undefined>();
    const requestId = request
      ? request.requestId ?? resolveRequestId(request)
      : createRequestId();

    const rendered = this.render(exception, requestId);

    if (rendered.status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(
        `${describeRequest(request)} -> ${rendered.status} ${rendered.body.code} requestId=${requestId}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    } else if (rendered.status === HttpStatus.TOO_MANY_REQUESTS) {
      this.logger.warn(
        `${describeRequest(request)} -> 429 RATE_LIMITED requestId=${requestId}`,
      );
    }

    for (const [name, value] of Object.entries(rendered.headers ?? {})) {
      response.setHeader(name, value);
    }

    response.setHeader("x-request-id", requestId);
    response.status(rendered.status).send(rendered.body);
  }

  private render(exception: unknown, requestId: string): RenderedError {
    if (exception instanceof ApiException) {
      return {
        status: exception.getStatus(),
        body: exception.body,
        headers: exception.headers,
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const fallback = HTTP_FALLBACK_ERRORS[status];

      if (fallback) {
        return {
          status,
          body: createApiError(
            fallback.code,
            fallback.message,
            requestId,
            fallback.field
              ? [{ field: fallback.field, message: fallback.message }]
              : undefined,
          ),
        };
      }
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: createApiError(
        "INTERNAL_ERROR",
        REGISTRATION_MESSAGES.internal,
        requestId,
      ),
    };
  }
}

/** Method and path only: query strings and bodies are never logged. */
function describeRequest(request: RequestLike | undefined): string {
  if (!request) {
    return "request";
  }

  const path = (request.url ?? "").split("?")[0] || "/";

  return `${request.method ?? "?"} ${path}`;
}
