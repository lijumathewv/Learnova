import { Injectable } from "@nestjs/common";
import { resolveGuardianConfig, type GuardianConfig } from "../common/guardian-config";

/**
 * Process-wide guardian-link configuration (Phase 4.2.5.1).
 *
 * Reading the environment happens once, in the constructor. An invalid value (an
 * unusable TTL, an unparsable consent-policy allowlist, an in-memory throttle in
 * production) throws here and stops the application during start-up instead of
 * failing a request later.
 */
@Injectable()
export class GuardianConfigService {
  readonly config: GuardianConfig;

  constructor() {
    this.config = resolveGuardianConfig();
  }

  /** Approved consent-policy versions. Empty means "no approved policy". */
  isApprovedPolicyVersion(version: string): boolean {
    return this.config.consentPolicyVersions.includes(version);
  }

  get hasApprovedConsentPolicy(): boolean {
    return this.config.consentPolicyVersions.length > 0;
  }
}
