import { Button, Card } from "@learnpassport/ui-web";

export default function DashboardPage() {
  return (
    <div>
      <h1>Student Dashboard</h1>

      <p style={{ color: "var(--color-text-secondary)" }}>
        Welcome to Learnova. Choose how you want to learn today.
      </p>

      <div
        style={{
          display: "grid",
          gridTemplateColumns:
            "repeat(auto-fit, minmax(min(100%, 260px), 1fr))",
          gap: 20,
          marginTop: 32,
        }}
      >
        <Card variant="elevated">
          <h2>AI Tutor</h2>
          <p>Get personalized explanations and practice questions.</p>
          <Button>Start Learning</Button>
        </Card>

        <Card variant="elevated">
          <h2>Human Teachers</h2>
          <p>Find teachers who match your learning requirements.</p>
          <Button variant="secondary">Find a Teacher</Button>
        </Card>

        <Card variant="elevated">
          <h2>My Learning</h2>
          <p>Review lessons and monitor your progress.</p>
          <Button variant="outline">View Progress</Button>
        </Card>
      </div>
    </div>
  );
}