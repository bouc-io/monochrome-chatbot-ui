import { IdentityProvider } from "./types";
import logger from "@/lib/logger";

const log = logger.child("AuthUtils");

export const getEnvVar = (key: string): string => {
  const value = window.ENV?.[key] || import.meta.env[key] || "";

  log.info("Environment variable check:", {
    key,
    hasWindowEnv: !!window.ENV?.[key],
    hasImportMetaEnv: !!import.meta.env[key],
    valueLength: value?.length,
    valuePreview: value
      ? value.length > 50
        ? value.substring(0, 50) + "..."
        : value
      : "not set",
    source: window.ENV?.[key]
      ? "window.ENV"
      : import.meta.env[key]
        ? "import.meta.env"
        : "default",
  });

  return value;
};

export const isValidJWT = (token: string): boolean => {
  log.info("JWT validation check:", {
    hasToken: !!token,
    tokenType: typeof token,
    tokenLength: token?.length,
  });

  if (!token || typeof token !== "string") {
    log.info("Token validation failed: token is empty or not a string");
    return false;
  }

  const parts = token.split(".");
  const isValid = parts.length === 3 && parts.every((part) => part.length > 0);

  log.info("JWT structure analysis:", {
    partsCount: parts.length,
    expectedParts: 3,
    hasValidParts: parts.every((part) => part.length > 0),
    partLengths: parts.map((part) => part.length),
    isValid,
  });

  if (!isValid) {
    log.info(
      "Token validation failed: JWT structure is invalid (should have 3 non-empty parts)",
    );
  } else {
    log.info("Token validation passed: JWT structure is valid");
  }

  return isValid;
};

export const getIdentityProvider = (): IdentityProvider | null => {
  const provider = getEnvVar("VITE_IDENTITY_PROVIDER").toLowerCase();
  const validProviders = ["oauth2-proxy", "auth0", "okta", "stub"];

  log.info("Identity provider selection:", {
    configuredProvider: provider,
    validProviders,
    isValid: validProviders.includes(provider),
  });

  if (validProviders.includes(provider)) {
    log.info(`Using configured identity provider: ${provider}`);
    return provider as IdentityProvider;
  }

  // No silent fallback. The stub adapter hands the page a development user
  // holding every role, so it is used only when asked for by name. A missing
  // or unknown value ("keycloak" included, removed in Phase 8) stops the UI
  // at its login page with a configuration error instead.
  log.error("Invalid or missing VITE_IDENTITY_PROVIDER", {
    configured: provider,
    validProviders,
  });
  return null;
};

/**
 * The payload of a JWT, decoded WITHOUT verification. Development only: the stub
 * adapter uses it to read a token a developer put in .env. Nothing on the
 * oauth2-proxy path decodes a token any more (Phase 13), which is why the
 * jwt-decode dependency is gone.
 */
export const decodeJwtPayload = (token: string): Record<string, unknown> => {
  const part = token.split(".")[1];
  if (!part) throw new Error("not a JWT");
  const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
};

/** Roles and org in the shape the oauth2-proxy adapter gives the app. */
export const identityFromClaims = (
  claims: Record<string, unknown>,
): { roles: string[]; org_id: string | null } => {
  const realmAccess = claims.realm_access as { roles?: unknown } | undefined;
  return {
    roles: Array.isArray(realmAccess?.roles)
      ? realmAccess.roles.filter((r): r is string => typeof r === "string")
      : [],
    org_id: typeof claims.org_id === "string" ? claims.org_id : null,
  };
};
