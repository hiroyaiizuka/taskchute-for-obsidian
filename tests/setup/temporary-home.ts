import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { refuseRealHome } from './real-home'

declare global {
  var taskchuteTestHome: string | undefined
}

/**
 * Gives every test a home folder of its own. Setting process.env.HOME inside a
 * test is not enough: Jest hands tests a copy of process.env, and os.homedir()
 * reads the real one. Jest runs this in the process that starts the workers, so
 * they and everything they start inherit it.
 */
export default function useTemporaryHome(): void {
  const home = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), 'taskchute-test-home-')),
  )
  globalThis.taskchuteTestHome = home
  process.env.HOME = home
  process.env.USERPROFILE = home
  refuseRealHome(os.homedir())
}
