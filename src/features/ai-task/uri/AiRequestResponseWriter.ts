import { normalizePath, type App } from 'obsidian'
import type { PathManagerLike } from '@/types'
import { AI_REQUESTS_FOLDER, type AiRequestResponse } from './aiRequestProtocol'

/** An answer this old has no reader left waiting for it. */
export const AI_REQUEST_RESPONSE_MAX_AGE_MS = 24 * 60 * 60 * 1000

const PRUNE_INTERVAL_MS = 60 * 60 * 1000
const PARTIAL_SUFFIX = '.partial'

interface ResponseWriterHost {
  app: Pick<App, 'vault'>
  pathManager: Pick<PathManagerLike, 'getLogDataPath' | 'ensureFolderExists'>
}

/**
 * Writes each answer to `<log folder>/ai-requests/<requestId>.json`, the log
 * folder being whichever of `Log/` and `Logs/` the vault uses. One file per
 * request: only the device that received the URI writes it, so sync never
 * has two versions to merge. The answer is written beside its name and then
 * renamed, so a reader polling for it never parses half of one. The reader
 * deletes it once read; any left behind go after a day.
 */
export class AiRequestResponseWriter {
  private lastPrunedAt = Number.NEGATIVE_INFINITY

  constructor(
    private readonly host: ResponseWriterHost,
    private readonly now: () => number = () => Date.now(),
  ) {}

  folderPath(): string {
    return normalizePath(`${this.host.pathManager.getLogDataPath()}/${AI_REQUESTS_FOLDER}`)
  }

  /** Resolves with the answer's vault path. */
  async write(response: AiRequestResponse): Promise<string> {
    const { pathManager } = this.host
    const adapter = this.host.app.vault.adapter
    await pathManager.ensureFolderExists(pathManager.getLogDataPath())
    const folder = this.folderPath()
    await pathManager.ensureFolderExists(folder)

    const path = normalizePath(`${folder}/${response.requestId}.json`)
    const partial = `${path}${PARTIAL_SUFFIX}`
    await adapter.write(partial, `${JSON.stringify(response, null, 2)}\n`)
    // A requestId sent twice: the later answer replaces the earlier one.
    if (await adapter.exists(path)) await adapter.remove(path)
    await adapter.rename(partial, path)

    await this.pruneOldAnswers(folder)
    return path
  }

  private async pruneOldAnswers(folder: string): Promise<void> {
    const now = this.now()
    if (now - this.lastPrunedAt < PRUNE_INTERVAL_MS) return
    this.lastPrunedAt = now
    const adapter = this.host.app.vault.adapter
    try {
      const { files } = await adapter.list(folder)
      for (const file of files) {
        if (!file.endsWith('.json') && !file.endsWith(PARTIAL_SUFFIX)) continue
        const stat = await adapter.stat(file)
        if (stat && now - stat.mtime > AI_REQUEST_RESPONSE_MAX_AGE_MS) {
          await adapter.remove(file)
        }
      }
    } catch (error) {
      console.warn('[AiRequest] Failed to remove old answers', error)
    }
  }
}
