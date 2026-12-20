/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "https://chat.example.test/organizations?tab=members" }
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { AuthProvider } from "@/auth/authcontext";
import { useAuth } from "@/auth/useAuth";
import { getIdentityProvider } from "@/auth/authUtils";
import { authStore } from "@/lib/authStore";
import {
  OAuth2ProxyIdentityProvider,
  browser,
  checkSession,
  fetchSession,
  loginUrl,
  signOutUrl,
} from "@/auth/adapters/oauth2proxy";

/**
 * Phase 14, cookie only: the adapter holds no token. It asks /oauth2/userinfo
 * for username, email and roles (`groups`), and GET {VITE_API_URL}/v1/admin/me,
 * with the session cookie, for the display name and org. It never calls
 * /oauth2/auth, whose answer used to carry the token.
 */
const API = "https://api.example.test";
const ORG = "a0000000-0000-4000-8000-000000000002";

const unauthorized = () =>
  new Response("Unauthorized", {
    status: 401,
    headers: { "content-type": "text/plain" },
  });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const userinfo = {
  user: "0b1f6c1e-uuid",
  email: "piuser@example.test",
  preferredUsername: "piuser",
  groups: ["org_admin", "offline_access"],
};

const me = {
  user_id: "piuser",
  sub: "0b1f6c1e-uuid",
  name: "Pi User",
  email: "piuser@example.test",
  org_id: ORG,
};

type Routes = {
  userinfo?: () => Response;
  me?: () => Response;
};

/** fetch answered by path; every call is recorded. */
const stubRoutes = (routes: Routes = {}) => {
  const mock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/oauth2/userinfo")
      return (routes.userinfo ?? (() => json(userinfo)))();
    if (url === `${API}/v1/admin/me`) return (routes.me ?? (() => json(me)))();
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
};

/**
 * A storage of the test's own. Node 25 and later define a global
 * `localStorage` that is undefined unless Node is given a file for it, and it
 * shadows the one jsdom provides. CI runs Node 22, where jsdom's is used.
 */
class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  key = (index: number) => [...this.items.keys()][index] ?? null;
  getItem = (key: string) => this.items.get(key) ?? null;
  setItem = (key: string, value: string) => void this.items.set(key, value);
  removeItem = (key: string) => void this.items.delete(key);
  clear = () => this.items.clear();
}

