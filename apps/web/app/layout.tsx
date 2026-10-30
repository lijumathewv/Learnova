import type { Metadata } from "next";
import type { ReactNode } from "react";

import "./globals.css";
import { AuthProvider } from "../lib/auth/context";

export const metadata: Metadata = {
  title: {
    default: "Learnova",
    template: "%s | Learnova",
  },
  description:
    "Learnova helps school students learn with AI tutors and trusted human teachers.",
};

export default function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}