/**
 * Role-to-navigation configuration for future authenticated layouts.
 *
 * This is presentation metadata only. Selecting a role in the UI, or guessing a
 * role from a URL or browser storage, must never be treated as authorization.
 * The backend owns role assignment and access control.
 */

export type UserRole = "student" | "teacher" | "parent";

export interface RoleNavigationItem {
  label: string;
  href: string;
}

export const USER_ROLES: readonly UserRole[] = ["student", "teacher", "parent"];

export const ROLE_NAVIGATION: Record<UserRole, readonly RoleNavigationItem[]> = {
  student: [
    { label: "Dashboard", href: "/dashboard" },
    { label: "AI Tutor", href: "/dashboard/ai-tutor" },
    { label: "Find Teachers", href: "/dashboard/teachers" },
    { label: "My Learning", href: "/dashboard/learning" },
    { label: "Settings", href: "/dashboard/settings" },
  ],
  teacher: [
    { label: "Dashboard", href: "/dashboard" },
    { label: "My Classes", href: "/dashboard/classes" },
    { label: "Students", href: "/dashboard/students" },
    { label: "Earnings", href: "/dashboard/earnings" },
    { label: "Profile", href: "/dashboard/profile" },
    { label: "Settings", href: "/dashboard/settings" },
  ],
  parent: [
    { label: "Dashboard", href: "/dashboard" },
    { label: "My Children", href: "/dashboard/children" },
    { label: "Learning Progress", href: "/dashboard/progress" },
    { label: "Teachers", href: "/dashboard/teachers" },
    { label: "Settings", href: "/dashboard/settings" },
  ],
};

export function isUserRole(value: string): value is UserRole {
  return USER_ROLES.includes(value as UserRole);
}

export function getRoleNavigation(role: UserRole): readonly RoleNavigationItem[] {
  return ROLE_NAVIGATION[role];
}
