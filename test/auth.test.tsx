import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import type { AxiosAdapter, InternalAxiosRequestConfig } from "axios";

/**
 * The identity plumbing every monochrome UI shares: env lookup and JWT helpers,
 * adapter selection, the stub adapter (an .env token or the mock user), the auth
 * store, the AuthProvider's login / logout / refresh, ProtectedRoute and the
 * Bearer interceptor. Each test loads a fresh module graph: the selected adapter
 * and the store are module state.
 */

type WithEnv = { ENV?: Record<string, string> };
const win = window as unknown as WithEnv & { __AUTH_STORE__?: unknown };

const b64url = (o: object) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o))))
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
const jwt = (claims: object) =>
  `${b64url({ alg: "none" })}.${b64url(claims)}.sig`;

async function fresh() {
  vi.resetModules();
  return {
    utils: await import("@/auth/authUtils"),
    identity: await import("@/auth/identity"),
    store: (await import("@/lib/authStore")).authStore,
  };
}

beforeEach(() => {
  delete win.ENV;
  delete win.__AUTH_STORE__;
  vi.stubEnv("VITE_ACCESS_TOKEN", "");
  vi.stubEnv("VITE_REFRESH_TOKEN", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  delete win.ENV;
});

describe("authUtils", () => {
  it("prefers window.ENV over the build-time env", async () => {
    const { utils } = await fresh();
    vi.stubEnv("VITE_X", "build");
    expect(utils.getEnvVar("VITE_X")).toBe("build");
    win.ENV = { VITE_X: "runtime" };
    expect(utils.getEnvVar("VITE_X")).toBe("runtime");
    win.ENV = { VITE_LONG: "x".repeat(60) };
    expect(utils.getEnvVar("VITE_LONG")).toHaveLength(60);
    expect(utils.getEnvVar("VITE_MISSING")).toBe("");
  });

  it.each([
    ["", false],
    [null, false],
    ["a.b", false],
    ["a..c", false],
    ["a.b.c", true],
  ])("isValidJWT(%o) is %s", async (token, valid) => {
    const { utils } = await fresh();
    expect(utils.isValidJWT(token as unknown as string)).toBe(valid);
  });

  it("selects only a named provider", async () => {
    const { utils } = await fresh();
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "OAuth2-Proxy");
    expect(utils.getIdentityProvider()).toBe("oauth2-proxy");
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "keycloak");
    expect(utils.getIdentityProvider()).toBeNull();
  });

  it("decodes a base64url JWT payload, and refuses a non-JWT", async () => {
    const { utils } = await fresh();
    expect(utils.decodeJwtPayload(jwt({ sub: "é?>", n: 1 }))).toEqual({
      sub: "é?>",
      n: 1,
    });
    expect(() => utils.decodeJwtPayload("nodots")).toThrow("not a JWT");
  });

  it("reads roles and org from claims, ignoring malformed ones", async () => {
    const { utils } = await fresh();
    expect(
      utils.identityFromClaims({
        realm_access: { roles: ["a", 1, "b"] },
        org_id: "o",
      }),
    ).toEqual({ roles: ["a", "b"], org_id: "o" });
    expect(utils.identityFromClaims({ org_id: 3 })).toEqual({
      roles: [],
      org_id: null,
    });
  });
});

describe("identity", () => {
  it("refuses a missing provider", async () => {
    const { identity } = await fresh();
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "");
    await expect(identity.initializeIdentity()).rejects.toThrow(
      /VITE_IDENTITY_PROVIDER/,
    );
  });

  it("returns null before initialization", async () => {
    const { identity } = await fresh();
    expect(await identity.getIdentity()).toBeNull();
  });

  it("surfaces an adapter that fails to initialize or to answer", async () => {
    const { identity } = await fresh();
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "auth0");
    await identity.initializeIdentity();
    await expect(identity.getIdentity()).rejects.toThrow(/not yet implemented/);
    identity.cleanupIdentity();
    expect(await identity.getIdentity()).toBeNull();

    vi.stubEnv("VITE_IDENTITY_PROVIDER", "okta");
    await identity.initializeIdentity();
    await expect(identity.getIdentity()).rejects.toThrow(/not yet implemented/);
  });

  it("reports an adapter init failure", async () => {
    vi.resetModules();
    vi.doMock("@/auth/adapters/stub", () => ({
      StubAdapter: {
        init: async () => {
          throw new Error("boom");
        },
        getIdentity: async () => null,
        cleanup: () => {
          throw new Error("cleanup boom");
        },
      },
    }));
    const identity = await import("@/auth/identity");
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "stub");
    await expect(identity.initializeIdentity()).rejects.toThrow("boom");
    // A failing cleanup is logged, never thrown.
    expect(() => identity.cleanupIdentity()).not.toThrow();
    vi.doUnmock("@/auth/adapters/stub");
  });
});

