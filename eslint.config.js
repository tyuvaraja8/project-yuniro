import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";

export default tseslint.config(
  { ignores: ["node_modules/**", "dist/**", "coverage/**", ".claude/**", "fixtures/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  {
    files: ["packages/engine/src/**/*.ts"],
    rules: {
      // Engine is a library: no web framework or platform imports (CLAUDE.md rule 12).
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            "@vercel/*",
            "next",
            "next/*",
            "express",
            "hono",
            "fastify",
            "react",
            "react-dom",
            "**/apps/**",
          ],
        },
      ],
    },
  },
);
