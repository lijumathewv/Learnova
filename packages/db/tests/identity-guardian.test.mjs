import { after } from "node:test";
import assert from "node:assert/strict";

import {
  cleanupIdentityTestData,
  createUser,
  dbTest,
  expectDatabaseError,
  prisma,
  skipReason,
} from "./helpers.mjs";

after(async () => {
  if (!skipReason) {
    await cleanupIdentityTestData();
    await prisma.$disconnect();
  }
});

async function createStudent() {
  const user = await createUser({ displayName: "Student Profile Owner" });
  const profile = await prisma.studentProfile.create({
    data: { userId: user.id, grade: 7, preferredLanguage: "english" },
  });

  return { user, profile };
}

async function createParent() {
  const user = await createUser({ displayName: "Parent Profile Owner" });
  const profile = await prisma.parentProfile.create({
    data: { userId: user.id },
  });

  return { user, profile };
}

dbTest("guardian links only become ACTIVE after verification", async () => {
  const student = await createStudent();
  const parent = await createParent();

  await expectDatabaseError(
    prisma.guardianStudentRelationship.create({
      data: {
        parentProfileId: parent.profile.id,
        studentProfileId: student.profile.id,
        status: "ACTIVE",
      },
    }),
    /GuardianRelationship_active_requires_verified_check/,
  );

  const link = await prisma.guardianStudentRelationship.create({
    data: {
      parentProfileId: parent.profile.id,
      studentProfileId: student.profile.id,
      status: "ACTIVE",
      verificationStatus: "VERIFIED",
      verifiedAt: new Date(),
    },
  });

  assert.equal(link.status, "ACTIVE");
  assert.equal(link.verificationStatus, "VERIFIED");

  await prisma.user.deleteMany({
    where: { id: { in: [student.user.id, parent.user.id] } },
  });
});

dbTest("a verified guardian link cannot keep a revocation timestamp", async () => {
  const student = await createStudent();
  const parent = await createParent();

  await expectDatabaseError(
    prisma.guardianStudentRelationship.create({
      data: {
        parentProfileId: parent.profile.id,
        studentProfileId: student.profile.id,
        status: "ACTIVE",
        verificationStatus: "VERIFIED",
        verifiedAt: new Date(),
        revokedAt: new Date(),
      },
    }),
    /GuardianRelationship_active_requires_verified_check/,
  );

  await prisma.user.deleteMany({
    where: { id: { in: [student.user.id, parent.user.id] } },
  });
});

dbTest("consent records must reference the student of their guardian link", async () => {
  const student = await createStudent();
  const otherStudent = await createStudent();
  const parent = await createParent();
  const link = await prisma.guardianStudentRelationship.create({
    data: {
      parentProfileId: parent.profile.id,
      studentProfileId: student.profile.id,
    },
  });

  await expectDatabaseError(
    prisma.guardianConsentRecord.create({
      data: {
        guardianRelationshipId: link.id,
        studentProfileId: otherStudent.profile.id,
        purpose: "ACCOUNT_CREATION",
        policyVersion: "guardian-consent-v1",
      },
    }),
    /studentProfileId must match the student/i,
  );

  const consent = await prisma.guardianConsentRecord.create({
    data: {
      guardianRelationshipId: link.id,
      studentProfileId: student.profile.id,
      purpose: "ACCOUNT_CREATION",
      policyVersion: "guardian-consent-v1",
    },
  });

  assert.equal(consent.status, "GRANTED");
  assert.equal(consent.studentProfileId, student.profile.id);

  // Consent rows are ON DELETE RESTRICT on the student profile, so remove the
  // record before deleting its owners.
  await prisma.guardianConsentRecord.delete({ where: { id: consent.id } });
  await prisma.user.deleteMany({
    where: {
      id: {
        in: [student.user.id, otherStudent.user.id, parent.user.id],
      },
    },
  });
});

