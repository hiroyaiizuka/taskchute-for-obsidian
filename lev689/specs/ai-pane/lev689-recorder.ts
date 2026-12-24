import type { Page } from "@playwright/test"
import { PLUGIN_ID } from "../../helpers/aiTask"

// LEV-689: runs inside Obsidian and writes down what the person sees and where the keyboard goes.

export interface Moment {
  /** ms since the page began. */
  t: number
  /** The note the person types in is drawn. */
  note: boolean
  /** The views drawn in the main area. */
  front: string
  /** Tabs in the main area. */
  tabs: number
  /** Where the keyboard goes. */
  focus: string
  right: boolean
  left: boolean
  scroll: number
  /** Line and column of the caret, from 1. */
  caret: string
  /** The due task shows as running in the TaskChute the person has open. */
  row: boolean
  /** The day that TaskChute is on. */
  day: string
  /** TaskChute views in the page. */
  views: number
  /** A conversion is under way in the note. */
  composing: boolean
}

export interface BackgroundView {
  askedAt: number
  openedAt: number
  closedAt: number
  got: boolean
  /** Right after it was made. */
  inPage: boolean
  /** Obsidian left a stand-in in it, before anything asked for the real view. */
  standIn: boolean | null
  deferred: boolean
  listed: number
  inLayout: number
  /** Half a second after it closed. */
  closing: boolean | null
  stillInPage: boolean
  stillAttached: boolean
}

export interface Recording {
  start: number
  end: number
  frames: number
  longestFrame: number
  moments: Moment[]
  checks: { t: number; by: string }[]
  events: { t: number; name: string; detail: string }[]
  /** Every key: where it went. */
  keys: { t: number; key: string; to: string }[]
  composition: { t: number; name: string; data: string; to: string }[]
  background: BackgroundView[]
  listeners: Record<string, number>
  /** What the plugin warned about. */
  warnings: string[]
}

interface Leaf {
  view: { containerEl: HTMLElement; getViewType(): string; getCurrentDateString?(): string; isClosingOrClosed?: boolean; editor?: Editor }
  isDeferred?: boolean
  setViewState(...args: unknown[]): Promise<void>
  parent?: unknown
}
interface Editor {
  getValue(): string
  setValue(value: string): void
  getCursor(): { line: number; ch: number }
  setCursor(at: { line: number; ch: number }): void
  scrollIntoView(range: unknown, center: boolean): void
  focus(): void
  posToOffset(at: { line: number; ch: number }): number
  cm?: { composing: boolean; contentDOM: HTMLElement & { editContext?: EventTarget | null } }
}
interface Session { view: { leaf: Leaf }; close(): void }

interface Host {
  app: {
    workspace: {
      getLeavesOfType(type: string): Leaf[]
      iterateAllLeaves(run: (leaf: Leaf) => void): void
      getLayout(): unknown
      getLeaf(...args: unknown[]): Leaf
      createLeafInParent(...args: unknown[]): Leaf
      on(name: string, run: (arg: Leaf | null) => void): unknown
      rightSplit: { collapsed: boolean }
      leftSplit: { collapsed: boolean }
      _: Record<string, unknown[]>
    }
    vault: { _: Record<string, unknown[]> }
    metadataCache: { _: Record<string, unknown[]> }
    plugins: { plugins: Record<string, unknown> }
  }
  __lev689?: { rec: Recording; note: Leaf; user: Leaf | null; stop(): void }
}

