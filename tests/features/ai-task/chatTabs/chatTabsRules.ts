/**
 * The eight things the tabs keep, looked at after every action: on what is on
 * screen, and on which processes run. A run's id is turned into the agent's id
 * of its chat with the manager, as a chat's tab has either; nothing else of
 * the plugin's inside is read.
 */
import { act, botTerminals, nameOf, type ActionName, type Done, type Step, type Wanted } from './chatTabsActions'
import { World, type AgentProcess, type Pane } from './chatTabsWorld'
import { BOT, COURSE } from './chatTabsWorld'
import type { FakeShell } from './fakeShells'

export interface Broken {
  /** Which of the eight, and how: the same cause has the same one. */
  key: string
  detail: string
  /** The step it was seen after. */
  at: number
}

interface Draft {
  word: string
  /** The tab it was written in. */
  tab: string
  pane: Pane
  /** The last action after which it was no longer on screen. */
  leftBy: string | null
  /** The tab it was in went after it did. */
  lostTab: boolean
  /** A terminal, or the list, is over it since. */
  isCovered: boolean
  isSent: boolean
  /** The person closed what it was in. */
  isGone: boolean
  /** That was the whole pane. */
  isClosed?: boolean
}

const SETTLE_MS = 400
/** Longer than a terminal gets to write its first prompt (4 s). */
const LONG_MS = 4500
/** Ends the AI, or its terminal, with it: the person asked for that. */
const ENDS_AI: ReadonlySet<string> = new Set<ActionName>(['yes', 'agent ends', 'reload', 'off', 'disk', 'disk:last', 'disk:no'])

class Run {
  readonly world = new World()
  readonly broken: Broken[] = []
  private at = 0
  private action = ''
  /** What was asked of the disk could not be read. */
  private isRefused = false
  private readonly wanted = new Map<Pane, Wanted>()
  private readonly wantedBy = new Map<Pane, string>()
  private readonly underBotTerminal = new WeakMap<Pane, string>()
  private drafts: Draft[] = []
  private readonly chatIds = new Map<string, string>()
  private readonly commands: { text: string; at: number }[] = []
  private readonly told = new Set<string>()
  /** The tab that is asked about before it is closed, and where it is. */
  private closing: { tab: string; pane: Pane } | null = null
  /** Chats whose × was pressed, until they are opened again. */
  private readonly over = new Set<string>()
  private aliveBefore: AgentProcess[] = []
  /** Something was still waited for before the action. */
  private wasWaiting = false
  /** Why the screen of each terminal was drawn anew last. */
  private redrawn = 'nothing'
  private keysBefore = new Map<FakeShell, number>()
  private stopsSeen = 0
  private pastesSeen = new Map<FakeShell, number>()
  private ranSeen = new Map<FakeShell, number>()
  /** Whether a name was on the tab of each terminal before the action. */
  private named = new Set<string>()

  async start(): Promise<void> {
    this.world.openPane()
    await this.world.pass(SETTLE_MS)
  }

  /** False when there was nothing to press. */
  async step(step: Step, index: number): Promise<boolean> {
    const { world } = this
    const name = nameOf(step)
    this.at = index
    this.action = name
    this.isRefused = name === 'disk:no'
    world.broker.during = name
    world.holding = step.startsWith('~') ? name : null
    const asked = world.waits[0]?.during
    const askedLast = world.waits[world.waits.length - 1]?.during
    this.before()
    const firstWrite = name === 'write' && world.pane ? this.firstWriteIn(world.pane) : undefined
    const done = act(name, world)
    if (!done) return false
    // What comes late was asked for by an earlier action.
    if (name.startsWith('disk')) this.action = `late ${(name === 'disk:last' ? askedLast : asked) ?? ''}`
    if (name === 'on') await world.turnOn()
    if (['open', 'reload', 'pane:2'].includes(name)) this.redrawn = name
    await world.settle()
    if (done.wrote !== undefined) firstWrite?.(done.wrote)
    this.follow(done, name)
    if (step.startsWith('!')) {
      this.look(false)
      return true
    }
    await world.pass(name === 'wait' ? LONG_MS : SETTLE_MS)
    await this.lookLong()
    return true
  }

  /** A pane follows the terminals of another one a moment after the last change. */
  private async lookLong(): Promise<void> {
    if (!this.hasAllTerminals()) await this.world.pass(SETTLE_MS)
    this.look(true)
  }

