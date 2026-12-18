/**
 * The terminals that are alive in the broker, kept where a crash cannot lose
 * them (LEV-595). localStorage reaches the disk seconds after it is written,
 * so a terminal started just before Obsidian is killed was missing from it
 * on the next start, and its AI ran on with no tab to reach it.
 *
 * Internal to the plugin: one file per vault and Obsidian profile, in the
 * temporary directory beside the broker's descriptor. It goes when no terminal
 * is live, but switching AI tasks off leaves it until they are next switched
 * on. The same rules as the broker's own files decide whether it can be trusted.
 */

import { Platform } from 'obsidian'
import { writePrivateFile, type OrphanStoreFs } from './BrokerOrphanStore'
import { isTrustedDescriptorFile } from './TerminalSessionBroker'

declare function require(moduleId: string): unknown

/** Text in, text out; null when there is nothing (or nothing to trust). */
export interface TerminalAttachmentStorage {
  read(): string | null
  /** null removes the file. */
  write(text: string | null): void
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT'
}

export function terminalAttachmentStorage(
  fs: OrphanStoreFs,
  path: string,
  isTrusted: (stats: ReturnType<OrphanStoreFs['lstatSync']>) => boolean,
): TerminalAttachmentStorage {
  return {
    read: () => {
      try {
        return isTrusted(fs.lstatSync(path)) ? fs.readFileSync(path, 'utf8') : null
      } catch {
        return null
      }
    },
    write: (text) => {
      if (text !== null) {
        writePrivateFile(fs, path, text, 'live terminals')
        return
      }
      try {
        fs.unlinkSync(path)
      } catch (error) {
        if (!isMissing(error)) throw error
      }
    },
  }
}

/**
 * The file of this vault (`brokerIdentity`) as this Obsidian profile
 * (`appId`, which also keys its localStorage) knows it. Desktop only.
 */
export function createTerminalAttachmentFile(
  brokerIdentity: string,
  appId: string,
): TerminalAttachmentStorage {
  if (!Platform.isDesktop) throw new Error('Live terminals are kept on desktop only')
  /* eslint-disable import/no-nodejs-modules -- guarded by Platform.isDesktop above; the file sits beside the broker's in the temporary directory */
  const fs = require('fs') as OrphanStoreFs
  const os = require('os') as typeof import('os')
  const path = require('path') as typeof import('path')
  const crypto = require('crypto') as typeof import('crypto')
  /* eslint-enable import/no-nodejs-modules -- only the four modules above */
  const mark = crypto
    .createHash('sha256')
    .update(`${brokerIdentity}\n${appId}`)
    .digest('hex')
    .slice(0, 24)
  return terminalAttachmentStorage(
    fs,
    path.join(os.tmpdir(), `taskchute-plus-ai-terminals-${mark}.json`),
    isTrustedDescriptorFile,
  )
}
