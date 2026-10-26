/**
 * Accessible label for the password visibility toggle.
 * Kept in a plain module so it can be unit tested without a DOM.
 */
export function getPasswordVisibilityToggleLabel(visible: boolean): string {
  return visible ? "Hide password" : "Show password";
}
