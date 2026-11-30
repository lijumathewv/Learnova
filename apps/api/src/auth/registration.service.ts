import { HttpStatus, Inject, Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import {
  parseIdempotencyKey,
  parseParentRegistrationRequest,
  parseStudentRegistrationRequest,
  parseTeacherRegistrationRequest,
  type ContractResult,
  type FieldIssue,
  type PublicRegistrationRole,
  type RegistrationAcceptedResponse,
  type SupportedLanguage,
} from "@learnpassport/contracts";
import { ApiException, REGISTRATION_MESSAGES } from "../common/api-errors";
import {
  resolveTrustedProxyConfig,
  type TrustedProxyConfig,
} from "../common/app-config";
import {
  readHeader,
  resolveRequestContext,
  type RequestLike,
} from "../common/request-context";
import { PrismaService } from "../prisma/prisma.service";
import { AccountEmailService } from "./account-email.service";
import { PasswordService } from "./password.service";
import { RegistrationAuditService } from "./registration-audit.service";
import {
  isUniqueConstraintError,
  RegistrationIdempotencyService,
} from "./registration-idempotency.service";
import {
  RegistrationRateLimitService,
  type RegistrationRouteId,
  type ThrottleScope,
} from "./registration-rate-limit.service";

/** Public registration entry point selected by the route. */
interface RegistrationRoute {
  role: PublicRegistrationRole;
  routeId: RegistrationRouteId;
}

export interface RegistrationResult {
  status: number;
  body: RegistrationAcceptedResponse;
}

/**
 * Role-specific request after contract validation.
 *
 * Only these fields reach the persistence layer: an unrecognized body property
 * (including a client-supplied `role`, `status` or `id`) is dropped by the
 * contract parser before this point.
 */
type RegistrationAttempt =
  | {
      role: "STUDENT";
      fullName: string;
      email: string;
      normalizedEmail: string;
      password: string;
      grade: number;
      language: SupportedLanguage;
    }
  | {
      role: "TEACHER";
      fullName: string;
      email: string;
      normalizedEmail: string;
      password: string;
      subjects: string[];
      classes: number[];
      language: SupportedLanguage;
      experienceYears: number;
      introduction: string;
    }
  | {
      role: "PARENT";
      fullName: string;
      email: string;
      normalizedEmail: string;
      password: string;
    };

interface RegistrationRequestContext {
  requestId: string;
  clientIp: string;
  idempotencyKey: string | null;
}

interface WriteAccountInput {
  attempt: RegistrationAttempt;
  passwordHash: string;
  subjectIds: string[];
  reservationId: string;
  route: RegistrationRoute;
  context: RegistrationRequestContext;
}

/**
 * The single success body. Registration never returns a session, a token or an
 * active account: email verification (Phase 4.2.4) does that.
 *
 * `verificationEmailSent` stays `false` on purpose. Phase 4.2.4 queues the
 * verification link through the durable outbox instead of sending it inline, and
 * delivery is asynchronous and retried, so this response cannot honestly claim a
 * send. The `EmailOutboxMessage` row is the source of truth for delivery.
 */
const REGISTRATION_ACCEPTED_BODY: RegistrationAcceptedResponse = {
  accepted: true,
  nextStep: "VERIFY_EMAIL",
  accountStatus: "PENDING_VERIFICATION",
  sessionCreated: false,
  verificationEmailSent: false,
};

const REGISTRATION_ACCEPTED_STATUS = HttpStatus.CREATED;

const STUDENT_ROUTE: RegistrationRoute = {
  role: "STUDENT",
  routeId: "auth.register.student",
};
const TEACHER_ROUTE: RegistrationRoute = {
  role: "TEACHER",
  routeId: "auth.register.teacher",
};
const PARENT_ROUTE: RegistrationRoute = {
  role: "PARENT",
  routeId: "auth.register.parent",
};

/**
 * Public self-registration for students, teachers and parents.
 *
 * Order of operations, each step chosen for a concrete failure mode:
 *
 * 1. per-IP throttle - before parsing or any database access, so malformed or
 *    automated traffic cannot consume database work;
 * 2. contract validation - the shared parsers decide what a body may contain;
 * 3. `Idempotency-Key` check - a replay without a usable key is refused rather
 *    than silently creating duplicate accounts;
 * 4. per-email throttle - after the address is known to be well formed;
 * 5. durable idempotency reservation - the database decides who wins a race;
 * 6. Argon2id hashing - outside the transaction, so the connection is not held
 *    during the intentionally slow hash;
 * 7. one transaction - user, credential, role, profile, audit and idempotency
 *    completion commit together or not at all.
 *
 * The response never discloses whether an address is registered: a duplicate and
 * an unusable registration produce the same generic conflict message.
 *
 * Every dependency is injected with an explicit `@Inject()` token. Nest can
 * otherwise infer the token from `design:paramtypes`, but that metadata is only
 * emitted by `tsc`. The dev runner (`tsx`) transpiles with esbuild, which drops
 * it, so implicit injection resolves to `undefined` and every request fails at
 * runtime. Explicit tokens work under both transpilers.
 */
@Injectable()
export class RegistrationService {
  private readonly logger = new Logger(RegistrationService.name);
  private readonly proxyConfig: TrustedProxyConfig;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(RegistrationRateLimitService)
    private readonly rateLimit: RegistrationRateLimitService,
    @Inject(RegistrationAuditService)
    private readonly audit: RegistrationAuditService,
    @Inject(RegistrationIdempotencyService)
    private readonly idempotency: RegistrationIdempotencyService,
    @Inject(AccountEmailService) private readonly accountEmail: AccountEmailService,
  ) {
    this.proxyConfig = resolveTrustedProxyConfig();
  }

  registerStudent(
    body: unknown,
    request: RequestLike,
  ): Promise<RegistrationResult> {
    return this.register(STUDENT_ROUTE, parseStudentAttempt, body, request);
  }

  registerTeacher(
    body: unknown,
    request: RequestLike,
  ): Promise<RegistrationResult> {
    return this.register(TEACHER_ROUTE, parseTeacherAttempt, body, request);
  }

  registerParent(
    body: unknown,
    request: RequestLike,
  ): Promise<RegistrationResult> {
    return this.register(PARENT_ROUTE, parseParentAttempt, body, request);
  }

  private async register(
    route: RegistrationRoute,
    parse: (input: unknown) => ContractResult<RegistrationAttempt>,
    body: unknown,
    request: RequestLike,
  ): Promise<RegistrationResult> {
    const context = this.contextOf(request);

    // 1. Every attempt is throttled, including malformed bodies.
    const ipThrottle = await this.rateLimit.consumeIpBucket({
      routeId: route.routeId,
      clientIp: context.clientIp,
      requestId: context.requestId,
    });

    if (ipThrottle.quotaExhausted) {
      await this.auditThrottle(route, context, "IP");
    }

    // 2. Contract validation.
    const parsed = parse(body);

    if (!parsed.ok) {
      await this.auditRejected(route, context, "VALIDATION_FAILED", parsed.errors);
      throw ApiException.validation(context.requestId, parsed.errors);
    }

    const attempt = parsed.value;

    // 3. The route registry marks registration `idempotency: "REQUIRED"`.
    const key = parseIdempotencyKey(context.idempotencyKey ?? undefined);

    if (!key.ok) {
      await this.auditRejected(
        route,
        context,
        "IDEMPOTENCY_KEY_INVALID",
        key.errors,
      );
      throw ApiException.validation(context.requestId, key.errors);
    }

    // 4. Throttle the address itself, which catches distributed attempts.
    const emailThrottle = await this.rateLimit.consumeEmailBucket({
      routeId: route.routeId,
      normalizedEmail: attempt.normalizedEmail,
      requestId: context.requestId,
    });

    if (emailThrottle.quotaExhausted) {
      await this.auditThrottle(route, context, "EMAIL");
    }

    // 5. Reserve before doing any costly or side-effecting work.
    const reservation = await this.idempotency.reserve({
      scope: route.routeId,
      key: key.value,
      requestHash: this.idempotency.fingerprint(
        route.routeId,
        fingerprintFields(attempt),
      ),
    });

    if (reservation.status === "REPLAY") {
      return this.replay(
        reservation.responseStatus,
        reservation.responseBody,
        context.requestId,
      );
    }

    if (reservation.status === "REUSED") {
      await this.auditRejected(route, context, "IDEMPOTENCY_KEY_REUSED");
      throw ApiException.idempotencyConflict(context.requestId, "REUSED");
    }

    if (reservation.status === "IN_PROGRESS") {
      throw ApiException.idempotencyConflict(context.requestId, "IN_PROGRESS");
    }

    const subjectIds =
      attempt.role === "TEACHER"
        ? await this.resolveSubjectIds(attempt.subjects, route, context)
        : [];

    // 6. Hash outside the transaction: Argon2id is deliberately slow.
    const passwordHash = await this.passwords.hashPassword(
      attempt.password,
      context.requestId,
    );

    // 7. Persist everything in one transaction.
    try {
      const userId = await this.writeAccount({
        attempt,
        passwordHash,
        subjectIds,
        reservationId: reservation.recordId,
        route,
        context,
      });

      this.logger.log(
        `Registration accepted role=${attempt.role} userId=${userId} requestId=${context.requestId}`,
      );

      return {
        status: REGISTRATION_ACCEPTED_STATUS,
        body: { ...REGISTRATION_ACCEPTED_BODY },
      };
    } catch (error) {
      // The attempt did not commit: free the key so the client can retry.
      await this.idempotency.release(reservation.recordId);

      if (await this.isDuplicateAccount(error, attempt.normalizedEmail)) {
        await this.audit.recordBestEffort({
          action: "REGISTRATION_DUPLICATE",
          role: route.role,
          requestId: context.requestId,
          clientIp: context.clientIp,
          routeId: route.routeId,
          reason: "DUPLICATE_EMAIL",
        });
        throw ApiException.duplicate(context.requestId);
      }

      // Never log the payload or the driver message: it can contain SQL, the
      // database name or column values.
      this.logger.error(
        `Registration failed role=${attempt.role} requestId=${context.requestId}: ${
          error instanceof Error ? error.name : "unknown error"
        }`,
      );
      await this.auditRejected(route, context, "UNEXPECTED_ERROR");

      throw ApiException.internal(context.requestId);
    }
  }

  /**
   * Writes the account and everything that must exist with it.
   *
   * `User`, `UserCredential`, `UserRole`, the role profile and the audit row are
   * one unit. The idempotency row is completed inside the same transaction, so a
   * replayable response can only exist for an account that committed.
   */
  private async writeAccount(input: WriteAccountInput): Promise<string> {
    const { attempt, passwordHash, subjectIds, reservationId, route, context } =
      input;
    const now = new Date();

    return this.prisma.$transaction(
      async (tx) => {
        const user = await tx.user.create({
          data: {
            email: attempt.email,
            normalizedEmail: attempt.normalizedEmail,
            displayName: attempt.fullName,
            // Never ACTIVE straight after sign-up: email verification does that.
            status: "PENDING_VERIFICATION",
          },
          select: { id: true },
        });

        await tx.userCredential.create({
          data: {
            userId: user.id,
            passwordHash,
            algorithm: "ARGON2ID",
            passwordChangedAt: now,
          },
        });

        // The role comes from the route, never from the request body.
        await tx.userRole.create({
          data: {
            userId: user.id,
            role: attempt.role,
            source: "SELF_REGISTRATION",
          },
        });

        if (attempt.role === "STUDENT") {
          const studentProfile = await tx.studentProfile.create({
            data: {
              userId: user.id,
              grade: attempt.grade,
              preferredLanguage: attempt.language,
            },
            select: { id: true },
          });
          const externalRef = `lp-student-${randomUUID()}`;
          await tx.qualaiStudentMapping.create({
            data: {
              studentProfileId: studentProfile.id,
              externalRef,
              idempotencyKey: `learnova-provision-${externalRef}`,
              status: "PENDING",
            },
          });
        } else if (attempt.role === "TEACHER") {
          await tx.teacherProfile.create({
            data: {
              userId: user.id,
              introduction: attempt.introduction,
              yearsOfExperience: attempt.experienceYears,
              // verificationStatus and approvalStatus keep their
              // NOT_SUBMITTED / NOT_APPROVED defaults: registration neither
              // verifies identity nor approves a teacher for the marketplace.
              subjects: {
                create: [...new Set(subjectIds)].map((subjectId) => ({
                  subjectId,
                })),
              },
              classes: {
                create: [...new Set(attempt.classes)].map((grade) => ({ grade })),
              },
              languages: { create: [{ languageCode: attempt.language }] },
            },
          });
        } else {
          // A parent profile grants nothing until a guardian link is verified.
          await tx.parentProfile.create({ data: { userId: user.id } });
        }

        await this.audit.recordInTransaction(tx, {
          action: "REGISTRATION_REQUESTED",
          role: attempt.role,
          requestId: context.requestId,
          clientIp: context.clientIp,
          subjectUserId: user.id,
          routeId: route.routeId,
          metadata: {
            accountStatus: "PENDING_VERIFICATION",
            termsAccepted: true,
            guardianConsentAcknowledged: attempt.role === "STUDENT",
            subjectCount: subjectIds.length,
          },
        });

        // Phase 4.2.4: the verification link is queued in this transaction, so an
        // email can never exist for an account that did not commit. Delivery is
        // asynchronous (outbox worker), which is why the response still does not
        // claim the mail was sent.
        await this.accountEmail.queueVerificationEmail(tx, {
          userId: user.id,
          recipientEmail: attempt.email,
        });

        await this.idempotency.completeInTransaction(
          tx,
          reservationId,
          REGISTRATION_ACCEPTED_STATUS,
          { ...REGISTRATION_ACCEPTED_BODY },
        );

        return user.id;
      },
      { timeout: 15_000, maxWait: 5_000 },
    );
  }

  /**
   * Maps contract subject codes to catalogue ids.
   *
   * A code the contract allows but the catalogue lacks means the seed and the
   * contract drifted apart. That is an internal inconsistency, not a client
   * error, so it fails closed with 503 and is audited for operators.
   */
  private async resolveSubjectIds(
    codes: string[],
    route: RegistrationRoute,
    context: RegistrationRequestContext,
  ): Promise<string[]> {
    const rows = await this.prisma.subject.findMany({
      where: { code: { in: codes }, active: true },
      select: { id: true, code: true },
    });
    const idsByCode = new Map(rows.map((row) => [row.code, row.id]));
    const missing = codes.filter((code) => !idsByCode.has(code));

    if (missing.length > 0) {
      this.logger.error(
        `Subject catalogue is missing active codes=${missing.join(",")} requestId=${context.requestId}`,
      );
      await this.auditRejected(route, context, "SUBJECT_CATALOGUE_INCOMPLETE");

      throw ApiException.of(
        HttpStatus.SERVICE_UNAVAILABLE,
        "SERVICE_UNAVAILABLE",
        REGISTRATION_MESSAGES.subjectsUnavailable,
        context.requestId,
        { headers: { "retry-after": "5" } },
      );
    }

    return codes.map((code) => idsByCode.get(code) as string);
  }

  /**
   * Returns the stored response for an idempotent retry.
   *
   * The body is re-validated before it is sent: a corrupt row must not turn into
   * a fabricated success. A stored status other than the route's own success
   * status is not expected and is logged, not trusted blindly.
   */
  private replay(
    responseStatus: number | null,
    responseBody: unknown,
    requestId: string,
  ): RegistrationResult {
    const body = asAcceptedResponse(responseBody);

    if (responseStatus === null || body === null) {
      this.logger.error(
        `Stored idempotency response is unreadable requestId=${requestId}`,
      );
      throw ApiException.internal(requestId);
    }

    return { status: responseStatus, body };
  }

  private contextOf(request: RequestLike): RegistrationRequestContext {
    const context = resolveRequestContext(request, this.proxyConfig.hops);

    return {
      requestId: context.requestId,
      clientIp: context.clientIp,
      idempotencyKey: readHeader(request, "idempotency-key") ?? null,
    };
  }

  private async auditRejected(
    route: RegistrationRoute,
    context: RegistrationRequestContext,
    reason: string,
    issues?: readonly FieldIssue[],
  ): Promise<void> {
    await this.audit.recordBestEffort({
      action: "REGISTRATION_REJECTED",
      role: route.role,
      requestId: context.requestId,
      clientIp: context.clientIp,
      routeId: route.routeId,
      reason,
      // Only field names are recorded: never the submitted values.
      metadata: issues ? { fields: issues.map((issue) => issue.field) } : undefined,
    });
  }

  private async auditThrottle(
    route: RegistrationRoute,
    context: RegistrationRequestContext,
    scope: ThrottleScope,
  ): Promise<void> {
    await this.audit.recordBestEffort({
      action: "REGISTRATION_RATE_LIMITED",
      role: route.role,
      requestId: context.requestId,
      clientIp: context.clientIp,
      routeId: route.routeId,
      reason: "THROTTLE_QUOTA_EXHAUSTED",
      throttleScope: scope,
    });
  }

  /**
   * True when the write failed on the email uniqueness constraint.
   *
   * When Prisma reports no target, the address is looked up once instead of
   * guessing: a wrong guess would either disclose a duplicate as an internal
   * error or mask a real failure as a conflict.
   */
  private async isDuplicateAccount(
    error: unknown,
    normalizedEmail: string,
  ): Promise<boolean> {
    if (!isUniqueConstraintError(error)) {
      return false;
    }

    const targets = readConstraintTargets(error);

    if (targets.length === 0) {
      const existing = await this.prisma.user.findUnique({
        where: { normalizedEmail },
        select: { id: true },
      });

      return existing !== null;
    }

    return targets.some(
      (target) => target.includes("email") || target.includes("Email"),
    );
  }
}

