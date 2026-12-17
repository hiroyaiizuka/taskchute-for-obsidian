module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.[tj]s?(x)'],
  moduleNameMapper: {
    // Mirrors the `paths` map in tsconfig.test.json. Both have to be kept in
    // step: tsc resolves the aliases for typecheck, Jest for the run.
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@tests/(.*)$': '<rootDir>/tests/$1',
    '^obsidian$': '<rootDir>/__mocks__/obsidian.js',
    // Filled in by esbuild at build time (esbuild.config.mjs); tests get a fixed one.
    '^taskchute:build-info$': '<rootDir>/tests/setup/build-info-stub.js',
    // Real xterm probes canvas APIs jsdom lacks, and tests always mock the
    // TerminalViewAdapter anyway (never instantiate real xterm in jsdom).
    '^@xterm/xterm$': '<rootDir>/tests/setup/xterm-stub.js',
  },
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
    // esbuild loads SVG files as text (esbuild.config.mjs); Jest does the same.
    '^.+\\.svg$': '<rootDir>/tests/setup/svg-text-transform.js',
  },
  // The agent logos are imported straight from this package's .svg files.
  transformIgnorePatterns: ['/node_modules/(?!@lobehub/icons-static-svg/)'],
  // Together these keep every test out of the real home folder.
  globalSetup: '<rootDir>/tests/setup/temporary-home.ts',
  globalTeardown: '<rootDir>/tests/setup/temporary-home-teardown.ts',
  setupFiles: ['<rootDir>/tests/setup/refuse-real-home.ts'],
  setupFilesAfterEnv: [
    '<rootDir>/tests/setup/web-platform-globals.ts',
    '<rootDir>/tests/setup/obsidian-dom-globals.ts',
    '<rootDir>/tests/setup/console-silence.ts',
  ],
};
