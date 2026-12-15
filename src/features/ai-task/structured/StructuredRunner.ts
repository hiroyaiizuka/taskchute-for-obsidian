import { FileSystemAdapter, Platform, type App } from 'obsidian'
import { listAiAgents } from '../agents'
import { BinaryLocator } from '../services/BinaryLocator'
import { NodeProcessGateway } from '../services/NodeProcessGateway'
import { normalizeBinaryResolution } from '../services/AiTaskManager'
import type { AiTaskHost } from '../types'
import {
  ClaudeStructuredSession,
  STRUCTURED_COMMANDS,
  extractJsonReply,
  type StructuredOptions,
  type StructuredTurnResult,
} from './StructuredDriver'

type RunnerPlugin = { app: App; settings: object }

export interface StructuredRunner {
  /** Opens a conversation in the AI's structured mode (Claude Code only for now). */
  open(host: AiTaskHost, cwd: string, options?: StructuredOptions): Promise<ClaudeStructuredSession>
  /**
   * One question, answered with no tools at all (reply-only). With `schema`,
   * the answer is JSON checked against it; `validate` checks it again here,
   * because the plugin, not the AI, writes what comes out.
   */
  replyOnly<T>(request: {
    prompt: string
    cwd?: string
    schema?: Record<string, unknown>
    validate?: (value: unknown) => T
    resumeSessionId?: string
    forkSession?: boolean
  }): Promise<{ result: StructuredTurnResult; value: T | undefined; sessionId?: string }>
}

export function vaultBasePath(app: App): string {
  const adapter = app.vault.adapter
  return adapter instanceof FileSystemAdapter ? adapter.getBasePath() : ''
}

/** LEV-508: the structured runner, desktop only. */
export function createStructuredRunner(plugin: RunnerPlugin): StructuredRunner | null {
  if (!Platform.isDesktop) return null
  const gateway = new NodeProcessGateway()
  const settings = plugin.settings as Record<string, unknown>
  const locator = new BinaryLocator(gateway, () =>
    Object.fromEntries(listAiAgents().map(({ pathSetting }) => [pathSetting.key, settings[pathSetting.key]])),
  )
  const open = async (host: AiTaskHost, cwd: string, options: StructuredOptions = {}) => {
    if (!STRUCTURED_COMMANDS[host]?.supported) throw new Error(`${host} has no structured mode here yet`)
    const launch = normalizeBinaryResolution(await locator.resolve(host))
    return new ClaudeStructuredSession(gateway, launch, cwd, options)
  }
  return {
    open,
    async replyOnly({ prompt, cwd, schema, validate, resumeSessionId, forkSession }) {
      const session = await open('claude', cwd ?? vaultBasePath(plugin.app), {
        readOnly: true,
        jsonSchema: schema,
        resumeSessionId,
        forkSession,
      })
      try {
        const result = await session.send(prompt)
        if (result.isError) throw new Error(result.text || 'The AI answered with an error')
        if (result.tools.length > 0) throw new Error(`A reply-only run used tools: ${result.tools.join(', ')}`)
        const value = validate ? validate(extractJsonReply(result)) : undefined
        return { result, value, sessionId: session.sessionId }
      } finally {
        session.close()
      }
    },
  }
}
