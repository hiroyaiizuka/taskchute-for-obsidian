/**
 * What a person, and the programs beside them, can do with the pane: each
 * action presses what is on screen, and does nothing when that is not there.
 *
 * `!` before one: the next follows at once. `~` before one: the disk, or the
 * timer that is saved, has not answered yet; `disk`, `disk:last` and `disk:no`
 * let one of those answers come.
 */
import type { StopStyle } from './fakeShells'
import { selectChatKindFor, visitChatRow } from './selectChatKind'
import type { Pane, World } from './chatTabsWorld'
import { closeMenu, itemsOfMenu, resized } from './fakeObsidian'

/** What was pressed to be on screen: a tab's id, or one that is made for it. */
export type Wanted = { tab: string } | { madeBy: 'new' | 'terminal' } | null

export interface Done {
  /** Undefined when it was not about what is on screen. */
  wanted?: Wanted
  /** The tab that was closed with it. */
  closed?: string
  /** Put on the command line of a terminal by it. */
  command?: string
  /** Written, or sent, in the chat on screen. */
  wrote?: string
  sent?: true
  /** Typed in the terminal on screen. */
  typed?: string
}

type Act = (world: World, pane: Pane) => Done | null

/** What needs no pane. */
const WITHOUT_PANE: ReadonlySet<string> = new Set(['open', 'middle', 'reload', 'off', 'on', 'wait', 'reply', 'agent ends', 'program ends', 'shell ends', 'files', 'disk', 'disk:last', 'disk:no', 'yes', 'no'])

const nothing: Done = {}
let words = 0

const press = (el: HTMLElement | undefined, done: Done): Done | null => {
  if (!el) return null
  el.click()
  return done
}

const pickInMenu = (world: World, opener: HTMLElement | undefined, title: string, done: Done): Done | null => {
  closeMenu()
  opener?.click()
  const item = itemsOfMenu().find((each) => each.title === title && !each.isLabel)
  if (!item) return null
  item.press()
  return done
}

/** What was on screen of a narrow pane when its button led to the list. */
const before = new WeakMap<Pane, string>()

const toList = (pane: Pane, done: Done): Done | null => {
  before.set(pane, pane.shown)
  return press(pane.find('.ai-chat__toggle-list'), done)
}

const openRow = (selector: string, wanted: (row: HTMLElement) => Wanted): Act => (world, pane) => {
  if (pane.isMiddle) return null
  if (world.isNarrow && pane.shown !== 'list') toList(pane, nothing)
  const rows = Array.from(pane.el.querySelectorAll<HTMLElement>(selector))
  const row = rows.find(each => !each.closest('.ai-chat__list .is-hidden')) ?? rows.find(visitChatRow)
  if (!row) return world.isNarrow ? { wanted: { tab: 'list' } } : null
  return press(row.querySelector<HTMLElement>('.ai-chat__row-self') ?? undefined, { wanted: wanted(row) })
}

const type = (text: string): Act => (_world, { xterm }) => {
  if (!xterm) return null
  for (const key of text) xterm.type(key)
  return { typed: text }
}

const answer = (button: string): Act => (world) => press(Array.from(world.confirm?.querySelectorAll('button') ?? []).find(({ textContent }) => textContent === button), nothing)

const pressCard = ({ input, el }: Pane, title: string, done: Done): Done | null =>
  press(input && Array.from(el.querySelectorAll<HTMLElement>('.ai-chat__card button')).find(({ textContent }) => textContent === title), done)

const pressNowAnd = (next: string): Act => (_world, pane) => {
  const now = pane.input && pane.find('.ai-chat__queued-send')
  const other = now?.parentElement?.querySelector<HTMLElement>(next)
  now?.click()
  return press(other ?? undefined, nothing)
}

const answerWait = (pick: 'first' | 'last', works: boolean): Act => ({ waits }) => {
  const wait = pick === 'first' ? waits.shift() : waits.pop()
  wait?.answer(works)
  return wait ? nothing : null
}

const newTerminal = (stop: StopStyle, bracketed = true, startMs = 40): Act => (world, pane) => {
  world.broker.nextStyle = { stop, bracketed, startMs }
  const before = world.broker.shells.length
  const done = pickInMenu(world, pane.find('.ai-chat__new'), 'New terminal', { wanted: { madeBy: 'terminal' } })
  if (done && pane.isMiddle && world.manager) {
    const started = world.broker.shells.slice(before)
    if (started.length !== 1) throw new Error(`Bot + started ${started.length} shells`)
    world.botTerminals.add(started[0].id)
  }
  return done
}

