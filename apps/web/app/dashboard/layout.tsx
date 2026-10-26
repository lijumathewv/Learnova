"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import {
  AppHeader,
  AppSidebar,
} from "@learnpassport/ui-web";

import styles from "./layout.module.css";

const navigationItems = [
  { label: "Dashboard", href: "/dashboard" },
  { label: "AI Tutor", href: "/dashboard/ai-tutor" },
  { label: "Find Teachers", href: "/dashboard/teachers" },
  { label: "My Learning", href: "/dashboard/learning" },
  { label: "Settings", href: "/dashboard/settings" },
];

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const pathname = usePathname();

  return (
    <div className={styles.shell}>
      <AppHeader
        userLabel="Student"
        onMenuClick={() => setMenuOpen((previous) => !previous)}
      />

      <div className={styles.body}>
        <AppSidebar
          items={navigationItems}
          activePath={pathname}
          open={menuOpen}
          onNavigate={() => setMenuOpen(false)}
        />

        {menuOpen && (
          <button
            type="button"
            className={styles.backdrop}
            aria-label="Close navigation menu"
            onClick={() => setMenuOpen(false)}
          />
        )}

        <main className={styles.content}>{children}</main>
      </div>
    </div>
  );
}