  /** Answers what waits, and opens every tab once. */
  async finish(): Promise<void> {
    const { world } = this
    while (world.waits.length > 0) await this.step('disk', this.at + 1)
    while (world.confirm) await this.step('no', this.at + 1)
    if (!world.manager) await this.step('on', this.at + 1)
    await this.step('open', this.at + 1)
    await this.step('wait', this.at + 1)
    for (const pane of [...world.panes]) {
      while (world.pane !== pane) await this.step('pane:other', this.at + 1)
      for (const { id } of pane.tabs) {
        const at = pane.tabs.findIndex((tab) => tab.id === id)
        if (at < 0) continue
        this.at += 1
        this.action = 'tab'
        world.broker.during = 'tab'
        world.holding = null
        this.before()
        pane.tabs[at].button?.click()
        await world.settle()
        this.follow({ wanted: { tab: id } }, 'tab')
        await world.pass(SETTLE_MS)
        await this.lookLong()
        this.mark()
      }
    }
    await this.openWhatWasClosed()
    this.lookForDrafts()
    this.lookForCommands(true)
    await this.closeTerminals()
  }

  /** What was sent is also in a chat that has no tab: one that was cut off, or closed in the middle. */
  private async openWhatWasClosed(): Promise<void> {
    const { world } = this
    const at = (isMiddle: boolean): Pane | undefined => world.panes.find((pane) => pane.isMiddle === isMiddle)
    const isMissing = (isMiddle: boolean): boolean =>
      this.drafts.some((draft) => draft.isSent && !draft.isGone && draft.pane.isMiddle === isMiddle && !this.seen.has(draft) && !this.readerOf(draft))
    const open = async (pane: Pane, act: () => Promise<unknown>): Promise<void> => {
      while (world.pane !== pane) await this.step('pane:other', this.at + 1)
      await act()
      this.mark()
    }
    const middle = at(true)
    for (const step of ['past', 'past:first', 'new'] as const) {
      if (middle && isMissing(true)) await open(middle, () => this.step(step, this.at + 1))
    }
    const right = at(false)
    if (!right || !isMissing(false)) return
    const rows = Array.from(right.el.querySelectorAll<HTMLElement>('[data-run], [data-session]'), ({ dataset: { run, session } }) => (run ? `[data-run="${run}"]` : `[data-session="${session ?? ''}"]`))
    for (const row of rows) {
      await open(right, async () => {
        right.find(`${row} .ai-chat__row-self`)?.click()
        await world.pass(SETTLE_MS)
      })
    }
  }

  private readerOf(draft: Draft): AgentProcess | undefined {
    return this.world.processes.find(({ sent }) => sent.some((text) => text.includes(draft.word)))
  }

  /** 1: whatever happened, each terminal can be stopped with the × of its tab. */
  private async closeTerminals(): Promise<void> {
    const { world } = this
    this.action = 'x'
    this.before()
    while (world.pane?.isMiddle) world.panes.unshift(...world.panes.splice(-1))
    for (const shell of world.broker.alive) {
      const tab = world.pane?.tabs.find(({ id }) => id === shell.id)
      if (!tab || shell.stopAsked) continue
      tab.close?.click()
      await world.pass(SETTLE_MS)
      if (world.confirm) await this.step('yes', this.at)
      if (!shell.stopAsked) this.tell('1:× does not stop it', shell.id)
    }
  }

  // --- what the person did ---

  private before(): void {
    const { world } = this
    const pane = world.pane
    if (pane && (botTerminals.has(world) || this.action.startsWith('term')) && !pane.showsTerminal && pane.shown !== 'list') {
      this.underBotTerminal.set(pane, pane.shown)
    }
    this.aliveBefore = world.processes.filter(({ isAlive }) => isAlive)
    this.wasWaiting = world.waits.some(({ what }) => what !== 'steer')
    this.keysBefore = new Map(world.broker.shells.map((shell) => [shell, shell.keys.length]))
    this.named = new Set(world.panes.flatMap(({ tabs }) => tabs.filter(({ name }) => !/^Terminal(?: \d+)?$/u.test(name)).map(({ id }) => id)))
  }