/**
 * Contract parser plus normalization for the student route.
 *
 * The contract's `password` field is carried in memory only: it is never part of
 * an audit row, a log line or the idempotency fingerprint.
 */
function parseStudentAttempt(
  input: unknown,
): ContractResult<RegistrationAttempt> {
  const parsed = parseStudentRegistrationRequest(input);

  if (!parsed.ok) {
    return parsed;
  }

  return {
    ok: true,
    value: {
      role: "STUDENT",
      fullName: parsed.value.fullName,
      email: parsed.value.email,
      normalizedEmail: parsed.value.normalizedEmail,
      password: parsed.value.password,
      grade: parsed.value.grade,
      language: parsed.value.language,
    },
  };
}

function parseTeacherAttempt(
  input: unknown,
): ContractResult<RegistrationAttempt> {
  const parsed = parseTeacherRegistrationRequest(input);

  if (!parsed.ok) {
    return parsed;
  }

  return {
    ok: true,
    value: {
      role: "TEACHER",
      fullName: parsed.value.fullName,
      email: parsed.value.email,
      normalizedEmail: parsed.value.normalizedEmail,
      password: parsed.value.password,
      subjects: parsed.value.subjects,
      classes: parsed.value.classes,
      language: parsed.value.language,
      experienceYears: parsed.value.experienceYears,
      introduction: parsed.value.introduction,
    },
  };
}

