// Jest config for the coverage view of scripts/test-redundancy (see README.md).
const fs = require('fs');
const path = require('path');
const base = require('../../jest.config.js');

const files = fs.readFileSync(process.env.REDUNDANCY_TEST_LIST, 'utf8').split('\n').filter(Boolean);
process.env.PER_TEST_COVERAGE_DIR = path.join(process.env.REDUNDANCY_OUT, 'per-test');

module.exports = {
  ...base,
  rootDir: path.resolve(__dirname, '../..'),
  testMatch: files.map((f) => `<rootDir>/${f}`),
  testEnvironment: '<rootDir>/scripts/test-redundancy/per-test-coverage-env.js',
  collectCoverage: true,
  coverageProvider: 'babel',
  collectCoverageFrom: [`${process.env.REDUNDANCY_TARGET}/**/*.ts`],
  coverageReporters: ['text-summary'],
  coverageDirectory: path.join(process.env.REDUNDANCY_OUT, 'coverage'),
  transform: {
    ...base.transform,
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json', diagnostics: false }],
  },
};
