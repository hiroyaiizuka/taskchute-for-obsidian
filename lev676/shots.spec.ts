import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"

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

test("pictures", async ({ obsidian }) => {
  test.setTimeout(4 * 60_000)
  const { page, vaultDir } = obsidian
  fs.mkdirSync(OUT, { recursive: true })
  const server = http.createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  await look(page, vaultDir)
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
