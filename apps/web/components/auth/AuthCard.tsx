import type { ReactNode } from "react";
import { Card } from "@learnpassport/ui-web";

import { AuthPageHeader } from "./AuthPageHeader";
import styles from "./AuthCard.module.css";

export interface AuthCardProps {
  title: string;
  description?: string;
  eyebrow?: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function AuthCard({
  title,
  description,
  eyebrow,
  children,
  footer,
}: AuthCardProps) {
  return (
    <Card variant="elevated" padding="md" className={styles.card}>
      <div className={styles.inner}>
        <AuthPageHeader
          title={title}
          description={description}
          eyebrow={eyebrow}
        />

        <div className={styles.body}>{children}</div>

        {footer && <div className={styles.footer}>{footer}</div>}
      </div>
    </Card>
  );
}