const tab = (at: number): Act => (_world, pane) => {
  const found = pane.tabs[at]
  return found ? press(found.button, { wanted: { tab: found.id } }) : null
}

const closeTab = (at: number): Act => (_world, pane) => {
  const found = pane.tabs[at]
  return found ? press(found.close, { closed: found.id }) : null
}

export const ACTIONS = {
  // The list.
  list: (world, pane) => {
    if (pane.isMiddle) return null
    // In a wide pane, and over the list itself, only the command "Open AI chats" leads to it.
    if (!world.isNarrow || pane.shown === 'list') return (pane.view.showList(), { wanted: { tab: 'list' } })
    return toList(pane, { wanted: { tab: 'list' } })
  },
  /** From the list of a narrow pane to what was there before it. */
  back: (world, pane) => {
    const button = pane.find<HTMLButtonElement>('.ai-chat__toggle-list')
    if (!world.isNarrow || pane.isMiddle || pane.shown !== 'list' || button?.disabled) return null
    const tab = before.get(pane)
    return press(button, { wanted: tab === undefined ? null : { tab } })
  },
  'row:a': openRow('[data-session="past-a"]', () => ({ tab: 'claude:past-a' })),
  'row:b': openRow('[data-session="past-b"]', () => ({ tab: 'claude:past-b' })),
  'row:bot': openRow('[data-session="past-bot"]', () => ({ tab: 'claude:past-bot' })),
  'row:live': openRow('[data-run]', (row) => ({ tab: row.dataset['run'] ?? '' })),
  'row:far': openRow('[data-elsewhere]', () => ({ tab: 'far' })),
  'row:close': (_world, pane) => {
    const close = pane.find('[data-run] [aria-label="Stop and close"]')
    selectChatKindFor(close)
    return press(close, { closed: close?.closest<HTMLElement>('[data-run]')?.dataset.run })
  },
  // What can be opened anew.
  new: (world, pane) => pickInMenu(world, pane.find('.ai-chat__new'), 'Claude', { wanted: { madeBy: 'new' } }),
  'new:codex': (world, pane) => {
    if (!pane.isMiddle) return pickInMenu(world, pane.find('.ai-chat__new'), 'Codex', { wanted: { madeBy: 'new' } })
    const opener = pane.find('.ai-chat-model-picker__trigger')
    if (!opener) return null
    opener.click()
    const dialog = opener.ownerDocument.querySelector('.ai-chat-model-picker')
    const host = dialog?.querySelector<HTMLButtonElement>('[data-host="codex"]')
    if (!host) return null
    const wanted: Wanted = host.getAttribute('aria-pressed') === 'true' ? { tab: pane.shown } : { madeBy: 'new' }
    host.click()
    return press(dialog?.querySelector<HTMLButtonElement>('.mod-cta') ?? undefined, { wanted })
  },
  'new:course': (world, pane) => {
    const add = pane.find('.ai-chat__list-heading button')
    selectChatKindFor(add)
    return pickInMenu(world, add, 'Course', { wanted: { madeBy: 'new' } })
  },
  bot: (_world, pane) => (pane.isMiddle ? null : (pane.openBot(), { wanted: { madeBy: 'new' } })),
  term: newTerminal('quick'),
  'term:lingers': newTerminal('lingers'),
  'term:fails': newTerminal('fails'),
  'term:plain': newTerminal('quick', false),
  'term:slow': newTerminal('quick', true, 1200),
  // The past chats with the Bot, in the middle.
  past: (_world, pane) => {
    const fold = pane.list.querySelector<HTMLElement>('.bot-view__fold')
    if (!fold) return null
    if (fold.getAttribute('aria-expanded') === 'false') fold.click()
    const history = pane.list.querySelector<HTMLElement>('.bot-view__all-chats')
    if (history?.getAttribute('aria-expanded') === 'false') history.click()
    return nothing
  },
  'past:first': (_world, pane) =>
    press(pane.list.querySelector<HTMLElement>('.bot-view__chat[title="past-bot"], .bot-view__history-chat[title="past-bot"]') ?? undefined, { wanted: { tab: 'claude:past-bot' } }),
  // The tabs.
  'tab:0': tab(0),
  'tab:1': tab(1),
  'tab:2': tab(2),
  'x:0': closeTab(0),
  'x:1': closeTab(1),
  'x:2': closeTab(2),
  yes: (world, pane) => answer('Stop and close')(world, pane) ?? answer('Close')(world, pane),
  no: answer('Cancel'),
  // In a chat.
  write: (_world, { input }) => {
    if (!input || input.readOnly) return null
    words += 1
    const wrote = `word${words}.`
    input.value += wrote
    input.dispatchEvent(new Event('input'))
    return { wrote }
  },
  send: (_world, { input }) => {
    if (!input?.value.trim()) return null
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    return { sent: true }
  },
  // What was left of a chat can only be read until its AI is started again.
  resume: (_world, { el }) => press(Array.from(el.querySelectorAll('button')).find(({ textContent }) => textContent === 'Resume conversation'), nothing),
  // The first of those that wait, in the middle of a reply.
  now: (_world, pane) => press(pane.input && pane.find('.ai-chat__queued-send'), nothing),
  // Another button of it is pressed before the row is drawn again.
  'now:twice': pressNowAnd('.ai-chat__queued-send'),
  'now:edit': pressNowAnd('[aria-label="Edit"]'),
  put: (_world, pane) => {
    const button = pane.input && pane.find('.ai-chat__to-terminal')
    return press(button, { wanted: { madeBy: 'terminal' }, command: button?.parentElement?.querySelector('code')?.textContent?.trim() })
  },
  'card:list': (_world, pane) => pressCard(pane, 'Open the list of chats', { wanted: { tab: 'list' } }),
  'card:go on': (_world, pane) => pressCard(pane, 'Continue', nothing),
  // In a terminal.
  key: type('k'),
  enter: type('\r'),
  sleep: type('sleep 900\r'),
  top: type('top\r'),
  make: type('make\r'),
  exit: type('exit\r'),
  // What goes on by itself.
  reply: ({ processes }) => {
    const working = processes.filter(({ isWorking, isAlive }) => isWorking && isAlive)
    for (const process of working) process.reply()
    return working.length > 0 ? nothing : null
  },
  'agent ends': ({ processes }) => {
    const alive = processes.filter(({ isAlive }) => isAlive).pop()
    alive?.die()
    return alive ? nothing : null
  },
  'program ends': ({ broker }) => {
    const shell = broker.alive.find(({ program }) => program)
    shell?.prompt()
    return shell ? nothing : null
  },
  'shell ends': ({ broker }) => {
    const [shell] = broker.alive
    shell?.end()
    return shell ? nothing : null
  },
  // From now on, the past chats are there without their AI.
  files: (world) => (world.canRead ? null : ((world.canRead = true), nothing)),
  disk: answerWait('first', true),
  'disk:last': answerWait('last', true),
  'disk:no': answerWait('first', false),
  wait: () => nothing,
  // The panes, and the window.
  close: (world) => (world.closePane(), nothing),
  open: (world) => (world.rightPanes.length > 0 ? null : (world.openPane(), nothing)),
  'pane:2': (world) => (world.rightPanes.length > 1 ? null : (world.openPane(), nothing)),
  middle: (world) => (world.panes.some(({ isMiddle }) => isMiddle) ? null : (world.openPane(true), nothing)),
  'pane:other': ({ panes }) => (panes.length < 2 ? null : (panes.unshift(...panes.splice(-1)), nothing)),
  reload: (world) => (world.reload(), nothing),
  off: (world) => (world.manager ? (world.turnOff(), nothing) : null),
  on: (world) => (world.manager ? null : nothing),
  narrow: (world, { el }) => {
    if (world.isNarrow || world.pane?.isMiddle) return null
    world.isNarrow = true
    resized(el)
    return nothing
  },
} as const satisfies Record<string, Act>

export type ActionName = keyof typeof ACTIONS
export type Step = ActionName | `!${ActionName}` | `~${ActionName}`

export function nameOf(step: Step): ActionName {
  return step.replace(/^[!~]/u, '') as ActionName
}

export function act(name: ActionName, world: World): Done | null {
  const { pane } = world
  const press: Act = ACTIONS[name]
  return pane || WITHOUT_PANE.has(name) ? press(world, pane as Pane) : null
}
