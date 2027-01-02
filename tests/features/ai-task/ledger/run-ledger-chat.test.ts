/**
 * The chats in the run ledger as a program outside Obsidian reads them. Real:
 * the manager, the conversation, the log writer, the session store, the ledger
 * file and its lock, in a temporary home. Fake: the agent and the vault.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { RequestPermissionOutcome, RequestPermissionRequest } from '@agentclientprotocol/sdk'
import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import type { ChatConversation, ChatConversationDeps } from '@/features/ai-task/chat/ChatConversation'
import { answeredEvents } from '@/features/ai-task/services/aiRunTurns'
import { createRunLedger } from '@/features/ai-task/ledger/createRunLedger'
import type { LedgerRun } from '@/features/ai-task/ledger/runLedgerFormat'
import { Device, flush, STATE_KEY, TASK_ID, taskFile, type Window } from '@tests/features/ai-task/aiRunTurnsHarness'
import { fakeConversation, type FakeAcpClient } from '@tests/features/ai-task/chat/fakeAcpClient'

const NOTE = 'TaskChute/Task/Sample.md'
const PERMISSION: RequestPermissionRequest = {
  sessionId: 'session-1',
  toolCall: { toolCallId: 'tool-1', title: 'Publish' },
  options: [
    { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
    { optionId: 'no', name: 'Reject', kind: 'reject_once' },
  ],
}

describe('chats in the run ledger (LEV-563)', () => {
  let home: string
  let vault: string
  let folder: string
  let device: Device
  let window: Window
  let opened: Window[]
  let id: string
  /** Every text written to the ledger. */
  let history: string[]
  /** What waits for the vault to be listed; null once it is. */
  let waiting: (() => void)[] | null
  let setUp: (client: FakeAcpClient) => void
  let conversationDeps: Partial<ChatConversationDeps>

  const read = () => {
    const name = fs.readdirSync(folder).find((file) => file.endsWith('.json')) ?? 'none'
    return JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')) as { updatedAt: string; runs: LedgerRun[] }
  }
  const rows = () => read().runs
  const row = (): LedgerRun => {
    const found = rows().find((run) => run.runId === id)
    if (!found) throw new Error('The chat is not in the ledger')
    return found
  }
  const told = () => history.flatMap((text) => (JSON.parse(text) as { runs: LedgerRun[] }).runs).filter((run) => run.runId === id)
  const logsTold = () => told().map(({ status, log }) => `${status}/${log}`).filter((value, index, all) => value !== all[index - 1])
  const now = () => new Date(Date.now()).toISOString()
  const chat = (): ChatConversation => {
    const found = window.manager.getConversation(id)
    if (!found) throw new Error('No conversation')
    return found
  }
  const agent = () => window.agents[window.agents.length - 1]
  const statuses = () => device.notes.all().map(({ fields }) => fields.status)
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 60))
    await flush()
  }

  const open = async (): Promise<Window> => {
    window = device.openWindow()
    opened.push(window)
    const { chat: deps } = window.deps
    if (deps) {
      const { agents } = window
      deps.createConversation = (options) =>
        fakeConversation({
          ...options,
          ...conversationDeps,
          setUp: (client) => {
            agents.push(client)
            setUp(client)
          },
        }).chat
    }
    await flush()
    return window
  }
  const start = async () => {
    id = (await window.manager.startRun(taskFile(NOTE), { mode: 'chat' })).id
    await flush()
  }
  const send = async (text: string) => {
    chat().send({ text, attachments: [] })
    await flush()
  }
  const ask = async (): Promise<Promise<RequestPermissionOutcome>[]> => {
    const answer = agent().events.onPermission(PERMISSION, new AbortController().signal)
    await flush()
    return [answer]
  }
  const answer = async (optionId: string) => {
    const card = [...chat().items].reverse().find(({ kind }) => kind === 'permission')
    chat().answer(card!.id, optionId)
    await flush()
  }
  /** Does it a minute later, and says what the ledger was given for it. */
  const later = async (what: () => unknown): Promise<string[]> => {
    device.clock.advance(60_000)
    history = []
    await what()
    await flush()
    return told().map(({ activity }) => String(activity))
  }
  const letVaultBeListed = async () => {
    const callbacks = waiting ?? []
    waiting = null
    callbacks.forEach((callback) => callback())
    await settle()
  }
  /** Obsidian is killed: nothing of the window has a chance to say goodbye. */
  const crash = () => {
    delete (globalThis.window as unknown as Record<string, unknown>)['__taskchutePlusRunLedgerV1__']
  }

  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'lev563-home-'))
    vault = fs.mkdtempSync(path.join(os.tmpdir(), 'lev563-vault-'))
    folder = path.join(home, '.taskchute', 'runtime')
    history = []
    opened = []
    waiting = null
    setUp = () => undefined
    conversationDeps = {}
    const rename = fs.renameSync
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).startsWith(folder)) history.push(fs.readFileSync(from, 'utf8'))
      rename(from, to)
    })
    device = new Device()
    device.mode = 'chat'
    const onLayoutReady = (ready: () => void) => {
      if (waiting) waiting.push(ready)
      else ready()
    }
    device.whenVaultReady = onLayoutReady
    device.createRunLedger = (logWriter) =>
      createRunLedger({
        app: { workspace: { onLayoutReady } } as never,
        home,
        vaultPath: vault,
        listLogFiles: () => logWriter.listLogFiles(),
      })
    await open()
  })

  afterEach(() => {
    for (const one of opened) one.manager.prepareForRendererReload()
    jest.restoreAllMocks()
    for (const made of [home, vault]) fs.rmSync(made, { recursive: true, force: true })
  })

  describe('what the AI is doing, and since when', () => {
    test('a turn: working from the start, idle once the reply is over, working again with the next message', async () => {
      await start()
      const startedAt = now()
      expect(rows()).toEqual([{
        runId: id, taskId: TASK_ID, mode: 'chat', status: 'running', startedAt, endedAt: null, log: null,
        activity: 'working', activityAt: startedAt,
      }])
      expect(await later(() => agent().finish())).toEqual(['idle'])
      const idleSince = now()
      expect(row()).toMatchObject({ status: 'running', activity: 'idle', activityAt: idleSince })
      expect(await later(() => send('Next'))).toEqual(['working'])
      expect(row()).toMatchObject({ activity: 'working', activityAt: now() })
      expect(row().activityAt).not.toBe(idleSince)
    })

    test('a chat that starts is never said to be idle', async () => {
      await start()
      expect(told().map(({ status, activity }) => `${status} ${activity}`)).toEqual(['starting undefined', 'running working'])
    })

    test('1,000 pieces of output write nothing', async () => {
      await start()
      const before = row()
      expect(await later(() => {
        for (let i = 0; i < 1_000; i += 1) agent().say(`${i} `)
      })).toEqual([])
      expect(row()).toEqual(before)
    })

    test.each(['yes', 'no'])('a permission waits for the person until it is answered: %s', async (option) => {
      await start()
      let asked: Promise<RequestPermissionOutcome>[] = []
      expect(await later(async () => (asked = await ask()))).toEqual(['waiting'])
      expect(row()).toMatchObject({ status: 'running', activity: 'waiting', activityAt: now() })
      expect(await later(() => answer(option))).toEqual(['working'])
      expect(row()).toMatchObject({ activity: 'working', activityAt: now() })
      await expect(asked[0]).resolves.toMatchObject({ optionId: option })
    })

    test('a permission that is given without asking changes nothing', async () => {
      conversationDeps = { allowsEverything: true }
      await start()
      const before = row()
      expect(await later(ask)).toEqual([])
      expect(row()).toEqual(before)
    })

    test('a message that waits changes nothing, and goes out as soon as the reply is over', async () => {
      await start()
      const before = row()
      expect(await later(() => send('And this'))).toEqual([])
      expect(row()).toEqual(before)
      expect(await later(() => agent().finish())).toEqual(['idle', 'working'])
      expect(row()).toMatchObject({ activity: 'working', activityAt: now() })
    })

    test.each<[string, () => void]>([
      ['the person stops it', () => chat().stopReply()],
      ['it reaches the length limit', () => agent().finish('max_tokens')],
      ['it reaches the limit of steps', () => agent().finish('max_turn_requests')],
      ['the AI refuses', () => agent().finish('refusal')],
      ['it fails, as at a usage limit', () => agent().fail(new Error('rate limit'))],
    ])('idle when %s', async (_name, end) => {
      await start()
      expect(await later(end)).toEqual(['idle'])
      expect(row()).toMatchObject({ status: 'running', activity: 'idle', activityAt: now() })
    })

    test('a message that waited stays behind after a stop: idle', async () => {
      await start()
      await send('And this')
      expect(await later(() => chat().stopReply())).toEqual(['idle'])
      expect(chat().queue).toHaveLength(1)
    })

    test('a sign-in waits for the person, and the message goes out after it', async () => {
      setUp = (client) => {
        client.failSession = new AcpAuthRequiredError('', [])
      }
      await start()
      expect(chat().phase.kind).toBe('signIn')
      expect(row()).toMatchObject({ status: 'running', activity: 'waiting', activityAt: now() })
      setUp = () => undefined
      expect((await later(() => chat().recheckSignIn())).slice(-1)).toEqual(['working'])
      expect(row()).toMatchObject({ activity: 'working', activityAt: now() })
    })

    test('a CLI that is not there waits for the person', async () => {
      conversationDeps = { checkSetup: async () => [{ id: 'cli', state: { kind: 'missing' } }] }
      setUp = (client) => {
        client.failStart = new Error('ENOENT')
      }
      await start()
      expect(chat().phase.kind).toBe('setup')
      expect(row()).toMatchObject({ status: 'running', activity: 'waiting', activityAt: now() })
    })

    test.each([['in the middle of a reply', false, 'working'], ['between two replies', true, 'idle']] as const)(
      'an AI that ended by itself %s waits for the person, until it is told to go on',
      async (_name, isIdle, next) => {
        await start()
        if (isIdle) agent().finish()
        await flush()
        expect(await later(() => agent().die())).toEqual(['waiting'])
        expect(row()).toMatchObject({ status: 'running', activity: 'waiting', activityAt: now() })
        await later(() => chat().goOn('Go on'))
        expect(row()).toMatchObject({ activity: next, activityAt: now() })
      },
    )

    test('a new state of the run alone does not move the time', async () => {
      await start()
      const { activityAt } = row()
      await later(() => window.manager.stopRun(id))
      expect(told()[0]).toMatchObject({ status: 'stopping', activity: 'working', activityAt })
    })
  })

  describe('a chat that is over says nothing of it any more', () => {
    const over = () => {
      expect(row()).not.toHaveProperty('activity')
      expect(row()).not.toHaveProperty('activityAt')
    }

    test('closed by the person', async () => {
      await start()
      agent().say('Half an answer')
      expect(row().activity).toBe('working')
      window.manager.stopRun(id)
      over()
      await flush()
      over()
      expect(row()).toMatchObject({ status: 'stopped', log: 'saved' })
    })

    test('AI tasks go off', async () => {
      await start()
      expect(row().activity).toBe('working')
      window.manager.dispose()
      over()
      expect(row()).toMatchObject({ status: 'interrupted', log: 'none' })
    })

    test('Obsidian was closed: once it is open again', async () => {
      await start()
      window.manager.prepareForRendererReload()
      expect(row().activity).toBe('working')
      await open()
      over()
      expect(row().status).toBe('interrupted')
    })
  })

  test('a chat stays in the ledger over a reload', async () => {
    await start()
    agent().say('Half an answer')
    window.manager.stopRun(id)
    await flush()
    const before = row()
    expect(before).toMatchObject({ mode: 'chat', status: 'stopped', log: 'saved' })
    window.manager.prepareForRendererReload()
    await open()
    expect(rows()).toEqual([before])
  })

  test.each<[string, (manager: Window['manager']) => Promise<{ id: string }>]>([
    ['a new chat', (manager) => manager.startAgentSession({ host: 'claude', cwd: '/vault', name: 'New', prompt: 'Hi' })],
    ['a chat of a project', (manager) => manager.startAgentSession({ host: 'claude', cwd: '/vault', name: 'P', prompt: 'Hi', project: 'P.md' })],
    ['a chat with a Bot', (manager) => manager.startAgentSession({ host: 'claude', cwd: '/vault', name: 'B', prompt: 'Hi', bot: 'room' })],
    ['a past chat', (manager) => manager.resumeAgentSession({ host: 'claude', cwd: '/vault', name: 'Past', sessionId: 'past' })],
  ])('%s of no task is not in the ledger', async (_name, begin) => {
    const { id: runId } = await begin(window.manager)
    await flush()
    expect(rows()).toEqual([])
    window.manager.stopRun(runId)
    await flush()
    window.manager.prepareForRendererReload()
    await open()
    expect(rows()).toEqual([])
    expect(history.filter((text) => text.includes(runId))).toEqual([])
  })

  test('a chat of a goal ends its task with it, but has no CLI end to tell', async () => {
    const note = taskFile(NOTE)
    window.deps.app.vault.getAbstractFileByPath = () => note
    setUp = (client) => { client.startingMode = 'default' }
    const record = await window.manager.startPreparedRun(
      await window.manager.prepareSessionRun(note, {
        host: 'claude', mode: 'brainstorm', modelId: '', effort: 'automatic', session: { cwd: '/vault', prompt: 'Go' },
      }),
    )
    id = record.id
    await flush()
    agent().finish()
    await flush()
    window.manager.stopRun(id)
    await flush()
    expect(record.endsWithProcess).toBe(true)
    expect(row()).toMatchObject({ mode: 'chat', status: 'stopped', log: 'saved' })
    for (const seen of told()) {
      expect(seen).not.toHaveProperty('endsWithProcess')
      expect(seen).not.toHaveProperty('cliEndedAt')
    }
  })

  describe('the log of a chat that was cut off', () => {
    /** Returns when its window was last known to be alive. */
    const cutOffMidReply = async (how: 'closed' | 'crashed' | 'off and on'): Promise<string> => {
      await start()
      agent().say('Half an answer')
      await flush()
      const { updatedAt } = read()
      if (how === 'closed') window.manager.prepareForRendererReload()
      if (how === 'crashed') {
        // What the AI said is saved with the next thing it does.
        agent().events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'Read', kind: 'read', status: 'pending' })
        await new Promise((resolve) => setTimeout(resolve, 600))
        crash()
      }
      if (how === 'off and on') window.manager.dispose()
      device.clock.advance(5_000)
      history = []
      return updatedAt
    }
    const slowNotes = () => {
      device.notes.beforeCreate = () => new Promise((resolve) => setTimeout(resolve, 20))
    }

    test.each([
      ['closed', 'at once', 'at once'], ['closed', 'at once', 'slowly'],
      ['closed', 'later', 'at once'], ['closed', 'later', 'slowly'],
      ['crashed', 'later', 'at once'], ['crashed', 'later', 'slowly'],
      ['off and on', 'at once', 'at once'], ['off and on', 'at once', 'slowly'],
    ] as const)('%s, the vault listed %s, the note written %s: it is saved', async (how, listed, written) => {
      const lastSeen = await cutOffMidReply(how)
      if (written === 'slowly') slowNotes()
      if (listed === 'later') waiting = []
      await open()
      if (listed === 'later') await letVaultBeListed()
      await settle()
      expect(statuses()).toEqual(['interrupted'])
      expect(row()).toMatchObject({ mode: 'chat', status: 'interrupted', endedAt: lastSeen, log: 'saved' })
      expect(logsTold()).toEqual(['interrupted/saving', 'interrupted/saved'])
      const saved = row()
      window.manager.prepareForRendererReload()
      await open()
      await settle()
      expect(rows()).toEqual([saved])
    })

    test.each(['closed', 'off and on'] as const)('%s, and its note cannot be written: it failed', async (how) => {
      await cutOffMidReply(how)
      device.notes.failNext()
      await open()
      await settle()
      expect(statuses()).toEqual([])
      expect(row()).toMatchObject({ status: 'interrupted', log: 'failed' })
    })

    test.each([['written', 'saved'], ['refused', 'failed']])('its note is %s before the ledger opens', async (note, log) => {
      const lastSeen = await cutOffMidReply('closed')
      device.whenVaultReady = (ready) => ready()
      if (note === 'refused') device.notes.failNext()
      waiting = []
      await open()
      await settle()
      expect(row().status).toBe('running')
      await letVaultBeListed()
      expect(row()).toMatchObject({ status: 'interrupted', endedAt: lastSeen, log })
    })

    test('nothing is known of it but its row: there is no log', async () => {
      await cutOffMidReply('closed')
      device.stored.clear()
      await open()
      await settle()
      expect(statuses()).toEqual([])
      expect(row()).toMatchObject({ status: 'interrupted', log: 'none' })
    })

    test('its task is gone: the log is saved all the same', async () => {
      device.frontmatter.set(NOTE, { ai_task: true })
      await cutOffMidReply('closed')
      device.frontmatter.delete(NOTE)
      await open()
      await settle()
      expect(row()).toMatchObject({ status: 'interrupted', log: 'saved' })
    })

    test('AI tasks go off before its note could be begun', async () => {
      await cutOffMidReply('closed')
      let canWrite: () => void = () => undefined
      device.whenVaultReady = (ready) => {
        canWrite = ready
      }
      await open()
      expect(row().log).toBe('saving')
      window.manager.dispose()
      canWrite()
      await settle()
      expect(statuses()).toEqual([])
      expect(row()).toMatchObject({ status: 'interrupted', log: 'failed' })
    })

    test.each([['written', 'saved'], ['refused', 'failed']])(
      'AI tasks go off again while its note is on its way, which is then %s: %s',
      async (note, log) => {
        await cutOffMidReply('off and on')
        let writeNote: () => void = () => undefined
        device.notes.beforeCreate = () =>
          new Promise((resolve, reject) => {
            writeNote = note === 'written' ? resolve : () => reject(new Error('disk full'))
          })
        await open()
        window.manager.dispose()
        writeNote()
        await settle()
        expect(row()).toMatchObject({ status: 'interrupted', log })
        expect(fs.readdirSync(folder).filter((name) => name.endsWith('.lock'))).toEqual([])
      },
    )

    test('Obsidian closes again while its note is being written: the next time settles it', async () => {
      await cutOffMidReply('closed')
      device.notes.beforeCreate = () => new Promise(() => undefined)
      await open()
      expect(row().log).toBe('saving')
      window.manager.prepareForRendererReload()
      await open()
      await settle()
      expect(row()).toMatchObject({ status: 'interrupted', log: 'failed' })
    })

    test.each(['saved', 'failed'])('a chat that was closed keeps a log that %s, though its end was not kept', async (log) => {
      await start()
      agent().say('Half an answer')
      const kept = JSON.stringify(device.stored.get(STATE_KEY))
      if (log === 'failed') device.notes.failNext()
      window.manager.stopRun(id)
      await flush()
      const before = row()
      expect(before).toMatchObject({ status: 'stopped', log })
      crash()
      device.stored.set(STATE_KEY, JSON.parse(kept))
      if (log === 'saved') device.notes.failNext()
      await open()
      await settle()
      expect(row()).toEqual(before)
    })
  })

  describe('what the log of a chat holds', () => {
    const update = (value: object) => agent().events.onUpdate(value as never)
    const parts: Record<string, () => void> = {
      'a part of the text': () => agent().say('Half'),
      'a tool alone': () => update({ sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'Read', kind: 'read', status: 'pending' }),
      'only what it thinks': () => update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Hmm' } }),
      nothing: () => undefined,
    }
    const ends: Record<string, () => Promise<void> | void> = {
      'the person closes it': () => window.manager.stopRun(id),
      'Obsidian is closed': async () => {
        window.manager.prepareForRendererReload()
        await open()
      },
      'AI tasks go off and on': async () => {
        window.manager.dispose()
        await open()
      },
    }
    /** The transcript, a line for each entry; what the AI wrote is in a block of its own. */
    const logs = () => device.notes.all().map(({ body }) => body.replace(/```text\n([\s\S]*?)\n```/g, '[$1]').split('\n')
      .filter((line) => line !== '' && !/^## Transcript|\[init\]/.test(line)))
    const SAID = '> user: Do the thing'
    const HALF: Record<string, string> = { 'a part of the text': '[Half]', 'a tool alone': '- [tool] Read' }

    test.each(Object.keys(HALF).flatMap((part) => Object.keys(ends).map((end) => [part, end])))('%s, then %s: it is said to be cut off, once', async (part, end) => {
      await start()
      parts[part]()
      await ends[end]()
      await settle()
      const log = [[SAID, HALF[part], '- [result] cut off']]
      expect(logs()).toEqual(log)
      expect(row().log).toBe('saved')
      window.manager.prepareForRendererReload()
      await open()
      await settle()
      expect(logs()).toEqual(log)
      expect(row().log).toBe('saved')
    })

    test.each(['only what it thinks', 'nothing'].flatMap((part) => Object.keys(ends).map((end) => [part, end])))('%s, then %s: there is no log, and nothing waits for one', async (part, end) => {
      await start()
      parts[part]()
      await ends[end]()
      await settle()
      expect(logs()).toEqual([])
      expect(row().log).toBe('none')
      for (let i = 0; i < 2; i += 1) {
        window.manager.prepareForRendererReload()
        await open()
        await settle()
        expect(logs()).toEqual([])
        expect(row().log).toBe('none')
      }
    })

    test.each<[string, () => void, string]>([
      ['the person stops it', () => chat().stopReply(), 'cancelled'],
      ['it fails', () => agent().fail(new Error('rate limit')), 'error'],
      ['its AI ends', () => agent().die(), 'cut off'],
    ])('a reply that ends early, %s: its line is there once, and stays when the chat goes on', async (_name, end, line) => {
      await start()
      agent().say('Half')
      end()
      await flush()
      if (chat().phase.kind === 'idle') chat().send({ text: 'Continue', attachments: [] })
      else chat().goOn('Continue')
      await flush()
      agent().say('The rest')
      agent().finish()
      await flush()
      window.manager.stopRun(id)
      await settle()
      const [log] = logs()
      expect(log.slice(0, 6)).toEqual([SAID, '[Half]', `- [result] ${line}`, '> user: Continue', '[The rest]', '- [result] end_turn'])
      expect(log.filter((each) => each.startsWith('- [result]'))).toHaveLength(2)
      expect(log.join()).not.toContain('Delivery unconfirmed')
    })

    test.each(['only what it thinks', 'nothing'])('%s, then an error of the AI: the message is there with the reason, also when the chat goes on', async (part) => {
      await start()
      parts[part]()
      agent().fail(new Error('rate limit'))
      await flush()
      await send('Again')
      parts[part]()
      agent().fail(new Error('rate limit'))
      await flush()
      window.manager.stopRun(id)
      await settle()
      expect(logs()).toEqual([[SAID, '- [result] error', '> user: Again', '- [result] error', '## Stderr', '[rate limit', 'rate limit]']])
      expect(row().log).toBe('saved')
    })

    test.each<[string, string, string[]]>([
      ['only what it thinks', 'answers with an error', []],
      ['only what it thinks', 'says that it was stopped', []],
      ['a part of the text', 'answers with an error', ['> user: Do the thing', '[Half]', '- [result] cancelled', '## Stderr', '[Aborted]']],
    ])('%s, then ■, which the AI %s: that is no error of the AI', async (part, how, log) => {
      await start()
      parts[part]()
      if (how === 'answers with an error') agent().cancelTurn = () => agent().fail(new Error('Aborted'))
      chat().stopReply()
      await flush()
      window.manager.stopRun(id)
      await settle()
      expect(logs()).toEqual(log.length ? [log] : [])
      expect(row().log).toBe(log.length ? 'saved' : 'none')
    })

    test('a message put into a running reply: the reply was not cut off by it', () => {
      const user = (text: string) => ({ kind: 'user-text', text }) as const
      const says = (text: string) => ({ kind: 'assistant-text', text }) as const
      const done = { kind: 'result', subtype: 'end_turn', isError: false } as const
      const whole = [user('Do'), says('One'), user('And this'), says('Two'), done]
      expect(answeredEvents(whole)).toEqual(whole)
      const cut = [user('Do'), says('One'), user('And this')]
      expect(answeredEvents(cut)).toEqual([user('Do'), says('One'), { kind: 'result', subtype: 'cut off', isError: true }])
    })

    test('a message its AI never got is not in the log', async () => {
      await start()
      agent().say('Half')
      await send('Waits')
      window.manager.prepareForRendererReload()
      await open()
      await settle()
      expect(logs()).toEqual([[SAID, '[Half]', '- [result] cut off']])
    })

    test('Obsidian ends after the note is written and before that is saved: there is still one', async () => {
      await start()
      agent().say('Half')
      window.manager.prepareForRendererReload()
      const kept = JSON.stringify(device.stored.get(STATE_KEY))
      await open()
      await settle()
      expect(logs()).toHaveLength(1)
      crash()
      device.stored.set(STATE_KEY, JSON.parse(kept))
      await open()
      await settle()
      expect(logs()).toHaveLength(1)
      expect(row().log).toBe('saved')
    })
  })
})
