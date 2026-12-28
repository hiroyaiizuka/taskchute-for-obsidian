import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, activateProLicense, enableAiTasks, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { botView } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

test.use({ isolatedHome: true })

const names = ["Workshop", "Course site", "Newsletter", "Podcast"]
const pathOf = (name: string) => `Projects/${name}.md`
const rows = (page: Page) => botView(page).locator(".bot-view__row[data-project]")
const grip = (page: Page, name: string) => rows(page).filter({ hasText: name }).locator(".tc-project-order-handle")
const order = (page: Page) => rows(page).evaluateAll((els) => els.map((el) => el.getAttribute("data-project")))
const note = "---\nstatus: todo\n---\n"

async function stored(page: Page) {
  return page.evaluate((id) => (window.app.plugins.plugins[id] as {
    loadData(): Promise<{ projectOrder?: string[]; pinnedProjects: string[] }>
  }).loadData(), PLUGIN_ID)
}

async function openLists(page: Page, home: string) {
  await page.setViewportSize({ width: 1280, height: 760 })
  await enableAiTasks(page, writeFakeAgent(home, { turns: [[reply("Ready.")]] }).cli)
  await page.evaluate(async ({ id, pin }) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    Object.assign(plugin.settings, { projectsFolder: "Projects", projectTitlePrefix: "", pinnedProjects: [pin] })
    await plugin.saveSettings()
  }, { id: PLUGIN_ID, pin: pathOf(names[0]) })
  const day = await todayKey(page)
  const tasks = ["Podcast", "Course site"].map<[string, string]>((name) => [`${TASK_FOLDER}/Plan ${name}.md`,
    `---\ntags: [task]\nai_task: true\nproject: "[[${name}]]"\ntarget_date: "${day}"\n---\n## Prompt\n\nOutline it.\n`])
  await createNotes(page, { ...Object.fromEntries(names.map<[string, string]>((name) => [pathOf(name), note])), ...Object.fromEntries(tasks) })
  await openTaskChute(page)
  const pane = page.locator(".mod-right-split .ai-chat")
  for (const [task] of tasks) {
    await taskRow(page, task).locator(".play-stop-button").click()
    await expect(pane.locator(".ai-chat__reply:visible")).toHaveText("Ready.", { timeout: 20_000 })
    await pane.locator(".ai-chat__back:visible").click()
  }
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await expect.poll(() => order(page)).toEqual(names.map(pathOf))
  const all = pane.locator(".ai-chat__list-tab", { hasText: "All" })
  if (await all.isVisible()) await all.click()
  const groups = pane.locator(".ai-chat__group-name:visible")
  await expect(groups).toHaveText(["📁 Course site", "📁 Podcast"])
  await rows(page).last().hover()
  return groups
}

test("opening the lists keeps pins and omits projects without chats from the right", async ({ obsidian, home }, info) => {
  const { page } = obsidian
  await openLists(page, home!)
  expect((await stored(page)).projectOrder).toBeUndefined()
  await page.screenshot({ path: info.outputPath("initial.png") })
})

test("drag and keyboard moves persist across renaming and reopening, while search locks movement", async ({ obsidian, home }, info) => {
  const { page } = obsidian
  const groups = await openLists(page, home!)
  const handle = grip(page, "Podcast")
  page.on("pageerror", error => console.log("TRACE exception", error.message, error.stack?.slice(0, 400)))
  page.on("console", msg => {
    if (msg.text().startsWith("TRACE") || msg.type() === "error") console.log(msg.text().slice(0, 550))
  })
  await handle.evaluate((el) => {
    const parent = el.closest(".bot-view__rows")!
    const row = el.closest(".bot-view__row")!
    const log = (event: string) => {
      const now = parent.querySelector('[data-project="Projects/Podcast.md"]')
      console.log("TRACE", Math.round(performance.now()), event, "original", el.isConnected, row.className, "current", now?.className, "same", row === now)
    }
    log("start")
    new MutationObserver(() => log("children changed")).observe(parent,{childList:true})
    new MutationObserver(() => log("original class")).observe(row,{attributes:true,attributeFilter:["class"]})
    for (const type of ["pointerdown","gotpointercapture","lostpointercapture","pointermove","pointerup","pointercancel","touchstart","touchend","touchcancel","contextmenu"]) {
      document.addEventListener(type, (event) => {
        const e = event as PointerEvent
        const hit = document.elementFromPoint(e.clientX || 0, e.clientY || 0)
        log([type,e.pointerType,e.isPrimary,e.button,e.clientX,e.clientY,(e.target as Element)?.tagName,(e.target as Element)?.closest("button")?.className,"hit",hit?.closest("button")?.className,hit?.closest("[data-project]")?.getAttribute("data-project")].join(" "))
        if (e.type === "pointerdown") {
          for (const ms of [0,100,350,450,600]) window.setTimeout(()=>log("post-down "+ms+" capture "+el.hasPointerCapture(e.pointerId)),ms)
        }
      },true)
    }
  })
  await handle.hover()
  await expect(handle).toHaveCSS("opacity", "1")
  const frame = (n: number) => page.screenshot({ path: info.outputPath(`move-${n}.png`) })
  await frame(0)
  const start = await center(handle)
  const end = await center(grip(page, "Course site"))
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  for (let i = 1; i <= 5; i++) {
    await page.mouse.move(start.x, start.y + (end.y - start.y) * i / 5)
    await frame(i)
  }
  await page.mouse.up()
  const moved = ["Workshop", "Podcast", "Course site", "Newsletter"].map(pathOf)
  await expect.poll(() => order(page)).toEqual(moved)
  await expect(groups).toHaveText(["📁 Podcast", "📁 Course site"])
  await expect.poll(async () => (await stored(page)).projectOrder).toEqual(moved)
  await expect(handle).toBeFocused()
  await frame(6)
  await page.keyboard.press("ArrowUp")
  expect(await order(page)).toEqual(moved)
  await page.keyboard.press("ArrowDown")
  await expect(handle).toBeFocused()
  await expect(groups).toHaveText(["📁 Course site", "📁 Podcast"])
  const keyed = ["Workshop", "Course site", "Podcast", "Newsletter"].map(pathOf)
  await expect.poll(async () => (await stored(page)).projectOrder).toEqual(keyed)
  const search = botView(page).locator(".bot-view__search input")
  await search.fill("o")
  await expect(rows(page)).toHaveCount(3)
  await expect(botView(page).locator(".tc-project-order-handle")).toHaveCount(0)
  await search.fill("")
  await page.evaluate(async ([oldPath, path]) => {
    const vault = window.app.vault as unknown as { getFileByPath(path: string): unknown; rename(file: unknown, path: string): Promise<void> }
    await vault.rename(vault.getFileByPath(oldPath), path)
  }, [pathOf("Podcast"), pathOf("Audio")])
  keyed[2] = pathOf("Audio")
  await expect.poll(async () => (await stored(page)).projectOrder).toEqual(keyed)
  await page.evaluate(async (id) => {
    const plugins = window.app.plugins as typeof window.app.plugins & { enablePlugin(id: string): Promise<void> }
    await plugins.disablePlugin(id)
    await plugins.enablePlugin(id)
  }, PLUGIN_ID)
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await expect.poll(() => order(page)).toEqual(keyed)
  await createNotes(page, { [pathOf("Zoo")]: note })
  await expect.poll(() => order(page)).toEqual([keyed[0], pathOf("Zoo"), ...keyed.slice(1)])
  expect((await stored(page)).projectOrder).toEqual(keyed)
  expect((await stored(page)).pinnedProjects).toEqual([keyed[0]])
})

