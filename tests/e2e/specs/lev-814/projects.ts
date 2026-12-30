import type { App } from "obsidian"
import { allChats, choose, leftMenu, menu, plus, right, shown, stale, unchanged } from "./actions"
import { centers, chat, Evidence, group, heads, more, row, version, wait } from "./observe"

export const note = (generation: number, status = "todo") => `---\nstatus: ${status}\ngeneration: ${generation}\n---\n`
const zeta = "Projects/Zeta.md"

async function draft(e: Evidence, label: string) {
  const page = e.main
  const input = chat(page).locator(".ai-chat__input:visible")
  const text = "Unsent sample " + label
  await allChats(page)
  const before = await e.snap("start")
  if (before.zeta?.generation !== (label === "original" ? 1 : 2)) throw Error("wrong Zeta generation for draft")
  const active = chat(page).locator(".ai-chat__open-tab.is-active")
  const name = active.locator(".ai-chat__name")
  await plus(page, "Alpha").click()
  await name.filter({ hasText: /^Alpha ›/ }).waitFor({ state: "visible" })
  await input.fill(text)
  await wait(400)
  const source = { name: await name.innerText(), id: await active.getAttribute("data-tab") }
  if (!source.name.startsWith("Alpha ›") || !source.id || await input.inputValue() !== text) {
    throw Error("Alpha draft not established")
  }
  e.record({ source })
  await e.snap("source", true)
  await allChats(page)
  await e.snap("draft", true)
  if (version !== "base") await right(e, page, "View details", "details")
  await allChats(page)
  e.check(await chat(page).locator(".ai-chat__input").inputValue() === text, "details lost draft")
  await plus(page, "Zeta").click()
  await input.waitFor({ state: "visible" })
  await name.filter({ hasText: /^Zeta ›/ }).waitFor({ state: "visible" })
  await wait(400)
  const destination = { name: await name.innerText(), id: await active.getAttribute("data-tab") }
  const retained = await input.inputValue() === text
  e.record({ source, destination, retained })
  e.check(!!destination.id && destination.id !== source.id && destination.name.startsWith("Zeta ›") && retained,
    "draft did not transfer from Alpha to a distinct Zeta tab")
  unchanged(e, before, await e.snap("plus", true))
  if (label === "original" && destination.name.startsWith("Zeta ›")) {
    // Closing with text would keep the unsent tab available to the next +.
    await input.clear()
    await active.hover()
    await active.locator(".ai-chat__open-tab-close").click()
    await chat(page).locator(".ai-chat__open-tab-name").filter({ hasText: /^Zeta ›/ }).waitFor({ state: "hidden" })
    e.record({ closed: destination.id })
  }
  await allChats(page)
}

async function recreate(e: Evidence) {
  const page = e.main
  await allChats(page)
  await row(page, "Alpha").locator(".bot-view__open").click()
  await wait(500)
  const before = await e.snap("original", true)
  const old = version === "base" ? null : await more(page).elementHandle()
  if (old) await old.click()
  await e.snap("old-menu", true)
  const identity = await page.evaluate(async content => {
    const { vault } = window.app as unknown as App
    const path = "Projects/Zeta.md"
    const original = vault.getFileByPath(path)!
    await vault.delete(original)
    const absent = vault.getFileByPath(path) === null
    const replacement = await vault.create(path, content)
    return { absent, distinct: original !== replacement, current: vault.getFileByPath(path) === replacement }
  }, note(2))
  e.record(identity)
  await page.waitForFunction(() => {
    const { metadataCache, vault } = window.app as unknown as App
    const file = vault.getFileByPath("Projects/Zeta.md")
    return file && metadataCache.getFileCache(file)?.frontmatter?.generation === 2
  }, undefined, { timeout: 5000 })
  await wait(500)
  const after = await e.snap("replaced", true)
  if (!identity.absent || !identity.distinct || !identity.current || !before.zeta || !after.zeta ||
    before.zeta.id === after.zeta.id || before.zeta.generation !== 1 || after.zeta.generation !== 2) throw Error("Replacement unconfirmed")
  if (old) {
    await stale(e, page, "Open memory")
    const connected = await old.evaluate(button => {
      if (!(button instanceof HTMLButtonElement)) throw Error("Expected old button")
      button.click()
      return button.isConnected
    })
    await wait(250)
    e.record({ oldButtonConnected: connected })
    e.check(!await menu(page).count(), "old button opened menu")
    const head = (state: typeof before) => heads(state).find(g => g.path === zeta)?.head
    e.check(!!head(after) && head(before) !== head(after) && !connected, "old heading retained")
    e.check(await more(page).isVisible(), "new heading has no menu")
  }
  unchanged(e, before, after)
}

