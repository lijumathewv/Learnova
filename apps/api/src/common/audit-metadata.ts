/**
 * Allowlisted audit metadata.
 *
 * Shared by the registration (Phase 4.2.2) and authentication (Phase 4.2.3)
 * audit services. Each caller supplies its own key set, so a future caller
 * cannot accidentally write an email address, a token, a digest or free-form
 * text into the append-only audit trail.
 */

export const MAX_AUDIT_FIELD_NAMES = 10;

/** Values must be short identifiers: no spaces, no '@', no '=', no quotes. */
export const SAFE_AUDIT_VALUE_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

export type AuditMetadataValue = string | number | boolean | string[];
export type AuditMetadata = Record<string, AuditMetadataValue>;

/**
 * Filters free-form metadata down to allowlisted, bounded scalars.
 *
 * Arrays are only accepted for `fields` (the names of rejected request fields)
 * and are truncated. The database CHECK constraint independently rejects known
 * secret keys, so this is the first of two defences, not the only one.
 */
export function sanitizeAuditMetadata(
  input: Record<string, unknown> | undefined,
  allowedKeys: ReadonlySet<string>,
): AuditMetadata | undefined {
  if (!input) {
    return undefined;
  }

  const output: AuditMetadata = {};

  for (const [key, value] of Object.entries(input)) {
    if (!allowedKeys.has(key) || value === undefined || value === null) {
      continue;
    }

    if (typeof value === "string") {
      if (SAFE_AUDIT_VALUE_PATTERN.test(value)) {
        output[key] = value;
      }

      continue;
    }

    if (typeof value === "boolean") {
      output[key] = value;

      continue;
    }

    if (typeof value === "number") {
      if (Number.isFinite(value) && Math.abs(value) <= 1_000_000_000) {
        output[key] = value;
      }

      continue;
    }

    if (Array.isArray(value) && key === "fields") {
      const fields = value
        .filter(
          (entry): entry is string =>
            typeof entry === "string" && SAFE_AUDIT_VALUE_PATTERN.test(entry),
        )
        .slice(0, MAX_AUDIT_FIELD_NAMES);

      if (fields.length > 0) {
        output[key] = fields;
      }
    }
  }

  return Object.keys(output).length > 0 ? output : undefined;
}
