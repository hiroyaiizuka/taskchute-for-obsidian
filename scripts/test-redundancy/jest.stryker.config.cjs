// Jest config Stryker uses for the mutation view of scripts/test-redundancy (see README.md).
const fs = require('fs');
const path = require('path');
const base = require('../../jest.config.js');

const files = fs.readFileSync(process.env.REDUNDANCY_TEST_LIST, 'utf8').split('\n').filter(Boolean);

module.exports = {
  ...base,
  rootDir: path.resolve(__dirname, '../..'),
  testMatch: files.map((f) => `<rootDir>/${f}`),
  // Reports per-test coverage to Stryker. A test file that names its own
  // environment in a docblock (@jest-environment) bypasses this, so don't.
  testEnvironment: '@stryker-mutator/jest-runner/jest-env/jsdom',
  transform: {
    ...base.transform,
    // Type checking is CI's job; skipping it here makes each mutant run faster.
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json', diagnostics: false }],
  },
};
