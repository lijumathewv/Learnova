/**
 * Centralized authentication state management.
 *
 * Responsibilities:
 * - Maintain auth state (initializing, authenticated, unauthenticated, expired)
 * - Handle session refresh with rotation
 * - Prevent refresh storms
 * - Retry failed requests once after refresh
 * - Clear state on logout or session expiry
 * - Never store tokens in browser storage
 */

import { AuthenticatedUser, type Role } from "@learnpassport/contracts";
import { ApiClient, ApiError } from "../api/client";

export type AuthState =
  | { status: "initializing" }
  | { status: "authenticated"; user: AuthenticatedUser; roles: Role[] }
  | { status: "unauthenticated" }
  | { status: "session-expired" }
  | { status: "account-ineligible"; reason: string }
  | { status: "network-unavailable" };

interface AuthContextState {
  state: AuthState;
  isLoading: boolean;
  error: string | null;
}

class AuthSessionManager {
  private state: AuthContextState = {
    state: { status: "initializing" },
    isLoading: true,
    error: null,
  };

  private client: ApiClient;
  private listeners: Set<(state: AuthContextState) => void> = new Set();
  private refreshPromise: Promise<void> | null = null;
  private initPromise: Promise<void> | null = null;

  constructor(client: ApiClient) {
    this.client = client;
  }

  /**
   * Initialize auth state by calling /auth/me.
   * This determines if the user has a valid session.
   */
  async initialize(): Promise<void> {
    // Prevent concurrent initialization
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = this.doInitialize();
    return this.initPromise;
  }

  private async doInitialize(): Promise<void> {
    this.setState({
      state: { status: "initializing" },
      isLoading: true,
      error: null,
    });

    try {
      const userResponse = await this.client.getMe();

      // Extract user from response wrapper and extract roles
      const user = userResponse.user;
      const roles = user.roles || [];

      this.setState({
        state: { status: "authenticated", user, roles },
        isLoading: false,
        error: null,
      });
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 401) {
          // Session invalid - user is unauthenticated
          this.setState({
            state: { status: "unauthenticated" },
            isLoading: false,
            error: null,
          });
        } else if (error.status === 403) {
          // Account ineligible (suspended, disabled, unverified)
          this.setState({
            state: {
              status: "account-ineligible",
              reason: error.code,
            },
            isLoading: false,
            error: error.message || "Your account is not eligible for access",
          });
        } else if (error.status === 0 || error.code === "TIMEOUT") {
          this.setState({
            state: { status: "network-unavailable" },
            isLoading: false,
            error: "Network unavailable",
          });
        } else {
          this.setState({
            state: { status: "unauthenticated" },
            isLoading: false,
            error: error.message,
          });
        }
      } else if (error instanceof Error) {
        this.setState({
          state: { status: "network-unavailable" },
          isLoading: false,
          error: "Network error during initialization",
        });
      }
    }
  }

  /**
   * Refresh the session using the backend refresh endpoint.
   * - Prevents concurrent refresh requests
   * - Updates auth state on success
   * - Clears auth on 401
   */
  async refresh(): Promise<void> {
    // Prevent concurrent refresh requests (refresh storm protection)
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = this.doRefresh().finally(() => {
      this.refreshPromise = null;
    });

    return this.refreshPromise;
  }

  private async doRefresh(): Promise<void> {
    try {
      await this.client.refresh();

      // After successful refresh, fetch updated user data
      const userResponse = await this.client.getMe();
      const user = userResponse.user;
      const roles = user.roles || [];

      this.setState({
        state: { status: "authenticated", user, roles },
        isLoading: false,
        error: null,
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        // Session expired or refresh token invalid
        this.setState({
          state: { status: "session-expired" },
          isLoading: false,
          error: "Session expired",
        });
      } else {
        // Other errors still mark as expired to be safe
        this.setState({
          state: { status: "session-expired" },
          isLoading: false,
          error: error instanceof Error ? error.message : "Refresh failed",
        });
      }
    }
  }

  /**
   * Attempt to refresh session and retry a request.
   * Only retries once to avoid infinite loops.
   */
  async retryAfterRefresh<T>(
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        // Try to refresh and retry once
        await this.refresh();

        if (this.state.state.status === "authenticated") {
          try {
            return await fn();
          } catch {
            // Second attempt failed, give up
            throw error;
          }
        }
      }
      throw error;
    }
  }

  async logout(): Promise<void> {
    try {
      await this.client.logout();
    } catch {
      // Even if logout API fails, clear local state
      // The backend will eventually revoke the session
    }

    this.setState({
      state: { status: "unauthenticated" },
      isLoading: false,
      error: null,
    });

    this.initPromise = null;
  }

  /**
   * Set authenticated user after login.
   */
  setAuthenticated(user: AuthenticatedUser): void {
    const roles = user.roles || [];
    this.setState({
      state: { status: "authenticated", user, roles },
      isLoading: false,
      error: null,
    });
  }

  /**
   * Get current auth state.
   */
  getState(): AuthContextState {
    return this.state;
  }

  /**
   * Subscribe to auth state changes.
   */
  subscribe(listener: (state: AuthContextState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Update internal state and notify listeners.
   */
  private setState(newState: AuthContextState): void {
    this.state = newState;
    this.listeners.forEach((listener) => listener(newState));
  }
}

// Singleton instance
let managerInstance: AuthSessionManager | null = null;

export function getAuthSessionManager(
  client: ApiClient,
): AuthSessionManager {
  if (!managerInstance) {
    managerInstance = new AuthSessionManager(client);
  }
  return managerInstance;
}

export function resetAuthSessionManager(): void {
  managerInstance = null;
}

export type { AuthContextState };
export { AuthSessionManager };
