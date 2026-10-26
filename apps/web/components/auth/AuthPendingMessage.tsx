import { NoticeBanner } from "@learnpassport/ui-web";

export interface AuthPendingMessageProps {
  title: string;
  message: string;
  detail?: string;
  tone?: "info" | "warning";
}

/**
 * Communicates that a valid form was submitted while the backend service is not
 * connected. This is never a success message.
 */
export function AuthPendingMessage({
  title,
  message,
  detail,
  tone = "info",
}: AuthPendingMessageProps) {
  return (
    <NoticeBanner tone={tone} title={title}>
      <p>{message}</p>
      {detail && <p>{detail}</p>}
    </NoticeBanner>
  );
}
