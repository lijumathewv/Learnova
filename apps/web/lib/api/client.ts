/**
 * Typed HTTP client for the Learnova backend API.
 *
 * Features:
 * - Reuses shared TypeScript contracts
 * - Sends credentials: "include" for cookie authentication
 * - Handles CSRF double-submit (reads lp_csrf cookie, echoes in x-csrf-token header)
 * - Manages error envelopes and HTTP status codes
 * - Supports request cancellation
 * - Never exposes secrets in logs
 * - Never stores tokens in localStorage or sessionStorage
 */

import {
  AUTH_CSRF_COOKIE_NAME,
  AUTH_CSRF_HEADER_NAME,
  isCsrfSafeMethod,
  type StudentRegistrationRequest,
  type TeacherRegistrationRequest,
  type ParentRegistrationRequest,
  type LoginRequest,
  type LogoutRequest,
  type RefreshRequest,
  type RegistrationAcceptedResponse,
  type LoginResponse,
  type LogoutResponse,
  type RefreshResponse,
  type UserResponse,
  type StudentSelfProfile,
  type TeacherSelfProfile,
  type ParentSelfProfile,
  type ApiErrorBody,
} from "@learnpassport/contracts";

export interface ApiClientConfig {
  baseUrl?: string;
  timeout?: number;
}

export interface ApiRequestInit extends Omit<RequestInit, "body"> {
  body?: unknown;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public requestId?: string,
    message?: string,
  ) {
    super(message || code);
    this.name = "ApiError";
  }
}

export class ApiValidationError extends ApiError {
  constructor(
    status: number,
    public details: Array<{ field: string; message: string }>,
    requestId?: string,
    message?: string,
  ) {
    super(status, "VALIDATION_ERROR", requestId, message);
    this.name = "ApiValidationError";
  }
}

export class ApiClient {
  private baseUrl: string;
  private timeout: number;

