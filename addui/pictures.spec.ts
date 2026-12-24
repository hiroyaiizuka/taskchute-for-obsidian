import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"

// LEV-677: the four screens before (SIDE=before) and after, for the PR; the tree must come out the same.
const OUT = process.env.ADDUI_OUT ?? ""
const SIDES = ["wide", "narrow"] as const
const ATOM = process.env.ADDUI_ATOM ?? ""
const ACCENT = "#f0848a"
const LOOKS = [
  { name: "atom-dark", theme: "Atom", scheme: "obsidian" },
  { name: "default-light", theme: "", scheme: "moonstone" },
] as const
const VARS = [
  "--background-primary", "--background-primary-alt", "--background-secondary", "--background-secondary-alt",
  "--background-modifier-border", "--background-modifier-border-hover", "--background-modifier-border-focus",
  "--background-modifier-hover", "--background-modifier-form-field", "--modal-background", "--modal-border-color",
  "--modal-border-width", "--modal-radius", "--interactive-normal", "--interactive-hover", "--interactive-accent",
  "--interactive-accent-hover", "--text-normal", "--text-muted", "--text-faint", "--text-accent", "--text-on-accent",
  "--text-error", "--input-height", "--input-radius", "--input-shadow", "--input-shadow-hover", "--input-border-width",
  "--button-radius", "--radius-s", "--radius-m", "--radius-l", "--font-ui-small", "--font-ui-smaller", "--font-ui-medium",
  "--font-semibold", "--font-medium", "--size-4-1", "--size-4-2", "--size-4-3", "--icon-color", "--icon-size", "--icon-stroke",
  "--clickable-icon-radius", "--font-interface", "--line-height-normal", "--line-height-tight", "--shadow-s", "--shadow-l",
]
const PROPS = [
  "display", "color", "backgroundColor", "backgroundImage", "borderTopWidth", "borderTopStyle", "borderTopColor", "borderRadius",
  "boxShadow", "outline", "outlineOffset", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "marginTop", "marginLeft",
  "gap", "fontSize", "fontWeight", "lineHeight", "justifyContent", "alignItems", "textAlign", "opacity", "gridTemplateColumns",
]

async function look(page: Page, l: (typeof LOOKS)[number]): Promise<void> {
  await page.evaluate(({ theme, scheme, accent }) => {
    const app = window.app as unknown as {
      changeTheme?: (s: string) => void
      customCss?: { setTheme?: (n: string) => void }
      vault: { setConfig?: (k: string, v: unknown) => void }
      updateAccentColor?: () => void
    }
    app.changeTheme?.(scheme)
    app.customCss?.setTheme?.(theme)
    app.vault.setConfig?.("accentColor", accent)
    app.updateAccentColor?.()
  }, { theme: l.theme, scheme: l.scheme, accent: ACCENT })
  await expect.poll(() => page.evaluate(() => document.body.classList.contains("theme-dark"))).toBe(l.scheme === "obsidian")
  await page.waitForTimeout(900)
}

async function measure(page: Page, selectors: string[]): Promise<{ vars: unknown; parts: unknown }> {
  return page.evaluate(({ selectors, props, vars }) => {
    const body = getComputedStyle(document.body)
    return {
      vars: Object.fromEntries(vars.map((v) => [v, body.getPropertyValue(v).trim()])),
      parts: Object.fromEntries(
        selectors.map((s) => {
          const el = document.querySelector<HTMLElement>(s)
          if (!el) return [s, null]
          const cs = getComputedStyle(el) as unknown as Record<string, string>
          const r = el.getBoundingClientRect()
          return [
            s,
            {
              n: document.querySelectorAll(s).length,
              text: (el.textContent ?? "").slice(0, 40),
              rect: [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10),
              ...Object.fromEntries(props.map((p) => [p, cs[p]])),
            },
          ]
        }),
      ),
    }
  }, { selectors, props: PROPS, vars: VARS })
}

