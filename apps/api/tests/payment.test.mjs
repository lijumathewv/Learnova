import test from "node:test";
import assert from "node:assert/strict";
import { PaymentService } from "../src/payment/payment.service.ts";

test("payment packages are read only from server-side package configuration", async () => {
  const service = new PaymentService({}, {}, {});
  process.env.PAYMENT_PACKAGES_JSON = JSON.stringify([
    { code: "LEARNOVA-100", version: 1, name: "Synthetic 100", amountMinor: 1000, currency: "INR" },
  ]);
  const result = await service.packages();
  assert.deepEqual(result.packages, [
    { code: "LEARNOVA-100", version: 1, name: "Synthetic 100", amountMinor: 1000, currency: "INR" },
  ]);
  delete process.env.PAYMENT_PACKAGES_JSON;
});

test("payment package configuration rejects malformed packages", async () => {
  const service = new PaymentService({}, {}, {});
  process.env.PAYMENT_PACKAGES_JSON = JSON.stringify([
    { code: "BAD", version: 1, name: "Browser-supplied price", amountMinor: -1, currency: "usd" },
  ]);
  const result = await service.packages();
  assert.deepEqual(result.packages, []);
  delete process.env.PAYMENT_PACKAGES_JSON;
});
