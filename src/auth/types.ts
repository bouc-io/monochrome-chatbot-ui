export type AuthTokens = { access: string; refresh: string } | null;

export type User = {
  sub?: string;
  preferred_username?: string;
  email?: string;
  name?: string;
  /** Realm roles: oauth2-proxy's userinfo `groups` (Phase 13). */
  roles?: string[];
  /** From GET /v1/admin/me; null when unknown. */
  org_id?: string | null;
  identityProvider?: string;
  [key: string]: unknown;
} | null;

export type AuthContextType = {
  user: User;
  authTokens: AuthTokens;
  loading: boolean;
  setAuthTokens: React.Dispatch<React.SetStateAction<AuthTokens>>;
  setUser: React.Dispatch<React.SetStateAction<User>>;
  login: () => Promise<void>;
  logoutUser: () => void;
  refreshToken?: () => Promise<AuthTokens>;
};

export type IdentityProvider = "oauth2-proxy" | "auth0" | "okta" | "stub";
