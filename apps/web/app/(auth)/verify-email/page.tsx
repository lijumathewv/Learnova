import Link from "next/link";
import { Button, NoticeBanner, getButtonClassName } from "@learnpassport/ui-web";

import { AuthCard } from "../../../components/auth/AuthCard";
import {
  EMAIL_VERIFICATION_PENDING_DETAIL,
  EMAIL_VERIFICATION_PENDING_MESSAGE,
} from "../../../lib/auth/messages";
import styles from "../../../components/auth/forms/form.module.css";

export const metadata = {
  title: "Verify your email",
};

export default function VerifyEmailPage() {
  return (
    <AuthCard
      eyebrow="Email verification"
      title="Confirm your email address"
      description="A verified email address is required before an account can be used, and before a guardian can approve a student account."
      footer={
        <p>
          Already verified? <Link href="/login">Log in</Link>
        </p>
      }
    >
      <NoticeBanner
        tone="warning"
        title={EMAIL_VERIFICATION_PENDING_MESSAGE}
      >
        <p>{EMAIL_VERIFICATION_PENDING_DETAIL}</p>
      </NoticeBanner>

      <div className={styles.panel}>
        <p className={styles.panelTitle}>What verification will involve</p>
        <ol className={styles.steps}>
          <li>You enter the email address for your account.</li>
          <li>The backend sends a single-use link to that address.</li>
          <li>Opening the link marks the address as verified.</li>
        </ol>
        <p className={styles.panelText}>
          None of these steps run yet, and no email is sent from this page.
        </p>
      </div>

      <div className={styles.stack}>
        <Button
          variant="outline"
          disabled
          className={styles.submit}
          aria-describedby="resend-unavailable"
        >
          Resend verification email
        </Button>
        <p id="resend-unavailable" className={styles.panelText}>
          Resending stays disabled until the backend identity service is
          connected.
        </p>
      </div>

      <Link className={getButtonClassName({ variant: "primary" })} href="/register">
        Back to account types
      </Link>
    </AuthCard>
  );
}
