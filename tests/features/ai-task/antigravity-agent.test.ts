import { TFile, addIcon } from 'obsidian'
import { antigravityAgent, parseAntigravityModels } from '@/features/ai-task/agents/antigravity'
import { listAiAgents } from '@/features/ai-task/agents'
import {
  buildReasoningArgs,
  getAvailableReasoningModes,
  isSafeAiModelId,
} from '@/features/ai-task/config/AiTaskAdvancedOptions'
import { decodeAiTaskArgs, resolveAiTaskRunArgs } from '@/features/ai-task/config/AiTaskArgsCodec'
import {
  getEnabledAiHosts,
  listModalAiAgents,
  resolveDefaultAiHost,
  toggleEnabledAiHost,
} from '@/features/ai-task/config/enabledAgents'
import { AiTaskEditService } from '@/features/ai-task/services/AiTaskEditService'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import {
  BinaryLocator,
  WHICH_TIMEOUT_MS,
  type BinaryLocatorGateway,
} from '@/features/ai-task/services/BinaryLocator'
import type { ExecCaptureResult } from '@/features/ai-task/services/NodeProcessGateway'
import { EVENT_TEXT_LIMIT } from '@/features/ai-task/services/streams/StreamJsonParser'
import {
  createAntigravityStreamParser,
  parseAntigravityLine,
} from '@/features/ai-task/services/streams/antigravityStream'
import { buildTerminalArgs } from '@/features/ai-task/services/TerminalArguments'
import { programNameFromArgs } from '@/features/ai-task/services/terminal-title/foregroundSnapshot'
import {
  antigravitySessions,
  parseAntigravityWorkspaceUri,
} from '@/features/ai-task/sessions/antigravitySessions'
import type { SessionFileSystem } from '@/features/ai-task/sessions/AgentSessionTypes'
import { aiAgentIconId, renderAiAgentIcon, toObsidianIconContent } from '@/features/ai-task/ui/agentIcons'

const ok = (stdout = ''): ExecCaptureResult => ({ code: 0, stdout, stderr: '', timedOut: false })
const miss: ExecCaptureResult = { code: 1, stdout: '', stderr: '', timedOut: false }

