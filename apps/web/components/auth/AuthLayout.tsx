import Link from "next/link";
import type { ReactNode } from "react";

import styles from "./AuthLayout.module.css";

/**
 * Shared chrome for every authentication screen: brand header, supportive
 * introduction and a single card column for the active form.
 */
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className={styles.shell}>
      <a className={styles.skipLink} href="#auth-main">
        Skip to main content
      </a>

      <header className={styles.header}>
        <Link className={styles.brand} href="/" aria-label="Learnova home">
          <span className={styles.logo} aria-hidden="true">
            L
          </span>
          <span className={styles.brandName}>Learnova</span>
        </Link>

        <p className={styles.tagline}>Learning for Classes 1–12</p>
      </header>

      <main id="auth-main" className={styles.main}>
        <section className={styles.intro} aria-label="About Learnova accounts">
          <p className={styles.eyebrow}>Learnova accounts</p>

          <p className={styles.introTitle}>
            One account for learning, teaching and supporting a learner
          </p>

          <ul className={styles.benefits}>
            <li>AI tutoring that explains ideas step by step</li>
            <li>Qualified teachers for focused human help</li>
            <li>Parents kept informed about progress</li>
          </ul>

          <p className={styles.introNote}>
            Account services are still being connected. Nothing on these screens
            signs you in, creates an account, or sends email.
          </p>
        </section>

        <div className={styles.formArea}>{children}</div>
      </main>

      <footer className={styles.footer}>
        <p>
          Learnova is built for Indian school students from Class 1 to Class 12,
          their parents and their teachers.
        </p>
      </footer>
    </div>
  );
}
