/**
 * Checks, one after another, what an agent needs before it can chat. Only
 * looks: nothing is installed, nothing is said to the agent. What a state means
 * to the user, and the command that solves it, is up to the screens.
 */

import type { QuotaStatusResponse } from '@agentclientprotocol/sdk/unstable'
import { stableTimeoutSource } from '@/utils/stableTimer'
import type { AiTaskHost } from '../types'
import { AiBinaryNotFoundError, type AiCliLaunchSpec, type LocatableId } from '../services/BinaryLocator'
import type { ExecCaptureResult, ProcessGateway } from '../services/NodeProcessGateway'
import { getAcpAgent, MIN_NODE_VERSION, resolveAcpLaunch, VERSION_TIMEOUT_MS, type AcpLaunchDeps, type SignInState } from './acpAgents'
import { AcpClient, AcpAuthRequiredError, AcpExitError } from './AcpClient'

export type AcpSetupItemId = 'node' | 'cli' | 'adapter' | 'start' | 'signIn'

export type AcpSetupState =
  | { kind: 'checking' }
  | { kind: 'ok'; version?: string }
  | { kind: 'missing' }
  | { kind: 'outdated'; version: string; required: string }
  /** It is there but does not work; `message` is its own words, and may be empty. */
  | { kind: 'failed'; message: string }
  | { kind: 'signedOut' }
  /** The agent cannot say: it shows when the first message is sent. */
  | { kind: 'unknown' }
  /** An item before this one has to be solved first. */
  | { kind: 'waiting' }

export interface AcpSetupItem {
  id: AcpSetupItemId
  state: AcpSetupState
}

export interface AcpSetupDeps extends AcpLaunchDeps {
  gateway: AcpLaunchDeps['gateway'] & Pick<ProcessGateway, 'spawnProcess'>
  /** Where the agent is started; any folder that exists. */
  cwd: string
  clientVersion: string
  /** Hears what is left of the account's plan, from an agent that can say so. */
  onQuota?(host: AiTaskHost, status: QuotaStatusResponse): void
}

/** The first start of an adapter reads many files, slowly on some disks. */
const START_TIMEOUT_MS = 45_000
const QUOTA_TIMEOUT_MS = 5_000

/** The items of an agent, in the order they are checked. */
export function acpSetupItems(host: AiTaskHost): AcpSetupItemId[] {
  const agent = getAcpAgent(host)
  return [
    ...(agent.adapter ? (['node'] as const) : []),
    ...(agent.needsCli ? (['cli'] as const) : []),
    ...(agent.adapter ? (['adapter'] as const) : []),
    'start',
    'signIn',
  ]
}

/** Whether everything that can be checked is in place. */
export function isAcpReady(items: readonly AcpSetupItem[]): boolean {
  return items.every(({ id, state }) => state.kind === 'ok' || (id === 'signIn' && state.kind === 'unknown'))
}

/** `onChange` is called with all the items each time one of them changes. */
export async function checkAcpSetup(
  host: AiTaskHost,
  deps: AcpSetupDeps,
  onChange: (items: readonly AcpSetupItem[]) => void = () => undefined,
): Promise<readonly AcpSetupItem[]> {
  const agent = getAcpAgent(host)
  let items: AcpSetupItem[] = acpSetupItems(host).map((id) => ({ id, state: { kind: 'waiting' } }))
  const set = (id: AcpSetupItemId, state: AcpSetupState): void => {
    items = items.map((item) => (item.id === id ? { id, state } : item))
    onChange(items)
  }
  /** Whether the item is in place. */
  const check = async (id: AcpSetupItemId, look: () => Promise<AcpSetupState>): Promise<boolean> => {
    set(id, { kind: 'checking' })
    const state = await look().catch(failure)
    set(id, state)
    return state.kind === 'ok'
  }

  // Each program is looked for even when another is missing, so that all there is to install shows at once.
  const { adapter } = agent
  const found = [
    adapter === undefined || (await check('node', () => checkProgram('node', deps, MIN_NODE_VERSION))),
    !agent.needsCli || (await check('cli', () => checkProgram(host, deps, agent.minCliVersion))),
    // Its version is told once it starts: claude-agent-acp does not answer --version.
    adapter === undefined ||
      (await check('adapter', async () => {
        await deps.locator.resolve(adapter, { forceRefresh: true })
        return { kind: 'ok' }
      })),
  ]
  if (found.includes(false)) return items

  let signIn: SignInState = 'unknown'
  let version: string | undefined
  const started = await check('start', async () => {
    const client = await agentFor(host, deps)
    try {
      await withTimeout(client.start(), START_TIMEOUT_MS)
      signIn = await withTimeout(client.authState(), VERSION_TIMEOUT_MS).then(
        (state) => (state === 'unknown' ? 'unknown' : state === 'authenticated' ? 'signedIn' : 'signedOut'),
        (error: unknown) => (error instanceof AcpAuthRequiredError ? 'signedOut' : 'unknown'),
      )
      version = client.agentVersion
      if (signIn !== 'signedOut') await withTimeout(tellQuota(host, client, deps), QUOTA_TIMEOUT_MS).catch(() => undefined)
      return { kind: 'ok' }
    } finally {
      client.stop()
    }
  })
  if (!started) return items
  if (version && adapter) set('adapter', { kind: 'ok', version })

  await check('signIn', async () => {
    if (signIn === 'unknown' && agent.signInStatus) {
      const cli = await deps.locator.resolve(host)
      signIn = agent.signInStatus.read(await run(cli, agent.signInStatus.args, deps))
    }
    return signIn === 'signedIn' ? { kind: 'ok' } : { kind: signIn }
  })
  return items
}

