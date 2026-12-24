import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"

// LEV-676: pictures for the PR, before (SIDE=before) and after, and the room in the Actions dialog.
const OUT = process.env.SHOTS_OUT ?? ""
const ATOM = process.env.SHOTS_ATOM ?? ""
const AFTER = process.env.SIDE !== "before"

const PAGE = `<!doctype html><meta charset="utf-8"><title>朝の打ち合わせ</title>
<style>body{font:16px/1.8 sans-serif;margin:0;padding:32px;background:#fbf7f0;color:#333}h1{font-size:26px}li{margin:6px 0}</style>
<h1>朝の打ち合わせ</h1><p>今日話すこと</p><ul><li>講座サイトの見出し</li><li>申し込みフォームの文</li><li>来週の予定</li></ul>`

async function look(page: Page, vaultDir: string): Promise<void> {
  const config = await page.evaluate(() => (window.app.vault as unknown as { configDir: string }).configDir)
  const theme = path.join(vaultDir, config, "themes", "Atom")
  fs.mkdirSync(theme, { recursive: true })
  fs.copyFileSync(ATOM, path.join(theme, "theme.css"))
  fs.writeFileSync(path.join(theme, "manifest.json"), JSON.stringify({ name: "Atom", version: "1.0.0", minAppVersion: "1.0.0", author: "kognise" }))
  await page.evaluate(async () => {
    const app = window.app as unknown as {
      changeTheme(s: string): void
      customCss: { readThemes(): Promise<void>; setTheme(n: string): void }
      vault: { setConfig(k: string, v: unknown): void }
      updateAccentColor?(): void
      internalPlugins: { getPluginById(id: string): { enable(save: boolean): Promise<void> } }
    }
    await app.customCss.readThemes()
    app.changeTheme("obsidian")
    app.customCss.setTheme("Atom")
    app.vault.setConfig("accentColor", "#f0848a")
    app.updateAccentColor?.()
    await app.internalPlugins.getPluginById("webviewer").enable(true)
    const host = window as unknown as { electron?: { remote?: { getCurrentWindow?: () => { setContentSize?: (w: number, h: number) => void } } } }
    host.electron?.remote?.getCurrentWindow?.()?.setContentSize?.(1280, 720)
    ;(window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }).leftSplit?.collapse?.()
  })
  await page.waitForTimeout(1200)
}

test.use({ language: "ja" })

test("pictures", async ({ obsidian, home }) => {
  test.setTimeout(4 * 60_000)
  const { page, vaultDir } = obsidian
  fs.mkdirSync(OUT, { recursive: true })
  const server = http.createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  await look(page, vaultDir)
  // AI on, as the owner has it: off, the type menu carries a longer label and the row wraps earlier.
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  const today = await todayKey(page)
  const task = `${TASK_FOLDER}/朝の打ち合わせ.md`
  const note = (extra: string[]) => ["---", "tags:", "  - task", `target_date: "${today}"`, ...extra, "---", ""].join("\n")
  const action = ["task_actions:", "  - type: open_url", `    url: ${url}`]
  await page.evaluate(
    async ([folder, files]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(p: string): unknown
        createFolder(p: string): Promise<unknown>
        create(p: string, d: string): Promise<unknown>
      }
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      for (const [file, data] of files) await vault.create(file, data)
    },
    [TASK_FOLDER, [
      [task, note(action)],
      [`${TASK_FOLDER}/講座サイトの見出しを決める.md`, note([])],
      [`${TASK_FOLDER}/申し込みフォームを作る.md`, note([])],
    ]] as [string, Array<[string, string]>],
  )
  await openTaskChute(page)
  await expect(taskRow(page, task).locator(".task-actions-badge")).toBeVisible()
  let frame = 0
  const film = async (hold: number) => {
    const shot = await page.screenshot()
    for (let i = 0; i < hold; i++) fs.writeFileSync(path.join(OUT, `film-${String(frame++).padStart(3, "0")}.png`), shot)
  }
  await film(4)

  await taskRow(page, task).locator(".task-actions-badge").click()
  const modal = page.locator(".modal.task-actions-modal")
  await expect(modal).toBeVisible()
  await film(3)
  if (AFTER) {
    await modal.locator(".task-actions-open-in").selectOption("right")
    await page.waitForTimeout(300)
    await film(5)
  }
  const room = await modal.evaluate((el) => {
    const box = (s: string) => {
      const r = el.querySelector(s)!.getBoundingClientRect()
      return { x: r.x, y: r.y, w: r.width, h: r.height }
    }
    return { modal: el.getBoundingClientRect().width, type: box(".task-actions-type"), url: box(".task-actions-url"), openIn: box(".task-actions-open-in"), remove: box(".task-actions-row-button") }
  })
  fs.writeFileSync(path.join(OUT, "room.json"), JSON.stringify(room, null, 1))
  console.log("ROOM", process.platform, process.env.SIDE, JSON.stringify(room))
  await modal.screenshot({ path: path.join(OUT, "dialog.png") })
  await modal.locator("button.form-button.create").click()
  await expect(modal).toHaveCount(0)
  await page.waitForTimeout(500)
  await film(3)

  await taskRow(page, task).locator(".play-stop-button").click()
  await expect.poll(() => page.evaluate(() => window.app.workspace.getLeavesOfType("webviewer").length)).toBe(1)
  if (AFTER) await expect.poll(() => rowState(taskRow(page, task))).toBe("running")
  await page.waitForTimeout(3000)
  await film(10)
  await page.screenshot({ path: path.join(OUT, "opened.png") })
  server.closeAllConnections()
  server.close()
})

