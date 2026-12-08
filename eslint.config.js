// ARVDOUL ESLint flat config (ESLint 9+)
// Migrated from legacy .eslintrc.cjs — enables `npm run lint` in CI.
import js from '@eslint/js';
import reactPlugin from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import a11y from 'eslint-plugin-jsx-a11y';
import globals from 'globals';

export default [
  {
    ignores: ['dist/**', 'node_modules/**', '.ultra_backups/**', 'public/**', '*.config.js', '*.config.cjs'],
  },
  js.configs.recommended,
  {
    // Cloud Functions run on Node (CommonJS). They were excluded from ESLint,
    // which let the `no-undef` crash gate miss real runtime bugs — e.g.
    // `functions/comments.js` referenced `db`/`FieldValue` without defining
    // either, so every moderation path threw ReferenceError in production.
    files: ['functions/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'no-undef': 'error',
      // `caughtErrors: 'none'`: an unused `catch (e)` binding is noise, not a
      // defect, and it was drowning the real dead-local signal.
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-empty': ['warn', { allowEmptyCatch: true }],
    },
  },
  {
    files: ['**/__tests__/**', '**/*.test.{js,jsx}', '**/*.spec.{js,jsx}', 'tests/**/*.{js,jsx}'],
    languageOptions: {
      globals: { ...globals.jest },
    },
  },
  {
    files: ['**/*.{js,jsx}'],
    languageOptions: {
      // 2025 needed for JSON import attributes (`import x from './x.json' with
      // { type: 'json' }`) which the i18n bundle and its test use.
      ecmaVersion: 2025,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.es2022,
        ...globals.node,
      },
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      react: reactPlugin,
      'react-hooks': reactHooks,
      'jsx-a11y': a11y,
    },
    settings: {
      react: { version: 'detect' },
    },
    rules: {
      'react/react-in-jsx-scope': 'off',
      // Without this, every component referenced only in JSX (`<Foo />`) is
      // reported as unused, which buried the real dead imports under thousands
      // of false positives and made `no-unused-vars` useless as a signal.
      'react/jsx-uses-vars': 'error',
      'react/prop-types': 'off', // project uses dynamic props; revisit with TS
      'no-console': 'warn',
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-undef': 'error', // crash-bug gate — must stay zero
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    // Must come after the general rule block: flat config applies later
    // matching blocks last, so this is the override that wins for tests.
    files: ['**/__tests__/**', '**/*.test.{js,jsx}', '**/*.spec.{js,jsx}', 'tests/**/*.{js,jsx}'],
    rules: {
      // Emulator/journey suites print their skip/status diagnostics to the
      // test runner's console; that is test output, not application logging.
      'no-console': 'off',
    },
  },
];
