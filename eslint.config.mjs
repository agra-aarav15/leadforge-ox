// eslint.config.mjs
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({ baseDirectory: __dirname });

export default [
  {
    ignores: ["node_modules/**", ".next/**", "out/**", "next-env.d.ts", "*.config.mjs", "data/**"],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    rules: {
      // The refactor removes every `void x;` silencer; this rule keeps them out.
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrors: "all",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      // Route handlers log failures with console.error deliberately; allow warn/error/info.
      "no-console": ["warn", { allow: ["warn", "error", "info"] }],
      // React 19 + strict mode: effects must be idempotent; keep the lint pressure on.
      "react-hooks/exhaustive-deps": "error",
    },
  },
  ...compat.extends("prettier"),
];
