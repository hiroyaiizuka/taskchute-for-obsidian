// Appended after the helpers of proposal-423.ts by home179-media-424.yml.
// SCENE=before runs #423, SCENE=after runs #424. The vault, the CLI and the interruptions are samples.
const SECOND = { ja: "チラシを配る", en: "Hand out flyers" }
const THIRD = "席を並べる"
type Scene = Awaited<ReturnType<typeof begin>>

/** The scan for leftovers runs every 30 seconds. */
const NEXT_SCAN = 45_000
const entry = (page: Page) => page.locator(".notice .taskchute-proposal-review")

async function openEntry(page: Page, s: Scene) {
  await entry(page).last().click()
  await expect(s.modal).toBeVisible({ timeout: 15_000 })
}

const pick = (s: Scene, field: string) => s.modal.locator(`[data-field="${field}"]`)

function sendTasks(s: Scene, tasks: string[]) {
  fs.writeFileSync(s.file, JSON.stringify({
    version: 1, target: { kind: "project", name: s.words.project }, tasks: tasks.map((name) => ({ name })),
  }, null, 2))
}

const count = (vaultDir: string, name: string) =>
  fs.readdirSync(path.join(vaultDir, TASK_FOLDER)).filter((file) => file.startsWith(name)).length

/** The conversation is over and its shell is closed, so nothing watches its proposal file any more. */
async function finishSession(page: Page, s: Scene) {
  await endCli(page, s.fake, s.start.runId!)
  await closeShell(page, s.start.runId!)
  await page.waitForTimeout(6_000)
}

async function resumeSession(page: Page, s: Scene) {
  const before = s.fake.starts().length
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  await page.locator(".ai-session-history__row", { hasText: "Fake conversation" }).locator(".ai-session-history__resume").click()
  await expect.poll(() => s.fake.starts().length, { timeout: 30_000 }).toBe(before + 1)
  expect(s.fake.starts()[before].argv[0]).toBe("--resume")
  await page.waitForTimeout(4_000)
}

/** The task folder in the file list, so the notes that exist are on the screen. */
async function showTaskFolder(page: Page, name: string) {
  await page.evaluate((target) => {
    const app = window.app as any
    app.workspace.leftSplit.expand()
    app.internalPlugins.getPluginById("file-explorer")?.instance?.revealInFolder(app.vault.getAbstractFileByPath(target))
  }, `${TASK_FOLDER}/${name}.md`)
}

for (const lang of ["ja", "en"] as const) {
  test.describe(lang, () => {
    test.use({ language: lang })
    test("1 the CLI ends during the review", async ({ obsidian, home }, testInfo) => {
      test.setTimeout(240_000)
      const { page } = obsidian
      const s = await begin(obsidian, home!, testInfo, lang, "1")
      s.send({ content: s.words.newBody, instructions: s.words.newRules })
      await expect(s.modal).toBeVisible({ timeout: 15_000 })
      // The CLI ends and its terminal goes on as a shell.
      expect(await endCli(page, s.fake, s.start.runId!)).toMatchObject({ status: "running" })
      await expect(s.modal).toHaveCount(0, { timeout: 40_000 })
      await page.waitForTimeout(500)
      await s.clearNotices()
      if (BEFORE) {
        await page.waitForTimeout(NEXT_SCAN)
        await expect(entry(page)).toHaveCount(0)
      } else await expect(entry(page)).toBeVisible({ timeout: NEXT_SCAN })
      expect(s.note()).toContain(s.words.body.trim())
      expect(s.rules()).toBe(s.words.rules)
      expect((await runs(page)).find((run) => run.id === s.start.runId)).toMatchObject({ status: "running" })
      await s.shot(300)
    })
  })
}

