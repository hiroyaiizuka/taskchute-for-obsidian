import type { App } from "obsidian"
import { allChats, right, stale } from "./actions"
import { centers, chat, Evidence, heads, more, type State, version, wait, x11 } from "./observe"

type Position = "none" | "main" | "pop"
type Last = Exclude<Position, "none">

export function arrange(id: string, x: number) {
  x11("windowsize", id, "1420", "980", "windowmove", id, String(x), "10")
}

async function move(e: Evidence) {
  const page = e.main
  const before = await e.snap("original", true)
  if (version !== "base") {
    if (await more(page).isVisible()) await more(page).click()
    else e.problem("product", "no menu before move")
  }
  await e.snap("menu", true)
  const opened = page.context().waitForEvent("page", { timeout: 10_000 }).catch(() => null)
  await page.evaluate(() => {
    const { workspace } = window.app as unknown as App
    const [leaf] = workspace.getLeavesOfType("taskchute-ai-chat")
    workspace.moveLeafToPopout(leaf, { x: 1440, y: 10, size: { width: 1420, height: 980 } })
  })
  const pop = await opened
  if (!pop || pop === page) throw Error("No distinct Playwright page")
  e.pop = pop
  pop.on("pageerror", () => e.problem("product", "page-error in popout"))
  await chat(pop).waitFor({ state: "visible", timeout: 10000 })
  await wait(400)
  const moved = await e.snap("moved", true)
  const [main, other] = moved.windows
  if (moved.windows.length !== 2 || main.doc === other.doc || main.tabs.some(t => t.type === "taskchute-ai-chat") ||
    other.tabs.length !== 1 || other.tabs[0].type !== "taskchute-ai-chat" ||
    !before.windows[0].tabs.some(t => t.id === other.tabs[0].id)) throw Error("Same chat leaf in separate window unconfirmed")
  e.moved = true
  const original = heads(before).find(g => g.path === "Projects/Zeta.md")?.head
  const current = heads(moved).find(g => g.path === "Projects/Zeta.md")?.head
  e.record({ original, current })
  if (!original || current !== original) e.unknown("original heading did not survive the move")
  if (version !== "base") {
    const remaining = await pop.locator(".menu:visible .menu-item-title").count()
    await stale(e, remaining ? pop : page, "Open memory")
  }
}

async function position(e: Evidence, where: Position) {
  await e.main.evaluate(async where => {
    const w = (window.app as unknown as App).workspace
    w.detachLeavesOfType("taskchute-bot")
    for (const leaf of w.getLeavesOfType("empty")) leaf.detach()
    const [chatLeaf] = w.getLeavesOfType("taskchute-ai-chat")
    const [mainLeaf] = w.getLeavesOfType("taskchute-view")
    if (where !== "none") {
      const anchor = where === "main" ? mainLeaf : chatLeaf
      const center = w.createLeafBySplit(anchor, "vertical")
      await center.setViewState({ type: "taskchute-bot", active: true })
    }
    await w.revealLeaf(chatLeaf)
  }, where)
  await wait(450)
  await allChats(e.pop!)
  const state = await e.snap("layout")
  const found = centers(state)
  if (state.windows.length !== 2 || (where === "none" ? found.length !== 0 :
    found.length !== 1 || found[0].window !== where)) throw Error("Command center placement unconfirmed")
}

async function focus(e: Evidence, last: Last, label: string) {
  const id = last === "main" ? e.mainId : e.popId
  if (!id) throw Error("missing native window ID")
  x11("windowactivate", "--sync", id)
  await e.main.evaluate(last => {
    const w = (window.app as unknown as App).workspace
    const [leaf] = w.getLeavesOfType(last === "main" ? "taskchute-view" : "taskchute-ai-chat")
    w.setActiveLeaf(leaf, { focus: true })
  }, last)
  await wait(250)
  const before = await e.snap(label, true)
  const activeId = x11("getactivewindow")
  const confirmed = before.activeLeaf === last && activeId === id
  e.record({ label, requested: last, activeId, id, confirmed, recent: before.recent, activeWindow: before.activeWindow })
  if (!confirmed) throw Error("last active window unconfirmed")
  return before
}

