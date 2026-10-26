import { after } from "node:test";
import assert from "node:assert/strict";

import {
  cleanupIdentityTestData,
  createUser,
  dbTest,
  expectDatabaseError,
  prisma,
  skipReason,
  uniqueEmail,
} from "./helpers.mjs";

after(async () => {
  if (!skipReason) {
    await cleanupIdentityTestData();
    await prisma.$disconnect();
  }
});

dbTest("normalized email is unique across different source spellings", async () => {
  const email = uniqueEmail("duplicate");

  await createUser({ email });

  await expectDatabaseError(
    createUser({ email: email.toUpperCase() }),
    /normalizedEmail|Unique constraint/i,
  );
});

dbTest("raw email keeps its original casing while normalizedEmail is lower-case", async () => {
  const email = uniqueEmail("Case").toUpperCase();

  const user = await createUser({ email });

  assert.equal(user.email, email);
  assert.equal(user.normalizedEmail, email.toLowerCase());
  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("normalizedEmail must equal the lower-case trimmed email", async () => {
  const email = uniqueEmail("mismatch");

  await expectDatabaseError(
    prisma.user.create({
      data: {
        email,
        normalizedEmail: email.toUpperCase(),
        displayName: "Mismatched Email Person",
      },
    }),
    /User_normalized_email_check/,
  );
});

dbTest("an ACTIVE account requires a verification timestamp", async () => {
  await expectDatabaseError(
    createUser({ status: "ACTIVE" }),
    /User_active_requires_verification_check/,
  );

  const verified = await createUser({
    status: "ACTIVE",
    emailVerifiedAt: new Date(),
  });

  assert.equal(verified.status, "ACTIVE");
  await prisma.user.delete({ where: { id: verified.id } });
});

dbTest("plaintext passwords are rejected by the credential check", async () => {
  const user = await createUser();

  await expectDatabaseError(
    prisma.userCredential.create({
      data: {
        userId: user.id,
        passwordHash: "correct horse battery staple",
        passwordChangedAt: new Date(),
      },
    }),
    /UserCredential_argon2id_hash_check/,
  );

  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("Argon2id hashes are accepted and version must be positive", async () => {
  const user = await createUser();
  const passwordHash = "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$c29tZWhhc2g";

  const credential = await prisma.userCredential.create({
    data: { userId: user.id, passwordHash, passwordChangedAt: new Date() },
  });

  assert.equal(credential.algorithm, "ARGON2ID");
  assert.equal(credential.version, 1);

  await expectDatabaseError(
    prisma.userCredential.update({
      where: { userId: user.id },
      data: { version: 0 },
    }),
    /UserCredential_version_positive_check/,
  );

  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("self-registration cannot grant the ADMIN role", async () => {
  const user = await createUser();

  await expectDatabaseError(
    prisma.userRole.create({
      data: { userId: user.id, role: "ADMIN", source: "SELF_REGISTRATION" },
    }),
    /UserRole_admin_provisioning_check/,
  );

  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("an administrator cannot provision ADMIN onto their own account", async () => {
  const admin = await createUser({ displayName: "Self Granting Admin" });

  await expectDatabaseError(
    prisma.userRole.create({
      data: {
        userId: admin.id,
        role: "ADMIN",
        source: "ADMIN_PROVISIONING",
        grantedByUserId: admin.id,
      },
    }),
    /UserRole_admin_provisioning_check/,
  );

  await prisma.user.delete({ where: { id: admin.id } });
});

dbTest("ADMIN provisioning requires a different granting administrator", async () => {
  const grantingAdmin = await createUser({ displayName: "Granting Admin" });
  const newAdmin = await createUser({ displayName: "Provisioned Admin" });

  const role = await prisma.userRole.create({
    data: {
      userId: newAdmin.id,
      role: "ADMIN",
      source: "ADMIN_PROVISIONING",
      grantedByUserId: grantingAdmin.id,
    },
  });

  assert.equal(role.role, "ADMIN");
  assert.equal(role.source, "ADMIN_PROVISIONING");

  await prisma.user.delete({ where: { id: newAdmin.id } });
  await prisma.user.delete({ where: { id: grantingAdmin.id } });
});

dbTest("public roles can be self-registered exactly once", async () => {
  const user = await createUser();

  await prisma.userRole.create({ data: { userId: user.id, role: "STUDENT" } });

  await expectDatabaseError(
    prisma.userRole.create({ data: { userId: user.id, role: "STUDENT" } }),
    /UserRole_userId_role_key|Unique constraint/i,
  );

  await prisma.userRole.create({ data: { userId: user.id, role: "PARENT" } });
  await prisma.user.delete({ where: { id: user.id } });
});

dbTest("student grade, language and teacher experience ranges are enforced", async () => {
  const student = await createUser();
  const teacher = await createUser();

  await expectDatabaseError(
    prisma.studentProfile.create({
      data: { userId: student.id, grade: 13, preferredLanguage: "english" },
    }),
    /StudentProfile_grade_range_check/,
  );

  await expectDatabaseError(
    prisma.studentProfile.create({
      data: { userId: student.id, grade: 7, preferredLanguage: "English" },
    }),
    /StudentProfile_language_check/,
  );

  await expectDatabaseError(
    prisma.teacherProfile.create({
      data: {
        userId: teacher.id,
        introduction: "Experienced middle school mathematics teacher.",
        yearsOfExperience: 61,
      },
    }),
    /TeacherProfile_experience_range_check/,
  );

  await prisma.user.deleteMany({
    where: { id: { in: [student.id, teacher.id] } },
  });
});