beforeEach(() => {
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubEnv("VITE_API_URL", API);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("oauth2-proxy URLs", () => {
  it("signs in and comes back to the page the visitor was on", () => {
    expect(loginUrl()).toBe(
      "/oauth2/start?rd=%2Forganizations%3Ftab%3Dmembers",
    );
  });

  it("signs out through the proxy and lands on the public site", () => {
    expect(signOutUrl()).toBe(
      "/oauth2/sign_out?rd=https%3A%2F%2Fwww.example.test%2F",
    );
  });

  it("has no www host to land on when the host has no subdomain", () => {
    expect(
      signOutUrl({
        protocol: "http:",
        hostname: "localhost",
        origin: "http://localhost:8080",
      }),
    ).toBe("/oauth2/sign_out?rd=http%3A%2F%2Flocalhost%3A8080%2F");
  });
});

describe("fetchSession", () => {
  it("asks the proxy on this origin, with the cookie and without the cache", async () => {
    const fetchMock = stubRoutes({ userinfo: unauthorized });
    await fetchSession();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/oauth2/userinfo", {
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
  });

  it("builds the user from userinfo and /me, and never asks for a token", async () => {
    const fetchMock = stubRoutes();
    const session = await fetchSession();
    expect(session).not.toHaveProperty("authTokens");
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain(
      "/oauth2/auth",
    );
    expect(session?.user).toEqual({
      sub: "0b1f6c1e-uuid",
      preferred_username: "piuser",
      email: "piuser@example.test",
      name: "Pi User",
      roles: ["org_admin", "offline_access"],
      org_id: ORG,
      identityProvider: "oauth2-proxy",
    });
  });

  it("calls /me on the API host with the cookie and no Authorization header", async () => {
    const fetchMock = stubRoutes();
    await fetchSession();
    expect(fetchMock).toHaveBeenCalledWith(`${API}/v1/admin/me`, {
      credentials: "include",
      cache: "no-store",
    });
  });

  it("still signs in when /me fails: no name, no org", async () => {
    stubRoutes({ me: () => json({ error: "x" }, 503) });
    const session = await fetchSession();
    expect(session?.user).toMatchObject({
      preferred_username: "piuser",
      roles: ["org_admin", "offline_access"],
      org_id: null,
    });
    expect(session?.user.name).toBeUndefined();
  });

  it("is signed out on a 401, and does not call /me", async () => {
    const fetchMock = stubRoutes({ userinfo: unauthorized });
    expect(await fetchSession()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // A host with no /oauth2 route answers with the SPA's own index.html.
  it("is signed out when userinfo is the static site's HTML", async () => {
    stubRoutes({
      userinfo: () =>
        new Response("<!doctype html><html></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    });
    expect(await fetchSession()).toBeNull();
  });

  it("is signed out when userinfo names nobody", async () => {
    stubRoutes({ userinfo: () => json({ groups: [] }) });
    expect(await fetchSession()).toBeNull();
  });

  it("is signed out when the request fails outright", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      }),
    );
    expect(await fetchSession()).toBeNull();
  });
});

describe("OAuth2ProxyIdentityProvider", () => {
  it("asks once, however many times init is called", async () => {
    const fetchMock = stubRoutes();
    const provider = new OAuth2ProxyIdentityProvider();
    await Promise.all([provider.init(), provider.init()]);
    const identity = await provider.getIdentity();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(identity.loading).toBe(false);
    expect(identity.user?.name).toBe("Pi User");
  });

  it("is signed out, and goes nowhere by itself, without a session", async () => {
    const go = vi.spyOn(browser, "go").mockImplementation(() => {});
    stubRoutes({ userinfo: unauthorized });
    const provider = new OAuth2ProxyIdentityProvider();
    await provider.init();
    const identity = await provider.getIdentity();
    expect(identity.user).toBeNull();
    expect(identity.authTokens).toBeNull();
    expect(identity.loading).toBe(false);
    expect(go).not.toHaveBeenCalled();
  });

  it("starts the sign-in at the proxy", async () => {
    const go = vi.spyOn(browser, "go").mockImplementation(() => {});
    stubRoutes({ userinfo: unauthorized });
    const provider = new OAuth2ProxyIdentityProvider();
    await provider.init();
    await (await provider.getIdentity()).login();
    expect(go).toHaveBeenCalledWith(
      "/oauth2/start?rd=%2Forganizations%3Ftab%3Dmembers",
    );
  });

  it("signs out at the proxy and forgets the user", async () => {
    const go = vi.spyOn(browser, "go").mockImplementation(() => {});
    stubRoutes();
    const provider = new OAuth2ProxyIdentityProvider();
    await provider.init();
    (await provider.getIdentity()).logoutUser();
    expect(go).toHaveBeenCalledWith(
      "/oauth2/sign_out?rd=https%3A%2F%2Fwww.example.test%2F",
    );
    expect((await provider.getIdentity()).user).toBeNull();
  });

  it("never holds a token", async () => {
    stubRoutes();
    const provider = new OAuth2ProxyIdentityProvider();
    await provider.init();
    const identity = await provider.getIdentity();
    expect(identity.user?.name).toBe("Pi User");
    expect(identity.authTokens).toBeNull();
  });

  it("on a 401, stays put while the session is alive", async () => {
    const go = vi.spyOn(browser, "go").mockImplementation(() => {});
    stubRoutes();
    const provider = new OAuth2ProxyIdentityProvider();
    await provider.init();
    const identity = await provider.getIdentity();
    expect(await identity.refreshToken?.()).toBeNull();
    expect(go).not.toHaveBeenCalled();
  });

  it("on a 401, sends the visitor to the login when the session is gone", async () => {
    const go = vi.spyOn(browser, "go").mockImplementation(() => {});
    const answers = [json(userinfo), unauthorized()];
    stubRoutes({ userinfo: () => answers.shift() ?? unauthorized() });
    const provider = new OAuth2ProxyIdentityProvider();
    await provider.init();
    const identity = await provider.getIdentity();
    await expect(identity.refreshToken?.()).rejects.toThrow(/session ended/);
    expect(go).toHaveBeenCalledWith(
      "/oauth2/start?rd=%2Forganizations%3Ftab%3Dmembers",
    );
  });

  it("on a failure, stays put when the session check itself fails (offline)", async () => {
    const go = vi.spyOn(browser, "go").mockImplementation(() => {});
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls += 1;
        if (calls > 2) throw new TypeError("network down");
        if (url === "/oauth2/userinfo") return json(userinfo);
        return json(me);
      }),
    );
    const provider = new OAuth2ProxyIdentityProvider();
    await provider.init();
    const identity = await provider.getIdentity();
    expect(await identity.refreshToken?.()).toBeNull();
    expect(go).not.toHaveBeenCalled();
  });
});

describe("checkSession", () => {
  it("is ended only on a 401 from the proxy", async () => {
    stubRoutes({ userinfo: unauthorized });
    expect(await checkSession()).toBe("ended");
  });

  it("is active on a JSON userinfo", async () => {
    stubRoutes();
    expect(await checkSession()).toBe("active");
  });

  it("is unknown on any other answer or a network failure", async () => {
    stubRoutes({ userinfo: () => json({ error: "x" }, 503) });
    expect(await checkSession()).toBe("unknown");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      }),
    );
    expect(await checkSession()).toBe("unknown");
  });
});

describe("the app on the oauth2-proxy provider", () => {
  const Probe = () => {
    const { user, authTokens } = useAuth();
    return (
      <p>
        {user?.name} / {authTokens === null ? "no token" : "a token"}
      </p>
    );
  };

  it("is a provider name the UI accepts", () => {
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "oauth2-proxy");
    expect(getIdentityProvider()).toBe("oauth2-proxy");
  });

  it("gives the app the name, signed in with no token anywhere", async () => {
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "oauth2-proxy");
    // What a build before Phase 7 left behind.
    localStorage.setItem("authTokens", JSON.stringify({ access: "old" }));
    stubRoutes();

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );

    expect(await screen.findByText("Pi User / no token")).toBeInTheDocument();
    expect(localStorage.getItem("authTokens")).toBeNull();
    expect(authStore.isAuthenticated()).toBe(true);
    expect(authStore.getToken()).toBeUndefined();
  });
});