/** `note` is the path of the note the person types in, `due` the task whose time comes. */
export async function startRecording(page: Page, note: string, due: string): Promise<void> {
  await page.evaluate(
    ([id, notePath, duePath]) => {
      const host = window as unknown as Host
      const { workspace, vault, metadataCache, plugins } = host.app
      const noteLeaf = workspace
        .getLeavesOfType("markdown")
        .find((leaf) => (leaf.view as unknown as { file?: { path: string } }).file?.path === notePath)
      if (!noteLeaf) throw new Error("the note is not open")
      const user = workspace.getLeavesOfType("taskchute-view")[0] ?? null
      const now = () => performance.now()
      const drawn = (el: Element | null | undefined) => !!el && el.isConnected && el.getClientRects().length > 0
      const where = (el: Element | null): string => {
        if (!el || el === document.body) return "nowhere"
        if (noteLeaf.view.containerEl.contains(el)) return "note"
        const type = el.closest("[data-type]")?.getAttribute("data-type")
        return `${type ?? "other"}:${el.tagName.toLowerCase()}${el.classList.length ? `.${[...el.classList].slice(0, 2).join(".")}` : ""}`
      }
      const listenerCount = () => {
        const counts: Record<string, number> = {}
        for (const [name, source] of Object.entries({ workspace, vault, metadataCache })) {
          for (const [event, list] of Object.entries(source._ ?? {})) if (list.length) counts[`${name}.${event}`] = list.length
        }
        return counts
      }
      const rec: Recording = {
        start: now(), end: 0, frames: 0, longestFrame: 0, moments: [], checks: [], events: [], keys: [], composition: [], background: [],
        listeners: {}, warnings: [],
      }
      const look = (): Omit<Moment, "t"> => ({
        note: drawn(noteLeaf.view.containerEl),
        front: [...document.querySelectorAll(".mod-root .workspace-leaf > .workspace-leaf-content")]
          .filter(drawn).map((el) => el.getAttribute("data-type") ?? "?").join("+"),
        tabs: document.querySelectorAll(".mod-root .workspace-tab-header").length,
        focus: where(document.activeElement),
        right: !workspace.rightSplit.collapsed,
        left: !workspace.leftSplit.collapsed,
        scroll: Math.round(noteLeaf.view.containerEl.querySelector(".cm-scroller")?.scrollTop ?? -1),
        caret: (({ line, ch }) => `${line + 1}:${ch + 1}`)(noteLeaf.view.editor!.getCursor()),
        row: !!user?.view.containerEl.querySelector(`.task-item[data-task-path="${CSS.escape(duePath)}"] .play-stop-button.stop`),
        day: user?.view.getCurrentDateString?.() ?? "",
        views: document.querySelectorAll(".taskchute-view-root").length,
        composing: noteLeaf.view.editor?.cm?.composing === true,
      })
      let last = ""
      let lastFrame = now()
      let running = true
      const frame = () => {
        if (!running) return
        const t = now()
        rec.frames += 1
        rec.longestFrame = Math.max(rec.longestFrame, t - lastFrame)
        lastFrame = t
        const state = look()
        const key = JSON.stringify(state)
        if (key !== last) rec.moments.push({ t, ...state })
        last = key
        window.requestAnimationFrame(frame)
      }
      window.requestAnimationFrame(frame)

      window.addEventListener("keydown", (e) => rec.keys.push({ t: now(), key: e.key, to: where(e.target as Element) }), true)
      for (const name of ["compositionstart", "compositionupdate", "compositionend"] as const) {
        window.addEventListener(name, (e) => rec.composition.push({ t: now(), name, data: e.data, to: where(e.target as Element) }), true)
        // Where the editor takes its text from an EditContext, the page itself hears nothing.
        noteLeaf.view.editor?.cm?.contentDOM.editContext?.addEventListener(name, () => rec.composition.push({ t: now(), name, data: "", to: "note" }))
      }
      for (const name of ["focusin", "focusout"] as const) {
        window.addEventListener(name, (e) => rec.events.push({ t: now(), name, detail: where(e.target as Element) }), true)
      }
      for (const name of ["blur", "focus"] as const) {
        window.addEventListener(name, (e) => { if (e.target === window) rec.events.push({ t: now(), name: `window-${name}`, detail: "" }) }, true)
      }
      workspace.on("active-leaf-change", (leaf) => rec.events.push({ t: now(), name: "active-leaf", detail: leaf?.view.getViewType() ?? "none" }))
      workspace.on("layout-change", () => rec.events.push({ t: now(), name: "layout-change", detail: "" }))

      rec.listeners = listenerCount()

      const plugin = plugins.plugins[id] as {
        aiTaskAmbientScheduler?: { checkNow(...args: unknown[]): unknown }
        taskChuteViews: { createBackgroundView(...args: unknown[]): Promise<Session | null> }
        _log?(level?: string, ...args: unknown[]): void
      }
      const log = plugin._log?.bind(plugin)
      plugin._log = (level, ...args) => {
        if (level === "warn" || level === "error") rec.warnings.push(args.map(String).join(" ").slice(0, 200))
        log?.(level, ...args)
      }
      const scheduler = plugin.aiTaskAmbientScheduler
      if (scheduler) {
        const check = scheduler.checkNow.bind(scheduler)
        scheduler.checkNow = (...args) => {
          rec.checks.push({ t: now(), by: window.event?.type ?? "timer" })
          return check(...args)
        }
      }
      let beingMade: BackgroundView | null = null
      const watch = (leaf: Leaf): Leaf => {
        const entry = beingMade
        if (!entry || entry.standIn !== null) return leaf
        const set = leaf.setViewState.bind(leaf)
        leaf.setViewState = async (...args) => {
          await set(...args)
          entry.standIn ??= leaf.isDeferred === true
        }
        return leaf
      }
      const getLeaf = workspace.getLeaf.bind(workspace)
      workspace.getLeaf = (...args) => watch(getLeaf(...args))
      const createLeafInParent = workspace.createLeafInParent.bind(workspace)
      workspace.createLeafInParent = (...args) => watch(createLeafInParent(...args))
      const views = plugin.taskChuteViews
      const create = views.createBackgroundView.bind(views)
      views.createBackgroundView = async (...args) => {
        const entry: BackgroundView = {
          askedAt: now(), openedAt: 0, closedAt: 0, got: false, inPage: false, standIn: null, deferred: false, listed: 0, inLayout: 0,
          closing: null, stillInPage: false, stillAttached: false,
        }
        rec.background.push(entry)
        // The leaf is made before the first await.
        beingMade = entry
        const making = create(...args)
        beingMade = null
        const session = await making
        entry.openedAt = now()
        if (!session) return session
        const { leaf } = session.view
        const { view } = leaf
        entry.got = true
        entry.inPage = view.containerEl.isConnected
        entry.deferred = leaf.isDeferred === true
        entry.listed = workspace.getLeavesOfType("taskchute-view").length
        entry.inLayout = JSON.stringify(workspace.getLayout()).split('"taskchute-view"').length - 1
        const close = session.close.bind(session)
        session.close = () => {
          close()
          entry.closedAt = now()
          window.setTimeout(() => {
            entry.closing = view.isClosingOrClosed ?? null
            entry.stillInPage = view.containerEl.isConnected
            workspace.iterateAllLeaves((other) => { if (other === leaf) entry.stillAttached = true })
          }, 500)
        }
        return session
      }
      host.__lev689 = {
        rec, note: noteLeaf, user,
        stop: () => {
          running = false
          rec.end = now()
          const after = listenerCount()
          rec.listeners = Object.fromEntries(
            [...new Set([...Object.keys(rec.listeners), ...Object.keys(after)])]
              .map((name) => [name, (after[name] ?? 0) - (rec.listeners[name] ?? 0)] as const)
              .filter(([, change]) => change !== 0),
          )
        },
      }
    },
    [PLUGIN_ID, note, due] as const,
  )
}