dbTest("revoked consent requires a timestamp and a policy version", async () => {
  const student = await createStudent();
  const parent = await createParent();
  const link = await prisma.guardianStudentRelationship.create({
    data: {
      parentProfileId: parent.profile.id,
      studentProfileId: student.profile.id,
    },
  });

  await expectDatabaseError(
    prisma.guardianConsentRecord.create({
      data: {
        guardianRelationshipId: link.id,
        studentProfileId: student.profile.id,
        purpose: "AI_TUTORING",
        policyVersion: "guardian-consent-v1",
        status: "REVOKED",
      },
    }),
    /GuardianConsent_status_timestamp_check/,
  );

  await expectDatabaseError(
    prisma.guardianConsentRecord.create({
      data: {
        guardianRelationshipId: link.id,
        studentProfileId: student.profile.id,
        purpose: "AI_TUTORING",
        policyVersion: "   ",
      },
    }),
    /GuardianConsent_policy_version_check/,
  );

  await prisma.user.deleteMany({
    where: { id: { in: [student.user.id, parent.user.id] } },
  });
});

dbTest("a PENDING guardian link is allowed before verification", async () => {
  const student = await createStudent();
  const parent = await createParent();

  const link = await prisma.guardianStudentRelationship.create({
    data: {
      parentProfileId: parent.profile.id,
      studentProfileId: student.profile.id,
    },
  });

  assert.equal(link.status, "PENDING");
  assert.equal(link.verificationStatus, "UNVERIFIED");

  await prisma.user.deleteMany({
    where: { id: { in: [student.user.id, parent.user.id] } },
  });
});

dbTest("teacher approval requires verified identity and a different approver", async () => {
  const teacher = await createUser({ displayName: "Teacher Applicant" });
  const admin = await createUser({ displayName: "Reviewing Admin" });
  const profile = await prisma.teacherProfile.create({
    data: {
      userId: teacher.id,
      introduction: "Experienced middle school mathematics teacher.",
      yearsOfExperience: 6,
    },
  });

  await expectDatabaseError(
    prisma.teacherProfile.update({
      where: { id: profile.id },
      data: {
        approvalStatus: "APPROVED",
        approvedAt: new Date(),
        approvedByUserId: admin.id,
      },
    }),
    /TeacherProfile_approval_check/,
  );

  await expectDatabaseError(
    prisma.teacherProfile.update({
      where: { id: profile.id },
      data: {
        verificationStatus: "APPROVED",
        approvedByUserId: teacher.id,
      },
    }),
    /TeacherProfile_verified_timestamp_check|TeacherProfile_no_self_approval_check/,
  );

  const approved = await prisma.teacherProfile.update({
    where: { id: profile.id },
    data: {
      verificationStatus: "APPROVED",
      verifiedAt: new Date(),
      approvalStatus: "APPROVED",
      approvedAt: new Date(),
      approvedByUserId: admin.id,
    },
  });

  assert.equal(approved.approvalStatus, "APPROVED");
  assert.equal(approved.verificationStatus, "APPROVED");

  await prisma.user.deleteMany({
    where: { id: { in: [teacher.id, admin.id] } },
  });
});

dbTest("teacher approval can never be self-granted", async () => {
  const teacher = await createUser({ displayName: "Self Approving Teacher" });
  const profile = await prisma.teacherProfile.create({
    data: {
      userId: teacher.id,
      introduction: "Experienced middle school science teacher.",
      yearsOfExperience: 3,
    },
  });

  await expectDatabaseError(
    prisma.teacherProfile.update({
      where: { id: profile.id },
      data: {
        approvalStatus: "APPROVED",
        verificationStatus: "APPROVED",
        verifiedAt: new Date(),
        approvedAt: new Date(),
        approvedByUserId: teacher.id,
      },
    }),
    /TeacherProfile_no_self_approval_check/,
  );

  await prisma.user.delete({ where: { id: teacher.id } });
});

dbTest("teacher class levels are limited to grades 1-12", async () => {
  const teacher = await createUser({ displayName: "Class Range Teacher" });
  const profile = await prisma.teacherProfile.create({
    data: {
      userId: teacher.id,
      introduction: "Experienced primary school language teacher.",
      yearsOfExperience: 2,
    },
  });

  await expectDatabaseError(
    prisma.teacherClassLevel.create({
      data: { teacherProfileId: profile.id, grade: 0 },
    }),
    /TeacherClassLevel_grade_range_check/,
  );

  const level = await prisma.teacherClassLevel.create({
    data: { teacherProfileId: profile.id, grade: 12 },
  });

  assert.equal(level.grade, 12);
  await prisma.user.delete({ where: { id: teacher.id } });
});

