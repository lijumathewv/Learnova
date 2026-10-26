"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { FormErrorItem } from "@learnpassport/ui-web";

import type { AuthFieldErrors } from "./validation";
import { toFormErrorItems } from "./validation";

/**
 * Status of an authentication form.
 *
 * `integration-pending` means client-side validation passed but no backend exists
 * yet. It never means the user is signed in, registered or verified.
 */
export type AuthFormStatus = "idle" | "submitting" | "integration-pending";

export interface UseAuthFormOptions<TValues> {
  initialValues: TValues;
  validate: (values: TValues) => AuthFieldErrors;
  /**
   * Local delay used only to exercise the loading state. No network request is
   * made and no credentials leave the browser.
   */
  pendingDelayMs?: number;
}

export interface UseAuthFormResult<TValues> {
  values: TValues;
  errors: AuthFieldErrors;
  errorItems: FormErrorItem[];
  status: AuthFormStatus;
  isSubmitting: boolean;
  isIntegrationPending: boolean;
  setFieldValue: <TField extends keyof TValues>(
    field: TField,
    value: TValues[TField],
  ) => void;
  handleBlur: (field: keyof TValues) => void;
  handleSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function useAuthForm<TValues>({
  initialValues,
  validate,
  pendingDelayMs = 500,
}: UseAuthFormOptions<TValues>): UseAuthFormResult<TValues> {
  const [values, setValues] = useState<TValues>(initialValues);
  const [errors, setErrors] = useState<AuthFieldErrors>({});
  const [status, setStatus] = useState<AuthFormStatus>("idle");
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const valuesRef = useRef<TValues>(initialValues);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const setFieldValue = useCallback(
    <TField extends keyof TValues>(field: TField, value: TValues[TField]) => {
      setValues((previous) => {
        const next = { ...previous, [field]: value };
        valuesRef.current = next;
        return next;
      });

      const fieldId = String(field);

      setStatus((current) =>
        current === "integration-pending" ? "idle" : current,
      );

      setErrors((previous) => {
        if (!(fieldId in previous)) {
          return previous;
        }

        const next = { ...previous };
        delete next[fieldId];
        return next;
      });
    },
    [],
  );

  const handleBlur = useCallback(
    (field: keyof TValues) => {
      const fieldId = String(field);
      const message = validate(valuesRef.current)[fieldId];

      setErrors((previous) => {
        if (message === previous[fieldId]) {
          return previous;
        }

        const next = { ...previous };

        if (message) {
          next[fieldId] = message;
        } else {
          delete next[fieldId];
        }

        return next;
      });
    },
    [validate],
  );

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();

      const nextErrors = validate(valuesRef.current);
      const invalidFields = Object.keys(nextErrors);

      setHasSubmitted(true);
      setErrors(nextErrors);

      if (invalidFields.length > 0) {
        setStatus("idle");

        const firstInvalidField = invalidFields[0];

        window.requestAnimationFrame(() => {
          document.getElementById(firstInvalidField)?.focus();
        });

        return;
      }

      setStatus("submitting");

      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current);
      }

      timerRef.current = window.setTimeout(() => {
        setStatus("integration-pending");
      }, pendingDelayMs);
    },
    [pendingDelayMs, validate],
  );

  return {
    values,
    errors,
    errorItems: hasSubmitted ? toFormErrorItems(errors) : [],
    status,
    isSubmitting: status === "submitting",
    isIntegrationPending: status === "integration-pending",
    setFieldValue,
    handleBlur,
    handleSubmit,
  };
}
