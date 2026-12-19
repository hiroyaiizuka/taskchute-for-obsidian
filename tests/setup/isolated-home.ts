import fs from 'node:fs'
import os from 'node:os'

// jest.config.js points HOME at a temp folder. A run that bypasses it would let
// the real-shell suites write the developer's shell history.

const HOW_TO_FIX =
  'Run Jest through jest.config.js, which moves HOME and USERPROFILE to a temp folder ' +
  'and unsets ZDOTDIR, HISTFILE and XDG_*_HOME, or do the same by hand, e.g. ' +
  'env -u ZDOTDIR -u HISTFILE -u XDG_DATA_HOME -u XDG_CONFIG_HOME -u XDG_STATE_HOME -u XDG_CACHE_HOME HOME="$(mktemp -d)" npm run test:unit'

/** Device and inode, so a trailing slash or a symlink still names the same folder. */
function folderIdentity(folder: string): string | undefined {
  try {
    const stat = fs.statSync(folder, { bigint: true })
    return `${String(stat.dev)}:${String(stat.ino)}`
  } catch {
    return undefined
  }
}

/** The account's home from the OS, whatever HOME says. Unknown for a uid with no passwd entry. */
function accountHome(): string | undefined {
  try {
    return os.userInfo().homedir
  } catch {
    return undefined
  }
}

export function assertIsolatedHome(): void {
  for (const name of ['ZDOTDIR', 'HISTFILE', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) {
    if (process.env[name] !== undefined) {
      throw new Error(`Jest is running with ${name} set, so the shells it starts can write the real history. ${HOW_TO_FIX}`)
    }
  }
  const realHome = accountHome()
  // Nothing to compare against; jest.config.js has already moved HOME.
  if (realHome === undefined) return
  const home = folderIdentity(os.homedir())
  if (home !== undefined && home === folderIdentity(realHome)) {
    throw new Error(`Jest is running with the real home folder. ${HOW_TO_FIX}`)
  }
}

assertIsolatedHome()
