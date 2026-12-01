import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";

// Engine is a library: no web framework or platform imports (CLAUDE.md rule 12).
const webPatterns = [
  "@vercel/*",
  "next",
  "next/*",
  "express",
  "hono",
  "fastify",
  "react",
  "react-dom",
  "**/apps/**",
];

// Offline by construction (ADR-006): only src/network/ may touch a network or process module.
const networkPatterns = [
  "node:http",
  "node:https",
  "node:http2",
  "node:net",
  "node:tls",
  "node:dns",
  "node:dgram",
  "node:child_process",
  "node:worker_threads",
  "node:cluster",
  "node:vm",
  "node:inspector",
  "node:dns/*",
  "node:net/*",
  "node:http/*",
  "node:https/*",
  "http",
  "https",
  "net",
  "tls",
  "dns",
  "child_process",
  "undici",
  "axios",
  "got",
  "node-fetch",
  "ws",
];

export default tseslint.config(
  { ignores: ["node_modules/**", "dist/**", "coverage/**", ".claude/**", "fixtures/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  {
    files: ["packages/engine/src/**/*.ts"],
    ignores: ["packages/engine/src/network/**", "packages/engine/src/**/*.test.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [...webPatterns, ...networkPatterns] }],
    },
  },
  {
    files: ["packages/engine/src/network/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: webPatterns }],
    },
  },
);