  private follow({ wanted, closed, command, wrote, sent, typed }: Done, name: ActionName | 'tab'): void {
    const { world } = this
    const { pane, broker } = world
    if (['close', 'reload', 'off'].includes(name)) {
      this.wanted.clear()
      // What was being written goes with the pane.
      for (const draft of this.drafts) {
        const wasGone = draft.isGone
        if (!world.panes.includes(draft.pane) && !draft.isGone) draft.isClosed = name === 'close'
        if (!world.panes.includes(draft.pane) || name === 'off') draft.isGone = true
        // What was sent is kept with its chat.
        const pane = name === 'close' ? undefined : world.panes.find(({ isMiddle }) => isMiddle === draft.pane.isMiddle)
        if (pane && draft.isSent && !wasGone && !this.wasWaiting) Object.assign(draft, { pane, isGone: false })
      }
    }
    if (!pane) return
    // What was written with a Bot is there again with its pane.
    if (name === 'middle') for (const draft of this.drafts) if (draft.pane.isMiddle && draft.isClosed) Object.assign(draft, { pane, isGone: false, isClosed: false })
    // A command of the middle goes to a terminal on the right.
    const at = pane.isMiddle && command !== undefined ? world.rightPanes[0] : pane
    if (at && wanted !== undefined && world.manager) {
      // Moving a Bot shell reveals the chat it covered, or the list if the initial input was removed.
      if (wanted && 'tab' in wanted && botTerminals.get(world)?.has(wanted.tab)) {
        for (const [other, previous] of this.wanted) {
          if (other === at || !previous || !('tab' in previous) || previous.tab !== wanted.tab) continue
          const under = this.underBotTerminal.get(other)
          const remains = under !== undefined && other.tabs.some(({ id }) => id === under)
          this.wanted.set(other, { tab: remains ? under : other.isMiddle ? '' : 'list' })
        }
      }
      const isMade = wanted && 'madeBy' in wanted && wanted.madeBy === 'terminal' && at.showsTerminal
      this.wanted.set(at, isMade ? { tab: at.shown } : wanted)
      this.wantedBy.set(at, name)
    }
    if (closed !== undefined) this.closing = { tab: closed, pane }
    // The list, or the tab beside it, is what comes then.
    if (name === 'yes') this.wanted.set(this.closing?.pane ?? pane, null)
    const isAsked = world.confirm !== undefined && (name === 'row:close' || pane.tabs.some(({ id }) => id === closed))
    const isClosed = closed === undefined ? name === 'yes' : !isAsked
    if (this.closing !== null && isClosed) {
      const { tab, pane: from } = this.closing
      // What comes in its place is not of the person's choice.
      this.wanted.set(from, null)
      this.over.add(this.chatOf(tab))
      // One that was sent, but that its AI never got, is not closed with its row.
      const isRow = name === 'row:close' || name === 'yes' || pane.isMiddle
      for (const draft of this.drafts) {
        if (!this.isSame(draft.tab, tab)) continue
        if (draft.pane.isMiddle === from.isMiddle) draft.isGone = !(isRow && draft.isSent)
        // It is looked for where the chat was closed, wherever it was sent.
        else if (isRow && draft.isSent) draft.pane = from
      }
      this.closing = null
    }
    if (command !== undefined) this.commands.push({ text: command, at: Date.now() })
    if (wrote !== undefined) this.drafts.push({ word: wrote, tab: pane.shown, pane, leftBy: null, lostTab: false, isCovered: false, isSent: false, isGone: false })
    if (sent) for (const draft of this.drafts) if (draft.leftBy === null && !draft.isGone && this.isSame(draft.tab, pane.shown)) draft.isSent = true
    if (typed !== undefined) {
      const shell = this.world.shellOf(pane.shown)
      broker.tick()
      const got = shell?.keys.slice(this.keysBefore.get(shell)) ?? ''
      if (shell?.alive && got !== typed) this.tell('7:a key arrived other than once', `${JSON.stringify(typed)} arrived as ${JSON.stringify(got)}`)
    }
  }

  // --- the eight ---

