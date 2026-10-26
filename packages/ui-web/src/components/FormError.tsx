import styles from "./FormError.module.css";

export interface FormErrorItem {
  /** Id of the field that failed validation. Used as the in-page anchor target. */
  fieldId: string;
  message: string;
}

export interface FormErrorProps {
  items: readonly FormErrorItem[];
  title?: string;
  id?: string;
}

/**
 * Form-level error summary. Rendered as a live region so validation problems are
 * announced, with links that move focus to the invalid field.
 */
export function FormError({
  items,
  title = "Please check the following fields",
  id,
}: FormErrorProps) {
  if (items.length === 0) {
    return null;
  }

  return (
    <div id={id} className={styles.summary} role="alert">
      <p className={styles.title}>{title}</p>
      <ul className={styles.list}>
        {items.map((item) => (
          <li key={item.fieldId}>
            <a className={styles.link} href={`#${item.fieldId}`}>
              {item.message}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
