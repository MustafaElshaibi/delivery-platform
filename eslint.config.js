// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-worker/**',
      '**/coverage/**',
      '**/generated/**',
      '**/node_modules/**',
      'packages/api-spec/**',
      'packages/api-client-ts/src/schema.ts',
      'apps/admin-web/src/routeTree.gen.ts',
      'apps/merchant-web/src/routeTree.gen.ts',
      'apps/*/test-results/**',
      'apps/*/playwright-report/**',
      // Flutter build output (flutter test copies plugins' web assets here); the Dart apps have no
      // JavaScript of their own.
      'apps/*-mobile/build/**',
      'packages/mobile-core/build/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'off',
      'no-console': ['error', { allow: ['error'] }],
    },
  },
  {
    files: ['**/*.spec.ts', '**/test/**/*.ts'],
    languageOptions: { globals: { ...globals.jest } },
  },
  {
    // Code that reaches the browser takes zod from src/lib/zod.ts (Content-Security-Policy).
    files: ['apps/*-web/src/**/*.{ts,tsx}'],
    ignores: ['apps/*-web/src/server/**', 'apps/*-web/src/lib/zod.ts'],
    rules: { 'no-restricted-imports': ['error', { name: 'zod', message: 'Use lib/zod.' }] },
  },
  {
    files: ['load/**/*.js'],
    languageOptions: { globals: { __ENV: 'readonly' } },
  },
  prettier,
);
