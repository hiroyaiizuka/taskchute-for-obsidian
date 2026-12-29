/**
 * How each agent is started so that it speaks ACP, and what it needs first.
 *
 * Claude Code and Codex speak it through an adapter from npm, Cursor and
 * Antigravity by themselves. Checked on claude-agent-acp 0.119.0 and
 * codex-acp 2.16.1.
 */

import type { SessionConfigOption } from '@agentclientprotocol/sdk'
import { getAiAgent } from '../agents'
import { windowsJoin } from '../agents/windowsPaths'
import { DEFAULT_AI_EXEC_MODE, type AiExecModeId } from '../config/AiTaskArgsCodec'
import { RUN_ID_ENV, TASK_ID_ENV } from '../services/AiRunEnv'
import type { AiTaskHost } from '../types'
import type { AiCliLaunchSpec, BinaryLocator, LocatableId } from '../services/BinaryLocator'
import type { ExecCaptureResult, ProcessGateway } from '../services/NodeProcessGateway'
import type { AcpProgramId } from './acpPrograms'

type Env = Record<string, string | undefined>

export type SignInState = 'signedIn' | 'signedOut' | 'unknown'

export interface AcpAgent {
  /** The adapter that speaks ACP for the CLI; absent when the CLI does itself. */
  adapter?: Exclude<AcpProgramId, 'node'>
  /** Whether the user's own CLI has to be there. Codex's adapter brings its own. */
  needsCli: boolean
  /** The oldest CLI that works, when there is a known one. */
  minCliVersion?: string
  /** Arguments that make the CLI speak ACP, for a CLI without an adapter. */
  args: readonly string[]
  /** What the agent calls each execution mode; absent when it only has the one that asks. */
  modes?: Readonly<Record<AiExecModeId, string>>
  /**
   * How a conversation is opened that may only answer: the mode in which it
   * changes nothing by itself, and what turns its tools off. Every agent is
   * refused whatever it asks to be allowed there.
   */
  replyOnly?: { mode: string; meta?(options: { isOnce: boolean }): Readonly<Record<string, unknown>> }
  /** Asks the CLI whether it is signed in, for an agent that cannot say so over ACP. */
  signInStatus?: {
    args: readonly string[]
    read(result: ExecCaptureResult): SignInState
  }
}

export const VERSION_TIMEOUT_MS = 15_000

/** The adapters run on this Node.js or newer (claude-agent-acp's `engines`). */
export const MIN_NODE_VERSION = '22.0.0'

const ACP_AGENTS: Record<AiTaskHost, AcpAgent> = {
  claude: {
    adapter: 'claude-agent-acp',
    needsCli: true,
    // Older ones cannot take a session's settings over stdin.
    minCliVersion: '2.1.327',
    args: [],
    modes: { manual: 'default', auto: 'auto', 'skip-permissions': 'bypassPermissions' },
    replyOnly: {
      mode: 'default',
      // One that is asked once is not kept: nobody goes on with it.
      meta: ({ isOnce }) => ({
        claudeCode: { options: { tools: [], strictMcpConfig: true, ...(isOnce ? { persistSession: false } : {}) } },
      }),
    },
    signInStatus: {
      args: ['auth', 'status'],
      read: ({ stdout }) => {
        const loggedIn = /"loggedIn"\s*:\s*(true|false)/u.exec(stdout)?.[1]
        return loggedIn === undefined ? 'unknown' : loggedIn === 'true' ? 'signedIn' : 'signedOut'
      },
    },
  },
  codex: {
    adapter: 'codex-acp',
    needsCli: false,
    args: [],
    modes: { manual: 'workspace-write', auto: 'agent', 'skip-permissions': 'agent-full-access' },
    replyOnly: { mode: 'read-only' },
  },
  cursor: {
    needsCli: true,
    args: ['acp'],
    signInStatus: {
      args: ['status'],
      read: ({ stdout, stderr }) => {
        const output = `${stdout}\n${stderr}`
        if (/not logged in/iu.test(output)) return 'signedOut'
        return /logged in/iu.test(output) ? 'signedIn' : 'unknown'
      },
    },
  },
  antigravity: {
    needsCli: true,
    args: ['acp'],
    signInStatus: {
      args: ['login', '--status'],
      read: ({ code }) => (code === 0 ? 'signedIn' : code === 1 ? 'signedOut' : 'unknown'),
    },
  },
}

export function getAcpAgent(host: AiTaskHost): AcpAgent {
  return ACP_AGENTS[host]
}

/** Execution-mode CLI arguments for a new `+` chat, for agents that offer modes over ACP. */
export function defaultChatSessionArgs(host: AiTaskHost): readonly string[] {
  return getAcpAgent(host).modes ? getAiAgent(host).execModes[DEFAULT_AI_EXEC_MODE] : []
}

