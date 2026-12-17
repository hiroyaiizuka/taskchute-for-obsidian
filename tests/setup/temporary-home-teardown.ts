import fs from 'node:fs'
import './temporary-home'

/** Removes the folder temporary-home.ts made for this run. */
export default function removeTemporaryHome(): void {
  const home = globalThis.taskchuteTestHome
  if (home) fs.rmSync(home, { recursive: true, force: true })
}