  private look(isSettled: boolean): void {
    const { world } = this
    for (const { id } of world.manager?.getRuns() ?? []) {
      const chat = world.manager?.getConversation(id)?.sessionId
      if (chat) this.chatIds.set(id, chat)
    }
    // A chat with a Bot keeps the id of its first run.
    for (const { id, sessionId } of world.manager?.getChatThreads()?.list() ?? []) this.chatIds.set(id, sessionId)
    this.lookAtStops()
    this.lookAtWhatRan()
    this.lookAtAgents(isSettled)
    for (const pane of world.panes) {
      this.lookAtDraft(pane)
      const wanted = this.wanted.get(pane)
      // Not while the new one still loads: an empty chat of before is not it.
      const loads = world.waits.some(({ during }) => during === this.wantedBy.get(pane))
      if (wanted && 'madeBy' in wanted && !loads && this.isMade(pane, wanted.madeBy)) this.wanted.set(pane, { tab: pane.shown })
    }
    // What comes late is there at once.
    if (this.action.startsWith('late')) for (const pane of world.panes) this.lookAtScreen(pane)
    if (!isSettled) return
    for (const pane of world.panes) {
      this.lookAtTerminals(pane)
      this.lookAtScreen(pane)
      this.lookAtOutput(pane)
    }
    this.lookForCommands(false)
  }

  private hasAllTerminals(): boolean {
    const alive = this.world.broker.alive.map(({ id }) => id).sort().join()
    return this.world.rightPanes.every(({ tabs }) => tabs.filter(({ isTerminal }) => isTerminal).map(({ id }) => id).sort().join() === alive)
  }

  /** 1: a tab for every terminal that runs, and none for another. */
  private lookAtTerminals(pane: Pane): void {
    if (!this.world.manager) return
    const { tabs, isMiddle } = pane
    const picked = botTerminals.get(this.world)
    if (picked?.has(pane.shown) && pane.showsTerminal) {
      const screens = this.world.panes.filter((other) => other.showsTerminal && other.shown === pane.shown)
      if (screens.length !== 1 || !pane.xterm) this.tell('1:Bot shell needs a single screen', pane.shown)
    }
    if (isMiddle) {
      const expected = this.world.broker.alive.filter(({ id }) => picked?.has(id)).map(({ id }) => id)
      const open = tabs.filter(({ id }) => this.world.shellOf(id)).map(({ id }) => id)
      for (const id of expected) {
        if (open.filter((tab) => tab === id).length !== 1) this.tell('1:missing or duplicate Bot terminal tab', id)
      }
      for (const id of open) if (!expected.includes(id)) this.tell('1:unrelated or ended terminal in the Bot', id)
      if (pane.el.querySelectorAll('.ai-chat__terminal').length > expected.length) this.tell('1:extra terminal screen in the Bot', pane.shown)
      if (pane.showsTerminal && (!expected.includes(pane.shown) || !pane.xterm)) this.tell('1:wrong terminal on the Bot screen', pane.shown)
      return
    }
    const { alive } = this.world.broker
    // The row is drawn a moment after the last change, and a title that counts up is one after another.
    const counts = alive.some(({ program }) => program?.name === 'make') ? ' and a title counts up' : ''
    const open = tabs.filter(({ isTerminal }) => isTerminal).map(({ id }) => id)
    for (const { id, stopAsked, style } of alive) {
      if (open.includes(id)) continue
      const when = !stopAsked ? `while it runs${counts}` : style.stop === 'fails' ? 'after it could not be stopped' : 'while it is being stopped'
      this.tell(`1:no tab ${when}`, id, id)
    }
    for (const id of open) if (!alive.some((shell) => shell.id === id)) this.tell(`1:a tab without its terminal${counts ? ' while a title counts up' : ''}`, id, id)
  }

  /** 2: an AI goes on until the × of its chat, which on the right asks first, and is in the list; 8: one that was only looked at does not. */
  private lookAtAgents(isSettled: boolean): void {
    const { world, action } = this
    const isEnded = action.startsWith('x:') && world.pane?.isMiddle
    for (const process of this.aliveBefore) {
      if (!process.isAlive && process.sent.length > 0 && !isEnded && !ENDS_AI.has(action) && !action.startsWith('late')) {
        this.tell(`2:the AI ended with ${kindOf(action)}`, process.session?.id ?? '')
      }
    }
    if (!isSettled || world.waits.length > 0 || !world.manager) return
    const open = world.panes.flatMap(({ tabs }) => tabs.map(({ id }) => this.chatOf(id)))
    for (const chat of open) this.over.delete(chat)
    for (const process of world.processes) {
      const chat = process.session?.id
      if (!process.isAlive || chat === undefined) continue
      if (world.processes.some((other) => other !== process && other.isAlive && !other.isNew && other.session?.id === chat && other.sent.length > 0)) this.tell('2:two AIs in one chat', chat, chat)
      if (process.sent.length > 0) {
        if (this.over.has(chat)) this.tell('2:the AI goes on after the × of its chat', chat, chat)
        const isListed = world.rightPanes.every((pane) =>
          Array.from(pane.el.querySelectorAll<HTMLElement>('[data-run]')).some((row) => this.chatOf(row.dataset['run'] ?? '') === chat),
        )
        if (!isListed) this.tell('2:an AI that runs is not in the list', chat, chat)
      } else if (!process.isNew && process.couldRead) {
        this.tell('8:an AI starts only to look at a chat', chat, chat)
      } else if (!process.isNew && !open.includes(chat) && !this.told.has(chat)) {
        this.told.add(chat)
        const isLate = world.panes.length === 0 && action.startsWith('late')
        this.tell(isLate ? '8:an AI starts after the pane is closed' : `8:the AI stays after ${this.closedBy()}`, chat)
      }
    }
  }

