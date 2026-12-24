import { join } from 'path'

import { resolveAcpLaunch, type AcpLaunchDeps } from '@/features/ai-task/acp/acpAgents'
import { ACP_PROGRAMS } from '@/features/ai-task/acp/acpPrograms'
import { acpSetupItems, checkAcpSetup, isAcpReady, signInToAgent, type AcpSetupDeps, type AcpSetupItem } from '@/features/ai-task/acp/acpSetup'
import { AiBinaryNotFoundError, type AiCliLaunchSpec, type LocatableId } from '@/features/ai-task/services/BinaryLocator'
import type { ExecCaptureResult, SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'

type Programs = Partial<Record<LocatableId, string | [string, string]>>

function spec(program: string | [string, string], source: AiCliLaunchSpec['source'] = 'path'): AiCliLaunchSpec {
  const [executable, ...argvPrefix] = typeof program === 'string' ? [program] : program
  return {
    executable,
    argvPrefix,
    envPatch: {},
    source,
    packageManager: 'unknown',
    resolvedAt: 0,
    pathFingerprint: '',
    requiredFiles: [],
  }
}

function launchDeps(programs: Programs, options: { platform?: string; files?: string[]; override?: boolean; runs?: boolean } = {}): AcpLaunchDeps {
  const env = options.platform === 'win32' ? { Path: 'C:\\Windows' } : { PATH: '/usr/bin' }
  return {
    locator: {
      resolve: (id) => {
        const program = programs[id]
        return program === undefined ? Promise.reject(new AiBinaryNotFoundError(id)) : Promise.resolve(spec(program, options.override && id === 'codex' ? 'manual-override' : 'path'))
      },
    },
    gateway: {
      getBaseEnv: () => ({ ...env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--inspect' }),
      getPlatform: () => options.platform ?? 'darwin',
      isFile: (path) => Promise.resolve(options.files?.includes(path) ?? false),
      execCapture: () => Promise.resolve({ code: options.runs === false ? null : 0, stdout: '', stderr: '', timedOut: false }),
    },
    hasCodexOverride: () => options.override ?? false,
  }
}

describe('resolveAcpLaunch', () => {
  test('starts the Claude adapter with the node that was found and the user’s own CLI', async () => {
    const deps = launchDeps({ node: '/opt/node/bin/node', claude: '/bin/claude', 'claude-agent-acp': '/bin/claude-agent-acp' })
    await expect(resolveAcpLaunch('claude', deps)).resolves.toEqual({
      command: '/bin/claude-agent-acp',
      args: [],
      env: { PATH: '/opt/node/bin:/usr/bin', CLAUDE_CODE_ARTIFACT: '1', CLAUDE_CODE_EXECUTABLE: '/bin/claude' },
    })
  })

  test('starts adapters through node.exe on Windows, with the CLI of an npm install', async () => {
    const node = 'C:\\node\\node.exe'
    const native = 'C:\\npm\\claude-code\\bin\\claude.exe'
    const programs: Programs = {
      node,
      claude: [node, 'C:\\npm\\claude-code\\cli.js'],
      'claude-agent-acp': [node, 'C:\\npm\\acp\\index.js'],
    }
    const launch = await resolveAcpLaunch('claude', launchDeps(programs, { platform: 'win32', files: [native] }))
    expect(launch).toEqual({
      command: node,
      args: ['C:\\npm\\acp\\index.js'],
      env: { Path: 'C:\\node;C:\\Windows', CLAUDE_CODE_ARTIFACT: '1', CLAUDE_CODE_EXECUTABLE: native },
    })
    // npm did not run the install script: the file is there but is no program.
    const placeholder = launchDeps(programs, { platform: 'win32', files: [native], runs: false })
    expect((await resolveAcpLaunch('claude', placeholder)).env['CLAUDE_CODE_EXECUTABLE']).toBeUndefined()
  })

  test('turns Artifacts on for Claude only, unless the user set it otherwise', async () => {
    const programs: Programs = { node: '/bin/node', claude: '/bin/claude', 'claude-agent-acp': '/bin/claude-agent-acp', 'codex-acp': '/bin/codex-acp' }
    const deps = launchDeps(programs)
    expect((await resolveAcpLaunch('codex', deps)).env['CLAUDE_CODE_ARTIFACT']).toBeUndefined()
    const { getBaseEnv } = deps.gateway
    deps.gateway.getBaseEnv = () => ({ ...getBaseEnv(), CLAUDE_CODE_ARTIFACT: '0' })
    expect((await resolveAcpLaunch('claude', deps)).env['CLAUDE_CODE_ARTIFACT']).toBe('0')
  })

  test('leaves Codex to its adapter unless a CLI was chosen in the settings', async () => {
    const programs: Programs = { node: '/bin/node', codex: '/my/codex', 'codex-acp': '/bin/codex-acp' }
    const own = await resolveAcpLaunch('codex', launchDeps(programs))
    expect(own.env['CODEX_PATH']).toBeUndefined()
    const chosen = await resolveAcpLaunch('codex', launchDeps(programs, { override: true }))
    expect(chosen.env['CODEX_PATH']).toBe('/my/codex')
    // The path in the settings is not on this computer: nothing was found, or another CLI was.
    for (const found of [{ ...programs, codex: undefined }, programs]) {
      const deps = { ...launchDeps(found), hasCodexOverride: () => true }
      expect((await resolveAcpLaunch('codex', deps)).env['CODEX_PATH']).toBeUndefined()
    }
  })

  test('asks the CLIs that speak it themselves', async () => {
    await expect(resolveAcpLaunch('antigravity', launchDeps({ antigravity: '/bin/agy' }))).resolves.toMatchObject({
      command: '/bin/agy',
      args: ['acp'],
    })
    await expect(resolveAcpLaunch('cursor', launchDeps({}))).rejects.toMatchObject({ host: 'cursor' })
  })

  test('knows where npm puts the adapters on Windows', () => {
    expect(ACP_PROGRAMS['codex-acp'].windows.packageEntrypoints('C:\\npm', {} as never)).toEqual([
      'C:\\npm\\node_modules\\@agentclientprotocol\\codex-acp\\dist\\index.js',
    ])
  })
})

/** An agent that answers each method with a fixed result; a missing one is left without an answer. */
function fakeAgent(results: Record<string, unknown>, onKill: () => void): SpawnedProcessHandle {
  const stdout: Array<(text: string) => void> = []
  return {
    onStdout: (callback) => void stdout.push(callback),
    onStderr: () => undefined,
    onExit: () => undefined,
    kill: onKill,
    writeStdin: (line) => {
      const { id, method } = JSON.parse(line) as { id: number; method: string }
      if (method in results) for (const callback of stdout) callback(`${JSON.stringify({ id, result: results[method] })}\n`)
    },
  }
}

describe('checkAcpSetup', () => {
  const ADAPTED: Programs = { node: '/node', claude: '/claude', 'claude-agent-acp': '/adapter' }

  function setUp(
    programs: Programs,
    commands: Record<string, Partial<ExecCaptureResult>>,
    agent: Record<string, unknown> = { initialize: { agentInfo: { version: '0.119.0' } } },
  ) {
    const base = launchDeps(programs)
    const killed = jest.fn()
    const deps: AcpSetupDeps = {
      ...base,
      gateway: {
        ...base.gateway,
        spawnProcess: () => fakeAgent(agent, killed),
        execCapture: (command, args) =>
          Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: false, ...commands[join(command, ...args)] }),
      },
      cwd: '/vault',
      clientVersion: '0.0.0',
    }
    return { deps, killed }
  }

  const states = (items: readonly AcpSetupItem[]) => Object.fromEntries(items.map(({ id, state }) => [id, state]))
  const VERSIONS = { '/node/--version': { stdout: 'v26.15.1\n' }, '/claude/--version': { stdout: '2.1.327 (Claude Code)\n' } }

  test('checks what each agent needs', () => {
    expect(acpSetupItems('claude')).toEqual(['node', 'cli', 'adapter', 'start', 'signIn'])
    expect(acpSetupItems('codex')).toEqual(['node', 'adapter', 'start', 'signIn'])
    expect(acpSetupItems('antigravity')).toEqual(['cli', 'start', 'signIn'])
  })

  test('goes through all of it and stops the agent it started', async () => {
    const { deps, killed } = setUp(ADAPTED, { ...VERSIONS, '/claude/auth/status': { stdout: '{\n  "loggedIn": true\n}' } })
    const changes: string[] = []
    const items = await checkAcpSetup('claude', deps, (now) => changes.push(now.map(({ state }) => state.kind).join(' ')))
    expect(states(items)).toEqual({
      node: { kind: 'ok', version: '26.15.1' },
      cli: { kind: 'ok', version: '2.1.327' },
      adapter: { kind: 'ok', version: '0.119.0' },
      start: { kind: 'ok' },
      signIn: { kind: 'ok' },
    })
    expect(isAcpReady(items)).toBe(true)
    expect(changes[0]).toBe('checking waiting waiting waiting waiting')
    expect(killed).toHaveBeenCalled()
  })

  test('hears what is left of the plan from an agent that knows it only once a conversation is open', async () => {
    const pools = [{ poolId: 'plan', state: 'available', meters: [] }]
    const agent = { initialize: { agentCapabilities: { quota: {} } }, 'quota/status': { pools: [] as unknown[] }, 'session/new': { sessionId: 's' } }
    const { deps, killed } = setUp(ADAPTED, { ...VERSIONS, '/claude/auth/status': { stdout: '{"loggedIn":true}' } }, agent)
    const spawn = deps.gateway.spawnProcess.bind(deps.gateway)
    deps.gateway.spawnProcess = (...args) => {
      const process = spawn(...args)
      return {
        ...process,
        writeStdin: (line) => {
          if (line.includes('session/new')) {
            expect(line).toContain('"persistSession":false')
            agent['quota/status'].pools = pools
          }
          process.writeStdin?.(line)
        },
      }
    }
    const onQuota = jest.fn()
    expect(isAcpReady(await checkAcpSetup('claude', { ...deps, onQuota }))).toBe(true)
    expect(onQuota.mock.calls).toEqual([['claude', { pools }]])
    expect(killed).toHaveBeenCalled()
  })

  test('names all that is missing or too old at once', async () => {
    const { deps } = setUp({ node: '/node', claude: '/claude' }, {
      '/node/--version': { stdout: 'v20.11.0' },
      '/claude/--version': { stdout: '2.1.99 (Claude Code)' },
    })
    const items = await checkAcpSetup('claude', deps)
    expect(states(items)).toEqual({
      node: { kind: 'outdated', version: '20.11.0', required: '22.0.0' },
      cli: { kind: 'outdated', version: '2.1.99', required: '2.1.327' },
      adapter: { kind: 'missing' },
      start: { kind: 'waiting' },
      signIn: { kind: 'waiting' },
    })
    expect(isAcpReady(items)).toBe(false)
  })

  test('shows the words of a program that does not run', async () => {
    const { deps } = setUp(ADAPTED, { ...VERSIONS, '/claude/--version': { code: 1, stderr: 'broken\n' } })
    expect(states(await checkAcpSetup('claude', deps))['cli']).toEqual({ kind: 'failed', message: 'broken' })
  })

  test.each([
    ['unauthenticated', { kind: 'signedOut' }],
    ['not_required', { kind: 'ok' }],
    ['unknown', { kind: 'unknown' }],
  ])('believes an agent that says over ACP it is %s', async (state, expected) => {
    const { deps } = setUp({ node: '/node', 'codex-acp': '/adapter' }, VERSIONS, {
      initialize: { agentCapabilities: { auth: { status: {} } } },
      'auth/status': { state },
    })
    const items = await checkAcpSetup('codex', deps)
    expect(states(items)['signIn']).toEqual(expected)
    // One that cannot say is not held back: the first message will tell.
    expect(isAcpReady(items)).toBe(expected.kind !== 'signedOut')
  })

  test.each([
    ['antigravity', '/cli/login/--status', { code: 0 }, 'ok'],
    ['antigravity', '/cli/login/--status', { code: 1 }, 'signedOut'],
    ['antigravity', '/cli/login/--status', { code: 2 }, 'unknown'],
    ['cursor', '/cli/status', { stdout: 'Logged in as someone' }, 'ok'],
    ['cursor', '/cli/status', { stdout: 'Not logged in' }, 'signedOut'],
    ['cursor', '/cli/status', { stdout: 'hello' }, 'unknown'],
  ] as const)('asks the CLI of %s (%s, %j)', async (host, command, result, expected) => {
    const { deps } = setUp({ [host]: '/cli' }, { '/cli/--version': { stdout: '1.0.0' }, [command]: result })
    expect(states(await checkAcpSetup(host, deps))['signIn'].kind).toBe(expected)
  })

  test('signs in with the agent’s first way, and stops it; also when it is cancelled', async () => {
    const agent = { initialize: { authMethods: [{ id: 'browser', name: 'Browser' }] } }
    const { deps, killed } = setUp({ cursor: '/cli' }, {}, { ...agent, authenticate: {} })
    await signInToAgent('cursor', deps, new AbortController().signal)
    expect(killed).toHaveBeenCalledTimes(1)

    const waiting = setUp({ cursor: '/cli' }, {}, agent)
    const signing = new AbortController()
    const signIn = signInToAgent('cursor', waiting.deps, signing.signal)
    await new Promise((resolve) => setTimeout(resolve, 0))
    signing.abort()
    await expect(signIn).resolves.toBeUndefined()
    expect(waiting.killed).toHaveBeenCalled()
  })

  test('gives up on an agent that does not answer', async () => {
    jest.useFakeTimers()
    try {
      const { deps, killed } = setUp({ cursor: '/cli' }, { '/cli/--version': { stdout: '1.0.0' } }, {})
      const check = checkAcpSetup('cursor', deps)
      await jest.advanceTimersByTimeAsync(60_000)
      expect(states(await check)['start']).toEqual({ kind: 'failed', message: 'The agent did not answer' })
      expect(killed).toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
    }
  })
})
