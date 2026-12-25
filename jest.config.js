const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// Some suites start the developer's $SHELL as an interactive login shell
// (terminal-dispatcher-real-pty.test.ts), which writes its history and startup
// files under HOME. The workers, and every shell they start, inherit this env.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'taskchute-jest-home-'))
process.env.HOME = home
process.env.USERPROFILE = home
delete process.env.ZDOTDIR
delete process.env.HISTFILE
// Shells keep history and config under these too (fish: $XDG_DATA_HOME/fish);
// unset, they fall back to folders under the temp HOME.
for (const name of ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) delete process.env[name]
process.on('exit', () => {
  try {
    fs.rmSync(home, { recursive: true, force: true })
  } catch (error) {
    // A small leftover under os.tmpdir() must not fail a run whose tests passed.
    console.warn(`Could not remove the test HOME ${home}: ${error}`)
  }
})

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
  setupFiles: ['<rootDir>/tests/setup/isolated-home.ts', '<rootDir>/tests/setup/needed-env-only.ts'],
  setupFilesAfterEnv: [
    '<rootDir>/tests/setup/web-platform-globals.ts',
    '<rootDir>/tests/setup/obsidian-dom-globals.ts',
    '<rootDir>/tests/setup/console-silence.ts',
  ],
};
