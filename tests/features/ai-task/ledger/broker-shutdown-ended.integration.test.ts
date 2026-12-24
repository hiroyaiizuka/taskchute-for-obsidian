/**
 * Which terminals a shutdown of the broker says have ended (LEV-563). The real
 * client against a broker that is told when to answer: the real one closes the
 * request after 1.5 s when a process is still going, and takes it again.
 */
import { spawn, type ChildProcess } from 'child_process'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { createServer, type AddressInfo, type Server } from 'net'
import { getTerminalBrokerDescriptorPath, TerminalSessionBrokerClient } from '@/features/ai-task/services/TerminalSessionBroker'
import { answerBrokerProof, deferred, sleep, withTimeout } from '@tests/features/ai-task/brokerTestUtils'
import { describePosix } from '@tests/support/platform'

const TOKEN = 'a'.repeat(64)
const LIMIT = 400
type Answer = 'close' | 'acknowledge' | 'die'

describePosix('the terminals a broker shutdown says have ended (LEV-563)', () => {
  let broker: ChildProcess
  let server: Server
  let descriptorPath: string
  let client: TerminalSessionBrokerClient
  let answer: (request: number) => Answer
  let requests: number
  let named: string[][]

  const shutdown = () => client.shutdown((sessionIds) => named.push(sessionIds))
  /** The last request of a shutdown that gave up may still be on its way, for this long at most. */
  const lastRequestIsOver = () => sleep(LIMIT)

  beforeEach(async () => {
    requests = 0
    named = []
    broker = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], { stdio: 'ignore' })
    const gone = (): void => {
      broker.kill('SIGKILL')
      if (existsSync(descriptorPath)) unlinkSync(descriptorPath)
    }
    server = createServer((socket) => {
      answerBrokerProof(socket, TOKEN)
      socket.on('error', () => undefined)
      let buffer = ''
      socket.on('data', (chunk) => {
        buffer += chunk.toString()
        for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
          const message = JSON.parse(buffer.slice(0, end)) as { op: string; sessionId?: string }
          buffer = buffer.slice(end + 1)
          if (message.op === 'spawn') {
            const { sessionId } = message
            socket.write(`${JSON.stringify({ type: 'attached', sessionId, status: 'running', replay: '', pid: broker.pid })}\n`)
          }
          if (message.op !== 'shutdown') continue
          requests += 1
          const now = answer(requests)
          if (now === 'acknowledge') socket.write(`${JSON.stringify({ type: 'shutdown-ack' })}\n`)
          else socket.destroy()
          if (now !== 'close') gone()
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const identity = `lev563-ended-${process.pid}-${Date.now()}-${Math.random()}`
    descriptorPath = getTerminalBrokerDescriptorPath(identity)
    const { port } = server.address() as AddressInfo
    writeFileSync(descriptorPath, JSON.stringify({ version: 2, port, token: TOKEN, pid: broker.pid }), { mode: 0o600 })
    client = new TerminalSessionBrokerClient({ identity, shutdownTimeoutMs: LIMIT })
    const attached = deferred<void>()
    client.start('terminal-1', { command: '/bin/sh', args: [], stdinMode: 'pipe' }, '/tmp/none.log', undefined, {
      onData: () => undefined,
      onExit: () => undefined,
      onAttached: () => attached.resolve(),
    })
    await withTimeout(attached.promise)
  })

  afterEach(async () => {
    client.detach()
    broker.kill('SIGKILL')
    if (existsSync(descriptorPath)) unlinkSync(descriptorPath)
    await new Promise((resolve) => server.close(resolve))
  })

  test('closed before its processes were gone, it is asked again until it says they are', async () => {
    answer = (request) => (request < 3 ? 'close' : 'acknowledge')
    await shutdown()
    expect(named).toEqual([['terminal-1']])
    expect(requests).toBe(3)
  })

  test('a broker that is gone without a word names none, however well the shutdown went', async () => {
    answer = (request) => (request < 2 ? 'close' : 'die')
    await shutdown()
    expect(named).toEqual([])
  })

  test('the terminals of an earlier broker are not among those a later one says have ended', async () => {
    answer = () => 'close'
    await expect(shutdown()).rejects.toThrow()
    await lastRequestIsOver()
    const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8')) as object
    broker.kill('SIGKILL')
    broker = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], { stdio: 'ignore' })
    writeFileSync(descriptorPath, JSON.stringify({ ...descriptor, pid: broker.pid }))
    answer = () => 'acknowledge'
    await shutdown()
    expect(named).toEqual([[]])
  })

  test('one that never says so is not waited for any longer, and a later shutdown still names them', async () => {
    answer = () => 'close'
    const started = Date.now()
    await expect(shutdown()).rejects.toThrow('Terminal broker shutdown remains unconfirmed')
    expect(Date.now() - started).toBeLessThan(LIMIT * 1.75)
    await lastRequestIsOver()
    expect(named).toEqual([])
    answer = () => 'acknowledge'
    await shutdown()
    expect(named).toEqual([['terminal-1']])
  })
})
