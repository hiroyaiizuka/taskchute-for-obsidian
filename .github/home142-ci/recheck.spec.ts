
async function startRun(page: Page, vaultDir: string, home: string, info: { outputPath(name: string): string }, kind: "goal" | "project" = "project") {
  await page.setViewportSize({ width: 1400, height: 920 })
  const version = await page.evaluate(() => require("electron").ipcRenderer.sendSync("version"))
  expect(version).toBe("1.13.7")
  console.log("Obsidian", version)
  quietShell(home)
  const fake = fakeClaude(info, home)
  await applySettings(page, fake.cli)
  await page.waitForFunction(paths => paths.every(p => (window.app as any).metadataCache.getCache(p)?.frontmatter), [GOAL_PATH, PROJECT_PATH, rules])
  await fromTreeRow(page, kind, "brainstorm")
  await expect.poll(() => fake.starts().length, { timeout: 30000 }).toBe(1)
  const [first] = fake.starts()
  const file = first.argv.at(-1)!.match(/\.taskchute\/inbox\/proposal-tc-task-[\w-]+-\d+-[0-9a-f]{5}\.json/)![0]
  const task = (await runs(page)).find(r => r.id === first.runId)!
  const c = controls(page, vaultDir, file)
  const end = async () => {
    await endCli(page, fake, fake.starts().at(-1)!.runId!)
    await expect.poll(() => completedTaskPaths(vaultDir), { timeout: 20000 }).toContain(task.taskPath)
  }
  const history = async () => {
    await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
    const button = page.locator(".ai-session-history__row", { hasText: "Fake conversation" }).locator(".ai-session-history__resume")
    await expect(button).toHaveCount(1)
    return button
  }
  const resume = async () => {
    const count = fake.starts().length
    const button = await history()
    await button.click()
    await expect.poll(() => fake.starts().length, { timeout: 30000 }).toBe(count + 1)
    expect(fake.starts().at(-1)!.taskId).toBe(first.taskId)
    expect(fake.starts().at(-1)!.argv[0]).toBe("--resume")
  }
  return { ...c, fake, first, file, end, history, resume, session: path.basename(task.taskPath) }
}

for (const locale of ["en", "ja"] as const) {
  test.describe("on disk " + locale, () => {
    test.use({ language: locale, seedVault: { ...seedVault,
      [GOAL_PATH]: locale === "ja" ? seedVault[GOAL_PATH].replace("Success line", "達成ライン") : seedVault[GOAL_PATH],
    } })
    diskCases(locale)
  })
}

