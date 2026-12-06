import { useAuth } from "@/auth/authcontext";
import { Button } from "@/components/ui/button";
import { useLocation, useNavigate } from "react-router-dom";
import { useEffect } from "react";
import { getIdentityProvider } from "@/auth/authUtils";
import logger from "@/lib/logger";

const log = logger.child("Login");

const Login = () => {
  const { login, user, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = location.state?.from?.pathname || "/";
  const identityProvider = getIdentityProvider();

  // Auto-redirect after successful authentication
  useEffect(() => {
    if (!loading && user) {
      log.info("User authenticated, redirecting to:", from);
      navigate(from, { replace: true });
    }
  }, [user, loading, navigate, from]);

  // Don't show login form if using stub provider
  if (identityProvider === null) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-center">
          <h2 className="text-xl font-semibold">Sign-in is not configured</h2>
          <p className="text-gray-600">
            VITE_IDENTITY_PROVIDER is missing or not a supported provider.
          </p>
        </div>
      </div>
    );
  }

  if (identityProvider === "stub") {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-center">
          <h2 className="text-xl font-semibold">Development Mode</h2>
          <p className="text-gray-600">Using stub authentication</p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
          <p className="mt-2 text-sm text-gray-600">Loading...</p>
        </div>
      </div>
    );
  }

  const handleLogin = async () => {
    log.info("Starting login process...");
    await login();
  };

  const handleGoogleLogin = async () => {
    log.info("Google login clicked (not implemented yet)");
    // TODO: Implement Google authentication
  };

  return (
    <div className="flex min-h-screen items-center justify-center">
      <div className="w-full max-w-md space-y-8 rounded-lg bg-white p-6 shadow-lg">
        <div className="text-center">
          <h2 className="mt-6 text-3xl font-bold tracking-tight text-gray-900">
            Sign in to your account
          </h2>
        </div>
        <div className="mt-8 space-y-4">
          <Button onClick={handleLogin} className="w-full">
            Sign in with email or username
          </Button>
          <Button
            onClick={handleGoogleLogin}
            variant="outline"
            className="w-full"
          >
            Sign in with Google
          </Button>
        </div>
      </div>
    </div>
  );
};

export default Login;
