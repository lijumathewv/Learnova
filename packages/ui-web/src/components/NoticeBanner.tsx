import type { ReactNode } from "react";
import styles from "./NoticeBanner.module.css";

export type NoticeTone = "info" | "success" | "warning" | "error";

export interface NoticeBannerProps {
  tone?: NoticeTone;
  title: string;
  children?: ReactNode;
  className?: string;
}

const ICONS: Record<NoticeTone, string> = {
  info: "i",
  success: "✓",
  warning: "!",
  error: "×",
};

export function NoticeBanner({
  tone = "info",
  title,
  children,
  className = "",
}: NoticeBannerProps) {
  return (
    <div
      className={[styles.banner, styles[tone], className]
        .filter(Boolean)
        .join(" ")}
      role={tone === "error" ? "alert" : "status"}
    >
      <span className={styles.icon} aria-hidden="true">
        {ICONS[tone]}
      </span>

      <div className={styles.content}>
        <p className={styles.title}>{title}</p>
        {children && <div className={styles.body}>{children}</div>}
      </div>
    </div>
  );
}
