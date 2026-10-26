"use client";

import Link from "next/link";
import {
  Button,
  CheckboxField,
  FormError,
  Input,
  PasswordInput,
  PasswordStrengthIndicator,
  SelectField,
} from "@learnpassport/ui-web";

import {
  GUARDIAN_CONSENT_NOTICE,
  STUDENT_REGISTRATION_PENDING_DETAIL,
  STUDENT_REGISTRATION_PENDING_MESSAGE,
  TERMS_NOTICE,
} from "../../../lib/auth/messages";
import { useAuthForm } from "../../../lib/auth/useAuthForm";
import type { StudentRegistrationValues } from "../../../lib/auth/validation";
import {
  computePasswordStrength,
  GRADE_OPTIONS,
  LANGUAGE_OPTIONS,
  MIN_PASSWORD_LENGTH,
  validateStudentRegistration,
} from "../../../lib/auth/validation";
import { AuthFormNotice } from "../AuthFormNotice";
import styles from "./form.module.css";

const INITIAL_VALUES: StudentRegistrationValues = {
  fullName: "",
  email: "",
  password: "",
  confirmPassword: "",
  grade: "",
  language: "",
  guardianConsent: false,
  acceptedTerms: false,
};

export function StudentRegistrationForm() {
  const form = useAuthForm<StudentRegistrationValues>({
    initialValues: INITIAL_VALUES,
    validate: validateStudentRegistration,
  });

  const strength = computePasswordStrength(form.values.password);

  return (
    <form className={styles.form} onSubmit={form.handleSubmit} noValidate>
      <AuthFormNotice
        pending={form.isIntegrationPending}
        pendingTitle={STUDENT_REGISTRATION_PENDING_MESSAGE}
        pendingMessage={STUDENT_REGISTRATION_PENDING_DETAIL}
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
          helperText="Use an address a parent or guardian can access too."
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

        <div className={styles.row}>
          <SelectField
            id="grade"
            label="Class"
            name="grade"
            options={GRADE_OPTIONS}
            placeholder="Select your class"
            required
            value={form.values.grade}
            error={form.errors.grade}
            onChange={(event) =>
              form.setFieldValue("grade", event.target.value)
            }
            onBlur={() => form.handleBlur("grade")}
          />

          <SelectField
            id="language"
            label="Preferred learning language"
            name="language"
            options={LANGUAGE_OPTIONS}
            placeholder="Select a language"
            required
            value={form.values.language}
            error={form.errors.language}
            onChange={(event) =>
              form.setFieldValue("language", event.target.value)
            }
            onBlur={() => form.handleBlur("language")}
          />
        </div>
      </div>

      <div className={styles.panel}>
        <p className={styles.panelTitle}>Guardian consent</p>
        <p className={styles.panelText}>{GUARDIAN_CONSENT_NOTICE}</p>
      </div>

      <div className={styles.stack}>
        <CheckboxField
          id="guardianConsent"
          name="guardianConsent"
          label="A parent or guardian knows that I am creating this Learnova account"
          checked={form.values.guardianConsent}
          error={form.errors.guardianConsent}
          onChange={(event) =>
            form.setFieldValue("guardianConsent", event.target.checked)
          }
        />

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
      </div>

      <Button
        type="submit"
        size="lg"
        className={styles.submit}
        loading={form.isSubmitting}
      >
        {form.isSubmitting ? "Checking your details" : "Create student account"}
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
