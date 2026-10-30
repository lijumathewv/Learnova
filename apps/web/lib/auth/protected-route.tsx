/**
 * Protected route wrapper for authenticated pages.
 *
 * Behavior:
 * - Show loading state while auth initializes
 * - Redirect to /login if not authenticated
 * - Redirect to appropriate dashboard based on role
 * - Check role requirements
 * - Never render protected content before auth verification
 */

"use client";

import { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { type Role } from "@learnpassport/contracts";
import { useAuth, useIsAuthInitializing } from "./context";

interface ProtectedRouteProps {
  children: ReactNode;
  requiredRole?: Role;
  fallback?: ReactNode;
}

export function ProtectedRoute({
  children,
  requiredRole,
  fallback,
}: ProtectedRouteProps) {
  const router = useRouter();
  const auth = useAuth();
  const isInitializing = useIsAuthInitializing();

  // Show loading state while initializing
  if (isInitializing) {
    return fallback || <div className="flex items-center justify-center min-h-screen">Loading...</div>;
  }

  // Not authenticated - redirect to login
  if (auth.state.status === "unauthenticated") {
    router.push("/login");
    return fallback || <div className="flex items-center justify-center min-h-screen">Redirecting to login...</div>;
  }

  // Session expired - redirect to login
  if (auth.state.status === "session-expired") {
    router.push("/login?error=session-expired");
    return fallback || <div className="flex items-center justify-center min-h-screen">Session expired. Redirecting to login...</div>;
  }

  // Account ineligible (suspended, disabled, etc)
  if (auth.state.status === "account-ineligible") {
    return (
      fallback || (
        <div className="flex items-center justify-center min-h-screen">
          <div className="text-center">
            <h1 className="text-2xl font-bold mb-4">Account Access Restricted</h1>
            <p className="text-gray-600">{auth.error || "Your account is not eligible for access."}</p>
          </div>
        </div>
      )
    );
  }

  // Network unavailable
  if (auth.state.status === "network-unavailable") {
    return (
      fallback || (
        <div className="flex items-center justify-center min-h-screen">
          <div className="text-center">
            <h1 className="text-2xl font-bold mb-4">Network Unavailable</h1>
            <p className="text-gray-600">Please check your internet connection.</p>
          </div>
        </div>
      )
    );
  }

  // Authenticated but role check required
  if (auth.state.status === "authenticated" && requiredRole) {
    const hasRole = (auth.state.roles || []).includes(requiredRole);
    if (!hasRole) {
      router.push("/dashboard");
      return fallback || <div className="flex items-center justify-center min-h-screen">Redirecting...</div>;
    }
  }

  // Authenticated - render children
  if (auth.state.status === "authenticated") {
    return <>{children}</>;
  }

  // Fallback for any other state
  return fallback || <div className="flex items-center justify-center min-h-screen">Loading...</div>;
}
