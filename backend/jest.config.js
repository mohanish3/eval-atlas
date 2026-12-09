export default {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.ts'],
  transform: {
    '^.+\\.ts$': 'ts-jest',
  },
  moduleNameMapper: {
    '^(\\.\\.?\\/.*)\\.js$': '$1',
    // agent-evals/compare.mjs is ESM; jest requires CJS. Route requires of it
    // to a CJS shim (see backend/jest/load-compare-mjs.cjs).
    'agent-evals/compare\\.mjs$': '<rootDir>/jest/load-compare-mjs.cjs',
  },
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/**/*.test.ts',
    '!src/**/*.spec.ts',
  ],
  coverageDirectory: 'coverage',
  moduleFileExtensions: ['ts', 'js', 'json'],
};
