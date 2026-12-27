import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, MemoryRouter, Route, Routes } from "react-router";
import { RouterProvider } from "react-router/dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "./AuthProvider";
import {
  ForgotPasswordPage,
  LoginPage,
  RegisterPage,
  ResetPasswordPage,
  VerifyEmailPage,
} from "./AuthPages";
import { RequireAuth, RequireGuest } from "./RouteGuards";
import { AccountPage } from "@/features/account/AccountPage";
import { SiteHeader } from "@/components/shared/SiteHeader";
import { apiClient } from "@/lib/api-client";
import { ApiError } from "@/lib/api-error";
import type { AuthUser, UserProfile } from "./types";

const apiMocks = vi.hoisted(() => ({
  restoreSession: vi.fn(),
  signIn: vi.fn(),
  signUp: vi.fn(),
  signOut: vi.fn(),
  getProfile: vi.fn(),
  updateProfile: vi.fn(),
  getEmailPreferences: vi.fn(),
  updateEmailPreferences: vi.fn(),
  deactivateAccount: vi.fn(),
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
  verifyEmail: vi.fn(),
}));

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return { ...actual, ...apiMocks };
});

vi.mock("@/features/account/email-preferences-api", () => ({
  getEmailPreferences: apiMocks.getEmailPreferences,
  updateEmailPreferences: apiMocks.updateEmailPreferences,
}));

const buyer: AuthUser = {
  id: 21,
  name: "Alex Buyer",
  email: "alex@example.com",
  role: "buyer",
  emailVerified: true,
};

const profile: UserProfile = {
  ...buyer,
  name: "Alex Buyer",
  isActive: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function renderApp(element: React.ReactNode, initialPath = "/") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={[initialPath]}>{element}</MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { ...rendered, queryClient };
}