async function tellQuota(host: AiTaskHost, client: AcpClient, deps: AcpSetupDeps): Promise<void> {
  if (!deps.onQuota) return
  let status = await client.readQuota()
  const meta = getAcpAgent(host).replyOnly?.meta?.({ isOnce: true })
  if (status?.pools.length === 0 && meta) {
    // Claude Code needs an open conversation to look. This one is not kept, and nothing is sent in it.
    await client.newSession(meta)
    status = await client.readQuota()
  }
  if (status && status.pools.length > 0) deps.onQuota(host, status)
}

/** Runs the agent's first sign-in without a conversation, until the browser is done with it. */
export async function signInToAgent(host: AiTaskHost, deps: AcpSetupDeps, signal: AbortSignal): Promise<void> {
  const client = await agentFor(host, deps)
  const cancel = (): void => client.stop()
  signal.addEventListener('abort', cancel)
  try {
    if (signal.aborted) return
    await withTimeout(client.start(), START_TIMEOUT_MS)
    const method = client.signInMethods[0]
    if (method) await client.signIn(method)
  } catch (error) {
    if (!signal.aborted) throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    client.stop()
  }
}

/** An agent that is only started, never talked to. */
async function agentFor(host: AiTaskHost, deps: AcpSetupDeps): Promise<AcpClient> {
  return new AcpClient({
    launch: await resolveAcpLaunch(host, deps),
    cwd: deps.cwd,
    clientVersion: deps.clientVersion,
    gateway: deps.gateway,
    events: {
      onUpdate: () => undefined,
      onPermission: () => Promise.resolve({ outcome: 'cancelled' }),
      onExit: () => undefined,
    },
  })
}

async function checkProgram(id: LocatableId, deps: AcpSetupDeps, required?: string): Promise<AcpSetupState> {
  const program = await deps.locator.resolve(id, { forceRefresh: true })
  const result = await run(program, ['--version'], deps)
  const version = /\d+\.\d+\.\d+/u.exec(result.stdout)?.[0]
  if (version === undefined) {
    // Something that starts but words its version differently may still work.
    return result.code === 0 ? { kind: 'ok' } : { kind: 'failed', message: result.stderr.trim() }
  }
  if (required !== undefined && isOlder(version, required)) return { kind: 'outdated', version, required }
  return { kind: 'ok', version }
}

function run(program: AiCliLaunchSpec, args: readonly string[], deps: AcpSetupDeps): Promise<ExecCaptureResult> {
  return deps.gateway.execCapture(
    program.executable,
    [...program.argvPrefix, ...args],
    VERSION_TIMEOUT_MS,
    program.envPatch,
  )
}

function failure(error: unknown): AcpSetupState {
  if (error instanceof AiBinaryNotFoundError) return { kind: 'missing' }
  if (error instanceof AcpExitError) return { kind: 'failed', message: error.message }
  return { kind: 'failed', message: error instanceof Error ? error.message : String(error) }
}

function isOlder(version: string, required: string): boolean {
  const [have, need] = [version, required].map((text) => text.split('.').map(Number))
  const difference = need.findIndex((part, index) => have[index] !== part)
  return difference !== -1 && have[difference] < need[difference]
}

function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    // The caller stops the agent, which also ends an operation still waiting.
    const timer = stableTimeoutSource.setTimeout(() => reject(new Error('The agent did not answer')), timeoutMs)
    operation.then(resolve, reject).finally(() => stableTimeoutSource.clearTimeout(timer))
  })
}