async function compare(e: Evidence, where: Position, last: Last) {
  const pop = e.pop!
  if (!e.moved || !e.popId || !e.mainId) throw Error("native move not verified")
  await position(e, where)
  const start = await focus(e, last, "before")
  const checkTabs = (after: State) => {
    for (const w of start.windows) {
      const end = after.windows.find(v => v.window === w.window)
      const extra = w.window === "pop" && where !== "pop" ? 1 : 0
      e.check(end?.count === w.count + extra && end.empty === w.empty, "unexpected tabs in " + w.window)
    }
    e.check(JSON.stringify(centers(start).filter(c => c.window === "main")) ===
      JSON.stringify(centers(after).filter(c => c.window === "main")), "other window center changed")
  }
  const first = await right(e, pop, "Open memory", "first")
  const startup = where === "none" && last === "pop"
  if (startup && !first?.loading) e.unknown("R5: selection before initial store load not demonstrated")
  if (!first) {
    e.unknown("menu selection not reached, no reselection")
    return
  }
  checkTabs(first.after)
  await e.main.waitForFunction(() => (window.app.plugins.plugins["taskchute-plus"] as {
    bots?: { store: { loaded: boolean } }
  }).bots?.store.loaded, undefined, { timeout: 5000 })
  if (first.loading) await wait(300)
  const loaded = await e.snap("loaded-before-reselection")
  if (first.loading) {
    e.record({ R5: { centersAfterLoading: centers(loaded), notices: loaded.notices.slice(start.notices.length) } })
    e.check(!centers(loaded).some(c => c.project), "pending navigation ran without reselection")
  }
  await e.main.evaluate(async () => {
    const w = (window.app as unknown as App).workspace
    await w.revealLeaf(w.getLeavesOfType("taskchute-ai-chat")[0])
  })
  await allChats(pop)
  await focus(e, last, "before-second")
  const second = await right(e, pop, "Open memory", "second")
  if (second && (startup || first.loading)) e.record({ R5AfterReselection: centers(second.after) })
  if (second) checkTabs(second.after)
  else e.unknown("reselection not reached")
}

export async function windows(e: Evidence) {
  await e.step("R2-move", () => move(e))
  await e.step("native-windows", async () => {
    if (!e.pop) throw Error("No popout")
    await e.pop.bringToFront()
    await e.pop.evaluate(() => window.focus())
    await wait(250)
    const id = x11("getactivewindow")
    if (!e.mainId || !id || id === e.mainId) throw Error("Cannot identify native popout")
    e.popId = id
    arrange(id, 1440)
    e.record({ main: e.mainId, pop: id })
    await wait(300)
    const shot = await e.snap("side-by-side", true)
    const [main, pop] = shot.windows
    if (!pop || main.x === undefined || main.width === undefined || pop.x === undefined || main.x + main.width > pop.x) {
      e.problem("capture", "side-by-side placement unconfirmed")
    }
  })
  if (version !== "base") {
    for (const where of ["none", "main", "pop"] as const) {
      for (const last of ["pop", "main"] as const) {
        await e.step("R4-" + where + "-last-" + last, async () => {
          try {
            if (!e.pop) throw Error("Multiple windows unconfirmed")
            await compare(e, where, last)
          } catch (error) {
            e.unknown("R4: incomplete condition")
            if (where === "none" && last === "pop") e.unknown("R5: incomplete startup observation")
            throw error
          }
        })
      }
    }
  }
  await e.step("return", async () => {
    await e.main.evaluate(() => {
      const w = (window.app as unknown as App).workspace
      w.detachLeavesOfType("taskchute-bot")
      w.detachLeavesOfType("taskchute-ai-chat")
      for (const leaf of w.getLeavesOfType("empty")) leaf.detach()
    })
    await wait(600)
    e.pop = undefined
    await e.main.bringToFront()
    await e.main.evaluate(() => window.app.commands.executeCommandById("taskchute-plus:open-session-history"))
    await allChats(e.main)
    await e.snap("restored", true)
  })
}
