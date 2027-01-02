import http from "node:http"
import type { AddressInfo } from "node:net"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, rowState, showBoard, taskRow, todayKey } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { reloadWindow } from "../../helpers/reloadWindow"

// LEV-676: the page of a task's action opens to the right of today's list, in
// Obsidian's own Web viewer. The pages are served here; nothing goes outside.

const LIST = "taskchute-view"
const PROJECT_SCREEN = "taskchute-project"

interface Leaf {
  parent: { containerEl: HTMLElement }
  containerEl: HTMLElement
  getViewState(): { type: string; state?: { url?: string } }
  setViewState(state: { type: string; active?: boolean; state?: { url: string; navigate: boolean } }): Promise<void>
}

/** Electron's <webview>, which holds the page. */
interface Webview extends HTMLElement {
  getTitle(): string
  loadURL(url: string): Promise<void>
}

interface Workspace {
  activeLeaf: Leaf | null
  rightSplit: { children: unknown[] }
  iterateRootLeaves(callback: (leaf: Leaf) => void): void
  getRightLeaf(split: boolean): Leaf
  createLeafBySplit(leaf: Leaf, direction: "vertical", before: boolean): Leaf
  createLeafInParent(parent: Leaf["parent"], index: number): Leaf
  setActiveLeaf(leaf: Leaf, params: { focus: boolean }): void
  revealLeaf(leaf: Leaf): Promise<void>
  requestSaveLayout: { (): void; run(): Promise<void> }
}

/**
 * Serves a page titled with its path at every path. `/moved` redirects to
 * `/landed`; `/held` answers only after release(); `/focus` puts the cursor in
 * a field of its own.
 */
async function startServer() {
  const visits: string[] = []
  let release = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  const server = http.createServer((req, res) => {
    const path = req.url ?? ""
    visits.push(path)
    void (path === "/held" ? released : Promise.resolve()).then(() => {
      if (path === "/moved") {
        res.writeHead(302, { location: "/landed" }).end()
        return
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      res.end(`<!doctype html><meta charset="utf-8"><title>${path}</title><h1>${path}</h1>${path === "/focus" ? "<input autofocus>" : ""}`)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  const close = () => {
    release()
    server.closeAllConnections()
    server.close()
  }
  return { base: `http://127.0.0.1:${port}`, visits, release, close }
}

async function setWebViewer(page: Page, on: boolean): Promise<void> {
  await page.evaluate(async (enabled) => {
    const app = window.app as unknown as {
      internalPlugins: {
        getPluginById(id: string): { enable(save: boolean): Promise<void>; disable(save: boolean): void }
      }
    }
    const webViewer = app.internalPlugins.getPluginById("webviewer")
    if (enabled) await webViewer.enable(true)
    else webViewer.disable(true)
  }, on)
}

/** A task for today that opens `urls`; `openIn` is left out of the note when undefined. */
async function createTask(page: Page, title: string, urls: string[], openIn?: string): Promise<string> {
  const file = `${TASK_FOLDER}/${title}.md`
  const lines = ["---", "tags:", "  - task", `target_date: "${await todayKey(page)}"`, "task_actions:"]
  for (const url of urls) {
    lines.push("  - type: open_url", `    url: ${url}`)
    if (openIn) lines.push(`    open_in: ${openIn}`)
  }
  await page.evaluate(
    async ([folder, target, data]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(target, data)
    },
    [TASK_FOLDER, file, [...lines, "---", ""].join("\n")] as const,
  )
  await expect.poll(() => savedActions(page, file)).toHaveLength(urls.length)
  return file
}

async function savedActions(page: Page, file: string): Promise<unknown> {
  return page.evaluate((path) => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null }
    }
    return app.metadataCache.getCache(path)?.frontmatter?.["task_actions"]
  }, file)
}

async function press(page: Page, file: string): Promise<void> {
  await taskRow(page, file).locator(".play-stop-button").click()
  await expect.poll(() => rowState(taskRow(page, file))).toBe("running")
}

/** The main area from left to right, `taskchute-view* | /a /b*`: a star on the tab in front. Empty tabs are left out. */
async function mainArea(page: Page): Promise<string> {
  return page.evaluate(() => {
    const groups = new Map<unknown, { left: number; tabs: string[] }>()
    ;(window.app.workspace as unknown as Workspace).iterateRootLeaves((leaf) => {
      const { type, state } = leaf.getViewState()
      if (type === "empty") return
      const group = groups.get(leaf.parent) ?? {
        left: leaf.parent.containerEl.getBoundingClientRect().left,
        tabs: [],
      }
      groups.set(leaf.parent, group)
      const name = type === "webviewer" ? (state?.url ?? "").replace(/^http:\/\/[^/]+/, "") : type
      group.tabs.push(`${name}${leaf.containerEl.getClientRects().length > 0 ? "*" : ""}`)
    })
    return [...groups.values()]
      .sort((a, b) => a.left - b.left)
      .map((group) => group.tabs.join(" "))
      .join(" | ")
  })
}

/** The title of the page in the tab in front, once it has loaded. */
async function pageInFront(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    const webviews = Array.from(document.querySelectorAll<Webview>('[data-type="webviewer"] webview'))
    const inFront = webviews.find((webview) => webview.getClientRects().length > 0)
    try {
      return inFront?.getTitle()
    } catch {
      return undefined // Not ready yet.
    }
  })
}