// What a real Obsidian does at each call the split makes: the current leaf, the tabs in front, the requests.
test("probe", async ({ obsidian }) => {
  test.skip(!AFTER, "raw API calls only: one side is enough")
  test.setTimeout(5 * 60_000)
  const { page } = obsidian
  fs.mkdirSync(OUT, { recursive: true })
  const visits: Array<{ at: number; path: string }> = []
  let held: Array<() => void> = []
  const server = http.createServer((req, res) => {
    const url = req.url ?? ""
    if (url === "/favicon.ico") return void res.writeHead(404).end()
    visits.push({ at: Date.now(), path: url })
    const answer = () => {
      if (url.startsWith("/moved")) return void res.writeHead(302, { location: "/landed" }).end()
      const field = url.startsWith("/focus") ? "<input autofocus id=f><script>f.focus()</script>" : ""
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><title>${url}</title><h1>${url}</h1>${field}`)
    }
    if (url.startsWith("/held")) held.push(answer)
    else answer()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await openTaskChute(page)
  await page.evaluate(async () => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const app = window.app as any
    await app.internalPlugins.getPluginById("webviewer").enable(true)
    const ws = app.workspace
    const log: unknown[] = []
    const where = (leaf: any) => (leaf ? `${leaf.getViewState().type}:${(leaf.getViewState().state?.url ?? "").replace(/^http:\/\/[^/]+/, "")}` : null)
    const snap = (what: string) => {
      const front: string[] = []
      ws.iterateRootLeaves((l: any) => { if (l.containerEl.getClientRects().length) front.push(where(l)!) })
      const pages = ws.getLeavesOfType("webviewer").map((l: any) => {
        const w = l.containerEl.querySelector("webview")
        return { page: where(l), webview: w ? { src: w.getAttribute("src")?.replace(/^http:\/\/[^/]+/, ""), connected: w.isConnected, shown: w.getClientRects().length > 0 } : null, deferred: l.isDeferred }
      })
      log.push({ at: Date.now(), what, active: where(ws.activeLeaf), front, focus: `${document.activeElement?.tagName}.${document.activeElement?.className ?? ""}`.slice(0, 60), pages })
    }
    ws.on("active-leaf-change", (l: any) => log.push({ at: Date.now(), what: "EVENT active-leaf-change", to: where(l), stack: (new Error().stack ?? "").split("\n").slice(2, 9).map((s) => s.trim().slice(0, 110)) }))
    const list = () => ws.getLeavesOfType("taskchute-view")[0]
    ;(window as any).__p = {
      log, snap, ws, list,
      wait: (ms: number) => new Promise((r) => setTimeout(r, ms)),
      reset: async (name: string) => {
        for (const l of ws.getLeavesOfType("webviewer")) l.detach()
        ws.setActiveLeaf(list(), { focus: true })
        await new Promise((r) => setTimeout(r, 500))
        log.push({ at: Date.now(), what: `== ${name}` }); snap("start")
      },
      open: async (url: string, how: { active?: boolean } = {}) => {
        const side = ws.getLeavesOfType("webviewer")[0]
        const leaf = side ? ws.createLeafInParent(side.parent, side.parent.children.length) : ws.createLeafBySplit(list(), "vertical")
        snap(`${side ? "createLeafInParent" : "createLeafBySplit"} ${url.replace(/^http:\/\/[^/]+/, "")}`)
        await leaf.setViewState({ type: "webviewer", state: { url, navigate: true }, ...how })
        snap("setViewState")
        return leaf
      },
      reveal: async (leaf: any) => { await ws.revealLeaf(leaf); snap("revealLeaf") },
      back: () => { ws.setActiveLeaf(list(), { focus: false }); snap("setActiveLeaf(list, focus false)") },
      settle: async () => { for (const ms of [50, 250, 700, 2000]) { await new Promise((r) => setTimeout(r, ms)); snap(`+${ms}`) } },
    }
  })
  const run = async (name: string, steps: string) => {
    await page.evaluate(async ([n, s, b]) => {
      const p = (window as any).__p
      await p.reset(n)
      try { await new Function("p", "base", `return (async () => { ${s} })()`)(p, b) } catch (e) { p.log.push({ at: Date.now(), what: `THROWN ${String(e)}` }) }
      await p.settle()
    }, [name, steps, base] as const)
    for (const answer of held) answer()
    held = []
    await page.waitForTimeout(700)
    await page.evaluate(() => (window as any).__p.snap("after the held page is let go"))
    await page.screenshot({ path: path.join(OUT, `probe-${name.replace(/[^\w]+/g, "-")}.png`) })
  }
  await run("one", "const l = await p.open(base + '/a1'); await p.reveal(l)")
  await run("one no reveal", "await p.open(base + '/a2')")
  await run("one then back", "const l = await p.open(base + '/a3'); await p.reveal(l); p.back()")
  await run("one autofocus", "const l = await p.open(base + '/focus1'); await p.reveal(l)")
  await run("one autofocus then back", "const l = await p.open(base + '/focus2'); await p.reveal(l); p.back()")
  await run("two now", "const l = await p.open(base + '/a5'); await p.reveal(l); await p.open(base + '/b5')")
  await run("two held", "const l = await p.open(base + '/held6'); await p.reveal(l); await p.open(base + '/b6')")
  await run("two held then reveal first", "const l = await p.open(base + '/held7'); await p.open(base + '/b7'); await p.reveal(l); p.back()")
  await run("two held reveal first twice", "const l = await p.open(base + '/held8'); await p.reveal(l); await p.open(base + '/b8'); await p.reveal(l); p.back()")
  await run("two held with a pause", "const l = await p.open(base + '/held9'); await p.reveal(l); await p.wait(800); await p.open(base + '/b9'); await p.reveal(l); p.back()")
  await run("second in front", "const l = await p.open(base + '/a10'); await p.reveal(l); await p.wait(800); const m = await p.open(base + '/b10'); await p.reveal(m); p.back()")
  await run("back to the asked page", "const l = await p.open(base + '/a11'); await p.reveal(l); await p.wait(800); await l.setViewState({type:'webviewer',state:{url:base+'/other11',navigate:true}}); p.snap('moved on'); await p.wait(800); await l.setViewState({type:'webviewer',state:{url:base+'/a11',navigate:true}}); p.snap('asked again'); await p.reveal(l); p.back()")
  await run("ask again while loading", "const l = await p.open(base + '/held12'); await p.reveal(l); await p.wait(300); await l.setViewState({type:'webviewer',state:{url:base+'/held12',navigate:true}}); p.snap('asked again'); p.back()")
  const log = await page.evaluate(async () => {
    const p = (window as any).__p, ws = p.ws
    const right = ws.getRightLeaf(false), left = ws.getLeftLeaf(false), main = p.list()
    const name = (n: unknown) => (n === ws.rootSplit ? "rootSplit" : n === ws.leftSplit ? "leftSplit" : n === ws.rightSplit ? "rightSplit" : n === ws ? "workspace" : (n as any)?.constructor?.name)
    for (const [k, l] of Object.entries({ main, left, right } as Record<string, any>)) p.log.push({ what: `tree ${k}`, root: name(l.getRoot()), container: name(l.getContainer()), sameContainerAsMain: l.getContainer() === main.getContainer() })
    return p.log as unknown[]
  })
  /* eslint-enable @typescript-eslint/no-explicit-any */
  fs.writeFileSync(path.join(OUT, "probe.json"), JSON.stringify({ log, visits }, null, 1))
  server.closeAllConnections()
  server.close()
})

// A note written by the new version, opened and saved by the version before it (its reader is the one of 3.1.10).
test("an older version keeps the action", async ({ obsidian }) => {
  test.skip(AFTER, "the older version only")
  const { page } = obsidian
  fs.mkdirSync(OUT, { recursive: true })
  const today = await todayKey(page)
  const task = `${TASK_FOLDER}/New value.md`
  await page.evaluate(async ([folder, file, data]) => {
    const vault = window.app.vault as unknown as { getAbstractFileByPath(p: string): unknown; createFolder(p: string): Promise<unknown>; create(p: string, d: string): Promise<unknown> }
    if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
    await vault.create(file, data)
  }, [TASK_FOLDER, task, ["---", "tags:", "  - task", `target_date: "${today}"`, "task_actions:", "  - type: open_url", "    url: https://example.com/new", "    open_in: right", "---", ""].join("\n")] as const)
  const text = () => fs.readFileSync(path.join(obsidian.vaultDir, task), "utf8")
  await openTaskChute(page)
  await expect(taskRow(page, task).locator(".task-actions-badge")).toBeVisible()
  await page.evaluate(() => { const w = window as unknown as { opened: string[] }; w.opened = []; window.open = (u?: string | URL) => { w.opened.push(String(u)); return null } })
  await taskRow(page, task).locator(".play-stop-button").click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual(["https://example.com/new"])
  await page.waitForTimeout(500)
  const started = text()
  await taskRow(page, task).locator(".task-actions-badge").click()
  const modal = page.locator(".modal.task-actions-modal")
  await expect(modal.locator(".task-actions-url")).toHaveValue("https://example.com/new")
  const shown = await modal.locator(".task-actions-open-in").inputValue()
  await modal.locator("button.form-button.create").click()
  await expect(modal).toHaveCount(0)
  await page.waitForTimeout(800)
  const saved = text()
  fs.writeFileSync(path.join(OUT, "older.json"), JSON.stringify({ shown, started, saved }, null, 1))
  expect(started).toContain("open_in: right")
  expect(saved).toContain("url: https://example.com/new")
})
