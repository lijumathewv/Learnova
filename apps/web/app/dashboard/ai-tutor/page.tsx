"use client";

import { useEffect, useState } from "react";
import { Button, Card } from "@learnpassport/ui-web";

interface ProvisioningStatus {
  status?: string;
  organizationId?: string | null;
}

export default function AiTutorPage() {
  const [status, setStatus] = useState<ProvisioningStatus | null>(null);
  const [message, setMessage] = useState("");
  const [reply, setReply] = useState("");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [credits, setCredits] = useState<number | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/v1/ai-tutor/qualai-status", { credentials: "include" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => setStatus(body))
      .catch(() => setStatus(null));
  }, []);

  async function provision() {
    setError("");
    const response = await fetch("/api/v1/ai-tutor/qualai-provision", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", "Idempotency-Key": `web-provision-${crypto.randomUUID()}` },
    });
    if (!response.ok) {
      setError("QualAI provisioning is temporarily unavailable.");
      return;
    }
    setStatus(await response.json());
  }

  async function sendMessage() {
    setError("");
    setReply("");
    const response = await fetch("/api/v1/ai-tutor/chat", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ message }),
    });
    if (!response.ok) {
      setError("The AI Tutor is temporarily unavailable.");
      return;
    }
    const body = await response.json();
    setReply(body.reply ?? "");
    setConversationId(body.conversationId ?? null);
    setCredits(body.credits?.creditsRemaining ?? null);
  }

  const completed = status?.status === "COMPLETED";

  return (
    <div>
      <h1>AI Tutor</h1>
      <Card variant="elevated">
        <h2>QualAI provisioning</h2>
        <p>{completed ? "Provisioned" : status?.status ?? "Not started"}</p>
        {!completed && (
          <Button onClick={provision}>Provision QualAI</Button>
        )}
      </Card>
      <Card variant="elevated" style={{ marginTop: 20 }}>
        <label htmlFor="tutor-message">Question</label>
        <textarea
          id="tutor-message"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          disabled={!completed}
          style={{ display: "block", width: "100%", minHeight: 100, marginTop: 8 }}
        />
        <Button disabled={!completed || !message.trim()} onClick={sendMessage} style={{ marginTop: 12 }}>
          Send
        </Button>
        {reply && <p style={{ marginTop: 16 }}>{reply}</p>}
        {conversationId && <p>Conversation: {conversationId}</p>}
        {credits !== null && <p>Remaining credits: {credits}</p>}
        {error && <p style={{ color: "var(--color-error, #b00020)", marginTop: 12 }}>{error}</p>}
      </Card>
    </div>
  );
}
