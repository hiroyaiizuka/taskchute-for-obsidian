import type { Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-757: a new tab is made the current one before its view has loaded, no
// longer after. This looks at what may depend on that, to be run with the fix
// and without it:
// - which project a chat begun beside the new screen is about, and
// - what gets the first key, with nothing pressed since the screen opened.
//   npm run test:e2e -- specs/docs/what-a-new-tab-hears.spec.ts
// The first is asserted. The second is only written down, in lines that start
// with [first-key]: they must be the same in both runs.

const TODAY = "taskchute-view"
const GOALS = "taskchute-goals"
const BOTS = "taskchute-bot"
const PROJECT = "Projects/Course site.md"

interface Leaf {
  containerEl: HTMLElement
  view: { getViewType(): string }
  setViewState(state: { type: string; active: boolean; state?: object }): Promise<void>
}
interface Workspace {
  activeLeaf: Leaf | null
  leftSplit: { collapse(): void }
  getLeaf(newLeaf: "tab"): Leaf
  revealLeaf(leaf: Leaf): Promise<void>
  setActiveLeaf(leaf: Leaf, params: { focus: boolean }): void
  iterateAllLeaves(each: (leaf: Leaf) => void): void
  iterateRootLeaves(each: (leaf: Leaf) => void): void
}

const command = (page: Page, id: string): Promise<unknown> =>
  page.evaluate((full) => window.app.commands.executeCommandById(full), `${PLUGIN_ID}:${id}`)

async function prepare(page: Page, home: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await enableAiTasks(page, writeFakeAgent(home, {}).cli)
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, {
      projectsFolder: "Projects",
      goalFeatureEnabled: true,
      goalsFolder: "Goals",
      issueFeatureEnabled: true,
      issuesFolder: "Issues",
    })
    const { vault, workspace } = window.app as unknown as { vault: { createFolder(path: string): Promise<unknown> }; workspace: Workspace }
    for (const folder of ["Goals", "Issues"]) await vault.createFolder(folder).catch(() => undefined)
    workspace.leftSplit.collapse()
  }, PLUGIN_ID)
  await createNotes(page, { [PROJECT]: "---\nstatus: in-progress\n---\nThe page of the course.\n" })
  await openTaskChute(page)
}

/** The screen in front of the main area, when it is the current tab too. */
async function inFront(page: Page): Promise<string> {
  return page.evaluate(() => {
    const workspace = window.app.workspace as unknown as Workspace
    const front: string[] = []
    workspace.iterateRootLeaves(({ containerEl, view }) => {
      if (containerEl.getClientRects().length > 0) front.push(view.getViewType())
    })
    const current = workspace.activeLeaf?.view.getViewType()
    return front.length === 1 && front[0] === current ? current : `in front: ${front.join(", ")}; current: ${current}`
  })
}

/** Presses a key where the keyboard is, and tells what had the focus, what got the key, and the tab of each. */
async function pressKey(page: Page): Promise<string> {
  await page.evaluate(() => {
    const where = (target: EventTarget | null): string => {
      if (!(target instanceof Element)) return "nothing"
      const tabs: string[] = []
      ;(window.app.workspace as unknown as Workspace).iterateAllLeaves(({ containerEl, view }) => {
        if (containerEl.contains(target)) tabs.push(view.getViewType())
      })
      const name = [target.tagName.toLowerCase(), ...Array.from(target.classList)].join(".")
      return `${name} in ${tabs.join(", ") || "no tab"}`
    }
    const record = { focus: where(document.activeElement), key: "no key came" }
    Object.assign(window, { firstKey: record })
    window.addEventListener("keydown", (event) => (record.key = where(event.target)), { capture: true, once: true })
  })
  await page.keyboard.press("x")
  const { focus, key } = await page.evaluate(() => (window as unknown as { firstKey: { focus: string; key: string } }).firstKey)
  return `focus: ${focus} | key: ${key}`
}

/** What gets the keys as soon as the screen is there, and a second later. */
async function writeDownKeys(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const soon = await pressKey(page)
  // Nothing tells when Obsidian is done with a tab.
  await page.waitForTimeout(1_000)
  const later = await pressKey(page)
  const lines = [`[first-key] ${name} | at once | ${soon}`, `[first-key] ${name} | 1 s later | ${later}`]
  for (const line of lines) console.log(line)
  await testInfo.attach("first-key", { body: lines.join("\n"), contentType: "text/plain" })
  for (const line of lines) expect(line).not.toContain("no key came")
}

const chat = (page: Page) => page.locator(".mod-right-split .ai-chat")

