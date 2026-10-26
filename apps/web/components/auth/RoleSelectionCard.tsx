import Link from "next/link";
import type { ReactNode } from "react";
import { Card, getButtonClassName } from "@learnpassport/ui-web";

import type { AccountTypeOption } from "../../lib/auth/roles";
import styles from "./RoleSelectionCard.module.css";

export interface RoleSelectionCardProps {
  option: AccountTypeOption;
}

export function RoleSelectionCard({ option }: RoleSelectionCardProps) {
  return (
    <Card variant="default" padding="md" className={styles.card}>
      <div className={styles.content}>
        <h2 className={styles.title}>{option.title}</h2>
        <p className={styles.description}>{option.description}</p>

        <ul className={styles.highlights}>
          {option.highlights.map((highlight) => (
            <li key={highlight}>
              <span className={styles.marker} aria-hidden="true">
                ✓
              </span>
              {highlight}
            </li>
          ))}
        </ul>

        <Link
          href={option.href}
          className={getButtonClassName({ className: styles.action })}
        >
          {option.actionLabel}
        </Link>
      </div>
    </Card>
  );
}

/** Vertical stack of account type cards used on /register. */
export function RoleSelectionList({ children }: { children: ReactNode }) {
  return <div className={styles.list}>{children}</div>;
}