function center(locator: Locator) {
  return locator.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })
}

test("a phone grip needs a long press and then moves the project", async ({ obsidian }) => {
  const { page } = obsidian
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Emulation.setDeviceMetricsOverride", { mobile: true, width: 412, height: 916, deviceScaleFactor: 1 })
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
  await page.evaluate(() => (window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true))
  await expect(page.locator("body")).toHaveClass(/is-phone/)
  await page.waitForFunction((id) => window.app.workspace.layoutReady && !!window.app.plugins.plugins[id], PLUGIN_ID)
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.projectsFolder = "Projects"
    plugin.settings.aiTaskEnabled = true
  }, PLUGIN_ID)
  await activateProLicense(page)
  await createNotes(page, { [pathOf("Course site")]: note, [pathOf("Podcast")]: note })
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  const handle = grip(page, "Podcast")
  page.on("pageerror", error => console.log("TRACE exception", error.message, error.stack?.slice(0, 400)))
  page.on("console", msg => {
    if (msg.text().startsWith("TRACE") || msg.type() === "error") console.log(msg.text().slice(0, 550))
  })
  await handle.evaluate((el) => {
    const parent = el.closest(".bot-view__rows")!
    const row = el.closest(".bot-view__row")!
    const log = (event: string) => {
      const now = parent.querySelector('[data-project="Projects/Podcast.md"]')
      console.log("TRACE", Math.round(performance.now()), event, "original", el.isConnected, row.className, "current", now?.className, "same", row === now)
    }
    log("start")
    new MutationObserver(() => log("children changed")).observe(parent,{childList:true})
    new MutationObserver(() => log("original class")).observe(row,{attributes:true,attributeFilter:["class"]})
    for (const type of ["pointerdown","gotpointercapture","lostpointercapture","pointermove","pointerup","pointercancel","touchstart","touchend","touchcancel","contextmenu"]) {
      document.addEventListener(type, (event) => {
        const e = event as PointerEvent
        const hit = document.elementFromPoint(e.clientX || 0, e.clientY || 0)
        log([type,e.pointerType,e.isPrimary,e.button,e.clientX,e.clientY,(e.target as Element)?.tagName,(e.target as Element)?.closest("button")?.className,"hit",hit?.closest("button")?.className,hit?.closest("[data-project]")?.getAttribute("data-project")].join(" "))
        if (e.type === "pointerdown") {
          for (const ms of [0,100,350,450,600]) window.setTimeout(()=>log("post-down "+ms+" capture "+el.hasPointerCapture(e.pointerId)),ms)
        }
      },true)
    }
  })
  await expect(handle).toHaveCSS("opacity", "1")
  await handle.click({ trial: true })
  const from = await center(handle)
  const to = await center(grip(page, "Course site"))
  for (const hold of [false, true]) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] })
    if (hold) await expect(rows(page).last()).toHaveClass(/tc-project-order-moving/)
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [to] })
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    const expected = hold ? ["Podcast", "Course site"] : ["Course site", "Podcast"]
    await expect.poll(() => order(page)).toEqual(expected.map(pathOf))
  }
  await expect.poll(async () => (await stored(page)).projectOrder).toEqual(["Podcast", "Course site"].map(pathOf))
})
