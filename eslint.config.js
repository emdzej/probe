import js from "@eslint/js";
import tseslint from "typescript-eslint";

// One flat config for the whole workspace (eslint 9). Per-package `lint` scripts run `eslint .` and pick this up.
export default [
  { ignores: ["**/dist/**", "**/dist-embedded/**", "**/node_modules/**", "**/.turbo/**", "native/**", "docs/**", "**/*.svelte", "**/*.test.ts", "**/test/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { rules: { "no-undef": "off" } }, // TypeScript checks undefined names; Node scripts use process/console
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
];