describe("stub adapter", () => {
  beforeEach(() => vi.stubEnv("VITE_IDENTITY_PROVIDER", "stub"));

  it("uses a valid JWT from .env as the signed-in user", async () => {
    const access = jwt({
      sub: "u1",
      email: "u1@example.test",
      realm_access: { roles: ["org_admin"] },
      org_id: "org-9",
    });
    vi.stubEnv("VITE_ACCESS_TOKEN", access);
    vi.stubEnv("VITE_REFRESH_TOKEN", "r");
    const { identity, store } = await fresh();
    await identity.initializeIdentity();
    const id = await identity.getIdentity();

    expect(id?.user).toMatchObject({
      sub: "u1",
      roles: ["org_admin"],
      org_id: "org-9",
      identityProvider: "stub",
    });
    expect(id?.authTokens).toEqual({ access, refresh: "r" });
    expect(store.getToken()).toBe(access);
    expect(await id?.refreshToken?.()).toEqual({ access, refresh: "r" });
  });

  it.each([
    ["the placeholder", "your-access-token-here"],
    ["a malformed token", "not-a-jwt"],
    ["an undecodable JWT", "a.%%%.c"],
  ])("falls back to the mock user on %s", async (_c, token) => {
    vi.stubEnv("VITE_ACCESS_TOKEN", token);
    const { identity } = await fresh();
    await identity.initializeIdentity();
    const id = await identity.getIdentity();
    expect(id?.loading).toBe(false);
    expect(id?.user?.sub).toBeTruthy();
    expect(id?.authTokens?.access).toBeTruthy();
  });

  it("signs out through the store, and login is a no-op", async () => {
    const { identity, store } = await fresh();
    await identity.initializeIdentity();
    const id = await identity.getIdentity();
    await store.initOauth(id!.user, id!.authTokens);
    expect(store.isAuthenticated()).toBe(true);

    await id!.login();
    id!.logoutUser();
    expect(store.isAuthenticated()).toBe(false);
    expect(store.getUser()).toBeNull();
  });
});

describe("authStore", () => {
  it("notifies subscribers until they unsubscribe", async () => {
    const { store } = await fresh();
    const listener = vi.fn();
    const off = store.subscribe(listener);
    await store.initOauth({ sub: "u" }, null, false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getState()).toMatchObject({ authenticated: true });
    off();
    off();
    await store.clearUserData();
    expect(listener).toHaveBeenCalledTimes(1);
    store.testAction();
  });

  it("removes the token an older build left in localStorage", async () => {
    const { store } = await fresh();
    localStorage.setItem("authTokens", "old");
    await store.initOauth(null, null);
    expect(localStorage.getItem("authTokens")).toBeNull();
    expect(store.isAuthenticated()).toBe(false);
  });

  it("logs out and refreshes through the identity provider", async () => {
    const { identity, store } = await fresh();
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "stub");
    await identity.initializeIdentity();
    const tokens = await store.refreshUserToken();
    expect(tokens?.access).toBeTruthy();
    expect(store.getToken()).toBe(tokens?.access);

    await store.logout();
    expect(store.getToken()).toBeUndefined();
  });

  it("keeps the current tokens without an identity, and rethrows a failed refresh", async () => {
    const { identity, store } = await fresh();
    await store.initOauth({ sub: "u" }, { access: "a", refresh: "r" }, false);
    expect(await store.refreshUserToken()).toEqual({
      access: "a",
      refresh: "r",
    });
    await store.logout(); // no identity: still clears
    expect(store.isAuthenticated()).toBe(false);

    vi.stubEnv("VITE_IDENTITY_PROVIDER", "auth0");
    await identity.initializeIdentity();
    await expect(store.refreshUserToken()).rejects.toThrow();
    await expect(store.logout()).resolves.toBeUndefined();
  });
});

