"use client";

import Link from "next/link";
import {
  Button,
  FormError,
  NoticeBanner,
  PasswordInput,
  PasswordStrengthIndicator,
} from "@learnpassport/ui-web";

import {
  PASSWORD_RESET_PENDING_DETAIL,
  PASSWORD_RESET_PENDING_MESSAGE,
  RESET_TOKEN_MISSING_DETAIL,
  RESET_TOKEN_MISSING_TITLE,
} from "../../../lib/auth/messages";
import { useAuthForm } from "../../../lib/auth/useAuthForm";
import type { ResetPasswordValues } from "../../../lib/auth/validation";
import {
  computePasswordStrength,
  MIN_PASSWORD_LENGTH,
  validateResetPassword,
} from "../../../lib/auth/validation";
import { AuthFormNotice } from "../AuthFormNotice";
import styles from "./form.module.css";

const INITIAL_VALUES: ResetPasswordValues = {
  password: "",
  confirmPassword: "",
};

export interface ResetPasswordFormProps {
  /**
   * Whether the page received a reset token in the URL. A token's validity can
   * only be confirmed by the backend, so this only controls whether the fields
   * are shown.
   */
  hasToken: boolean;
}

export function ResetPasswordForm({ hasToken }: ResetPasswordFormProps) {
  const form = useAuthForm<ResetPasswordValues>({
    initialValues: INITIAL_VALUES,
    validate: validateResetPassword,
  });

  if (!hasToken) {
    return (
      <div className={styles.stack}>
        <NoticeBanner tone="warning" title={RESET_TOKEN_MISSING_TITLE}>
          <p>{RESET_TOKEN_MISSING_DETAIL}</p>
        </NoticeBanner>

        <div className={styles.links}>
          <Link className={styles.link} href="/forgot-password">
            Request a reset link
          </Link>

          <Link className={styles.link} href="/login">
            Back to log in
          </Link>
        </div>
      </div>
    );
  }

  const strength = computePasswordStrength(form.values.password);

  return (
    <form className={styles.form} onSubmit={form.handleSubmit} noValidate>
      <AuthFormNotice
        pending={form.isIntegrationPending}
        pendingTitle={PASSWORD_RESET_PENDING_MESSAGE}
        pendingMessage={PASSWORD_RESET_PENDING_DETAIL}
      />

      <FormError items={form.errorItems} />

      <div className={styles.stack}>
        <PasswordInput
          id="password"
          label="New password"
          name="new-password"
          autoComplete="new-password"
          required
          hint={`Use at least ${MIN_PASSWORD_LENGTH} characters.`}
          value={form.values.password}
          error={form.errors.password}
          onChange={(event) =>
            form.setFieldValue("password", event.target.value)
          }
          onBlur={() => form.handleBlur("password")}
        />
        <PasswordStrengthIndicator strength={strength} />
      </div>

      <PasswordInput
        id="confirmPassword"
        label="Confirm new password"
        name="confirm-password"
        autoComplete="new-password"
        required
        value={form.values.confirmPassword}
        error={form.errors.confirmPassword}
        onChange={(event) =>
          form.setFieldValue("confirmPassword", event.target.value)
        }
        onBlur={() => form.handleBlur("confirmPassword")}
      />

      <Button
        type="submit"
        size="lg"
        className={styles.submit}
        loading={form.isSubmitting}
      >
        {form.isSubmitting ? "Checking your details" : "Set new password"}
      </Button>

      <div className={styles.links}>
        <Link className={styles.link} href="/login">
          Back to log in
        </Link>

        <Link className={styles.link} href="/forgot-password">
          Request a new link
        </Link>
      </div>
    </form>
  );
}