async function record(page: Page, scene: string, selectors: string[], hover: string[], crop?: string): Promise<void> {
  for (const size of SIDES) {
    await page.setViewportSize(size === "wide" ? { width: 1360, height: 860 } : { width: 390, height: 844 })
    for (const l of LOOKS) {
      await look(page, l)
      const base = path.join(OUT, `${scene}-${size}-${l.name}`)
      const shoot = async (name: string) => {
        await page.waitForTimeout(350)
        await page.screenshot({ path: `${base}${name}.png` })
        if (crop && name === "") await page.locator(crop).first().screenshot({ path: `${base}-crop.png` })
      }
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.mouse.move(2, 500)
      await shoot("")
      const result: Record<string, unknown> = { rest: await measure(page, selectors) }
      if (size === "wide") {
        for (const [i, h] of hover.entries()) {
          await page.locator(h).first().hover()
          await shoot(`-hover${i}`)
          result[`hover ${i}`] = (await measure(page, [h])).parts
          await page.mouse.move(2, 500)
          await page.keyboard.press("Shift")
          await page.locator(h).first().focus()
          await shoot(`-focus${i}`)
          result[`focus ${i}`] = (await measure(page, [h])).parts
        }
      }
      fs.writeFileSync(`${base}.json`, JSON.stringify(result, null, 1))
    }
  }
  await page.setViewportSize({ width: 1360, height: 860 })
}

const fm = (lines: string[], body = "") => ["---", ...lines, "---", body].join("\n")

test.use({ language: "ja" })