async function pins(e: Evidence) {
  const page = e.main
  await e.step("R1-pin", async () => {
    await allChats(page)
    const before = await e.snap("unpinned", true)
    e.check(heads(before)[0]?.path === "Projects/Alpha.md", "Alpha should lead unpinned list")
    await leftMenu(page)
    const pinned = await choose(e, page, "Pin", "pinned")
    e.check(pinned.writes.settings > before.writes.settings && pinned.writes.data > before.writes.data, "left write probe not observed")
    e.check(pinned.pins[0] === zeta && await row(page).getAttribute("data-pinned") === "true", "pin not saved")
    e.check(await page.locator(".bot-view__row[data-project]").first().getAttribute("data-project") === zeta, "left pin order")
    e.check(heads(pinned)[0]?.path === (version === "base" ? "Projects/Alpha.md" : zeta), "unexpected right pin order")
  })
  for (const status of ["done", "todo"]) {
    await e.step("R1-" + status, async () => {
      const start = await e.snap("before")
      await page.evaluate(async content => {
        const { vault } = window.app as unknown as App
        await vault.modify(vault.getFileByPath("Projects/Zeta.md")!, content)
      }, note(1, status))
      await page.waitForFunction(value => (window.app as unknown as App).metadataCache.getCache("Projects/Zeta.md")
        ?.frontmatter?.status === value, status, { timeout: 5000 })
      await wait(700)
      const after = await e.snap("after", true)
      unchanged(e, start, after)
      e.check(await row(page).isVisible() === (status === "todo"), "left completion visibility")
      e.check(await plus(page, "Zeta").isVisible() && await more(page).isVisible() ===
        (status === "todo" && version !== "base"), "right completion visibility")
      e.check(after.pins[0] === zeta && heads(after)[0]?.path === (version === "base" ? "Projects/Alpha.md" : zeta),
        "pin lost or order changed")
    })
  }
  await e.step("R1-unpin", async () => {
    await leftMenu(page)
    const after = await choose(e, page, "Unpin", "unpinned")
    e.check(after.pins.length === 0 && heads(after)[0]?.path === "Projects/Alpha.md", "unpin or ordering failed")
  })
  await e.step("cancel-delete", async () => {
    await leftMenu(page)
    const dialog = await choose(e, page, "Delete", "dialog")
    await page.locator(".modal").getByRole("button", { name: "Cancel", exact: true }).click()
    const after = await e.snap("cancelled", true)
    e.check(!!dialog.zeta && dialog.zeta.id === after.zeta?.id && await row(page).isVisible(), "cancel lost project")
  })
}

async function edits(e: Evidence) {
  const page = e.main
  await e.step("D1-rename", async () => {
    await leftMenu(page, "Quiet")
    await e.snap("before", true)
    await page.evaluate(async () => {
      const { vault } = window.app as unknown as App
      await vault.rename(vault.getFileByPath("Projects/Quiet.md")!, "Projects/Renamed.md")
    })
    await wait(500)
    if (version === "base") {
      const result = await choose(e, page, "View details", "follow")
      e.check(shown(result, "main", "View details", "Renamed"), "baseline rename did not follow")
    } else await stale(e, page, "View details")
    await leftMenu(page, "Renamed")
    const fresh = await choose(e, page, "View details", "new")
    e.check(shown(fresh, "main", "View details", "Renamed"), "renamed project unreachable")
  })
  await e.step("D2-delete", async () => {
    await allChats(page)
    const before = await e.snap("before", true)
    if (version !== "base" && await more(page).isVisible()) await more(page).click()
    await page.evaluate(async () => {
      const { vault } = window.app as unknown as App
      await vault.delete(vault.getFileByPath("Projects/Zeta.md")!)
    })
    await wait(600)
    if (version !== "base") await stale(e, page, "Open memory")
    const after = await e.snap("after", true)
    e.check(!!before.zeta && !after.zeta && !await row(page).isVisible(), "deleted project still on left")
    const remains = await more(page).isVisible()
    e.record({ deletedHeadingStillOffersMenu: remains })
    e.check(!remains, "deleted heading still offers menu")
    if (remains) {
      await more(page).click()
      await wait(250)
      e.check(!await menu(page).count(), "deleted project still opens menu")
    }
  })
}

export async function projects(e: Evidence) {
  const page = e.main
  await e.step("center", async () => {
    await page.evaluate(async () => {
      const w = (window.app as unknown as App).workspace
      const leaf = w.getLeaf("tab")
      await leaf.setViewState({ type: "taskchute-bot", active: true })
      await w.revealLeaf(leaf)
    })
    await row(page).waitFor({ state: "visible", timeout: 6000 })
    await allChats(page)
    const ready = await e.snap("ready", true)
    e.check(centers(ready).length === 1 && await row(page, "Quiet").isVisible() &&
      !await group(page, "Quiet").count(), "Quiet should only appear on left")
  })
  await pins(e)
  if (version !== "base") {
    for (const title of ["View details", "Open rules", "Open memory"]) {
      await e.step(title.replace(" ", "-"), async () => {
        await allChats(page)
        await right(e, page, title, "open")
      })
    }
    await e.step("no-pro", async () => {
      await allChats(page)
      await row(page, "Alpha").locator(".bot-view__open").click()
      await wait(450)
      const before = await e.snap("licensed")
      await more(page).click()
      const license = (active: boolean) => page.evaluate(value => {
        const plugin = window.app.plugins.plugins["taskchute-plus"] as { licenseManager: { isActive(): boolean } }
        plugin.licenseManager.isActive = () => value
      }, active)
      await license(false)
      try {
        await stale(e, page, "Open memory")
        await more(page).click()
        const titles = await menu(page).allTextContents()
        e.record({ titles })
        e.check(titles.length === 1 && titles[0] === "View details", "restricted actions offered")
        const details = await choose(e, page, "View details", "no-pro")
        unchanged(e, before, details)
        e.check(shown(details, "main", "View details"), "details unavailable without Pro")
      } finally {
        await license(true)
      }
    })
  }
  await e.step("draft", () => draft(e, "original"))
  await e.step("R3-recreate", () => recreate(e))
  if (version !== "base") await e.step("R3-new", async () => {
    await allChats(page)
    await right(e, page, "Open memory", "fresh")
  })
  await e.step("R3-draft", () => draft(e, "replacement"))
  await edits(e)
}
