/**
 * Session-lifetime arithmetic shared by login and rotation.
 *
 * A refresh token may never outlive its session: the database trigger rejects
 * such a row, and this function makes the application produce the right value in
 * the first place instead of relying on that rejection.
 */
export function truncateToSession(tokenExpiresAt: Date, sessionExpiresAt: Date): Date {
  return tokenExpiresAt.getTime() <= sessionExpiresAt.getTime()
    ? tokenExpiresAt
    : sessionExpiresAt;
}

export function secondsUntil(target: Date, now: number): number {
  return Math.max(0, Math.floor((target.getTime() - now) / 1_000));
}
