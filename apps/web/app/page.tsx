import Link from "next/link";

import { getButtonClassName } from "@learnpassport/ui-web";

const colors = [
  { name: "Primary", variable: "--color-primary" },
  { name: "Secondary", variable: "--color-secondary" },
  { name: "Accent", variable: "--color-accent" },
  { name: "Success", variable: "--color-success" },
  { name: "Error", variable: "--color-error" },
];

export default function HomePage() {
  return (
    <main
      style={{
        maxWidth: 1100,
        margin: "0 auto",
        padding: "64px 24px",
      }}
    >
      <p style={{ color: "var(--color-primary)", fontWeight: 600 }}>
        LEARNOVA DESIGN SYSTEM
      </p>

      <h1
        style={{
          fontSize: "var(--font-size-4xl)",
          lineHeight: "var(--line-height-heading)",
        }}
      >
        Learn smarter. Grow further.
      </h1>

      <p style={{ color: "var(--color-text-secondary)" }}>
        Your personalized learning journey starts here.
      </p>

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 12,
          marginTop: 24,
        }}
      >
        <Link className={getButtonClassName()} href="/register">
          Create an account
        </Link>
        <Link
          className={getButtonClassName({ variant: "outline" })}
          href="/login"
        >
          Log in
        </Link>
      </div>

      <h2 style={{ marginTop: 48 }}>Brand colors</h2>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
          gap: 16,
        }}
      >
        {colors.map((color) => (
          <div
            key={color.name}
            style={{
              background: "var(--color-surface)",
              border: "1px solid var(--color-border)",
              borderRadius: "var(--radius-lg)",
              padding: 12,
            }}
          >
            <div
              style={{
                height: 72,
                background: `var(${color.variable})`,
                borderRadius: "var(--radius-md)",
              }}
            />
            <p style={{ fontWeight: 600 }}>{color.name}</p>
          </div>
        ))}
      </div>
    </main>
  );
}