/** "+" and the AI, in the chats at the right. */
async function beginChat(page: Page): Promise<void> {
  await chat(page).locator(".ai-chat__new").click()
  await page.locator(".menu .menu-item-title").filter({ hasText: /^Claude$/ }).first().click()
  await expect(chat(page).locator(".ai-chat__input")).toBeVisible()
}

const FROM_A_PROJECT = [
  {
    name: "the goals, with no goal",
    type: GOALS,
    ready: ".goals-view__message",
    open: async (page: Page) => {
      await page.locator(".project-screen .taskchute-screen-menu").click()
      // Only the menu of today's list has data-section.
      await page.locator(".project-screen .taskchute-screen-menu__panel .navigation-nav-item", { hasText: "Goals" }).click()
    },
  },
  {
    name: "the command center",
    type: BOTS,
    ready: ".bot-view__rows",
    // A project's screen has no button for it: the one of today's list, which is behind, is pressed by code.
    open: async (page: Page) => page.locator('.taskchute-view-root [data-screen="bots"]').evaluate((button: HTMLElement) => button.click()),
  },
]

for (const { name, type, ready, open } of FROM_A_PROJECT) {
  test(`from a project to ${name}: a new chat is not about that project`, async ({ obsidian: { page }, home }, testInfo) => {
    await prepare(page, home!)
    await page.evaluate(async (path) => {
      const workspace = window.app.workspace as unknown as Workspace
      const leaf = workspace.getLeaf("tab")
      await leaf.setViewState({ type: "taskchute-project", active: true, state: { path } })
      await workspace.revealLeaf(leaf)
      workspace.setActiveLeaf(leaf, { focus: true })
    }, PROJECT)
    await expect(page.locator(".project-screen__title")).toHaveText("📁 Course site")

    // Beside the project, a chat is about it: what is looked at below does change.
    await command(page, "open-session-history")
    await beginChat(page)
    await expect(chat(page).locator(".ai-chat__name")).toHaveText("Course site › Claude")

    await page.locator(".project-screen__title").click()
    await expect.poll(() => inFront(page)).toBe("taskchute-project")
    await open(page)
    await expect(page.locator(ready)).toBeVisible()
    await expect.poll(() => inFront(page)).toBe(type)
    await writeDownKeys(page, `from a project to ${name}`, testInfo)

    await beginChat(page)
    await page.screenshot({ path: testInfo.outputPath("chat-beside-new-screen.png") })
    await expect(chat(page).locator(".ai-chat__name")).not.toContainText("Course site")
  })
}

const fromDrawer = (section: string) => async (page: Page) => {
  await page.locator(".taskchute-view-root .drawer-toggle").click()
  await page.locator(`.taskchute-view-root .navigation-nav-item[data-section="${section}"]`).click()
}
const fromButton = (screen: string) => async (page: Page) => page.locator(`.taskchute-view-root [data-screen="${screen}"]`).click()

const FROM_TODAY = [
  { name: "the goals", type: GOALS, ready: ".goals-view__message", open: fromDrawer("goals") },
  { name: "the tree", type: "taskchute-goal-tree", ready: ".goal-tree-view .taskchute-screen-menu", open: fromButton("tree") },
  { name: "the command center", type: BOTS, ready: ".bot-view__rows", open: fromButton("bots") },
  { name: "the issues", type: "taskchute-issues", ready: ".issues-view h2", open: fromDrawer("issues") },
]

for (const { name, type, ready, open } of FROM_TODAY) {
  test(`from today's list to ${name}: what gets the first key`, async ({ obsidian: { page }, home }, testInfo) => {
    await prepare(page, home!)
    await open(page)
    await expect(page.locator(ready)).toBeVisible()
    await expect.poll(() => inFront(page)).toBe(type)
    await writeDownKeys(page, `from today's list to ${name}`, testInfo)
  })
}

test("from the issues to today's list: what gets the first key", async ({ obsidian: { page }, home }, testInfo) => {
  await prepare(page, home!)
  await command(page, "open-issues")
  await expect(page.locator(".issues-view h2")).toBeVisible()
  await page.evaluate((type) => window.app.workspace.detachLeavesOfType(type), TODAY)
  await page.evaluate(() => window.app.commands.executeCommandById("workspace:new-tab"))
  await command(page, "open-taskchute-view")
  await expect(page.locator(".taskchute-view-root .drawer-toggle")).toBeVisible()
  await expect.poll(() => inFront(page)).toBe(TODAY)
  await writeDownKeys(page, "from a new tab to today's list", testInfo)
})
