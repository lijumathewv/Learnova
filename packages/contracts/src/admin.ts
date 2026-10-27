/**
 * Administrative audit read contract (Phase 4.2.5).
 *
 * The audit trail is read-only and the projection is fixed: an entry carries
 * identifiers, the action vocabulary, timestamps and redacted metadata. It never
 * carries an email address, a password hash, a token, a session id or an IP
 * address - those are not stored in `AuditEvent` in the first place, and the
 * serializer below drops anything that does not look like a short scalar fact.
 */

export const ADMIN_AUDIT_DEFAULT_LIMIT = 25;
export const ADMIN_AUDIT_MAX_LIMIT = 100;
export const ADMIN_AUDIT_MAX_METADATA_ENTRIES = 12;
export const ADMIN_AUDIT_MAX_METADATA_VALUE_LENGTH = 64;

/** Keys the serializer is willing to copy: short identifiers, no punctuation. */
const METADATA_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,31}$/;

export interface AdminAuditEvent {
  id: string;
  /** `AuditAction` value; kept as a string so the API can add actions safely. */
  action: string;
  createdAt: string;
  actorUserId: string | null;
  subjectUserId: string | null;
  resourceType: string | null;
  resourceId: string | null;
  requestId: string | null;
  metadata: Record<string, string | number | boolean> | null;
}

export interface AdminAuditEventListResponse {
  events: AdminAuditEvent[];
}

export interface SerializableAuditEvent {
  id: string;
  action: string;
  createdAt: Date | string;
  actorUserId?: string | null;
  subjectUserId?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  requestId?: string | null;
  metadata?: unknown;
  [key: string]: unknown;
}

function toIsoString(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);

  return Number.isFinite(date.getTime())
    ? date.toISOString()
    : new Date(0).toISOString();
}

function redactMetadata(value: unknown): Record<string, string | number | boolean> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  const redacted: Record<string, string | number | boolean> = {};
  let copied = 0;

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (copied >= ADMIN_AUDIT_MAX_METADATA_ENTRIES) {
      break;
    }

    if (!METADATA_KEY_PATTERN.test(key)) {
      continue;
    }

    if (typeof entry === "number" || typeof entry === "boolean") {
      redacted[key] = entry;
      copied += 1;
      continue;
    }

    if (typeof entry === "string" && entry.length <= ADMIN_AUDIT_MAX_METADATA_VALUE_LENGTH) {
      redacted[key] = entry;
      copied += 1;
    }
  }

  return copied > 0 ? redacted : null;
}

export function serializeAuditEvent(event: SerializableAuditEvent): AdminAuditEvent {
  return {
    id: event.id,
    action: event.action,
    createdAt: toIsoString(event.createdAt),
    actorUserId: event.actorUserId ?? null,
    subjectUserId: event.subjectUserId ?? null,
    resourceType: event.resourceType ?? null,
    resourceId: event.resourceId ?? null,
    requestId: event.requestId ?? null,
    metadata: redactMetadata(event.metadata),
  };
}
