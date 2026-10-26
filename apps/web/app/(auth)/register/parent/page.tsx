import Link from "next/link";

import { AuthCard } from "../../../../components/auth/AuthCard";
import { ParentRegistrationForm } from "../../../../components/auth/forms/ParentRegistrationForm";

export const metadata = {
  title: "Parent registration",
};

export default function ParentRegistrationPage() {
  return (
    <AuthCard
      eyebrow="Parent account"
      title="Create a parent account"
      description="Follow your child's learning progress and keep their tutoring activity in view."
      footer={
        <p>
          Different account type?{" "}
          <Link href="/register">See all account types</Link>
        </p>
      }
    >
      <ParentRegistrationForm />
    </AuthCard>
  );
}
