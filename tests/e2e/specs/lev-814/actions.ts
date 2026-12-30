import type { Locator, Page } from "@playwright/test"
import { centers, chat, Evidence, group, more, row, type State, wait, x11 } from "./observe"

export const menu = (page: Page) => page.locator(".menu:visible .menu-item-title")
const menuTitle = (page: Page, title: string) => page.locator(".menu-item-title", { hasText: new RegExp("^" + title + "$") })
export const plus = (page: Page, name: string) => group(page, name).locator('.ai-chat__group-head button[aria-label="New chat"]')

export async function allChats(page: Page) {
  const list = chat(page).locator(".ai-chat__list")
  await chat(page).waitFor({ state: "visible" })
  if (!await list.isVisible()) {
    const toggle = chat(page).locator(".ai-chat__toggle-list:visible")
    if (await toggle.isVisible()) await toggle.click()
    else await chat(page).locator(".ai-chat__back:visible").click()
  }
  const all = list.locator(".ai-chat__list-tab.is-all")
  if (await all.isVisible() && await all.getAttribute("aria-pressed") !== "true") await all.click()
  await group(page).waitFor({ state: "visible" })
}

export async function leftMenu(page: Page, name = "Zeta") {
  await row(page, name).hover()
  await row(page, name).locator(".bot-view__more").click()
}

function item(page: Page, title: string) {
  return page.locator(".menu:visible .menu-item", { has: menuTitle(page, title) })
}

async function press(e: Evidence, page: Page, target: Locator, title: string, label: string, native: boolean) {
  const before = await e.current()
  const foreground = native ? x11("getactivewindow") : undefined
  if (native) e.record({ label, title, foreground, expected: e.popId, time: Date.now() })
  if (native && foreground !== e.popId) {
    throw Error("popout not in foreground before click")
  }
  let afterClick
  try {
    await target.click()
  } finally {
    if (native) {
      afterClick = x11("getactivewindow")
      e.record({ label, afterClick, time: Date.now() })
    }
  }
  const after = await e.current()
  const events = after.events.slice(before.events.length)
  const event = events[0]
  const delivered = events.length === 1 && event.trusted && event.title === title &&
    event.window === (page === e.main ? "main" : "pop") &&
    (title !== "More" || event.project === "Projects/Zeta.md")
  const confirmed = delivered && (!native || afterClick === e.popId)
  e.record({ label, title, foreground, afterClick, events, delivered, confirmed })
  if (!confirmed) throw Error("unconfirmed click or foreground: " + title)
  return event
}

export async function choose(e: Evidence, page: Page, title: string, label: string) {
  await e.snap(label + "-menu")
  await press(e, page, item(page, title), title, label, false)
  await wait(600)
  return e.snap(label, true)
}

export function unchanged(e: Evidence, before: State, after: State) {
  e.check(before.writes.data === after.writes.data && before.writes.settings === after.writes.settings &&
    JSON.stringify(before.pins) === JSON.stringify(after.pins), "right action wrote settings or changed pins")
}

export function shown(s: State, win: string, title: string, name = "Zeta") {
  const section = title === "Open memory" ? "memory" : title === "Open rules" ? "rules" : undefined
  return centers(s).some(c => c.window === win && c.visible && c.screenVisible && c.project === "Projects/" + name + ".md" &&
    c.title?.includes(name) && c.tab === (section ? "rules-memory" : "tasks") && c.section === section)
}

async function foregroundChat(e: Evidence, label: string, last: State) {
  if (!e.moved || !e.popId || e.mainId === e.popId) throw Error("native move unconfirmed")
  const from = x11("getactivewindow")
  if (from !== e.popId) x11("windowactivate", "--sync", e.popId)
  const active = await e.current()
  const to = x11("getactivewindow")
  e.record({ label, from, to, osWindowChanged: from !== to, activeLeaf: active.activeLeaf, recent: active.recent,
    activeWindow: active.activeWindow, leafChanged: last.activeLeaf !== active.activeLeaf,
    recentChanged: last.recent !== active.recent })
  if (to !== e.popId) throw Error("cannot activate native popout")
}

export async function right(e: Evidence, page: Page, title: string, label: string) {
  const before = await e.snap(label + "-before")
  const native = page === e.pop
  if (native) await foregroundChat(e, label, before)
  if (!await more(page).isVisible()) {
    e.problem(native ? "preparation" : "product", "right menu button missing")
    await e.snap(label + "-missing", true)
    return
  }
  const button = await press(e, page, more(page), "More", label + "-button", native)
  if (native) e.record({ label, changedAtButton: {
    activeLeaf: before.activeLeaf !== button.activeLeaf, recent: before.recent !== button.recent,
  } })
  const until = Date.now() + 2000
  let titles = await menu(page).allTextContents()
  while (!titles.includes(title) && Date.now() < until) {
    await wait(100)
    titles = await menu(page).allTextContents()
  }
  e.record({ label, titles })
  if (!titles.includes(title)) {
    e.problem("product", "menu item unavailable after confirmed More: " + title)
    const failed = await e.snap(label + "-unavailable", true)
    unchanged(e, before, failed)
    if (titles.length) await page.keyboard.press("Escape")
    return
  }
  e.check(!titles.some(t => /pin|delete/i.test(t)), "unexpected right pin or delete")
  const opened = await e.snap(label + "-menu")
  const choice = await press(e, page, item(page, title), title, label + "-item", native)
  const started = Date.now()
  const loading = native && choice.loaded === false
  const ready = (s: State) => {
    if (native && (s.activeLeaf !== "pop" || s.activeType !== "taskchute-bot")) return false
    if (loading) return s.notices.length > opened.notices.length && centers(s).some(c => c.visible && c.window === "pop")
    return shown(s, native ? "pop" : "main", title)
  }
  let state = await e.current()
  while (!ready(state) && Date.now() - started < 5000) {
    await wait(100)
    state = await e.current()
  }
  e.record({ label, selected: true, choice, loading, waitMs: Date.now() - started, observed: ready(state),
    leafChanged: choice.activeLeaf !== before.activeLeaf, recentChanged: choice.recent !== before.recent })
  await wait(250)
  const after = await e.snap(label, true)
  const notices = after.notices.slice(opened.notices.length)
  if (loading) {
    e.check(ready(after), "command center or notice missing during initial load")
    e.check(notices.length === 1 && notices[0].text === "Failed to open project file", "missing or unexpected load notice")
    e.check(!centers(after).some(c => c.project), "navigated before initial load")
  } else {
    e.check(ready(after), "wrong project, window, field or active tab")
    if (native) e.check(notices.length === 0, "notice during navigation")
  }
  unchanged(e, before, after)
  return { after, loading }
}

export async function stale(e: Evidence, page: Page, title: string) {
  const visible = (await menu(page).allTextContents()).includes(title)
  e.record({ oldMenuSurvived: visible })
  if (!visible) {
    e.unknown("old menu closed before selection")
    return
  }
  const before = await e.snap("stale-before")
  const after = await choose(e, page, title, "stale-after")
  e.check(JSON.stringify(centers(before)) === JSON.stringify(centers(after)) &&
    before.windows.every((w, i) => after.windows[i]?.count === w.count), "stale menu changed destination")
  unchanged(e, before, after)
}
