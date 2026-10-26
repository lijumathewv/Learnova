"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.serializeAuthenticatedUser = serializeAuthenticatedUser;
exports.serializeSessionSummary = serializeSessionSummary;
exports.serializeSessionList = serializeSessionList;
const enums_1 = require("./enums");
function toIsoString(value) {
    if (value === null || value === undefined) {
        return null;
    }
    return value instanceof Date
        ? value.toISOString()
        : new Date(value).toISOString();
}
function toRequiredIsoString(value) {
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
/**
 * Active role names in a stable order. Callers must filter out revoked
 * assignments before serializing: only `revokedAt IS NULL` rows are effective.
 */
function normalizeRoles(roles) {
    const names = (roles ?? []).map((entry) => typeof entry === "string" ? entry : entry.role);
    return [...new Set(names)].filter(enums_1.isRole).sort();
}
function serializeAuthenticatedUser(user) {
    const result = {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        status: user.status,
        roles: normalizeRoles(user.roles),
        emailVerifiedAt: toIsoString(user.emailVerifiedAt),
        createdAt: toRequiredIsoString(user.createdAt),
    };
    if (user.studentProfile) {
        result.studentProfile = {
            grade: user.studentProfile.grade,
            preferredLanguage: user.studentProfile.preferredLanguage,
        };
    }
    if (user.teacherProfile) {
        const profile = user.teacherProfile;
        result.teacherProfile = {
            introduction: profile.introduction,
            yearsOfExperience: profile.yearsOfExperience,
            verificationStatus: profile.verificationStatus,
            approvalStatus: profile.approvalStatus,
            subjects: (profile.subjects ?? []).map((entry) => entry.subject.code).sort(),
            classes: (profile.classLevels ?? [])
                .map((entry) => entry.grade)
                .sort((left, right) => left - right),
            languages: (profile.languages ?? [])
                .map((entry) => entry.languageCode)
                .sort(),
        };
    }
    if (user.parentProfile) {
        result.parentProfile = {
            verifiedGuardianLinks: Math.max(0, user.parentProfile.verifiedGuardianLinks ?? 0),
        };
    }
    return result;
}
function serializeSessionSummary(session) {
    return {
        id: session.id,
        clientType: session.clientType,
        status: session.status,
        createdAt: toRequiredIsoString(session.createdAt),
        lastActiveAt: toRequiredIsoString(session.lastActivityAt),
        expiresAt: toRequiredIsoString(session.expiresAt),
        revokedAt: toIsoString(session.revokedAt),
        deviceLabel: session.deviceLabel ?? null,
        userAgent: session.userAgent ?? null,
    };
}
function serializeSessionList(sessions) {
    return sessions.map(serializeSessionSummary);
}
