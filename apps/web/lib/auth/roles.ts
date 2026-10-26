import type { UserRole } from "./navigation";

/**
 * Account type selection copy used by /register and the development showcase.
 * Kept as data so the wording and destinations stay consistent.
 */
export interface AccountTypeOption {
  role: UserRole;
  title: string;
  description: string;
  actionLabel: string;
  href: string;
  highlights: readonly string[];
}

export const ACCOUNT_TYPES: readonly AccountTypeOption[] = [
  {
    role: "student",
    title: "I'm a Student",
    description:
      "Learn with AI tutors, practice lessons, and connect with qualified teachers.",
    actionLabel: "Register as Student",
    href: "/register/student",
    highlights: [
      "Practice at your own pace",
      "Ask questions in supported languages",
      "Find a teacher when you need help",
    ],
  },
  {
    role: "teacher",
    title: "I'm a Teacher",
    description:
      "Share your expertise, teach students, and manage lessons through Learnova.",
    actionLabel: "Register as Teacher",
    href: "/register/teacher",
    highlights: [
      "Offer lessons in your subjects",
      "Teach the classes you choose",
      "Verification comes before approval",
    ],
  },
  {
    role: "parent",
    title: "I'm a Parent",
    description:
      "Support your child's learning and monitor educational progress.",
    actionLabel: "Register as Parent",
    href: "/register/parent",
    highlights: [
      "Follow your child's progress",
      "Review tutoring activity",
      "Linking requires verified authorization",
    ],
  },
];

export function getAccountType(role: UserRole): AccountTypeOption {
  const accountType = ACCOUNT_TYPES.find((option) => option.role === role);

  if (!accountType) {
    throw new Error(`Unknown account type: ${role}`);
  }

  return accountType;
}
