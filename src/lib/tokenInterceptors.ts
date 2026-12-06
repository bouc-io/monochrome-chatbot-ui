import axiosInstance from "./api";

/**
 * Attaches `Authorization: Bearer` only when the identity provider holds a token.
 * Since Phase 14 (cookie-only BFF) that is the stub adapter alone, in local
 * development (its .env token). In the cluster the page holds no token: the
 * session cookie is the credential, and a failed call (401, or the gateway's
 * CORS-less 401) is handled by lib/sessionGuard.ts on every axios instance, so
 * there is no refresh-and-retry here any more. Nothing about a token is logged.
 */
type StoreView = {
  authenticated?: boolean;
  authTokens?: { access?: string } | null;
};

const bearerFrom = (store: StoreView) => (config) => {
  const current = window.__AUTH_STORE__ || store;
  const token = current?.authenticated ? current.authTokens?.access : undefined;
  if (token) {
    config.headers["Authorization"] = `Bearer ${token}`;
  }
  return config;
};

const setup = (store: StoreView) => {
  axiosInstance.interceptors.request.use(bearerFrom(store));
};

export default setup;
