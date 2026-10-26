import { Inject, Injectable } from "@nestjs/common";
import {
  serializeAuthenticatedUser,
  type AuthenticatedUser,
  type SerializableUser,
} from "@learnpassport/contracts";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Loads the safe public representation of an account.
 *
 * Only allowlisted columns are selected, so a password hash, a credential
 * version, an IP digest or an audit row can never reach a response even if a
 * DTO changes later. Roles come from `UserRole` with revoked grants filtered
 * out: the database, not the token, is the authority.
 */
@Injectable()
export class AuthUserService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async loadPublicUser(userId: string): Promise<AuthenticatedUser | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        displayName: true,
        status: true,
        emailVerifiedAt: true,
        createdAt: true,
        roles: { where: { revokedAt: null }, select: { role: true } },
        studentProfile: { select: { grade: true, preferredLanguage: true } },
        teacherProfile: {
          select: {
            introduction: true,
            yearsOfExperience: true,
            verificationStatus: true,
            approvalStatus: true,
            subjects: { select: { subject: { select: { code: true } } } },
            classes: { select: { grade: true } },
            languages: { select: { languageCode: true } },
          },
        },
        parentProfile: {
          select: {
            guardianRelationships: {
              where: { status: "ACTIVE", revokedAt: null },
              select: { id: true },
            },
          },
        },
      },
    });

    if (!user) {
      return null;
    }

    const serializable: SerializableUser = {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      status: user.status,
      emailVerifiedAt: user.emailVerifiedAt,
      createdAt: user.createdAt,
      roles: user.roles,
      studentProfile: user.studentProfile,
      teacherProfile: user.teacherProfile,
      parentProfile: user.parentProfile
        ? { verifiedGuardianLinks: user.parentProfile.guardianRelationships.length }
        : null,
    };

    return serializeAuthenticatedUser(serializable);
  }
}
