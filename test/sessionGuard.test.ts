import { describe, it, expect, vi, beforeEach } from "vitest";
import axios, { AxiosError, type AxiosAdapter } from "axios";

const refreshToken = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({ authenticated: true }));

vi.mock("@/auth/identity", () => ({
  getIdentity: async () => ({ refreshToken }),
}));
vi.mock("@/lib/authStore", () => ({
  authStore: { isAuthenticated: () => state.authenticated },
}));

const { onApiFailure, guardSession } = await import("@/lib/sessionGuard");

/**
 * Phase 14, cookie only: a failed API call (a 401, or no response at all, which is
 * what the gateway's CORS-less 401 looks like to the page) makes the identity
 * provider re-check the session. Nothing else does.
 */
beforeEach(() => {
  refreshToken.mockReset();
  refreshToken.mockResolvedValue(null);
  state.authenticated = true;
});

describe("onApiFailure", () => {
  it("re-checks the session on a 401", async () => {
    await onApiFailure(401);
    expect(refreshToken).toHaveBeenCalledTimes(1);
  });

  it("re-checks the session on a failure with no status", async () => {
    await onApiFailure();
    expect(refreshToken).toHaveBeenCalledTimes(1);
  });

  it("ignores every other status", async () => {
    for (const status of [400, 403, 404, 500, 503]) await onApiFailure(status);
    expect(refreshToken).not.toHaveBeenCalled();
  });

  it("does nothing for a page that is not signed in", async () => {
    state.authenticated = false;
    await onApiFailure(401);
    expect(refreshToken).not.toHaveBeenCalled();
  });

  it("checks once however many calls fail together", async () => {
    await Promise.all([onApiFailure(401), onApiFailure(), onApiFailure(401)]);
    expect(refreshToken).toHaveBeenCalledTimes(1);
  });

  it("never throws, even when the check signs the visitor out", async () => {
    refreshToken.mockRejectedValue(new Error("session ended"));
    await expect(onApiFailure(401)).resolves.toBeUndefined();
  });
});

describe("guardSession", () => {
  const failingWith =
    (error: unknown): AxiosAdapter =>
    async () => {
      throw error;
    };

  it("re-checks on a request that got no response, and still rejects it", async () => {
    const client = guardSession(
      axios.create({
        adapter: failingWith(new AxiosError("Network Error", "ERR_NETWORK")),
      }),
    );
    await expect(client.get("/v1/tools")).rejects.toThrow("Network Error");
    await vi.waitFor(() => expect(refreshToken).toHaveBeenCalledTimes(1));
  });

  it("leaves a cancelled request alone", async () => {
    const client = guardSession(
      axios.create({ adapter: failingWith(new axios.CanceledError()) }),
    );
    await expect(client.get("/v1/tools")).rejects.toBeInstanceOf(
      axios.CanceledError,
    );
    expect(refreshToken).not.toHaveBeenCalled();
  });
});
