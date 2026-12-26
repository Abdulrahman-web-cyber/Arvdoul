/**
 * jest.config.cjs - ARVDOUL test configuration (production-grade)
 *
 * - jsdom environment for component + service tests
 * - Shared setup file with polyfills (see tests/jest.setup.js)
 * - Coverage thresholds are ENFORCED: the `test:coverage` script fails the
 *   build when global coverage drops below the configured floor. These floors
 *   are raised as suites grow (see docs/ENGINEERING_READINESS.md for the ramp).
 */
module.exports = {
  testEnvironment: 'jsdom',
  transform: { '^.+\\.(js|jsx|ts|tsx)
  setupFilesAfterEnv: ['<rootDir>/tests/jest.setup.js'],
  testPathIgnorePatterns: ['/node_modules/', '/dist/', '/functions/'],
  moduleFileExtensions: ['js', 'jsx', 'ts', 'tsx', 'json', 'node'],
  // Resolve the Vite `@`-aliases so screen/component tests work with the
  // same import specifiers as the app.
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@components/(.*)$': '<rootDir>/src/components/$1',
    '^@context/(.*)$': '<rootDir>/src/context/$1',
    '^@screens/(.*)$': '<rootDir>/src/screens/$1',
    '^@lib/(.*)$': '<rootDir>/src/lib/$1',
    '^@hooks/(.*)$': '<rootDir>/src/hooks/$1',
    '^@data/(.*)$': '<rootDir>/src/data/$1',
    '^@assets/(.*)$': '<rootDir>/src/assets/$1',
    '^@app-firebase/(.*)$': '<rootDir>/src/firebase/$1',
    '^@styles/(.*)$': '<rootDir>/src/styles/$1',
    // `functions/` modules require `firebase-functions`, which is a
    // `functions/`-scoped dependency and is not installed at the repo root.
    // The behaviour test for the settlement money-path loads the real
    // `functions/withdrawalSettlement.js`, so map the import to a thin stub.
    '^firebase-functions$': '<rootDir>/tests/stubs/firebase-functions.cjs',
    // Vendor SDKs constructed at module load by `functions/video.js` /
    // `functions/stories.js` resolve credentials over the network and hang
    // under Jest. The emulator-backed money-path test loads the real
    // `functions/video.js`, so map these to inert stubs (see the stub header).
    '^@google-cloud/storage$': '<rootDir>/tests/stubs/vendor-sdks.cjs',
    '^@google-cloud/video-intelligence$': '<rootDir>/tests/stubs/vendor-sdks.cjs',
    '^@google-cloud/speech$': '<rootDir>/tests/stubs/vendor-sdks.cjs',
    '^@mux/mux-node$': '<rootDir>/tests/stubs/vendor-sdks.cjs',
    // Prevent dual ESM/CJS instance splits of react-router under --experimental-vm-modules
    '^react-router$': '<rootDir>/node_modules/react-router/dist/development/index.js',
    '^react-router-dom$': '<rootDir>/node_modules/react-router-dom/dist/index.js',
    // Vite loads stylesheets; Jest needs them stubbed or any screen that
    // imports one fails to load with a syntax error.
    '\\.(css|less|scss|sass)$': '<rootDir>/tests/styleMock.cjs',
  },
  testTimeout: 15000,
  clearMocks: true,
  restoreMocks: true,
  collectCoverageFrom: [
    'src/services/**/*.js',
    'src/utils/**/*.js',
    'src/lib/**/*.js',
    'src/moderation/**/*.js',
    'src/scalability/**/*.js',
    'src/offline/**/*.js',
    '!src/**/Gaps.js',
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'json-summary', 'lcov'],
  // ENFORCED coverage floor. Ramps up per quarter; do not lower without a
  // documented engineering decision. Baselines verified against the current
  // 49-service tree (the 54 dead services were removed).
  coverageThreshold: {
    // Measured on the full 417-suite run (2026-12-22): 33.87% statements /
    // 30.69% branches / 30.75% functions / 35.7% lines. The floor sits below the
    // measurement so a single skipped suite cannot fail CI, while a real
    // regression (a deleted test file, a new untested subsystem) does.
    global: {
      statements: 32,
      branches: 28,
      functions: 28,
      lines: 33,
    },
    // Per-file floors on the core files we actively test. These PROTECT
    // against regression: any change that drops a core file below its floor
    // fails CI. Raise them as suites grow.
    'src/utils/CacheManager.js': { statements: 45 },
    'src/utils/IdempotencyKey.js': { statements: 75 },
    'src/utils/Logger.js': { statements: 70 },
    'src/services/metricsService.js': { statements: 80 },
    'src/services/soundService.js': { statements: 80 },
  },
};
: 'babel-jest' },
  transformIgnorePatterns: ['/node_modules/(?!quick-lru/)'],
  setupFilesAfterEnv: ['<rootDir>/tests/jest.setup.js'],
  testPathIgnorePatterns: ['/node_modules/', '/dist/', '/functions/'],
  moduleFileExtensions: ['js', 'jsx', 'ts', 'tsx', 'json', 'node'],
  // Resolve the Vite `@`-aliases so screen/component tests work with the
  // same import specifiers as the app.
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@components/(.*)$': '<rootDir>/src/components/$1',
    '^@context/(.*)$': '<rootDir>/src/context/$1',
    '^@screens/(.*)$': '<rootDir>/src/screens/$1',
    '^@lib/(.*)$': '<rootDir>/src/lib/$1',
    '^@hooks/(.*)$': '<rootDir>/src/hooks/$1',
    '^@data/(.*)$': '<rootDir>/src/data/$1',
    '^@assets/(.*)$': '<rootDir>/src/assets/$1',
    '^@app-firebase/(.*)$': '<rootDir>/src/firebase/$1',
    '^@styles/(.*)$': '<rootDir>/src/styles/$1',
    // `functions/` modules require `firebase-functions`, which is a
    // `functions/`-scoped dependency and is not installed at the repo root.
    // The behaviour test for the settlement money-path loads the real
    // `functions/withdrawalSettlement.js`, so map the import to a thin stub.
    '^firebase-functions$': '<rootDir>/tests/stubs/firebase-functions.cjs',
    // Vendor SDKs constructed at module load by `functions/video.js` /
    // `functions/stories.js` resolve credentials over the network and hang
    // under Jest. The emulator-backed money-path test loads the real
    // `functions/video.js`, so map these to inert stubs (see the stub header).
    '^@google-cloud/storage$': '<rootDir>/tests/stubs/vendor-sdks.cjs',
    '^@google-cloud/video-intelligence$': '<rootDir>/tests/stubs/vendor-sdks.cjs',
    '^@google-cloud/speech$': '<rootDir>/tests/stubs/vendor-sdks.cjs',
    '^@mux/mux-node$': '<rootDir>/tests/stubs/vendor-sdks.cjs',
    // Prevent dual ESM/CJS instance splits of react-router under --experimental-vm-modules
    '^react-router$': '<rootDir>/node_modules/react-router/dist/development/index.js',
    '^react-router-dom$': '<rootDir>/node_modules/react-router-dom/dist/index.js',
    // Vite loads stylesheets; Jest needs them stubbed or any screen that
    // imports one fails to load with a syntax error.
    '\\.(css|less|scss|sass)$': '<rootDir>/tests/styleMock.cjs',
  },
  testTimeout: 15000,
  clearMocks: true,
  restoreMocks: true,
  collectCoverageFrom: [
    'src/services/**/*.js',
    'src/utils/**/*.js',
    'src/lib/**/*.js',
    'src/moderation/**/*.js',
    'src/scalability/**/*.js',
    'src/offline/**/*.js',
    '!src/**/Gaps.js',
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'json-summary', 'lcov'],
  // ENFORCED coverage floor. Ramps up per quarter; do not lower without a
  // documented engineering decision. Baselines verified against the current
  // 49-service tree (the 54 dead services were removed).
  coverageThreshold: {
    // Measured on the full 417-suite run (2026-12-22): 33.87% statements /
    // 30.69% branches / 30.75% functions / 35.7% lines. The floor sits below the
    // measurement so a single skipped suite cannot fail CI, while a real
    // regression (a deleted test file, a new untested subsystem) does.
    global: {
      statements: 32,
      branches: 28,
      functions: 28,
      lines: 33,
    },
    // Per-file floors on the core files we actively test. These PROTECT
    // against regression: any change that drops a core file below its floor
    // fails CI. Raise them as suites grow.
    'src/utils/CacheManager.js': { statements: 45 },
    'src/utils/IdempotencyKey.js': { statements: 75 },
    'src/utils/Logger.js': { statements: 70 },
    'src/services/metricsService.js': { statements: 80 },
    'src/services/soundService.js': { statements: 80 },
  },
};