if (!BEFORE) test.describe("ja only", () => {
  test.use({ language: "ja" })
  test.beforeEach(() => test.setTimeout(300_000))

  test("2 import one item, then open the rest", async ({ obsidian, home }, testInfo) => {
    const { page } = obsidian
    const s = await begin(obsidian, home!, testInfo, "ja", "2")
    s.send({ content: s.words.newBody, instructions: s.words.newRules })
    await expect(s.modal).toBeVisible({ timeout: 15_000 })
    s.fake.stop()
    await expect(s.modal).toHaveCount(0, { timeout: 40_000 })
    await page.waitForTimeout(500)
    await s.clearNotices()
    await expect(entry(page)).toBeVisible({ timeout: NEXT_SCAN })
    await s.shot(300)
    await openEntry(page, s)
    for (const field of ["content", "instructions"]) await expect(pick(s, field)).not.toBeChecked()
    await expect(s.modal.locator(".mod-cta")).toBeDisabled()
    await pick(s, "content").check()
    await s.shot()
    await s.save()
    await s.notice("未選択または反映できなかった項目が残っています")
    expect(s.note()).toContain("定員: 8名")
    expect(s.rules()).toBe(s.words.rules)
    await s.shot(300)
    await openEntry(page, s)
    await expect(pick(s, "content")).toBeDisabled()
    await expect(pick(s, "instructions")).toBeEnabled()
    await s.shot()
    await pick(s, "instructions").check()
    await s.save()
    await s.notice("残りの項目をすべて反映しました")
    expect(s.rules()).toContain("持ち物を書く")
    await expect.poll(() => fs.existsSync(s.file)).toBe(false)
    await s.shot(300)
  })

  test("3 what was left out is not made by a resend", async ({ obsidian, home }, testInfo) => {
    const { page, vaultDir } = obsidian
    const s = await begin(obsidian, home!, testInfo, "ja", "3")
    const both = [s.words.task, SECOND.ja]
    await finishSession(page, s)
    sendTasks(s, both)
    await expect(entry(page)).toBeVisible({ timeout: NEXT_SCAN })
    expect(both.map((name) => count(vaultDir, name))).toEqual([0, 0])
    await openEntry(page, s)
    await pick(s, "task-0").check()
    await s.shot()
    await s.save()
    await s.notice("未選択または反映できなかった項目が残っています")
    await s.clearNotices()
    await showTaskFolder(page, s.words.task)
    expect(both.map((name) => count(vaultDir, name))).toEqual([1, 0])
    await s.shot()
    await resumeSession(page, s)
    sendTasks(s, both)
    await page.waitForTimeout(8_000)
    expect(both.map((name) => count(vaultDir, name))).toEqual([1, 0])
    await showTaskFolder(page, s.words.task)
    await s.shot()
  })

  test("4 a dismissed notice comes back", async ({ obsidian, home }, testInfo) => {
    const { page } = obsidian
    const s = await begin(obsidian, home!, testInfo, "ja", "4")
    await finishSession(page, s)
    s.send({ content: s.words.newBody })
    await expect(entry(page)).toBeVisible({ timeout: NEXT_SCAN })
    await s.shot(300)
    await s.clearNotices()
    await s.shot(300)
    await resumeSession(page, s)
    await s.shot()
    s.fake.stop()
    await expect(entry(page)).toBeVisible({ timeout: 90_000 })
    expect(s.note()).toContain(s.words.body.trim())
    await s.shot(300)
  })

  test("5 the proposal is rewritten during the import", async ({ obsidian, home }, testInfo) => {
    const { page, vaultDir } = obsidian
    const s = await begin(obsidian, home!, testInfo, "ja", "5")
    await finishSession(page, s)
    sendTasks(s, [s.words.task, SECOND.ja])
    await expect(entry(page)).toBeVisible({ timeout: NEXT_SCAN })
    await openEntry(page, s)
    await pick(s, "task-0").check()
    // The CLI rewrites its file while the first task is being made.
    await page.evaluate(([wanted, file, next]) => {
      const vault = window.app.vault as any
      const original = vault.create.bind(vault)
      vault.create = async (target: string, ...args: unknown[]) => {
        if (target === wanted) {
          vault.create = original
          await vault.adapter.write(file, next)
        }
        return original(target, ...args)
      }
    }, [`${TASK_FOLDER}/${s.words.task}.md`, path.relative(vaultDir, s.file).split(path.sep).join("/"), JSON.stringify({
      version: 1, target: { kind: "project", name: s.words.project },
      tasks: [s.words.task, SECOND.ja, THIRD].map((name) => ({ name })),
    })] as const)
    await s.save()
    await s.notice("保存の途中で案か宛先が書き換わりました")
    expect(count(vaultDir, s.words.task)).toBe(1)
    await s.shot(300)
    await openEntry(page, s)
    await expect(pick(s, "task-0")).toBeDisabled()
    await expect(pick(s, "task-2")).toBeEnabled()
    await s.shot()
  })

  test("7 the conversation is resumed right after the proposal", async ({ obsidian, home }, testInfo) => {
    const { page } = obsidian
    const s = await begin(obsidian, home!, testInfo, "ja", "7")
    await endCli(page, s.fake, s.start.runId!)
    await page.waitForTimeout(6_000)
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    const resume = page.locator(".ai-session-history__row", { hasText: "Fake conversation" }).locator(".ai-session-history__resume")
    await expect(resume).toBeVisible()
    const before = s.fake.starts().length
    // The watch looks every 1.5 seconds, so the proposal is written just before the press.
    s.send({ content: s.words.newBody, instructions: s.words.newRules })
    await resume.click()
    await expect.poll(() => s.fake.starts().length, { timeout: 30_000 }).toBe(before + 1)
    await page.waitForTimeout(4_000)
    await expect(s.modal).toHaveCount(0)
    expect(s.note()).toContain(s.words.body.trim())
    await s.shot()
    s.fake.stop()
    await s.clearNotices()
    await expect(entry(page)).toBeVisible({ timeout: 90_000 })
    await s.shot(300)
    await openEntry(page, s)
    for (const field of ["content", "instructions"]) await pick(s, field).check()
    await s.save()
    await s.notice("残りの項目をすべて反映しました")
    expect(s.note()).toContain("定員: 8名")
    expect(s.rules()).toContain("持ち物を書く")
    await s.shot(300)
  })

  test("6 the instructions are not in AGENTS.md", async ({ obsidian, home }, testInfo) => {
    const { page } = obsidian
    const s = await begin(obsidian, home!, testInfo, "ja", "6", true)
    await finishSession(page, s)
    s.send({ content: s.words.newBody, instructions: s.words.newRules })
    await expect(entry(page)).toBeVisible({ timeout: NEXT_SCAN })
    await openEntry(page, s)
    await expect(s.modal).toContainText("案で置き換えられるのは AGENTS.md だけです")
    expect(s.rules()).toContain(s.words.rules.trim())
    await s.shot()
  })
})
