import type { SelectHTMLAttributes } from "react";
import { FormField } from "./FormField";
import styles from "./fieldControl.module.css";

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectFieldProps
  extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "id" | "children"> {
  id: string;
  label: string;
  options: readonly SelectOption[];
  /** Text of the empty first option. */
  placeholder?: string;
  error?: string;
  hint?: string;
}

export function SelectField({
  id,
  label,
  options,
  placeholder = "Select an option",
  error,
  hint,
  required,
  className = "",
  ...props
}: SelectFieldProps) {
  return (
    <FormField id={id} label={label} required={required} hint={hint} error={error}>
      {({ describedBy, invalid }) => (
        <select
          {...props}
          id={id}
          required={required}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className={[
            styles.control,
            invalid && styles.invalid,
            className,
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <option value="">{placeholder}</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}
