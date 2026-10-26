import Link from "next/link";

import { AuthCard } from "../../../components/auth/AuthCard";
import { ForgotPasswordForm } from "../../../components/auth/forms/ForgotPasswordForm";

export const metadata = {
  title: "Forgot password",
};

export default function ForgotPasswordPage() {
  return (
    <AuthCard
      eyebrow="Account recovery"
      title="Reset your password"
      description="Enter the email address on your account. When email delivery is connected, a reset link will be sent to that address."
      footer={
        <p>
          Remembered it? <Link href="/login">Back to log in</Link>
        </p>
      }
    >
      <ForgotPasswordForm />
    </AuthCard>
  );
}