describe('Antigravity CLI (agy) agent', () => {
  describe('interactive terminal args', () => {
    test('uses -i=<prompt> for a non-empty prompt (including flag-like and equals prompts) and omits it when empty', () => {
      expect(buildTerminalArgs(['--mode', 'auto'], 'Review PR', 'antigravity')).toEqual([
        '--mode',
        'auto',
        '-i=Review PR',
      ])
      for (const prompt of [
        '-h',
        '--help',
        '--dangerously-skip-permissions',
        '- bullet',
        'a=b',
      ]) {
        expect(buildTerminalArgs(['--mode', 'auto'], prompt, 'antigravity')).toEqual([
          '--mode',
          'auto',
          `-i=${prompt}`,
        ])
      }
      expect(buildTerminalArgs(['--mode', 'auto'], '', 'antigravity')).toEqual([
        '--mode',
        'auto',
      ])
    })

    test('keeps -- separator for other hosts and when host is omitted', () => {
      expect(buildTerminalArgs(['--permission-mode', 'auto'], 'Hello', 'claude')).toEqual([
        '--permission-mode',
        'auto',
        '--',
        'Hello',
      ])
      expect(buildTerminalArgs(['--approve-for-me'], 'Hello')).toEqual([
        '--approve-for-me',
        '--',
        'Hello',
      ])
    })
  })

  describe('exec modes, models, and reasoning effort', () => {
    test('encodes and decodes all 3 exec modes, --model, and --effort forms', () => {
      expect(antigravityAgent.execModes).toEqual({
        manual: [],
        auto: ['--mode', 'auto'],
        'skip-permissions': ['--dangerously-skip-permissions'],
      })

      expect(
        decodeAiTaskArgs(
          'antigravity',
          ['--mode', 'auto', '--model=gemini-4-neon', '--effort', 'high'],
          isSafeAiModelId,
        ),
      ).toEqual({
        execModeId: 'auto',
        execModeTokens: ['--mode', 'auto'],
        trustFolder: false,
        modelId: 'gemini-4-neon',
        reasoningMode: 'specified',
        reasoningBudget: 'high',
        passthroughArgs: [],
      })

      expect(
        decodeAiTaskArgs(
          'antigravity',
          ['--dangerously-skip-permissions', '--model', 'gemini-4-carbon', '--effort=xhigh'],
          isSafeAiModelId,
        ),
      ).toEqual({
        execModeId: 'skip-permissions',
        execModeTokens: ['--dangerously-skip-permissions'],
        trustFolder: false,
        modelId: 'gemini-4-carbon',
        reasoningMode: 'specified',
        reasoningBudget: 'xhigh',
        passthroughArgs: [],
      })

      expect(buildReasoningArgs('antigravity', 'specified', 'medium')).toEqual([
        '--effort',
        'medium',
      ])
      expect(buildReasoningArgs('antigravity', 'automatic', 'medium')).toEqual([])
      expect(
        getAvailableReasoningModes('antigravity', 'gemini-4-neon', {
          levels: ['low', 'medium', 'high', 'xhigh'],
        }),
      ).toEqual(['automatic', 'specified'])
      expect(
        getAvailableReasoningModes('antigravity', 'gemini-pro-orchestrator-neon', {
          levels: [],
        }),
      ).toEqual(['automatic'])

      // Skip-permissions downgrades to --mode auto when disallowed on this device.
      const resolved = resolveAiTaskRunArgs(
        'antigravity',
        ['--dangerously-skip-permissions', '--model=gemini-4-neon', '--effort', 'high'],
        { allowSkipPermissions: false },
      )
      expect(resolved.skipPermissionsDowngraded).toBe(true)
      expect(resolved.args).toEqual(['--mode', 'auto', '--model=gemini-4-neon', '--effort', 'high'])
    })

    test('parses agy models output with TTY spinners and piped tabs, collapsing effort variants', () => {
      const ttyOutput = [
        '⠋ Fetching available models...\r⠙ Fetching available models...\r',
        'gemini-4-neon-high             Gemini 4 Neon (High)',
        'gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)',
        'gemini-4-neon-medium           Gemini 4 Neon (Medium)',
        'gemini-4-neon-low              Gemini 4 Neon (Low)',
        'gemini-4-carbon-medium         Gemini 4 Carbon (Medium)',
        'gemini-pro-orchestrator-neon   Orchestrator (Neon)',
      ].join('\n')

      expect(parseAntigravityModels(ttyOutput)).toEqual([
        {
          id: 'gemini-4-neon',
          label: 'Gemini 4 Neon',
          reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
        },
        {
          id: 'gemini-4-carbon',
          label: 'Gemini 4 Carbon',
          reasoningLevels: ['medium'],
        },
        {
          id: 'gemini-pro-orchestrator-neon',
          label: 'Orchestrator (Neon)',
          reasoningLevels: [],
        },
      ])

      const pipedOutput = [
        'Fetching available models...',
        'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
        'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)',
      ].join('\n')
      expect(parseAntigravityModels(pipedOutput)).toEqual([
        {
          id: 'gemini-4-hydrogen',
          label: 'Gemini 4 Hydrogen',
          reasoningLevels: ['low', 'high'],
        },
      ])

      expect(() => parseAntigravityModels('Fetching available models...\n')).toThrow()
    })
  })

  describe('BinaryLocator detection', () => {
    test('detects ~/.gemini/bin/agy on POSIX and respects manual aiTaskAntigravityPath override', async () => {
      const existing = new Set(['/Users/tester/.gemini/bin/agy', '/custom/bin/agy'])
      const gateway: BinaryLocatorGateway = {
        execCapture: jest.fn((cmd: string, args: string[]) => {
          if (cmd === '/bin/test' && args[0] === '-x') {
            return Promise.resolve(existing.has(args[1]) ? ok() : miss)
          }
          return Promise.resolve(miss)
        }),
        getShellPath: () => '/bin/zsh',
        getBaseEnv: () => ({ HOME: '/Users/tester', PATH: '/usr/bin' }),
        getPlatform: () => 'darwin',
        isFile: jest.fn((candidate: string) => Promise.resolve(existing.has(candidate))),
        primeLoginShellPath: jest.fn(async () => undefined),
      }

      let overridePath = ''
      const locator = new BinaryLocator(gateway, () => ({
        aiTaskAntigravityPath: overridePath,
      }))

      const detected = await locator.resolve('antigravity')
      expect(detected.executable).toBe('/Users/tester/.gemini/bin/agy')
      expect(detected.source).toBe('known-location')
      expect(detected.packageManager).toBe('native')

      overridePath = '/custom/bin/agy'
      locator.invalidateCache('antigravity')
      const overridden = await locator.resolve('antigravity')
      expect(overridden.executable).toBe('/custom/bin/agy')
      expect(overridden.source).toBe('manual-override')
    })

    test('detects Windows native agy.exe under ~/.gemini/bin or via where.exe', async () => {
      const winBin = 'C:\\Users\\tester\\.gemini\\bin\\agy.exe'
      const execCapture = jest.fn((command: string, args: string[]) =>
        Promise.resolve(
          command === 'where.exe' && args[0] === 'agy' ? miss : miss,
        ),
      )
      const gateway: BinaryLocatorGateway = {
        execCapture,
        getShellPath: () => 'C:\\Windows\\System32\\cmd.exe',
        getBaseEnv: () => ({
          USERPROFILE: 'C:\\Users\\tester',
          LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
        }),
        getPlatform: () => 'win32',
        isFile: jest.fn((candidate: string) => Promise.resolve(candidate === winBin)),
        primeLoginShellPath: jest.fn(async () => undefined),
      }
      const locator = new BinaryLocator(gateway, () => ({}))
      const spec = await locator.resolve('antigravity')
      expect(execCapture).toHaveBeenCalledWith('where.exe', ['agy'], WHICH_TIMEOUT_MS)
      expect(spec.executable).toBe(winBin)
      // homeBinDirs marks ~/.gemini/bin as Antigravity's own installer folder.
      expect(spec.packageManager).toBe('native')
    })
  })

  describe('frontmatter & edit service', () => {
    test('reads and writes ai_task_host: antigravity', async () => {
      expect(
        readAiTaskConfig({
          ai_task: true,
          ai_task_host: 'antigravity',
          ai_task_args: ['--mode', 'auto'],
        }),
      ).toEqual({
        host: 'antigravity',
        args: ['--mode', 'auto'],
        cwd: undefined,
      })

      let content = '---\ntags:\n  - task\n---\n\n# Task\n'
      const file = new TFile()
      file.path = 'Tasks/Antigravity.md'
      const app = {
        vault: {
          read: jest.fn(async () => content),
          cachedRead: jest.fn(async () => content),
          modify: jest.fn(async (_f: TFile, next: string) => {
            content = next
          }),
        },
      }
      const service = new AiTaskEditService(app as never)
      await service.save(file, undefined, {
        host: 'antigravity',
        args: ['--mode', 'auto', '--model=gemini-4-neon'],
        prompt: 'Analyze logs',
      })
      expect(content).toContain('ai_task_host: antigravity')
      expect(content).toContain('--mode')
      expect(content).toContain('auto')
    })
  })

  describe('stream-json parser (parseAntigravityLine)', () => {
    test('parses init, step_update (user_input, thinking, agent_response, tool ACTIVE/DONE), and result', () => {
      expect(
        parseAntigravityLine(
          JSON.stringify({
            event: 'init',
            conversation_id: 'conv-1',
            init: { model: 'gemini-4-neon', cwd: '/repo' },
          }),
        ),
      ).toEqual([{ kind: 'init', sessionId: 'conv-1', model: 'gemini-4-neon' }])

      expect(
        parseAntigravityLine(
          JSON.stringify({
            event: 'step_update',
            step_update: { step_type: 'user_input', state: 'DONE' },
          }),
        ),
      ).toEqual([])

      expect(
        parseAntigravityLine(
          JSON.stringify({
            event: 'step_update',
            step_update: { step_type: 'thinking', state: 'ACTIVE' },
          }),
        ),
      ).toEqual([])

      expect(
        parseAntigravityLine(
          JSON.stringify({
            event: 'step_update',
            step_update: {
              step_type: 'agent_response',
              state: 'ACTIVE',
              text_delta: 'Hello!',
            },
          }),
        ),
      ).toEqual([{ kind: 'assistant-text', text: 'Hello!' }])

      // Whitespace-only trailing delta is suppressed.
      expect(
        parseAntigravityLine(
          JSON.stringify({
            event: 'step_update',
            step_update: {
              step_type: 'agent_response',
              state: 'DONE',
              text_delta: '\n',
            },
          }),
        ),
      ).toEqual([])

      expect(
        parseAntigravityLine(
          JSON.stringify({
            event: 'step_update',
            step_update: {
              step_type: 'tool',
              state: 'ACTIVE',
              tool_name: 'run_command',
              tool_info: { name: 'run_command', parameters: { command: 'ls' } },
            },
          }),
        ),
      ).toEqual([
        { kind: 'tool-use', toolName: 'run_command', input: { command: 'ls' } },
      ])

      expect(
        parseAntigravityLine(
          JSON.stringify({
            event: 'step_update',
            step_update: {
              step_type: 'tool',
              state: 'DONE',
              tool_name: 'run_command',
              tool_info: { name: 'run_command', output: 'file.txt\n' },
            },
          }),
        ),
      ).toEqual([{ kind: 'tool-result', text: 'file.txt\n', isError: false }])

      expect(
        parseAntigravityLine(
          JSON.stringify({
            event: 'step_update',
            step_update: {
              step_type: 'tool',
              state: 'DONE',
              tool_name: 'run_command',
              tool_info: { name: 'run_command', error: 'permission denied' },
            },
          }),
        ),
      ).toEqual([{ kind: 'tool-result', text: 'permission denied', isError: true }])

      expect(
        parseAntigravityLine(
          JSON.stringify({
            event: 'result',
            result: {
              conversation_id: 'conv-1',
              status: 'SUCCESS',
              response: 'Hello!\n',
              num_turns: 3,
            },
          }),
        ),
      ).toEqual([
        {
          kind: 'result',
          subtype: 'success',
          isError: false,
          numTurns: 3,
          text: 'Hello!\n',
        },
      ])

      expect(
        parseAntigravityLine(
          JSON.stringify({
            event: 'result',
            result: {
              conversation_id: 'conv-1',
              status: 'ERROR',
              response: '',
              error: 'rate limit',
              num_turns: 0,
            },
          }),
        ),
      ).toEqual([
        {
          kind: 'result',
          subtype: 'error',
          isError: true,
          numTurns: 0,
          text: 'rate limit',
        },
      ])

      expect(parseAntigravityLine(JSON.stringify({ event: 'heartbeat' }))).toEqual([
        { kind: 'raw', text: '[unhandled] heartbeat' },
      ])
      expect(parseAntigravityLine('plain stderr text')).toEqual([
        { kind: 'raw', text: 'plain stderr text' },
      ])
    })

    test('createAntigravityStreamParser coalesces chunked text_delta fragments including spaces and paragraph breaks', () => {
      const parser = createAntigravityStreamParser()
      const deltaLine = (stepIndex: number, state: string, textDelta: string) =>
        JSON.stringify({
          event: 'step_update',
          step_update: {
            step_index: stepIndex,
            state,
            step_type: 'agent_response',
            text_delta: textDelta,
          },
        })

      // Mid-word split, standalone space, and paragraph break all coalesce into one event.
      expect(parser.parseLine(deltaLine(3, 'ACTIVE', 'Curious cats'))).toEqual([])
      expect(parser.parseLine(deltaLine(3, 'ACTIVE', ' '))).toEqual([])
      expect(parser.parseLine(deltaLine(3, 'ACTIVE', 'quietly nap in warm sunli'))).toEqual([])
      expect(parser.parseLine(deltaLine(3, 'ACTIVE', 'ght.'))).toEqual([])
      expect(parser.parseLine(deltaLine(3, 'ACTIVE', '\n\n'))).toEqual([])
      expect(parser.parseLine(deltaLine(3, 'ACTIVE', 'Second paragraph.'))).toEqual([])
      expect(parser.parseLine(deltaLine(3, 'DONE', '\n'))).toEqual([
        {
          kind: 'assistant-text',
          text: 'Curious cats quietly nap in warm sunlight.\n\nSecond paragraph.',
        },
      ])

      // Whitespace-only step emits nothing.
      expect(parser.parseLine(deltaLine(4, 'ACTIVE', '   '))).toEqual([])
      expect(parser.parseLine(deltaLine(4, 'DONE', '\n'))).toEqual([])

      // Step change or another event flushes an in-progress ACTIVE step in order.
      expect(parser.parseLine(deltaLine(5, 'ACTIVE', 'Before tool'))).toEqual([])
      expect(
        parser.parseLine(
          JSON.stringify({
            event: 'step_update',
            step_update: {
              step_index: 6,
              state: 'ACTIVE',
              step_type: 'tool',
              tool_name: 'read_file',
              tool_info: { name: 'read_file', parameters: { path: 'a.md' } },
            },
          }),
        ),
      ).toEqual([
        { kind: 'assistant-text', text: 'Before tool' },
        { kind: 'tool-use', toolName: 'read_file', input: { path: 'a.md' } },
      ])

      // Partial ACTIVE step at EOF is preserved via flush().
      expect(parser.parseLine(deltaLine(7, 'ACTIVE', 'Unfinished '))).toEqual([])
      expect(parser.parseLine(deltaLine(7, 'ACTIVE', 'reply'))).toEqual([])
      expect(parser.flush?.()).toEqual([{ kind: 'assistant-text', text: 'Unfinished reply' }])
      expect(parser.flush?.()).toEqual([])
    })

    test('createAntigravityStreamParser bounds buffered text_delta memory to EVENT_TEXT_LIMIT', () => {
      const parser = createAntigravityStreamParser()
      const chunk = 'a'.repeat(EVENT_TEXT_LIMIT / 2)
      for (let i = 0; i < 4; i += 1) {
        expect(
          parser.parseLine(
            JSON.stringify({
              event: 'step_update',
              step_update: {
                step_index: 1,
                state: 'ACTIVE',
                step_type: 'agent_response',
                text_delta: i === 3 ? `${chunk}TAIL` : chunk,
              },
            }),
          ),
        ).toEqual([])
      }
      const events = parser.parseLine(
        JSON.stringify({
          event: 'step_update',
          step_update: {
            step_index: 1,
            state: 'DONE',
            step_type: 'agent_response',
            text_delta: '\n',
          },
        }),
      )
      expect(events).toHaveLength(1)
      expect(events[0].kind).toBe('assistant-text')
      if (events[0].kind === 'assistant-text') {
        expect(events[0].text).toContain('chars truncated]')
        expect(events[0].text.endsWith('TAIL')).toBe(true)
        expect(events[0].text.length).toBeLessThan(EVENT_TEXT_LIMIT + 100)
      }
    })

    test('falls back to non-delta content/text on completed agent_response steps without duplicating deltas', () => {
      const parser = createAntigravityStreamParser()

      expect(
        parser.parseLine(
          JSON.stringify({
            event: 'step_update',
            step_update: {
              step_index: 1,
              state: 'DONE',
              step_type: 'agent_response',
              content: 'Final non-delta reply\n',
            },
          }),
        ),
      ).toEqual([{ kind: 'assistant-text', text: 'Final non-delta reply' }])

      expect(
        parser.parseLine(
          JSON.stringify({
            event: 'step_update',
            step_update: {
              step_index: 2,
              state: 'DONE',
              step_type: 'agent_response',
              text: 'Plain text fallback',
            },
          }),
        ),
      ).toEqual([{ kind: 'assistant-text', text: 'Plain text fallback' }])

      // When deltas already arrived, a DONE event with `content` must not duplicate text.
      expect(
        parser.parseLine(
          JSON.stringify({
            event: 'step_update',
            step_update: {
              step_index: 3,
              state: 'ACTIVE',
              step_type: 'agent_response',
              text_delta: 'Streamed text',
            },
          }),
        ),
      ).toEqual([])
      expect(
        parser.parseLine(
          JSON.stringify({
            event: 'step_update',
            step_update: {
              step_index: 3,
              state: 'DONE',
              step_type: 'agent_response',
              content: 'Streamed text',
            },
          }),
        ),
      ).toEqual([{ kind: 'assistant-text', text: 'Streamed text' }])

      // Standalone parseAntigravityLine also handles non-delta DONE payloads.
      expect(
        parseAntigravityLine(
          JSON.stringify({
            event: 'step_update',
            step_update: {
              step_index: 4,
              state: 'DONE',
              step_type: 'agent_response',
              content: 'Standalone content\n',
            },
          }),
        ),
      ).toEqual([{ kind: 'assistant-text', text: 'Standalone content' }])
      expect(
        parseAntigravityLine(
          JSON.stringify({
            event: 'step_update',
            step_update: {
              step_index: 5,
              state: 'ACTIVE',
              step_type: 'agent_response',
              content: 'Ignored while active',
            },
          }),
        ),
      ).toEqual([])
    })
  })

  describe('sessions (antigravitySessions)', () => {
    const SESSION_ID = '11111111-2222-3333-4444-555555555555'

    test('lists, summarizes, searches, and builds resumeArgs safely', async () => {
      const transcript = [
        JSON.stringify({
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          content: '<USER_REQUEST>\nSummarize this repository\n</USER_REQUEST>',
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          source: 'MODEL',
          content: 'Here is the summary.',
        }),
      ].join('\n')

      const fs: SessionFileSystem = {
        homeDirectory: () => '/Users/tester',
        listEntries: async (dir) =>
          dir === '/Users/tester/.gemini/antigravity-cli/brain'
            ? [
                { name: SESSION_ID, isFile: false, isDirectory: true },
                { name: 'not-a-uuid', isFile: false, isDirectory: true },
              ]
            : [],
        stat: async (p) =>
          p.endsWith('transcript.jsonl')
            ? { size: transcript.length, mtimeMs: 1700000000000, isDirectory: false }
            : null,
        readRange: async () => transcript,
        readSqliteTable: async (_path, table) => {
          const map = new Map<string, string>()
          if (table.value === 'workspace_uris') {
            map.set(SESSION_ID, JSON.stringify(['file:///Users/tester/my-vault']))
          } else if (table.value === 'title') {
            map.set(SESSION_ID, 'Repo summary')
          } else if (table.value === 'preview') {
            map.set(SESSION_ID, 'Summarize this repository')
          } else if (table.value === 'last_modified_time') {
            map.set(SESSION_ID, '2026-12-01T12:00:00Z')
          }
          return map
        },
      }

      const files = await antigravitySessions.listFiles(fs)
      expect(files).toHaveLength(1)
      expect(files[0].id).toBe(SESSION_ID)

      const summary = await antigravitySessions.summarize(fs, files[0])
      expect(summary).toEqual({
        host: 'antigravity',
        id: SESSION_ID,
        path: files[0].path,
        cwd: '/Users/tester/my-vault',
        title: 'Repo summary',
        firstText: 'Summarize this repository',
        lastText: 'Here is the summary.',
      })
      expect(await antigravitySessions.lastMessageAt(fs, files[0])).toBe(Date.parse('2026-12-01T12:00:00Z'))

      const fullText = await antigravitySessions.conversationText?.(fs, files[0])
      expect(fullText).toContain('Summarize this repository')
      expect(fullText).toContain('Here is the summary.')
      expect(antigravitySessions.resumeArgs(SESSION_ID)).toEqual([`--resume=${SESSION_ID}`])
      expect(() => antigravitySessions.resumeArgs('../evil')).toThrow()
    })

    test('preserves <-leading prompts inside <USER_REQUEST>, skips Reason Network blocks, prefers transcript_full.jsonl, and caches SQLite reads', async () => {
      const SESSION_ID_2 = '66666666-7777-8888-9999-aaaaaaaaaaaa'
      const compactTranscript = [
        JSON.stringify({
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          content:
            '<USER_REQUEST>\nReason Network: you are levers/test.\n</USER_REQUEST>\n<USER_REQUEST>\n<div class="hero">Fix alignment</div>\n</USER_REQUEST>',
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          source: 'MODEL',
          content: 'Short compact reply',
        }),
      ].join('\n')
      const fullTranscript = [
        JSON.stringify({
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          content: '<USER_REQUEST>\n<div class="hero">Fix alignment</div>\n</USER_REQUEST>',
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          source: 'MODEL',
          content: 'Full untruncated explanation with secret-needle-term.',
        }),
      ].join('\n')

      const readSqliteTable = jest.fn(async (_path: string, table: { value: string }) => {
        const map = new Map<string, string>()
        if (table.value === 'workspace_uris') {
          map.set(SESSION_ID, JSON.stringify(['file:///Users/tester/my-vault']))
          map.set(SESSION_ID_2, JSON.stringify(['file:///Users/tester/my-vault']))
        } else if (table.value === 'title') {
          map.set(SESSION_ID, '')
          map.set(SESSION_ID_2, 'Second session')
        } else if (table.value === 'preview') {
          map.set(SESSION_ID, '')
          map.set(SESSION_ID_2, 'Second preview')
        } else if (table.value === 'last_modified_time') {
          map.set(SESSION_ID, '2026-12-02T12:00:00Z')
          map.set(SESSION_ID_2, '2026-12-03T12:00:00Z')
        }
        return map
      })

      let walSize = 0
      const fs: SessionFileSystem = {
        homeDirectory: () => '/Users/tester',
        listEntries: async (dir) =>
          dir === '/Users/tester/.gemini/antigravity-cli/brain'
            ? [
                { name: SESSION_ID, isFile: false, isDirectory: true },
                { name: SESSION_ID_2, isFile: false, isDirectory: true },
              ]
            : [],
        stat: async (p) => {
          if (p.endsWith('conversation_summaries.db')) {
            return { size: 4096, mtimeMs: 1700000000123, isDirectory: false }
          }
          if (p.endsWith('conversation_summaries.db-wal')) {
            return { size: walSize, mtimeMs: 1700000000123 + walSize, isDirectory: false }
          }
          if (p.includes(SESSION_ID) && p.endsWith('transcript.jsonl')) {
            return { size: compactTranscript.length, mtimeMs: 1700000000000, isDirectory: false }
          }
          if (p.includes(SESSION_ID) && p.endsWith('transcript_full.jsonl')) {
            return { size: fullTranscript.length, mtimeMs: 1700000000000, isDirectory: false }
          }
          // Second session only has transcript_full.jsonl (no compact transcript.jsonl).
          if (p.includes(SESSION_ID_2) && p.endsWith('transcript_full.jsonl')) {
            return { size: fullTranscript.length, mtimeMs: 1700000000000, isDirectory: false }
          }
          return null
        },
        readRange: async (p) => (p.endsWith('transcript_full.jsonl') ? fullTranscript : compactTranscript),
        readSqliteTable,
      }

      const files = await antigravitySessions.listFiles(fs)
      // The full transcript is listed when there is one: the search reads it, so its size and time keep the kept text fresh.
      expect(files.map((f) => ({ id: f.id, isFull: f.path.endsWith('transcript_full.jsonl') }))).toEqual([
        { id: SESSION_ID, isFull: true },
        { id: SESSION_ID_2, isFull: true },
      ])
      // The summary database's state rides along, so a title edited only there is read again.
      expect(files[0].revision).toBe(`4096:1700000000123:${walSize}:${1700000000123 + walSize}`)

      const [firstSummary, secondSummary] = await Promise.all([
        antigravitySessions.summarize(fs, files[0]),
        antigravitySessions.summarize(fs, files[1]),
      ])
      expect(firstSummary?.firstText).toBe('<div class="hero">Fix alignment</div>')
      expect(firstSummary?.title).toBe('<div class="hero">Fix alignment</div>')
      expect(secondSummary?.title).toBe('Second session')
      // All 4 columns were read once total across both sessions thanks to DB caching.
      expect(readSqliteTable).toHaveBeenCalledTimes(4)

      // A commit that only grows the -wal file (WAL mode) makes the tables read again.
      walSize = 512
      await antigravitySessions.summarize(fs, files[0])
      expect(readSqliteTable).toHaveBeenCalledTimes(8)

      const searched = await antigravitySessions.conversationText?.(fs, files[0])
      expect(searched).toContain('<div class="hero">Fix alignment</div>')
      expect(searched).toContain('secret-needle-term')
      expect(searched).not.toContain('Reason Network:')
    })

    test('degrades safely to null when SQLite DB is unavailable and handles Windows file URIs', async () => {
      expect(parseAntigravityWorkspaceUri('["file:///C:/Users/tester/Vault"]')).toBe(
        'C:/Users/tester/Vault',
      )
      const fs: SessionFileSystem = {
        homeDirectory: () => '/Users/tester',
        listEntries: async () => [],
        stat: async () => null,
        readRange: async () => '',
      }
      const result = await antigravitySessions.summarize(fs, {
        host: 'antigravity',
        id: SESSION_ID,
        path: '/Users/tester/.gemini/antigravity-cli/brain/x/.system_generated/logs/transcript.jsonl',
        size: 0,
        mtimeMs: 1,
      })
      expect(result).toBeNull()
    })
  })

  describe('foreground process naming', () => {
    test('recognizes agy as Antigravity', () => {
      expect(programNameFromArgs('/Users/tester/.local/bin/agy --mode auto')).toBe('Antigravity')
    })
  })

  describe('enabledAgents helper', () => {
    test('defaults to all 4 hosts when unset and preserves canonical order', () => {
      expect(getEnabledAiHosts(undefined)).toEqual(['claude', 'codex', 'cursor', 'antigravity'])
      expect(getEnabledAiHosts({ aiTaskEnabledHosts: [] })).toEqual([
        'claude',
        'codex',
        'cursor',
        'antigravity',
      ])
      expect(
        getEnabledAiHosts({ aiTaskEnabledHosts: ['antigravity', 'claude', 'invalid', 'claude'] }),
      ).toEqual(['claude', 'antigravity'])
    })

    test('enforces at least one enabled host and falls back default AI when disabled', () => {
      expect(
        toggleEnabledAiHost({ aiTaskEnabledHosts: ['antigravity'] }, 'antigravity'),
      ).toEqual({ ok: false, reason: 'last-enabled' })

      expect(
        toggleEnabledAiHost(
          { aiTaskEnabledHosts: ['claude', 'antigravity'], aiTaskDefaultHost: 'claude' },
          'claude',
        ),
      ).toEqual({
        ok: true,
        enabledHosts: ['antigravity'],
        defaultHost: 'antigravity',
        defaultChanged: true,
      })

      expect(
        resolveDefaultAiHost({
          aiTaskEnabledHosts: ['codex', 'antigravity'],
          aiTaskDefaultHost: 'claude',
        }),
      ).toBe('codex')

      expect(
        listModalAiAgents({ aiTaskEnabledHosts: ['claude', 'antigravity'] }, 'cursor').map(
          (agent) => agent.id,
        ),
      ).toEqual(['claude', 'cursor', 'antigravity'])
    })
  })

  describe('agent icons (renderAiAgentIcon)', () => {
    test('registers each logo once with addIcon and shows it through setIcon', () => {
      const addIconMock = addIcon as jest.Mock
      addIconMock.mockClear()
      const container = document.createElement('div')
      for (const host of ['claude', 'codex', 'cursor', 'antigravity'] as const) {
        const span = renderAiAgentIcon(container, host, 20)
        expect(span.getAttribute('data-ai-icon')).toBe(host)
        expect(span.getAttribute('aria-hidden')).toBe('true')
        expect(span.getAttribute('data-icon')).toBe(aiAgentIconId(host))
        expect(span.style.getPropertyValue('--taskchute-icon-size')).toBe('20px')
      }
      renderAiAgentIcon(container, 'antigravity', 14)
      expect(addIconMock.mock.calls.map(([id]) => id)).toEqual([
        'taskchute-agent-claude',
        'taskchute-agent-codex',
        'taskchute-agent-cursor',
        'taskchute-agent-antigravity',
      ])
      expect(container.textContent).toBe('')
    })

    test('scales a 24x24 Lobe SVG into the 100x100 box addIcon draws in', () => {
      const content = toObsidianIconContent(
        '<svg fill="currentColor" fill-rule="evenodd" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><title>X</title><path d="M0 0h24v24H0z"></path></svg>',
      )
      expect(content).toBe(
        `<g fill="currentColor" fill-rule="evenodd" stroke="none" transform="scale(${100 / 24})"><path d="M0 0h24v24H0z"></path></g>`,
      )
    })

    test('every agent logo is an SVG document addIcon can take', () => {
      for (const agent of listAiAgents()) {
        expect(() => toObsidianIconContent(agent.logo)).not.toThrow()
        expect(toObsidianIconContent(agent.logo)).not.toContain('<title>')
      }
    })
  })
})
