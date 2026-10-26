import Link from "next/link";

import { AuthCard } from "../../../components/auth/AuthCard";
import { LoginForm } from "../../../components/auth/forms/LoginForm";

export const metadata = {
  title: "Log in",
};

export default function LoginPage() {
  return (
    <AuthCard
      eyebrow="Welcome back"
      title="Log in to Learnova"
      description="Use the email address and password you registered with."
      footer={
        <p>
          No account yet? <Link href="/register">Create one</Link>
        </p>
      }
    >
      <LoginForm />
    </AuthCard>
  );
}
