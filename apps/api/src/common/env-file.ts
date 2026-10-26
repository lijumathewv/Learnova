import { existsSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

/**
 * Local development environment loading for the API process.
 *
 * Before Phase 4.2.3.1 the repository root `.env` was never read by anything the
 * API ran: `pnpm dev:api` started with an empty process environment and failed on
 * the required `AUTH_ACCESS_TOKEN_SECRET`. This module makes the root `.env` the
 * single local source of truth for the API while keeping deployment-provided
 * variables authoritative.
 *
 * Rules (documented in docs/Phase4/POST_MERGE_STABILIZATION.md):
 * 1. `API_ENV_FILE` names an explicit file. It must exist: a typo stops the
 *    process instead of silently starting with default configuration.
 * 2. Otherwise `.env` is discovered by walking up from the working directory to
 *    the workspace root (the directory holding `pnpm-workspace.yaml`).
 * 3. Discovery only runs outside `NODE_ENV=production` and `NODE_ENV=test`.
 *    Tests always supply their own environment, and a production process reads
 *    its configuration from the platform, never from a file next to the code.
 * 4. An existing process environment variable is never overwritten. It is
 *    snapshotted before the file is parsed and restored afterwards, so the
 *    precedence does not depend on Node's own `loadEnvFile` behaviour. A value
 *    the caller passed in `env` is treated the same way.
 * 5. Only file paths and key counts are logged, never values.
 */

export const ENV_FILE_NAME = ".env";
export const ENV_FILE_OVERRIDE_VARIABLE = "API_ENV_FILE";

const WORKSPACE_MARKER = "pnpm-workspace.yaml";
const MAX_SEARCH_DEPTH = 5;
/** Suffixes of the environments that are expected to bring their own values. */
const ENVIRONMENTS_WITHOUT_LOCAL_ENV_FILE = new Set(["production", "test"]);

export interface LoadedEnvFile {
  /** Absolute path of the file that was read. */
  path: string;
  /**
   * Keys the file supplied, i.e. keys the process did not define beforehand.
   * Keys already present in the environment are not listed: their value won.
   */
  appliedKeys: readonly string[];
}

export interface LoadEnvironmentFileOptions {
  /** Directory the search starts from; the API passes `process.cwd()`. */
  cwd?: string;
  /** Used for the production/test refusal; the API passes `process.env.NODE_ENV`. */
  nodeEnv?: string;
  /**
   * Environment record to read `API_ENV_FILE` from and to populate. A value it
   * already defines is treated as pre-configured and is never replaced by the
   * file.
   */
  env?: NodeJS.ProcessEnv;
}

/**
 * Walks up from `startDir` and returns the first `.env` next to a
 * `pnpm-workspace.yaml`, or `null`.
 *
 * The walk stops at the workspace root, so a checkout inside another project
 * cannot pick up an unrelated `.env` sitting above it.
 */
export function findLocalEnvFile(startDir: string): string | null {
  let current = resolve(startDir);

  for (let depth = 0; depth <= MAX_SEARCH_DEPTH; depth += 1) {
    const candidate = resolve(current, ENV_FILE_NAME);

    if (existsSync(candidate)) {
      return candidate;
    }

    if (existsSync(resolve(current, WORKSPACE_MARKER))) {
      return null;
    }

    const parent = dirname(current);

    if (parent === current) {
      return null;
    }

    current = parent;
  }

  return null;
}

/**
 * Loads a local environment file into `env` without overriding existing values.
 *
 * Returns `null` when no file applies, which is the normal state for CI,
 * production and the test suite.
 */
export function loadEnvironmentFile(
  options: LoadEnvironmentFileOptions = {},
): LoadedEnvFile | null {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const override = env[ENV_FILE_OVERRIDE_VARIABLE]?.trim();

  let path: string;

  if (override) {
    path = isAbsolute(override) ? override : resolve(cwd, override);

    if (!existsSync(path)) {
      throw new Error(
        `${ENV_FILE_OVERRIDE_VARIABLE} points at ${path}, which does not exist.`,
      );
    }
  } else {
    if (nodeEnv && ENVIRONMENTS_WITHOUT_LOCAL_ENV_FILE.has(nodeEnv)) {
      return null;
    }

    const discovered = findLocalEnvFile(cwd);

    if (!discovered) {
      return null;
    }

    path = discovered;
  }

  if (typeof process.loadEnvFile !== "function") {
    throw new Error(
      "Loading a local environment file requires Node.js 20.12 or newer " +
        "(process.loadEnvFile). Use Node.js 22 as documented, or provide the " +
        "configuration through the process environment.",
    );
  }

  // Effective configuration before the file is read: the process environment
  // plus any record the caller supplied (the caller's value wins, because it is
  // the one the caller asked for). `process.loadEnvFile` only writes to
  // `process.env`, so the restore and the applied-key list start from there.
  const snapshot = new Map<string, string>();

  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      snapshot.set(key, value);
    }
  }

  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      snapshot.set(key, value);
    }
  }

  process.loadEnvFile(path);

  // Restore every value that was already configured: a local file may add
  // configuration, never replace what the platform or a test provided.
  for (const [key, value] of snapshot) {
    process.env[key] = value;
  }

  const appliedKeys = Object.keys(process.env).filter((key) => !snapshot.has(key));

  // A caller that supplied its own record (the unit tests do) still receives the
  // values the file contributed, so the documented `env` option is honoured.
  if (env !== process.env) {
    for (const key of appliedKeys) {
      env[key] = process.env[key];
    }
  }

  return {
    path,
    appliedKeys,
  };
}
