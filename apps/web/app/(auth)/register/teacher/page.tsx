import Link from "next/link";

import { AuthCard } from "../../../../components/auth/AuthCard";
import { TeacherRegistrationForm } from "../../../../components/auth/forms/TeacherRegistrationForm";

export const metadata = {
  title: "Teacher registration",
};

export default function TeacherRegistrationPage() {
  return (
    <AuthCard
      eyebrow="Teacher account"
      title="Apply to teach on Learnova"
      description="Teaching on Learnova follows a verification process. Completed forms are reviewed before a teacher profile becomes visible to students."
      footer={
        <p>
          Different account type?{" "}
          <Link href="/register">See all account types</Link>
        </p>
      }
    >
      <TeacherRegistrationForm />
    </AuthCard>
  );
}
