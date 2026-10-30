/**
 * Enhanced auth form hook with backend integration support.
 *
 * Extends the existing useAuthForm to support:
 * - Backend API calls
 * - Error mapping
 * - Idempotency key generation
 * - Integration with useAuth context
 */

"use client";

import { useCallback, useRef, useState } from "react";
import { ApiError, ApiValidationError } from "../api/client";

export interface UseAuthFormWithBackendOptions<TValues> {
  initialValues: TValues;
  validate: (values: TValues) => Record<string, string>;
  onSubmit: (values: TValues) => Promise<void>;
  onSuccess?: () => void;
  onError?: (error: Error) => void;
}

export interface UseAuthFormWithBackendResult<TValues> {
  values: TValues;
  errors: Record<string, string>;
  status: "idle" | "submitting" | "error" | "success";
  isSubmitting: boolean;
  errorMessage: string | null;
  setFieldValue: <K extends keyof TValues>(
    field: K,
    value: TValues[K],
  ) => void;
  handleBlur: (field: keyof TValues) => void;
  handleSubmit: (event: React.FormEvent<HTMLFormElement>) => Promise<void>;
  setFieldError: (field: string, error: string) => void;
  clearErrors: () => void;
}

export function useAuthFormWithBackend<TValues extends Record<string, string | number | boolean>>({
  initialValues,
  validate,
  onSubmit,
  onSuccess,
  onError,
}: UseAuthFormWithBackendOptions<TValues>): UseAuthFormWithBackendResult<TValues> {
  const [values, setValues] = useState<TValues>(initialValues);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<"idle" | "submitting" | "error" | "success">("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const valuesRef = useRef<TValues>(values);
  valuesRef.current = values;

  const setFieldValue = useCallback(
    <K extends keyof TValues>(field: K, value: TValues[K]) => {
      setValues((prev) => ({ ...prev, [field]: value }));
      setErrors((prev) => {
        const next = { ...prev };
        delete next[String(field)];
        return next;
      });
      setErrorMessage(null);
    },
    [],
  );

  const handleBlur = useCallback(
    (field: keyof TValues) => {
      const fieldErrors = validate(valuesRef.current);
      const error = fieldErrors[String(field)];

      setErrors((prev) => {
        const next = { ...prev };
        if (error) {
          next[String(field)] = error;
        } else {
          delete next[String(field)];
        }
        return next;
      });
    },
    [validate],
  );

  const handleSubmit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();

      // Validate
      const validationErrors = validate(valuesRef.current);
      if (Object.keys(validationErrors).length > 0) {
        setErrors(validationErrors);
        setStatus("idle");
        return;
      }

      setStatus("submitting");
      setErrorMessage(null);

      try {
        await onSubmit(valuesRef.current);
        setStatus("success");
        onSuccess?.();
      } catch (error) {
        setStatus("error");

        // Handle different error types
        if (error instanceof ApiValidationError) {
          const fieldErrors: Record<string, string> = {};
          error.details.forEach(({ field, message }) => {
            fieldErrors[field] = message;
          });
          setErrors(fieldErrors);
        } else if (error instanceof ApiError) {
          setErrorMessage(
            error.message || "An error occurred. Please try again.",
          );
        } else {
          setErrorMessage(
            error instanceof Error
              ? error.message
              : "An unexpected error occurred.",
          );
        }

        onError?.(error instanceof Error ? error : new Error(String(error)));
      }
    },
    [validate, onSubmit, onSuccess, onError],
  );

  const setFieldError = useCallback((field: string, error: string) => {
    setErrors((prev) => ({ ...prev, [field]: error }));
  }, []);

  const clearErrors = useCallback(() => {
    setErrors({});
    setErrorMessage(null);
  }, []);

  return {
    values,
    errors,
    status,
    isSubmitting: status === "submitting",
    errorMessage,
    setFieldValue,
    handleBlur,
    handleSubmit,
    setFieldError,
    clearErrors,
  };
}

/**
 * Generate idempotency key for registration/verification requests.
 * Format: namespace.action.random
 */
export function generateIdempotencyKey(namespace: string, action: string): string {
  const random = Math.random().toString(36).substring(2, 15);
  return `${namespace}.${action}.${random}`;
}
