import { Button, Card, Input } from "@learnpassport/ui-web";

export default function DesignSystemPage() {
  return (
    <main
      style={{
        maxWidth: 960,
        margin: "0 auto",
        padding: "48px 24px",
      }}
    >
      <h1>Learnova Design System</h1>
      <p>Reusable components for the Learnova learning platform.</p>

      <section style={{ marginTop: 40 }}>
        <h2>Button Variants</h2>

        <div
          style={{
            display: "flex",
            gap: 16,
            flexWrap: "wrap",
            alignItems: "center",
          }}
        >
          <Button variant="primary">Start Learning</Button>
          <Button variant="secondary">Find a Teacher</Button>
          <Button variant="outline">View Courses</Button>
          <Button disabled>Disabled</Button>
          <Button loading>Loading</Button>
        </div>
      </section>

      <section style={{ marginTop: 40 }}>
        <h2>Button Sizes</h2>

        <div
          style={{
            display: "flex",
            gap: 16,
            flexWrap: "wrap",
            alignItems: "center",
          }}
        >
          <Button size="sm">Small</Button>
          <Button size="md">Medium</Button>
          <Button size="lg">Large</Button>
        </div>
      </section>
      <section style={{ marginTop: 48 }}>
        <h2>Card Components</h2>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
            gap: 20,
          }}
        >
          <Card variant="default">
            <h3>AI Tutor</h3>
            <p>Get personalized help with your studies.</p>
            <Button>Start Learning</Button>
          </Card>

          <Card variant="elevated">
            <h3>Human Teacher</h3>
            <p>Learn with experienced teachers.</p>
            <Button variant="secondary">Find a Teacher</Button>
          </Card>

          <Card variant="outlined">
            <h3>Practice Tests</h3>
            <p>Test your knowledge and track progress.</p>
            <Button variant="outline">Start Practice</Button>
          </Card>
        </div>
      </section>

      <section style={{ marginTop: 48 }}>
        <h2>Input Components</h2>

        <div style={{ maxWidth: 400, display: "grid", gap: 20 }}>
          <Input
            label="Student Name"
            placeholder="Enter your name"
            helperText="Enter your full name."
          />

          <Input
            label="Email Address"
            type="email"
            placeholder="student@example.com"
            required
          />

          <Input
            label="Password"
            type="password"
            placeholder="Enter password"
            error="Password must contain at least 8 characters."
          />

          <Input
            label="Disabled Field"
            placeholder="Cannot edit"
            disabled
          />
        </div>
      </section>
    </main>
  );
}