  constructor(config: ApiClientConfig = {}) {
    this.baseUrl =
      config.baseUrl ||
      (typeof window !== "undefined"
        ? `${window.location.origin}/api/v1`
        : process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000/api/v1");
    this.timeout = config.timeout || 30000;
  }

  /**
   * Read the CSRF token from the lp_csrf cookie.
   * This cookie is readable by JavaScript (not HttpOnly).
   */
  private getCsrfToken(): string | null {
    if (typeof document === "undefined") {
      return null;
    }

    const matches = document.cookie.match(
      new RegExp(`(?:^|; )${AUTH_CSRF_COOKIE_NAME}=([^;]*)`)
    );
    return matches ? decodeURIComponent(matches[1]) : null;
  }

  /**
   * Send an HTTP request to the API.
   * - Includes credentials (cookies)
   * - Adds CSRF header for unsafe methods
   * - Handles error envelopes
   */
  private async request<T>(
    method: string,
    path: string,
    init: ApiRequestInit = {},
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;

    const headers = new Headers(init.headers || {});

    // Add Content-Type for JSON bodies
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    // Add CSRF token for unsafe methods
    if (!isCsrfSafeMethod(method)) {
      const csrfToken = this.getCsrfToken();
      if (csrfToken) {
        headers.set(AUTH_CSRF_HEADER_NAME, csrfToken);
      }
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await fetch(url, {
        method,
        headers,
        credentials: "include", // Send cookies with every request
        signal: controller.signal,
        body: init.body ? JSON.stringify(init.body) : undefined,
      });

      clearTimeout(timeoutId);

      const data = await response.json();

      // Handle error responses
      if (!response.ok) {
        this.handleErrorResponse(response.status, data);
      }

      return data as T;
    } catch (error) {
      clearTimeout(timeoutId);
      if (error instanceof Error && error.name === "AbortError") {
        throw new ApiError(0, "TIMEOUT", undefined, "Request timed out");
      }
      throw error;
    }
  }

  /**
   * Parse API error response and throw appropriate exception.
   */
  private handleErrorResponse(status: number, data: unknown): never {
    const errorData = data as Partial<ApiErrorBody>;

    // Validation errors (422)
    if (status === 422 && Array.isArray(errorData.details)) {
      throw new ApiValidationError(
        status,
        errorData.details as Array<{ field: string; message: string }>,
        errorData.requestId,
        errorData.message,
      );
    }

    // Other API errors
    throw new ApiError(
      status,
      errorData.code || "UNKNOWN_ERROR",
      errorData.requestId,
      errorData.message,
    );
  }

  // ===== Public API Methods =====

  // Registration
  async registerStudent(
    req: StudentRegistrationRequest & { "idempotency-key": string },
  ): Promise<RegistrationAcceptedResponse> {
    const { "idempotency-key": key, ...body } = req;
    return this.request("POST", "/auth/register/student", {
      headers: { "idempotency-key": key },
      body,
    });
  }

  async registerTeacher(
    req: TeacherRegistrationRequest & { "idempotency-key": string },
  ): Promise<RegistrationAcceptedResponse> {
    const { "idempotency-key": key, ...body } = req;
    return this.request("POST", "/auth/register/teacher", {
      headers: { "idempotency-key": key },
      body,
    });
  }

  async registerParent(
    req: ParentRegistrationRequest & { "idempotency-key": string },
  ): Promise<RegistrationAcceptedResponse> {
    const { "idempotency-key": key, ...body } = req;
    return this.request("POST", "/auth/register/parent", {
      headers: { "idempotency-key": key },
      body,
    });
  }

  // Authentication
  async login(req: LoginRequest): Promise<LoginResponse> {
    return this.request("POST", "/auth/login", { body: req });
  }

  async getMe(): Promise<UserResponse> {
    return this.request("GET", "/auth/me");
  }

  async refresh(req?: RefreshRequest): Promise<RefreshResponse> {
    return this.request("POST", "/auth/refresh", {
      body: req || {},
    });
  }

  async logout(req?: LogoutRequest): Promise<LogoutResponse> {
    return this.request("POST", "/auth/logout", {
      body: req || {},
    });
  }

  async logoutAll(): Promise<LogoutResponse> {
    return this.request("POST", "/auth/logout-all");
  }

  // Email verification
  async verifyEmail(
    req: { token: string } & { "idempotency-key": string },
  ): Promise<{ status: string; message: string }> {
    const { "idempotency-key": key, ...body } = req;
    return this.request("POST", "/auth/verify-email", {
      headers: { "idempotency-key": key },
      body,
    });
  }

  async resendVerification(
    email: string,
  ): Promise<{ status: string; message: string }> {
    return this.request("POST", "/auth/resend-verification", {
      body: { email },
    });
  }

  // Password recovery
  async forgotPassword(
    email: string,
  ): Promise<{ status: string; message: string }> {
    return this.request("POST", "/auth/forgot-password", {
      body: { email },
    });
  }

  async resetPassword(
    req: { token: string; password: string } & { "idempotency-key": string },
  ): Promise<{ status: string; message: string }> {
    const { "idempotency-key": key, ...body } = req;
    return this.request("POST", "/auth/reset-password", {
      headers: { "idempotency-key": key },
      body,
    });
  }

  // Profile updates
  async updateStudentProfile(
    req: Partial<StudentSelfProfile>,
  ): Promise<StudentSelfProfile> {
    return this.request("PATCH", "/students/me", { body: req });
  }

  async updateTeacherProfile(
    req: Partial<TeacherSelfProfile>,
  ): Promise<TeacherSelfProfile> {
    return this.request("PATCH", "/teachers/me", { body: req });
  }

  async getParentProfile(): Promise<ParentSelfProfile> {
    return this.request("GET", "/parents/me");
  }
}

// Singleton instance
let clientInstance: ApiClient | null = null;

export function getApiClient(config?: ApiClientConfig): ApiClient {
  if (!clientInstance) {
    clientInstance = new ApiClient(config);
  }
  return clientInstance;
}

export function resetApiClient(): void {
  clientInstance = null;
}
