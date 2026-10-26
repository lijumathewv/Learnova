import styles from "./AppHeader.module.css";

export interface AppHeaderProps {
  appName?: string;
  userLabel?: string;
  onMenuClick?: () => void;
}

export function AppHeader({
  appName = "Learnova",
  userLabel = "Student",
  onMenuClick,
}: AppHeaderProps) {
  return (
    <header className={styles.header}>
      <div className={styles.brand}>
        <button
          type="button"
          className={styles.menuButton}
          onClick={onMenuClick}
          aria-label="Open navigation menu"
          aria-controls="learnova-sidebar"
        >
          ☰
        </button>

        <span className={styles.logo} aria-hidden="true">
          L
        </span>

        <span className={styles.appName}>{appName}</span>
      </div>

      <div className={styles.actions}>
        <span className={styles.userLabel}>{userLabel}</span>
      </div>
    </header>
  );
}