export async function pageNow(page: Page): Promise<number> {
  return page.evaluate(() => performance.now())
}

/** How far the background work is. */
export async function progress(page: Page): Promise<{ now: number; checks: number[]; asked: number; closedAt: number }> {
  return page.evaluate(() => {
    const { rec } = (window as unknown as Host).__lev689!
    return {
      now: performance.now(),
      checks: rec.checks.map((check) => check.t),
      asked: rec.background.length,
      closedAt: rec.background.length && rec.background.every((b) => b.closedAt || !b.got) ? Math.max(...rec.background.map((b) => b.closedAt || b.openedAt)) : 0,
    }
  })
}

export async function noteNow(page: Page): Promise<{ text: string; cursor: number }> {
  return page.evaluate(() => {
    const { editor } = (window as unknown as Host).__lev689!.note.view
    return { text: editor!.getValue(), cursor: editor!.posToOffset(editor!.getCursor()) }
  })
}

export async function stopRecording(page: Page): Promise<Recording> {
  return page.evaluate(() => {
    const state = (window as unknown as Host).__lev689!
    state.stop()
    return state.rec
  })
}

/** What the person went through between two times. */
export function during(rec: Recording, from: number, to: number) {
  let noteHidden = 0
  let focusAway = 0
  let extraTabs = 0
  let rightOpen = 0
  const fronts = new Set<string>()
  const focuses = new Set<string>()
  const scrolls: number[] = []
  const base = [...rec.moments].reverse().find((m) => m.t <= from) ?? rec.moments[0]
  rec.moments.forEach((moment, i) => {
    const start = Math.max(moment.t, from)
    const end = Math.min(rec.moments[i + 1]?.t ?? rec.end, to)
    if (end <= start) return
    const ms = end - start
    if (!moment.note) noteHidden += ms
    if (moment.focus !== "note") { focusAway += ms; focuses.add(moment.focus) }
    if (moment.tabs > base.tabs) extraTabs += ms
    if (moment.right && !base.right) rightOpen += ms
    if (moment.front !== base.front) fronts.add(moment.front)
    if (moment.note) scrolls.push(moment.scroll)
  })
  return {
    noteHiddenMs: Math.round(noteHidden),
    focusAwayMs: Math.round(focusAway),
    otherFronts: [...fronts],
    otherFocus: [...focuses],
    tabsBefore: base.tabs,
    mostTabs: Math.max(base.tabs, ...rec.moments.filter((m) => m.t >= from && m.t <= to).map((m) => m.tabs)),
    extraTabMs: Math.round(extraTabs),
    rightOpenMs: Math.round(rightOpen),
    scrollMoved: scrolls.length ? Math.max(...scrolls) - Math.min(...scrolls) : 0,
  }
}

/** How often a conversion ended while the background view was there or in the second after it. */
export function conversionsCut(rec: Recording): number {
  const view = rec.background[0]
  if (!view) return 0
  return rec.moments.filter((m, i) => i > 0 && rec.moments[i - 1].composing && !m.composing && m.t >= view.askedAt && m.t <= (view.closedAt || view.openedAt) + 1_000).length
}

/** Every character of `got` in the order of `sent`: what is missing, and whether anything is out of place. */
export function compareText(sent: string, got: string): { lost: number; lostText: string; inOrder: boolean } {
  let at = 0
  let lostText = ""
  for (const ch of sent) {
    if (at < got.length && got[at] === ch) at += 1
    else lostText += ch
  }
  return { lost: lostText.length, lostText: lostText.slice(0, 300), inOrder: at === got.length }
}
