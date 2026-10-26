import { Injectable, Logger } from "@nestjs/common";
import { Algorithm, hash as argon2Hash, verify as argon2Verify } from "@node-rs/argon2";
import {
  resolvePasswordHashConfig,
  type PasswordHashConfig,
} from "../common/app-config";
import { ApiException } from "../common/api-errors";

/**
 * Argon2id password hashing.
 *
 * - A maintained native binding (`@node-rs/argon2`) provides the algorithm; no
 *   hand-rolled cryptography exists in this repository.
 * - Parameters default to OWASP's Argon2id minimum (19 MiB, t=2, p=1) and can
 *   only be hardened through configuration.
 * - Plaintext and digests are never logged, never returned and never stored.
 * - A hashing failure raises a generic 500 before any database write, so a
 *   failed hash can never leave a partial account behind.
 */
@Injectable()
export class PasswordService {
  private readonly logger = new Logger(PasswordService.name);
  private readonly config: PasswordHashConfig;

  constructor() {
    // Read once at start-up: an invalid or weakened value fails the process.
    this.config = resolvePasswordHashConfig();
  }

  async hashPassword(password: string, requestId: string): Promise<string> {
    try {
      const encoded = await argon2Hash(password, {
        algorithm: Algorithm.Argon2id,
        memoryCost: this.config.memoryCost,
        timeCost: this.config.timeCost,
        parallelism: this.config.parallelism,
        outputLen: this.config.outputLength,
      });

      // The database CHECK constraint rejects anything that is not a PHC-encoded
      // Argon2id hash; fail here with a clean message instead of a driver error.
      if (!encoded.startsWith("$argon2id$")) {
        throw new Error("Argon2id library returned a non-Argon2id encoding.");
      }

      return encoded;
    } catch (error) {
      // Log the failure reason only: never the password, never the digest.
      this.logger.error(
        `Password hashing failed requestId=${requestId}: ${error instanceof Error ? error.message : "unknown error"}`,
      );
      throw ApiException.internal(requestId);
    }
  }

  /**
   * Verifies a password against a stored PHC-encoded hash.
   *
   * Registration does not call this; it exists so the hashing path can be
   * verified end to end by the integration tests and so the login task
   * (Phase 4.3) reuses one implementation. A malformed hash is a mismatch, never
   * an exception.
   */
  async verifyPassword(encodedHash: string, password: string): Promise<boolean> {
    try {
      return await argon2Verify(encodedHash, password);
    } catch {
      return false;
    }
  }
}