function diskCases(locale: "en" | "ja") {
for (const phase of ["last-poll", "open", "partial", "edited", "failed"]) {
  test("recover " + phase + " on disk without resubmitting", async ({ obsidian, home }, info) => {
    test.setTimeout(165000)
    const { page, vaultDir } = obsidian
    const c = await startRun(page, vaultDir, home!, info)
    const data = plan(["Once"], update)
    if (phase === "last-poll") {
      // Make this file visible only after the CLI exit marker. The watch still reads the real file.
      await page.evaluate(([id, run, file]) => {
        const adapter = (window.app as any).vault.adapter
        const manager = (window.app.plugins.plugins[id] as any).aiTaskManager
        const exists = adapter.exists.bind(adapter)
        adapter.exists = async (p: string) => p === file && manager.getRun(run)?.cliEndedAt == null ? false : exists(p)
        new MutationObserver(() => {
          if (document.querySelector(".taskchute-proposal-confirm:not(.taskchute-proposal-import)")) (window as any).shown = true
        }).observe(document.body, { childList: true, subtree: true })
      }, [PLUGIN_ID, c.first.runId!, c.file])
    }
    fs.writeFileSync(c.proposal, data)
    if (phase !== "last-poll") {
      await expect(c.modal).toBeVisible()
      expect(c.read(TASK_FOLDER + "/Once.md")).toContain("Once")
      if (phase === "partial") await c.save("content")
      if (phase === "edited") {
        fs.writeFileSync(path.join(vaultDir, PROJECT_PATH), initial + "Manual\n")
        await c.save("content", "instructions")
        await expect(page.locator(".notice").filter({ hasText: locale === "ja" ? "ノートが変更されたか" : "The note changed" })).toBeVisible()
      }
      if (phase === "failed") {
        await page.evaluate(file => {
          const vault = (window.app as any).vault
          const process = vault.process.bind(vault)
          vault.process = async (f: any, ...args: any[]) => {
            if (f.path === file) {
              vault.process = process
              throw new Error("Interrupted save")
            }
            return process(f, ...args)
          }
        }, rules)
        await c.save("content", "instructions")
        await expect(page.locator(".notice").filter({ hasText: locale === "ja" ? "選択した変更をすべて保存できませんでした" : "Could not save all" })).toBeVisible()
      }
    }
    await c.end()
    await expect(c.modal).toHaveCount(0)
    await expect.poll(c.keys).toContain("task:once")
    if (phase === "last-poll") expect(await page.evaluate(() => !!(window as any).shown)).toBe(false)
    const applied = phase === "partial" || phase === "failed"
    const current = applied ? initial.replace("Original body", "Proposed body") : phase === "edited" ? initial + "Manual\n" : initial
    expect(c.read(PROJECT_PATH)).toBe(current)
    expect(c.read(rules)).toBe(instructions)
    expect(c.read(c.file)).toBe(data)
    if (phase === "last-poll") await openAgain(page, c.fake.cli)
    await c.open()
    await expect(c.field("task-0")).toBeDisabled()
    if (applied) await expect(c.field("content")).toBeDisabled()
    else await expect(c.field("content")).toBeEnabled()
    await expect(c.field("instructions")).toBeEnabled()
    await c.save("instructions")
    await expect.poll(() => c.read(rules)).toBe(instructions.replace("Original rules", "Proposed rules"))
    expect(c.read(PROJECT_PATH)).toBe(current)
    expect(c.files()).toEqual([c.session, "Once.md"].sort())
    expect(fs.existsSync(c.proposal)).toBe(!applied)
    if (!applied) {
      await c.open()
      await expect(c.field("instructions")).toBeDisabled()
      await c.save("content")
      await expect.poll(() => fs.existsSync(c.proposal)).toBe(false)
    }
    expect((await c.keys()).filter(key => key.startsWith("update:"))).toHaveLength(2)
    expect(c.files()).toEqual([c.session, "Once.md"].sort())
    expect(c.read(PROJECT_PATH)).toBe(initial.replace("Original body", "Proposed body"))
    console.log(phase, await c.keys(), c.files(), c.read(PROJECT_PATH), c.read(rules))
  })
}

test("goal fields are shared both ways and do not overwrite manual edits", async ({ obsidian, home }, info) => {
  test.setTimeout(160000)
  const { page, vaultDir } = obsidian
  const c = await startRun(page, vaultDir, home!, info, "goal")
  const goal = (purpose: string, successLine: string, tasks: string[]) => JSON.stringify({
    version: 1, target: { kind: "goal", name: GOAL }, update: { purpose, successLine }, tasks: tasks.map(name => ({ name })),
  })
  fs.writeFileSync(c.proposal, goal("Launch", "40 sales", []))
  await expect.poll(c.keys).toHaveLength(2)
  await expect.poll(() => fs.existsSync(c.proposal)).toBe(false)
  expect(c.read(GOAL_PATH)).toContain("40 sales")
  await c.end()
  await openTaskChute(page)
  await page.waitForTimeout(1800)
  fs.writeFileSync(c.proposal, goal("Launch", "50 sales", ["Select"]))
  await c.open()
  await expect(c.field("purpose")).toBeDisabled()
  await c.save("successLine", "task-0")
  await expect.poll(() => fs.existsSync(c.proposal)).toBe(false)
  expect(c.read(GOAL_PATH)).toContain("50 sales")
  const manual = c.read(GOAL_PATH).replace("50 sales", "Hand edited")
  fs.writeFileSync(path.join(vaultDir, GOAL_PATH), manual)
  await c.resume()
  fs.writeFileSync(c.proposal, goal("Launch", "50 sales", ["Select", "Next"]))
  await expect.poll(c.keys).toContain("task:next")
  expect(c.read(GOAL_PATH)).toBe(manual)
  await expect(c.modal).toHaveCount(0)
  fs.writeFileSync(c.proposal, goal("Launch", "60 sales", []))
  await expect.poll(() => c.read(GOAL_PATH)).toContain("60 sales")
  expect(c.files()).toEqual([c.session, "Select.md", "Next.md"].sort())
  await c.end()
  console.log("goal", await c.keys(), c.files(), c.read(GOAL_PATH))
})

test("resume during preview offers the unchanged proposal again", async ({ obsidian, home }, info) => {
  test.setTimeout(175000)
  const { page, vaultDir } = obsidian
  const c = await startRun(page, vaultDir, home!, info)
  await c.end()
  await openTaskChute(page)
  await page.waitForTimeout(1800)
  const data = plan(["Pending"])
  fs.writeFileSync(c.proposal, data)
  await expect(c.review).toBeVisible({ timeout: 42000 })
  await page.evaluate(file => {
    const adapter = (window.app as any).vault.adapter
    const read = adapter.read.bind(adapter)
    adapter.read = async (p: string, ...args: any[]) => {
      if (p === file) {
        adapter.read = read
        await new Promise(resolve => { (window as any).releasePreview = resolve })
      }
      return read(p, ...args)
    }
  }, c.file)
  await c.review.click()
  await page.waitForFunction(() => !!(window as any).releasePreview)
  await c.resume()
  await page.evaluate(() => (window as any).releasePreview())
  await expect(c.review).toHaveCount(0)
  await expect(c.modal).toHaveCount(0)
  await c.end()
  await c.open()
  expect(c.read(c.file)).toBe(data)
  expect(c.files()).toEqual([c.session])
  await c.save("task-0")
  expect(await c.keys()).toEqual(["task:pending"])
  expect(c.files()).toEqual([c.session, "Pending.md"].sort())
  expect(fs.existsSync(c.proposal)).toBe(false)
  console.log("preview", await c.keys(), c.files())
})

}

