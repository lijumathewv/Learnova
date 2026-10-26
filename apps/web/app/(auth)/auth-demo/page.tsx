import Link from "next/link";
import { notFound } from "next/navigation";
import { NoticeBanner, PasswordStrengthIndicator } from "@learnpassport/ui-web";

import { AuthCard } from "../../../components/auth/AuthCard";
import { AuthSuccessMessage } from "../../../components/auth/AuthSuccessMessage";
import { computePasswordStrength } from "../../../lib/auth/validation";
import styles from "../../../components/auth/forms/form.module.css";

export const metadata = {
  title: "Auth states",
  robots: { index: false, follow: false },
};

/**
 * Development-only showcase for authentication states that a visitor cannot
 * reach while the identity service is unconnected.
 */
const STRENGTH_SAMPLES = [
  "abcdef",
  "abcdefgh",
  "Abcdefgh",
  "Abcdefg1",
  "Abcdefg1!",
] as const;

const AUTH_SCREENS = [
  { href: "/login", label: "Log in" },
  { href: "/register", label: "Create an account" },
  { href: "/register/student", label: "Student registration" },
  { href: "/register/teacher", label: "Teacher registration" },
  { href: "/register/parent", label: "Parent registration" },
  { href: "/forgot-password", label: "Forgot password" },
  { href: "/reset-password", label: "Reset password without a token" },
  { href: "/verify-email", label: "Verify email" },
];

export default function AuthDemoPage() {
  if (process.env.NODE_ENV === "production") {
    notFound();
  }

  return (
    <AuthCard
      eyebrow="Development preview"
      title="Authentication states"
      description="Every screen below validates locally only. This page exists so banner, password strength and link states can be reviewed before the backend identity service exists."
      footer={
        <p>
          This page returns 404 in production builds. <Link href="/login">Go to log in</Link>
        </p>
      }
    >
      <div className={styles.stack}>
        <AuthSuccessMessage
          title="Success state example"
          message="No authentication flow produces this state yet. It will be shown only after a backend response confirms the action."
        />

        <NoticeBanner tone="error" title="Error state example">
          <p>
            Form-level errors list each problem and link to the field that needs
            attention.
          </p>
        </NoticeBanner>

        <NoticeBanner tone="warning" title="Warning state example">
          <p>
            Warnings explain what cannot be completed instead of implying that
            something happened.
          </p>
        </NoticeBanner>
      </div>

      <div className={styles.panel}>
        <p className={styles.panelTitle}>Password strength states</p>

        {STRENGTH_SAMPLES.map((password) => (
          <div key={password} className={styles.stack}>
            <p className={styles.panelText}>
              Sample password: <code>{password}</code>
            </p>
            <PasswordStrengthIndicator
              strength={computePasswordStrength(password)}
            />
          </div>
        ))}
      </div>

      <nav aria-label="Authentication screens" className={styles.panel}>
        <p className={styles.panelTitle}>Screens</p>
        <ul className={styles.bulletList}>
          {AUTH_SCREENS.map((screen) => (
            <li key={screen.href}>
              <span className={styles.bullet} aria-hidden="true">
                →
              </span>
              <Link className={styles.link} href={screen.href}>
                {screen.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </AuthCard>
  );
}