describe("AuthProvider", () => {
  async function mount(children: React.ReactNode) {
    vi.resetModules();
    const { AuthProvider } = await import("@/auth/authcontext");
    return render(<AuthProvider>{children}</AuthProvider>);
  }

  it("exposes login, refresh and logout to its children", async () => {
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "stub");
    vi.resetModules();
    const { AuthProvider } = await import("@/auth/authcontext");
    const { useAuth } = await import("@/auth/useAuth");
    const seen: { api?: ReturnType<typeof useAuth> } = {};
    const Probe = () => {
      seen.api = useAuth();
      return <p>user:{String(seen.api.user?.sub ?? "none")}</p>;
    };
    const view = render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    // The mock user's sub differs between UIs ("stub-user", "mock-user").
    expect(await screen.findByText(/user:\w+-user/)).toBeInTheDocument();

    await act(async () => {
      await seen.api!.login();
      expect((await seen.api!.refreshToken!())?.access).toBeTruthy();
    });
    expect(win.__AUTH_STORE__).toBeDefined();

    await act(async () => {
      seen.api!.logoutUser();
    });
    await waitFor(() => expect(screen.getByText("user:none")).toBeVisible());
    expect(win.__AUTH_STORE__).toBeUndefined();
    view.unmount();
  });

  it("renders its children after a failed initialization", async () => {
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "");
    await mount(<p>child</p>);
    expect(await screen.findByText("child")).toBeInTheDocument();
  });

  it("renders its children when the provider returns no identity", async () => {
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "stub");
    vi.doMock("@/auth/adapters/stub", () => ({
      StubAdapter: { init: async () => {}, getIdentity: async () => null },
    }));
    await mount(<p>child</p>);
    expect(await screen.findByText("child")).toBeInTheDocument();
    vi.doUnmock("@/auth/adapters/stub");
  });

  it("useAuth refuses to run outside the provider", async () => {
    vi.resetModules();
    const { useAuth } = await import("@/auth/useAuth");
    const Probe = () => {
      useAuth();
      return null;
    };
    // React reports the render error through console and window "error".
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const quiet = (e: ErrorEvent) => e.preventDefault();
    window.addEventListener("error", quiet);
    expect(() => render(<Probe />)).toThrow(/within an AuthProvider/);
    window.removeEventListener("error", quiet);
    spy.mockRestore();
  });
});

describe("ProtectedRoute", () => {
  async function route(ctx: object) {
    vi.resetModules();
    const { AuthContext } = await import("@/auth/useAuth");
    const { ProtectedRoute } = await import(
      "@/components/auth/ProtectedRoute"
    );
    return render(
      <AuthContext.Provider value={ctx as never}>
        <MemoryRouter initialEntries={["/secret"]}>
          <Routes>
            <Route
              path="/secret"
              element={
                <ProtectedRoute>
                  <p>secret</p>
                </ProtectedRoute>
              }
            />
            <Route path="/login" element={<p>login page</p>} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );
  }

  it("shows a spinner while loading", async () => {
    await route({ user: null, loading: true });
    expect(screen.getByText(/Initializing authentication/)).toBeVisible();
  });

  it("lets a signed-in user through", async () => {
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "oauth2-proxy");
    await route({ user: { sub: "u" }, loading: false });
    expect(screen.getByText("secret")).toBeVisible();
  });

  it("lets any stub user through", async () => {
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "stub");
    await route({ user: {}, loading: false });
    expect(screen.getByText("secret")).toBeVisible();
  });

  it("sends everyone else to the login page", async () => {
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "oauth2-proxy");
    await route({ user: {}, loading: false });
    expect(screen.getByText("login page")).toBeVisible();
  });
});

describe("token interceptor", () => {
  it("adds a Bearer header only for a signed-in store with a token", async () => {
    vi.resetModules();
    const api = await import("@/lib/api");
    const setup = (await import("@/lib/tokenInterceptors")).default;
    const client = api.default;
    const sent: InternalAxiosRequestConfig[] = [];
    const adapter: AxiosAdapter = async (config) => {
      sent.push(config);
      return { data: {}, status: 200, statusText: "OK", headers: {}, config };
    };
    client.defaults.adapter = adapter;

    setup({ authenticated: true, authTokens: { access: "tok" } });
    await client.get("/a");
    expect(sent[0].headers.Authorization).toBe("Bearer tok");

    win.__AUTH_STORE__ = { authenticated: false, authTokens: null };
    await client.get("/b");
    expect(sent[1].headers.Authorization).toBeUndefined();
  });
});
