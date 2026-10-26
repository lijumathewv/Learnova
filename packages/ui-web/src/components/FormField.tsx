import type { ReactNode } from "react";
import styles from "./FormField.module.css";

/**
 * Wiring passed to the control rendered inside a FormField so the control can
 * expose its hint/error relationship to assistive technology.
 */
export interface FormFieldControlProps {
  describedBy: string | undefined;
  invalid: boolean;
}

export interface FormFieldProps {
  /** Id of the control. Also used to derive the hint and error element ids. */
  id: string;
  label: string;
  required?: boolean;
  hint?: string;
  error?: string;
  className?: string;
  children: (control: FormFieldControlProps) => ReactNode;
}

export function FormField({
  id,
  label,
  required = false,
  hint,
  error,
  className = "",
  children,
}: FormFieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  return (
    <div className={[styles.field, className].filter(Boolean).join(" ")}>
      <label className={styles.label} htmlFor={id}>
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </label>

      {children({ describedBy, invalid: Boolean(error) })}

      {hint && (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      )}

      {error && (
        <p id={errorId} className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
