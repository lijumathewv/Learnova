/**
 * Copy that keeps the authentication preview honest.
 *
 * Account services are not connected in this phase, so no screen may claim that
 * an account was created, a session was started, an email was sent, a password
 * was changed or a teacher was approved.
 */

export const AUTH_SERVICE_PENDING_MESSAGE =
  "Authentication service integration is coming soon.";

export const AUTH_SERVICE_PENDING_DETAIL =
  "No session has been created and you have not been signed in. Login will activate once the backend identity service is connected.";

export const STUDENT_REGISTRATION_PENDING_MESSAGE =
  "Student account creation is not available yet.";

export const STUDENT_REGISTRATION_PENDING_DETAIL =
  "Nothing was submitted and no account was created. Once account services are enabled, creating an account for a student under 18 will also wait for the guardian verification process required by Learnova policy.";

export const TEACHER_REGISTRATION_PENDING_MESSAGE =
  "Teacher account creation is not available yet.";

export const TEACHER_REGISTRATION_PENDING_DETAIL =
  "Nothing was submitted and no account was created. Completing this form does not approve a teacher, start verification or request payment.";

export const PARENT_REGISTRATION_PENDING_MESSAGE =
  "Parent account creation is not available yet.";

export const PARENT_REGISTRATION_PENDING_DETAIL =
  "Nothing was submitted and no account was created. Linking a child account requires verified authorization and will be enabled later.";

export const PASSWORD_RESET_REQUEST_PENDING_MESSAGE =
  "Password reset requests are not available yet.";

export const PASSWORD_RESET_REQUEST_PENDING_DETAIL =
  "No email has been sent and no reset link was generated. Email delivery will be enabled when the backend identity service is connected.";

export const PASSWORD_RESET_PENDING_MESSAGE =
  "Password reset is not available yet.";

export const PASSWORD_RESET_PENDING_DETAIL =
  "Your password has not been changed. A reset can only be confirmed by the backend after it verifies a valid, unexpired reset token.";

export const EMAIL_VERIFICATION_PENDING_MESSAGE =
  "Email verification is not available yet.";

export const EMAIL_VERIFICATION_PENDING_DETAIL =
  "No verification email has been sent and no address has been verified. Delivery and verification will be handled by the backend identity service.";

export const TEACHER_PAYMENT_PENDING_MESSAGE =
  "Teacher verification and registration payment will be available after account services are enabled.";

export const GUARDIAN_CONSENT_NOTICE =
  "This acknowledgement is stored in the form only. It is not legal proof of guardian consent, and it does not activate an account. Learnova will complete guardian consent and verification through its backend process before any student account is enabled.";

export const TERMS_NOTICE =
  "Terms of Service and Privacy Policy documents will be published before accounts can be created. Accepting here records intent only.";

export const TEACHER_ONBOARDING_STEPS = [
  "Account creation",
  "Email verification",
  "Teacher profile completion",
  "Identity and qualification verification",
  "One-time registration fee",
  "Platform approval",
  "Teacher dashboard access",
] as const;

export const RESET_TOKEN_MISSING_TITLE = "This reset link is incomplete";

export const RESET_TOKEN_MISSING_DETAIL =
  "A password reset needs a valid token from a reset email. Reset links are issued by the backend once account services are enabled, so this page cannot verify or accept a token yet.";

export const DEVELOPMENT_PREVIEW_LABEL = "Development preview";

export const PREVIEW_ONLY_NOTICE =
  "This screen is a preview. The form checks your entries in the browser only, and nothing is sent to a server.";