function renderDataApp(element: React.ReactNode, initialPath: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const router = createMemoryRouter([{ path: "*", element }], {
    initialEntries: [initialPath],
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  sessionStorage.clear();
  apiMocks.restoreSession.mockResolvedValue(null);
  apiMocks.signIn.mockReset();
  apiMocks.signUp.mockReset();
  apiMocks.signOut.mockReset();
  apiMocks.getProfile.mockReset();
  apiMocks.updateProfile.mockReset();
  apiMocks.getEmailPreferences.mockResolvedValue({
    listingStatus: true,
    listingPrice: true,
    listingDetails: true,
    dealUpdates: true,
  });
  apiMocks.updateEmailPreferences.mockReset();
  apiMocks.deactivateAccount.mockReset();
  apiMocks.requestPasswordReset.mockReset();
  apiMocks.resetPassword.mockReset();
  apiMocks.verifyEmail.mockReset();
});

describe("authentication pages", () => {
  it("returns to the public marketplace when signing out from a protected workspace", async () => {
    const user = userEvent.setup();
    apiMocks.restoreSession.mockResolvedValueOnce(buyer);
    apiMocks.signOut.mockResolvedValueOnce(undefined);
    renderDataApp(
      <Routes>
        <Route
          path="/buyer"
          element={
            <RequireAuth>
              <SiteHeader workspace />
              <p>Private workspace</p>
            </RequireAuth>
          }
        />
        <Route
          path="/marketplace"
          element={<p>Public marketplace destination</p>}
        />
        <Route path="/login" element={<p>Sign-in destination</p>} />
      </Routes>,
      "/buyer",
    );
    await user.click(await screen.findByRole("button", { name: "Sign out" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Sign out",
      }),
    );
    expect(
      await screen.findByText("Public marketplace destination"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Private workspace")).not.toBeInTheDocument();
  });

  it("returns to the protected destination when sign-in updates the guest guard", async () => {
    const user = userEvent.setup();
    apiMocks.signIn.mockResolvedValueOnce(buyer);
    renderApp(
      <Routes>
        <Route
          path="/buyer/deals/7"
          element={
            <RequireAuth>
              <p>Requested acquisition workspace</p>
            </RequireAuth>
          }
        />
        <Route
          path="/login"
          element={
            <RequireGuest>
              <LoginPage />
            </RequireGuest>
          }
        />
        <Route path="/account" element={<p>Account destination</p>} />
      </Routes>,
      "/buyer/deals/7",
    );
    await user.type(
      await screen.findByLabelText("Email address"),
      "alex@example.com",
    );
    await user.type(screen.getByLabelText("Password"), "long-secure-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(
      await screen.findByText("Requested acquisition workspace"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Account destination")).not.toBeInTheDocument();
  });

  it("distinguishes a missing administrator MFA route from unavailable enrollment", async () => {
    const admin = { ...buyer, role: "admin" as const };
    apiMocks.restoreSession.mockResolvedValue(admin);
    apiMocks.getProfile.mockResolvedValue({ ...profile, ...admin });
    const get = vi
      .spyOn(apiClient, "get")
      .mockRejectedValueOnce(new ApiError("Not found", { status: 404 }))
      .mockResolvedValueOnce({
        data: { enrolled: false, required: false, configured: false },
      });
    try {
      renderApp(<AccountPage />, "/account");
      const panel = await screen.findByRole("region", {
        name: "Administrator MFA",
      });
      expect(await within(panel).findByRole("alert")).toHaveTextContent(
        "The connected API does not provide administrator MFA settings.",
      );
      expect(get).toHaveBeenCalledWith("/auth/admin-mfa");
      await userEvent.click(
        within(panel).getByRole("button", { name: "Try again" }),
      );
      expect(
        await within(panel).findByText(
          "MFA enrollment is unavailable. Contact your operator.",
        ),
      ).toBeVisible();
    } finally {
      get.mockRestore();
    }
  });

  it("validates login fields and shows or hides the password", async () => {
    const user = userEvent.setup();
    renderApp(<LoginPage />, "/login");
    await screen.findByRole("heading", { name: "Sign in to DealFlow" });
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(
      await screen.findByText("Enter a valid email address"),
    ).toBeInTheDocument();
    expect(screen.getByText("Enter your password")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Email address"), "alex@example.com");
    await user.type(screen.getByLabelText("Password"), "long-secure-password");
    expect(screen.getByLabelText("Password")).toHaveAttribute(
      "type",
      "password",
    );
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(screen.getByLabelText("Password")).toHaveAttribute(
      "type",
      "password",
    );
  });

  it("submits valid login and shows backend authentication errors", async () => {
    const user = userEvent.setup();
    apiMocks.signIn.mockResolvedValueOnce(buyer);
    renderApp(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/account" element={<p>Account destination</p>} />
      </Routes>,
      "/login",
    );
    await user.type(
      await screen.findByLabelText("Email address"),
      "alex@example.com",
    );
    await user.type(screen.getByLabelText("Password"), "long-secure-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Account destination")).toBeInTheDocument();
    expect(apiMocks.signIn.mock.calls[0]?.[0]).toEqual({
      email: "alex@example.com",
      password: "long-secure-password",
    });

    apiMocks.restoreSession.mockResolvedValueOnce(null);
    apiMocks.signIn.mockRejectedValueOnce({
      response: {
        status: 401,
        data: {
          error: {
            code: "INVALID_CREDENTIALS",
            message: "Email or password is incorrect",
          },
        },
      },
      isAxiosError: true,
    });
    renderApp(<LoginPage />, "/login");
    await user.type(
      await screen.findByLabelText("Email address"),
      "alex@example.com",
    );
    await user.type(screen.getByLabelText("Password"), "long-secure-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Email or password is incorrect",
    );
  });

  it("validates registration confirmation and registers with the backend role contract", async () => {
    const user = userEvent.setup();
    const response = {
      message: "Account created. Email verification is pending.",
      email: "alex@example.com",
    };
    apiMocks.signUp.mockResolvedValueOnce(response);
    renderApp(
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route
          path="/verify-email"
          element={<p>Verification email sent to Alex</p>}
        />
      </Routes>,
      "/register",
    );
    await user.type(await screen.findByLabelText("Full name"), "Alex Buyer");
    await user.type(screen.getByLabelText("Email address"), "alex@example.com");
    await user.selectOptions(
      screen.getByLabelText("I’m joining as a"),
      "seller",
    );
    await user.type(screen.getByLabelText("Password"), "long-secure-password");
    await user.type(
      screen.getByLabelText("Confirm password"),
      "different-password",
    );
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(
      await screen.findByText("Passwords do not match"),
    ).toBeInTheDocument();
    expect(apiMocks.signUp).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText("Confirm password"));
    await user.type(
      screen.getByLabelText("Confirm password"),
      "long-secure-password",
    );
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(
      await screen.findByText("Verification email sent to Alex"),
    ).toBeInTheDocument();
    expect(apiMocks.signUp.mock.calls[0]?.[0]).toEqual({
      name: "Alex Buyer",
      email: "alex@example.com",
      password: "long-secure-password",
      role: "seller",
    });
  });

  it("uses the seller role selected by a seller registration link", async () => {
    renderApp(<RegisterPage />, "/register?role=seller");
    expect(await screen.findByLabelText("I’m joining as a")).toHaveValue(
      "seller",
    );
  });

  it("shows the verification completion message and requires explicit sign in", async () => {
    const user = userEvent.setup();
    apiMocks.verifyEmail.mockResolvedValueOnce({ message: "Email verified" });
    renderApp(
      <Routes>
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/login" element={<p>Sign in destination</p>} />
      </Routes>,
      "/verify-email?token=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&email=alex%40example.com",
    );
    await user.click(
      await screen.findByRole("button", { name: "Verify email" }),
    );
    expect(
      await screen.findByText("Your email is verified"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Your DealFlow registration is complete. You can now sign in to access your account.",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "Sign in" }));
    expect(await screen.findByText("Sign in destination")).toBeInTheDocument();
  });
});

describe("session and route access", () => {
  it("restores a valid cookie session before rendering protected content", async () => {
    apiMocks.restoreSession.mockResolvedValueOnce(buyer);
    renderApp(
      <Routes>
        <Route path="/login" element={<p>Login page</p>} />
        <Route
          path="/private"
          element={
            <RequireAuth>
              <p>Protected buyer content</p>
            </RequireAuth>
          }
        />
      </Routes>,
      "/private",
    );
    expect(
      await screen.findByText("Protected buyer content"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Login page")).not.toBeInTheDocument();
    expect(apiMocks.restoreSession).toHaveBeenCalledOnce();
  });

  it("keeps session restoration to one request under React StrictMode", async () => {
    apiMocks.restoreSession.mockResolvedValueOnce(buyer);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <MemoryRouter initialEntries={["/private"]}>
              <Routes>
                <Route path="/login" element={<p>Login page</p>} />
                <Route
                  path="/private"
                  element={
                    <RequireAuth>
                      <p>StrictMode protected content</p>
                    </RequireAuth>
                  }
                />
              </Routes>
            </MemoryRouter>
          </AuthProvider>
        </QueryClientProvider>
      </StrictMode>,
    );

    expect(
      await screen.findByText("StrictMode protected content"),
    ).toBeInTheDocument();
    expect(apiMocks.restoreSession).toHaveBeenCalledOnce();
  });

  it("redirects unauthenticated users to login and preserves destination", async () => {
    renderApp(
      <Routes>
        <Route path="/login" element={<p>Login destination</p>} />
        <Route
          path="/private"
          element={
            <RequireAuth>
              <p>Private area</p>
            </RequireAuth>
          }
        />
      </Routes>,
      "/private?tab=profile",
    );
    expect(await screen.findByText("Login destination")).toBeInTheDocument();
  });

  it("handles an expired session as signed out without exposing a token", async () => {
    apiMocks.restoreSession.mockResolvedValueOnce(null);
    renderApp(
      <Routes>
        <Route path="/login" element={<p>Sign-in required</p>} />
        <Route
          path="/private"
          element={
            <RequireAuth>
              <p>Private area</p>
            </RequireAuth>
          }
        />
      </Routes>,
      "/private",
    );
    expect(await screen.findByText("Sign-in required")).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it("shows a calm rate-limit state without automatically retrying session restore", async () => {
    apiMocks.restoreSession.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 429,
        data: {
          error: { code: "RATE_LIMITED", message: "Too many requests" },
        },
      },
    });
    renderApp(
      <Routes>
        <Route path="/login" element={<p>Login route</p>} />
        <Route
          path="/private"
          element={
            <RequireAuth>
              <p>Private route</p>
            </RequireAuth>
          }
        />
      </Routes>,
      "/private",
    );

    expect(
      await screen.findByText(/Too many session checks were made/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(apiMocks.restoreSession).toHaveBeenCalledOnce();
  });

  it("blocks users whose role does not match a protected route", async () => {
    apiMocks.restoreSession.mockResolvedValueOnce(buyer);
    renderApp(
      <Routes>
        <Route path="/unauthorized" element={<p>Role access denied</p>} />
        <Route
          path="/admin"
          element={
            <RequireAuth roles={["admin"]}>
              <p>Admin tools</p>
            </RequireAuth>
          }
        />
      </Routes>,
      "/admin",
    );
    expect(await screen.findByText("Role access denied")).toBeInTheDocument();
    expect(screen.queryByText("Admin tools")).not.toBeInTheDocument();
  });

  it("logs out and clears the authenticated navigation state", async () => {
    const user = userEvent.setup();
    apiMocks.restoreSession.mockResolvedValueOnce(buyer);
    apiMocks.signOut.mockResolvedValueOnce({ message: "Signed out" });
    const { queryClient } = renderApp(<SiteHeader />, "/");
    await user.click(await screen.findByRole("button", { name: "Sign out" }));
    queryClient.setQueryData(["marketplace", { q: "bakery" }], ["public"]);
    queryClient.setQueryData(["buyer", "favorites"], ["private"]);
    queryClient.setQueryData(["deals", "mine"], ["private deal"]);
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Sign out",
      }),
    );
    expect(
      await screen.findByRole("link", { name: "Sign in" }),
    ).toBeInTheDocument();
    expect(apiMocks.signOut).toHaveBeenCalledOnce();
    expect(queryClient.getQueryData(["marketplace", { q: "bakery" }])).toEqual([
      "public",
    ]);
    expect(queryClient.getQueryData(["buyer", "favorites"])).toBeUndefined();
    expect(queryClient.getQueryData(["deals", "mine"])).toBeUndefined();
  });

  it("keeps a confirmed session visible when logout fails with a server error", async () => {
    const user = userEvent.setup();
    apiMocks.restoreSession
      .mockResolvedValueOnce(buyer)
      .mockResolvedValueOnce(buyer);
    apiMocks.signOut.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 503,
        data: {
          error: { code: "SERVICE_UNAVAILABLE", message: "Unavailable" },
        },
      },
    });
    renderApp(<SiteHeader />, "/");
    await user.click(await screen.findByRole("button", { name: "Sign out" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Sign out",
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Sign out could not be confirmed",
    );
    expect(
      screen.getByRole("link", { name: "My workspace" }),
    ).toBeInTheDocument();
  });
});

describe("profile updates", () => {
  it("loads the backend profile and updates the permitted name field", async () => {
    const user = userEvent.setup();
    apiMocks.restoreSession.mockResolvedValueOnce(buyer);
    apiMocks.getProfile.mockResolvedValue(profile);
    apiMocks.updateProfile.mockImplementationOnce(async (name) => ({
      ...profile,
      name,
    }));
    renderApp(<AccountPage />, "/account");
    const nameInput = await screen.findByLabelText("Full name");
    await user.clear(nameInput);
    await user.type(nameInput, "Alex Seller");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Your profile has been updated.",
    );
    expect(apiMocks.updateProfile).toHaveBeenCalledWith("Alex Seller");
  });

  it("updates email preferences and confirms account deactivation", async () => {
    const user = userEvent.setup();
    apiMocks.restoreSession.mockResolvedValueOnce(buyer);
    apiMocks.getProfile.mockResolvedValue(profile);
    apiMocks.deactivateAccount.mockResolvedValue({
      message: "Account deactivated",
    });
    apiMocks.updateEmailPreferences.mockImplementation(async (value) => value);
    renderApp(<AccountPage />, "/account");
    const statusPreference = await screen.findByLabelText(
      "Listing status changes",
    );
    await user.click(statusPreference);
    expect(apiMocks.updateEmailPreferences).toHaveBeenCalledWith(
      expect.objectContaining({ listingStatus: false }),
    );
    await user.click(
      screen.getByRole("button", { name: "Deactivate account" }),
    );
    const dialog = screen.getByRole("alertdialog");
    await user.type(
      within(dialog).getByLabelText("Current password"),
      "current-password",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Deactivate account" }),
    );
    expect(apiMocks.deactivateAccount).toHaveBeenCalledWith("current-password");
  });

  it("sends only editable preference fields on repeated saves", async () => {
    const user = userEvent.setup();
    apiMocks.restoreSession.mockResolvedValueOnce(buyer);
    apiMocks.getProfile.mockResolvedValue(profile);
    apiMocks.getEmailPreferences.mockResolvedValue({
      listingStatus: true,
      listingPrice: true,
      listingDetails: true,
      dealUpdates: true,
      user_id: buyer.id,
      updatedAt: "2026-11-22T00:00:00.000Z",
    });
    apiMocks.updateEmailPreferences.mockImplementation(async (value) => ({
      ...value,
      user_id: buyer.id,
      updatedAt: "2026-11-22T00:00:01.000Z",
    }));
    renderApp(<AccountPage />, "/account");

    const dealUpdates = await screen.findByLabelText("Deal updates");
    await user.click(dealUpdates);
    await waitFor(() =>
      expect(apiMocks.updateEmailPreferences).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Deal updates")).not.toBeChecked(),
    );
    await user.click(screen.getByLabelText("Deal updates"));
    await waitFor(() =>
      expect(apiMocks.updateEmailPreferences).toHaveBeenCalledTimes(2),
    );

    expect(apiMocks.updateEmailPreferences.mock.calls).toEqual([
      [
        {
          listingStatus: true,
          listingPrice: true,
          listingDetails: true,
          dealUpdates: false,
        },
      ],
      [
        {
          listingStatus: true,
          listingPrice: true,
          listingDetails: true,
          dealUpdates: true,
        },
      ],
    ]);
  });
});

describe("backend-supported recovery and verification forms", () => {
  it("shows the backend response for password reset requests", async () => {
    const user = userEvent.setup();
    apiMocks.requestPasswordReset.mockResolvedValueOnce({
      message: "Password reset request received.",
    });
    renderApp(<ForgotPasswordPage />, "/forgot-password");
    await user.type(
      await screen.findByLabelText("Email address"),
      "alex@example.com",
    );
    await user.click(screen.getByRole("button", { name: "Request reset" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "reset instructions will be sent shortly",
    );
    expect(apiMocks.requestPasswordReset.mock.calls[0]?.[0]).toBe(
      "alex@example.com",
    );
  });

  it("handles an expired password-reset token from the backend", async () => {
    const user = userEvent.setup();
    apiMocks.resetPassword.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 400,
        data: {
          error: {
            code: "INVALID_OR_EXPIRED_TOKEN",
            message: "Token is invalid, expired, or already used",
          },
        },
      },
    });
    renderApp(
      <ResetPasswordPage />,
      "/reset-password?token=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    );
    await user.type(
      await screen.findByLabelText("New password"),
      "new-secure-password",
    );
    await user.type(
      screen.getByLabelText("Confirm new password"),
      "new-secure-password",
    );
    await user.click(screen.getByRole("button", { name: "Reset password" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Token is invalid, expired, or already used",
    );
    expect(apiMocks.resetPassword.mock.calls[0]?.[0]).toBe(
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    );
  });

  it("shows reset success and requires the user to sign in again", async () => {
    const user = userEvent.setup();
    apiMocks.resetPassword.mockResolvedValueOnce({
      message: "Password reset successfully",
    });
    apiMocks.restoreSession.mockResolvedValueOnce(null);
    renderApp(
      <Routes>
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/login" element={<p>Sign in with your new password</p>} />
      </Routes>,
      "/reset-password?token=cccccccccccccccccccccccccccccccc",
    );
    await user.type(
      await screen.findByLabelText("New password"),
      "new-secure-password",
    );
    await user.type(
      screen.getByLabelText("Confirm new password"),
      "new-secure-password",
    );
    await user.click(screen.getByRole("button", { name: "Reset password" }));
    await user.click(
      await screen.findByRole("button", { name: "Continue to sign in" }),
    );
    expect(
      await screen.findByText("Sign in with your new password"),
    ).toBeInTheDocument();
  });

  it("submits an email-verification token and displays backend success", async () => {
    const user = userEvent.setup();
    apiMocks.verifyEmail.mockResolvedValueOnce({ message: "Email verified" });
    renderApp(
      <VerifyEmailPage />,
      "/verify-email?token=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    );
    await user.click(
      await screen.findByRole("button", { name: "Verify email" }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Your email is verified",
    );
    expect(apiMocks.verifyEmail.mock.calls[0]?.[0]).toBe(
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    );
  });

  it("shows expired verification token errors from the backend", async () => {
    const user = userEvent.setup();
    apiMocks.verifyEmail.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 400,
        data: {
          error: {
            code: "INVALID_OR_EXPIRED_TOKEN",
            message: "Token is invalid, expired, or already used",
          },
        },
      },
    });
    renderApp(
      <VerifyEmailPage />,
      "/verify-email?token=dddddddddddddddddddddddddddddddd",
    );
    await user.click(
      await screen.findByRole("button", { name: "Verify email" }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Token is invalid, expired, or already used",
    );
  });
});

it("asks for an authenticator or recovery code only after a server MFA challenge", async () => {
  const user = userEvent.setup();
  apiMocks.signIn
    .mockRejectedValueOnce({
      response: {
        status: 403,
        data: {
          error: {
            code: "MFA_REQUIRED",
            message: "Enter your authenticator code",
          },
        },
      },
      isAxiosError: true,
    })
    .mockResolvedValueOnce({ ...buyer, role: "admin" });
  renderApp(
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/account" element={<p>Account destination</p>} />
    </Routes>,
    "/login",
  );
  await user.type(
    await screen.findByLabelText("Email address"),
    "admin@example.test",
  );
  await user.type(screen.getByLabelText("Password"), "fixture-password");
  expect(
    screen.queryByLabelText("Authenticator or recovery code"),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  const code = await screen.findByLabelText("Authenticator or recovery code");
  expect(code).toHaveFocus();
  await user.type(code, "123456");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByText("Account destination")).toBeInTheDocument();
  expect(apiMocks.signIn.mock.lastCall?.[0]).toMatchObject({
    mfaCode: "123456",
  });
});
