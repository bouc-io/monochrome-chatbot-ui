import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  return {
    define: {
      // Remove hardcoded environment variables for production builds
      ...(mode === "development"
        ? {
            VITE_IDENTITY_PROVIDER: JSON.stringify(
              process.env.VITE_IDENTITY_PROVIDER,
            ),
            VITE_API_URL: JSON.stringify(process.env.VITE_API_URL),
          }
        : {}),
    },
    server: {
      host: "::",
      port: 8080,
    },
    preview: {
      host: "0.0.0.0",
      port: 3000,
      // Allow all hosts in preview mode for Kubernetes environments
      strictPort: true,
      cors: true,
      hmr: {
        host: "0.0.0.0",
      },
    },
    plugins: [react(), mode === "development" && componentTagger()].filter(
      Boolean,
    ),
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    test: {
      globals: true,
      environment: "jsdom",
      setupFiles: "./test/setup.ts",
      // you might want to disable it, if you don't have tests that rely on CSS
      // since parsing CSS is slow
      css: true,
      testTimeout: 30000,
      reporters: ["default", "junit"],
      outputFile: {
        junit: "junit.xml",
      },
      coverage: {
        provider: "v8",
        reporter: ["text", "cobertura"],
        reportsDirectory: "coverage",
        include: ["src/**/*.{ts,tsx}"],
        exclude: [
          "src/**/*.test.{ts,tsx}",
          "src/**/*.d.ts",
          // shadcn/ui primitives: vendored scaffolding, not app code.
          "src/components/ui/**",
        ],
      },
    },
  };
});
