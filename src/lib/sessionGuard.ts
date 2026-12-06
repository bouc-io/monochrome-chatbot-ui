import { getIdentity } from "@/auth/identity";
import { authStore } from "@/lib/authStore";
import logger from "@/lib/logger";

const log = logger.child("SessionGuard");

/**
 * Notices a session that ended while the page is open (Phase 14, cookie only).
 *
 * A call to api.<domain> refused because the session ended does not always come
 * back as a readable 401: the 401 that the gateway's ext-authz check returns
 * carries no CORS headers, so the browser reports it as a failure with NO status
 * (a network error). Both cases come here. The identity provider then re-checks
 * the session on this page's own origin (oauth2-proxy adapter: /oauth2/userinfo,
 * no CORS involved) and sends the visitor to the login only if that answers 401.
 * A network failure there changes nothing, so being offline never redirects.
 *
 * Only for a page that believed it was signed in, and one check at a time however
 * many calls fail together.
 */
let pending: Promise<void> | null = null;

export const onApiFailure = (status?: number): Promise<void> => {
  if (status !== undefined && status !== 401) return Promise.resolve();
  if (!authStore.isAuthenticated()) return Promise.resolve();
  if (!pending) {
    pending = (async () => {
      try {
        const identity = await getIdentity();
        await identity?.refreshToken?.();
      } catch (error) {
        log.info("Session check after a failed API call:", {
          message: error instanceof Error ? error.message : String(error),
        });
      } finally {
        pending = null;
      }
    })();
  }
  return pending;
};

/** What an axios error carries that matters here. */
type FailedCall = { code?: string; response?: { status?: number } };

/**
 * The part of an axios instance this needs. Typed structurally on purpose: axios's
 * own type exports do not resolve under this tsconfig (see orgScopedToast.ts).
 */
type Interceptable = {
  interceptors: {
    response: {
      use: (
        onFulfilled: undefined,
        onRejected: (error: FailedCall) => Promise<never>,
      ) => unknown;
    };
  };
};

/** Runs onApiFailure on every failed call of this axios instance. */
export const guardSession = <T extends Interceptable>(instance: T): T => {
  instance.interceptors.response.use(undefined, (error: FailedCall) => {
    // A request the page cancelled itself (axios.CanceledError) is no signal.
    if (error?.code !== "ERR_CANCELED") {
      void onApiFailure(error?.response?.status);
    }
    return Promise.reject(error);
  });
  return instance;
};
