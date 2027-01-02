import { isObsidiansIllegalAccess, type ReportedError } from '@tests/e2e/obsidian/illegalAccess'

// Only Obsidian's own "illegal access" may pass an E2E test, so each condition is broken on its own here.

const CLOSED_AT = 5_000
const SETTINGS = { isSettings: true, closedAt: CLOSED_AT }
const OBSIDIANS_OWN: ReportedError = {
  platform: 'linux',
  source: 'pageerror',
  message: 'illegal access',
  name: '',
  stack: '',
  location: { url: '', line: 0, column: 0 },
  at: CLOSED_AT + 20,
  closedWindows: [SETTINGS],
}

describe('counted instead of failing the test', () => {
  test.each<[string, Partial<ReportedError>]>([
    ['20 ms after the settings window closed', {}],
    ['at the moment it closed', { at: CLOSED_AT }],
    ['100 ms after it closed', { at: CLOSED_AT + 100 }],
    ['with a note window closed in between', { closedWindows: [SETTINGS, { isSettings: false, closedAt: CLOSED_AT + 10 }] }],
    ['after the second of two closings', { closedWindows: [{ isSettings: true, closedAt: 0 }, SETTINGS] }],
  ])('%s', (_when, change) => {
    expect(isObsidiansIllegalAccess({ ...OBSIDIANS_OWN, ...change })).toBe(true)
  })
})

describe('fails the test', () => {
  test.each<[string, Partial<ReportedError>]>([
    ['on macOS', { platform: 'darwin' }],
    ['on Windows', { platform: 'win32' }],
    ['through console.error', { source: 'error' }],
    ['with words before it', { message: 'Uncaught illegal access' }],
    ['with words after it', { message: 'illegal access to a window' }],
    ['with a line break after it', { message: 'illegal access\n' }],
    ['in capitals', { message: 'Illegal access' }],
    ['with a stack', { stack: 'Error: illegal access\n    at plugin:taskchute-plus:1:1' }],
    ['with a stack of the message only', { stack: 'illegal access' }],
    ['with a blank stack', { stack: ' ' }],
    ['with a name', { name: 'TaskChute' }],
    ['as a SecurityError', { name: 'SecurityError' }],
    ['as an Error', { name: 'Error' }],
    ['from the plugin', { location: { url: 'plugin:taskchute-plus', line: 0, column: 0 } }],
    ['from a line', { location: { url: '', line: 3, column: 0 } }],
    ['from a column', { location: { url: '', line: 0, column: 19 } }],
    ['101 ms after the window closed', { at: CLOSED_AT + 101 }],
    ['1 ms before the window closed', { at: CLOSED_AT - 1 }],
    ['with no window closed', { closedWindows: [] }],
    ['after another window closed', { closedWindows: [{ isSettings: false, closedAt: CLOSED_AT }] }],
  ])('%s', (_when, change) => {
    expect(isObsidiansIllegalAccess({ ...OBSIDIANS_OWN, ...change })).toBe(false)
  })
})
