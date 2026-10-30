/**
 * React context and hooks for authentication state.
 *
 * Provides:
 * - AuthContext for centralized auth state
 * - useAuth hook for accessing auth state and operations
 * - AuthProvider wrapper for application initialization
 */

"use client";

import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  ReactNode,
} from "react";
import { AuthenticatedUser, type Role } from "@learnpassport/contracts";
import { getApiClient } from "../api/client";
import {
  getAuthSessionManager,
  AuthState,
  AuthContextState,
} from "./session-manager";

interface AuthContextType {
  state: AuthState;
  isLoading: boolean;
  error: string | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  initialize: () => Promise<void>;
  user: AuthenticatedUser | null;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [contextState, setContextState] = useState<AuthContextState>({
    state: { status: "initializing" },
    isLoading: true,
    error: null,
  });

  const client = getApiClient();
  const manager = getAuthSessionManager(client);

  // Subscribe to manager state changes
  useEffect(() => {
    const unsubscribe = manager.subscribe((state) => {
      setContextState(state);
    });

    return unsubscribe;
  }, [manager]);

  // Initialize on mount
  useEffect(() => {
    manager.initialize();
  }, [manager]);

  const login = async (email: string, password: string) => {
    setContextState((prev) => ({
      ...prev,
      isLoading: true,
      error: null,
    }));

    try {
      const response = await client.login({
        email,
        normalizedEmail: email.toLowerCase(),
        password,
        clientType: "WEB",
        rememberMe: false,
      });

      // Backend returns user data in login response wrapper
      if (response.user) {
        manager.setAuthenticated(response.user);
      } else {
        // Fallback: fetch user data
        await manager.refresh();
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Login failed";
      setContextState((prev) => ({
        ...prev,
        isLoading: false,
        error: errorMessage,
      }));
      throw error;
    }
  };

  const logout = async () => {
    await manager.logout();
  };

  const refresh = async () => {
    await manager.refresh();
  };

  const initialize = async () => {
    await manager.initialize();
  };

  const user =
    contextState.state.status === "authenticated"
      ? contextState.state.user
      : null;

  const value: AuthContextType = {
    state: contextState.state,
    isLoading: contextState.isLoading,
    error: contextState.error,
    login,
    logout,
    refresh,
    initialize,
    user,
  };

  return (
    <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
  );
}

/**
 * Hook to access authentication state and operations.
 */
export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return context;
}

/**
 * Hook to get current authenticated user.
 * Returns null if not authenticated.
 */
export function useAuthUser(): AuthenticatedUser | null {
  const { user } = useAuth();
  return user;
}

/**
 * Hook to check if user has a specific role.
 */
export function useHasRole(role: Role): boolean {
  const { state } = useAuth();
  if (state.status === "authenticated") {
    return (state.roles || []).includes(role);
  }
  return false;
}

/**
 * Hook to get all user roles.
 */
export function useRoles(): string[] {
  const { state } = useAuth();
  if (state.status === "authenticated") {
    return state.roles || [];
  }
  return [];
}

/**
 * Hook to check if user is authenticated.
 */
export function useIsAuthenticated(): boolean {
  const { state } = useAuth();
  return state.status === "authenticated";
}

/**
 * Hook to check if auth is still initializing.
 */
export function useIsAuthInitializing(): boolean {
  const { state } = useAuth();
  return state.status === "initializing";
}