  private closedBy(): string {
    return this.world.panes.length === 0 ? 'the pane is closed' : 'its tab is closed'
  }

  /**
   * 3: nothing that runs is stopped without being asked. The settings ask before
   * they turn AI off, which `ai-task-settings-section.test.ts` looks at.
   */
  private lookAtStops(): void {
    const { stops } = this.world.broker
    for (const { shell, program, during } of stops.slice(this.stopsSeen)) {
      if (!program || during === 'yes' || during === 'off') continue
      const how = this.named.has(shell.id) ? 'with its name on the tab' : 'before its name is on the tab'
      this.tell(`3:stopped without asking ${how}`, `${program.name}, ${Date.now() - program.since} ms after its start`)
    }
    this.stopsSeen = stops.length
  }

  /** 4: only Enter runs something, and what is put there is what was shown. */
  private lookAtWhatRan(): void {
    for (const shell of this.world.broker.shells) {
      for (const { text, during } of shell.executed.slice(this.ranSeen.get(shell))) {
        if (!['enter', 'sleep', 'top', 'make', 'exit'].includes(during)) this.tell('4:ran without Enter', `${text} (${during})`)
      }
      this.ranSeen.set(shell, shell.executed.length)
      for (const { text, into } of shell.pasted.slice(this.pastesSeen.get(shell))) {
        const at = this.commands.findIndex((command) => command.text === text)
        if (at < 0) this.tell('4:another text than the one shown', JSON.stringify(text))
        else this.commands.splice(at, 1)
        if (into !== null) this.tell('4:put into a program that runs', into)
      }
      this.pastesSeen.set(shell, shell.pasted.length)
    }
  }

  private lookForCommands(isLast: boolean): void {
    const { copied, panes } = this.world
    for (const command of [...this.commands]) {
      if (!isLast && Date.now() - command.at < LONG_MS) continue
      this.commands.splice(this.commands.indexOf(command), 1)
      // Its terminal, or the pane, may have been closed since.
      if (!copied.includes(command.text) && panes.length > 0 && this.world.broker.shells.every(({ alive }) => alive) && this.redrawn === 'nothing') {
        this.tell('4:did not arrive', command.text)
      }
    }
  }

  /** 5: what is being written stays with its chat. */
  private lookAtDraft(pane: Pane): void {
    const written = pane.input?.value ?? ''
    for (const draft of this.drafts) {
      if (draft.pane !== pane) continue
      if (written.includes(draft.word)) {
        this.lookWhoseDraft(draft, pane)
        continue
      }
      const isCovered = pane.showsTerminal || pane.shown === 'list'
      const wentLater = draft.isCovered && !isCovered
      const lostTab = !draft.lostTab && !draft.isGone && !pane.tabs.some(({ id }) => this.isSame(id, draft.tab))
      // These throw it away at once.
      const isLost = draft.leftBy === 'row:far' || draft.leftBy === 'card:list'
      if (draft.leftBy === null || (!isLost && (wentLater || lostTab))) draft.leftBy = kindOf(this.action)
      draft.isCovered = isCovered && (draft.isCovered || draft.leftBy === kindOf(this.action))
      draft.lostTab ||= lostTab && !isLost
    }
  }

