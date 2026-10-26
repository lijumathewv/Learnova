"use client";

import Link from "next/link";
import {
  Button,
  CheckboxField,
  CheckboxGroup,
  FormError,
  Input,
  PasswordInput,
  PasswordStrengthIndicator,
  SelectField,
  TextareaField,
} from "@learnpassport/ui-web";

import {
  TEACHER_ONBOARDING_STEPS,
  TEACHER_PAYMENT_PENDING_MESSAGE,
  TEACHER_REGISTRATION_PENDING_DETAIL,
  TEACHER_REGISTRATION_PENDING_MESSAGE,
  TERMS_NOTICE,
} from "../../../lib/auth/messages";
import { toggleSelection } from "../../../lib/auth/selection";
import { useAuthForm } from "../../../lib/auth/useAuthForm";
import type { TeacherRegistrationValues } from "../../../lib/auth/validation";
import {
  CLASS_OPTIONS,
  computePasswordStrength,
  LANGUAGE_OPTIONS,
  MAX_INTRODUCTION_LENGTH,
  MIN_PASSWORD_LENGTH,
  SUBJECT_OPTIONS,
  validateTeacherRegistration,
} from "../../../lib/auth/validation";
import { AuthFormNotice } from "../AuthFormNotice";
import styles from "./form.module.css";

const INITIAL_VALUES: TeacherRegistrationValues = {
  fullName: "",
  email: "",
  password: "",
  confirmPassword: "",
  subjects: [],
  classes: [],
  language: "",
  experienceYears: "",
  introduction: "",
  acceptedTerms: false,
};

export function TeacherRegistrationForm() {
  const form = useAuthForm<TeacherRegistrationValues>({
    initialValues: INITIAL_VALUES,
    validate: validateTeacherRegistration,
  });

  const strength = computePasswordStrength(form.values.password);

  return (
    <form className={styles.form} onSubmit={form.handleSubmit} noValidate>
      <AuthFormNotice
        pending={form.isIntegrationPending}
        pendingTitle={TEACHER_REGISTRATION_PENDING_MESSAGE}
        pendingMessage={TEACHER_REGISTRATION_PENDING_DETAIL}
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

        <div className={styles.panel}>
          <p className={styles.panelTitle}>How teacher onboarding works</p>
          <ol className={styles.steps}>
            {TEACHER_ONBOARDING_STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className={styles.panelText}>{TEACHER_PAYMENT_PENDING_MESSAGE}</p>
        </div>

        <CheckboxGroup
          id="subjects"
          legend="Subjects you teach"
          name="subjects"
          options={SUBJECT_OPTIONS}
          selectedValues={form.values.subjects}
          onToggle={(value) =>
            form.setFieldValue(
              "subjects",
              toggleSelection(form.values.subjects, value),
            )
          }
          hint="Select every subject you are qualified to teach."
          error={form.errors.subjects}
          required
        />

        <CheckboxGroup
          id="classes"
          legend="Classes you teach"
          name="classes"
          options={CLASS_OPTIONS}
          selectedValues={form.values.classes}
          onToggle={(value) =>
            form.setFieldValue(
              "classes",
              toggleSelection(form.values.classes, value),
            )
          }
          error={form.errors.classes}
          required
          columns={3}
        />

        <div className={styles.row}>
          <SelectField
            id="language"
            label="Teaching language"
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

          <Input
            id="experienceYears"
            label="Years of teaching experience"
            name="experienceYears"
            inputMode="numeric"
            required
            value={form.values.experienceYears}
            error={form.errors.experienceYears}
            onChange={(event) =>
              form.setFieldValue("experienceYears", event.target.value)
            }
            onBlur={() => form.handleBlur("experienceYears")}
          />
        </div>

        <div className={styles.stack}>
          <TextareaField
            id="introduction"
            label="Professional introduction"
            name="introduction"
            required
            hint="Describe your qualifications, subjects and teaching style. This text is not published anywhere yet."
            value={form.values.introduction}
            error={form.errors.introduction}
            onChange={(event) =>
              form.setFieldValue("introduction", event.target.value)
            }
            onBlur={() => form.handleBlur("introduction")}
          />
          <p className={styles.meter}>
            {form.values.introduction.trim().length} of{" "}
            {MAX_INTRODUCTION_LENGTH} characters
          </p>
        </div>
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
        {form.isSubmitting ? "Checking your details" : "Apply as a teacher"}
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
