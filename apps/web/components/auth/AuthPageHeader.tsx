import styles from "./AuthPageHeader.module.css";

export interface AuthPageHeaderProps {
  title: string;
  description?: string;
  eyebrow?: string;
}

export function AuthPageHeader({
  title,
  description,
  eyebrow,
}: AuthPageHeaderProps) {
  return (
    <header className={styles.header}>
      {eyebrow && <p className={styles.eyebrow}>{eyebrow}</p>}
      <h1 className={styles.title}>{title}</h1>
      {description && <p className={styles.description}>{description}</p>}
    </header>
  );
}
