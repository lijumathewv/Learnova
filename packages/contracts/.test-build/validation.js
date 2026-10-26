"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.REGISTRATION_FORBIDDEN_FIELDS = exports.MAX_IDEMPOTENCY_KEY_LENGTH = exports.MIN_IDEMPOTENCY_KEY_LENGTH = exports.MAX_TOKEN_LENGTH = exports.MIN_TOKEN_LENGTH = exports.MAX_EXPERIENCE_YEARS = exports.MAX_INTRODUCTION_LENGTH = exports.MIN_INTRODUCTION_LENGTH = exports.MAX_EMAIL_LENGTH = exports.MAX_NAME_LENGTH = exports.MIN_NAME_LENGTH = exports.MAX_PASSWORD_LENGTH = exports.MIN_PASSWORD_LENGTH = void 0;
exports.normalizeEmail = normalizeEmail;
exports.isUuid = isUuid;
exports.parseIntegerInRange = parseIntegerInRange;
exports.parseStudentRegistrationRequest = parseStudentRegistrationRequest;
exports.parseTeacherRegistrationRequest = parseTeacherRegistrationRequest;
exports.parseParentRegistrationRequest = parseParentRegistrationRequest;
exports.parseLoginRequest = parseLoginRequest;
exports.parseVerifyEmailRequest = parseVerifyEmailRequest;
exports.parseResendVerificationRequest = parseResendVerificationRequest;
exports.parseForgotPasswordRequest = parseForgotPasswordRequest;
exports.parseResetPasswordRequest = parseResetPasswordRequest;
exports.parseLogoutRequest = parseLogoutRequest;
exports.parseRefreshRequest = parseRefreshRequest;
exports.parseSessionIdParam = parseSessionIdParam;
exports.parseIdempotencyKey = parseIdempotencyKey;
const enums_1 = require("./enums");
/**
 * Request validation shared by the API and clients.
 *
 * These functions are the contract for what the backend will accept once the
 * endpoints exist. Client-side validation is convenience only; the backend must
 * re-run these checks and never trust a supplied role, status or user id.
 */
/**
 * Phase 4.2.2 raised the minimum from 8 to 12 code points. The web layer imports
 * the same constant, so client hints and server errors cannot drift apart.
 */
exports.MIN_PASSWORD_LENGTH = 12;
/** Upper bound protects the future Argon2id hashing step from oversized input. */
exports.MAX_PASSWORD_LENGTH = 128;
exports.MIN_NAME_LENGTH = 2;
exports.MAX_NAME_LENGTH = 100;
exports.MAX_EMAIL_LENGTH = 254;
exports.MIN_INTRODUCTION_LENGTH = 20;
exports.MAX_INTRODUCTION_LENGTH = 600;
exports.MAX_EXPERIENCE_YEARS = 60;
/** Raw tokens are opaque; only the digest is stored. */
exports.MIN_TOKEN_LENGTH = 32;
exports.MAX_TOKEN_LENGTH = 512;
/**
 * `Idempotency-Key` bounds. The value is an opaque client-generated identifier:
 * it is stored per route with a request fingerprint, never used as a secret.
 */
exports.MIN_IDEMPOTENCY_KEY_LENGTH = 16;
exports.MAX_IDEMPOTENCY_KEY_LENGTH = 128;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]+$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/**
 * Fields a public registration request cannot set. Role and account state are
 * assigned by the backend; accepting them would be a privilege-escalation path.
 */
