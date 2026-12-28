/**
 * What the temporary tests of ci/lev-763-waiting-texts share: a pane with the
 * real ChatView, AiTaskManager and ChatConversation, whose stand-in for the AI
 * stops answering at one step of its start.
 */
import { appendFileSync } from 'node:fs'
import { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { AiRunRecord } from '@/features/ai-task/types'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { AgentProcess, World, type Pane } from '../chatTabs/chatTabsWorld'
import { FakeAcpClient } from './fakeAcpClient'

/** Whether this version has Stop while the AI starts (#532). */
export const HAS_STOP = 'canStop' in ChatConversation.prototype

export const MODEL = [
  {
    id: 'model',
    category: 'model',
    name: 'Model',
    type: 'select',
    currentValue: 'sonnet',
    options: [
      { value: 'sonnet', name: 'Sonnet' },
      { value: 'opus', name: 'Opus' },
    ],
  },
] as never

export type Step = 'before the id' | 'after the id, while the model is set'

type NewSession = (this: AgentProcess) => Promise<string>

/** The AI does not answer at this step until what is returned is called. */
export function stall(at: Step): () => void {
  if (at === 'before the id') {
    const spy = jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementation(() => new Promise<string>(() => undefined))
    return () => spy.mockRestore()
  }
  // Read here, as the spy takes its place.
  const open = Object.getOwnPropertyDescriptor(AgentProcess.prototype, 'newSession')?.value as NewSession
  jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementation(function (this: AgentProcess) {
    this.configOptions = MODEL
    return open.call(this)
  })
  const spy = jest.spyOn(FakeAcpClient.prototype, 'setConfigOption').mockImplementation(() => new Promise<void>(() => undefined))
  return () => spy.mockRestore()
}

export interface Seen {
  /** What the AIs got, in order, of all windows. */
  got: string[]
  /** The messages in the chat. */
  said: string[]
  /** What waits, with its label. */
  waits: string[]
  box: string
  /** Whether there is a card with "Continue". */
  card: boolean
}

export class Chat {
  readonly world = new World()

  constructor() {
    this.world.openPane()
  }

  end(): void {
    while (this.world.panes.length > 0) this.world.closePane()
    this.world.manager?.dispose()
  }

  get pane(): Pane {
    if (!this.world.pane) throw new Error('No pane')
    return this.world.pane
  }

  get button(): string {
    return this.pane.find('.ai-chat__send')?.getAttribute('aria-label') ?? ''
  }

  get runs(): AiRunRecord[] {
    return this.world.manager?.getRuns() ?? []
  }

  private texts(selector: string): string[] {
    return Array.from(this.pane.el.querySelectorAll(selector), (el) => el.textContent ?? '')
  }

  see(at: string): Seen {
    const labels = this.texts('.ai-chat__queued-label')
    const seen = {
      got: this.world.processes.flatMap(({ sent }) => sent),
      said: this.texts('.ai-chat__user-text'),
      waits: this.texts('.ai-chat__queued-text').map((text, index) => `${labels[index]}: ${text}`),
      box: this.pane.find<HTMLTextAreaElement>('.ai-chat__input')?.value ?? '',
      card: this.texts('.ai-chat__card button').includes('Continue'),
    }
    note(at, seen)
    return seen
  }

  async does(name: keyof typeof ACTIONS): Promise<void> {
    if (!ACTIONS[name](this.world, this.pane)) throw new Error(`Nothing to press for "${name}"`)
    await this.world.pass(500)
  }

  /** A new chat, or one that is started with its first message, as from a goal, and with a model. */
  async start(how: 'typed' | 'started with it'): Promise<void> {
    await this.world.pass(500)
    if (how === 'typed') {
      await this.does('new')
      await this.say('first')
      return
    }
    await this.world.manager?.startAgentSession({ host: 'claude', cwd: '/vault', name: 'Draft', prompt: 'first', extraArgs: ['--model', 'opus'] })
    await this.world.pass(500)
    await this.does('row:live')
  }

  write(text: string): void {
    const { input } = this.pane
    if (!input) throw new Error('No box to write in')
    input.value = text
    input.dispatchEvent(new Event('input'))
  }

  /** Written, and sent with Enter. */
  async say(text: string): Promise<void> {
    this.write(text)
    await this.does('send')
  }

  /** The square in the chat. */
  async stop(): Promise<void> {
    expect(this.button).toBe('Stop')
    this.pane.find('.ai-chat__send')?.click()
    await this.world.pass(500)
  }

  async sendNow(): Promise<void> {
    const buttons = Array.from(this.pane.el.querySelectorAll<HTMLElement>('.ai-chat__queue-send button'))
    const button = buttons.find(({ textContent }) => textContent === 'Send now')
    if (!button) throw new Error('No "Send now"')
    button.click()
    await this.world.pass(500)
  }

  async reply(times = 1): Promise<void> {
    for (let time = 0; time < times; time += 1) {
      ACTIONS.reply(this.world)
      await this.world.pass(500)
    }
  }

  /** The window goes and comes back with the state it saved, and the chat is opened from the list. False when it is not there. */
  async reopen(): Promise<boolean> {
    this.world.reload()
    await this.world.pass(500)
    const isThere = ACTIONS['row:live'](this.world, this.pane) !== null
    await this.world.pass(500)
    return isThere
  }
}

/** Kept with the version, for the report. */
export function note(at: string, seen: unknown): void {
  const file = process.env['SEEN_ROWS']
  if (!file) return
  const row = { version: process.env['VERSION'], test: expect.getState().currentTestName, at, seen }
  appendFileSync(file, `${JSON.stringify(row)}\n`)
}
