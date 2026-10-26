"use client";

import Link from "next/link";
import { Button, FormError, Input } from "@learnpassport/ui-web";

import {
  PASSWORD_RESET_REQUEST_PENDING_DETAIL,
  PASSWORD_RESET_REQUEST_PENDING_MESSAGE,
} from "../../../lib/auth/messages";
import { useAuthForm } from "../../../lib/auth/useAuthForm";
import type { ForgotPasswordValues } from "../../../lib/auth/validation";
import { validateForgotPassword } from "../../../lib/auth/validation";
import { AuthFormNotice } from "../AuthFormNotice";
import styles from "./form.module.css";

const INITIAL_VALUES: ForgotPasswordValues = { email: "" };

export function ForgotPasswordForm() {
  const form = useAuthForm<ForgotPasswordValues>({
    initialValues: INITIAL_VALUES,
    validate: validateForgotPassword,
  });

  return (
    <form className={styles.form} onSubmit={form.handleSubmit} noValidate>
      <AuthFormNotice
        pending={form.isIntegrationPending}
        pendingTitle={PASSWORD_RESET_REQUEST_PENDING_MESSAGE}
        pendingMessage={PASSWORD_RESET_REQUEST_PENDING_DETAIL}
      />

      <FormError items={form.errorItems} />

      <Input
        id="email"
        label="Email address"
        type="email"
        name="email"
        inputMode="email"
        autoComplete="email"
        required
        helperText="Enter the address you registered with."
        value={form.values.email}
        error={form.errors.email}
        onChange={(event) => form.setFieldValue("email", event.target.value)}
        onBlur={() => form.handleBlur("email")}
      />

      <Button
        type="submit"
        size="lg"
        className={styles.submit}
        loading={form.isSubmitting}
      >
        {form.isSubmitting ? "Checking your details" : "Request a reset link"}
      </Button>

      <div className={styles.links}>
        <Link className={styles.link} href="/login">
          Back to log in
        </Link>

        <span>
          New to Learnova?{" "}
          <Link className={styles.link} href="/register">
            Create an account
          </Link>
        </span>
      </div>
    </form>
  );
}
