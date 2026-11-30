"use client";

import { useEffect, useState } from "react";
import { Button, Card } from "@learnpassport/ui-web";

interface Package {
  code: string;
  version: number;
  name: string;
  amountMinor: number;
  currency: string;
}

export default function CreditsPage() {
  const [packages, setPackages] = useState<Package[]>([]);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/v1/payments/packages", { credentials: "include" })
      .then((response) => (response.ok ? response.json() : { packages: [] }))
      .then((body) => setPackages(body.packages ?? []))
      .catch(() => setPackages([]));
  }, []);

  async function initiate(item: Package) {
    setError("");
    setStatus("");
    const response = await fetch("/api/v1/payments/purchases", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ packageCode: item.code, packageVersion: item.version }),
    });
    if (!response.ok) {
      setError("The payment service is temporarily unavailable.");
      return;
    }
    const purchase = await response.json();
    setStatus(`Purchase ${purchase.status}`);
  }

  return (
    <div>
      <h1>Credits</h1>
      <Card variant="elevated">
        <h2>Credit packages</h2>
        {packages.length === 0 ? (
          <p>No approved credit packages are configured.</p>
        ) : (
          packages.map((item) => (
            <div key={`${item.code}-${item.version}`} style={{ marginTop: 12 }}>
              <p>{item.name}</p>
              <Button onClick={() => initiate(item)}>Simulated purchase</Button>
            </div>
          ))
        )}
        {status && <p style={{ marginTop: 12 }}>{status}</p>}
        {error && <p style={{ color: "var(--color-error, #b00020)", marginTop: 12 }}>{error}</p>}
      </Card>
    </div>
  );
}
