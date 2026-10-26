import styles from "./AppSidebar.module.css";

export interface NavigationItem {
  label: string;
  href: string;
}

export interface AppSidebarProps {
  items: NavigationItem[];
  activePath?: string;
  open?: boolean;
  onNavigate?: () => void;
}

export function AppSidebar({
  items,
  activePath,
  open = false,
  onNavigate,
}: AppSidebarProps) {
  return (
    <aside
      id="learnova-sidebar"
      className={`${styles.sidebar} ${open ? styles.open : ""}`}
      aria-label="Main navigation"
    >
      <nav className={styles.navigation}>
        {items.map((item) => {
          const active = activePath === item.href;

          return (
            <a
              key={item.href}
              href={item.href}
              className={`${styles.link} ${active ? styles.active : ""}`}
              aria-current={active ? "page" : undefined}
              onClick={onNavigate}
            >
              {item.label}
            </a>
          );
        })}
      </nav>
    </aside>
  );
}