function parseParentAttempt(
  input: unknown,
): ContractResult<RegistrationAttempt> {
  const parsed = parseParentRegistrationRequest(input);

  if (!parsed.ok) {
    return parsed;
  }

  return {
    ok: true,
    value: {
      role: "PARENT",
      fullName: parsed.value.fullName,
      email: parsed.value.email,
      normalizedEmail: parsed.value.normalizedEmail,
      password: parsed.value.password,
    },
  };
}

/**
 * Fields covered by the idempotency fingerprint.
 *
 * Deliberately excluded: the password (a persisted digest must not be derived
 * from a secret), and anything the backend derives or defaults.
 */
function fingerprintFields(
  attempt: RegistrationAttempt,
): Record<string, unknown> {
  const shared = {
    role: attempt.role,
    fullName: attempt.fullName,
    normalizedEmail: attempt.normalizedEmail,
    acceptedTerms: true,
  };

  switch (attempt.role) {
    case "STUDENT":
      return {
        ...shared,
        grade: attempt.grade,
        language: attempt.language,
        guardianConsent: true,
      };
    case "TEACHER":
      return {
        ...shared,
        subjects: [...attempt.subjects].sort(),
        classes: [...attempt.classes].sort((left, right) => left - right),
        language: attempt.language,
        experienceYears: attempt.experienceYears,
        introduction: attempt.introduction,
      };
    case "PARENT":
      return shared;
  }
}

