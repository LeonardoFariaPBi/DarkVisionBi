import js from '@eslint/js';
import tsParser from '@typescript-eslint/parser';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

export default [
  { ignores: ['dist/**', 'node_modules/**', 'coverage/**', 'public/duckdb/**', 'scripts/**'] },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // These effects intentionally reset local state when the source changes
      // (e.g. DataTable resets page on a new result). Not a hook-order bug.
      'react-hooks/set-state-in-effect': 'off',
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      // TypeScript (tsc) already reports undefined identifiers; the base rule
      // does not understand TS type-only namespaces like React.CSSProperties.
      'no-undef': 'off',
      // tsconfig enforces noUnusedLocals/noUnusedParameters; the base rule
      // misreads TS-only bindings (type params, declared-but-unused locals).
      'no-unused-vars': 'off',
    },
  },
];