/** Identified by reference: an agent may later offer its own 'manual' choice. */
export const MANUAL_MODE_OPTION: SessionConfigOption = {
  id: 'mode',
  name: 'Mode',
  category: 'mode',
  type: 'select',
  currentValue: 'manual',
  options: [{ value: 'manual', name: 'Manual' }],
}

export function manualModeForNewChat({ manualOnly, env }: AcpLaunch): SessionConfigOption | undefined {
  if (!manualOnly || env[RUN_ID_ENV] !== undefined || env[TASK_ID_ENV] !== undefined) return
  return MANUAL_MODE_OPTION
}

/** A command ready to be spawned; `env` is complete. */
export interface AcpLaunch {
  command: string
  args: string[]
  env: Env
  /** The agent has no ACP mode selector of its own. */
  manualOnly?: boolean
}

export interface AcpLaunchDeps {
  locator: { resolve(id: LocatableId, options?: { forceRefresh?: boolean }): ReturnType<BinaryLocator['resolve']> }
  gateway: {
    getBaseEnv(): Env
    getPlatform(): string
    isFile(path: string): Promise<boolean>
  } & Pick<ProcessGateway, 'execCapture'>
  /** The Codex CLI chosen in the settings, if any: the adapter then runs it instead of its own. */
  hasCodexOverride(): boolean
}

function dirname(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')))
}

function childEnv(gateway: AcpLaunchDeps['gateway'], nodePath?: string): Env {
  const env = gateway.getBaseEnv()
  // Obsidian's own: they would make a child act as Electron, or load its modules.
  delete env['ELECTRON_RUN_AS_NODE']
  delete env['NODE_OPTIONS']
  if (nodePath !== undefined) {
    // An adapter starts with "#!/usr/bin/env node": the node that was checked comes first.
    const isWindows = gateway.getPlatform() === 'win32'
    const key = (isWindows ? Object.keys(env).find((name) => name.toLowerCase() === 'path') : undefined) ?? 'PATH'
    env[key] = [dirname(nodePath), env[key]].filter(Boolean).join(isWindows ? ';' : ':')
  }
  return env
}

/**
 * The file that runs a CLI by itself. On Windows one from npm resolves to
 * node.exe with a script, which an adapter cannot be told in one path.
 */
async function singleExecutable(spec: AiCliLaunchSpec, deps: AcpLaunchDeps): Promise<string | undefined> {
  if (spec.argvPrefix.length === 0) return spec.executable
  const native = windowsJoin(dirname(spec.argvPrefix[0]), 'bin', 'claude.exe')
  if (!(await deps.gateway.isFile(native))) return undefined
  // It is only a placeholder when npm did not run the package's install script.
  const { code } = await deps.gateway.execCapture(native, ['--version'], VERSION_TIMEOUT_MS)
  return code === 0 ? native : undefined
}

/** Throws AiBinaryNotFoundError naming the first program that is missing. */
export async function resolveAcpLaunch(host: AiTaskHost, deps: AcpLaunchDeps): Promise<AcpLaunch> {
  const agent = getAcpAgent(host)
  if (agent.adapter === undefined) {
    const cli = await deps.locator.resolve(host)
    return {
      command: cli.executable,
      manualOnly: !agent.modes,
      args: [...cli.argvPrefix, ...agent.args],
      env: { ...childEnv(deps.gateway), ...cli.envPatch },
    }
  }

  // Looked for at once, so the login shell is asked for its PATH only once.
  const lookups = {
    node: deps.locator.resolve('node'),
    cli:
      host === 'claude'
        ? deps.locator.resolve('claude')
        : // The path may be from another computer; the adapter then uses its own.
          host === 'codex' && deps.hasCodexOverride()
          ? deps.locator.resolve('codex').catch(() => undefined)
          : undefined,
    adapter: deps.locator.resolve(agent.adapter),
  }
  // Awaited one after another: a later one may fail before its turn.
  for (const lookup of Object.values(lookups)) lookup?.catch(() => undefined)
  const node = await lookups.node
  const env = childEnv(deps.gateway, node.executable)
  // Run by an adapter, Claude Code has its Artifact tool off unless this is set. The user's own value counts.
  if (host === 'claude') env['CLAUDE_CODE_ARTIFACT'] ??= '1'
  const cli = await lookups.cli
  if (cli && host === 'claude') {
    const executable = await singleExecutable(cli, deps)
    if (executable !== undefined) env['CLAUDE_CODE_EXECUTABLE'] = executable
  }
  if (cli && host === 'codex' && cli.source === 'manual-override' && cli.argvPrefix.length === 0) env['CODEX_PATH'] = cli.executable
  const adapter = await lookups.adapter
  return {
    command: adapter.executable,
    args: [...adapter.argvPrefix, ...agent.args],
    env: { ...env, ...adapter.envPatch },
  }
}
