import { NoticeBanner } from "@learnpassport/ui-web";

export interface AuthSuccessMessageProps {
  title: string;
  message: string;
}

/**
 * Success banner for states a real backend response would confirm.
 *
 * No authentication flow in this phase produces a confirmed success, so this is
 * currently only rendered in the development showcase at /auth-demo.
 */
export function AuthSuccessMessage({ title, message }: AuthSuccessMessageProps) {
  return (
    <NoticeBanner tone="success" title={title}>
      <p>{message}</p>
    </NoticeBanner>
  );
}
