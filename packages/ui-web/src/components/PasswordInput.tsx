"use client";

import { useId, useState } from "react";
import type { InputHTMLAttributes } from "react";
import { FormField } from "./FormField";
import { getPasswordVisibilityToggleLabel } from "./passwordInputHelpers";
import controlStyles from "./fieldControl.module.css";
import styles from "./PasswordInput.module.css";

export interface PasswordInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "type"> {
  id?: string;
  label: string;
  error?: string;
  hint?: string;
}

export function PasswordInput({
  id,
  label,
  error,
  hint,
  required,
  className = "",
  ...props
}: PasswordInputProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const [visible, setVisible] = useState(false);
  const toggleLabel = getPasswordVisibilityToggleLabel(visible);

  return (
    <FormField
      id={inputId}
      label={label}
      required={required}
      hint={hint}
      error={error}
    >
      {({ describedBy, invalid }) => (
        <div className={styles.control}>
          <input
            {...props}
            id={inputId}
            type={visible ? "text" : "password"}
            required={required}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            className={[
              controlStyles.control,
              styles.input,
              invalid && controlStyles.invalid,
              className,
            ]
              .filter(Boolean)
              .join(" ")}
          />

          <button
            type="button"
            className={styles.toggle}
            onClick={() => setVisible((previous) => !previous)}
            aria-label={toggleLabel}
            aria-pressed={visible}
            aria-controls={inputId}
          >
            <span aria-hidden="true">{visible ? "Hide" : "Show"}</span>
          </button>
        </div>
      )}
    </FormField>
  );
}
