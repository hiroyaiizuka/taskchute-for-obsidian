import * as path from 'path'
import { antigravityAgent } from '@/features/ai-task/agents/antigravity'
import { NodeProcessGateway } from '@/features/ai-task/services/NodeProcessGateway'
import {
  FIXTURES_DIR,
  createRecordingGraceTimer,
  createSpyGateway,
  prepareFixture,
  runDispatcherToCompletion,
} from './dispatcherTestUtils'

const FIXTURE = path.join(FIXTURES_DIR, 'fake-agy.js')

describe('Antigravity headless dispatcher', () => {
  let restorePath: () => void

  beforeAll(() => {
    restorePath = prepareFixture(FIXTURE)
  })

  afterAll(() => {
    restorePath()
  })

  describe('argv construction (spawn spy)', () => {
    test('attaches prompt via -p= before --output-format stream-json so flag-like prompts cannot be misinterpreted', () => {
      const gateway = createSpyGateway()
      const dispatcher = antigravityAgent.createDispatcher(gateway, createRecordingGraceTimer())

      dispatcher.start(
        {
          binaryPath: '/fake/bin/agy',
          prompt: '- bullet prompt starting with dash',
          cwd: '/some/project',
          extraArgs: ['--mode', 'auto', '--model=gemini-4-neon', '--effort', 'high'],
        },
        { onEvent: () => undefined, onExit: () => undefined },
      )

      const request = gateway.spawnMock.mock.calls[0][0]
      expect(request.command).toBe('/fake/bin/agy')
      expect(request.args).toEqual([
        '-p=- bullet prompt starting with dash',
        '--output-format',
        'stream-json',
        '--mode',
        'auto',
        '--model=gemini-4-neon',
        '--effort',
        'high',
      ])
      expect(request.cwd).toBe('/some/project')
    })

    test.each([
      '-h',
      '--help',
      '--dangerously-skip-permissions',
      '- bullet',
      'a=b',
    ])('safely binds prompt %j with -p=<prompt>', (prompt) => {
      const gateway = createSpyGateway()
      const dispatcher = antigravityAgent.createDispatcher(gateway, createRecordingGraceTimer())

      dispatcher.start(
        { binaryPath: 'agy', prompt },
        { onEvent: () => undefined, onExit: () => undefined },
      )

      expect(gateway.spawnMock.mock.calls[0][0].args).toEqual([
        `-p=${prompt}`,
        '--output-format',
        'stream-json',
      ])
    })

    test('includes --resume=<id> for follow-ups and ignores empty resumeSessionId', () => {
      const gateway = createSpyGateway()
      const dispatcher = antigravityAgent.createDispatcher(gateway, createRecordingGraceTimer())
      const callbacks = { onEvent: () => undefined, onExit: () => undefined }

      dispatcher.start(
        { binaryPath: 'agy', prompt: 'follow up', resumeSessionId: 'conv-123' },
        callbacks,
      )
      dispatcher.start(
        { binaryPath: 'agy', prompt: 'fresh', resumeSessionId: '' },
        callbacks,
      )

      expect(gateway.spawnMock.mock.calls[0][0].args).toEqual([
        '-p=follow up',
        '--output-format',
        'stream-json',
        '--resume=conv-123',
      ])
      expect(gateway.spawnMock.mock.calls[1][0].args).toEqual([
        '-p=fresh',
        '--output-format',
        'stream-json',
      ])
    })
  })

  describe('real child process (fake-agy.js)', () => {
    test('streams init, assistant text, tool use/result, and a successful result', async () => {
      const { events, outcome } = await runDispatcherToCompletion(
        antigravityAgent.createDispatcher(new NodeProcessGateway()),
        { binaryPath: FIXTURE, prompt: 'say hello' },
      )

      expect(outcome.status).toBe('succeeded')
      expect(events).toEqual([
        { kind: 'init', sessionId: 'fake-agy-session', model: 'gemini-4-neon' },
        { kind: 'assistant-text', text: 'Hello from fake agy' },
        { kind: 'tool-use', toolName: 'run_command', input: { command: 'echo hi' } },
        { kind: 'tool-result', text: 'hi\n', isError: false },
        {
          kind: 'result',
          subtype: 'success',
          isError: false,
          numTurns: 2,
          text: 'Hello from fake agy\n',
        },
      ])
    })

    test('continues the same conversation on follow-up', async () => {
      const { events, outcome } = await runDispatcherToCompletion(
        antigravityAgent.createDispatcher(new NodeProcessGateway()),
        { binaryPath: FIXTURE, prompt: 'next step', resumeSessionId: 'earlier-conv' },
      )

      expect(outcome.status).toBe('succeeded')
      expect(events[0]).toEqual({
        kind: 'init',
        sessionId: 'earlier-conv',
        model: 'gemini-4-neon',
      })
      expect(events).toContainEqual({
        kind: 'assistant-text',
        text: 'Follow-up from fake agy',
      })
    })

    test('propagates CLI error result on failure', async () => {
      const { events, outcome } = await runDispatcherToCompletion(
        antigravityAgent.createDispatcher(new NodeProcessGateway()),
        { binaryPath: FIXTURE, prompt: 'p', extraArgs: ['--fail-run'] },
      )

      expect(outcome.status).toBe('failed')
      expect(outcome.exitCode).toBe(1)
      expect(events).toContainEqual({
        kind: 'result',
        subtype: 'error',
        isError: true,
        numTurns: 0,
        text: 'Authentication required',
      })
    })

    test('flushes partial ACTIVE agent_response text when process exits before DONE', async () => {
      const { events, outcome } = await runDispatcherToCompletion(
        antigravityAgent.createDispatcher(new NodeProcessGateway()),
        { binaryPath: FIXTURE, prompt: 'p', extraArgs: ['--partial-exit'] },
      )

      expect(outcome.status).toBe('succeeded')
      expect(events).toEqual([
        { kind: 'init', sessionId: 'agy-partial-session', model: 'gemini-4-neon' },
        { kind: 'assistant-text', text: 'Partial sunlight.' },
      ])
    })
  })
})
