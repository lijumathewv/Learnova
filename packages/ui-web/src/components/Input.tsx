import { useId } from "react";
import type { InputHTMLAttributes } from "react";
import styles from "./Input.module.css";

export interface InputProps
  extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
  helperText?: string;
}

export function Input({
  label,
  error,
  helperText,
  id,
  className = "",
  required,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  ...props
}: InputProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const helperId = `${inputId}-helper`;
  const errorId = `${inputId}-error`;

  const describedBy = [
    ariaDescribedBy,
    helperText && helperId,
    error && errorId,
  ]
    .filter(Boolean)
    .join(" ") || undefined;

  return (
    <div className={styles.field}>
      <label htmlFor={inputId} className={styles.label}>
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </label>

      <input
        {...props}
        id={inputId}
        required={required}
        className={[
          styles.input,
          error && styles.errorInput,
          className,
        ]
          .filter(Boolean)
          .join(" ")}
        aria-invalid={error ? true : ariaInvalid}
        aria-describedby={describedBy}
      />

      {helperText && (
        <p id={helperId} className={styles.helper}>
          {helperText}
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