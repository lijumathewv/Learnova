import { NoticeBanner } from "@learnpassport/ui-web";

import {
  DEVELOPMENT_PREVIEW_LABEL,
  PREVIEW_ONLY_NOTICE,
} from "../../lib/auth/messages";
import { AuthPendingMessage } from "./AuthPendingMessage";

export interface AuthFormNoticeProps {
  pending: boolean;
  pendingTitle: string;
  pendingMessage: string;
}

/**
 * Shows either the standing preview notice or, once a form passes local
 * validation, the statement that the related service is still unconnected.
 */
export function AuthFormNotice({
  pending,
  pendingTitle,
  pendingMessage,
}: AuthFormNoticeProps) {
  if (pending) {
    return (
      <AuthPendingMessage title={pendingTitle} message={pendingMessage} />
    );
  }

  return (
    <NoticeBanner tone="info" title={DEVELOPMENT_PREVIEW_LABEL}>
      <p>{PREVIEW_ONLY_NOTICE}</p>
    </NoticeBanner>
  );
}
