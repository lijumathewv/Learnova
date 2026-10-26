// ESLint 9 flat configuration for the NestJS API.
//
// Same major versions as `apps/web` (ESLint 9 + typescript-eslint 8) so the
// workspace has one linting generation. Type-aware linting is deliberately not
// enabled: it would need a second TypeScript program per project and the API is
// already typechecked by `tsc --noEmit`.
import tsPlugin from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";

export default [
  {
    ignores: ["dist/**", "node_modules/**", "coverage/**"],
  },
  {
    files: ["src/**/*.ts"],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2023,
      sourceType: "module",
    },
    plugins: { "@typescript-eslint": tsPlugin },
    rules: {
      ...tsPlugin.configs.recommended.rules,
      // NestJS resolves constructor parameter types from `emitDecoratorMetadata`,
      // so an injected dependency is used even when a handler never touches it.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" },
      ],
      // The API models third-party JSON with explicit `unknown`/narrowing, but a
      // couple of Prisma boundaries legitimately need `any`-shaped inputs.
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-empty-object-type": [
        "error",
        { allowInterfaces: "with-single-extends" },
      ],
    },
  },
  {
    // Test files are plain ESM JavaScript that import the TypeScript sources
    // through the `tsx` loader; they are parsed but not type-linted.
    files: ["tests/**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
    },
    rules: {
      "no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrors: "none" }],
      "no-undef": "off",
    },
  },
];
