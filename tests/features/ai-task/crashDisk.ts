/**
 * What is on the disk when Obsidian dies, for tests of the window opened next:
 * localStorage as far as it got there, the file of live terminals, and the
 * temporary files of the terminals. Nothing the dead window does later reaches it.
 */

import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import type { AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'

export class CrashDisk {
  /** What of localStorage got to the disk. */
  local: string | undefined
  /** The file of live terminals. */
  terminals: string | null = null
  /** Transcripts and CLI exit files, by path. */
  readonly temp = new Map<string, string>()
  /** localStorage is written, but does not get to the disk any more. */
  localIsLate = false
  terminalsFail = false
  private window = 0

  /** Gives the next window's manager this disk. */
  readonly prepare = (deps: AiTaskManagerDeps): void => {
    this.window += 1
    const window = this.window
    const act = <T>(work: () => T): Promise<T> =>
      window === this.window ? Promise.resolve().then(work) : new Promise(() => undefined)
    const readTemp = (path: string): string => {
      const text = this.temp.get(path)
      if (text === undefined) throw new Error(`ENOENT: ${path}`)
      return text
    }
    deps.sessionState = new AiRunSessionStateStore(
      {
        loadLocalStorage: () => (this.local === undefined ? undefined : JSON.parse(this.local)),
        saveLocalStorage: (_key, value) => {
          if (window === this.window && !this.localIsLate) this.local = JSON.stringify(value)
        },
      },
      {
        attachments: {
          read: () => this.terminals,
          write: (text) => {
            if (window !== this.window) return
            if (this.terminalsFail) throw new Error('EPERM')
            this.terminals = text
          },
        },
      },
    )
    Object.assign(deps.terminal!, {
      makeTempFilePath: (prefix: string) => {
        const path = `/tmp/${prefix}.log`
        this.temp.set(path, '')
        return path
      },
      readTranscript: (path: string) => act(() => readTemp(path)),
      readAndDeleteFile: (path: string) => act(() => {
        const text = readTemp(path)
        this.temp.delete(path)
        return text
      }),
      cliExitFile: {
        path: (runId: string) => `/tmp/${runId}.cli-exit`,
        create: (path: string) => {
          this.temp.set(path, '')
          return true
        },
        read: (path: string) => act(() => readTemp(path)),
        remove: (path: string) => act(() => void this.temp.delete(path)),
      },
    })
  }

  /** Obsidian dies now. */
  crash(): void {
    this.window += 1
    this.localIsLate = false
    this.terminalsFail = false
  }
}
