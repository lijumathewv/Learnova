"use client";

import Link from "next/link";
import {
  Button,
  CheckboxField,
  FormError,
  Input,
  PasswordInput,
} from "@learnpassport/ui-web";

import {
  AUTH_SERVICE_PENDING_DETAIL,
  AUTH_SERVICE_PENDING_MESSAGE,
} from "../../../lib/auth/messages";
import { useAuthForm } from "../../../lib/auth/useAuthForm";
import type { LoginValues } from "../../../lib/auth/validation";
import { validateLogin } from "../../../lib/auth/validation";
import { AuthFormNotice } from "../AuthFormNotice";
import styles from "./form.module.css";

const INITIAL_VALUES: LoginValues = {
  email: "",
  password: "",
  rememberMe: false,
};

export function LoginForm() {
  const form = useAuthForm<LoginValues>({
    initialValues: INITIAL_VALUES,
    validate: validateLogin,
  });

  return (
    <form className={styles.form} onSubmit={form.handleSubmit} noValidate>
      <AuthFormNotice
        pending={form.isIntegrationPending}
        pendingTitle={AUTH_SERVICE_PENDING_MESSAGE}
        pendingMessage={AUTH_SERVICE_PENDING_DETAIL}
      />

      <FormError items={form.errorItems} />

      <div className={styles.fields}>
        <Input
          id="email"
          label="Email address"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          required
          value={form.values.email}
          error={form.errors.email}
          onChange={(event) => form.setFieldValue("email", event.target.value)}
          onBlur={() => form.handleBlur("email")}
        />

        <PasswordInput
          id="password"
          label="Password"
          name="password"
          autoComplete="current-password"
          required
          value={form.values.password}
          error={form.errors.password}
          onChange={(event) =>
            form.setFieldValue("password", event.target.value)
          }
          onBlur={() => form.handleBlur("password")}
        />

        <CheckboxField
          id="rememberMe"
          name="rememberMe"
          label="Keep me signed in on this device"
          hint="Only takes effect once sign-in is handled by the Learnova backend."
          checked={form.values.rememberMe}
          onChange={(event) =>
            form.setFieldValue("rememberMe", event.target.checked)
          }
        />
      </div>

      <div className={styles.links}>
        <Link className={styles.link} href="/forgot-password">
          Forgot your password?
        </Link>

        <span>
          New to Learnova?{" "}
          <Link className={styles.link} href="/register">
            Create an account
          </Link>
        </span>
      </div>

      <Button
        type="submit"
        size="lg"
        className={styles.submit}
        loading={form.isSubmitting}
      >
        {form.isSubmitting ? "Checking your details" : "Log in"}
      </Button>
    </form>
  );
}
