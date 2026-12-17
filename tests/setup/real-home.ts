import fs from 'node:fs'
import os from 'node:os'

/**
 * Throws when `home` is the home folder of the OS account running the tests,
 * whatever path names it. The account is asked, as $HOME is what the tests
 * replace. A folder that cannot be looked at throws as well.
 */
export function refuseRealHome(home: string): void {
  const given = fs.statSync(home, { bigint: true })
  const real = fs.statSync(os.userInfo().homedir, { bigint: true })
  if (given.dev === real.dev && given.ino === real.ino) {
    throw new Error(`Refusing to run tests against the real home folder (${home}).`)
  }
}
