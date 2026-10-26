"use client";

import Link from "next/link";
import {
  Button,
  CheckboxField,
  FormError,
  Input,
  PasswordInput,
  PasswordStrengthIndicator,
} from "@learnpassport/ui-web";

import {
  PARENT_REGISTRATION_PENDING_DETAIL,
  PARENT_REGISTRATION_PENDING_MESSAGE,
  TERMS_NOTICE,
} from "../../../lib/auth/messages";
import { useAuthForm } from "../../../lib/auth/useAuthForm";
import type { ParentRegistrationValues } from "../../../lib/auth/validation";
import {
  computePasswordStrength,
  MIN_PASSWORD_LENGTH,
  validateParentRegistration,
} from "../../../lib/auth/validation";
import { AuthFormNotice } from "../AuthFormNotice";
import styles from "./form.module.css";

const INITIAL_VALUES: ParentRegistrationValues = {
  fullName: "",
  email: "",
  password: "",
  confirmPassword: "",
  acceptedTerms: false,
};

export function ParentRegistrationForm() {
  const form = useAuthForm<ParentRegistrationValues>({
    initialValues: INITIAL_VALUES,
    validate: validateParentRegistration,
  });

  const strength = computePasswordStrength(form.values.password);

  return (
    <form className={styles.form} onSubmit={form.handleSubmit} noValidate>
      <AuthFormNotice
        pending={form.isIntegrationPending}
        pendingTitle={PARENT_REGISTRATION_PENDING_MESSAGE}
        pendingMessage={PARENT_REGISTRATION_PENDING_DETAIL}
      />

      <FormError items={form.errorItems} />

      <div className={styles.fields}>
        <Input
          id="fullName"
          label="Full name"
          name="name"
          autoComplete="name"
          required
          value={form.values.fullName}
          error={form.errors.fullName}
          onChange={(event) =>
            form.setFieldValue("fullName", event.target.value)
          }
          onBlur={() => form.handleBlur("fullName")}
        />

        <Input
          id="email"
          label="Email address"
          type="email"
          name="email"
          inputMode="email"
          autoComplete="email"
          required
          value={form.values.email}
          error={form.errors.email}
          onChange={(event) => form.setFieldValue("email", event.target.value)}
          onBlur={() => form.handleBlur("email")}
        />

        <div className={styles.stack}>
          <PasswordInput
            id="password"
            label="Password"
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
          label="Confirm password"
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
      </div>

      <div className={styles.panel}>
        <p className={styles.panelTitle}>Linking a child account</p>
        <p className={styles.panelText}>
          A parent account is created separately from a student account. Linking
          a child needs the student&apos;s verified authorization, so no link is
          created from this form.
        </p>
      </div>

      <CheckboxField
        id="acceptedTerms"
        name="acceptedTerms"
        label="I accept the Learnova Terms of Service and Privacy Policy"
        hint={TERMS_NOTICE}
        checked={form.values.acceptedTerms}
        error={form.errors.acceptedTerms}
        onChange={(event) =>
          form.setFieldValue("acceptedTerms", event.target.checked)
        }
      />

      <Button
        type="submit"
        size="lg"
        className={styles.submit}
        loading={form.isSubmitting}
      >
        {form.isSubmitting ? "Checking your details" : "Create parent account"}
      </Button>

      <div className={styles.links}>
        <Link className={styles.link} href="/register">
          Back to account types
        </Link>

        <span>
          Already registered?{" "}
          <Link className={styles.link} href="/login">
            Log in
          </Link>
        </span>
      </div>
    </form>
  );
}
