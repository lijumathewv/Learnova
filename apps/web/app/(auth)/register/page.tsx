import Link from "next/link";

import { ACCOUNT_TYPES } from "../../../lib/auth/roles";
import { AuthCard } from "../../../components/auth/AuthCard";
import {
  RoleSelectionCard,
  RoleSelectionList,
} from "../../../components/auth/RoleSelectionCard";

export const metadata = {
  title: "Create an account",
};

export default function RegisterPage() {
  return (
    <AuthCard
      eyebrow="Get started"
      title="Create your Learnova account"
      description="Choose the account type that fits you. Each form explains what the account can do and what still needs to be verified."
      footer={
        <p>
          Already have an account? <Link href="/login">Log in</Link>
        </p>
      }
    >
      <RoleSelectionList>
        {ACCOUNT_TYPES.map((option) => (
          <RoleSelectionCard key={option.role} option={option} />
        ))}
      </RoleSelectionList>
    </AuthCard>
  );
}
