import { Inject, Injectable } from "@nestjs/common";
import {
  parseStudentIdParam,
  serializeGuardianLink,
  serializeGuardianStudent,
  type GuardianStudentListResponse,
  type GuardianStudentProfileResponse,
} from "@learnpassport/contracts";
import { ApiException } from "../common/api-errors";
import type { AuthorizationRequest } from "./authorization-context";
import { requestIdOf } from "./authorization-context.service";
import { ResourceAuthorizationService } from "./resource-authorization.service";

/**
 * Guardian-facing reads (Phase 4.2.5).
 *
 * Both methods answer only what a verified, consenting guardian may know about a
 * child: the list carries relationship state and granted purposes, and the single
 * read carries a display name, a grade and a language. No account identifier, no
 * email address and no credential information is reachable from here.
 */
@Injectable()
export class GuardianService {
  constructor(
    @Inject(ResourceAuthorizationService)
    private readonly resources: ResourceAuthorizationService,
  ) {}

  async listStudents(request: AuthorizationRequest): Promise<GuardianStudentListResponse> {
    const links = await this.resources.listGuardianLinks(
      request,
      "parents.me.students.list",
    );

    return { students: links.map((link) => serializeGuardianLink(link)) };
  }

  async readStudent(
    request: AuthorizationRequest,
    rawStudentId: unknown,
  ): Promise<GuardianStudentProfileResponse> {
    const parsed = parseStudentIdParam(rawStudentId);

    if (!parsed.ok) {
      throw ApiException.validation(requestIdOf(request), parsed.errors);
    }

    const access = await this.resources.requireGuardianStudentAccess({
      request,
      routeId: "parents.me.students.read",
      studentProfileId: parsed.value.studentId,
      // Showing a linked profile is the reading action this phase can gate; the
      // consent purpose it needs is declared in the contract, not here.
      action: "READ_LINKED_PROFILE",
    });

    return {
      student: serializeGuardianStudent({
        id: access.student.id,
        grade: access.student.grade,
        preferredLanguage: access.student.preferredLanguage,
        user: { displayName: access.student.displayName },
      }),
    };
  }
}
