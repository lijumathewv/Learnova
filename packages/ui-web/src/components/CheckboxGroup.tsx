import styles from "./CheckboxGroup.module.css";

export interface CheckboxGroupOption {
  value: string;
  label: string;
}

export interface CheckboxGroupProps {
  /** Used to derive the hint and error element ids. */
  id: string;
  legend: string;
  name: string;
  options: readonly CheckboxGroupOption[];
  selectedValues: readonly string[];
  onToggle: (value: string) => void;
  hint?: string;
  error?: string;
  required?: boolean;
  columns?: 1 | 2 | 3;
}

export function CheckboxGroup({
  id,
  legend,
  name,
  options,
  selectedValues,
  onToggle,
  hint,
  error,
  required = false,
  columns = 2,
}: CheckboxGroupProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  return (
    <fieldset
      className={[styles.group, error && styles.groupInvalid]
        .filter(Boolean)
        .join(" ")}
      aria-describedby={describedBy}
    >
      <legend className={styles.legend}>
        {legend}
        {required && <span aria-hidden="true"> *</span>}
      </legend>

      {hint && (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      )}

      <div className={styles.options} data-columns={columns}>
        {options.map((option) => {
          const checked = selectedValues.includes(option.value);

          return (
            <label
              key={option.value}
              className={[styles.option, checked && styles.optionSelected]
                .filter(Boolean)
                .join(" ")}
            >
              <input
                type="checkbox"
                name={name}
                value={option.value}
                checked={checked}
                onChange={() => onToggle(option.value)}
                className={styles.checkbox}
              />
              <span>{option.label}</span>
            </label>
          );
        })}
      </div>

      {error && (
        <p id={errorId} className={styles.error} role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