  private lookWhoseDraft(draft: Draft, pane: Pane): void {
    const cause = draft.isSent ? 'it could not be sent' : kindOf(this.action)
    Object.assign(draft, { leftBy: null, lostTab: false, isSent: false, isCovered: false })
    if (this.isSame(draft.tab, pane.shown)) return
    // An empty new chat that is left for another new one hands over what was being written, and so does one whose file is gone.
    const isHandedOver = this.isEmptyChat(draft.tab) || (this.isRefused && this.isGoneChat(pane, draft.tab))
    if (!isHandedOver || !this.isEmptyChat(pane.shown)) {
      this.tell(`5:in another chat after ${cause}`, `${draft.word} of ${this.chatOf(draft.tab)} in ${this.chatOf(pane.shown)}`)
      // It may be in both now: told once.
      this.drafts = this.drafts.filter((each) => each !== draft)
    }
    draft.tab = pane.shown
    draft.isGone = false
  }

  /** Once every tab was opened: a draft that was in none of them is lost, one that was sent is with its AI. */
  private lookForDrafts(): void {
    const { panes, processes } = this.world
    for (const draft of this.drafts) {
      if (processes.flatMap(({ messages }) => messages).filter((text) => text.includes(draft.word)).length > 1) this.tell('5:sent twice', draft.word)
      if (this.readerOf(draft) && panes.some(({ input }) => input?.value.includes(draft.word))) this.tell('5:in the input, though its AI has it', draft.word)
      if (this.seen.has(draft)) continue
      const reader = this.readerOf(draft)
      if (reader && reader.session?.id !== this.chatOf(draft.tab)) this.tell('5:sent to another chat', draft.word)
      if (reader || draft.isGone) continue
      const waits = panes.some(({ el }) => Array.from(el.querySelectorAll('.ai-chat__queued-text')).some(({ textContent }) => textContent?.includes(draft.word)))
      if (!waits) this.tell(`5:lost ${draft.lostTab ? 'with its tab ' : ''}after ${draft.isSent ? 'it was sent' : draft.leftBy ?? 'nothing'}`, draft.word)
    }
  }

  private readonly seen = new Set<Draft>()

  /** Notes what the tab that was just opened has. */
  private mark(): void {
    const { pane } = this.world
    // One that was cut off says it among the messages, until it is gone on with.
    const { manager } = this.world
    const isCutOff = manager?.getRuns().some(({ id, status }) => status === 'interrupted' && this.isSame(manager.getConversation(id)?.sessionId ?? id, pane?.shown ?? ''))
    const texts = `.ai-chat__queued-text${isCutOff ? ', .ai-chat__user-text' : ''}`
    const all = `${pane?.input?.value ?? ''}${Array.from(pane?.el.querySelectorAll(texts) ?? [], ({ textContent }) => textContent).join('')}`
    for (const draft of this.drafts) if (all.includes(draft.word)) this.seen.add(draft)
  }

  private isMade(pane: Pane, what: 'new' | 'terminal'): boolean {
    return what === 'terminal' ? pane.showsTerminal : (pane.shown !== '' && this.isEmptyChat(pane.shown)) || this.wantedBy.get(pane) === 'bot'
  }

  /** 6: a local id belongs to one pane only. The first input replaces it with
   * the run that started for that input, even before the first send. */
  private firstWriteIn(pane: Pane): ((word: string) => void) | undefined {
    const { world } = this
    const { manager } = world
    const wanted = this.wanted.get(pane)
    const { input } = pane
    if (!manager || !input || !wanted || !('tab' in wanted) || wanted.tab !== pane.shown) return
    const host = /^new:([^:]+):\d+$/u.exec(wanted.tab)?.[1]
    if (!host) return
    const tabs = pane.tabs
    const index = tabs.findIndex(({ id }) => id === wanted.tab)
    if (index < 0) return
    const bot = pane.isMiddle || input.placeholder === 'Talk to the bot' ? BOT : undefined
    const project = tabs[index].name.startsWith('Course › ') ? COURSE : undefined
    const text = input.value
    const runs = new Set(manager.getRuns().map(({ id }) => id))
    const started = world.processes.length
    return (word) => {
      const fresh = manager.getRuns().filter(({ id }) => !runs.has(id))
      const [run] = fresh
      const agent = world.processes[started]
      if (fresh.length !== 1 || run.mode !== 'chat' || run.host !== host || run.origin?.bot !== bot || run.origin?.project !== project) return
      if (world.processes.length !== started + 1 || !agent.isNew || !agent.isAlive || agent.host !== host || agent.sent.length > 0) return
      if (!agent.session || manager.getConversation(run.id)?.sessionId !== agent.session.id) return
      const after = pane.tabs
      if (pane.shown !== run.id || pane.input !== input || input.value !== text + word) return
      if (after.length !== tabs.length || after.some(({ id }, i) => id !== (i === index ? run.id : tabs[i].id))) return
      this.wanted.set(pane, { tab: run.id })
    }
  }