for (const language of ["en", "ja"] as const) {
  test.describe("save in progress " + language, () => {
    test.use({ language })
    test("warn on resume while saving, then preserve unrecorded writes when resuming", async ({ obsidian, home }, info) => {
      test.setTimeout(190000)
      const { page, vaultDir } = obsidian
      const c = await startRun(page, vaultDir, home!, info)
      await c.end()
      await openTaskChute(page)
      await page.waitForTimeout(1800)
      fs.writeFileSync(c.proposal, plan(["Once", "Next"], update))
      await c.open()
      await page.evaluate(() => {
        const adapter = (window.app as any).vault.adapter
        const write = adapter.write.bind(adapter)
        adapter.write = async (p: string, ...args: any[]) => {
          if (p.endsWith(".written.json")) {
            adapter.write = write
            await new Promise(resolve => { (window as any).releaseWrite = resolve })
            throw new Error("Cannot record selection")
          }
          return write(p, ...args)
        }
      })
      await c.field("task-0").check()
      await c.field("content").check()
      await c.modal.locator("button.mod-cta").click()
      await page.waitForFunction(() => !!(window as any).releaseWrite)
      expect(c.read(PROJECT_PATH)).toContain("Proposed body")
      expect(c.files()).toEqual([c.session, "Once.md"].sort())
      await page.keyboard.press("Escape")
      await expect(c.modal).toHaveCount(0)
      const resume = await c.history()
      await resume.click()
      const saving = language === "en" ? "Saving the selected items" : "選択した項目を保存しています"
      await expect(page.locator(".notice").filter({ hasText: saving })).toBeVisible()
      expect(c.fake.starts()).toHaveLength(1)
      await page.evaluate(() => (window as any).releaseWrite())
      await expect(page.locator(".notice").filter({ hasText: language === "en" ? "could not be recorded safely" : "反映結果を安全に記録できませんでした" })).toBeVisible()
      expect(await c.keys()).toEqual([])
      if (await resume.isVisible()) await resume.click()
      else await (await c.history()).click()
      await expect.poll(() => c.fake.starts().length, { timeout: 30000 }).toBe(2)
      expect(c.fake.starts()[1].taskId).toBe(c.first.taskId)
      await page.waitForTimeout(1800)
      expect(c.files()).toEqual([c.session, "Once.md"].sort())
      const revision = plan(["Once", "Next", "Fresh"], update)
      fs.writeFileSync(c.proposal, revision)
      await expect(c.modal).toBeVisible()
      await expect(c.field("content")).toHaveCount(0)
      await expect(c.field("instructions")).toBeEnabled()
      await c.end()
      await expect(c.modal).toHaveCount(0)
      await expect.poll(c.keys).toContain("task:fresh")
      expect(c.read(c.file)).toBe(revision)
      expect(c.read(rules)).toBe(instructions)
      expect(c.files()).toEqual([c.session, "Once.md", "Next.md", "Fresh.md"].sort())
      await c.open()
      for (const field of ["content", "task-0", "task-1", "task-2"]) await expect(c.field(field)).toBeDisabled()
      await c.save("instructions")
      expect(c.read(rules)).toContain("Proposed rules")
      expect(await c.keys()).toHaveLength(5)
      expect(fs.existsSync(c.proposal)).toBe(false)
      console.log(language, saving, await c.keys(), c.files(), c.read(PROJECT_PATH), c.read(rules))
    })
  })
}