exports.REGISTRATION_FORBIDDEN_FIELDS = [
    "id",
    "userId",
    "role",
    "roles",
    "status",
    "accountStatus",
    "isAdmin",
    "permissions",
    "emailVerified",
    "emailVerifiedAt",
    "disabledAt",
    "credential",
    "passwordHash",
];
function normalizeEmail(email) {
    return email.trim().toLowerCase();
}
function isUuid(value) {
    return typeof value === "string" && UUID_PATTERN.test(value);
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function beginRegistration(input) {
    if (!isRecord(input)) {
        return {
            record: {},
            errors: [{ field: "body", message: "Send a JSON object." }],
        };
    }
    const errors = [];
    for (const field of exports.REGISTRATION_FORBIDDEN_FIELDS) {
        if (field in input) {
            errors.push({
                field,
                message: "This field cannot be set during public registration.",
            });
        }
    }
    return { record: input, errors };
}
function readString(record, field) {
    const value = record[field];
    return typeof value === "string" ? value.trim() : "";
}
function parseDisplayName(record, errors) {
    const value = readString(record, "fullName");
    if (value.length < exports.MIN_NAME_LENGTH || value.length > exports.MAX_NAME_LENGTH) {
        errors.push({
            field: "fullName",
            message: `Enter your full name (${exports.MIN_NAME_LENGTH}-${exports.MAX_NAME_LENGTH} characters).`,
        });
        return null;
    }
    return value;
}
function parseEmail(record, errors) {
    const email = readString(record, "email");
    if (email.length === 0 ||
        email.length > exports.MAX_EMAIL_LENGTH ||
        !EMAIL_PATTERN.test(email)) {
        errors.push({ field: "email", message: "Enter a valid email address." });
        return null;
    }
    return { email, normalizedEmail: normalizeEmail(email) };
}
function parseNewPassword(record, errors) {
    const password = record.password;
    if (typeof password !== "string" ||
        password.length < exports.MIN_PASSWORD_LENGTH ||
        password.length > exports.MAX_PASSWORD_LENGTH) {
        errors.push({
            field: "password",
            message: `Use a password of ${exports.MIN_PASSWORD_LENGTH}-${exports.MAX_PASSWORD_LENGTH} characters.`,
        });
        return null;
    }
    return password;
}
function parseLoginPassword(record, errors) {
    const password = record.password;
    if (typeof password !== "string" ||
        password.length === 0 ||
        password.length > exports.MAX_PASSWORD_LENGTH) {
        errors.push({ field: "password", message: "Enter your password." });
        return null;
    }
    return password;
}
function parseAcknowledgement(record, field, message, errors) {
    if (record[field] !== true) {
        errors.push({ field, message });
        return null;
    }
    return true;
}
/** Accepts numbers and numeric strings, matching the web form's string values. */
function parseIntegerInRange(value, min, max) {
    const numeric = typeof value === "number"
        ? value
        : typeof value === "string" && /^\d+$/.test(value.trim())
            ? Number(value.trim())
            : Number.NaN;
    return Number.isInteger(numeric) && numeric >= min && numeric <= max
        ? numeric
        : null;
}
function parseLanguage(record, errors) {
    const value = readString(record, "language");
    if (!enums_1.SUPPORTED_LANGUAGES.includes(value)) {
        errors.push({
            field: "language",
            message: "Choose a supported learning language.",
        });
        return null;
    }
    return value;
}
function parseGrade(record, errors) {
    const grade = parseIntegerInRange(record.grade, enums_1.MIN_GRADE, enums_1.MAX_GRADE);
    if (grade === null) {
        errors.push({
            field: "grade",
            message: `Choose a class between ${enums_1.MIN_GRADE} and ${enums_1.MAX_GRADE}.`,
        });
    }
    return grade;
}
function parseStudentRegistrationRequest(input) {
    const { record, errors } = beginRegistration(input);
    const fullName = parseDisplayName(record, errors);
    const email = parseEmail(record, errors);
    const password = parseNewPassword(record, errors);
    const grade = parseGrade(record, errors);
    const language = parseLanguage(record, errors);
    const guardianConsent = parseAcknowledgement(record, "guardianConsent", "A parent or guardian must acknowledge this account.", errors);
    const acceptedTerms = parseAcknowledgement(record, "acceptedTerms", "Accept the terms to continue.", errors);
    if (errors.length > 0 ||
        fullName === null ||
        email === null ||
        password === null ||
        grade === null ||
        language === null ||
        guardianConsent === null ||
        acceptedTerms === null) {
        return {
            ok: false,
            errors: errors.length > 0
                ? errors
                : [{ field: "body", message: "Invalid request." }],
        };
    }
    return {
        ok: true,
        value: {
            fullName,
            email: email.email,
            normalizedEmail: email.normalizedEmail,
            password,
            grade,
            language,
            guardianConsent,
            acceptedTerms,
        },
    };
}
function parseSubjects(record, errors) {
    const value = record.subjects;
    if (!Array.isArray(value) || value.length === 0) {
        errors.push({ field: "subjects", message: "Choose at least one subject." });
        return null;
    }
    const subjects = [];
    for (const item of value) {
        if (typeof item !== "string" ||
            !enums_1.SUBJECT_CODES.includes(item)) {
            errors.push({
                field: "subjects",
                message: "Choose from the supported subject list.",
            });
            return null;
        }
        if (!subjects.includes(item)) {
            subjects.push(item);
        }
    }
    return subjects;
}
function parseClasses(record, errors) {
    const value = record.classes;
    if (!Array.isArray(value) || value.length === 0) {
        errors.push({ field: "classes", message: "Choose at least one class." });
        return null;
    }
    const classes = [];
    for (const item of value) {
        const grade = parseIntegerInRange(item, enums_1.MIN_GRADE, enums_1.MAX_GRADE);
        if (grade === null) {
            errors.push({
                field: "classes",
                message: `Choose classes between ${enums_1.MIN_GRADE} and ${enums_1.MAX_GRADE}.`,
            });
            return null;
        }
        if (!classes.includes(grade)) {
            classes.push(grade);
        }
    }
    return classes.sort((left, right) => left - right);
}
function parseExperience(record, errors) {
    const experience = parseIntegerInRange(record.experienceYears, 0, exports.MAX_EXPERIENCE_YEARS);
    if (experience === null) {
        errors.push({
            field: "experienceYears",
            message: `Enter teaching experience between 0 and ${exports.MAX_EXPERIENCE_YEARS} years.`,
        });
    }
    return experience;
}
function parseIntroduction(record, errors) {
    const introduction = readString(record, "introduction");
    if (introduction.length < exports.MIN_INTRODUCTION_LENGTH ||
        introduction.length > exports.MAX_INTRODUCTION_LENGTH) {
        errors.push({
            field: "introduction",
            message: `Write a short introduction (${exports.MIN_INTRODUCTION_LENGTH}-${exports.MAX_INTRODUCTION_LENGTH} characters).`,
        });
        return null;
    }
    return introduction;
}
function parseTeacherRegistrationRequest(input) {
    const { record, errors } = beginRegistration(input);
    const fullName = parseDisplayName(record, errors);
    const email = parseEmail(record, errors);
    const password = parseNewPassword(record, errors);
    const subjects = parseSubjects(record, errors);
    const classes = parseClasses(record, errors);
    const language = parseLanguage(record, errors);
    const experienceYears = parseExperience(record, errors);
    const introduction = parseIntroduction(record, errors);
    const acceptedTerms = parseAcknowledgement(record, "acceptedTerms", "Accept the terms to continue.", errors);
    if (errors.length > 0 ||
        fullName === null ||
        email === null ||
        password === null ||
        subjects === null ||
        classes === null ||
        language === null ||
        experienceYears === null ||
        introduction === null ||
        acceptedTerms === null) {
        return {
            ok: false,
            errors: errors.length > 0
                ? errors
                : [{ field: "body", message: "Invalid request." }],
        };
    }
    return {
        ok: true,
        value: {
            fullName,
            email: email.email,
            normalizedEmail: email.normalizedEmail,
            password,
            subjects,
            classes,
            language,
            experienceYears,
            introduction,
            acceptedTerms,
        },
    };
}
function parseParentRegistrationRequest(input) {
    const { record, errors } = beginRegistration(input);
    const fullName = parseDisplayName(record, errors);
    const email = parseEmail(record, errors);
    const password = parseNewPassword(record, errors);
    const acceptedTerms = parseAcknowledgement(record, "acceptedTerms", "Accept the terms to continue.", errors);
    if (errors.length > 0 ||
        fullName === null ||
        email === null ||
        password === null ||
        acceptedTerms === null) {
        return {
            ok: false,
            errors: errors.length > 0
                ? errors
                : [{ field: "body", message: "Invalid request." }],
        };
    }
    return {
        ok: true,
        value: {
            fullName,
            email: email.email,
            normalizedEmail: email.normalizedEmail,
            password,
            acceptedTerms,
        },
    };
}
function beginObject(input) {
    return isRecord(input)
        ? { record: input, errors: [] }
        : {
            record: {},
            errors: [{ field: "body", message: "Send a JSON object." }],
        };
}
function parseClientType(record, errors) {
    const value = record.clientType;
    if (value === undefined) {
        return "WEB";
    }
    if (value === "WEB" || value === "MOBILE") {
        return value;
    }
    errors.push({ field: "clientType", message: "Unsupported client type." });
    return null;
}
function parseLoginRequest(input) {
    const { record, errors } = beginObject(input);
    const email = parseEmail(record, errors);
    const password = parseLoginPassword(record, errors);
    const clientType = parseClientType(record, errors);
    const rememberMe = record.rememberMe === undefined ? false : record.rememberMe;
    if (typeof rememberMe !== "boolean") {
        errors.push({
            field: "rememberMe",
            message: "rememberMe must be a boolean.",
        });
    }
    if (errors.length > 0 ||
        email === null ||
        password === null ||
        clientType === null ||
        typeof rememberMe !== "boolean") {
        return {
            ok: false,
            errors: errors.length > 0
                ? errors
                : [{ field: "body", message: "Invalid request." }],
        };
    }
    return {
        ok: true,
        value: {
            email: email.email,
            normalizedEmail: email.normalizedEmail,
            password,
            clientType,
            rememberMe,
        },
    };
}
function parseRawToken(value, errors, field = "token") {
    const token = typeof value === "string" ? value.trim() : "";
    if (token.length < exports.MIN_TOKEN_LENGTH ||
        token.length > exports.MAX_TOKEN_LENGTH ||
        !TOKEN_PATTERN.test(token)) {
        errors.push({ field, message: "This link is not valid any more." });
        return null;
    }
    return token;
}
function failed(errors) {
    return {
        ok: false,
        errors: errors.length > 0
            ? errors
            : [{ field: "body", message: "Invalid request." }],
    };
}
function parseVerifyEmailRequest(input) {
    const { record, errors } = beginObject(input);
    const token = parseRawToken(record.token, errors);
    return errors.length > 0 || token === null
        ? failed(errors)
        : { ok: true, value: { token } };
}
function parseResendVerificationRequest(input) {
    const { record, errors } = beginObject(input);
    const email = parseEmail(record, errors);
    return errors.length > 0 || email === null
        ? failed(errors)
        : {
            ok: true,
            value: { email: email.email, normalizedEmail: email.normalizedEmail },
        };
}
function parseForgotPasswordRequest(input) {
    const { record, errors } = beginObject(input);
    const email = parseEmail(record, errors);
    return errors.length > 0 || email === null
        ? failed(errors)
        : {
            ok: true,
            value: { email: email.email, normalizedEmail: email.normalizedEmail },
        };
}
function parseResetPasswordRequest(input) {
    const { record, errors } = beginObject(input);
    const token = parseRawToken(record.token, errors);
    const password = parseNewPassword(record, errors);
    return errors.length > 0 || token === null || password === null
        ? failed(errors)
        : { ok: true, value: { token, password } };
}
function parseLogoutRequest(input) {
    const { record, errors } = beginObject(input);
    const allDevices = record.allDevices === undefined ? false : record.allDevices;
    if (typeof allDevices !== "boolean") {
        errors.push({
            field: "allDevices",
            message: "allDevices must be a boolean.",
        });
        return failed(errors);
    }
    return { ok: true, value: { allDevices } };
}
function parseRefreshRequest(input) {
    const { record, errors } = beginObject(input);
    const clientType = parseClientType(record, errors);
    const rawRefreshToken = record.refreshToken;
    const refreshToken = rawRefreshToken === undefined
        ? undefined
        : (parseRawToken(rawRefreshToken, errors, "refreshToken") ?? undefined);
    if (errors.length > 0 || clientType === null) {
        return failed(errors);
    }
    return refreshToken === undefined
        ? { ok: true, value: { clientType } }
        : { ok: true, value: { refreshToken, clientType } };
}
/** Path parameter for `DELETE /api/v1/auth/sessions/:id`. */
function parseSessionIdParam(input) {
    return isUuid(input)
        ? { ok: true, value: { sessionId: input } }
        : { ok: false, errors: [{ field: "id", message: "Session id must be a UUID." }] };
}
/**
 * `Idempotency-Key` header for mutations the route registry marks `REQUIRED`.
 *
 * The key is an opaque client-chosen identifier with a bounded character set so
 * it can be stored and indexed safely. Rejecting a malformed key is better than
 * silently ignoring it: the client must know that no replay protection applied.
 */
function parseIdempotencyKey(input) {
    const key = typeof input === "string" ? input.trim() : "";
    if (key.length < exports.MIN_IDEMPOTENCY_KEY_LENGTH ||
        key.length > exports.MAX_IDEMPOTENCY_KEY_LENGTH ||
        !IDEMPOTENCY_KEY_PATTERN.test(key)) {
        return {
            ok: false,
            errors: [
                {
                    field: "Idempotency-Key",
                    message: `Send an Idempotency-Key header of ${exports.MIN_IDEMPOTENCY_KEY_LENGTH}-${exports.MAX_IDEMPOTENCY_KEY_LENGTH} characters (letters, digits, '.', '_', ':' or '-').`,
                },
            ],
        };
    }
    return { ok: true, value: key };
}
