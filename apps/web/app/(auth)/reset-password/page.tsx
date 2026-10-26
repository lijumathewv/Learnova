import Link from "next/link";

import { AuthCard } from "../../../components/auth/AuthCard";
import { ResetPasswordForm } from "../../../components/auth/forms/ResetPasswordForm";
import { readResetToken } from "../../../lib/auth/query";
import type { TokenQueryParams } from "../../../lib/auth/query";

export const metadata = {
  title: "Choose a new password",
};

interface ResetPasswordPageProps {
  searchParams: Promise<TokenQueryParams>;
}

export default async function ResetPasswordPage({
  searchParams,
}: ResetPasswordPageProps) {
  const params = await searchParams;
  const token = readResetToken(params);

  return (
    <AuthCard
      eyebrow="Account recovery"
      title="Choose a new password"
      description="Reset links are single use and expire. A new password is only saved once the backend confirms the token."
      footer={
        <p>
          Need a new link? <Link href="/forgot-password">Request one</Link>
        </p>
      }
    >
      <ResetPasswordForm hasToken={Boolean(token)} />
    </AuthCard>
  );
}
