import styles from "./PasswordStrengthIndicator.module.css";

export interface PasswordRequirement {
  id: string;
  label: string;
  met: boolean;
}

export interface PasswordStrengthResult {
  /** 0 (too weak) to 4 (strong). */
  score: number;
  label: string;
  requirements: readonly PasswordRequirement[];
}

export interface PasswordStrengthIndicatorProps {
  strength: PasswordStrengthResult;
}

const MAX_SCORE = 4;
const STRENGTH_LEVELS = [1, 2, 3, 4] as const;

export function PasswordStrengthIndicator({
  strength,
}: PasswordStrengthIndicatorProps) {
  const level = Math.max(0, Math.min(MAX_SCORE, Math.floor(strength.score)));

  return (
    <div className={styles.container}>
      <p className={styles.summary}>
        Password strength:{" "}
        <strong className={styles.label} data-strength={level}>
          {strength.label}
        </strong>
      </p>

      <div className={styles.meter} aria-hidden="true">
        {STRENGTH_LEVELS.map((segment) => (
          <span
            key={segment}
            className={styles.segment}
            data-strength={segment <= level ? level : 0}
          />
        ))}
      </div>

      <ul className={styles.requirements}>
        {strength.requirements.map((requirement) => (
          <li
            key={requirement.id}
            className={requirement.met ? styles.met : styles.unmet}
          >
            <span aria-hidden="true" className={styles.marker}>
              {requirement.met ? "✓" : "○"}
            </span>
            <span>{requirement.label}</span>
            <span className={styles.status}>
              {requirement.met ? "met" : "not met"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
