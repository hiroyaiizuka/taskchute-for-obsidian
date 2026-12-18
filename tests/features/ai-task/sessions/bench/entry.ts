/**
 * Bundled once per source tree by run.mjs, so two versions of the session
 * history can be timed side by side. `@/` resolves to that tree's src/.
 */
import { promises as fsp } from 'node:fs'
import type { AiTaskHost } from '@/features/ai-task/types'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import type { AgentSessionSource, SessionFileSystem } from '@/features/ai-task/sessions/AgentSessionTypes'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { createCodexSessions } from '@/features/ai-task/sessions/codexSessions'
import { cursorSessions } from '@/features/ai-task/sessions/cursorSessions'

const reads = { count: 0, bytes: 0 }

/** The same reads NodeProcessGateway makes, counted. */
function nodeFs(home: string): SessionFileSystem {
  return {
    homeDirectory: () => home,
    async listEntries(path) {
      try {
        const entries = await fsp.readdir(path, { withFileTypes: true })
        return entries.map((entry) => ({ name: entry.name, isFile: entry.isFile(), isDirectory: entry.isDirectory() }))
      } catch {
        return []
      }
    },
    async stat(path) {
      try {
        const stats = await fsp.stat(path)
        return { size: stats.size, mtimeMs: stats.mtimeMs, isDirectory: stats.isDirectory() }
      } catch {
        return null
      }
    },
    async readRange(path, position, length) {
      const handle = await fsp.open(path, 'r')
      try {
        const buffer = new Uint8Array(Math.max(0, length))
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, Math.max(0, position))
        reads.count += 1
        reads.bytes += bytesRead
        return new TextDecoder('utf-8').decode(buffer.subarray(0, bytesRead))
      } finally {
        await handle.close()
      }
    },
  }
}

export function createHistory(home: string): AgentSessionHistory {
  const sources = new Map<AiTaskHost, AgentSessionSource>([
    ['claude', claudeSessions],
    ['codex', createCodexSessions()],
    ['cursor', cursorSessions],
  ])
  return new AgentSessionHistory(nodeFs(home), sources, new SessionArchiveStore({}))
}

/** Milliseconds from refresh to the first page, the reads it made, and the titles it shows. */
export async function openList(
  history: AgentSessionHistory,
  folder: string,
): Promise<{ ms: number; reads: number; readMB: number; titles: string[] }> {
  reads.count = 0
  reads.bytes = 0
  const started = performance.now()
  await history.refresh()
  const page = await history.page({ folder })
  const ms = performance.now() - started
  return { ms, reads: reads.count, readMB: Math.round(reads.bytes / 1024 / 1024), titles: page.items.map((item) => item.title) }
}
