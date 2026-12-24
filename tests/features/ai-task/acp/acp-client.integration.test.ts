import type { RequestPermissionOutcome, SessionUpdate } from '@agentclientprotocol/sdk'
import { tmpdir } from 'os'
import { join } from 'path'

import { AcpAuthRequiredError, AcpClient, AcpExitError, AcpSignInCancelledError, type AcpClientEvents } from '@/features/ai-task/acp/AcpClient'
import { NodeProcessGateway } from '@/features/ai-task/services/NodeProcessGateway'
import { isAlive, waitUntil } from '../brokerTestUtils'

const AGENT = join(__dirname, '../fixtures/fake-acp-agent.mjs')

/** The client with a real process: what the two say to each other goes through real pipes. */
describe('AcpClient', () => {
  const clients: AcpClient[] = []
  afterEach(() => {
    for (const client of clients.splice(0)) client.stop()
  })

  function createClient(env: Record<string, string> = {}, events: Partial<AcpClientEvents> = {}, command = process.execPath) {
    const updates: SessionUpdate[] = []
    const exits: AcpExitError[] = []
    const client = new AcpClient({
      launch: { command, args: [AGENT], env: { ...process.env, ...env } },
      cwd: tmpdir(),
      clientVersion: '0.0.0',
      gateway: new NodeProcessGateway(),
      events: {
        onUpdate: (update) => updates.push(update),
        onPermission: () => Promise.resolve({ outcome: 'selected', optionId: 'yes' }),
        onExit: (error) => exits.push(error),
        ...events,
      },
    })
    clients.push(client)
    const said = (): string[] =>
      updates.flatMap((update) =>
        update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' ? [update.content.text] : [],
      )
    return { client, updates, exits, said }
  }

  const text = (value: string) => [{ type: 'text' as const, text: value }]

  test('opens a conversation and passes on what the agent says', async () => {
    const { client, updates, said } = createClient()
    await client.start()
    expect(client.agentVersion).toBe('1.2.3')
    await client.newSession()
    // What came before the answer to session/new counts too; another session's does not.
    expect(updates.map((update) => update.sessionUpdate)).toEqual(['available_commands_update'])

    const long = '長い文'.repeat(60_000)
    await expect(client.prompt(text(long))).resolves.toBe('end_turn')
    expect(said()).toEqual([`echo: ${long}`])
  })

  test('answers a permission request, and refuses what the plugin does not offer', async () => {
    const { client, said } = createClient()
    await client.start()
    await client.newSession()
    await client.prompt(text('permission'))
    await client.prompt(text('unsupported'))
    expect(said()).toEqual(['{"outcome":{"outcome":"selected","optionId":"yes"}}', '-32601'])
  })

  test('cancels a turn, also while it waits for a permission', async () => {
    const asked = jest.fn(() => new Promise<RequestPermissionOutcome>(() => undefined))
    const { client, said } = createClient({}, { onPermission: asked })
    await client.start()
    await client.newSession()
    const turn = client.prompt(text('permission'))
    await waitUntil(() => asked.mock.calls.length === 1, 'the permission request arrived')
    client.cancelTurn()
    await expect(turn).resolves.toBe('cancelled')
    await waitUntil(() => said().length === 1, 'the permission was answered')
    expect(said()).toEqual(['{"outcome":{"outcome":"cancelled"}}'])
  })

  test('answers a permission request that crossed the stop without asking', async () => {
    const asked = jest.fn(() => new Promise<RequestPermissionOutcome>(() => undefined))
    const { client, said } = createClient({}, { onPermission: asked })
    await client.start()
    await client.newSession()
    const turn = client.prompt(text('late permission'))
    client.cancelTurn()
    await expect(turn).resolves.toBe('cancelled')
    expect(said()).toEqual(['cancelled'])
    expect(asked).not.toHaveBeenCalled()
  })

  test('ends the conversation before when another is opened', async () => {
    const { client, said } = createClient()
    await client.start()
    await client.newSession()
    const turn = client.prompt(text('wait'))
    await expect(client.newSession()).resolves.toBe('session-2')
    await expect(turn).resolves.toBe('cancelled')
    await client.prompt(text('what happened'))
    expect(said()).toEqual(['still here', 'cancelled session-1, closed session-1'])
  })

  test('stays in the conversation, missing nothing, when another cannot be opened', async () => {
    const { client, said } = createClient({ FAKE_SECOND_FAILS: '1' })
    await client.start()
    await client.newSession()
    await expect(client.newSession()).rejects.toThrow('Internal error')
    expect(client.currentSessionId).toBe('session-1')
    expect(said()).toEqual(['still here'])
  })

  test('says what is left of the plan, and when that changes', async () => {
    const used: unknown[] = []
    const onQuota: AcpClientEvents['onQuota'] = ({ pools }) => used.push(pools[0].meters[0].usedPercent)
    const { client } = createClient({ FAKE_QUOTA: '1' }, { onQuota })
    await client.start()
    expect((await client.readQuota())?.pools[0].meters[0].usedPercent).toBe(40)
    await client.newSession()
    await client.prompt(text('quota'))
    expect(used).toEqual([90])

    const other = createClient().client
    await other.start()
    await expect(other.readQuota()).resolves.toBeUndefined()

    const odd = createClient({ FAKE_QUOTA: 'another shape' }).client
    await odd.start()
    await expect(odd.readQuota()).resolves.toBeUndefined()
  })

  test('cancels a sign-in that waits for the browser', async () => {
    const { client, said } = createClient({ FAKE_SLOW_LOGIN: '1' })
    await client.start()
    await client.newSession()
    const signIn = client.signIn(client.signInMethods[0])
    client.cancelSignIn()
    await expect(signIn).rejects.toBeInstanceOf(AcpSignInCancelledError)
    await client.prompt(text('what happened'))
    expect(said()).toEqual(['sign-in started, withdrawn'])
  })

  test('goes on with an earlier conversation and changes a setting', async () => {
    const { client, said } = createClient()
    await client.start()
    await expect(client.resumeSession('session-1')).resolves.toEqual({ replayed: true })
    expect(said()).toEqual(['said before'])
    expect(client.configOptions[0].currentValue).toBe('b')
    await client.setConfigOption('model', 'a')
    expect(client.configOptions[0].currentValue).toBe('a')
  })

  test('tells a missing sign-in from other errors, with the sign-ins a button can run', async () => {
    const { client } = createClient({ FAKE_AUTH: 'unauthenticated' })
    await client.start()
    await expect(client.authState()).resolves.toBe('unauthenticated')
    const error: unknown = await client.newSession().catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(AcpAuthRequiredError)
    expect((error as AcpAuthRequiredError).methods.map(({ id }) => id)).toEqual(['browser', 'command'])
    await client.signIn(client.signInMethods[0])
    await client.signIn(client.signInMethods[1])
  })

  test('shows why a sign-in failed without its one-time link', async () => {
    const { client } = createClient({ FAKE_LOGIN_EXIT: '1' })
    await client.start()
    await expect(client.signIn(client.signInMethods[1])).rejects.toThrow(/^Logged in badly$/u)
  })

  test('reports an agent that ends by itself, with its last words', async () => {
    const { client, exits } = createClient()
    await client.start()
    await client.newSession()
    await expect(client.prompt(text('crash'))).rejects.toThrow('out of memory')
    expect(exits).toEqual([expect.objectContaining({ message: 'out of memory', code: 3 })])
    expect(client.isRunning).toBe(false)
    await expect(client.prompt(text('again'))).rejects.toBeInstanceOf(AcpExitError)
  })

  test('says why an agent did not start', async () => {
    await expect(createClient({ FAKE_CRASH: '1' }).client.start()).rejects.toThrow('Cannot find module zod')
    await expect(createClient({}, {}, '/does/not/exist').client.start()).rejects.toThrow(/ENOENT/u)
  })

  test('stops the agent with everything it started, silently', async () => {
    const { client, exits, said } = createClient()
    await client.start()
    await client.newSession()
    const turn = client.prompt(text('child')).catch((error: unknown) => error)
    await waitUntil(() => said().length === 1, 'the agent started a program')
    const child = Number(said()[0])
    expect(isAlive(child)).toBe(true)
    client.stop()
    await expect(turn).resolves.toBeInstanceOf(AcpExitError)
    await waitUntil(() => !isAlive(child), 'the program ended')
    expect(exits).toEqual([])
  })
})
