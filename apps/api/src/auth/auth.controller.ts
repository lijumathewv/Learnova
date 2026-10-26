import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  AUTH_REFRESH_COOKIE_NAME,
  type LogoutResponse,
  type RefreshResponse,
  type UserResponse,
} from "@learnpassport/contracts";
import { ApiException } from "../common/api-errors";
import { readCookie } from "../common/cookies";
import { createRequestId, type RequestLike } from "../common/request-context";
import { AccessTokenGuard } from "./access-token.guard";
import { AuthCookieService, type CookieResponse } from "./auth-cookie.service";
import { AuthUserService } from "./auth-user.service";
import type {
  AuthenticatedContext,
  AuthenticatedRequest,
} from "./authenticated-request";
import { CurrentAuth } from "./current-auth.decorator";
import { LoginService } from "./login.service";
import { LogoutService } from "./logout.service";
import type { RefreshResult } from "./refresh.service";
import { RefreshService } from "./refresh.service";

/**
 * Sign-in, session and sign-out endpoints.
 *
 * Paths match the `AUTH_ROUTES` registry entries exactly; the global `api/v1`
 * prefix is applied once, in `main.ts`.
 *
 * Transport split: a WEB caller receives `HttpOnly` cookies and **no token in the
 * response body**, a MOBILE caller receives a `MobileTokenPair` and no cookies.
 *
 * The dependency tokens are explicit because the dev runner transpiles with
 * esbuild, which emits no `design:paramtypes` metadata.
 */
@Controller("auth")
export class AuthController {
  constructor(
    @Inject(LoginService) private readonly login: LoginService,
    @Inject(RefreshService) private readonly refresh: RefreshService,
    @Inject(LogoutService) private readonly logoutService: LogoutService,
    @Inject(AuthCookieService) private readonly cookies: AuthCookieService,
    @Inject(AuthUserService) private readonly users: AuthUserService,
  ) {}

  @Post("login")
  @HttpCode(HttpStatus.OK)
  async signIn(
    @Body() body: unknown,
    @Req() request: RequestLike,
    @Res({ passthrough: true }) response: CookieResponse,
  ) {
    const result = await this.login.login(body, request);

    if (result.cookies) {
      this.cookies.apply(response, request, result.cookies);
    }

    return result.body;
  }

  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  async rotate(
    @Body() body: unknown,
    @Req() request: RequestLike,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<RefreshResponse> {
    const result: RefreshResult = await this.refresh.refresh(body, {
      request,
      cookieRefreshToken: readCookie(request, AUTH_REFRESH_COOKIE_NAME),
    });

    if (result.cookies) {
      this.cookies.apply(response, request, result.cookies);
    }

    return result.body;
  }

  @Get("me")
  @UseGuards(AccessTokenGuard)
  async me(@CurrentAuth() auth: AuthenticatedContext): Promise<UserResponse> {
    const user = await this.users.loadPublicUser(auth.userId);

    if (!user) {
      throw ApiException.sessionInvalid(createRequestId());
    }

    return { user };
  }

  @Post("logout")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AccessTokenGuard)
  async signOut(
    @CurrentAuth() auth: AuthenticatedContext,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<LogoutResponse> {
    const result = await this.logoutService.logout({
      auth,
      body,
      request,
      allDevices: false,
    });

    this.cookies.clear(response);

    return result.body;
  }

  @Post("logout-all")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AccessTokenGuard)
  async signOutEverywhere(
    @CurrentAuth() auth: AuthenticatedContext,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<LogoutResponse> {
    const result = await this.logoutService.logout({
      auth,
      body: undefined,
      request,
      allDevices: true,
    });

    this.cookies.clear(response);

    return result.body;
  }
}
