import type { TextareaHTMLAttributes } from "react";
import { FormField } from "./FormField";
import styles from "./fieldControl.module.css";

export interface TextareaFieldProps
  extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "id"> {
  id: string;
  label: string;
  error?: string;
  hint?: string;
}

export function TextareaField({
  id,
  label,
  error,
  hint,
  required,
  rows = 4,
  className = "",
  ...props
}: TextareaFieldProps) {
  return (
    <FormField id={id} label={label} required={required} hint={hint} error={error}>
      {({ describedBy, invalid }) => (
        <textarea
          {...props}
          id={id}
          rows={rows}
          required={required}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className={[
            styles.control,
            styles.textarea,
            invalid && styles.invalid,
            className,
          ]
            .filter(Boolean)
            .join(" ")}
        />
      )}
    </FormField>
  );
}
