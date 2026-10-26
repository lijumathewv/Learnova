import { Body, Controller, Inject, Post, Req, Res } from "@nestjs/common";
import type { RegistrationAcceptedResponse } from "@learnpassport/contracts";
import type { RequestLike } from "../common/request-context";
import {
  RegistrationService,
  type RegistrationResult,
} from "./registration.service";

/**
 * The minimal response surface the controller needs.
 *
 * Kept structural instead of importing `@types/express`: Nest's
 * `@Res({ passthrough: true })` accepts any object exposing `status()`, and the
 * body is still serialized by the framework.
 */
interface MutableResponse {
  status(code: number): unknown;
}

/**
 * Public registration endpoints.
 *
 * Paths match the `AUTH_ROUTES` registry entries exactly; the global `api/v1`
 * prefix is applied once, in `main.ts`. The role is bound to the route, so a
 * request cannot choose its own role.
 *
 * No endpoint sets a cookie, issues a token or returns a user object.
 *
 * The dependency token is explicit (see `RegistrationService` for why): the dev
 * runner transpiles with esbuild, which does not emit `design:paramtypes`.
 */
@Controller("auth/register")
export class RegistrationController {
  constructor(
    @Inject(RegistrationService)
    private readonly registration: RegistrationService,
  ) {}

  @Post("student")
  async registerStudent(
    @Body() body: unknown,
    @Req() request: RequestLike,
    @Res({ passthrough: true }) response: MutableResponse,
  ): Promise<RegistrationAcceptedResponse> {
    return respond(await this.registration.registerStudent(body, request), response);
  }

  @Post("teacher")
  async registerTeacher(
    @Body() body: unknown,
    @Req() request: RequestLike,
    @Res({ passthrough: true }) response: MutableResponse,
  ): Promise<RegistrationAcceptedResponse> {
    return respond(await this.registration.registerTeacher(body, request), response);
  }

  @Post("parent")
  async registerParent(
    @Body() body: unknown,
    @Req() request: RequestLike,
    @Res({ passthrough: true }) response: MutableResponse,
  ): Promise<RegistrationAcceptedResponse> {
    return respond(await this.registration.registerParent(body, request), response);
  }
}

/**
 * Applies the result's status. An idempotent replay carries the status stored
 * with the original attempt, so a retry is indistinguishable from the first
 * response.
 */
function respond(
  result: RegistrationResult,
  response: MutableResponse,
): RegistrationAcceptedResponse {
  response.status(result.status);

  return result.body;
}