test("the add controls, before and after", async ({ obsidian, home }) => {
  test.setTimeout(12 * 60_000)
  const { page } = obsidian
  fs.mkdirSync(OUT, { recursive: true })
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  const vaultDir = obsidian.vaultDir
  const config = await page.evaluate(() => (window.app.vault as unknown as { configDir: string }).configDir)
  const theme = path.join(vaultDir, config, "themes", "Atom")
  fs.mkdirSync(theme, { recursive: true })
  fs.copyFileSync(ATOM, path.join(theme, "theme.css"))
  fs.writeFileSync(path.join(theme, "manifest.json"), JSON.stringify({ name: "Atom", version: "1.0.0", minAppVersion: "1.0.0", author: "kognise" }))
  await page.evaluate(async (id) => {
    await (window.app as unknown as { customCss?: { readThemes?: () => Promise<void> } }).customCss?.readThemes?.()
    const s = (window.app.plugins.plugins[id] as { settings: Record<string, unknown> }).settings
    Object.assign(s, {
      recipeFeatureEnabled: true,
      goalFeatureEnabled: true,
      goalsFolder: "Goals",
      projectsFolder: "Projects",
      projectBoardView: "board",
      goalTreeFilter: { states: ["todo", "in-progress", "done"], due: [], kind: [] },
    })
    const host = window as unknown as {
      electron?: { remote?: { getCurrentWindow?: () => { setContentSize?: (w: number, h: number) => void } } }
    }
    host.electron?.remote?.getCurrentWindow?.()?.setContentSize?.(1360, 860)
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  }, PLUGIN_ID)
  const today = await todayKey(page)
  const recipe = "TaskChute/Recipes/週次レビュー.md"
  const task = `${TASK_FOLDER}/朝の打ち合わせ.md`
  const recipeBody = [
    "",
    "<!-- taskchute-recipe:goal:start -->", "## 完了基準", "", "来週の予定が3つ決まっている", "<!-- taskchute-recipe:goal:end -->", "",
    "<!-- taskchute-recipe:checklist:start -->", "## 手順チェックリスト", "",
    "- [ ] 今週の記録を見返す <!-- taskchute-step-id: step-1 -->",
    "- [ ] 来週の大事な3つを選ぶ <!-- taskchute-step-id: step-2 -->",
    "<!-- taskchute-recipe:checklist:end -->", "",
    "<!-- taskchute-recipe:quality-checklist:start -->", "## 品質基準チェックリスト", "",
    "- [ ] 予定に時間が入っている <!-- taskchute-quality-check-id: quality-1 -->",
    "<!-- taskchute-recipe:quality-checklist:end -->", "",
    "<!-- taskchute-recipe:constraints:start -->", "## 制約・ルール", "", "<!-- taskchute-recipe:constraints:end -->", "",
  ].join("\n")
  const notes: Array<[string, string]> = [
    [recipe, fm(["taskchute_recipe: true", "taskchute_recipe_version: 2", 'title: "週次レビュー"'], recipeBody)],
    [task, fm([
      "tags:", "  - task", `target_date: "${today}"`, `recipe: "[[${recipe}]]"`,
      "task_actions:", "  - type: open_url", "    url: https://example.com/meet",
      "  - type: open_url", "    url: https://example.com/notes", "    open_in: browser",
    ])],
    ["Goals/講座を公開する.md", fm(["status: in-progress", "due: 2026-12-23"])],
    ["Goals/受講生を集める.md", fm(['parent_goal: "[[講座を公開する]]"', "status: todo"])],
    ["Projects/講座サイト.md", fm(["status: in-progress", "order: 1", 'goal: "[[講座を公開する]]"'])],
    ["Projects/メルマガ.md", fm(["status: todo", "order: 1"])],
    ["Projects/動画の台本.md", fm(["status: todo", "order: 2"])],
    ...["受講生アンケート", "春の説明会", "メール講座の見直し", "よくある質問の整理", "ロゴの直し", "教材の誤字直し", "会場の下見", "動画の字幕", "請求書のひな形", "写真の整理", "名刺の作り直し", "紹介文の更新"].map(
      (name, i) => [`Projects/${name}.md`, fm(["status: in-progress", `order: ${i + 2}`])] as [string, string],
    ),
    [`${TASK_FOLDER}/申し込みフォームを作る.md`, fm(["tags:", "  - task", `target_date: "${today}"`, 'project: "[[講座サイト]]"'])],
  ]
  await page.evaluate(async (entries) => {
    const vault = window.app.vault as unknown as {
      getAbstractFileByPath(p: string): unknown
      createFolder(p: string): Promise<unknown>
      create(p: string, d: string): Promise<unknown>
    }
    for (const [file, content] of entries) {
      const folder = file.slice(0, file.lastIndexOf("/"))
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(file, content)
    }
  }, notes)
  await page.waitForFunction(
    (paths) => {
      const app = window.app as unknown as { metadataCache: { getCache(p: string): { frontmatter?: unknown } | null } }
      return paths.every((p) => !!app.metadataCache.getCache(p)?.frontmatter)
    },
    notes.map(([p]) => p),
  )
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await expect(taskRow(page, task)).toBeVisible()
  await record(page, "0-today", [".add-task-button", ".task-item"], [".add-task-button"])

  await taskRow(page, task).locator(".task-actions-badge").click()
  const a = ".task-actions-modal"
  await expect(page.locator(`.modal${a}`)).toBeVisible()
  const either = (scope: string, before: string, after: string) => `${scope} ${before}, ${scope} ${after}`
  await record(page, "1-actions", [`.modal${a}`, `${a} .task-actions-row`, `${a} .task-actions-url`], [
    either(a, ".task-actions-add", ".taskchute-add-row"), either(a, ".task-actions-row-button", ".taskchute-remove-row"),
  ], `.modal${a}`)
  await page.keyboard.press("Escape")
  await expect(page.locator(".modal")).toHaveCount(0)

  await taskRow(page, task).locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "レシピを変更・解除" }).click()
  await expect(page.locator(".modal.recipe-modal-content .recipe-step-input").first()).toBeVisible()
  const r = ".recipe-modal-content"
  await record(page, "2-recipe", [`.modal${r}`, `${r} .recipe-step-row`, `${r} .recipe-step-input`], [
    either(r, ".recipe-add-step-button", ".taskchute-add-row"), either(r, ".recipe-step-remove-button", ".taskchute-remove-row"),
  ], `.modal${r}`)
  await page.keyboard.press("Escape")
  await expect(page.locator(".modal")).toHaveCount(0)

  const go = async (section: string) => {
    await openTaskChute(page)
    await view.locator(".drawer-toggle").click()
    await view.locator(`.navigation-nav-item[data-section="${section}"]`).click()
  }
  await go("recipes")
  await expect(page.locator(`.modal${r} .recipe-card-edit-button`)).toBeVisible()
  await record(page, "2-recipes-list", [`${r} .form-button.create`], [`${r} .form-button.create`], `.modal${r}`)
  await page.keyboard.press("Escape")
  await expect(page.locator(".modal")).toHaveCount(0)

  await go("projects")
  await expect(page.locator(".project-board-card").first()).toBeVisible()
  await record(page, "3-projects", [".project-board-column", ".project-board-column__cards", ".project-board-card"], [
    ".project-board-column__new, .project-board-column .taskchute-add-row", ".project-board-view__create",
  ])

  await go("goals")
  await expect(page.locator(".goals-view__create")).toBeVisible()
  await record(page, "3-goals", [".goals-view__create"], [".goals-view__create"])

  await go("tree")
  await expect(page.locator(".goal-tree")).toBeVisible()
  for (let i = 0; i < 6; i++) {
    const closed = page.locator('.goal-tree .goal-tree__toggle[aria-expanded="false"]')
    if ((await closed.count()) === 0) break
    await closed.first().click()
    await page.waitForTimeout(200)
  }
  await record(page, "4-tree", [
    ".goal-tree-view__header", ".goal-tree-view__create", ".goal-tree", ".goal-tree__row--goal", ".goal-tree__row--project",
    ".goal-tree__row--task", ".goal-tree__toggle", ".goal-tree__add-child", ".goal-tree__add-child svg", ".goal-tree__add-task",
    ".goal-tree__add-task svg", ".goal-tree__today-button", ".goal-tree__more", ".goal-tree__name",
  ], [".goal-tree__add-child", ".goal-tree__add-task", ".goal-tree-view__create"])

  if (process.env.PIECE !== "after") return
  await look(page, LOOKS[0])
  await go("projects")
  const column = (status: string) => page.locator(`.project-board-column[data-status="${status}"]`)
  const card = column("todo").locator(".project-board-card", { hasText: "メルマガ" })
  await expect(card).toBeVisible()
  let frame = 0
  const film = async (hold: number) => {
    const shot = await page.screenshot()
    for (let i = 0; i < hold; i++) fs.writeFileSync(path.join(OUT, `film-${String(frame++).padStart(3, "0")}.png`), shot)
  }
  const from = (await card.boundingBox())!
  const to = (await column("in-progress").locator(".taskchute-add-row").boundingBox())!
  const [x0, y0, x1, y1] = [from.x + 60, from.y + from.height / 2, to.x + to.width / 2, to.y + to.height / 2]
  await film(5)
  await page.mouse.move(x0, y0)
  await page.mouse.down()
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(x0 + ((x1 - x0) * i) / 10, y0 + ((y1 - y0) * i) / 10, { steps: 3 })
    await film(1)
  }
  await page.waitForTimeout(400)
  await film(6)
  await page.mouse.up()
  await expect(column("todo").locator(".project-board-card", { hasText: "メルマガ" })).toHaveCount(0)
  await page.waitForTimeout(500)
  await film(3)
  const list = column("in-progress").locator(".project-board-column__cards")
  const more = list.locator(".project-board-column__load-more")
  if ((await more.count()) > 0) await more.click()
  await list.locator(".project-board-card", { hasText: "メルマガ" }).scrollIntoViewIfNeeded()
  await page.waitForTimeout(400)
  await film(8)
})
