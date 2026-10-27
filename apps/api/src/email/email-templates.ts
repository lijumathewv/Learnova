/**
 * Learnova transactional email templates (Phase 4.2.4).
 *
 * Pure functions: text and HTML generation is separated from transport delivery,
 * so a template can be rendered, inspected and unit tested without a mail
 * provider. The worker renders at send time, which means a copy change applies to
 * messages still waiting in the outbox.
 *
 * What these templates deliberately do NOT contain:
 * - tracking pixels, analytics parameters or remote images (no third-party load);
 * - the recipient's email address, user id or any other identifier in the URL;
 * - a password, ever - the "password changed" notice only states that it changed;
 * - the full name in the URL, only in the greeting.
 *
 * Links are built by `buildEmailLink` in `@learnpassport/contracts`, which pins
 * the web routes and refuses a non-absolute base URL.
 */

export interface EmailBranding {
  /** Display name used in the signature, for example "Learnova". */
  productName: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

const DEFAULT_BRANDING: EmailBranding = { productName: "Learnova" };

/** `86400` -> `24 hours`; `1800` -> `30 minutes`. */
export function formatDuration(seconds: number): string {
  if (seconds >= 86_400 && seconds % 86_400 === 0) {
    const days = seconds / 86_400;
    return days === 1 ? "24 hours" : `${days} days`;
  }

  if (seconds >= 3_600) {
    const hours = Math.round(seconds / 3_600);
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }

  const minutes = Math.max(1, Math.round(seconds / 60));

  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/** Minimal HTML escaping: only interpolated values (display name, link) need it. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function greeting(displayName: string): string {
  const name = displayName.trim();

  return name.length > 0 ? `Hi ${name},` : "Hi,";
}

/**
 * Shared shell. Inline styles only, `lang="en"`, no external resources; the
 * plain-text alternative is produced by each renderer.
 */
function wrapHtml(input: {
  title: string;
  heading: string;
  bodyHtml: string;
  productName: string;
}): string {
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${escapeHtml(input.title)}</title>`,
    "</head>",
    '<body style="margin:0;padding:24px;background:#f6f7fb;font-family:Arial,Helvetica,sans-serif;color:#1f2430;">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:12px;">',
    '<tr><td style="padding:28px 24px 8px 24px;font-size:20px;font-weight:bold;color:#2b3a8f;">',
    escapeHtml(input.productName),
    "</td></tr>",
    '<tr><td style="padding:0 24px 12px 24px;font-size:16px;font-weight:bold;">',
    escapeHtml(input.heading),
    "</td></tr>",
    '<tr><td style="padding:0 24px 24px 24px;font-size:14px;line-height:1.6;">',
    input.bodyHtml,
    "</td></tr>",
    '<tr><td style="padding:0 24px 24px 24px;font-size:12px;color:#6b7280;">',
    `This is an automated message from ${escapeHtml(input.productName)}. Do not reply to it.`,
    "</td></tr>",
    "</table>",
    "</body>",
    "</html>",
  ].join("");
}

function actionButton(link: string, label: string): string {
  return `<p style="margin:0 0 18px 0;"><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;background:#2b3a8f;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:bold;">${escapeHtml(label)}</a></p>`;
}

export function renderVerificationEmail(input: {
  displayName: string;
  link: string;
  ttlSeconds: number;
  branding?: EmailBranding;
}): RenderedEmail {
  const branding = input.branding ?? DEFAULT_BRANDING;
  const lifetime = formatDuration(input.ttlSeconds);
  const subject = "Verify your email address for Learnova";
  const text = [
    greeting(input.displayName),
    "",
    `Confirm this email address for your ${branding.productName} account:`,
    input.link,
    "",
    `This link works once and expires in ${lifetime}.`,
    "If you did not create an account, you can ignore this message - nothing will happen.",
    "",
    `- ${branding.productName}`,
  ].join("\n");

  const html = wrapHtml({
    title: subject,
    heading: "Confirm your email address",
    productName: branding.productName,
    bodyHtml: [
      `<p style="margin:0 0 12px 0;">${escapeHtml(greeting(input.displayName))}</p>`,
      '<p style="margin:0 0 18px 0;">Confirm this email address for your account.</p>',
      actionButton(input.link, "Verify email address"),
      `<p style="margin:0 0 8px 0;color:#4b5563;">This link works once and expires in ${escapeHtml(lifetime)}.</p>`,
      '<p style="margin:0;color:#4b5563;">If you did not create an account, you can ignore this message - nothing will happen.</p>',
    ].join(""),
  });

  return { subject, html, text };
}

export function renderPasswordResetEmail(input: {
  displayName: string;
  link: string;
  ttlSeconds: number;
  branding?: EmailBranding;
}): RenderedEmail {
  const branding = input.branding ?? DEFAULT_BRANDING;
  const lifetime = formatDuration(input.ttlSeconds);
  const subject = "Reset your Learnova password";
  const text = [
    greeting(input.displayName),
    "",
    "We received a request to reset the password for your account.",
    "Choose a new password here:",
    input.link,
    "",
    `This link works once and expires in ${lifetime}.`,
    "Nobody is signed out until a new password is saved.",
    "If you did not ask for a reset, you can ignore this message - your password stays the same.",
    "",
    `- ${branding.productName}`,
  ].join("\n");

  const html = wrapHtml({
    title: subject,
    heading: "Choose a new password",
    productName: branding.productName,
    bodyHtml: [
      `<p style="margin:0 0 12px 0;">${escapeHtml(greeting(input.displayName))}</p>`,
      '<p style="margin:0 0 18px 0;">We received a request to reset the password for your account.</p>',
      actionButton(input.link, "Choose a new password"),
      `<p style="margin:0 0 8px 0;color:#4b5563;">This link works once and expires in ${escapeHtml(lifetime)}.</p>`,
      '<p style="margin:0 0 8px 0;color:#4b5563;">Nobody is signed out until a new password is saved.</p>',
      '<p style="margin:0;color:#4b5563;">If you did not ask for a reset, you can ignore this message - your password stays the same.</p>',
    ].join(""),
  });

  return { subject, html, text };
}

export function renderPasswordChangedEmail(input: {
  displayName: string;
  changedAtIso: string;
  branding?: EmailBranding;
}): RenderedEmail {
  const branding = input.branding ?? DEFAULT_BRANDING;
  const subject = "Your Learnova password was changed";
  const text = [
    greeting(input.displayName),
    "",
    `The password for your ${branding.productName} account was changed at ${input.changedAtIso}.`,
    "Every signed-in device has been signed out for your safety.",
    "",
    "If this was not you, start a password reset immediately.",
    "",
    `- ${branding.productName}`,
  ].join("\n");

  const html = wrapHtml({
    title: subject,
    heading: "Your password was changed",
    productName: branding.productName,
    bodyHtml: [
      `<p style="margin:0 0 12px 0;">${escapeHtml(greeting(input.displayName))}</p>`,
      `<p style="margin:0 0 12px 0;">The password for your account was changed at ${escapeHtml(input.changedAtIso)}.</p>`,
      '<p style="margin:0 0 12px 0;">Every signed-in device has been signed out for your safety.</p>',
      '<p style="margin:0;color:#4b5563;">If this was not you, start a password reset immediately.</p>',
    ].join(""),
  });

  return { subject, html, text };
}