const ACCEPTED_RESPONSE_KEYS = [
  "accepted",
  "nextStep",
  "accountStatus",
  "sessionCreated",
  "verificationEmailSent",
] as const;

/**
 * Narrow a stored idempotency body back to the accepted-response contract.
 *
 * Returns `null` for anything that does not satisfy every literal, so a
 * tampered or half-written row cannot become a success response.
 */
function asAcceptedResponse(value: unknown): RegistrationAcceptedResponse | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const record = value as Record<string, unknown>;

  for (const key of ACCEPTED_RESPONSE_KEYS) {
    if (record[key] === undefined) {
      return null;
    }
  }

  if (
    record.accepted !== true ||
    record.nextStep !== "VERIFY_EMAIL" ||
    record.accountStatus !== "PENDING_VERIFICATION" ||
    record.sessionCreated !== false ||
    record.verificationEmailSent !== false
  ) {
    return null;
  }

  return {
    accepted: true,
    nextStep: "VERIFY_EMAIL",
    accountStatus: "PENDING_VERIFICATION",
    sessionCreated: false,
    verificationEmailSent: false,
  };
}

/** Prisma reports `meta.target` as a column list or a constraint name. */
function readConstraintTargets(error: unknown): string[] {
  const target = (error as { meta?: { target?: unknown } }).meta?.target;

  if (typeof target === "string") {
    return [target];
  }

  return Array.isArray(target)
    ? target.filter((entry): entry is string => typeof entry === "string")
    : [];
}
