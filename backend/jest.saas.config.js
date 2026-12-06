/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src/__tests__/saas'],
  testMatch: ['**/*.postgres.test.ts'],
  transform: {
    '^.+\.tsx?$': ['ts-jest', { tsconfig: './tsconfig.test.json', diagnostics: false }],
  },
};