/** The type of the current leaf, and whether the keyboard is in a page. */
async function whereThePersonIs(page: Page): Promise<{ leaf: string | undefined; typingInPage: boolean }> {
  return page.evaluate(() => ({
    leaf: (window.app.workspace as unknown as Workspace).activeLeaf?.getViewState().type,
    typingInPage: !!document.activeElement?.closest('[data-type="webviewer"]'),
  }))
}

test.describe("Open the page of a task's action beside today's list", () => {
  let server: Awaited<ReturnType<typeof startServer>>

  test.beforeEach(async () => {
    server = await startServer()
  })

  test.afterEach(() => {
    server.close()
  })

  test("the page opens to the right of the list, and later pages join it as tabs, also after a reload", async ({
    obsidian,
  }) => {
    const { page } = obsidian
    await setWebViewer(page, true)
    const first = await createTask(page, "First", [`${server.base}/a`], "right")
    const second = await createTask(page, "Second", [`${server.base}/moved`], "right")
    const samePage = await createTask(page, "Same page", [`${server.base}/a`], "right")
    const sameMoved = await createTask(page, "Same moved page", [`${server.base}/moved`], "right")
    const afterReload = await createTask(page, "After a reload", [`${server.base}/a`], "right")
    const newAfterReload = await createTask(page, "New after a reload", [`${server.base}/c`], "right")
    await openTaskChute(page)

    await press(page, first)
    await expect.poll(() => mainArea(page)).toBe(`${LIST}* | /a*`)
    await expect.poll(() => server.visits, { timeout: 15_000 }).toContain("/a")
    const list = (await page.locator(".taskchute-view-root").boundingBox())!
    const viewer = (await page.locator('.workspace-leaf-content[data-type="webviewer"]:visible').boundingBox())!
    expect(list.width).toBeGreaterThan(100)
    expect(viewer.width).toBeGreaterThan(100)
    expect(viewer.x).toBeGreaterThanOrEqual(list.x + list.width - 1)
    expect(await whereThePersonIs(page)).toEqual({ leaf: LIST, typingInPage: false })

    await press(page, second)
    await expect.poll(() => mainArea(page), { timeout: 15_000 }).toBe(`${LIST}* | /a /landed*`)
    await press(page, samePage)
    await expect.poll(() => mainArea(page)).toBe(`${LIST}* | /a* /landed`)
    await press(page, sameMoved)
    await expect.poll(() => mainArea(page)).toBe(`${LIST}* | /a /landed*`)
    expect(await whereThePersonIs(page)).toEqual({ leaf: LIST, typingInPage: false })

    await page.evaluate(async () => {
      const { requestSaveLayout } = window.app.workspace as unknown as Workspace
      requestSaveLayout()
      await requestSaveLayout.run()
    })
    await reloadWindow(page)
    await page.waitForFunction(
      (id) => window.app?.workspace?.layoutReady === true && !!window.app.plugins.plugins[id],
      PLUGIN_ID,
    )
    await openTaskChute(page)
    await expect.poll(() => mainArea(page)).toBe(`${LIST}* | /a /landed*`)
    await press(page, afterReload)
    await expect.poll(() => mainArea(page)).toBe(`${LIST}* | /a* /landed`)
    await press(page, newAfterReload)
    await expect.poll(() => mainArea(page)).toBe(`${LIST}* | /a /landed /c*`)
  })

  test("two pages of one task open as tabs of one split with the first in front, and both load", async ({
    obsidian,
  }) => {
    const { page } = obsidian
    await setWebViewer(page, true)
    const task = await createTask(page, "Two pages", [`${server.base}/held`, `${server.base}/b`], "right")
    await openTaskChute(page)

    await press(page, task)
    await expect.poll(() => page.evaluate(() => window.app.workspace.getLeavesOfType("webviewer").length)).toBe(2)
    await expect.poll(() => server.visits, { timeout: 15_000 }).toEqual(expect.arrayContaining(["/held", "/b"]))
    server.release()
    await expect.poll(() => mainArea(page), { timeout: 15_000 }).toBe(`${LIST}* | /held* /b`)
    await expect.poll(() => pageInFront(page)).toBe("/held")
    expect(await whereThePersonIs(page)).toEqual({ leaf: LIST, typingInPage: false })

    await page.locator('.mod-root .workspace-tab-header[data-type="webviewer"]').nth(1).click()
    await expect.poll(() => mainArea(page)).toBe(`${LIST}* | /held /b*`)
    await expect.poll(() => pageInFront(page)).toBe("/b")
  })

  test("a page that puts the cursor in a field of its own does not take the person there", async ({ obsidian }) => {
    const { page } = obsidian
    await setWebViewer(page, true)
    const task = await createTask(page, "Sign in", [`${server.base}/focus`], "right")
    await openTaskChute(page)

    await press(page, task)
    await expect.poll(() => pageInFront(page), { timeout: 15_000 }).toBe("/focus")
    await page.waitForTimeout(1_000)
    expect(await whereThePersonIs(page)).toEqual({ leaf: LIST, typingInPage: false })
  })

  test("a tab that moved on to another page goes back to the page of the task", async ({ obsidian }) => {
    const { page } = obsidian
    await setWebViewer(page, true)
    const first = await createTask(page, "First", [`${server.base}/a`], "right")
    const again = await createTask(page, "Again", [`${server.base}/a`], "right")
    await openTaskChute(page)

    await press(page, first)
    await expect.poll(() => pageInFront(page), { timeout: 15_000 }).toBe("/a")
    await page.evaluate(async (url) => {
      await document.querySelector<Webview>('[data-type="webviewer"] webview')!.loadURL(url)
    }, `${server.base}/c`)
    await expect.poll(() => mainArea(page)).toBe(`${LIST}* | /c*`)

    await press(page, again)
    await expect.poll(() => mainArea(page), { timeout: 15_000 }).toBe(`${LIST}* | /a*`)
    await expect.poll(() => pageInFront(page)).toBe("/a")
  })

  test("a page that is open only to the left of the list and in a sidebar opens to the right", async ({ obsidian }) => {
    const { page } = obsidian
    await setWebViewer(page, true)
    const url = `${server.base}/a`
    const task = await createTask(page, "Read the page", [url], "right")
    await openTaskChute(page)
    await page.evaluate(
      async ([type, target]) => {
        const workspace = window.app.workspace as unknown as Workspace
        const list = window.app.workspace.getLeavesOfType(type)[0] as Leaf
        for (const leaf of [workspace.createLeafBySplit(list, "vertical", true), workspace.getRightLeaf(false)]) {
          await leaf.setViewState({ type: "webviewer", state: { url: target, navigate: true } })
          await workspace.revealLeaf(leaf)
        }
        workspace.setActiveLeaf(list, { focus: true })
      },
      [LIST, url] as const,
    )
    const openAt = () =>
      page.evaluate(() =>
        (window.app.workspace.getLeavesOfType("webviewer") as Leaf[]).map((leaf) => leaf.getViewState().state?.url),
      )
    await expect.poll(openAt, { timeout: 15_000 }).toEqual([url, url])
    await expect.poll(() => mainArea(page)).toBe(`/a* | ${LIST}*`)

    await press(page, task)
    await expect.poll(() => mainArea(page), { timeout: 15_000 }).toBe(`/a* | ${LIST}* | /a*`)
    expect(await whereThePersonIs(page)).toEqual({ leaf: LIST, typingInPage: false })
  })

  test("started from the project screen in front of the page, the page comes to the front with the person on it", async ({
    obsidian,
  }) => {
    const { page } = obsidian
    await setWebViewer(page, true)
    const first = await createTask(page, "First", [`${server.base}/a`], "right")
    const again = await createTask(page, "Again", [`${server.base}/a`], "right")
    await openTaskChute(page)
    await press(page, first)
    await expect.poll(() => pageInFront(page), { timeout: 15_000 }).toBe("/a")
    await page.evaluate(async (type) => {
      const workspace = window.app.workspace as unknown as Workspace
      const [viewer] = window.app.workspace.getLeavesOfType("webviewer") as Leaf[]
      const screen = workspace.createLeafInParent(viewer.parent, 1)
      await screen.setViewState({ type, active: true })
      workspace.setActiveLeaf(screen, { focus: true })
    }, PROJECT_SCREEN)
    await expect.poll(() => mainArea(page)).toBe(`${LIST}* | /a ${PROJECT_SCREEN}*`)
    expect((await whereThePersonIs(page)).leaf).toBe(PROJECT_SCREEN)

    // What moving a card to "In progress" on that screen calls.
    const outcome = await page.evaluate(
      async ([id, path]) => {
        const plugin = window.app.plugins.plugins[id] as {
          taskChuteViews: { changeTaskTimer(file: unknown, change: { kind: "start" }): Promise<string> }
        }
        const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): unknown }
        return plugin.taskChuteViews.changeTaskTimer(vault.getAbstractFileByPath(path), { kind: "start" })
      },
      [PLUGIN_ID, again] as const,
    )
    expect(outcome).toBe("changed")
    await expect.poll(() => mainArea(page), { timeout: 15_000 }).toBe(`${LIST}* | /a* ${PROJECT_SCREEN}`)
    await expect.poll(async () => (await whereThePersonIs(page)).leaf).toBe("webviewer")
  })

  test("with the list in the right sidebar, the page opens in the main area", async ({ obsidian }) => {
    const { page } = obsidian
    await setWebViewer(page, true)
    const first = await createTask(page, "First", [`${server.base}/a`], "right")
    const second = await createTask(page, "Second", [`${server.base}/b`], "right")
    const sidebarGroups = () =>
      page.evaluate(() => (window.app.workspace as unknown as Workspace).rightSplit.children.length)
    await page.evaluate(async (type) => {
      const workspace = window.app.workspace as unknown as Workspace
      window.app.workspace.detachLeavesOfType(type)
      const leaf = workspace.getRightLeaf(false)
      await leaf.setViewState({ type, active: true })
      await workspace.revealLeaf(leaf)
    }, LIST)
    await expect(page.locator(".taskchute-view-root")).toBeVisible()
    const before = await sidebarGroups()

    await press(page, first)
    await expect.poll(() => mainArea(page)).toBe("/a*")
    await press(page, second)
    await expect.poll(() => mainArea(page)).toBe("/a /b*")
    expect(await whereThePersonIs(page)).toEqual({ leaf: LIST, typingInPage: false })
    expect(await sidebarGroups()).toBe(before)
    await expect(page.locator(".taskchute-view-root")).toBeVisible()
  })

  test("with the Web viewer off, the page opens the way it does with 'Open in Obsidian'", async ({ obsidian }) => {
    const { page } = obsidian
    await setWebViewer(page, false)
    const url = `${server.base}/a`
    const toTheRight = await createTask(page, "To the right", [url], "right")
    const inObsidian = await createTask(page, "In Obsidian", [url])
    await openTaskChute(page)
    // Stands in for window.open, so no browser opens during the test.
    await page.evaluate(() => {
      const opened: string[] = []
      ;(window as unknown as { __openedUrls: string[] }).__openedUrls = opened
      window.open = (target?: string | URL) => {
        opened.push(String(target))
        return null
      }
    })
    const openedUrls = () => page.evaluate(() => (window as unknown as { __openedUrls: string[] }).__openedUrls)

    await press(page, toTheRight)
    await expect.poll(openedUrls).toEqual([url])
    await press(page, inObsidian)
    await expect.poll(openedUrls).toEqual([url, url])
    expect(await mainArea(page)).toBe(`${LIST}*`)
  })

  for (const { language, choice } of [
    { language: "en", choice: "Open in Obsidian (split right)" },
    { language: "ja", choice: "Obsidian で開く（右に分割）" },
  ] as const) {
    test.describe(`in the Actions dialog (${language})`, () => {
      test.use({ language })

      test("the choice is shown whole, is kept in the note, and is used on the next start", async ({ obsidian }) => {
        const { page } = obsidian
        await setWebViewer(page, true)
        const url = `${server.base}/a`
        const task = await createTask(page, "Read the page", [url])
        await openTaskChute(page)

        const modal = page.locator(".modal.task-actions-modal")
        const openIn = modal.locator(".task-actions-open-in")
        await taskRow(page, task).locator(".task-actions-badge").click()
        await openIn.selectOption({ label: choice })
        const room = await openIn.evaluate((element) => {
          const select = element as HTMLSelectElement
          const style = getComputedStyle(select)
          const pen = document.createElement("canvas").getContext("2d")!
          pen.font = style.font
          const inner = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
          return inner - pen.measureText(select.selectedOptions[0].text).width
        })
        expect(room).toBeGreaterThanOrEqual(-1)
        await modal.locator("button.form-button.create").click()
        await expect(modal).toHaveCount(0)
        await expect.poll(() => savedActions(page, task)).toEqual([{ type: "open_url", url, open_in: "right" }])

        await taskRow(page, task).locator(".task-actions-badge").click()
        await expect(openIn).toHaveValue("right")
        await page.keyboard.press("Escape")
        await expect(modal).toHaveCount(0)

        await press(page, task)
        await expect.poll(() => mainArea(page)).toBe(`${LIST}* | /a*`)
      })

      test("with AI tasks on, an action stands on one line, the button that removes it included", async ({
        obsidian,
        home,
      }) => {
        const { page } = obsidian
        await enableAiTasks(page, writeFakeAgent(home!).cli)
        await showBoard(page, "human")
        const task = await createTask(page, "Read the page", [`${server.base}/a`])
        await openTaskChute(page)

        await taskRow(page, task).locator(".task-actions-badge").click()
        const row = page.locator(".modal.task-actions-modal .task-actions-row")
        await expect(row.locator('.task-actions-type option[value="run_ai_task"]')).toBeEnabled()
        const middles = await row
          .locator(".task-actions-type, .task-actions-url, .task-actions-open-in, .taskchute-remove-row")
          .evaluateAll((elements) =>
            elements.map((element) => {
              const { top, height } = element.getBoundingClientRect()
              return top + height / 2
            }),
          )
        expect(middles).toHaveLength(4)
        expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(2)
      })
    })
  }
})
