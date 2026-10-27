import { Inject, Injectable } from "@nestjs/common";
import {
  parseUpdateStudentProfileRequest,
  parseUpdateTeacherProfileRequest,
  serializeParentSelfProfile,
  serializeStudentSelfProfile,
  serializeTeacherSelfProfile,
  type ParentSelfProfileResponse,
  type StudentSelfProfileResponse,
  type TeacherSelfProfileResponse,
} from "@learnpassport/contracts";
import { ApiException } from "../common/api-errors";
import { PrismaService } from "../prisma/prisma.service";
import type { AuthorizationRequest } from "./authorization-context";
import { requestIdOf } from "./authorization-context.service";
import { ResourceAuthorizationService } from "./resource-authorization.service";

/**
 * Self-service profile application service (Phase 4.2.5).
 *
 * Each method delegates the ownership proof to `ResourceAuthorizationService`
 * before reading or writing, and returns a serializer output rather than a
 * database row: the process of turning a row into a response is where an
 * accidental field leak would happen, so it happens exactly once, in the
 * contract package, against an explicit allowlist.
 *
 * Updates are limited to the fields the contract marks updatable. Grade,
 * subjects, classes, languages, verification and approval are not writable here:
 * they belong to a review or catalogue workflow that this phase does not own.
 */
@Injectable()
export class ProfileService {
  constructor(
    @Inject(ResourceAuthorizationService)
    private readonly resources: ResourceAuthorizationService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async readStudentSelf(request: AuthorizationRequest): Promise<StudentSelfProfileResponse> {
    const profile = await this.resources.requireStudentProfile(request, "students.me.read");

    return { profile: serializeStudentSelfProfile(profile) };
  }

  async updateStudentSelf(
    request: AuthorizationRequest,
    body: unknown,
  ): Promise<StudentSelfProfileResponse> {
    const profile = await this.resources.requireStudentProfile(request, "students.me.update");
    const parsed = parseUpdateStudentProfileRequest(body);

    if (!parsed.ok) {
      throw ApiException.validation(requestIdOf(request), parsed.errors);
    }

    const updated = await this.prisma.studentProfile.update({
      where: { id: profile.id },
      data: { preferredLanguage: parsed.value.preferredLanguage },
      // The response is built from the row the database actually stored, not from
      // the request body or the pre-update read, so the caller sees the real state.
      select: { id: true, grade: true, preferredLanguage: true, updatedAt: true },
    });

    return { profile: serializeStudentSelfProfile(updated) };
  }

  async readParentSelf(request: AuthorizationRequest): Promise<ParentSelfProfileResponse> {
    const profile = await this.resources.requireParentProfile(request, "parents.me.read");

    return {
      profile: serializeParentSelfProfile(profile.id, profile.verifiedGuardianLinks),
    };
  }

  async readTeacherSelf(request: AuthorizationRequest): Promise<TeacherSelfProfileResponse> {
    const profile = await this.resources.requireTeacherProfile(request, "teachers.me.read");

    return { profile: serializeTeacherSelfProfile(profile) };
  }

  async updateTeacherSelf(
    request: AuthorizationRequest,
    body: unknown,
  ): Promise<TeacherSelfProfileResponse> {
    const profile = await this.resources.requireTeacherProfile(request, "teachers.me.update");
    const parsed = parseUpdateTeacherProfileRequest(body);

    if (!parsed.ok) {
      throw ApiException.validation(requestIdOf(request), parsed.errors);
    }

    const updated = await this.prisma.teacherProfile.update({
      where: { id: profile.id },
      data: parsed.value,
      select: {
        id: true,
        introduction: true,
        yearsOfExperience: true,
        verificationStatus: true,
        approvalStatus: true,
        updatedAt: true,
        subjects: { select: { subject: { select: { code: true } } } },
        classes: { select: { grade: true } },
        languages: { select: { languageCode: true } },
      },
    });

    // `parsed.value` only ever contains fields from the contract allowlist, so a
    // caller cannot smuggle `verificationStatus` or `approvalStatus` into an
    // update: the parser rejects unknown fields before this line runs.
    return {
      profile: serializeTeacherSelfProfile({
        ...updated,
        classLevels: updated.classes,
      }),
    };
  }
}
