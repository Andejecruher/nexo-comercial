/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src/__tests__/postgres'],
  testMatch: ['**/*.postgres.test.ts'],
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        tsconfig: './tsconfig.test.json',
        diagnostics: false,
      },
    ],
  },
  globalSetup: '<rootDir>/src/__tests__/setup/postgres-global-setup.js',
  globalTeardown: '<rootDir>/src/__tests__/setup/postgres-global-teardown.js',
  // Infrastructure timeout for this runner only. Jest has no hook-specific
  // timeout, and a cold disposable database (CREATE DATABASE + 80 migrations)
  // can exceed the 5 s default inside beforeAll. This does not hide a
  // functional hang: individual assertions still fail on their own.
  testTimeout: 60_000,
  setupFiles: [
    '<rootDir>/src/__tests__/setup/postgres-env.ts',
    '<rootDir>/src/__tests__/setup/test-env.ts',
  ],
  // No moduleNameMapper for @prisma/client: tests use the real Prisma Client.
};
