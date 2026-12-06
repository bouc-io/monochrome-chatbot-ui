import { getEnvVar } from "../authUtils";
import { AuthTokens, User } from "../types";
import { Identity, IdentityProvider } from "./types";
import logger from "@/lib/logger";

const log = logger.child("OAuth2ProxyAdapter");

/**
 * Identity through oauth2-proxy, cookie only (Phase 14).
 *
 * The page holds NO token, at all. The browser keeps one HttpOnly session cookie
 * (`__secure-boucio`, domain-wide, SameSite=Lax); oauth2-proxy keeps the tokens in
 * its session store. Every API call goes to api.<domain> with that cookie
 * (`credentials: "include"` / `withCredentials`) and no Authorization header. The
 * gateway asks oauth2-proxy (Istio ext-authz), which answers with the session's
 * access token, and Istio puts it on the request as `Authorization: Bearer`, so
 * the backends verify a token exactly as before. This is the full Backend For
 * Frontend of RFC 10017 section 6.1.
 *
 * Who the visitor is (Phase 13, step 13.2):
 *   - `/oauth2/userinfo` (same origin): username, email, and the realm roles as
 *     `groups`, which oauth2-proxy lists without any prefix;
 *   - `GET {VITE_API_URL}/v1/admin/me` with the cookie: the display name and
 *     `org_id`, which userinfo does not carry. Best effort: if it fails, the page
 *     still works, the name falls back to the username, and `org_id` is null.
 *
 * There is nothing to refresh from the page: oauth2-proxy renews its own session
 * (cookie_refresh). When the session has ended, the only way back is a new
 * sign-in, so `refreshToken` checks the session (`checkSession`) and, if it is
 * gone, sends the visitor to the login. It is called after a failed API call
 * (lib/sessionGuard.ts), which is how a session that ends while the page is open
 * is noticed.
 *
 * It needs the `/oauth2` route on this host to reach oauth2-proxy. Without that
 * route a static host answers `/oauth2/userinfo` with its own index.html and a
 * 200, which is not JSON and therefore reads as signed out.
 */
const USERINFO_PATH = "/oauth2/userinfo";
const ME_PATH = "/v1/admin/me";

type UserInfo = {
  user?: string;
  email?: string;
  preferredUsername?: string;
  groups?: string[];
};

type Me = {
  user_id?: string;
  sub?: string | null;
  name?: string | null;
  email?: string | null;
  org_id?: string | null;
};

type Session = { user: NonNullable<User> };

/** Leaving the SPA. A property, so tests can replace it: jsdom cannot navigate. */
export const browser = {
  go: (url: string): void => window.location.assign(url),
};

type Here = Pick<Location, "pathname" | "search">;
type Host = Pick<Location, "protocol" | "hostname" | "origin">;

/** Sign in, then come back to the page the visitor was on. */
export const loginUrl = (here: Here = window.location): string =>
  `/oauth2/start?rd=${encodeURIComponent(`${here.pathname}${here.search}`)}`;

/**
 * Sign out, then land on the public site (www.<domain>). Landing back on this
 * host would be answered by the edge with the Keycloak login page.
 */
export const signOutUrl = (host: Host = window.location): string => {
  const labels = host.hostname.split(".");
  const landing =
    labels.length > 2
      ? `${host.protocol}//www.${labels.slice(1).join(".")}/`
      : `${host.origin}/`;
  return `/oauth2/sign_out?rd=${encodeURIComponent(landing)}`;
};

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** userinfo, or null when it is not a JSON answer from oauth2-proxy. */
const fetchUserInfo = async (): Promise<UserInfo | null> => {
  const response = await fetch(USERINFO_PATH, {
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" },
  });
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.ok || !contentType.includes("application/json")) {
    log.info("oauth2-proxy: no session", {
      status: response.status,
      contentType,
    });
    return null;
  }
  return (await response.json()) as UserInfo;
};

/** The name and org from the session's token, via admin-api. Best effort. */
const fetchMe = async (): Promise<Me | null> => {
  try {
    const response = await fetch(`${getEnvVar("VITE_API_URL")}${ME_PATH}`, {
      credentials: "include",
      cache: "no-store",
    });
    if (!response.ok) {
      log.warn("admin-api /me unavailable, name and org left empty", {
        status: response.status,
      });
      return null;
    }
    return (await response.json()) as Me;
  } catch (error) {
    log.warn("admin-api /me failed, name and org left empty", {
      message: describeError(error),
    });
    return null;
  }
};

export type SessionState = "active" | "ended" | "unknown";

/**
 * Is the proxy session still there? Asked on this origin, so no CORS is involved.
 * "ended" ONLY on a clear 401 from oauth2-proxy: a network failure, or any other
 * answer, is "unknown", so that being offline never sends anyone to the login.
 */
export const checkSession = async (): Promise<SessionState> => {
  try {
    const response = await fetch(USERINFO_PATH, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (response.status === 401) return "ended";
    const contentType = response.headers.get("content-type") ?? "";
    if (response.ok && contentType.includes("application/json")) {
      return "active";
    }
    return "unknown";
  } catch (error) {
    log.warn("oauth2-proxy: session check failed", {
      message: describeError(error),
    });
    return "unknown";
  }
};

/** userinfo on this origin, then /me. Anything incomplete is "signed out". */
export const fetchSession = async (): Promise<Session | null> => {
  try {
    const info = await fetchUserInfo();
    if (!info) return null;
    const username = info.preferredUsername ?? info.user;
    if (!username) {
      log.warn("oauth2-proxy: userinfo names nobody");
      return null;
    }
    const me = await fetchMe();
    return {
      user: {
        sub: me?.sub ?? undefined,
        preferred_username: username,
        email: info.email ?? me?.email ?? undefined,
        name: me?.name ?? undefined,
        roles: Array.isArray(info.groups) ? info.groups : [],
        org_id: me?.org_id ?? null,
        identityProvider: "oauth2-proxy",
      },
    };
  } catch (error) {
    log.error("oauth2-proxy: session lookup failed", {
      message: describeError(error),
    });
    return null;
  }
};

export class OAuth2ProxyIdentityProvider implements IdentityProvider {
  private user: User = null;
  private loading: boolean = true;
  private initialization: Promise<void> | null = null;

  init(): Promise<void> {
    if (!this.initialization) {
      this.initialization = this.load().finally(() => {
        this.loading = false;
      });
    }
    return this.initialization;
  }

  private async load(): Promise<void> {
    const session = await fetchSession();
    this.user = session?.user ?? null;
  }

  async getIdentity(): Promise<Identity> {
    return {
      user: this.user,
      // Never a token in the page: the session cookie is the credential.
      authTokens: null,
      loading: this.loading,
      login: async () => {
        browser.go(loginUrl());
      },
      logoutUser: () => {
        this.user = null;
        // oauth2-proxy ends its own session AND the Keycloak one
        // (backend_logout_url).
        browser.go(signOutUrl());
      },
      // Called after a failed API call. oauth2-proxy renews its session by
      // itself, so a failure means either the session has ended (sign in again)
      // or the call was refused for another reason (nothing to do here).
      refreshToken: async (): Promise<AuthTokens> => {
        if ((await checkSession()) === "ended") {
          this.user = null;
          browser.go(loginUrl());
          throw new Error("oauth2-proxy session ended, sign in again");
        }
        return null;
      },
    };
  }

  cleanup(): void {
    this.initialization = null;
  }
}

export const OAuth2ProxyAdapter = new OAuth2ProxyIdentityProvider();
