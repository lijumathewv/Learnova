import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import { ApiException } from "../common/api-errors";
import { createRequestId } from "../common/request-context";
import type { AuthenticatedContext, AuthenticatedRequest } from "./authenticated-request";

/**
 * Injects the authenticated context a guard attached to the request.
 *
 * Reaching a handler without it is a wiring bug, not a client error, so it fails
 * closed with the standard 401 envelope instead of `undefined` in a service.
 */
export const CurrentAuth = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedContext => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    if (!request.auth) {
      throw ApiException.authenticationRequired(request.requestId ?? createRequestId());
    }

    return request.auth;
  },
);
