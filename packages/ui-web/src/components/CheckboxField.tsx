import type { InputHTMLAttributes, ReactNode } from "react";
import styles from "./CheckboxField.module.css";

export interface CheckboxFieldProps
  extends Omit<
    InputHTMLAttributes<HTMLInputElement>,
    "id" | "type" | "children"
  > {
  id: string;
  /** Visible label content. May contain text and inline emphasis. */
  label: ReactNode;
  hint?: string;
  error?: string;
}

export function CheckboxField({
  id,
  label,
  hint,
  error,
  className = "",
  ...props
}: CheckboxFieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  return (
    <div className={styles.field}>
      <div className={styles.row}>
        <input
          {...props}
          id={id}
          type="checkbox"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={[styles.checkbox, className].filter(Boolean).join(" ")}
        />
        <label className={styles.label} htmlFor={id}>
          {label}
        </label>
      </div>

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
