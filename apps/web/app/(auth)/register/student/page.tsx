import Link from "next/link";

import { AuthCard } from "../../../../components/auth/AuthCard";
import { StudentRegistrationForm } from "../../../../components/auth/forms/StudentRegistrationForm";

export const metadata = {
  title: "Student registration",
};

export default function StudentRegistrationPage() {
  return (
    <AuthCard
      eyebrow="Student account"
      title="Create a student account"
      description="Classes 1 to 12 are supported. A parent or guardian needs to complete verification before a student account is enabled."
      footer={
        <p>
          Different account type?{" "}
          <Link href="/register">See all account types</Link>
        </p>
      }
    >
      <StudentRegistrationForm />
    </AuthCard>
  );
}
