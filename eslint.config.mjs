// Flat config (ESLint 9). This file is .mjs because it uses ESM `import` and
// package.json has no "type": "module".
//
// eslint-config-next >= 15.3 exports native flat-config arrays, so no
// FlatCompat / @eslint/eslintrc bridge is needed.
import next from "eslint-config-next";
import nextTypescript from "eslint-config-next/typescript";

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      ".vercel/**",
      "node_modules/**",
      "test-results/**",
      "playwright-report/**",
      "public/**",
      "data/**",
      "next-env.d.ts",
      "*.tsbuildinfo",
    ],
  },

  ...next,
  ...nextTypescript,

  {
    // Enforce the cleaned lifecycle and unused-declaration rules. Scoped
    // non-React/test overrides below retain their existing purposes.
    rules: {
      "@typescript-eslint/no-unused-vars": "error",
      "@typescript-eslint/no-explicit-any": "warn",
      "react-hooks/set-state-in-effect": "error",
      "react-hooks/purity": "error",
      "react-hooks/immutability": "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },

  {
    // Build scripts, Playwright e2e and ambient type shims are not Next.js
    // application code. Without this, ~37 of the ~103 reported problems are
    // false positives — most visibly every react-hooks/rules-of-hooks error,
    // which fires on Playwright's `use` fixture callback in e2e/fixtures
    // because the plugin reads it as React's `use` hook.
    files: ["e2e/**", "scripts/**", "src/types/**"],
    rules: {
      "react-hooks/rules-of-hooks": "off",
      "react-hooks/purity": "off",
      "react-hooks/immutability": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/exhaustive-deps": "off",
      "@next/next/no-assign-module-variable": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-empty-object-type": "off",
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/no-unused-vars": "off",
    },
  },

  {
    // Test fixtures legitimately carry partial/loose shapes.
    files: ["**/*.test.ts", "**/*.test.tsx", "src/test-utils/**"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": "off",
    },
  },

  {
    // Keep study-bridge.test.tsx focused on review-deck / study-bridge behavior
    // rather than static analysis of timeouts or mocks in unrelated test files.
    files: ["src/features/reader/__tests__/study-bridge.test.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "node:fs",
              message: "Do not read other test files from study-bridge.test.tsx.",
            },
            {
              name: "fs",
              message: "Do not read other test files from study-bridge.test.tsx.",
            },
            {
              name: "node:fs/promises",
              message: "Do not read other test files from study-bridge.test.tsx.",
            },
            {
              name: "fs/promises",
              message: "Do not read other test files from study-bridge.test.tsx.",
            },
            {
              name: "node:path",
              message: "Do not resolve other test file paths from study-bridge.test.tsx.",
            },
            {
              name: "path",
              message: "Do not resolve other test file paths from study-bridge.test.tsx.",
            },
            {
              name: "typescript",
              message: "Do not run TypeScript AST static analysis from study-bridge.test.tsx.",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "Literal[value=/(?:reader-memoization|word-card-chunks|words-page)\\.test\\.tsx?/]",
          message: "Do not inspect unrelated test files from study-bridge.test.tsx.",
        },
        {
          selector: "TemplateElement[value.raw=/(?:reader-memoization|word-card-chunks|words-page)\\.test\\.tsx?/]",
          message: "Do not inspect unrelated test files from study-bridge.test.tsx.",
        },
        {
          selector: "Literal[value='wordsetAcquisition']",
          message: "Do not inspect or mock wordsetAcquisition from study-bridge.test.tsx.",
        },
        {
          selector: "Identifier[name='wordsetAcquisition']",
          message: "Do not inspect or mock wordsetAcquisition from study-bridge.test.tsx.",
        },
      ],
    },
  },
];

export default eslintConfig;
