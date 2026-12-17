import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // SQL result rows and spreadsheet cells are typed `any` in much of the existing code. Kept visible as warnings (not hidden)
      // so they can be typed gradually without blocking `npm run lint`.
      '@typescript-eslint/no-explicit-any': 'warn',
      // A leading underscore marks a deliberately unused name; omitted rest-siblings (`const { a, ...rest } = x`) are intentional.
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_', ignoreRestSiblings: true }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
