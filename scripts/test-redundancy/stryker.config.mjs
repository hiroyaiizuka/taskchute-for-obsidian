// Stryker config for the mutation view of scripts/test-redundancy (see README.md).
// Run through run.mjs, which sets the REDUNDANCY_* variables.
import path from 'node:path';

const out = process.env.REDUNDANCY_SHARD_OUT;

export default {
  testRunner: 'jest',
  jest: { configFile: 'scripts/test-redundancy/jest.stryker.config.cjs', enableFindRelatedTests: false },
  // perTest + disableBail: every covering test runs against every mutant, so the
  // report says which tests kill which mutant (not just the first one to fail).
  coverageAnalysis: 'perTest',
  disableBail: true,
  // Static mutants (module-level code) would rerun every test; leave them out.
  ignoreStatic: true,
  // This shard's files (run.mjs --shard).
  mutate: JSON.parse(process.env.REDUNDANCY_MUTATE),
  reporters: ['json', 'progress-append-only'],
  jsonReporter: { fileName: path.join(out, 'mutation.json') },
  // Reruns only test what changed since the last run on this machine.
  incremental: true,
  incrementalFile: path.join(out, 'stryker-incremental.json'),
  // Results live under tmp/, which must not be copied into the sandbox.
  ignorePatterns: ['/tmp/', '/e2e-results/'],
  cleanTempDir: 'always',
  timeoutMS: 5000,
};
