import { defineConfig } from "vitest/config";

export default defineConfig({
  // Preact's JSX runtime for the web app's .tsx files
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  test: {
    include: ["packages/**/*.test.{ts,tsx}", "apps/**/*.test.{ts,tsx}", "tests/**/*.test.{ts,tsx}"],
    environment: "node",
  },
});