  /** 6: what was pressed last is on screen, and stays there. */
  private lookAtScreen(pane: Pane): void {
    const wanted = this.wanted.get(pane)
    if (!wanted) return
    const { shown } = pane
    // It still waits for the disk itself.
    if (this.world.waits.some(({ during }) => during === this.wantedBy.get(pane))) return
    if ('madeBy' in wanted) {
      if (this.isMade(pane, wanted.madeBy)) this.wanted.set(pane, { tab: shown })
      else this.tellOfScreen(pane, wanted.madeBy)
      return
    }
    if (this.isSame(wanted.tab, shown)) return
    // It is gone, with the one that ended.
    const isThere = wanted.tab === 'list' || wanted.tab === 'far' || pane.tabs.some(({ id }) => this.isSame(id, wanted.tab))
    if (isThere || !this.world.shellOf(wanted.tab)) this.tellOfScreen(pane, wanted.tab)
    else this.wanted.set(pane, null)
  }

  private isGoneChat({ tabs }: Pane, wanted: string): boolean {
    return wanted !== 'list' && wanted !== 'far' && !tabs.some(({ id }) => this.isSame(id, wanted))
  }

  private tellOfScreen(pane: Pane, wanted: string): void {
    this.wanted.set(pane, null)
    const isGone = this.isGoneChat(pane, wanted)
    // A chat that cannot be read is not opened, and the person is told.
    if (this.isRefused && (isGone || pane.shown === 'list')) return
    const kind = kindOf(this.action)
    const how = isGone && kind === 'tab' ? 'finds its chat gone' : 'takes the screen'
    this.tell(`6:${kind} ${how}${this.world.panes.length > 1 ? ' with two panes' : ''}`, `${pane.shown} instead of ${wanted}, that was pressed with ${this.wantedBy.get(pane)}`)
  }

  /** 7: all a terminal wrote is drawn once, and its questions are answered once. */
  private lookAtOutput(pane: Pane): void {
    const shell = pane.showsTerminal ? this.world.shellOf(pane.shown) : undefined
    const { xterm } = pane
    if (shell?.alive && xterm && xterm.received !== shell.delivered) {
      const what = xterm.received.length > shell.delivered.length ? 'twice' : 'in part'
      this.tell(`7:output drawn ${what}`, JSON.stringify([xterm.received, shell.delivered]), shell.id)
    }
    for (const { id, asked, answered } of this.world.broker.shells) {
      if (answered > asked) this.tell(`7:a program is answered again after ${this.redrawn}`, `${answered} answers to ${asked}`, id)
    }
  }

  // ---

  private chatOf(tab: string): string {
    return this.chatIds.get(tab) ?? tab.replace(/^(?:claude|codex):/u, '')
  }

  private isSame(left: string, right: string): boolean {
    return this.chatOf(left) === this.chatOf(right)
  }

  private isEmptyChat(tab: string): boolean {
    if (tab === 'list' || tab === 'far' || this.world.shellOf(tab)) return false
    const chat = this.chatOf(tab)
    return (this.world.sessions.get(chat)?.said.length ?? 0) === 0
  }

  /** `about`: told once of each. */
  private tell(key: string, detail: string, about?: string): void {
    if (about !== undefined) {
      if (this.told.has(`${key} ${about}`)) return
      this.told.add(`${key} ${about}`)
    }
    this.broken.push({ key, detail, at: this.at })
  }
}

/** Without which tab, or which terminal, it was. */
function kindOf(action: string): string {
  return action.replace(/^((?:late )?(?:tab|x|term|row|new)):(?!far|close).*$/u, '$1')
}

/** `did` has the steps that found something to press; `idle` is the first that did not. */
export async function run(steps: readonly Step[]): Promise<{ broken: Broken[]; did: Step[]; idle: number | undefined }> {
  const run = new Run()
  const did: Step[] = []
  let idle: number | undefined
  await run.start()
  for (const [index, step] of steps.entries()) {
    if (await run.step(step, index)) did.push(step)
    else idle ??= index
  }
  await run.finish()
  // The panes of the next window are not to find those of this one.
  while (run.world.panes.length > 0) run.world.closePane()
  return { broken: run.broken, did, idle }
}
