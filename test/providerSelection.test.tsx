/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { BrowserRouter as Router } from "react-router-dom";
import { AuthProvider } from "@/auth/authcontext";
import { getIdentityProvider } from "@/auth/authUtils";
import { cleanupIdentity, initializeIdentity } from "@/auth/identity";
import Login from "@/pages/Login";

afterEach(() => {
  vi.unstubAllEnvs();
  cleanupIdentity();
});

describe("identity provider selection", () => {
  it.each(["oauth2-proxy", "stub"])("accepts %s", (name) => {
    vi.stubEnv("VITE_IDENTITY_PROVIDER", name);
    expect(getIdentityProvider()).toBe(name);
  });

  // Phase 8 removed the Keycloak adapter. Before that, any name the code did
  // not know silently ran the stub, which gives the page a development user
  // holding every role. Now only "stub" itself selects the stub.
  it.each(["keycloak", "", "oauth2proxy"])(
    "refuses %j instead of falling back to the stub",
    (name) => {
      vi.stubEnv("VITE_IDENTITY_PROVIDER", name);
      expect(getIdentityProvider()).toBeNull();
    },
  );

  it("starts no adapter when the provider is not one it knows", async () => {
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "keycloak");
    await expect(initializeIdentity()).rejects.toThrow(
      /VITE_IDENTITY_PROVIDER is missing or not one of/,
    );
  });

  it("says so on the login page", async () => {
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "keycloak");
    render(
      <Router>
        <AuthProvider>
          <Login />
        </AuthProvider>
      </Router>,
    );
    expect(
      await screen.findByText("Sign-in is not configured"),
    ).toBeInTheDocument();
  });
});
