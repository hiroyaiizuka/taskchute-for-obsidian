import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import type { AiRunSessionSnapshot } from '@/features/ai-task/services/AiRunSessionStateStore'
import { AiTaskManager, type AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import { BrokerTerminalDispatcher } from '@/features/ai-task/services/dispatchers/BrokerTerminalDispatcher'
import type { ProcessGateway, SpawnProcessRequest } from '@/features/ai-task/services/NodeProcessGateway'
import { TerminalSessionBrokerClient } from '@/features/ai-task/services/TerminalSessionBroker'
import type { AiTaskHost } from '@/features/ai-task/types'
import { describePosix } from '@tests/support/platform'
import { deferred, isAlive, sleep, waitUntil, withTimeout } from './brokerTestUtils'

/**
 * Up to 3.1 an AI ran in a terminal of the broker. After an update its
 * terminals have no screen and are ended, in the broker that also holds the
 * plain terminals and starts the next ones.
 */
describePosix('the terminals that a release before the chats left', () => {
  jest.setTimeout(120_000)

  const spawn = (): SpawnProcessRequest => ({
    command: '/bin/sh',
    args: ['-c', 'printf "PID:$$\\n"; while IFS= read -r line; do :; done'],
    env: { ...process.env },
    stdinMode: 'pipe',
  })

  const saved = (id: string, host: AiTaskHost | 'shell'): AiRunSessionSnapshot => ({
    record: {
      id,
      taskPath: host === 'shell' ? '' : 'TaskChute/Task/AI task.md',
      taskName: id,
      host,
      mode: 'terminal',
      status: 'running',
      startedAt: 1_000,
      terminalSessionId: id,
      events: [],
    },
    extraArgs: [],
  })

  test("the AI's ends, the shell's goes on, and a new terminal starts", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'taskchute-earlier-release-'))
    const identity = `earlier-release-${process.pid}-${Date.now()}`
    // As the windows of one vault do: the newer one takes the broker over.
    const client = (rendererLeaseGeneration: number) => {
      const lease = [`${identity}-${rendererLeaseGeneration}`, 'taskchute-plus-ai-terminal', rendererLeaseGeneration] as const
      const [rendererLeaseToken, rendererLeaseOwnerId] = lease
      const created = new TerminalSessionBrokerClient({ identity, rendererLeaseToken, rendererLeaseOwnerId, rendererLeaseGeneration })
      return { created, holdsLease: created.setRendererLeaseToken(...lease) }
    }
    const before = client(1).created
    const pidOf = async (id: string): Promise<number> => {
      const pid = deferred<number>()
      before.start(id, spawn(), join(dir, `${id}.log`), undefined, {
        onData: (data) => {
          const said = /PID:(\d+)/u.exec(data)
          if (said) pid.resolve(Number(said[1]))
        },
        onExit: () => undefined,
      })
      return withTimeout(pid.promise)
    }
    let manager: AiTaskManager | undefined
    try {
      const agent = await pidOf('agent')
      const shell = await pidOf('shell')
      before.detach()

      const gateway = {
        getShellPath: () => '/bin/sh',
        buildPtyCommand: spawn,
        getBaseEnv: () => ({ ...process.env }),
      } as unknown as ProcessGateway
      manager = new AiTaskManager({
        app: { vault: { cachedRead: () => Promise.resolve('') }, metadataCache: { getFileCache: () => null } },
        dispatchers: {},
        binaryLocator: { resolve: () => Promise.resolve('/bin/sh') },
        logWriter: { writeRunLog: () => Promise.resolve(undefined), pruneOldLogs: () => Promise.resolve() },
        sessionState: {
          load: () => [saved('agent', 'claude'), saved('shell', 'shell')],
          scheduleSave: () => undefined,
          saveNow: () => undefined,
          flush: () => undefined,
        },
        chat: { createConversation: jest.fn(), quietFolder: jest.fn(), checkSetup: jest.fn(), signIn: jest.fn() },
        terminal: {
          dispatcher: new BrokerTerminalDispatcher(gateway, client(2).created),
          isSupported: () => true,
          getShellPath: () => '/bin/sh',
          makeTempFilePath: (name: string) => join(dir, `${name}.log`),
          readAndDeleteFile: () => Promise.resolve(''),
        },
      } as unknown as AiTaskManagerDeps)

      await waitUntil(() => !isAlive(agent), 'the terminal of the AI ended')
      // Whatever ended the AI's terminal has had the time to end the others.
      await sleep(1_000)
      expect(isAlive(shell)).toBe(true)
      expect(manager.getRun('shell')?.status).toBe('running')

      const { id } = manager.startShellSession()
      let output = ''
      manager.onTerminalData(id, (chunk) => {
        output += chunk
      })
      await waitUntil(() => output.includes('PID:') || manager?.getRun(id)?.status === 'failed', 'the new terminal started or failed')
      expect(manager.getRun(id)?.errorMessage).toBeUndefined()
      expect(manager.getRun(id)?.status).toBe('running')
    } finally {
      manager?.prepareForRendererReload()
      const last = client(3)
      await last.holdsLease.then(() => last.created.shutdown()).catch(() => undefined)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
