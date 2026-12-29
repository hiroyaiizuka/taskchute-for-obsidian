// A failed assertion prints what it compared, often with the copy of process.env
// a child process was started with. So a test file sees only the variables a run
// needs. This lists what stays, because a secret can have any name. Only the test
// file's own copy changes; Jest itself still has them all.
const NEEDED = new Set([
  'PATH', 'HOME', 'USERPROFILE', 'SHELL', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'TZ',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PSMODULEPATH', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'NODE_ENV', 'JEST_WORKER_ID', '__STRYKER_ACTIVE_MUTANT__',
  // Jest colours a failure by these.
  'FORCE_COLOR', 'NO_COLOR', 'TERM', 'COLORTERM', 'CI',
  // test.yml says to set this one when an integration run fails.
  'TASKCHUTE_OWNER_WATCH_TRACE',
])
const NEEDED_PREFIX = /^(LC_|TASKCHUTE_TEST_)/i

export function keepNeededEnvOnly(): void {
  for (const name of Object.keys(process.env)) {
    // Windows spells the names in any case.
    if (!NEEDED.has(name.toUpperCase()) && !NEEDED_PREFIX.test(name)) delete process.env[name]
  }
}

keepNeededEnvOnly()
