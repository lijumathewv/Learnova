import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import contracts from "../.test-build/index.js";

const {
  EMAIL_TOKEN_QUERY_PARAM,
  WEB_AUTH_EMAIL_PATHS,
  EmailLinkError,
  buildEmailLink,
} = contracts;

const TOKEN = "A".repeat(43);

function webAppPath(route) {
  // `apps/web/app/(auth)/<route>/page.tsx` - the pages Phase 4.1.5 created.
  return fileURLToPath(new URL(`../../../apps/web/app/(auth)${route}/page.tsx`, import.meta.url));
}

test("email link paths match the existing web routes", () => {
  assert.equal(WEB_AUTH_EMAIL_PATHS.verifyEmail, "/verify-email");
  assert.equal(WEB_AUTH_EMAIL_PATHS.resetPassword, "/reset-password");
  assert.equal(EMAIL_TOKEN_QUERY_PARAM, "token");

  for (const route of Object.values(WEB_AUTH_EMAIL_PATHS)) {
    assert.ok(
      existsSync(webAppPath(route)),
      `a mailed link points at ${route}, so apps/web/app/(auth)${route}/page.tsx must exist`,
    );
  }
});

test("buildEmailLink produces an absolute, token-only link", () => {
  const link = buildEmailLink(
    "https://app.learnova.example/",
    "verifyEmail",
    TOKEN,
  );

  assert.equal(
    link,
    `https://app.learnova.example/verify-email?token=${TOKEN}`,
  );
  assert.doesNotMatch(link, /@/, "a link must never carry an email address");
  assert.equal(new URL(link).searchParams.get("token"), TOKEN);
});

test("buildEmailLink tolerates a trailing slash but refuses unsafe bases", () => {
  assert.match(
    buildEmailLink("http://localhost:3000//", "resetPassword", TOKEN),
    /^http:\/\/localhost:3000\/reset-password\?token=/,
  );

  for (const base of ["", "/relative", "javascript:alert(1)", "app.learnova.example"]) {
    assert.throws(() => buildEmailLink(base, "verifyEmail", TOKEN), EmailLinkError);
  }
});

test("buildEmailLink refuses a non-opaque token or an unknown route", () => {
  for (const token of ["", "short", "has space", "semi;colon", "x".repeat(600)]) {
    assert.throws(() => buildEmailLink("https://app.example", "verifyEmail", token), EmailLinkError);
  }

  assert.throws(
    () => buildEmailLink("https://app.example", "unknownRoute", TOKEN),
    EmailLinkError,
  );
});
