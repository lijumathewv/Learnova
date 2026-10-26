import { Injectable } from "@nestjs/common";
import { resolveAuthConfig, type AuthConfig } from "../common/auth-config";

/**
 * Process-wide authentication configuration.
 *
 * Reading the environment happens once, in the constructor. An invalid or
 * weakening value throws here, which stops the application during start-up
 * instead of failing a request later.
 */
@Injectable()
export class AuthConfigService {
  readonly config: AuthConfig;

  constructor() {
    this.config = resolveAuthConfig();
  }
}
